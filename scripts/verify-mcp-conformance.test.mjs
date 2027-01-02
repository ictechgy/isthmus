import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import {
  LATEST_PROTOCOL_VERSION,
  MAX_LINE_BYTES,
  parseCliArgs,
  runMcpConformance,
  STANDARD_PROTOCOL_VERSIONS,
} from './verify-mcp-conformance.mjs';

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * 인라인 모의 MCP 서버를 node -e 로 실행한다.
 * env.MUTANT 값으로 특정 불변식만 의도적으로 깨뜨릴 수 있다.
 */
const MOCK_SERVER_SOURCE = `
const SUPPORTED = ${JSON.stringify(STANDARD_PROTOCOL_VERSIONS)};
const MAX_LINE = ${MAX_LINE_BYTES};
const mutant = process.env.MUTANT || 'none';

let buf = Buffer.alloc(0);
let discarding = false;

function write(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function handleLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (Array.isArray(msg)) {
    if (mutant === 'accept-batch') {
      write({ jsonrpc: '2.0', id: msg[0]?.id ?? null, result: { tools: [] } });
      return;
    }
    write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batch not supported' } });
    return;
  }
  if (!msg || typeof msg !== 'object') {
    write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (typeof msg.method === 'string' && msg.method.startsWith('notifications/')) {
    if (mutant === 'reply-notification') {
      write({ jsonrpc: '2.0', id: null, result: {} });
    }
    return;
  }
  const id = msg.id ?? null;
  if (msg.method === 'initialize') {
    const p = msg.params;
    if (mutant !== 'ignore-invalid-init' && (!p || typeof p !== 'object' || typeof p.protocolVersion !== 'string' || typeof p.capabilities !== 'object' || p.capabilities === null)) {
      write({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } });
      return;
    }
    let version = SUPPORTED.includes(p?.protocolVersion) ? p.protocolVersion : SUPPORTED[0];
    if (mutant === 'bad-version') {
      version = '2024-11-05';
    }
    write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mockgraph', version: '1.0.0' },
      },
    });
    return;
  }
  if (msg.method === 'tools/list') {
    const toolName = mutant === 'prefixed-tool' ? 'mockgraph_summary' : 'summary';
    write({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: toolName,
            description: 'Return graph summary.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      },
    });
    return;
  }
  if (msg.method === 'tools/call') {
    const name = msg.params?.name;
    if (name === 'summary' || name === 'mockgraph_summary') {
      const doc = {
        tool: 'mockgraph',
        version: '1.0.0',
        status: 'ok',
        truncated: false,
        limitations: [],
      };
      const result = {
        content: [{ type: 'text', text: JSON.stringify(doc) }],
        isError: false,
      };
      if (mutant !== 'no-structured-content') {
        result.structuredContent = doc;
      }
      write({ jsonrpc: '2.0', id, result });
      return;
    }
    write({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: 'Unknown tool: ' + String(name) }],
        isError: true,
      },
    });
    return;
  }
  write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}

process.stdin.on('data', (chunk) => {
  let offset = 0;
  while (offset < chunk.length) {
    const nl = chunk.indexOf(0x0a, offset);
    if (discarding) {
      if (nl === -1) return;
      discarding = false;
      offset = nl + 1;
      if (mutant !== 'ignore-oversize') {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Frame too large' } });
      } else {
        write({ jsonrpc: '2.0', id: 6, result: { tools: [] } });
      }
      continue;
    }
    if (nl === -1) {
      const part = chunk.subarray(offset);
      if (buf.length + part.length > MAX_LINE) {
        buf = Buffer.alloc(0);
        discarding = true;
      } else {
        buf = Buffer.concat([buf, part]);
      }
      return;
    }
    const part = chunk.subarray(offset, nl);
    offset = nl + 1;
    if (buf.length + part.length > MAX_LINE) {
      buf = Buffer.alloc(0);
      if (mutant !== 'ignore-oversize') {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Frame too large' } });
      } else {
        write({ jsonrpc: '2.0', id: 6, result: { tools: [] } });
      }
      continue;
    }
    const full = buf.length > 0 ? Buffer.concat([buf, part]) : part;
    buf = Buffer.alloc(0);
    const text = full.toString('utf8').replace(/\\r$/, '');
    if (text.length > 0) handleLine(text);
  }
});

process.stdin.on('end', () => {
  process.exit(mutant === 'nonzero-eof' ? 1 : 0);
});
`;

function runMock(mutant = 'none', extra = {}) {
  return runMcpConformance({
    command: process.execPath,
    args: ['-e', MOCK_SERVER_SOURCE],
    env: { ...process.env, MUTANT: mutant },
    sampleCall: { name: 'summary', arguments: {} },
    ...extra,
  });
}

test('parseCliArgs parses valid flags and rejects invalid inputs', () => {
  const parsed = parseCliArgs([
    '--command',
    'pythograph',
    '--arg',
    'mcp',
    '--arg',
    '--project',
    '--arg',
    '.',
    '--profile',
    'v1',
    '--sample-call',
    '{"name":"summary"}',
    '--timeout-ms',
    '2000',
    '--json',
  ]);
  assert.equal(parsed.command, 'pythograph');
  assert.deepEqual(parsed.args, ['mcp', '--project', '.']);
  assert.equal(parsed.profile, 'v1');
  assert.deepEqual(parsed.sampleCall, { name: 'summary', arguments: {} });
  assert.equal(parsed.timeoutMs, 2000);
  assert.equal(parsed.json, true);

  assert.throws(() => parseCliArgs([]), /--command is required/);
  assert.throws(() => parseCliArgs(['--command', 'x', '--profile', 'nope']), /--profile/);
  assert.throws(() => parseCliArgs(['--command', 'x', '--sample-call', '{bad']), /valid JSON/);
  assert.throws(() => parseCliArgs(['--command', 'x', '--timeout-ms', '5']), /--timeout-ms/);
});

test('compliant v1 mock server passes all conformance checks', async () => {
  const report = await runMock('none');
  assert.equal(report.verdict, 'PASS', JSON.stringify(report.checks, null, 2));
  assert.equal(report.serverName, 'mockgraph');
  assert.equal(LATEST_PROTOCOL_VERSION, '2025-11-25');
  assert.ok(report.checks.every((check) => check.passed));
});

test('negative controls: each invariant failure is caught', async () => {
  const cases = [
    ['bad-version', 'initialize-versions'],
    ['ignore-invalid-init', 'initialize-invalid-params'],
    ['reply-notification', 'notification-silent'],
    ['accept-batch', 'batch-rejected'],
    ['ignore-oversize', 'oversized-line-rejected'],
    ['prefixed-tool', 'tools-list'],
    ['no-structured-content', 'sample-call-envelope'],
    ['nonzero-eof', 'eof-exit-zero'],
  ];

  for (const [mutant, expectedFailedCheck] of cases) {
    const report = await runMock(mutant);
    assert.equal(report.verdict, 'FAIL', `mutant "${mutant}" should fail`);
    const target = report.checks.find((c) => c.name === expectedFailedCheck);
    assert.ok(target, `expected check "${expectedFailedCheck}" to exist`);
    assert.equal(
      target.passed,
      false,
      `mutant "${mutant}" should fail check "${expectedFailedCheck}"`,
    );
  }
});

test('allowLegacyPrefix and baseline profile support gradual migration', async () => {
  const legacyAllowed = await runMock('prefixed-tool', {
    allowLegacyPrefix: true,
    sampleCall: { name: 'mockgraph_summary', arguments: {} },
  });
  assert.equal(legacyAllowed.verdict, 'PASS');

  const baselineReport = await runMock('no-structured-content', {
    profile: 'baseline',
  });
  assert.equal(baselineReport.verdict, 'PASS');
});

test('real isthmus serve passes baseline MCP conformance', async () => {
  const mainJs = join(repositoryRoot, 'dist/cli/main.js');
  if (!existsSync(mainJs)) {
    assert.fail('dist/cli/main.js not built; run npm run build first');
  }
  const report = await runMcpConformance({
    command: process.execPath,
    args: [mainJs, 'serve'],
    cwd: repositoryRoot,
    profile: 'baseline',
  });
  assert.equal(report.verdict, 'PASS', JSON.stringify(report.checks, null, 2));
  assert.equal(report.serverName, 'isthmus');
});
