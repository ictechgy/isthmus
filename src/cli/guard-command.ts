import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
  parseBridgeFactsDocument,
  type BridgeFactsDocument,
} from '../exchange/parse.ts';
import { joinBridgeDocuments, MAX_DOCUMENTS_PER_JOIN } from '../join/join.ts';
import {
  createHttpSurfaceDiff,
  type HttpDiffDocument,
} from '../report/http-diff.ts';
import { encodeSortedJson } from '../report/sorted-json.ts';
import {
  inputFailure,
  inputFailureResult,
  internalError,
  isInputSizeRejection,
  isJsonParseFailure,
  MAX_INPUT_TEXT_LENGTH,
  type CommandResult,
  type ReadTextFile,
  type WriteTextFile,
} from './command-support.ts';

const execFileAsync = promisify(execFile);

/** `isthmus guard` 사용법이다. */
export const guardUsage =
  'Usage: isthmus guard --server <dir|json> [--client <dir|json>] [--extra-clients <json...>] '
  + '--cache <file> [--edited <file>] [--init] [--strict] [--format agent|json] [--tsograph <bin>]\n'
  + '       isthmus guard --claude-hook';

/** `isthmus try` 사용법이다. */
export const tryUsage =
  'Usage: isthmus try <server-dir|json> <client-dir|json> [more-clients...] '
  + '[--format agent|json] [--strict] [--tsograph <bin>]';

/** 출력 형식이다. 기본은 에이전트용 압축 텍스트(`agent`)다. */
export type AgentOutputFormat = 'agent' | 'json';

/** 파일 시스템·추출기 경계다. 테스트에서 서브프로세스 없이 주입한다. */
export interface GuardDependencies {
  readonly readTextFile: ReadTextFile;
  readonly writeTextFile: WriteTextFile;
  readonly statPath: (path: string) => Promise<'file' | 'directory' | 'missing'>;
  readonly extractRoutes: (
    projectDir: string,
    role: 'server' | 'client',
    tsographBin: string,
  ) => Promise<BridgeFactsDocument>;
  readonly readSourceLine: (rootDir: string, relativePath: string, line: number) => Promise<string>;
}

interface GuardCache {
  readonly version: 1;
  readonly serverDoc: BridgeFactsDocument;
  readonly clientDocs: readonly BridgeFactsDocument[];
  readonly boundaryFiles: readonly string[];
  readonly fileHashes: Readonly<Record<string, string>>;
}

interface GuardArguments {
  readonly claudeHook: boolean;
  readonly server: string | undefined;
  readonly client: string | undefined;
  readonly extraClients: readonly string[];
  readonly cache: string | undefined;
  readonly edited: string | undefined;
  readonly init: boolean;
  readonly strict: boolean;
  readonly format: AgentOutputFormat;
  readonly tsographBin: string;
}

interface TryArguments {
  readonly server: string;
  readonly clients: readonly string[];
  readonly strict: boolean;
  readonly format: AgentOutputFormat;
  readonly tsographBin: string;
}

const DEFAULT_MAX_DISPLAY_CALLS = 8;
const MAX_LINE_PREVIEW = 72;
const MAX_PRODUCER_BUFFER = 20 * 1024 * 1024;

/** `routes` 문서를 내는 자매 프로듀서다. schemagraph는 `routes`가 없어 빠진다. */
export type RouteProducer =
  | 'gartograph' | 'rustograph' | 'pythograph' | 'dartograph' | 'cartograph' | 'kartograph' | 'tsograph';

/**
 * 매니페스트와 프로듀서의 우선순위 표다. 여러 개가 있으면 먼저 적힌 쪽이 이긴다.
 * `package.json`은 다른 언어 저장소에도 도구용으로 흔히 놓이므로 마지막이다.
 */
const PRODUCER_MANIFESTS: ReadonlyArray<readonly [manifest: string, producer: RouteProducer]> = [
  ['go.mod', 'gartograph'],
  ['Cargo.toml', 'rustograph'],
  ['pyproject.toml', 'pythograph'],
  ['requirements.txt', 'pythograph'],
  ['manage.py', 'pythograph'],
  ['pubspec.yaml', 'dartograph'],
  ['Package.swift', 'cartograph'],
  ['build.gradle.kts', 'kartograph'],
  ['build.gradle', 'kartograph'],
  ['package.json', 'tsograph'],
];

/** 디렉터리 바로 아래의 매니페스트로 프로듀서를 고른다. 없으면 추측하지 않고 실패한다. */
export async function detectProjectProducer(
  dir: string,
  statPath: GuardDependencies['statPath'],
): Promise<RouteProducer> {
  for (const [manifest, producer] of PRODUCER_MANIFESTS) {
    if (await statPath(join(dir, manifest)) === 'file') return producer;
  }
  throw new Error(
    `No supported project manifest in ${dir} (looked for ${PRODUCER_MANIFESTS.map(([name]) => name).join(', ')}); `
    + 'pass the project root or a bridge-facts JSON file.\n',
  );
}

/** 프로듀서마다 다른 `routes` 인자를 만든다. `--tsograph`는 tsograph에만 적용한다. */
export function buildProducerCommand(
  producer: RouteProducer,
  projectDir: string,
  role: 'server' | 'client',
  tsographBin: string,
): { readonly command: string; readonly args: readonly string[] } {
  switch (producer) {
    case 'gartograph':
    case 'rustograph':
      return { command: producer, args: ['routes', '--role', role, '--dir', projectDir] };
    case 'cartograph':
    case 'dartograph':
      if (role === 'server') {
        throw new Error(
          `${producer} extracts client route calls only, so ${projectDir} cannot be the server; `
          + 'pass a server bridge-facts JSON file instead.\n',
        );
      }
      // cartograph에는 --role이 없다. dartograph는 --project를 줘야 pub workspace에서도 경로가 이 디렉터리 기준이다.
      return producer === 'cartograph'
        ? { command: producer, args: ['routes', '--project', projectDir] }
        : { command: producer, args: ['routes', '--role', role, '--project', projectDir, projectDir] };
    case 'pythograph':
    case 'kartograph':
      return { command: producer, args: ['routes', '--role', role, '--project', projectDir] };
    case 'tsograph': {
      const args = ['routes', '--role', role, '--project', projectDir];
      return tsographBin.endsWith('.js') || tsographBin.endsWith('.mjs')
        ? { command: process.execPath, args: [tsographBin, ...args] }
        : { command: tsographBin, args };
    }
  }
}

/** 프로덕션 CLI가 사용하는 기본 의존성 구현이다. */
export function createDefaultGuardDependencies(
  readTextFile: ReadTextFile,
  writeTextFile: WriteTextFile,
): GuardDependencies {
  const statPath: GuardDependencies['statPath'] = async (target) => {
    try {
      const entry = await stat(target);
      return entry.isDirectory() ? 'directory' : 'file';
    } catch {
      return 'missing';
    }
  };
  return {
    readTextFile,
    writeTextFile,
    statPath,
    extractRoutes: async (projectDir, role, tsographBin) => {
      const producer = await detectProjectProducer(projectDir, statPath);
      const { command, args } = buildProducerCommand(producer, projectDir, role, tsographBin);
      const { stdout } = await execFileAsync(command, args, {
        encoding: 'utf8',
        maxBuffer: MAX_PRODUCER_BUFFER,
      });
      return parseBridgeFactsDocument(JSON.parse(stdout) as unknown);
    },
    readSourceLine: async (rootDir, relativePath, line) => {
      if (line <= 0 || relativePath.trim().length === 0) return '';
      const candidates = [resolve(rootDir, relativePath), relativePath];
      for (const candidate of candidates) {
        try {
          const text = await readTextFile(candidate, MAX_INPUT_TEXT_LENGTH);
          const lines = text.split('\n');
          return (lines[line - 1] ?? '').trim().slice(0, MAX_LINE_PREVIEW);
        } catch {
          // 다음 후보 경로를 시도한다.
        }
      }
      return '';
    },
  };
}

/**
 * `isthmus guard` — 데몬 없는 파일 해시 기반 편집 후 계약 파손 가드다.
 *
 * 경계 파일이 아니거나 내용 해시가 그대로면 즉시 0바이트로 종료한다. 경계 파일이 바뀌었을 때만
 * `createHttpSurfaceDiff`로 클라이언트 깨짐을 판정해, 깨짐이 없으면 0바이트 침묵, 깨짐이 있을 때만
 * 5~12줄 압축 경고 패킷을 출력한다.
 */
export async function runGuardCommand(
  arguments_: readonly string[],
  dependencies: GuardDependencies,
): Promise<CommandResult> {
  const parsed = parseGuardArguments(arguments_);
  if (parsed === undefined) {
    return { standardOutput: '', standardError: `${guardUsage}\n`, exitCode: 64 };
  }
  if (parsed.claudeHook) {
    return { standardOutput: renderClaudeHookSnippet(), standardError: '', exitCode: 0 };
  }
  try {
    const serverPath = resolve(parsed.server!);
    const cachePath = resolve(parsed.cache!);
    const clientPath = parsed.client !== undefined ? resolve(parsed.client) : undefined;
    const cacheKind = await dependencies.statPath(cachePath);

    if (parsed.init || cacheKind === 'missing') {
      const serverDoc = await loadRouteDocument(serverPath, 'server', parsed.tsographBin, dependencies);
      const clientDocs = await loadClientDocuments(clientPath, parsed.extraClients, parsed.tsographBin, dependencies);
      const boundaryFiles = collectBoundaryFiles(serverPath, serverDoc);
      const fileHashes = await computeFileHashes(boundaryFiles, dependencies.readTextFile);
      const cache: GuardCache = {
        version: 1,
        serverDoc,
        clientDocs,
        boundaryFiles,
        fileHashes,
      };
      await dependencies.writeTextFile(cachePath, JSON.stringify(cache));
      if (parsed.format === 'json') {
        return {
          standardOutput: encodeSortedJson({ mode: 'init', boundaryFiles: boundaryFiles.length, clients: clientDocs.length }, true),
          standardError: '',
          exitCode: 0,
        };
      }
      return { standardOutput: '', standardError: '', exitCode: 0 };
    }

    const cacheText = await dependencies.readTextFile(cachePath, MAX_INPUT_TEXT_LENGTH);
    const cache = parseGuardCache(JSON.parse(cacheText) as unknown);
    if (cache === undefined) {
      return inputFailure('Guard cache is invalid; re-run with --init.');
    }

    if (parsed.edited !== undefined) {
      const editedPath = resolve(parsed.edited);
      const boundarySet = new Set(cache.boundaryFiles);
      if (!boundarySet.has(editedPath)) {
        return { standardOutput: '', standardError: '', exitCode: 0 };
      }
      const currentHash = await hashIfReadable(editedPath, dependencies.readTextFile);
      if (currentHash !== undefined && cache.fileHashes[editedPath] === currentHash) {
        return { standardOutput: '', standardError: '', exitCode: 0 };
      }
    }

    const afterServerDoc = await loadRouteDocument(serverPath, 'server', parsed.tsographBin, dependencies);
    const projectId = cache.serverDoc.project;
    const diffDoc = createHttpSurfaceDiff({
      before: [cache.serverDoc],
      after: [{ ...afterServerDoc, project: projectId }],
      clients: cache.clientDocs.map((doc) => ({ ...doc, project: projectId })),
    });

    const brokenCount = diffDoc.summary.brokenCalls + diffDoc.summary.reboundCalls;
    const exitCode = parsed.strict && brokenCount > 0 ? 1 : 0;
    if (parsed.format === 'json') {
      return { standardOutput: encodeSortedJson(diffDoc, true), standardError: '', exitCode };
    }
    const warning = await formatGuardWarningPacket(diffDoc, clientPath ?? serverPath, dependencies.readSourceLine);
    return { standardOutput: warning, standardError: '', exitCode };
  } catch (error) {
    return guardFailure(error);
  }
}

/**
 * `isthmus try <server> <client> [more-clients...]` — 설정 파일 없이 서버·클라이언트 HTTP 계약을 즉시 점검한다.
 */
export async function runTryCommand(
  arguments_: readonly string[],
  dependencies: GuardDependencies,
): Promise<CommandResult> {
  const parsed = parseTryArguments(arguments_);
  if (parsed === undefined) {
    return { standardOutput: '', standardError: `${tryUsage}\n`, exitCode: 64 };
  }
  try {
    const serverPath = resolve(parsed.server);
    const serverDoc = await loadRouteDocument(serverPath, 'server', parsed.tsographBin, dependencies);
    const clientDocs: BridgeFactsDocument[] = [];
    for (const entry of parsed.clients) {
      clientDocs.push(await loadRouteDocument(resolve(entry), 'client', parsed.tsographBin, dependencies));
    }
    const projectId = serverDoc.project;
    const normalizedClients = clientDocs.map((doc) => ({ ...doc, project: projectId }));
    const joinResult = joinBridgeDocuments([serverDoc, ...normalizedClients]);
    const scopes = joinResult.routes?.scopes ?? [];
    const allCalls = scopes.flatMap((scope) => scope.calls);
    const matchedCalls = allCalls.filter((c) => c.decl?.status === 'matched' || c.decl?.status === 'ambiguous').length;
    const unmatchedCalls = allCalls.filter((c) => c.decl?.status === 'missing' || c.decl?.status === 'near-miss');
    const methodMismatches = allCalls.filter((c) => c.decl?.status === 'method-mismatch');
    const brokenTotal = unmatchedCalls.length + methodMismatches.length;
    const exitCode = parsed.strict && brokenTotal > 0 ? 1 : 0;

    if (parsed.format === 'json') {
      return {
        standardOutput: encodeSortedJson({
          format: 'isthmus-try',
          version: 1,
          summary: {
            matchedCalls,
            unmatchedCalls: unmatchedCalls.length,
            methodMismatches: methodMismatches.length,
            limitations: joinResult.limitations.length,
          },
          unmatchedCalls: unmatchedCalls.map((call) => ({
            platform: call.endpoint.platform,
            method: call.method ?? call.endpoint.route?.method,
            template: call.template,
            location: call.endpoint.location,
            symbol: call.endpoint.symbol?.qualifiedName,
          })),
          methodMismatches: methodMismatches.map((call) => ({
            platform: call.endpoint.platform,
            method: call.method ?? call.endpoint.route?.method,
            template: call.template,
            location: call.endpoint.location,
            symbol: call.endpoint.symbol?.qualifiedName,
          })),
        }, true),
        standardError: '',
        exitCode,
      };
    }

    const firstClientRoot = resolve(parsed.clients[0]!);
    const lines: string[] = [];
    if (brokenTotal === 0) {
      lines.push(`[isthmus-try] OK: ${matchedCalls} client call(s) matched, 0 broken`);
    } else {
      lines.push(`[isthmus-try] FOUND ${brokenTotal} unmatched/mismatched call(s) (${matchedCalls} matched)`);
      const combined = [
        ...unmatchedCalls.map((c) => ({ reason: 'no-server-route', call: c })),
        ...methodMismatches.map((c) => ({ reason: 'method-mismatch', call: c })),
      ];
      for (const item of combined.slice(0, DEFAULT_MAX_DISPLAY_CALLS)) {
        const ep = item.call.endpoint;
        const locPath = ep.location?.path ?? '';
        const locLine = ep.location?.line ?? 1;
        const loc = locPath.length > 0 ? `${locPath}:${locLine}` : (ep.symbol?.qualifiedName ?? 'unknown');
        const preview = locPath.length > 0 ? await dependencies.readSourceLine(firstClientRoot, locPath, locLine) : '';
        const symName = ep.symbol?.qualifiedName ?? '';
        const extra = preview.length > 0 ? `  | ${preview}` : symName.length > 0 ? `  (${symName})` : '';
        lines.push(`  ✗ [${ep.platform}] ${item.call.method ?? '?'} ${item.call.template} (${item.reason}) <- ${loc}${extra}`);
      }
      if (combined.length > DEFAULT_MAX_DISPLAY_CALLS) {
        lines.push(`  ... +${combined.length - DEFAULT_MAX_DISPLAY_CALLS} more`);
      }
    }
    if (joinResult.limitations.length > 0) {
      lines.push(`unknown: ${joinResult.limitations.length} coverage gap(s) (re-run with --format json for details)`);
    }
    return { standardOutput: `${lines.join('\n')}\n`, standardError: '', exitCode };
  } catch (error) {
    return guardFailure(error);
  }
}

/** `isthmus diff --http` 결과를 에이전트용 5~12줄 압축 경고 패킷으로 렌더링한다. */
export async function formatGuardWarningPacket(
  diffDoc: HttpDiffDocument,
  clientRoot: string,
  readSourceLine: GuardDependencies['readSourceLine'],
): Promise<string> {
  const brokenCount = diffDoc.summary.brokenCalls;
  const reboundCount = diffDoc.summary.reboundCalls;
  if (brokenCount === 0 && reboundCount === 0) return '';

  const brokenEntries: NonNullable<HttpDiffDocument['findings'][number]['calls']>[number][] = [];
  const reboundEntries: NonNullable<HttpDiffDocument['findings'][number]['calls']>[number][] = [];
  let coverageGapCount = 0;

  for (const item of diffDoc.findings) {
    if (item.category === 'incompleteness') {
      coverageGapCount++;
      continue;
    }
    for (const callEntry of item.calls ?? []) {
      if (item.code.includes('rebound')) reboundEntries.push(callEntry);
      else brokenEntries.push(callEntry);
    }
  }

  const lines: string[] = [];
  lines.push(
    `[isthmus-guard] BREAKS ${brokenCount} client call(s) (${diffDoc.summary.provenBrokenCalls} proven)`
    + (reboundCount > 0 ? ` (+${reboundCount} rebound)` : ''),
  );
  for (const entry of brokenEntries.slice(0, DEFAULT_MAX_DISPLAY_CALLS)) {
    const call = entry.call;
    const locPath = call.location?.path ?? '';
    const locLine = call.location?.line ?? 1;
    const symName = call.symbol?.qualifiedName ?? '';
    const loc = locPath.length > 0 ? `${locPath}:${locLine}` : (symName || 'unknown');
    const preview = locPath.length > 0 ? await readSourceLine(clientRoot, locPath, locLine) : '';
    const tag = entry.before.quality === 'exact' ? '✗' : '?';
    const extra = preview.length > 0 ? `  | ${preview}` : symName.length > 0 ? `  (${symName})` : '';
    lines.push(`  ${tag} [${call.platform}] ${call.route?.method ?? '?'} ${call.route?.template ?? '?'} (${entry.after.status}) <- ${loc}${extra}`);
  }
  if (brokenEntries.length > DEFAULT_MAX_DISPLAY_CALLS) {
    lines.push(`  ... +${brokenEntries.length - DEFAULT_MAX_DISPLAY_CALLS} more`);
  }
  for (const entry of reboundEntries.slice(0, 3)) {
    const call = entry.call;
    const locStr = call.location !== undefined ? `${call.location.path}:${call.location.line}` : 'unknown';
    lines.push(`  ~ [${call.platform}] REBOUND ${call.route?.method ?? '?'} ${call.route?.template ?? '?'} <- ${locStr}`);
  }
  if (coverageGapCount > 0) {
    lines.push(`unknown: ${coverageGapCount} coverage gap(s) (run isthmus diff --http for full evidence)`);
  }
  lines.push('Action: update the broken caller(s) above or restore the previous route.');
  return `${lines.join('\n')}\n`;
}

function renderClaudeHookSnippet(): string {
  const snippet = {
    hooks: {
      PostToolUse: [
        {
          matcher: 'Edit|Write|MultiEdit',
          hooks: [
            {
              type: 'command',
              command:
                'npx --yes isthmus-cli guard --server ./server --client ./web --cache .cache/isthmus-guard.json --edited "$CLAUDE_FILE_PATH"',
            },
          ],
        },
      ],
    },
  };
  return `${JSON.stringify(snippet, null, 2)}\n`;
}

async function loadRouteDocument(
  targetPath: string,
  role: 'server' | 'client',
  tsographBin: string,
  dependencies: GuardDependencies,
): Promise<BridgeFactsDocument> {
  const kind = await dependencies.statPath(targetPath);
  if (kind === 'directory') {
    return dependencies.extractRoutes(targetPath, role, tsographBin);
  }
  if (kind === 'file') {
    const text = await dependencies.readTextFile(targetPath, MAX_INPUT_TEXT_LENGTH);
    return parseBridgeFactsDocument(JSON.parse(text) as unknown);
  }
  throw new Error(`Input path does not exist: ${targetPath}`);
}

async function loadClientDocuments(
  clientPath: string | undefined,
  extraClients: readonly string[],
  tsographBin: string,
  dependencies: GuardDependencies,
): Promise<BridgeFactsDocument[]> {
  const docs: BridgeFactsDocument[] = [];
  if (clientPath !== undefined) {
    docs.push(await loadRouteDocument(clientPath, 'client', tsographBin, dependencies));
  }
  for (const extra of extraClients) {
    docs.push(await loadRouteDocument(resolve(extra), 'client', tsographBin, dependencies));
  }
  if (docs.length === 0) {
    throw new Error('At least one client (--client or --extra-clients) is required.');
  }
  if (docs.length + 2 > MAX_DOCUMENTS_PER_JOIN) {
    throw new Error(`Client inputs exceed the ${MAX_DOCUMENTS_PER_JOIN} document limit.`);
  }
  return docs;
}

function collectBoundaryFiles(serverRoot: string, serverDoc: BridgeFactsDocument): string[] {
  const files = new Set<string>();
  for (const fact of serverDoc.facts) {
    const locPath = fact.location?.path;
    if (locPath !== undefined && locPath.length > 0) files.add(resolve(serverRoot, locPath));
  }
  return [...files].sort();
}

async function computeFileHashes(
  files: readonly string[],
  readTextFile: ReadTextFile,
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const file of files) {
    const digest = await hashIfReadable(file, readTextFile);
    if (digest !== undefined) hashes[file] = digest;
  }
  return hashes;
}

async function hashIfReadable(
  filePath: string,
  readTextFile: ReadTextFile,
): Promise<string | undefined> {
  try {
    const text = await readTextFile(filePath, MAX_INPUT_TEXT_LENGTH);
    return createHash('sha256').update(text, 'utf8').digest('hex');
  } catch {
    return undefined;
  }
}

function parseGuardCache(value: unknown): GuardCache | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.clientDocs) || !Array.isArray(record.boundaryFiles)) {
    return undefined;
  }
  if (typeof record.fileHashes !== 'object' || record.fileHashes === null) return undefined;
  try {
    const serverDoc = parseBridgeFactsDocument(record.serverDoc);
    const clientDocs = record.clientDocs.map((doc) => parseBridgeFactsDocument(doc));
    const boundaryFiles = record.boundaryFiles.filter((f): f is string => typeof f === 'string');
    const fileHashes: Record<string, string> = {};
    for (const [k, v] of Object.entries(record.fileHashes as Record<string, unknown>)) {
      if (typeof v === 'string') fileHashes[k] = v;
    }
    return { version: 1, serverDoc, clientDocs, boundaryFiles, fileHashes };
  } catch {
    return undefined;
  }
}

export function parseGuardArguments(arguments_: readonly string[]): GuardArguments | undefined {
  if (arguments_[0] !== 'guard') return undefined;
  let claudeHook = false;
  let server: string | undefined;
  let client: string | undefined;
  const extraClients: string[] = [];
  let cache: string | undefined;
  let edited: string | undefined;
  let init = false;
  let strict = false;
  let format: AgentOutputFormat = 'agent';
  let tsographBin = 'tsograph';

  for (let i = 1; i < arguments_.length; i++) {
    const arg = arguments_[i]!;
    if (arg === '--claude-hook') {
      claudeHook = true;
    } else if (arg === '--init') {
      init = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--server' || arg === '--client' || arg === '--cache' || arg === '--edited' || arg === '--format' || arg === '--tsograph') {
      const value = arguments_[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith('-')) return undefined;
      i++;
      if (arg === '--server') { if (server !== undefined) return undefined; server = value; }
      else if (arg === '--client') { if (client !== undefined) return undefined; client = value; }
      else if (arg === '--cache') { if (cache !== undefined) return undefined; cache = value; }
      else if (arg === '--edited') { if (edited !== undefined) return undefined; edited = value; }
      else if (arg === '--tsograph') { tsographBin = value; }
      else if (arg === '--format') {
        if (value !== 'agent' && value !== 'json') return undefined;
        format = value;
      }
    } else if (arg === '--extra-clients') {
      let added = 0;
      while (i + 1 < arguments_.length && !arguments_[i + 1]!.startsWith('-')) {
        extraClients.push(arguments_[++i]!);
        added++;
      }
      if (added === 0) return undefined;
    } else {
      return undefined;
    }
  }

  if (claudeHook) {
    return arguments_.length === 2
      ? { claudeHook: true, server: undefined, client: undefined, extraClients, cache: undefined, edited: undefined, init, strict, format, tsographBin }
      : undefined;
  }
  if (server === undefined || cache === undefined) return undefined;
  if (client === undefined && extraClients.length === 0 && init) return undefined;
  return { claudeHook: false, server, client, extraClients, cache, edited, init, strict, format, tsographBin };
}

export function parseTryArguments(arguments_: readonly string[]): TryArguments | undefined {
  if (arguments_[0] !== 'try') return undefined;
  const positionals: string[] = [];
  let strict = false;
  let format: AgentOutputFormat = 'agent';
  let tsographBin = 'tsograph';

  for (let i = 1; i < arguments_.length; i++) {
    const arg = arguments_[i]!;
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--format' || arg === '--tsograph') {
      const value = arguments_[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith('-')) return undefined;
      i++;
      if (arg === '--tsograph') tsographBin = value;
      else if (value === 'agent' || value === 'json') format = value;
      else return undefined;
    } else if (arg.startsWith('-')) {
      return undefined;
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length < 2 || positionals.length > MAX_DOCUMENTS_PER_JOIN) return undefined;
  return {
    server: positionals[0]!,
    clients: positionals.slice(1),
    strict,
    format,
    tsographBin,
  };
}

function guardFailure(error: unknown): CommandResult {
  if (isInputSizeRejection(error)) return inputFailure('Input file exceeds the allowed size limit.');
  if (isJsonParseFailure(error)) return inputFailure('Input JSON could not be parsed.');
  const base = inputFailureResult(error);
  if (base !== undefined) return base;
  if (error instanceof Error) return inputFailure(error.message);
  return internalError();
}
