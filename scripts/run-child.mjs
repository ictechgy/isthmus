import { spawn } from 'node:child_process';
import { isatty } from 'node:tty';
import { isMainThread, receiveMessageOnPort, MessageChannel, Worker, workerData } from 'node:worker_threads';

import { producerEnvironment } from './git-isolation.mjs';

const defaultTimeout = 60_000;
const defaultMaxBuffer = 16 * 1024 * 1024;
/** SIGTERM을 받은 자식이 스스로 정리할 시간(ms)이다. 지나면 SIGKILL로 끝낸다. */
const defaultKillGrace = 5_000;
/** 감독 스레드가 고장 나도 호출자가 영원히 멈추지 않게 하는 여유(ms)다. */
const supervisorMargin = 30_000;
/** 이 파일을 감독 스레드로 띄웠다는 표식이다. */
const supervisorRole = 'isthmus-run-child-supervisor';

/**
 * 검증 자식 프로세스를 제한시간과 충분한 출력 버퍼 안에서 실행한다. 반환 모양은 `spawnSync`와 같다.
 *
 * `spawnSync`는 시간이 지나면 신호를 한 번만 보내고 자식이 끝날 때까지 기다린다. 그래서 SIGTERM을 무시하는 자식은 제한
 * 시간을 넘겨 계속 돌고, 손자 프로세스는 남는다. 여기서는 감독 스레드가 자식을 비동기로 띄워 SIGTERM → 유예 → SIGKILL
 * 순서로 끝내고 호출한 스레드는 그동안 기다린다. 비대화형 POSIX 실행에서는 자식을 새 프로세스 그룹으로 띄워 그룹 전체를
 * 끝낸다. 터미널이 붙어 있으면 그룹을 나누지 않는다(나누면 Ctrl-C가 자식에게 가지 않는다).
 *
 * `env`를 주지 않으면 현재 환경에서 저장소를 바꾸는 `GIT_*`, 러너 파일 명령, 인증 토큰을 뺀 값을 쓴다. 인증이 필요한
 * 네트워크 명령만 호출자가 `producerEnvironment(env, { credentials: true })`를 넘긴다. `input`이 없으면 stdin은 비어 있다.
 */
export function runChild(command, arguments_, options = {}) {
  const timeout = options.timeout ?? defaultTimeout;
  const killGrace = options.killGrace ?? defaultKillGrace;
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL(import.meta.url), {
    execArgv: [], transferList: [port2],
    workerData: { role: supervisorRole, port: port2, signal, request: {
      command, arguments: [...arguments_], cwd: options.cwd === undefined ? undefined : String(options.cwd),
      env: { ...(options.env ?? producerEnvironment(process.env)) }, input: options.input,
      timeout, killGrace, killSignal: options.killSignal ?? 'SIGTERM', maxBuffer: options.maxBuffer ?? defaultMaxBuffer,
      stdio: options.stdio, processGroup: process.platform !== 'win32' && ![0, 1, 2].some((descriptor) => isatty(descriptor)),
    } },
  });
  // 결과는 port로 이미 받으므로 감독 스레드의 종료를 기다리지 않는다. 오류도 아래에서 한 번만 알린다.
  worker.on('error', () => undefined);
  worker.unref();
  const waited = Atomics.wait(signal, 0, 0, timeout > 0 ? timeout + killGrace + supervisorMargin : undefined);
  const message = receiveMessageOnPort(port1)?.message;
  port1.close();
  if (message === undefined) {
    void worker.terminate();
    throw new Error(`The child supervisor did not return a result (${waited}).`);
  }
  if (message.failure !== undefined) throw new Error(message.failure);
  const decode = (bytes) => (bytes === null ? null : Buffer.from(bytes).toString('utf8'));
  const stdout = decode(message.stdout);
  const stderr = decode(message.stderr);
  const result = { pid: message.pid, output: message.pid === 0 ? null : [null, stdout, stderr], stdout, stderr,
    status: message.status, signal: message.signal };
  if (message.error !== null) {
    result.error = Object.assign(new Error(`spawnSync ${command} ${message.error.code}`),
      { ...message.error, syscall: `spawnSync ${command}`, path: command, spawnargs: [...arguments_] });
  }
  return result;
}

/** 감독 스레드의 본체다. 자식 하나를 끝까지 지켜보고 결과를 port로 보낸 뒤 기다리는 스레드를 깨운다. */
function supervise({ port, signal, request }) {
  let settled = false;
  const streams = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  let child;
  let error = null;
  let stopping = false;
  const timers = new Set();
  function later(milliseconds, action) {
    const timer = setTimeout(() => { timers.delete(timer); action(); }, milliseconds);
    timers.add(timer);
  }
  function settle(message) {
    if (settled) return;
    settled = true;
    for (const timer of timers) clearTimeout(timer);
    port.postMessage(message);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    port.close();
    // 끝내지 못한 손자가 파이프를 쥐고 있어도 이 스레드가 남지 않게 한다.
    process.exit(0);
  }
  function finish(status, exitSignal) {
    const collect = (name) => (child[name] === null ? null : Buffer.concat(streams[name]));
    settle({ pid: child.pid, status: error === null ? status : null, signal: exitSignal, error,
      stdout: collect('stdout'), stderr: collect('stderr') });
  }
  /** 그룹(또는 자식 하나)에 신호를 보낸다. 이미 없으면 거짓이다. 신호 0은 남아 있는지만 본다. */
  function send(name) {
    try { process.kill(request.processGroup ? -child.pid : child.pid, name); return true; }
    catch (failure) { return failure.code === 'EPERM' && name === 0; }
  }
  /** 정해진 신호를 보내고 유예가 지나도 남아 있으면 SIGKILL로 끝낸다. */
  function stop(code) {
    if (stopping) return;
    stopping = true;
    error = { code };
    let exited;
    const complete = () => { if (exited !== undefined) finish(exited.status, exited.signal); };
    child.once('exit', (status, exitSignal) => {
      exited = { status, signal: exitSignal };
      if (killed || !request.processGroup) complete();
      else poll();
    });
    let killed = request.killSignal === 'SIGKILL';
    /** 자식은 끝났고 손자만 남았을 때 그룹이 비었는지 본다. */
    function poll() {
      if (killed || !send(0)) complete();
      else later(20, poll);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      // 자식은 이미 끝났고 파이프를 물려받은 손자만 남은 경우다.
      exited = { status: child.exitCode, signal: child.signalCode };
    }
    send(request.killSignal);
    if (killed) { complete(); return; }
    if (exited !== undefined) { if (request.processGroup) poll(); else complete(); }
    later(request.killGrace, () => { killed = true; send('SIGKILL'); complete(); });
  }
  try {
    const stdin = request.input === undefined ? 'ignore' : 'pipe';
    child = spawn(request.command, request.arguments, { cwd: request.cwd, env: request.env, detached: request.processGroup,
      stdio: request.stdio ?? [stdin, 'pipe', 'pipe'] });
  } catch (failure) {
    if (typeof failure?.code === 'string' && !failure.code.startsWith('ERR_')) {
      settle({ pid: 0, status: null, signal: null, error: { code: failure.code, errno: failure.errno }, stdout: null, stderr: null });
    } else settle({ failure: `The child process could not be configured: ${failure?.message ?? 'unknown error'}` });
    return;
  }
  child.once('error', (failure) => {
    if (child.pid === undefined) {
      settle({ pid: 0, status: null, signal: null, error: { code: failure.code, errno: failure.errno }, stdout: null, stderr: null });
    }
  });
  for (const name of ['stdout', 'stderr']) {
    child[name]?.on('data', (data) => {
      const room = request.maxBuffer - sizes[name];
      if (data.length > room) {
        if (room > 0) { streams[name].push(data.subarray(0, room)); sizes[name] += room; }
        stop('ENOBUFS');
        return;
      }
      streams[name].push(data);
      sizes[name] += data.length;
    });
  }
  if (child.stdin !== null && child.stdin !== undefined) {
    // 입력을 다 읽지 않고 끝난 자식(EPIPE)은 종료 상태로 판단한다.
    child.stdin.on('error', () => undefined);
    child.stdin.end(request.input);
  }
  child.once('close', (status, exitSignal) => { if (!stopping) finish(status, exitSignal); });
  if (request.timeout > 0) later(request.timeout, () => stop('ETIMEDOUT'));
}

if (!isMainThread && workerData?.role === supervisorRole) supervise(workerData);
