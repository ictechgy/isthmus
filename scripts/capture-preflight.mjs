import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CaptureConfigValidationError, validateCaptureConfig } from '../dist/exchange/capture-config.js';
import { parseImpactSelection } from '../dist/exchange/impact-selection.js';
import { isProjectRelativePath, isSafeNonEmptyString, parseBridgeFactsDocument } from '../dist/exchange/parse.js';
import { parsePreflightContext } from '../dist/exchange/preflight-context.js';
import { parseMessageBridgeDocument } from '../dist/exchange/messages.js';
import { adaptCartographImpact, adaptDartographImpact } from '../dist/exchange/producer-impact.js';
import { adaptKartographImpact } from '../dist/exchange/kartograph-impact.js';
import { createPreflightReport, hasPreflightBlockers } from '../dist/report/preflight.js';
import { encodeSortedJson } from '../dist/report/sorted-json.js';
import { writeTextAtomically } from '../dist/cli/atomic-write.js';
import {
  CONFIG_NAMES_QUERY, filterDriverNames, GitIsolationError, isolatedGitArguments, isolatedGitEnvironment, lazyFetchArguments,
  producerEnvironment,
} from './git-isolation.mjs';
import { runChild } from './run-child.mjs';

/** workflow 실패는 자식 출력·입력 경로를 오류 본문에 싣지 않는다. */
class CaptureError extends Error {}

/** 명시한 소스·설정·도구 입력이 같은 동안 수집한 producer 결과만 캐시한다. */
export async function capturePreflight(config, { execute = runChild } = {}) {
  const started = performance.now();
  const project = await realpath(config.project);
  // 검증 정본은 제품(`isthmus doctor`)과 공유한다. 계약 위반은 워크플로 오류로 감싼다.
  try { validateCaptureConfig(config, project); }
  catch (error) {
    if (error instanceof CaptureConfigValidationError) throw new CaptureError(error.message);
    throw error;
  }
  const natives = [['swift', 'cartograph'], ['kotlin', 'kartograph']].filter(([, name]) => config[name] !== undefined);
  const producerNames = ['dartograph', ...natives.map(([, name]) => name)];
  const output = resolve(project, config.output);
  const cachePath = resolve(project, config.cache);
  await requireDistinctOutputs([output, `${output}.sources.json`, cachePath]);
  const explicitSelection = {};
  for (const platform of Object.keys(config.selection ?? {})) {
    if (platform !== 'dart' && !natives.some(([language]) => language === platform)) {
      throw new CaptureError('Selection requires a configured producer for its platform.');
    }
    explicitSelection[platform] = parseImpactSelection({ format: 'isthmus-changes', version: 1, ...config.selection[platform] });
  }
  const timings = [];
  /** `credentials`는 사용자가 적은 준비 명령(의존성 설치)에만 준다. */
  async function run(command, args, step, accepted = [0], credentials = false) {
    const start = performance.now();
    const result = await execute(command[0], [...command.slice(1), ...args], {
      cwd: project, timeout: 300_000, maxBuffer: 64 * 1024 * 1024,
      // 부모(git hook 등)가 물려준 GIT_DIR·GIT_WORK_TREE는 project 대신 다른 저장소를 읽게 하므로 어느 자식에도 주지 않는다.
      // git 조회에는 전송과 부분 clone의 promisor lazy fetch도 끈 환경을 준다.
      env: { ...(command[0] === 'git' ? isolatedGitEnvironment() : producerEnvironment(process.env, { credentials })),
        CI: 'true', DART_SUPPRESS_ANALYTICS: 'true', FLUTTER_SUPPRESS_ANALYTICS: 'true' },
    });
    timings.push({ step, milliseconds: Math.round(performance.now() - start) });
    if (result.error || result.signal || !accepted.includes(result.status)) throw new CaptureError(`Preflight producer step failed: ${step}.`);
    return result.stdout;
  }
  async function json(command, args, step, accepted) {
    const text = await run(command, args, step, accepted);
    try { return JSON.parse(text); }
    catch { throw new CaptureError(`Preflight producer did not return JSON: ${step}.`); }
  }
  /**
   * 분석 대상 저장소의 설정이 명령을 실행하지 않게 격리한 git 조회 하나다(scripts/git-isolation.mjs). 바로 앞의
   * `<step>-config` 단계로 그 순간 설정된 filter 드라이버를 다시 읽어 덮고, 덮을 수 없는 이름이면 조회하지 않고 실패한다.
   * promisor 설정이 보이면 lazy fetch를 끄는 전역 옵션도 붙인다(그 옵션을 모르는 git 2.45 미만은 조회 전에 실패한다).
   */
  async function git(subcommand, args, step) {
    const listing = await run(['git'], CONFIG_NAMES_QUERY, `${step}-config`);
    let drivers;
    try { drivers = filterDriverNames(listing); }
    catch (error) {
      if (error instanceof GitIsolationError) throw new CaptureError(error.message);
      throw error;
    }
    return run(['git'], [...lazyFetchArguments(listing), ...isolatedGitArguments(drivers, subcommand, args)], step);
  }
  // base commit은 한 번만 정한다. prepare가 HEAD나 브랜치를 옮겨도 비교 기준이 바뀌지 않게 하기 위해서다.
  let selectionBase = null;
  if (config.since !== undefined) {
    selectionBase = (await git('rev-parse', ['--verify', '--end-of-options', `${config.since}^{commit}`], 'git-base')).trim();
    if (!/^[a-f0-9]{40,64}$/.test(selectionBase)) throw new CaptureError('Git did not resolve a commit for the selection.');
  }
  /**
   * 지금 작업 트리의 선택과 그 한계다. 명시한 선택은 그대로다. `since`는 부를 때마다 고정한 base와 다시 비교한다 —
   * prepare가 만들거나 고친 파일을 빠뜨리지 않으려면 캐시 조회 전 결과를 수집에 쓰면 안 된다.
   */
  async function currentSelection(phase = '') {
    if (selectionBase === null) return { selection: explicitSelection, limitations: [] };
    const selection = {};
    const limitations = [];
    // 격리한 diff는 index를 고쳐 쓰지 않아 stat만 바뀐 파일도 변경으로 고르고(빠뜨리지 않는 쪽), 서브모듈은 기록된
    // commit과 다를 때만 변경으로 본다.
    const diff = await git('diff', ['--name-status', '-z', '--find-renames', selectionBase, '--'], `git-changes${phase}`);
    const untracked = await git('ls-files', ['--others', '--exclude-standard', '-z'], `git-untracked${phase}`);
    const paths = gitChangePaths(diff);
    for (const path of nulFields(untracked)) if (/\.(dart|swift|m|mm|kt|java)$/.test(path)) paths.add(path);
    const files = { dart: [], swift: [], kotlin: [] };
    let outsideModel = 0;
    for (const path of paths) {
      if (!isProjectRelativePath(path)) throw new CaptureError('Git returned an unsupported source path.');
      if (path.endsWith('.dart')) files.dart.push(path);
      else if (/\.(swift|m|mm)$/.test(path)) files.swift.push(path);
      else if (/\.(kt|java)$/.test(path)) files.kotlin.push(path);
      else outsideModel++;
    }
    for (const platform of ['dart', 'swift', 'kotlin']) if (files[platform].length) {
      if (platform !== 'dart' && !natives.some(([language]) => language === platform)) {
        limitations.push(`unconfigured-platform-changes: ${files[platform].length} ${platform} source change(s) require separate review`);
        continue;
      }
      selection[platform] = parseImpactSelection({ format: 'isthmus-changes', version: 1, files: files[platform], symbols: [] });
    }
    if (outsideModel) limitations.push(`unmodeled-changes: ${outsideModel} tracked configuration/resource change(s) require separate review`);
    return { selection, limitations };
  }
  let selected = await currentSelection();
  const tools = {};
  for (const name of producerNames) {
    const value = (await run(config[name], ['--version'], `${name}-version`)).trim();
    const version = value.replace(new RegExp(`^${name} `), '');
    if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new CaptureError('Unsupported producer version response.');
    tools[name] = { name, version };
  }
  const messageCommands = config.messages === undefined ? undefined : Object.fromEntries(producerNames
    .map((name) => [name, config.messages === true ? config[name] : config.messages[name] ?? config[name]]));
  if (messageCommands) for (const name of producerNames) {
    if (JSON.stringify(messageCommands[name]) === JSON.stringify(config[name])) continue;
    const value = (await run(messageCommands[name], ['--version'], `${name}-messages-version`)).trim();
    const version = value.replace(new RegExp(`^${name} `), '');
    if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new CaptureError('Unsupported message producer version response.');
    tools[`${name}Messages`] = { name, version };
  }
  const eventCommands = config.events === undefined ? undefined : Object.fromEntries(producerNames
    .map((name) => [name, config.events === true ? config[name] : config.events[name] ?? config[name]]));
  if (eventCommands) for (const name of producerNames) {
    if (JSON.stringify(eventCommands[name]) === JSON.stringify(config[name])) continue;
    const value = (await run(eventCommands[name], ['--version'], `${name}-events-version`)).trim();
    const version = value.replace(new RegExp(`^${name} `), '');
    if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new CaptureError('Unsupported event producer version response.');
    tools[`${name}Events`] = { name, version };
  }
  const keyConfig = { project, inputs: config.inputs, toolInputs: config.toolInputs, prepare: config.prepare,
    dartograph: config.dartograph, cartograph: config.cartograph ?? null, kartograph: config.kartograph ?? null,
    kartographSnapshot: config.kartographSnapshot ?? null, selectionBase,
    indexStore: config.indexStore ?? null, messageCommands: messageCommands ?? null, eventCommands: eventCommands ?? null, tools,
    host: { node: process.version, platform: process.platform, arch: process.arch },
    toolchainEnvironment: digest(Object.fromEntries(['PATH', 'SDKROOT', 'DEVELOPER_DIR', 'FLUTTER_ROOT', 'DART_SDK', 'SWIFT_EXEC',
      'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GRADLE_USER_HOME']
      .map((name) => [name, process.env[name] ?? null]))) };
  async function fingerprint() {
    const entries = [];
    let bytes = 0;
    /** 파일 내용의 해시다. 호출자가 일반 파일임을 확인한다. */
    async function contentHash(path) {
      const hash = createHash('sha256');
      for await (const data of createReadStream(path)) hash.update(data);
      return hash.digest('hex');
    }
    async function visit(path, label) {
      if (entries.length >= 100_000) throw new CaptureError('Fingerprint inputs exceed the capture budget.');
      let stat;
      try { stat = await lstat(path); }
      catch (error) {
        if (error.code === 'ENOENT') { entries.push([label, 'missing']); return; }
        throw new CaptureError('Unable to read a declared fingerprint input.');
      }
      if (stat.isSymbolicLink()) throw new CaptureError('Fingerprint inputs must not contain symbolic links.');
      if (stat.isDirectory()) {
        entries.push([label, 'directory']);
        for (const name of (await readdir(path)).sort()) await visit(join(path, name), `${label}/${name}`);
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > 512 * 1024 * 1024 || entries.length >= 100_000) throw new CaptureError('Fingerprint inputs exceed the capture budget.');
        entries.push([label, await contentHash(path)]);
      } else throw new CaptureError('Fingerprint input is not a regular file or directory.');
    }
    for (const path of [...config.inputs].sort()) await visit(resolve(project, path), `source:${path}`);
    if (config.kartographSnapshot !== undefined) {
      await visit(resolve(project, config.kartographSnapshot), 'kartograph:snapshot');
    }
    if (config.indexStore !== undefined) entries.push(...await indexStoreEntries(resolve(project, config.indexStore), contentHash));
    for (const path of [...config.toolInputs].sort()) await visit(resolve(project, path), `tool:${path}`);
    // 같은 버전 문자열의 개발 빌드도 adapter·수집 정책이 바뀌면 다시 수집한다.
    await visit(fileURLToPath(new URL('../dist', import.meta.url)), 'isthmus:dist');
    await visit(fileURLToPath(import.meta.url), 'isthmus:capture');
    await visit(fileURLToPath(new URL('./run-child.mjs', import.meta.url)), 'isthmus:runner');
    await visit(fileURLToPath(new URL('./git-isolation.mjs', import.meta.url)), 'isthmus:git-isolation');
    // 입력 선택의 한계만 지문에 넣는다. 수집 결과로 추가되는 한계는 입력 변경이 아니다.
    return { key: digest({ config: { ...keyConfig, selection: selected.selection, limitations: selected.limitations }, entries }), entries };
  }
  let state = await fingerprint();
  let cached;
  try { cached = JSON.parse(await readFile(cachePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw new CaptureError('Unable to read preflight cache.'); }
  if (cached?.format === 'isthmus-preflight-cache' && cached.version === 1 && cached.key === state.key &&
    cached.contextHash === digest(cached.context) && cached.evidence?.revision === cached.context.revision &&
    cached.evidenceHash === digest(cached.evidence)) {
    try {
      const context = parsePreflightContext(cached.context);
      if (context.project === project && context.revision === `sha256:${state.key}`) {
        const confirmed = await fingerprint();
        if (confirmed.key !== state.key) throw new CaptureError('Declared inputs changed during capture.');
        await publish(`${output}.sources.json`, cached.evidence);
        await publish(output, context);
        return { cached: true, fingerprintScope: 'declared-inputs', context, report: createPreflightReport(context),
          timings, milliseconds: Math.round(performance.now() - started) };
      }
    } catch (error) { if (error instanceof CaptureError) throw error; }
  }
  for (const [index, command] of config.prepare.entries()) await run(command, [], `prepare-${index + 1}`, [0], true);
  // prepare가 만든 파일까지 포함해 선택과 그 한계를 다시 정한 뒤, 그 상태로 지문을 만든다.
  selected = await currentSelection('-prepared');
  const { selection } = selected;
  const limitations = [...selected.limitations];
  state = await fingerprint();
  const scratch = await mkdtemp(join(tmpdir(), 'isthmus-preflight-input-'));
  try {
    const nativeArgs = ['--project', project, ...(config.indexStore === undefined ? [] : ['--index-store', resolve(project, config.indexStore)])];
    const kotlinArgs = ['--project', project, ...(config.kartographSnapshot === undefined ? []
      : ['--graph-file', resolve(project, config.kartographSnapshot)])];
    const bridges = [
      parseBridgeFactsDocument(await json(config.dartograph, ['bridges', '--format', 'json', '--project', project, project], 'dart-bridges')),
    ];
    const messages = messageCommands === undefined && eventCommands === undefined ? undefined : [
      ...(messageCommands === undefined ? [] : [
        parseMessageBridgeDocument(await json(messageCommands.dartograph, ['bridges', '--messages', '--format', 'json', '--project', project, project], 'dart-messages')),
      ]),
      ...(eventCommands === undefined ? [] : [
        parseMessageBridgeDocument(await json(eventCommands.dartograph, ['bridges', '--events', '--format', 'json', '--project', project, project], 'dart-events')),
      ]),
    ];
    for (const [platform, name] of natives) {
      const args = platform === 'swift' ? nativeArgs : kotlinArgs;
      bridges.push(parseBridgeFactsDocument(await json(config[name],
        ['bridges', '--target', 'flutter', '--format', 'json', ...args], `${platform}-bridges`)));
      if (messageCommands) messages.push(parseMessageBridgeDocument(await json(messageCommands[name],
        ['bridges', '--messages', '--target', 'flutter', '--format', 'json', ...args], `${platform}-messages`)));
      if (eventCommands) messages.push(parseMessageBridgeDocument(await json(eventCommands[name],
        ['bridges', '--events', '--target', 'flutter', '--format', 'json', ...args], `${platform}-events`)));
    }
    const analyses = [];
    const artifacts = {};
    const metadata = (platform, requested, trigger) => ({ id: `${platform}-${analyses.length}`, project, requested,
      tool: tools[platform === 'dart' ? 'dartograph' : platform === 'swift' ? 'cartograph' : 'kartograph'],
      ...(trigger === undefined ? {} : { trigger }) });
    async function dartImpact(requested, trigger) {
      if (analyses.length >= 256) throw new CaptureError('Preflight analysis count exceeds its budget.');
      let flags;
      if (requested.files.length > 0) {
        const path = join(scratch, 'changed.json');
        await writeFile(path, JSON.stringify(requested.files), { mode: 0o600 });
        flags = ['--changed', path];
      } else flags = ['--symbol', requested.symbols[0]];
      const raw = await json(config.dartograph, ['impact', ...flags, '--format', 'json', '--limit', '50000', project], 'dart-impact');
      const meta = metadata('dart', requested, trigger);
      artifacts[meta.id] = raw;
      analyses.push(adaptDartographImpact(raw, meta));
    }
    if (selection.swift) {
      // Cartograph는 파일·심볼 선택을 한 번에 혼용하지 않으므로 각각 요청한다.
      const selections = [
        ...(selection.swift.files.length ? [{ files: selection.swift.files, symbols: [] }] : []),
        ...(selection.swift.symbols.length ? [{ files: [], symbols: selection.swift.symbols }] : []),
      ];
      for (const requested of selections) {
        const raw = await json(config.cartograph, ['impact', ...nativeArgs, '--format', 'json', '--limit', '10000',
          ...requested.files.flatMap((path) => ['--file', resolve(project, path)]),
          ...(requested.symbols.length ? ['--', ...requested.symbols] : [])], 'swift-impact', [0, 64]);
        const meta = metadata('swift', requested);
        artifacts[meta.id] = raw;
        analyses.push(adaptCartographImpact(raw, meta));
      }
    }
    if (selection.dart) {
      if (selection.dart.files.length > 0) await dartImpact({ files: selection.dart.files, symbols: [] });
      for (const symbol of selection.dart.symbols) await dartImpact({ files: [], symbols: [symbol] });
    }
    if (selection.kotlin) {
      const requested = selection.kotlin;
      const raw = await json(config.kartograph, ['impact', '--graph-file', resolve(project, config.kartographSnapshot),
        '--limit', '10000', '--depth', '128', ...requested.files.flatMap((path) => ['--file', path]),
        ...requested.symbols.flatMap((symbol) => ['--symbol', symbol])], 'kotlin-impact', [0, 64]);
      const meta = metadata('kotlin', requested);
      artifacts[meta.id] = raw;
      analyses.push(adaptKartographImpact(raw, meta));
    }
    const dartFacts = [...bridges[0].facts,
      ...(messages ?? []).filter((document) => document.platform === 'dart').flatMap((document) => document.facts)];
    const names = [...new Set(dartFacts.flatMap((fact) => fact.symbol ? [fact.symbol.qualifiedName] : []))].sort();
    const subjects = new Map();
    const conflictingBindings = new Set();
    const candidateRequests = new Map();
    let candidateWork = 0;
    const subjectKey = (requested, path) => JSON.stringify([requested, path]);
    async function querySubjects(requests, label) {
      const path = join(scratch, 'queries.json');
      await writeFile(path, JSON.stringify(requests), { mode: 0o600 });
      const document = await json(config.dartograph, ['query', '--batch', path, '--depth', '1', '--limit', '1', project], 'dart-bindings', [0, 64]);
      if (document.format !== 'symbol-query-batch' || document.version !== 1 || !Array.isArray(document.results) ||
        document.results.length !== requests.length || document.results.some((row, index) => row?.requested !== requests[index])) {
        throw new CaptureError('Dart caller query responses do not match the requests.');
      }
      artifacts[label] = document;
      return document.results;
    }
    function rememberSubject(requested, result, exact = false) {
      if (result.status !== 'found') return;
      const subject = result.result?.subject;
      const location = subject?.location;
      const source = typeof location?.path === 'string' && location.path.startsWith('project:') ? location.path.slice(8) : undefined;
      if (!isSafeNonEmptyString(subject?.usr) || !isSafeNonEmptyString(subject?.qualifiedName) ||
        !isProjectRelativePath(source) || !Number.isSafeInteger(location.line) || location.line < 1 ||
        !Number.isSafeInteger(location.column) || location.column < 1) return;
      if (exact && subject.usr !== result.requested) throw new CaptureError('Dart caller candidate identity changed during resolution.');
      const key = subjectKey(requested, source);
      if (conflictingBindings.has(key)) return;
      const symbol = { id: subject.usr, qualifiedName: subject.qualifiedName,
        location: { path: source, line: location.line, column: location.column } };
      if (subjects.has(key) && encodeSortedJson(subjects.get(key)) !== encodeSortedJson(symbol)) {
        subjects.delete(key); conflictingBindings.add(key); return;
      }
      subjects.set(key, symbol);
    }
    for (let offset = 0; offset < names.length; offset += 1000) {
      for (const result of await querySubjects(names.slice(offset, offset + 1000), `bindings-${offset}`)) {
        rememberSubject(result.requested, result);
        if (result.status !== 'ambiguous' || !Array.isArray(result.candidates)) continue;
        for (const candidate of result.candidates) {
          if (++candidateWork > 100_000) throw new CaptureError('Dart caller candidates exceed the capture budget.');
          if (!isSafeNonEmptyString(candidate?.usr)) throw new CaptureError('Invalid Dart caller candidate identity.');
          let requests = candidateRequests.get(candidate.usr);
          if (requests === undefined) {
            if (candidateRequests.size >= 50_000) throw new CaptureError('Dart caller candidates exceed the capture budget.');
            requests = new Set(); candidateRequests.set(candidate.usr, requests);
          }
          requests.add(result.requested);
        }
      }
    }
    // 이름이 같은 main 등의 경로를 추측하지 않고 실제 ID를 재조회해 fact 파일과 대조한다.
    const candidateIds = [...candidateRequests.keys()].sort();
    let unresolvedCandidates = 0;
    for (let offset = 0; offset < candidateIds.length; offset += 1000) {
      for (const result of await querySubjects(candidateIds.slice(offset, offset + 1000), `bindings-candidates-${offset}`)) {
        if (result.status !== 'found') unresolvedCandidates++;
        for (const requested of candidateRequests.get(result.requested)) rememberSubject(requested, result, true);
      }
    }
    if (unresolvedCandidates > 0) limitations.push(`unresolved-dart-candidates: ${unresolvedCandidates} producer candidate identity(s) could not be resolved on requery`);
    const bindings = dartFacts.flatMap((fact) => {
      const symbol = subjects.get(subjectKey(fact.symbol?.qualifiedName, fact.location.path));
      return symbol?.location.path === fact.location.path
        ? [{ platform: 'dart', location: fact.location, requested: fact.symbol.qualifiedName, symbol }] : [];
    });
    const makeContext = () => parsePreflightContext({ format: 'isthmus-preflight-context', version: 1, project,
      revision: `sha256:${state.key}`, selection, bridges, ...(messages === undefined ? {} : { messages }), bindings, analyses, limitations });
    const initial = createPreflightReport(makeContext());
    const reached = new Set([...initial.roots, ...initial.affected.map(({ subject }) => subject)]
      .filter((subject) => subject.kind === 'symbol' && subject.platform === 'dart').map(({ symbol }) => symbol.id));
    const supplied = new Set(analyses.filter(({ platform }) => platform === 'dart').flatMap(({ roots }) => roots.map(({ id }) => id)));
    for (const id of [...new Set(bindings.map(({ symbol }) => symbol.id))].sort()) {
      if (reached.has(id) && !supplied.has(id)) await dartImpact({ files: [], symbols: [id] }, id);
    }
    const context = makeContext();
    const report = createPreflightReport(context);
    // 선언한 입력 밖의 변경 파일도 선택에 들어가므로 발행 직전에 선택과 지문을 함께 확인한다.
    selected = await currentSelection('-confirmed');
    const confirmed = await fingerprint();
    if (confirmed.key !== state.key) throw new CaptureError('Declared inputs changed during capture.');
    const evidence = { format: 'isthmus-capture-evidence', version: 1, revision: context.revision,
      fingerprintScope: 'declared-inputs', inputs: state.entries, tools, artifacts, timings };
    await publish(`${output}.sources.json`, evidence);
    await publish(cachePath, { format: 'isthmus-preflight-cache', version: 1, key: state.key, context, contextHash: digest(context),
      evidence, evidenceHash: digest(evidence) });
    await publish(output, context);
    return { cached: false, fingerprintScope: 'declared-inputs', context, report, timings, milliseconds: Math.round(performance.now() - started) };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

function digest(value) { return createHash('sha256').update(encodeSortedJson(value, true)).digest('hex'); }

/** index store에서 확인하는 항목 상한이다. */
const MAX_INDEX_ENTRIES = 500_000;

/**
 * Swift index store의 지문 항목이다. 소스가 그대로여도 다시 빌드해 채운 store는 다른 결과를 내므로 키가 달라져야 한다.
 *
 * 컴파일러가 쓰는 `v<버전>/units`(어느 파일이 어느 record를 쓰는지)는 내용을, `records`(이름에 내용 해시가 든다)는 이름과
 * 크기를 본다. 리더가 옆에 만드는 데이터베이스는 수집 자체가 바꾸므로 보지 않는다. 항목이 많아 `units`·`records` 루트마다
 * 요약 하나만 남긴다. 요약은 순회가 끝난 뒤 한 번만 계산한다 — 하위 디렉터리마다 하면 누적 목록을 디렉터리 수만큼 다시 해시한다.
 */
export async function indexStoreEntries(store, contentHash, summarize = digest) {
  const label = 'swift:index-store';
  let versions;
  try { versions = (await readdir(store)).filter((name) => /^v\d+$/.test(name)).sort(); }
  catch (error) {
    if (error.code === 'ENOENT') return [[label, 'missing']];
    throw new CaptureError('Unable to read the configured index store.');
  }
  let count = 0;
  /** 디렉터리 아래 파일을 `rows`에 모은다. 루트가 없으면 false다. */
  async function collect(directory, prefix, hashContent, rows) {
    let children;
    try { children = await readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT' && prefix === '') return false;
      throw new CaptureError('Unable to read the configured index store.');
    }
    for (const child of children.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++count > MAX_INDEX_ENTRIES) throw new CaptureError('The index store exceeds the capture budget.');
      const path = join(directory, child.name);
      const name = `${prefix}${child.name}`;
      if (child.isDirectory()) await collect(path, `${name}/`, hashContent, rows);
      else if (child.isFile()) {
        try { rows.push([name, hashContent ? await contentHash(path) : (await lstat(path)).size]); }
        catch { throw new CaptureError('The index store changed during capture.'); }
      } else throw new CaptureError('The index store must contain only regular files and directories.');
    }
    return true;
  }
  /** 루트 하나의 요약이다. */
  async function summary(directory, hashContent) {
    const rows = [];
    return await collect(directory, '', hashContent, rows) ? summarize(rows) : 'missing';
  }
  const entries = [[label, versions.length === 0 ? 'empty' : 'directory']];
  for (const version of versions) {
    entries.push([`${label}/${version}/units`, await summary(join(store, version, 'units'), true)]);
    entries.push([`${label}/${version}/records`, await summary(join(store, version, 'records'), false)]);
  }
  return entries;
}

/** 이름이 달라도 디렉터리 링크로 같은 파일이 되는 발행 경로를 거부한다. 하나가 다른 하나를 덮어쓰기 때문이다. */
async function requireDistinctOutputs(paths) {
  const actual = await Promise.all(paths.map(async (path) => {
    const rest = [basename(path)];
    for (let directory = dirname(path); ; directory = dirname(directory)) {
      try { return join(await realpath(directory), ...rest); }
      catch (error) {
        if (error.code !== 'ENOENT' || dirname(directory) === directory) throw new CaptureError('Unable to resolve an output directory.');
        rest.unshift(basename(directory));
      }
    }
  }));
  if (new Set(actual).size !== actual.length) throw new CaptureError('Output, evidence and cache paths must resolve to different files.');
}

function nulFields(text) {
  if (text === '') return [];
  if (!text.endsWith('\0')) throw new CaptureError('Git returned an incomplete path list.');
  return text.slice(0, -1).split('\0');
}

/** rename·copy는 두 경로를 모두 보존하며 이름에 공백이 있어도 재분할하지 않는다. */
function gitChangePaths(text) {
  const fields = nulFields(text);
  const paths = new Set();
  for (let index = 0; index < fields.length;) {
    const status = fields[index++];
    if (!/^(?:[AMDUTX]|[RC]\d{1,3})$/.test(status)) throw new CaptureError('Git returned an unsupported change status.');
    const count = /^[RC]/.test(status) ? 2 : 1;
    for (let cursor = 0; cursor < count; cursor++) {
      if (index >= fields.length) throw new CaptureError('Git returned an incomplete change.');
      paths.add(fields[index++]);
    }
  }
  return paths;
}

async function publish(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeTextAtomically(path, encodeSortedJson(value, true));
}



if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new CaptureError('Usage: node scripts/capture-preflight.mjs <capture.json>');
    const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const result = await capturePreflight(config);
    process.stdout.write(encodeSortedJson({ cached: result.cached, revision: result.context.revision,
      fingerprintScope: result.fingerprintScope, summary: result.report.summary, timings: result.timings, milliseconds: result.milliseconds }, true));
    process.exitCode = hasPreflightBlockers(result.report) ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error instanceof CaptureError ? error.message : 'Preflight capture failed; check configuration and producer compatibility.'}\n`);
    process.exitCode = 2;
  }
}
