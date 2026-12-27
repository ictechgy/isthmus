import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * 한 checkout에서 base와 head를 차례로 수집할 때, base 수집이 작업 트리와 git 메타데이터에 남긴 변화를 찾아 되돌린다.
 *
 * 문서의 `project`가 checkout 경로라 두 시점을 다른 경로의 worktree로 나눌 수 없다. 대신 수집 전 목록과 비교해 새로 생긴
 * 것만 지운다. 수집 전부터 있던 추적하지 않는 파일(설치한 의존성 등)은 사용자 것이므로 지우거나 되돌리지 않고, 바뀌었으면
 * 호출자가 실패로 끝내도록 알린다.
 *
 * 경로는 바이트를 보존하려고 latin1 문자열로 다룬다(UTF-8이 아닌 파일 이름도 같은 이름으로 다시 연다).
 */

/** 목록에 담는 항목 상한이다. */
const MAX_ENTRIES = 2_000_000;

/** 목록 상한 초과나 읽을 수 없는 트리다. 호출자가 자기 단계 오류로 감싼다. */
export class SnapshotError extends Error {}

/** UTF-8 경로를 바이트 보존 표기로 바꾼다. */
function encodePath(path) { return Buffer.from(path, 'utf8').toString('latin1'); }

/** 바이트 보존 표기의 경로를 파일 API 인자로 바꾼다. */
function bytes(root, path) { return Buffer.concat([Buffer.from(`${root}/`, 'utf8'), Buffer.from(path, 'latin1')]); }

/** `root` 안에 있는 경로면 root 기준 상대 경로(바이트 보존 표기), 아니면 undefined다. */
function insideRoot(root, path) {
  const part = relative(root, resolve(path));
  return part === '' || isAbsolute(part) || part.split(sep)[0] === '..' ? undefined : encodePath(part.split(sep).join('/'));
}

/**
 * 작업 트리의 모든 항목과 그 상태 표식이다. 링크는 따라가지 않고 `.git`은 뺀다(메타데이터는 {@link readGitMetadata}).
 * @param {string} root checkout 경로
 * @param {string[]} excluded 비교하지 않을 경로(Action 자신의 출력 디렉터리)
 * @returns {Map<string, string>} 상대 경로 → 상태 표식
 */
export function snapshotTree(root, excluded = []) {
  const skipped = new Set(excluded.flatMap((path) => insideRoot(root, path) ?? []));
  const entries = new Map();
  const pending = [''];
  while (pending.length > 0) {
    const directory = pending.pop();
    let names;
    try { names = readdirSync(bytes(root, directory), { encoding: 'latin1' }); }
    catch { throw new SnapshotError('A directory in the checkout could not be read.'); }
    for (const name of names) {
      const path = directory === '' ? name : `${directory}/${name}`;
      if (name === '.git' || skipped.has(path)) continue;
      const stat = lstatSync(bytes(root, path), { bigint: true, throwIfNoEntry: false });
      if (stat === undefined) continue;
      if (entries.size >= MAX_ENTRIES) throw new SnapshotError(`The checkout has more than ${MAX_ENTRIES} entries.`);
      if (stat.isDirectory()) { entries.set(path, 'directory'); pending.push(path); }
      else entries.set(path, `${stat.mode}:${stat.ino}:${stat.size}:${stat.mtimeNs}`);
    }
  }
  return entries;
}

/**
 * 수집 뒤 새로 생긴 항목을 지우고, 바뀐 추적 파일도 지운다(호출자가 `git checkout --force`로 다시 쓴다).
 * @param {string} root checkout 경로
 * @param {Map<string, string>} before 수집 전 {@link snapshotTree}
 * @param {string[]} tracked 수집 **전** index가 추적하던 경로다. 수집 뒤 index를 쓰면 생산자가 `git add`한 사용자 파일을 추적 파일로 보고 지운다
 * @param {string[]} excluded 비교하지 않을 경로
 * @param {string[] | undefined} blocking 주면 이 추적 경로들의 checkout을 막는 새 항목만 지우고 나머지는 남긴다
 * @returns {{removed: number, unrecoverable: number}} 지운 새 항목 수와, 되돌릴 수 없는(추적하지 않던) 변경 수
 */
export function discardChanges(root, before, tracked, excluded = [], blocking = undefined) {
  const blocks = blocking === undefined ? () => true : blockingEntries(blocking.map(encodePath));
  const trackedPaths = new Set(tracked.map(encodePath));
  const after = snapshotTree(root, excluded);
  const added = [...after.keys()].filter((path) => !before.has(path) && blocks(path, after.get(path))).sort();
  let removed = 0;
  let last;
  for (const path of added) {
    // 정렬하면 디렉터리가 자기 내용보다 앞에 온다. 지운 디렉터리 안은 다시 지우지 않는다.
    if (last !== undefined && path.startsWith(`${last}/`)) continue;
    rmSync(bytes(root, path), { recursive: true, force: true });
    removed += 1;
    last = path;
  }
  let unrecoverable = 0;
  for (const [path, state] of before) {
    const current = after.get(path);
    if (current === state) continue;
    if (trackedPaths.has(path)) rmSync(bytes(root, path), { recursive: true, force: true });
    // 추적 파일이 모두 지워져 사라진 디렉터리는 checkout이 다시 만든다.
    else if (state !== 'directory' || current !== undefined) unrecoverable += 1;
  }
  return { removed, unrecoverable };
}

/**
 * 새 항목이 추적 경로의 checkout을 막는지 보는 판정이다: 추적 파일 자리에 있거나, 그 상위 디렉터리 자리에 있는 파일이거나,
 * 추적 파일 자리의 디렉터리 안에 있다(그 디렉터리는 수집한 commit이 추적해 새 항목이 아닐 수 있다).
 */
function blockingEntries(tracked) {
  const files = new Set(tracked);
  const directories = new Set();
  for (const path of files) {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const directory = path.slice(0, at);
      if (directories.has(directory)) break;
      directories.add(directory);
    }
  }
  const insideFile = (path) => {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      if (files.has(path.slice(0, at))) return true;
    }
    return false;
  };
  return (path, state) => files.has(path) || (state !== 'directory' && directories.has(path)) || insideFile(path);
}

/**
 * git 조회·checkout의 동작을 바꾸는 메타데이터 파일의 현재 내용이다. hook은 호출마다 꺼지므로 담지 않는다.
 * @param {{gitDirectory: string, commonDirectory: string}} directories
 * @returns {{path: string, content: Buffer | undefined}[]}
 */
export function readGitMetadata({ gitDirectory, commonDirectory }) {
  const paths = [join(commonDirectory, 'config'), join(gitDirectory, 'config.worktree'),
    ...[...new Set([gitDirectory, commonDirectory])].flatMap((directory) =>
      ['attributes', 'exclude', 'sparse-checkout'].map((name) => join(directory, 'info', name)))];
  return paths.map((path) => ({ path, content: readOptional(path) }));
}

/**
 * index와 그 잠금 파일의 현재 내용이다. {@link restoreGitMetadata}로 되돌리면 생산자의 `git add`·`git rm --cached`가
 * 없던 일이 되고, 끊긴 git이 남긴 잠금 파일도 지워진다.
 * @param {string} gitDirectory worktree의 git 디렉터리
 * @returns {{path: string, content: Buffer | undefined | null}[]}
 */
export function readGitIndex(gitDirectory) {
  return ['index', 'index.lock'].map((name) => {
    const path = join(gitDirectory, name);
    return { path, content: readOptional(path) };
  });
}

/** 바뀐 메타데이터 파일을 기록한 내용으로 되돌린다. 없던 파일은 지우고, 처음부터 읽을 수 없던 것은 건드리지 않는다. */
export function restoreGitMetadata(records) {
  for (const { path, content } of records) {
    if (content === null) continue;
    const current = readOptional(path);
    if (content === undefined ? current === undefined : current?.equals(content)) continue;
    rmSync(path, { recursive: true, force: true });
    if (content === undefined) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

/** 파일 내용이다. 없으면 undefined, 읽을 수 없으면(디렉터리 등) 빈 내용으로 보지 않고 null이다. */
function readOptional(path) {
  try { return readFileSync(path); }
  catch (error) { return error.code === 'ENOENT' ? undefined : null; }
}
