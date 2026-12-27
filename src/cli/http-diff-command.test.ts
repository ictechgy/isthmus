import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BoundedTextReadError } from './bounded-text-file.ts';
import { MAX_INPUT_TEXT_LENGTH } from './command-support.ts';
import { runDiffCommand } from './diff-command.ts';
import { httpDiffUsage, parseHttpDiffArguments, runHttpDiffCommand } from './http-diff-command.ts';

/**
 * `diff --http` CLI 경계 — 인수 검증(64), `--fail-on`·`--strict` 종료 코드(0/1), 입력 오류(2), 모드 판별, 상대 경로
 * 해석, 실제 프로세스의 결정적 출력을 고정한다.
 */

const fixtureRoot = new URL('../../fixtures/http-diff/', import.meta.url);
const files = new Map<string, string>();
for (const name of ['surface/before.server.json', 'surface/after.server.json', 'surface/clients.json',
  'workspace/before.workspace.json', 'workspace/after.workspace.json', 'workspace/server-before/server.http.json',
  'workspace/server-before/api.openapi.json', 'workspace/server-after/server.http.json', 'workspace/server-after/api.openapi.json',
  'workspace/client/android.http.json']) {
  files.set(name, await readFile(new URL(name, fixtureRoot), 'utf8'));
}

/** `/fx/` 아래 경로만 fixture로 읽는 가짜 파일시스템이다. overrides가 이긴다. */
function reader(overrides: Record<string, string> = {}, seen: string[] = []) {
  return async (path: string) => {
    seen.push(path);
    const name = path.startsWith('/fx/') ? path.slice('/fx/'.length) : undefined;
    const text = name === undefined ? undefined : overrides[name] ?? files.get(name);
    if (text === undefined) throw new Error('missing');
    return text;
  };
}

const surface = ['diff', '--http', '--before', '/fx/surface/before.server.json', '--after', '/fx/surface/after.server.json',
  '--clients', '/fx/surface/clients.json'];
const workspace = ['diff', '--http', '--before', '/fx/workspace/before.workspace.json', '--after', '/fx/workspace/after.workspace.json'];

test('surface: 기본은 0이고 --fail-on·--strict에 걸리면 1이며 보고서는 그대로다', async () => {
  const plain = await runDiffCommand(surface, reader());
  assert.equal(plain.exitCode, 0);
  assert.equal(plain.standardError, '');
  const report = JSON.parse(plain.standardOutput);
  assert.equal(report.format, 'isthmus-http-diff');
  const strict = await runDiffCommand([...surface, '--strict'], reader());
  assert.equal(strict.exitCode, 1);
  assert.equal(strict.standardOutput, plain.standardOutput);
  assert.equal(strict.standardError, 'Http diff matched --fail-on: changed-bound-route (1), removed-bound-route (2).\n');
  const incomplete = await runDiffCommand([...surface, '--fail-on', 'incomplete'], reader());
  assert.equal(incomplete.exitCode, 1);
  assert.match(incomplete.standardError, /calls-dynamic \(1\)/);
  const unmatched = await runDiffCommand([...surface, '--fail-on', 'route-case-sensitivity-changed,link-service-ambiguous'], reader());
  assert.equal(unmatched.exitCode, 0);
  const warning = await runDiffCommand([...surface, '--fail-on', 'warning'], reader());
  assert.ok(!warning.standardError.includes('route-added'), 'info must not match warning');
  assert.match(warning.standardError, /removed-bound-route \(2\)/);
  const union = await runDiffCommand([...surface, '--fail-on', 'rebound-route-calls', '--strict'], reader());
  assert.match(union.standardError, /rebound-route-calls \(1\)/);
  assert.match(union.standardError, /removed-bound-route \(2\)/);
});

test('surface: 플래그 순서와 무관하게 같은 출력이고 --compact는 한 줄이다', async () => {
  const first = await runDiffCommand(surface, reader());
  const moved = await runDiffCommand(['diff', '--http', '--clients', '/fx/surface/clients.json', '--compact',
    '--after', '/fx/surface/after.server.json', '--before', '/fx/surface/before.server.json'], reader());
  assert.equal(moved.standardOutput.trim().split('\n').length, 1);
  assert.deepEqual(JSON.parse(moved.standardOutput), JSON.parse(first.standardOutput));
});

test('workspace: 매니페스트 기준 상대 경로를 읽고 before는 선언 측 member만 읽는다', async () => {
  const seen: string[] = [];
  const result = await runDiffCommand([...workspace, '--fail-on', 'removed-bound-route'], reader({}, seen));
  assert.equal(result.exitCode, 1, result.standardError);
  assert.equal(JSON.parse(result.standardOutput).mode, 'workspace');
  assert.ok(seen.includes('/fx/workspace/server-before/server.http.json'));
  assert.equal(seen.filter((path) => path === '/fx/workspace/client/android.http.json').length, 1);
});

test('workspace: 범위 밖 서비스가 있어도 service를 밝힌 호출의 삭제는 --strict를 막는다', async () => {
  const project = '/work/example';
  const document = (roles: string[], facts: object[]) => JSON.stringify({ format: 'bridge-facts', version: 1, tool: { name: 'synthetic', version: '1' },
    generatedAt: '2026-12-27T00:00:00Z', platform: 'js', target: 'http', project, limitations: [], roles, ...(roles[0] === 'server' ? { dispatch: 'specificity' } : {}), facts });
  const route = (kind: string, channel: string, service?: string) => ({ kind, method: 'GET', channel, dynamic: false, pathAnchor: 'root',
    ...(service === undefined ? {} : { service }), location: { path: 'app.ts', line: 1, column: 1 } });
  const manifest = (server: string) => JSON.stringify({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project, revision: 'r1', documents: [server] }, { name: 'app', project, revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { services: ['api'] } }] });
  const kept = [route('route-decl', '/ping', 'api'), route('route-decl', '/health', 'billing')];
  const overrides = (extra: object[]) => ({ 'before.json': manifest('old.json'), 'after.json': manifest('new.json'),
    'old.json': document(['server'], [route('route-decl', '/x', 'api'), ...kept]), 'new.json': document(['server'], [...kept, ...extra]),
    'client.json': document(['client'], [route('route-call', '/x', 'api')]) });
  const args = ['diff', '--http', '--before', '/fx/before.json', '--after', '/fx/after.json', '--strict'];
  const broken = await runDiffCommand(args, reader(overrides([])));
  assert.equal(broken.exitCode, 1, broken.standardError);
  assert.equal(JSON.parse(broken.standardOutput).summary.provenBrokenCalls, 1);
  // 서비스를 밝히지 않은 선언이 그 호출을 받을 수 있으면 확정하지 않는다.
  const mixed = await runDiffCommand(args, reader(overrides([route('route-decl', '/x')])));
  assert.equal(mixed.exitCode, 0, mixed.standardError);
  assert.equal(JSON.parse(mixed.standardOutput).summary.provenBrokenCalls, 0);
});

test('입력 구성 오류는 원인 문구와 코드 2이고 stdout을 비운다', async () => {
  const manifest = JSON.parse(files.get('workspace/before.workspace.json')!);
  const cases: Array<[string[], Record<string, string>, RegExp]> = [
    [[...workspace, '--clients', '/fx/surface/clients.json'], {}, /remove --clients/],
    [['diff', '--http', '--before', '/fx/workspace/before.workspace.json', '--after', '/fx/surface/after.server.json'], {},
      /two workspace manifests, two http surfaces or two document lists/],
    [['diff', '--http', '--before', '/fx/missing.json', '--after', '/fx/surface/after.server.json'], {}, /Unable to read the before input/],
    [['diff', '--http', '--before', '/fx/surface/before.server.json', '--after', '/fx/bad.json'], { 'bad.json': '{' },
      /after input is not valid JSON/],
    [workspace, { 'workspace/after.workspace.json': JSON.stringify({ ...manifest, links: [{ ...manifest.links[0], match: {} }] }) },
      /after workspace manifest violates its contract/],
    [workspace, { 'workspace/client/android.http.json': '[]' }, /Bridge facts input \d+ violates/],
    [['diff', '--http', '--before', '/fx/surface/before.server.json', '/fx/surface/clients.json', '--after',
      '/fx/surface/after.server.json'], {}, /client-only documents/],
    [workspace, { 'workspace/server-after/server.http.json': files.get('workspace/server-after/server.http.json')!
      .replace('/work/example-server', '/work/other') }, /member project/],
    [['diff', '--http', '--before', '/fx/surface/before.server.json', '/fx/named.json', '--after',
      '/fx/surface/after.server.json', '/fx/named.json'], { 'named.json': files.get('surface/after.server.json')!
      .replace('"project"', '"service": "api", "project"') }, /all declare a service or none/],
    [['diff', '--http', '--before', '/fx/surface/before.server.json', '--after', '/fx/big.json'],
      { 'big.json': ' '.repeat(16 * 1024 * 1024 + 1) }, /exceeds the input size limit/],
  ];
  for (const [args, overrides, message] of cases) {
    const result = await runHttpDiffCommand(args, reader(overrides));
    assert.equal(result.exitCode, 2, `${args.join(' ')}: ${result.standardError}`);
    assert.equal(result.standardOutput, '');
    assert.match(result.standardError, message);
  }
});

test('before·after 리더가 읽기 전에 크기 상한으로 거부하면 그 시점의 크기 상한 문구로, 그 밖의 거부는 읽기 실패로 답한다', async () => {
  for (const snapshot of ['before', 'after'] as const) {
    const rejected = `/fx/surface/${snapshot}.server.json`;
    for (const [reason, message] of [['limit', `The ${snapshot} input exceeds the input size limit.`],
      ['read', `Unable to read the ${snapshot} input; check that the file exists and is readable.`]] as const) {
      const reads: Array<[string, number]> = [];
      const fixtures = reader();
      const result = await runHttpDiffCommand(surface, async (path, maximumLength) => {
        reads.push([path, maximumLength]);
        if (path === rejected) throw new BoundedTextReadError(reason);
        return fixtures(path);
      });
      assert.deepEqual(result, { standardOutput: '', standardError: `Http diff input violates its contract: ${message}\n`, exitCode: 2 },
        `${snapshot} ${reason}`);
      // 모드를 가리는 첫 읽기도 문서 하나의 상한을 리더에 넘긴다.
      assert.deepEqual(reads.find(([path]) => path === rejected), [rejected, MAX_INPUT_TEXT_LENGTH]);
    }
  }
});

test('인수 오류는 읽기 전에 64로 거부하고 모르는 --fail-on 토큰은 CI를 통과시키지 않는다', async () => {
  const bad = [
    ['diff', '--http'],
    ['diff', '--http', '--before', 'a.json'],
    ['diff', '--http', '--before', '--after', 'b.json'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--clients'],
    ['diff', '--http', 'a.json', '--before', 'b.json', '--after', 'c.json'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--fail-on', 'removed-route'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--fail-on', 'error,'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--fail-on'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--fail-on', 'error', '--fail-on', 'warning'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--strict', '--strict'],
    ['diff', '--http', '--before', 'a.json', '--before', 'c.json', '--after', 'b.json'],
    ['diff', '--http', '--before', 'a.json', '--after', 'b.json', '--unknown'],
    ['diff', '--http', '--before', ' ', '--after', 'b.json'],
    ['diff', '--http', '--before', ...Array.from({ length: 256 }, (_, index) => `${index}.json`), '--after', 'b.json'],
  ];
  for (const args of bad) {
    const seen: string[] = [];
    const result = await runHttpDiffCommand(args, reader({}, seen));
    assert.equal(result.exitCode, 64, args.join(' '));
    assert.equal(result.standardError, `${httpDiffUsage}\n`);
    assert.deepEqual(seen, []);
  }
  assert.equal(parseHttpDiffArguments(['diff', '--before', '--http']), undefined);
  // `--http`가 diff 바로 다음이 아니면 bridge diff로 가고 `-`로 시작하는 경로로 거부된다.
  const misplaced = await runDiffCommand(['diff', '--before', 'a', 'b', '--http', '--after', 'c', 'd'], reader());
  assert.equal(misplaced.exitCode, 64);
  assert.match(misplaced.standardError, /isthmus diff --http/);
});

test('bridge diff는 http 문서를 받으면 --http를 안내한다', async () => {
  const before = files.get('surface/before.server.json')!;
  const result = await runDiffCommand(['diff', '--before', '/fx/a', '/fx/b', '--after', '/fx/a', '/fx/b'],
    reader({ a: before, b: files.get('surface/clients.json')! }));
  assert.equal(result.exitCode, 2);
  assert.match(result.standardError, /isthmus diff --http/);
});

test('실제 CLI 프로세스는 fixture에서 결정적 출력과 종료 코드를 낸다', () => {
  const cli = fileURLToPath(new URL('./main.ts', import.meta.url));
  const fixture = (path: string) => fileURLToPath(new URL(path, fixtureRoot));
  const args = [cli, 'diff', '--http', '--before', fixture('workspace/before.workspace.json'),
    '--after', fixture('workspace/after.workspace.json'), '--fail-on', 'error'];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
  const second = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
  assert.equal(first.status, 1, first.stderr);
  assert.equal(first.stdout, second.stdout);
  assert.equal(JSON.parse(first.stdout).summary.errors, 2);
  const help = spawnSync(process.execPath, [cli, 'help', 'diff'], { encoding: 'utf8', timeout: 10_000 });
  assert.match(help.stdout, /isthmus diff --http/);
});
