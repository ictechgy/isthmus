import assert from 'node:assert/strict';
import test from 'node:test';
import { isatty } from 'node:tty';

import { runChild } from '../scripts/run-child.mjs';

test('검증 자식 프로세스가 제한시간을 넘으면 종료한다', () => {
  const result = runChild(
    process.execPath,
    ['-e', 'setInterval(() => undefined, 1000)'],
    { timeout: 50 },
  );

  assert.equal(result.status, null);
  assert.equal(result.error?.code, 'ETIMEDOUT');
});

test('검증 자식 프로세스가 1MiB보다 큰 정상 출력을 수집한다', () => {
  const outputLength = 2 * 1024 * 1024;
  const result = runChild(
    process.execPath,
    ['-e', `process.stdout.write('x'.repeat(${outputLength}))`],
  );

  assert.equal(result.status, 0);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout.length, outputLength);
});

test('검증 자식 프로세스에 격리된 환경을 전달할 수 있다', () => {
  const result = runChild(
    process.execPath,
    ['-e', "process.stdout.write(process.env.ISOLATED_VALUE ?? 'missing')"],
    { env: { ISOLATED_VALUE: 'present' } },
  );

  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'present');
});

test('SIGTERM을 무시하는 자식은 유예 뒤 SIGKILL로 끝낸다', () => {
  const started = performance.now();
  const result = runChild(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"],
    { timeout: 1_000, killGrace: 200 },
  );

  assert.equal(result.status, null);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(result.error?.code, 'ETIMEDOUT');
  assert.equal(result.stdout, 'ready');
  assert.ok(performance.now() - started < 10_000);
});

test('유예 안에 스스로 끝난 자식에는 SIGKILL을 보내지 않는다', () => {
  const result = runChild(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => { process.stdout.write('cleaned'); process.exit(3); }); setInterval(() => {}, 1000)"],
    { timeout: 1_000, killGrace: 10_000 },
  );

  assert.equal(result.stdout, 'cleaned');
  assert.equal(result.signal, null);
  assert.equal(result.error?.code, 'ETIMEDOUT');
});

test('시간 제한은 비대화형 POSIX 실행에서 손자 프로세스까지 끝낸다', { skip: process.platform === 'win32' || [0, 1, 2].some((fd) => isatty(fd)) }, () => {
  const grandchild = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const result = runChild(process.execPath, ['-e',
    `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' });
     process.stdout.write(String(c.pid)); setInterval(() => {}, 1000)`], { timeout: 1_500, killGrace: 200 });

  assert.equal(result.error?.code, 'ETIMEDOUT');
  const pid = Number(result.stdout);
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  let alive = true;
  for (let attempt = 0; alive && attempt < 100; attempt += 1) {
    try { process.kill(pid, 0); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
    catch { alive = false; }
  }
  assert.equal(alive, false);
});

test('출력 상한·없는 명령·stdin 입력을 spawnSync와 같은 모양으로 돌려준다', () => {
  const overflow = runChild(process.execPath, ['-e', "process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000)"], { maxBuffer: 10 });
  assert.equal(overflow.error?.code, 'ENOBUFS');
  assert.equal(overflow.status, null);
  assert.equal(overflow.stdout, 'x'.repeat(10));

  const missing = runChild('isthmus-no-such-command', []);
  assert.equal(missing.error?.code, 'ENOENT');
  assert.equal(missing.status, null);

  const echo = ['-e', 'process.stdin.pipe(process.stdout)'];
  assert.equal(runChild(process.execPath, echo, { input: '입력' }).stdout, '입력');
  assert.equal(runChild(process.execPath, echo).stdout, '');
});

test('env를 주지 않은 자식은 러너 파일 명령·토큰·저장소 지정 변수를 받지 않는다', () => {
  const withheld = ['GITHUB_ENV', 'GITHUB_PATH', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN',
    'NODE_AUTH_TOKEN', 'GIT_DIR'];
  const names = [...withheld, 'ISTHMUS_CHILD_KEPT'];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) process.env[name] = 'value';
    const result = runChild(process.execPath, ['-e',
      `process.stdout.write(JSON.stringify(${JSON.stringify(names)}.filter((name) => name in process.env)))`]);
    assert.deepEqual(JSON.parse(result.stdout), ['ISTHMUS_CHILD_KEPT']);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
