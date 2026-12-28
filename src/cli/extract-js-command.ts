/**
 * `isthmus extract-js` — React Native 호출 측 bridge-facts 생산자다.
 *
 * JS/TS 파일(또는 그 파일을 담은 디렉터리)을 토큰 스캔해 정적 모듈·컴포넌트
 * 이름과 바인딩 해석이 끝난 메서드 호출을 bridge-facts v1 문서로 낸다.
 * 해석이 멈춘 곳은 limitations로만 보고한다 — 문서를 거짓으로 완전하게
 * 만들지 않는다.
 */

import { sep } from 'node:path';
import { compareStrings } from '../compare.ts';
import { parseMessageBridgeDocument } from '../exchange/messages.ts';
import { BridgeFactsValidationError, isProjectRelativePath, MAX_FACTS_PER_DOCUMENT, parseBridgeFactsDocument } from '../exchange/parse.ts';
import {
  createJsFactsDocument,
  JS_SOURCE_EXTENSIONS,
} from '../extract/js-document.ts';
import { FactBudgetError } from '../extract/fact-budget.ts';
import { encodeSortedJson } from '../report/sorted-json.ts';
import {
  inputFailure,
  internalError,
  isInputSizeRejection,
  MAX_INPUT_TEXT_LENGTH,
  MAX_TOTAL_INPUT_TEXT_LENGTH,
  type Clock,
  type CommandResult,
  type ReadTextFile,
} from './command-support.ts';
import { parseCommandArguments } from './parse-arguments.ts';
import { createJsEventFactsDocument } from '../extract/js-events.ts';

/** 디렉터리 항목 — 워커가 경로 종류를 다시 질의하지 않게 타입을 함께 준다. */
export interface JsDirectoryEntry {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  /** 심볼릭 링크인지다. 링크는 `isFile`·`isDirectory`가 모두 거짓이다. */
  readonly isSymbolicLink?: boolean;
}

/** extract-js가 필요로 하는 최소 파일시스템 표면이다. */
export interface ExtractJsFileSystem {
  /** 경로 종류를 돌려준다 — 없으면 'missing'. */
  readonly statPath: (path: string) => Promise<'file' | 'directory' | 'missing'>;
  /** 디렉터리의 바로 아래 항목들을 나열한다. */
  readonly listDirectory: (path: string) => Promise<readonly JsDirectoryEntry[]>;
  /** 심볼릭 링크·`..`를 풀어 절대 경로로 만든다. */
  readonly realPath: (path: string) => Promise<string>;
}

/** 스캔 대상 확장자 집합이다. */
const jsExtensions = new Set<string>(JS_SOURCE_EXTENSIONS);

/** 어디에 있든 조용히 건너뛰는 디렉터리다 — 종속성, VCS 내부, 도구 캐시이며 프로젝트의 소스가 아니다. */
const EXCLUDED_DIRECTORIES = new Set([
  'node_modules', '.git', '.svn', '.hg', '.expo', '.next', '.turbo',
]);

/**
 * 빌드 산출물의 관례적 이름이다. `--project`로 받은 루트 바로 아래에서는 조용히 건너뛰고, 그 밖의 곳에서는 소스 폴더일 수도
 * 있어 건너뛴 수를 한계로 알린다. 점으로 시작하는 디렉터리도 같다.
 */
const BUILD_DIRECTORIES = new Set(['dist', 'build', 'coverage', 'out']);

/** 한 번의 호출이 받을 수 있는 입력 경로 수 상한이다. */
const MAX_INPUT_PATHS = 256;
/** 스캔 대상 파일 수 상한이다. */
const MAX_SCANNED_FILES = 10_000;
/** 한 번의 호출이 열거하는 디렉터리 항목 수 상한이다. JS/TS가 아닌 파일만 많은 트리도 끝을 보장한다. */
const MAX_DIRECTORY_ENTRIES = 200_000;
/** 입력 디렉터리 아래로 내려가는 깊이 상한이다. */
const MAX_DIRECTORY_DEPTH = 64;

/**
 * extract-js 인자를 실행해 프로세스에 독립적인 결과를 반환한다.
 *
 * 성공 시 정렬된 bridge-facts JSON을 stdout에 쓴다. 입력 실패는 원인 종류와
 * 해결 방향을 담은 코드 2, 잘못된 호출은 사용법과 코드 64다. 문서 생성 중 분류하지
 * 못한 예외는 입력 원문·경로 없는 내부 오류 코드 2다.
 */
export async function runExtractJsCommand(
  arguments_: readonly string[],
  fileSystem: ExtractJsFileSystem,
  readSource: ReadTextFile,
  now: Clock = () => new Date(),
  version?: string,
): Promise<CommandResult> {
  if (arguments_[0] !== 'extract-js') return usageError();
  const options = parseCommandArguments(arguments_.slice(1), ['--project'], ['--events']);
  if (options === undefined) return usageError();
  const { positionals, valueFlags } = options;
  if (positionals.length === 0 || positionals.length > MAX_INPUT_PATHS) {
    return usageError();
  }

  const roots = await Promise.all(
    positionals.map((input) => safeRealPath(fileSystem, input)),
  );
  const missingIndex = roots.findIndex((path) => path === undefined);
  if (missingIndex !== -1) {
    return inputFailure(
      `Unable to read extract-js input ${missingIndex + 1}; `
      + 'check that the file or directory exists and is readable.\n',
    );
  }

  const projectFlag = valueFlags.get('--project');
  let projectRoot: string;
  if (projectFlag !== undefined) {
    const root = await safeRealPath(fileSystem, projectFlag);
    if (root === undefined || await fileSystem.statPath(root) !== 'directory') {
      return inputFailure(
        'extract-js --project does not name a readable directory; '
        + 'pass the project root that contains the inputs.\n',
      );
    }
    projectRoot = normalizeSeparators(root);
  } else {
    projectRoot = await commonAncestor(roots as string[], fileSystem);
  }

  const discovered: { path: string; text: string }[] = [];
  const walk: WalkState = {
    ...(projectFlag === undefined ? {} : { projectRoot }), roots: new Set((roots as string[]).map(normalizeSeparators)), entries: 0,
    skippedDirectories: new Set(), skippedLinks: new Set(),
  };
  for (const [index, absolute] of (roots as string[]).entries()) {
    const kind = await fileSystem.statPath(absolute);
    if (kind === 'missing') {
      return inputFailure(
        `Unable to read extract-js input ${index + 1}; `
        + 'check that the file or directory exists and is readable.\n',
      );
    }
    let candidates: string[];
    try {
      candidates = kind === 'directory'
        ? await walkDirectory(
          fileSystem, absolute, MAX_SCANNED_FILES - discovered.length, walk)
        : [absolute];
    } catch (error) {
      if (error instanceof DirectoryBudgetError) {
        return inputFailure(
          `extract-js input ${index + 1} exceeds ${MAX_DIRECTORY_ENTRIES} directory entries or `
          + `${MAX_DIRECTORY_DEPTH} levels; narrow the scanned directories.\n`,
        );
      }
      return inputFailure(
        `Unable to list extract-js input ${index + 1}; `
        + 'check that the directory is readable.\n',
      );
    }
    for (const candidate of candidates) {
      if (!isJsSource(candidate)) {
        if (kind === 'file') {
          return inputFailure(
            `extract-js input ${index + 1} is not a JS/TS source file; `
            + 'pass .js/.ts/.jsx/.tsx sources or a directory containing them.\n',
          );
        }
        continue;
      }
      const relative = relativize(candidate, projectRoot);
      if (relative === undefined || relative === '') {
        return inputFailure(
          `extract-js input ${index + 1} escapes the project root; `
          + 'pass --project that contains every input.\n',
        );
      }
      // 계약이 거부하는 경로(`A:photo.js` 같은 드라이브 문법, 제어 문자)로는 소비할 수 없는 문서가 된다. 이름은 싣지 않는다.
      if (!isProjectRelativePath(relative)) {
        return inputFailure(
          `extract-js input ${index + 1} contains a source file (${discovered.length + 1}) whose path cannot be recorded in `
          + 'bridge facts; rename paths that start with a drive prefix or contain control characters.\n',
        );
      }
      discovered.push({ path: relative, text: '' });
      if (discovered.length > MAX_SCANNED_FILES) {
        return inputFailure(
          `extract-js input set exceeds ${MAX_SCANNED_FILES} files; `
          + 'narrow the scanned directories.\n',
        );
      }
    }
  }

  // 같은 파일이 여러 입력에서 발견돼도 한 번만 스캔한다. --events 문서는 이 순서를
  // 그대로 쓰므로 로캘과 무관한 코드 단위 순서로 정렬한다.
  const ordered = [...new Map(discovered.map((f) => [f.path, f])).values()]
    .sort((left, right) => compareStrings(left.path, right.path));
  const sourceSizeFailure = inputFailure(
    'extract-js input set exceeds the source size limits; '
    + 'narrow the scanned directories.\n',
  );
  let totalLength = 0;
  for (const file of ordered) {
    let text: string;
    try {
      // 파일 하나의 상한과 남은 합계 예산 중 작은 값이다. 그 길이를 넘을 수밖에 없는 파일은 읽지 않고 거부된다.
      text = await readSource(`${projectRoot}/${file.path}`,
        Math.min(MAX_INPUT_TEXT_LENGTH, MAX_TOTAL_INPUT_TEXT_LENGTH - totalLength));
    } catch (error) {
      if (isInputSizeRejection(error)) return sourceSizeFailure;
      return inputFailure(
        `Unable to read extract-js source ${file.path}; `
        + 'check that the file exists and is readable.\n',
      );
    }
    totalLength += text.length;
    if (
      text.length > MAX_INPUT_TEXT_LENGTH ||
      totalLength > MAX_TOTAL_INPUT_TEXT_LENGTH
    ) {
      return sourceSizeFailure;
    }
    file.text = text;
  }

  if (version === undefined) {
    return {
      standardOutput: '',
      standardError: 'Unable to read package metadata.\n',
      exitCode: 2,
    };
  }
  const outputFailure = inputFailure(
    `extract-js result exceeds ${MAX_FACTS_PER_DOCUMENT} facts or the document size limit; `
    + 'narrow the scanned directories.\n',
  );
  try {
    const events = options.booleanFlags.has('--events');
    const document = (events ? createJsEventFactsDocument : createJsFactsDocument)(
      ordered, version, now().toISOString(), projectRoot,
      { directories: walk.skippedDirectories.size, links: walk.skippedLinks.size },
      { facts: MAX_FACTS_PER_DOCUMENT, characters: MAX_INPUT_TEXT_LENGTH },
    );
    // 소비자의 파서로 먼저 읽어, 다음 명령이 거부할 문서를 성공으로 내지 않는다.
    if (events) parseMessageBridgeDocument(document);
    else parseBridgeFactsDocument(document);
    const encoded = encodeSortedJson(document);
    if (encoded.length > MAX_INPUT_TEXT_LENGTH) return outputFailure;
    return { standardOutput: encoded, standardError: '', exitCode: 0 };
  } catch (error) {
    if (error instanceof FactBudgetError) return outputFailure;
    if (error instanceof BridgeFactsValidationError) {
      return inputFailure(
        'extract-js cannot describe these inputs as valid bridge facts; '
        + 'check the project path and file names for unsupported characters.\n',
      );
    }
    // 스캔 결함이 그대로 던져지면 Node가 설치 경로가 든 스택을 쓰고 문서화되지 않은
    // 코드 1로 끝난다. 다른 명령처럼 원문·경로 없는 내부 오류 코드 2로 바꾼다.
    return internalError();
  }
}

/** 모든 입력의 탐색이 함께 쓰는 상태다. */
interface WalkState {
  /** `--project`로 받은 루트다. 생략하면 실제 루트를 모르므로 없다 — 건너뛴 디렉터리를 모두 센다. */
  readonly projectRoot?: string;
  /** 사용자가 직접 넘긴 입력의 실제 경로다. */
  readonly roots: ReadonlySet<string>;
  /** 지금까지 열거한 디렉터리 항목 수다. */
  entries: number;
  readonly skippedDirectories: Set<string>;
  readonly skippedLinks: Set<string>;
}

/** 디렉터리 항목 수나 깊이의 상한을 넘었다. */
class DirectoryBudgetError extends Error {}

/**
 * 디렉터리 아래 JS/TS 파일을 재귀로 모은다. 실패는 빈 목록이 아니라 던진다.
 *
 * `budget`은 아직 받을 수 있는 파일 수다 — 거대한 트리 전체를 열거한 뒤에야
 * 상한 오류를 내지 않도록 예산을 넘으면 즉시 멈추고 호출자가 상한을 보고한다.
 *
 * 건너뛴 디렉터리와 링크는 `state`에 경로로 모은다 — 겹친 입력이 같은 곳을 두 번 지나도 한 번만 세고, 사용자가 직접
 * 넘긴 디렉터리는 어차피 읽으므로 건너뛴 것이 아니다.
 */
async function walkDirectory(
  fileSystem: ExtractJsFileSystem,
  directory: string,
  budget: number,
  state: WalkState,
): Promise<string[]> {
  const found: string[] = [];
  const pending = [{ path: directory, depth: 0 }];
  while (pending.length > 0 && found.length <= budget) {
    const { path: current, depth } = pending.pop()!;
    if (depth > MAX_DIRECTORY_DEPTH) throw new DirectoryBudgetError();
    let entries: readonly JsDirectoryEntry[];
    try {
      entries = await fileSystem.listDirectory(current);
    } catch (error) {
      throw new Error(`listDirectory failed: ${current}`, { cause: error });
    }
    state.entries += entries.length;
    if (state.entries > MAX_DIRECTORY_ENTRIES) throw new DirectoryBudgetError();
    const atProjectRoot = normalizeSeparators(current) === state.projectRoot;
    for (const entry of [...entries]
      .sort((left, right) => compareStrings(left.name, right.name))) {
      const child = `${current}/${entry.name}`;
      if (entry.isDirectory) {
        if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
        if (BUILD_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) {
          const skipped = normalizeSeparators(child);
          if (!atProjectRoot && !state.roots.has(skipped)) state.skippedDirectories.add(skipped);
          continue;
        }
        pending.push({ path: child, depth: depth + 1 });
      } else if (entry.isSymbolicLink === true) {
        // 링크는 따라가지 않는다 — 프로젝트 밖이거나 순환일 수 있다. 소스를 담을 수 있는 링크만 센다. 대상을
        // 확인하지 못한 링크(끊긴 링크, 권한 없음)는 `shared.v2`처럼 디렉터리였을 수 있어 이름과 무관하게 센다.
        if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
        const target = await fileSystem.statPath(child);
        if (target !== 'file' || isJsSource(entry.name)) {
          state.skippedLinks.add(normalizeSeparators(child));
        }
      } else if (entry.isFile && isJsSource(entry.name)) {
        found.push(child);
      }
    }
  }
  return found;
}

/**
 * `--project` 없이 입력들의 공통 조상 디렉터리를 찾는다.
 *
 * 파일 입력은 디렉터리로 접고, 모든 입력을 포함하는 가장 깊은 공통
 * 디렉터리를 고른다. 프로젝트 밖 경로가 facts의 상대 경로를 깨지 않게 한다.
 */
async function commonAncestor(
  absolutePaths: readonly string[],
  fileSystem: ExtractJsFileSystem,
): Promise<string> {
  const roots: string[] = [];
  for (const absolute of absolutePaths) {
    const normalized = normalizeSeparators(absolute);
    const isFile = await fileSystem.statPath(absolute) === 'file';
    roots.push(isFile ? normalized.slice(0, normalized.lastIndexOf('/')) : normalized);
  }
  let common = roots[0] ?? '/';
  for (const candidate of roots.slice(1)) {
    while (candidate !== common && !candidate.startsWith(`${common}/`)) {
      const parent = common.slice(0, common.lastIndexOf('/'));
      if (parent === '' || parent === common) {
        common = '/';
        break;
      }
      common = parent;
    }
  }
  return common;
}

/** 절대 경로를 프로젝트 상대 POSIX 경로로 바꾼다. 루트 밖이면 undefined다. */
function relativize(absolute: string, projectRoot: string): string | undefined {
  const normalized = normalizeSeparators(absolute);
  const root = normalizeSeparators(projectRoot);
  if (root === '/') return normalized.replace(/^\/+/, '');
  if (normalized === root) return '';
  if (!normalized.startsWith(`${root}/`)) return undefined;
  return normalized.slice(root.length + 1);
}

/** 스캔 대상 확장자 여부다. */
function isJsSource(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot !== -1 && jsExtensions.has(path.slice(dot + 1));
}

/**
 * OS 경로 구분자를 계약이 요구하는 `/`로 통일한다.
 *
 * `\`는 POSIX에서 유효한 파일명 문자이므로 구분자가 `\`인 플랫폼에서만
 * 바꾼다 — 무조건 치환하면 `a\b.ts` 같은 합법 파일명이 깨진다.
 */
function normalizeSeparators(path: string): string {
  return sep === '\\' ? path.replace(/\\/g, '/') : path;
}

/** realpath가 던지는 입력을 경로 없는 undefined로 정규화한다. */
async function safeRealPath(
  fileSystem: ExtractJsFileSystem,
  path: string,
): Promise<string | undefined> {
  try {
    return await fileSystem.realPath(path);
  } catch {
    return undefined;
  }
}

/** 잘못된 CLI 호출을 경로 없는 사용법과 코드 64로 바꾼다. */
function usageError(): CommandResult {
  return {
    standardOutput: '',
    standardError: `${extractJsUsage}\n`,
    exitCode: 64,
  };
}

/** extract-js 명령의 한 줄 사용법이다. */
export const extractJsUsage =
  'Usage: isthmus extract-js <file-or-dir> [more...] [--project <dir>] [--events]';
