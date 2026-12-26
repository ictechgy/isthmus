import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CONFIG_NAMES_QUERY, filterDriverNames, GitIsolationError, isolatedGitArguments, isolatedGitEnvironment, lazyFetchArguments, producerEnvironment, withoutRepositorySteering,
} from './git-isolation.mjs';
import { runChild } from './run-child.mjs';

/** `git config -z --name-only --list` 출력 모양(키마다 NUL로 끝난다)이다. */
const listing = (...keys) => keys.map((key) => `${key}\0`).join('');
const common = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false'];

test('설정 키 목록에서 명령을 가진 filter 드라이버 이름을 점·대소문자·빈 이름 그대로 모은다', () => {
  assert.deepEqual(CONFIG_NAMES_QUERY, ['config', '-z', '--name-only', '--list']);
  assert.deepEqual(filterDriverNames(''), []);
  assert.deepEqual(filterDriverNames(listing('core.bare', 'filter.lfs.clean', 'filter.lfs.smudge', 'filter.lfs.process',
    'filter.lfs.required', 'filter.evil.name.clean', 'filter.Up.smudge', 'filter..clean', 'filter.a.clean.process',
    'filter.only.required', 'filter.clean', 'diff.x.textconv')), ['', 'Up', 'a.clean', 'evil.name', 'lfs']);
});

test('명령줄로 덮을 수 없는 드라이버 이름과 불완전한 목록은 이름 원문 없이 거부한다', () => {
  for (const name of ['a=b', 'x=', '��', 'ok�.name']) {
    assert.throws(() => filterDriverNames(listing('filter.safe.clean', `filter.${name}.process`)), (error) => {
      assert.ok(error instanceof GitIsolationError);
      assert.match(error.message, /^git cannot override a configured filter driver whose name contains "=" or is not valid UTF-8;/u);
      assert.ok(!error.message.includes(name), 'The message does not echo the configured name.');
      return true;
    });
  }
  // 명령이 없는 키의 이름은 무력화 대상이 아니므로 막지 않는다.
  assert.deepEqual(filterDriverNames(listing('filter.a=b.required')), []);
  assert.throws(() => filterDriverNames('filter.evil.clean'), (error) => error instanceof GitIsolationError &&
    /incomplete configuration listing/u.test(error.message));
});

test('하위 명령마다 정한 격리 인자를 하위 명령 앞뒤에 붙이고 정하지 않은 하위 명령은 받지 않는다', () => {
  const neutralized = (name) => ['-c', `filter.${name}.clean=`, '-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`,
    '-c', `filter.${name}.required=false`];
  assert.deepEqual(isolatedGitArguments([], 'rev-parse', ['--verify', '--end-of-options', 'HEAD^{commit}']),
    [...common, 'rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']);
  assert.deepEqual(isolatedGitArguments(['', 'evil.name'], 'diff', ['--name-status', '-z', 'HEAD', '--']),
    [...common, ...neutralized(''), ...neutralized('evil.name'), '-c', 'diff.autoRefreshIndex=false',
      'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--name-status', '-z', 'HEAD', '--']);
  assert.deepEqual(isolatedGitArguments(['lfs'], 'status', ['--porcelain', '-z']),
    [...common, ...neutralized('lfs'), 'status', '--ignore-submodules=dirty', '--porcelain', '-z']);
  assert.deepEqual(isolatedGitArguments([], 'ls-files', ['--others']), [...common, 'ls-files', '--others']);
  for (const subcommand of ['log', 'toString', '__proto__']) {
    assert.throws(() => isolatedGitArguments([], subcommand, []), TypeError, subcommand);
  }
});

test('promisor remote를 만드는 설정 키가 있을 때만 lazy fetch를 끄는 전역 옵션을 붙인다', () => {
  // git 2.45 미만은 이 옵션을 몰라 조회를 시작하지 않고 실패한다. 부분 clone이 아닌 저장소에는 붙이지 않아 그 git에서도 조회한다.
  assert.deepEqual(lazyFetchArguments(''), []);
  assert.deepEqual(lazyFetchArguments(listing('core.bare', 'remote.origin.url', 'remote.origin.fetch', 'filter.lfs.clean',
    'remote.origin.promisorx', 'remote.origin.partialclonefilters', 'xremote.origin.promisor', 'core.partialclone')), []);
  for (const key of ['extensions.partialclone', 'remote.origin.promisor', 'remote.origin.partialclonefilter',
    'remote.my.mirror.promisor', 'remote..promisor', 'remote.promisor', 'remote.partialclonefilter', 'remote.�.promisor']) {
    assert.deepEqual(lazyFetchArguments(listing('core.bare', key)), ['--no-lazy-fetch'], key);
  }
});

/** 저장소·index·객체·설정 위치를 바꾸는 변수들이다. */
const STEERING = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_SUPER_PREFIX', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_QUARANTINE_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE',
  'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];

test('상속한 저장소 지정 GIT_* 변수·러너 파일 명령·토큰을 자식 환경에서 뺀다', () => {
  const runner = ['GITHUB_ENV', 'GITHUB_PATH', 'GITHUB_OUTPUT', 'GITHUB_STATE', 'GITHUB_STEP_SUMMARY'];
  const tokens = ['GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN'];
  const parent = Object.fromEntries([...STEERING, ...runner, ...tokens, 'GIT_SSH_COMMAND', 'PATH', 'GITHUB_SHA'].map((name) => [name, 'x']));
  assert.deepEqual(producerEnvironment(parent), { GIT_SSH_COMMAND: 'x', PATH: 'x', GITHUB_SHA: 'x' });
  assert.deepEqual(Object.keys(producerEnvironment(parent, { credentials: true })).sort(),
    ['GH_TOKEN', 'GITHUB_SHA', 'GITHUB_TOKEN', 'GIT_SSH_COMMAND', 'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'PATH']);
  assert.ok(STEERING.every((name) => !(name in withoutRepositorySteering(parent))));
  assert.deepEqual(isolatedGitEnvironment(parent), { PATH: 'x', GITHUB_SHA: 'x', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });
});

test('부모의 GIT_DIR·GIT_WORK_TREE가 있어도 -C로 지정한 저장소를 읽는다', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'isthmus-git-environment-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [target, parent] = ['target', 'parent'].map((name) => join(base, name));
  for (const directory of [target, parent]) assert.equal(runChild('git', ['init', '--quiet', '--template=', directory]).status, 0);
  const polluted = { ...process.env, GIT_DIR: join(parent, '.git'), GIT_WORK_TREE: parent };
  const top = (env) => runChild('git', ['-C', target, 'rev-parse', '--show-toplevel'], { env }).stdout.trim();
  assert.equal(top(polluted), parent, 'The fixture reproduces the inherited repository.');
  assert.equal(top(isolatedGitEnvironment(polluted)), target);
  // env를 주지 않은 runChild도 부모 프로세스의 저장소 지정을 물려주지 않는다.
  process.env.GIT_DIR = polluted.GIT_DIR;
  t.after(() => { delete process.env.GIT_DIR; });
  assert.equal(top(undefined), target);
});
