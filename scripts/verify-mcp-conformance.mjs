import { spawn } from 'node:child_process';
import { deepStrictEqual } from 'node:assert';
import { fileURLToPath } from 'node:url';

/**
 * 9개 그래프 도구 공통 MCP 규격(docs/MCP-CLI-STANDARD.md) 적합성 검증기.
 *
 * Node 내장 API만 사용한다. 지정한 MCP stdio 서버 프로세스를 띄워
 * 프로토콜 버전 협상, 프레이밍 상한(1 MiB), 오류 복구, tools/list,
 * tools/call 응답 봉투, EOF 정상 종료를 검증한다.
 */

export const STANDARD_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

export const LATEST_PROTOCOL_VERSION = STANDARD_PROTOCOL_VERSIONS[0];
export const MAX_LINE_BYTES = 1024 * 1024;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const CLIENT_INFO = { name: 'isthmus-mcp-conformance', version: '1.0.0' };

/** CLI 인자를 파싱한다. */
export function parseCliArgs(argv) {
  const options = {
    command: null,
    args: [],
    cwd: process.cwd(),
    profile: 'v1',
    sampleCall: null,
    allowLegacyPrefix: false,
    timeoutMs: 5000,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    switch (token) {
      case '--command':
        options.command = requireValue(argv, ++i, '--command');
        break;
      case '--arg':
        options.args.push(requireValue(argv, ++i, '--arg'));
        break;
      case '--cwd':
        options.cwd = requireValue(argv, ++i, '--cwd');
        break;
      case '--profile': {
        const value = requireValue(argv, ++i, '--profile');
        if (value !== 'v1' && value !== 'baseline') {
          throw new Error(`--profile must be "v1" or "baseline", got "${value}"`);
        }
        options.profile = value;
        break;
      }
      case '--sample-call': {
        const raw = requireValue(argv, ++i, '--sample-call');
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (error) {
          throw new Error(`--sample-call must be valid JSON: ${error.message}`);
        }
        if (!isRecord(parsed) || typeof parsed.name !== 'string' || parsed.name.length === 0) {
          throw new Error('--sample-call must be a JSON object with a non-empty "name"');
        }
        if (parsed.arguments !== undefined && !isRecord(parsed.arguments)) {
          throw new Error('--sample-call "arguments" must be an object when provided');
        }
        options.sampleCall = {
          name: parsed.name,
          arguments: parsed.arguments ?? {},
        };
        break;
      }
      case '--allow-legacy-prefix':
        options.allowLegacyPrefix = true;
        break;
      case '--timeout-ms': {
        const raw = requireValue(argv, ++i, '--timeout-ms');
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 100 || value > 60_000) {
          throw new Error(`--timeout-ms must be an integer in 100..60000, got "${raw}"`);
        }
        options.timeoutMs = value;
        break;
      }
      case '--json':
        options.json = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${token}`);
    }
  }

  if (!options.help && !options.command) {
    throw new Error('--command is required');
  }
  return options;
}

function requireValue(argv, index, flag) {
  if (index >= argv.length) {
    throw new Error(`${flag} requires a value`);
  }
  return argv[index];
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 한 번의 MCP stdio 세션을 관리하는 경량 클라이언트다.
 */
class McpStdioSession {
  constructor(command, args, cwd, env, timeoutMs) {
    this.child = spawn(command, args, {
      cwd,
      env: env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.stderr = '';
    this.lines = [];
    this.waiters = [];
    this.exited = false;
    this.exitCode = null;
    this.exitSignal = null;
    this.spawnError = null;
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });

    this.child.on('error', (error) => {
      this.spawnError = error;
      this.flushWaiters(error);
      this.exited = true;
      this.resolveExit({ code: null, signal: null, error });
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let newlineIndex = this.buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, '');
        this.buffer = this.buffer.slice(newlineIndex + 1);
        if (line.length > 0) {
          this.pushLine(line);
        }
        newlineIndex = this.buffer.indexOf('\n');
      }
    });

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      if (this.stderr.length < 16_384) {
        this.stderr += chunk;
      }
    });

    this.child.on('close', (code, signal) => {
      if (this.buffer.trim().length > 0) {
        this.pushLine(this.buffer.trim());
        this.buffer = '';
      }
      this.exited = true;
      this.exitCode = code;
      this.exitSignal = signal;
      this.flushWaiters(
        new Error(`Server exited early (code=${code}, signal=${signal}). stderr: ${this.stderr.trim()}`),
      );
      this.resolveExit({ code, signal, error: this.spawnError });
    });
  }

  pushLine(line) {
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    } else {
      this.lines.push(line);
    }
  }

  flushWaiters(error) {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  sendRaw(raw) {
    if (this.exited) {
      throw new Error(`Cannot write to exited server (code=${this.exitCode})`);
    }
    this.child.stdin.write(raw);
  }

  sendJson(payload) {
    this.sendRaw(`${JSON.stringify(payload)}\n`);
  }

  async nextJson() {
    const line = await this.nextLine();
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`Server emitted non-JSON line on stdout: ${line.slice(0, 200)} (${error.message})`);
    }
  }

  nextLine() {
    if (this.lines.length > 0) {
      return Promise.resolve(this.lines.shift());
    }
    if (this.spawnError) {
      return Promise.reject(this.spawnError);
    }
    if (this.exited) {
      return Promise.reject(
        new Error(`Server exited before responding (code=${this.exitCode}). stderr: ${this.stderr.trim()}`),
      );
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(entry);
        if (index !== -1) {
          this.waiters.splice(index, 1);
        }
        reject(new Error(`Timed out after ${this.timeoutMs}ms waiting for server response`));
      }, this.timeoutMs);
      const entry = { resolve, reject, timer };
      this.waiters.push(entry);
    });
  }

  async closeAndWaitExit() {
    if (!this.exited) {
      this.child.stdin.end();
    }
    const timeout = new Promise((_, reject) => {
      const timer = setTimeout(() => {
        this.kill();
        reject(new Error(`Server did not exit within ${this.timeoutMs}ms after stdin EOF`));
      }, this.timeoutMs);
      this.exitPromise.finally(() => clearTimeout(timer));
    });
    return Promise.race([this.exitPromise, timeout]);
  }

  kill() {
    if (!this.exited) {
      this.child.kill('SIGKILL');
    }
  }
}

function makeInitializeRequest(id, protocolVersion) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
  };
}

/**
 * 지정한 MCP 서버에 대해 적합성 검사를 실행한다.
 */
export async function runMcpConformance(options) {
  const {
    command,
    args = [],
    cwd = process.cwd(),
    env,
    profile = 'v1',
    sampleCall = null,
    allowLegacyPrefix = false,
    timeoutMs = 5000,
  } = options;

  const checks = [];
  const record = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, passed: true, detail: detail ?? 'ok' });
    } catch (error) {
      checks.push({
        name,
        passed: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const openSession = () => new McpStdioSession(command, args, cwd, env, timeoutMs);

  // 1. 프로토콜 버전 협상
  if (profile === 'v1') {
    await record('initialize-versions', async () => {
      for (const version of STANDARD_PROTOCOL_VERSIONS) {
        const session = openSession();
        try {
          session.sendJson(makeInitializeRequest(1, version));
          const res = await session.nextJson();
          assertResponseOk(res, 1, `initialize(${version})`);
          if (res.result.protocolVersion !== version) {
            throw new Error(
              `Expected negotiated protocolVersion "${version}", got "${res.result.protocolVersion}"`,
            );
          }
          if (!isRecord(res.result.capabilities) || !isRecord(res.result.capabilities.tools)) {
            throw new Error('initialize result.capabilities.tools must be an object');
          }
          if (!isRecord(res.result.serverInfo) || typeof res.result.serverInfo.name !== 'string') {
            throw new Error('initialize result.serverInfo.name must be a string');
          }
        } finally {
          session.kill();
          await session.exitPromise;
        }
      }

      const fallbackSession = openSession();
      try {
        fallbackSession.sendJson(makeInitializeRequest(1, '1999-01-01'));
        const res = await fallbackSession.nextJson();
        assertResponseOk(res, 1, 'initialize(unknown-version)');
        if (res.result.protocolVersion !== LATEST_PROTOCOL_VERSION) {
          throw new Error(
            `Expected fallback protocolVersion "${LATEST_PROTOCOL_VERSION}", got "${res.result.protocolVersion}"`,
          );
        }
      } finally {
        fallbackSession.kill();
        await fallbackSession.exitPromise;
      }
      return `negotiated ${STANDARD_PROTOCOL_VERSIONS.join(', ')} + fallback ${LATEST_PROTOCOL_VERSION}`;
    });
  } else {
    await record('initialize-baseline', async () => {
      const session = openSession();
      try {
        session.sendJson(makeInitializeRequest(1, '2024-11-05'));
        const res = await session.nextJson();
        assertResponseOk(res, 1, 'initialize(2024-11-05)');
        if (typeof res.result.protocolVersion !== 'string' || res.result.protocolVersion.length === 0) {
          throw new Error('initialize result.protocolVersion must be a non-empty string');
        }
        if (!isRecord(res.result.capabilities) || !isRecord(res.result.capabilities.tools)) {
          throw new Error('initialize result.capabilities.tools must be an object');
        }
        return `negotiated ${res.result.protocolVersion}`;
      } finally {
        session.kill();
        await session.exitPromise;
      }
    });
  }

  // 2. 잘못된 initialize params 거부 (v1 엄격 검증)
  if (profile === 'v1') {
    await record('initialize-invalid-params', async () => {
      const session = openSession();
      try {
        session.sendJson({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 12345, capabilities: 'not-object' },
        });
        const res = await session.nextJson();
        if (!isRecord(res.error) || res.error.code !== INVALID_PARAMS) {
          throw new Error(`Expected JSON-RPC error ${INVALID_PARAMS}, got ${JSON.stringify(res)}`);
        }
        return `rejected with ${INVALID_PARAMS}`;
      } finally {
        session.kill();
        await session.exitPromise;
      }
    });
  }

  // 3~11. 메인 세션에서 프레이밍·알림·복구·tools/list·tools/call·EOF 검증
  const mainSession = openSession();
  let serverName = null;
  try {
    const initVersion = profile === 'v1' ? LATEST_PROTOCOL_VERSION : '2024-11-05';
    mainSession.sendJson(makeInitializeRequest(1, initVersion));
    const initRes = await mainSession.nextJson();
    if (isRecord(initRes?.result?.serverInfo) && typeof initRes.result.serverInfo.name === 'string') {
      serverName = initRes.result.serverInfo.name;
    }

    // 3. notifications/initialized 무응답 확인
    await record('notification-silent', async () => {
      mainSession.sendJson({ jsonrpc: '2.0', method: 'notifications/initialized' });
      mainSession.sendJson({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
      const res = await mainSession.nextJson();
      if (res.id !== 2) {
        throw new Error(`Expected response for id=2 after notification, got ${JSON.stringify(res)}`);
      }
      assertResponseOk(res, 2, 'tools/list after notification');
      return 'notification produced no response';
    });

    // 4. 잘못된 JSON -> -32700 + 세션 생존
    await record('invalid-json-recovery', async () => {
      mainSession.sendRaw('{invalid-json\n');
      const errRes = await mainSession.nextJson();
      if (!isRecord(errRes.error) || errRes.error.code !== PARSE_ERROR) {
        throw new Error(`Expected ${PARSE_ERROR} for invalid JSON, got ${JSON.stringify(errRes)}`);
      }
      mainSession.sendJson({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
      const aliveRes = await mainSession.nextJson();
      assertResponseOk(aliveRes, 3, 'alive check after invalid JSON');
      return `returned ${PARSE_ERROR} and stayed alive`;
    });

    // 5. 배치 요청 거부 -> -32600 + 세션 생존
    await record('batch-rejected', async () => {
      mainSession.sendJson([{ jsonrpc: '2.0', id: 4, method: 'tools/list' }]);
      const errRes = await mainSession.nextJson();
      if (!isRecord(errRes.error) || errRes.error.code !== INVALID_REQUEST) {
        throw new Error(`Expected ${INVALID_REQUEST} for batch request, got ${JSON.stringify(errRes)}`);
      }
      mainSession.sendJson({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} });
      const aliveRes = await mainSession.nextJson();
      assertResponseOk(aliveRes, 5, 'alive check after batch request');
      return `returned ${INVALID_REQUEST} and stayed alive`;
    });

    // 6. 1 MiB 초과 라인 거부 -> -32700 + 세션 생존
    await record('oversized-line-rejected', async () => {
      const padding = 'a'.repeat(MAX_LINE_BYTES + 64);
      mainSession.sendRaw(`{"jsonrpc":"2.0","id":6,"method":"tools/list","pad":"${padding}"}\n`);
      const errRes = await mainSession.nextJson();
      if (!isRecord(errRes.error) || errRes.error.code !== PARSE_ERROR) {
        throw new Error(`Expected ${PARSE_ERROR} for oversized line, got ${JSON.stringify(errRes)}`);
      }
      mainSession.sendJson({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} });
      const aliveRes = await mainSession.nextJson();
      assertResponseOk(aliveRes, 7, 'alive check after oversized line');
      return `returned ${PARSE_ERROR} for >1 MiB line and stayed alive`;
    });

    // 7. 알 수 없는 메서드 -> -32601
    await record('unknown-method', async () => {
      mainSession.sendJson({ jsonrpc: '2.0', id: 8, method: 'mcp/nonexistent_method_xyz' });
      const errRes = await mainSession.nextJson();
      if (!isRecord(errRes.error) || errRes.error.code !== METHOD_NOT_FOUND) {
        throw new Error(`Expected ${METHOD_NOT_FOUND}, got ${JSON.stringify(errRes)}`);
      }
      return `returned ${METHOD_NOT_FOUND}`;
    });

    // 8. tools/list 스키마 및 짧은 이름 규약
    await record('tools-list', async () => {
      mainSession.sendJson({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} });
      const res = await mainSession.nextJson();
      assertResponseOk(res, 9, 'tools/list');
      const tools = res.result.tools;
      if (!Array.isArray(tools) || tools.length === 0) {
        throw new Error('tools/list must return a non-empty tools array');
      }
      const seen = new Set();
      const prefixed = [];
      for (const tool of tools) {
        if (!isRecord(tool) || typeof tool.name !== 'string' || tool.name.length === 0) {
          throw new Error(`Tool missing valid name: ${JSON.stringify(tool)}`);
        }
        if (seen.has(tool.name)) {
          throw new Error(`Duplicate tool name: ${tool.name}`);
        }
        seen.add(tool.name);
        if (typeof tool.description !== 'string' || tool.description.length === 0) {
          throw new Error(`Tool "${tool.name}" missing non-empty description`);
        }
        if (!isRecord(tool.inputSchema) || tool.inputSchema.type !== 'object') {
          throw new Error(`Tool "${tool.name}" inputSchema must have type: "object"`);
        }
        if (
          profile === 'v1' &&
          !allowLegacyPrefix &&
          serverName &&
          tool.name.startsWith(`${serverName}_`)
        ) {
          prefixed.push(tool.name);
        }
      }
      if (prefixed.length > 0) {
        throw new Error(
          `v1 tools/list must advertise short names without "${serverName}_" prefix: ${prefixed.join(', ')}`,
        );
      }
      return `${tools.length} tools verified`;
    });

    // 9. 알 수 없는 툴 호출 오류 처리 + 세션 생존
    await record('unknown-tool-error', async () => {
      mainSession.sendJson({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: '__nonexistent_tool_xyz__', arguments: {} },
      });
      const res = await mainSession.nextJson();
      const isToolError = isRecord(res.result) && res.result.isError === true;
      const isProtocolError =
        isRecord(res.error) && (res.error.code === INVALID_PARAMS || res.error.code === METHOD_NOT_FOUND);
      if (!isToolError && !isProtocolError) {
        throw new Error(`Expected isError:true or -32602/-32601 for unknown tool, got ${JSON.stringify(res)}`);
      }
      return isToolError ? 'returned isError:true' : `returned JSON-RPC ${res.error.code}`;
    });

    // 10. 선택적 sample-call 응답 봉투 검증
    if (sampleCall) {
      await record('sample-call-envelope', async () => {
        mainSession.sendJson({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: sampleCall.name, arguments: sampleCall.arguments },
        });
        const res = await mainSession.nextJson();
        assertResponseOk(res, 11, `tools/call(${sampleCall.name})`);
        if (res.result.isError === true) {
          throw new Error(`sample-call "${sampleCall.name}" returned isError:true`);
        }
        if (
          !Array.isArray(res.result.content) ||
          res.result.content.length === 0 ||
          res.result.content[0]?.type !== 'text' ||
          typeof res.result.content[0]?.text !== 'string'
        ) {
          throw new Error('tools/call result.content[0] must be a text block');
        }
        let parsed;
        try {
          parsed = JSON.parse(res.result.content[0].text);
        } catch (error) {
          throw new Error(`content[0].text is not valid JSON: ${error.message}`);
        }
        if (profile === 'v1') {
          if (!isRecord(res.result.structuredContent)) {
            throw new Error('v1 tools/call must include structuredContent object');
          }
          deepStrictEqual(res.result.structuredContent, parsed);
        }
        return `verified ${sampleCall.name} (${profile})`;
      });
    }

    // 11. EOF 정상 종료(exit 0)
    await record('eof-exit-zero', async () => {
      const exit = await mainSession.closeAndWaitExit();
      if (exit.code !== 0) {
        throw new Error(`Expected exit code 0 on stdin EOF, got code=${exit.code} signal=${exit.signal}`);
      }
      return 'exited 0 on EOF';
    });
  } finally {
    mainSession.kill();
    await mainSession.exitPromise;
  }

  const failed = checks.filter((check) => !check.passed);
  return {
    verdict: failed.length === 0 ? 'PASS' : 'FAIL',
    profile,
    serverName,
    checks,
  };
}

function assertResponseOk(response, expectedId, label) {
  if (!isRecord(response) || response.jsonrpc !== '2.0') {
    throw new Error(`${label}: missing jsonrpc 2.0 envelope`);
  }
  if (response.id !== expectedId) {
    throw new Error(`${label}: expected id=${expectedId}, got ${JSON.stringify(response.id)}`);
  }
  if (isRecord(response.error)) {
    throw new Error(`${label}: unexpected error ${JSON.stringify(response.error)}`);
  }
  if (!isRecord(response.result)) {
    throw new Error(`${label}: missing result object`);
  }
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Usage error: ${error.message}\n`);
    process.exit(2);
  }

  if (options.help) {
    process.stdout.write(
      [
        'Usage: node scripts/verify-mcp-conformance.mjs --command <bin> [--arg <arg>]... [options]',
        '',
        'Options:',
        '  --command <bin>          MCP server executable (required)',
        '  --arg <value>            Argument passed to executable (repeatable)',
        '  --cwd <dir>              Working directory for the server process',
        '  --profile <v1|baseline>  Conformance profile (default: v1)',
        '  --sample-call <json>     JSON {"name":"...","arguments":{}} to verify response envelope',
        '  --allow-legacy-prefix    Allow <serverName>_ tool prefixes under v1 profile',
        '  --timeout-ms <n>         Per-request timeout in ms (100..60000, default: 5000)',
        '  --json                   Output structured JSON report',
      ].join('\n') + '\n',
    );
    process.exit(0);
  }

  const report = await runMcpConformance(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const check of report.checks) {
      const tag = check.passed ? 'PASS' : 'FAIL';
      process.stdout.write(`[${tag}] ${check.name}: ${check.detail}\n`);
    }
    process.stdout.write(
      `MCP conformance (${report.profile}): ${report.verdict} (${report.checks.filter((c) => c.passed).length}/${report.checks.length})\n`,
    );
  }
  process.exit(report.verdict === 'PASS' ? 0 : 1);
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) {
  await main();
}
