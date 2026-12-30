import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseSums, runDrift } from './conformance-drift.mjs';
import { isolatedGitEnvironment } from './git-isolation.mjs';
import { runChild } from './run-child.mjs';

/**
 * 9개 그래프 저장소가 함께 쓰는 PR 판정기다. 규칙의 설명은 docs/HARNESS.md가 정본이다.
 *
 * PR 본문은 데이터로만 읽는다. 본문의 명령을 실행하지 않고, 출력에 옮길 때는 제어 문자를 지운다.
 * 종료 코드: 0 PASS, 1 FAIL, 2 사용·설정 오류(판정하지 못함).
 */

/** 이 판정기가 들어 있는 isthmus checkout이다. 정본 벡터와 공유 스펙을 여기서 읽는다. */
const hubRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const usage = 'Usage: node scripts/graph-harness.mjs [--repo <dir>] [--base <ref>] [--head <ref>] [--pr-body-file <file>] [--out <file>]\n';

/** 호출 측 벡터를 벤더링하는 생산자다. schemagraph는 선언 측이라 `conformanceRepo: null`로 둔다. */
const vendoringRepos = new Set(['cartograph', 'kartograph', 'dartograph', 'gartograph', 'rustograph', 'pythograph', 'tsograph']);

/** 판정 규칙 자체를 바꾸는 파일이다. 설정으로 낮출 수 없다. */
const policyPaths = new Set(['.github/harness.json', '.github/workflows/graph-harness.yml']);
const defaultTiers = {
  2: ['conformance/**', '**/conformance.lock', 'docs/GRAPH-EXCHANGE.md'],
  1: [],
  0: ['**/*.md', 'docs/**', 'LICENSE*'],
};
/** 핫스팟과 순증 줄 수에서 빼는 테스트·문서·fixture·설정 데이터다. 저장소 설정은 여기에 더하기만 한다. */
const nonProductionGlobs = [
  '**/*.md', '**/docs/**', '.github/**', '**/conformance/**', '**/fixtures/**', '**/Fixtures/**',
  '**/test/**', '**/tests/**', '**/Tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/*_test.*', '**/test_*',
  '**/*.json', '**/*.yml', '**/*.yaml', '**/*.toml', '**/*.lock',
];
const MAX_REVIEW_ROUNDS = 2;
const HOTSPOT_FIXES = 3;
const LOC_VALVE = 40;
const MAX_SPEC_LINES = 80;

/** 판정할 수 없는 사용·설정 오류다. 종료 코드 2로 바뀐다. */
export class HarnessConfigError extends Error {}

/** `**`·`*`·`?`만 지원하는 저장소 상대 경로 glob을 정규식으로 바꾼다. 점으로 시작하는 이름도 맞는다. */
export function globToRegExp(glob) {
  const body = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/gu, (token) =>
    ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[token] ?? `\\${token}`);
  return new RegExp(`^${body}$`, 'su');
}

const matcher = (globs) => {
  const patterns = globs.map(globToRegExp);
  return (path) => patterns.some((pattern) => pattern.test(path));
};
const isGlobList = (value) => Array.isArray(value) && value.every((glob) => typeof glob === 'string' && glob !== '');

/** `.github/harness.json`을 읽는다. 없으면 기본값을 쓰고, 있는데 모양이 다르면 설정 오류다. */
export function readConfig(repo, environment = process.env) {
  const path = join(repo, '.github', 'harness.json');
  let raw = {};
  try { if (existsSync(path)) raw = JSON.parse(readFileSync(path, 'utf8')); } catch { raw = null; }
  const name = raw?.repo ?? basename(environment.GITHUB_REPOSITORY ?? repo);
  const tiers = { ...defaultTiers, ...raw?.tiers };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || (raw.version ?? 1) !== 1 || typeof name !== 'string' ||
    Object.keys(tiers).length !== 3 || !Object.values(tiers).every(isGlobList) || !isGlobList(raw.nonProduction ?? [])) {
    throw new HarnessConfigError('.github/harness.json must be a version 1 object with valid repo, tiers and nonProduction values.');
  }
  // 선언이 없으면 저장소 이름으로 정한다. `null`은 벤더링하지 않는다는 명시적 선언이다.
  const known = (value) => value === 'isthmus' || vendoringRepos.has(value);
  const conformanceRepo = raw.conformanceRepo === undefined && known(name) ? name : raw.conformanceRepo ?? null;
  if (conformanceRepo !== null && !known(conformanceRepo)) throw new HarnessConfigError('.github/harness.json names an unknown conformanceRepo.');
  return { name, tiers, conformanceRepo, nonProduction: [...nonProductionGlobs, ...raw.nonProduction ?? []] };
}

/** 변경 경로가 요구하는 최저 Tier다. 어느 glob에도 맞지 않는 파일은 1로 본다. */
export function requiredTier(files, tiers) {
  const [zero, one, two] = [0, 1, 2].map((tier) => matcher(tiers[tier]));
  return Math.max(0, ...files.map((file) => (policyPaths.has(file) || two(file) ? 2 : one(file) || !zero(file) ? 1 : 0)));
}

const token = (value) => value.split(/\s#/u)[0].replace(/[`*_]/gu, '').trim().toLowerCase();

/**
 * PR 본문에서 스펙 카드를 읽는다. HTML 주석(템플릿 안내)은 먼저 지운다.
 *
 * 같은 항목이 여러 번 나오면 첫 값을 쓴다. `Review-Round`만 가장 큰 값을 쓴다 — 라운드마다 줄을 덧붙여도 상한을 피할 수 없다.
 */
export function parseSpecCard(body) {
  const text = body.replace(/\r\n?/gu, '\n').replace(/<!--[\s\S]*?(?:-->|$)/gu, '');
  const card = { text, tier: null, reviewRound: null, badRound: false };
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  for (const [index, line] of lines.entries()) {
    const match = /^[\s*_`-]*(tier|summary|class|invariant|non-goals|out|spec|review-round)[*_`]*\s*:[*_`]*(.*)$/iu.exec(line);
    if (match === null) continue;
    const name = match[1].toLowerCase();
    const value = match[2].trim();
    // `<...>`만 있는 값은 채우지 않은 자리 표시다.
    if (value === '' || /^<[^>]*>$/u.test(value)) continue;
    if (name === 'review-round') {
      const round = /^\d{1,4}\b/u.exec(token(value));
      if (round !== null) card.reviewRound = Math.max(card.reviewRound ?? 0, Number(round[0]));
      else card.badRound = true;
    } else if (name === 'tier') {
      if (card.tierText !== undefined) continue;
      card.tierText = token(value);
      if (/^[012]$/u.test(card.tierText)) card.tier = Number(card.tierText);
      // Tier 0은 바로 다음 줄의 한 줄 요약도 받는다. 제목이나 비어 있는 카드 항목은 요약이 아니다.
      const next = lines[index + 1]?.trim() ?? '';
      if (!/^(?:#|```|(?:class|non-goals|out|spec|review-round)\b)/iu.test(next)) card.nextLine = next;
    } else card[name === 'non-goals' ? 'nonGoals' : name] ??= name === 'out' ? token(value) : value;
  }
  if (card.tier === 0) card.summary ??= card.nextLine || undefined;
  return card;
}

/** Tier 2 스펙 문서를 PR head에서 읽는다. isthmus 저장소 링크(공유 스펙)는 이 판정기의 checkout에서 읽는다. */
function readSpec(card, git, headSha) {
  const link = /(ictechgy\/isthmus\/(?:blob\/)?[\w.-]+\/)?(docs\/specs\/[A-Za-z0-9._-]+\.md)/u.exec(card.spec ?? card.text);
  if (link === null) return { error: 'Tier 2 needs a linked docs/specs/*.md file' };
  const shared = join(hubRoot, link[2]);
  const text = link[1] === undefined ? git(['show', `${headSha}:${link[2]}`], { allowFailure: true })
    : existsSync(shared) ? readFileSync(shared, 'utf8') : null;
  if (text === null) return { error: `${link[2]} is not in ${link[1] === undefined ? 'the PR head' : 'the pinned isthmus commit'}` };
  const normalized = text.replace(/\r\n?/gu, '\n').trimEnd();
  const lines = normalized === '' ? 0 : normalized.split('\n').length;
  if (lines === 0 || lines > MAX_SPEC_LINES) return { error: `${link[2]} has ${lines} lines; expected 1-${MAX_SPEC_LINES}` };
  return { path: link[2], text: normalized };
}

/** 선언한 Tier와 카드 항목을 경로가 요구하는 Tier와 대조한다. */
function checkSpecCard(card, pathTier, spec) {
  const problems = [];
  if (card.tier === null) problems.push('the PR body must declare "Tier: 0", "Tier: 1" or "Tier: 2"');
  else if (card.tier < pathTier) problems.push(`declared Tier ${card.tier} is below the path-required Tier ${pathTier}`);
  if (card.tier === 0 && !(card.summary ?? card.invariant)) problems.push('Tier 0 needs a one-line summary or Invariant');
  if (card.tier >= 1) {
    for (const [label, key] of [['Class', 'class'], ['Invariant', 'invariant'], ['Non-Goals', 'nonGoals'], ['Out', 'out']]) {
      if (card[key] === undefined) problems.push(`missing ${label}`);
    }
    if (card.out !== undefined && !['fix', 'limitation'].includes(card.out)) problems.push('Out must be fix or limitation');
  }
  if (spec?.error !== undefined) problems.push(spec.error);
  return { id: 'spec-card', status: problems.length > 0 ? 'fail' : 'pass',
    reason: problems.join('; ') || `Tier ${card.tier} satisfies the path-required Tier ${pathTier}${spec ? ` (${spec.path})` : ''}` };
}

/** isthmus 자신의 정본 벡터가 `SHA256SUMS`와 정확히 맞는지 본다. */
function checkCanonical(repo) {
  const directory = join(repo, 'conformance');
  const sums = parseSums(readFileSync(join(directory, 'SHA256SUMS'), 'utf8'), 'SHA256SUMS');
  const names = new Set([...sums.keys(), ...readdirSync(directory).filter((name) => name.endsWith('.json'))]);
  const broken = [...names].filter((name) => !existsSync(join(directory, name)) ||
    createHash('sha256').update(readFileSync(join(directory, name))).digest('hex') !== sums.get(name));
  return broken.length === 0 && names.size > 0 ? { status: 'pass', reason: `${names.size} canonical suites match SHA256SUMS` }
    : { status: 'fail', reason: `canonical suites do not match SHA256SUMS: ${broken.join(', ') || 'none listed'}` };
}

/** 벤더링한 벡터 사본이 이 판정기와 같은 commit의 정본과 같은지 본다. */
function checkConformance(repo, { name, conformanceRepo }) {
  if (conformanceRepo === null) return { status: 'skipped', reason: name === 'schemagraph' ? 'decl-side producer' : 'no conformanceRepo declared' };
  try {
    if (conformanceRepo === 'isthmus') return checkCanonical(repo);
    const drift = runDrift(['--json', '--strict', `${conformanceRepo}=${repo}`]);
    if (drift.stdout === '') return { status: 'fail', reason: drift.stderr.trim() };
    const rows = JSON.parse(drift.stdout).producers[0].suites;
    // `--strict`는 가져오지 않은 suite를 허용한다. 여기서는 정본의 모든 suite가 필수다.
    const broken = rows.filter(({ status }) => status !== 'current').map(({ suite, status }) => `${suite}: ${status}`);
    return broken.length === 0 && drift.exitCode === 0 ? { status: 'pass', reason: `${rows.length} vendored suites are current` }
      : { status: 'fail', reason: broken.join('; ') };
  } catch { return { status: 'fail', reason: 'the conformance record could not be read' }; }
}

/** 저장소 설정의 명령을 실행하지 않는 읽기 전용 git 조회다. */
const gitReader = (repo) => (args, { allowFailure = false } = {}) => {
  const isolated = ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args];
  const result = runChild('git', isolated, { cwd: repo, env: isolatedGitEnvironment() });
  if (result.error === undefined && result.status === 0) return result.stdout;
  if (allowFailure && result.error === undefined) return null;
  throw new HarnessConfigError(`git ${args[0]} failed; check --base, --head and fetch-depth: 0.`);
};

/** 기준 브랜치에서 최근 30일에 fix 커밋이 쌓인 제품 파일과 이번 순증 줄 수를 잰다. */
function measureLoop(git, base, range, files, isProduction) {
  const hotspots = [];
  let hotspot30dMax = 0;
  for (const file of files.filter(isProduction)) {
    const subjects = git(['log', '--no-merges', '--since=30 days ago', '--format=%s', base, '--', file]).split('\n');
    const fixes = subjects.filter((subject) => /^fix(?:\([^)]*\))?!?:/iu.test(subject)).length;
    hotspot30dMax = Math.max(hotspot30dMax, fixes);
    if (fixes >= HOTSPOT_FIXES) hotspots.push({ file, fixes });
  }
  let netProdLoc = 0;
  for (const row of git(['diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', ...range]).split('\0')) {
    const match = /^(\d+)\t(\d+)\t(.+)$/su.exec(row);
    if (match !== null && isProduction(match[3])) netProdLoc += Number(match[1]) - Number(match[2]);
  }
  return { hotspot30dMax, hotspots, netProdLoc };
}

/** 모든 검사를 돌려 증거 문서를 만든다. 파일은 쓰지 않는다. */
export function evaluate({ repo, base, head, body, environment = process.env }) {
  const git = gitReader(repo);
  const config = readConfig(repo, environment);
  const commit = (ref) => git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
  if (git(['rev-parse', '--is-shallow-repository']).trim() !== 'false') throw new HarnessConfigError('The checkout is shallow; use fetch-depth: 0.');
  const [baseTip, headSha, testedSha] = [base, head, 'HEAD'].map(commit);
  const baseSha = git(['merge-base', baseTip, headSha]).trim();
  if (git(['merge-base', '--is-ancestor', headSha, testedSha], { allowFailure: true }) === null) {
    throw new HarnessConfigError('The checked out commit does not contain --head.');
  }
  const range = [baseSha, headSha];
  // rename을 풀어 옛 경로도 본다. 파일을 옮겨 Tier나 핫스팟을 피할 수 없다.
  const files = git(['diff', '--name-only', '--no-renames', '-z', ...range]).split('\0').filter(Boolean);
  const isNonProduction = matcher(config.nonProduction);
  const { hotspot30dMax, hotspots, netProdLoc } = measureLoop(git, baseTip, range, files, (file) => !isNonProduction(file));
  const pathTier = requiredTier(files, config.tiers);
  const card = parseSpecCard(body);
  const spec = card.tier === 2 ? readSpec(card, git, headSha) : null;
  const roundFailed = card.badRound || card.reviewRound > MAX_REVIEW_ROUNDS;
  const hotspotList = hotspots.map(({ file, fixes }) => `${file} (${fixes})`).join(', ');
  const overValve = netProdLoc > LOC_VALVE && card.tier !== 2;
  const checks = [
    checkSpecCard(card, pathTier, spec),
    { id: 'review-round', status: roundFailed ? 'fail' : 'pass', reason: card.badRound ? 'Review-Round must be a number'
      : roundFailed ? `Review-Round ${card.reviewRound} exceeds ${MAX_REVIEW_ROUNDS}; shrink, revert or record a limitation`
        : `Review-Round ${card.reviewRound ?? 'not declared'} (max ${MAX_REVIEW_ROUNDS})` },
    { id: 'hotspot-30d', status: hotspots.length > 0 && card.tier !== 2 ? 'fail' : 'pass', reason: hotspots.length > 0
      ? `Tier 2 (root-cause spec or measured limitation) required by ${hotspotList}` : `at most ${hotspot30dMax} fix commits per file in 30 days` },
    { id: 'loc-valve', status: overValve ? 'warn' : 'pass', reason: `net production LoC ${netProdLoc >= 0 ? '+' : ''}${netProdLoc}${
      overValve ? `; above +${LOC_VALVE} for one counterexample, prefer a root-cause Tier 2 spec or a measured limitation` : ''}` },
    { id: 'conformance', ...checkConformance(repo, config) },
  ];
  // 스펙이 같으면 같은 해시다. 리뷰 라운드와 본문의 나머지 글은 넣지 않는다.
  const specBlock = [card.tier, card.summary, card.class, card.invariant, card.nonGoals, card.out, spec?.path, spec?.text]
    .map((value) => value ?? null);
  const actionRef = environment.GRAPH_HARNESS_ACTION_REF ?? '';
  return {
    format: 'graph-harness-evidence', version: 1, repo: config.name, baseSha, headSha, testedSha,
    runId: environment.GITHUB_RUN_ID ?? null, tier: card.tier, minTier: hotspots.length > 0 ? 2 : pathTier,
    specSha256: createHash('sha256').update(JSON.stringify(specBlock)).digest('hex'),
    actionSha: /^[0-9a-f]{40}$/u.test(actionRef) ? actionRef
      : existsSync(join(hubRoot, '.git')) ? gitReader(hubRoot)(['rev-parse', 'HEAD']).trim() : null,
    loop: { reviewRound: card.reviewRound, hotspot30dMax, hotspots, netProdLoc },
    checks, verdict: checks.some(({ status }) => status === 'fail') ? 'FAIL' : 'PASS',
  };
}

/** 로그 명령이나 표 구조로 읽힐 문자를 지운다. */
const plain = (value) => String(value).replace(/[\p{Cc}|`<>]/gu, ' ');

/** GitHub step summary에 쓰는 요약표다. */
export function renderSummary(evidence) {
  return [`### Graph harness: ${evidence.verdict}`, '',
    `Tier ${evidence.tier ?? 'missing'} (minimum ${evidence.minTier}), head ${evidence.headSha.slice(0, 12)}`, '',
    '| check | status | reason |', '| --- | --- | --- |',
    ...evidence.checks.map(({ id, status, reason }) => `| ${id} | ${status} | ${plain(reason)} |`), ''].join('\n');
}

/** 값을 받는 다섯 옵션만 받는다. 모르는 인자는 사용 오류다. */
function readArguments(args) {
  const options = Object.fromEntries(['repo', 'base', 'head', 'pr-body-file', 'out'].map((name) => [name, { type: 'string' }]));
  try { return parseArgs({ args, options }).values; } catch { throw new HarnessConfigError(`Unrecognized arguments.\n${usage}`); }
}

/** 인자와 PR 이벤트를 읽어 판정하고 증거를 쓴다. 종료 코드를 돌려준다. */
export function main(argv, environment = process.env) {
  try {
    const options = readArguments(argv);
    const event = environment.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(environment.GITHUB_EVENT_PATH, 'utf8')).pull_request : undefined;
    const bodyFile = options['pr-body-file'];
    if (bodyFile === undefined && event === undefined) throw new HarnessConfigError(`Give --pr-body-file or run on a pull_request event.\n${usage}`);
    const repo = realpathSync(options.repo ?? '.');
    const out = resolve(options.out ?? (environment.RUNNER_TEMP ? join(environment.RUNNER_TEMP, 'evidence.json') : '/tmp/graph-harness-evidence.json'));
    if (`${realpathSync(dirname(out))}${sep}`.startsWith(`${repo}${sep}`)) {
      throw new HarnessConfigError('--out must be outside the repository; evidence is never committed.');
    }
    const body = bodyFile === undefined ? event.body ?? '' : readFileSync(bodyFile, 'utf8');
    const base = options.base ?? event?.base.sha ?? 'origin/main';
    const evidence = evaluate({ repo, base, head: options.head ?? event?.head.sha ?? 'HEAD', body, environment });
    writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
    const summary = renderSummary(evidence);
    if (environment.GITHUB_STEP_SUMMARY) appendFileSync(environment.GITHUB_STEP_SUMMARY, `${summary}\n`);
    process.stdout.write(`${summary}\n`);
    for (const { id, status, reason } of evidence.checks) {
      const level = { warn: 'warning', fail: 'error' }[status];
      if (level !== undefined) process.stdout.write(`::${level} title=graph-harness ${id}::${plain(reason).replaceAll('%', '%25')}\n`);
    }
    return evidence.verdict === 'PASS' ? 0 : 1;
  } catch (error) {
    const reason = error instanceof HarnessConfigError ? error.message : `input could not be read (${error?.code ?? error?.name})`;
    process.stderr.write(`graph-harness: ${reason}\n`);
    return 2;
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
