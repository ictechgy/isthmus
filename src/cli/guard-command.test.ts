import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

import type { BridgeFactsDocument } from '../exchange/parse.ts';
import {
  buildProducerCommand,
  createDefaultGuardDependencies,
  detectProjectProducer,
  parseGuardArguments,
  parseTryArguments,
  runGuardCommand,
  runTryCommand,
  type GuardDependencies,
} from './guard-command.ts';

function makeServerDoc(routes: ReadonlyArray<{ method: 'GET' | 'POST' | 'DELETE'; channel: string; file: string; line: number }>): BridgeFactsDocument {
  return {
    format: 'bridge-facts',
    version: 1,
    tool: { name: 'tsograph', version: '0.12.1' },
    generatedAt: '2026-12-31T00:00:00Z',
    platform: 'js',
    target: 'http',
    project: '/work/server',
    roles: ['server'],
    dispatch: 'specificity',
    sourceSets: { tests: 'excluded' },
    facts: routes.map((r) => ({
      kind: 'route-decl',
      method: r.method,
      channel: r.channel,
      dynamic: false,
      pathAnchor: 'root',
      location: { path: r.file, line: r.line, column: 1 },
      symbol: { qualifiedName: `${r.file}#handler`, usr: `${r.file}#handler` },
    })),
    limitations: [],
  };
}

function makeClientDoc(
  platform: 'js' | 'swift',
  project: string,
  calls: ReadonlyArray<{ method: 'GET' | 'POST' | 'DELETE'; channel: string; file: string; line: number; symbol: string }>,
): BridgeFactsDocument {
  return {
    format: 'bridge-facts',
    version: 1,
    tool: { name: platform === 'js' ? 'tsograph' : 'cartograph', version: '0.12.1' },
    generatedAt: '2026-12-31T00:00:00Z',
    platform,
    target: 'http',
    project,
    roles: ['client'],
    sourceSets: { tests: 'excluded' },
    facts: calls.map((c) => ({
      kind: 'route-call',
      method: c.method,
      channel: c.channel,
      dynamic: false,
      pathAnchor: 'root',
      location: { path: c.file, line: c.line, column: 1 },
      symbol: { qualifiedName: c.symbol, usr: c.symbol },
    })),
    limitations: [],
  };
}

describe('isthmus guard & try argument parsing', () => {
  it('parses valid guard arguments and rejects malformed ones', () => {
    assert.ok(parseGuardArguments(['guard', '--claude-hook'])?.claudeHook);
    assert.equal(parseGuardArguments(['guard', '--claude-hook', '--strict']), undefined);
    const parsed = parseGuardArguments([
      'guard', '--server', 'srv', '--client', 'web', '--cache', '.cache/g.json', '--edited', 'srv/a.ts', '--strict',
    ]);
    assert.equal(parsed?.server, 'srv');
    assert.equal(parsed?.client, 'web');
    assert.equal(parsed?.strict, true);
    assert.equal(parseGuardArguments(['guard', '--server', 'srv']), undefined);
    assert.equal(parseGuardArguments(['guard', '--server', 'srv', '--cache', 'c.json', '--format', 'yaml']), undefined);
  });

  it('parses valid try arguments and rejects malformed ones', () => {
    const parsed = parseTryArguments(['try', 'srv', 'web', 'ios.json', '--strict', '--format', 'json']);
    assert.equal(parsed?.server, 'srv');
    assert.deepEqual(parsed?.clients, ['web', 'ios.json']);
    assert.equal(parsed?.format, 'json');
    assert.equal(parsed?.strict, true);
    assert.equal(parseTryArguments(['try', 'only-one']), undefined);
    assert.equal(parseTryArguments(['try', 'srv', 'web', '--unknown']), undefined);
  });
});

describe('isthmus guard workflow', () => {
  it('stays silent on non-boundary/safe edits and emits compact warning on breaking edits', async () => {
    const files = new Map<string, string>();
    const serverRoot = resolve('/work/server');
    const webRoot = resolve('/work/web');
    const cacheFile = resolve('/work/.cache/guard.json');
    const ordersFile = resolve(serverRoot, 'src/orders.ts');
    const utilFile = resolve(serverRoot, 'src/util.ts');
    const webApiFile = resolve(webRoot, 'src/ordersApi.ts');

    files.set(ordersFile, "orders.delete('/:id', handler);\n");
    files.set(utilFile, 'export const x = 1;\n');
    files.set(webApiFile, "export const cancel = (id: string) => fetch(`/api/orders/${id}`, { method: 'DELETE' });\n");

    let currentServerDoc = makeServerDoc([
      { method: 'GET', channel: '/api/orders/{}', file: 'src/orders.ts', line: 1 },
      { method: 'DELETE', channel: '/api/orders/{}', file: 'src/orders.ts', line: 2 },
    ]);
    const webDoc = makeClientDoc('js', webRoot, [
      { method: 'DELETE', channel: '/api/orders/{}', file: 'src/ordersApi.ts', line: 1, symbol: 'cancel' },
    ]);
    const iosDoc = makeClientDoc('swift', '/work/ios', [
      { method: 'DELETE', channel: '/api/orders/{}', file: 'OrdersEndpoint.swift', line: 44, symbol: 'OrdersEndpoint.cancel' },
    ]);
    const iosFactsPath = resolve('/work/ios-facts.json');
    files.set(iosFactsPath, JSON.stringify(iosDoc));

    let extractCalls = 0;
    const deps: GuardDependencies = {
      readTextFile: async (p) => {
        const v = files.get(resolve(p));
        if (v === undefined) throw new Error(`ENOENT: ${p}`);
        return v;
      },
      writeTextFile: async (p, text) => {
        files.set(resolve(p), text);
      },
      statPath: async (p) => {
        const rp = resolve(p);
        if (rp === serverRoot || rp === webRoot) return 'directory';
        return files.has(rp) ? 'file' : 'missing';
      },
      extractRoutes: async (dir, role) => {
        extractCalls++;
        return role === 'server' ? currentServerDoc : webDoc;
      },
      readSourceLine: async (root, rel, line) => {
        const text = files.get(resolve(root, rel));
        if (text === undefined) return '';
        return (text.split('\n')[line - 1] ?? '').trim();
      },
    };

    // 1. Init cache
    const initRes = await runGuardCommand(
      ['guard', '--server', serverRoot, '--client', webRoot, '--extra-clients', iosFactsPath, '--cache', cacheFile, '--init'],
      deps,
    );
    assert.equal(initRes.exitCode, 0);
    assert.equal(initRes.standardOutput, '');
    assert.equal(extractCalls, 2);

    // 2. Non-boundary file edit -> 0 bytes, 0 extract calls
    files.set(utilFile, 'export const x = 2;\n');
    const skipRes = await runGuardCommand(
      ['guard', '--server', serverRoot, '--client', webRoot, '--cache', cacheFile, '--edited', utilFile],
      deps,
    );
    assert.equal(skipRes.exitCode, 0);
    assert.equal(skipRes.standardOutput, '');
    assert.equal(extractCalls, 2);

    // 3. Unchanged boundary file hash -> 0 bytes, 0 extract calls
    const sameHashRes = await runGuardCommand(
      ['guard', '--server', serverRoot, '--client', webRoot, '--cache', cacheFile, '--edited', ordersFile],
      deps,
    );
    assert.equal(sameHashRes.exitCode, 0);
    assert.equal(sameHashRes.standardOutput, '');
    assert.equal(extractCalls, 2);

    // 4. Safe boundary edit (content changed, routes unchanged) -> 0 bytes silence
    files.set(ordersFile, "orders.delete('/:id', handler); // safe comment\n");
    const safeRes = await runGuardCommand(
      ['guard', '--server', serverRoot, '--client', webRoot, '--cache', cacheFile, '--edited', ordersFile],
      deps,
    );
    assert.equal(safeRes.exitCode, 0);
    assert.equal(safeRes.standardOutput, '');
    assert.equal(extractCalls, 3);

    // 5. Breaking boundary edit (DELETE -> POST) -> compact warning catching BOTH js & swift
    files.set(ordersFile, "orders.post('/:id/cancel', handler);\n");
    currentServerDoc = makeServerDoc([
      { method: 'GET', channel: '/api/orders/{}', file: 'src/orders.ts', line: 1 },
      { method: 'POST', channel: '/api/orders/{}/cancel', file: 'src/orders.ts', line: 2 },
    ]);
    const breakRes = await runGuardCommand(
      ['guard', '--server', serverRoot, '--client', webRoot, '--cache', cacheFile, '--edited', ordersFile, '--strict'],
      deps,
    );
    assert.equal(breakRes.exitCode, 1);
    assert.match(breakRes.standardOutput, /\[isthmus-guard\] BREAKS 2 client call\(s\) \(2 proven\)/);
    assert.match(breakRes.standardOutput, /src\/ordersApi\.ts:1/);
    assert.match(breakRes.standardOutput, /OrdersEndpoint\.swift:44/);
    assert.ok(Buffer.byteLength(breakRes.standardOutput, 'utf8') < 700);
  });

  it('prints ready-to-paste Claude hook JSON snippet', async () => {
    const res = await runGuardCommand(['guard', '--claude-hook'], {
      readTextFile: async () => '',
      writeTextFile: async () => {},
      statPath: async () => 'missing',
      extractRoutes: async () => makeServerDoc([]),
      readSourceLine: async () => '',
    });
    assert.equal(res.exitCode, 0);
    const parsed = JSON.parse(res.standardOutput) as { hooks: { PostToolUse: unknown[] } };
    assert.ok(Array.isArray(parsed.hooks.PostToolUse));
  });
});

describe('isthmus try workflow', () => {
  it('joins multi-directory server and client docs without a workspace manifest', async () => {
    const serverDoc = makeServerDoc([
      { method: 'GET', channel: '/api/orders/{}', file: 'src/orders.ts', line: 1 },
    ]);
    const clientDoc = makeClientDoc('js', '/work/other-web-dir', [
      { method: 'GET', channel: '/api/orders/{}', file: 'src/api.ts', line: 3, symbol: 'getOrder' },
      { method: 'DELETE', channel: '/api/orders/{}', file: 'src/api.ts', line: 7, symbol: 'deleteOrder' },
    ]);
    const deps: GuardDependencies = {
      readTextFile: async (p) => (p.endsWith('server.json') ? JSON.stringify(serverDoc) : JSON.stringify(clientDoc)),
      writeTextFile: async () => {},
      statPath: async () => 'file',
      extractRoutes: async () => serverDoc,
      readSourceLine: async () => '',
    };

    const res = await runTryCommand(['try', 'server.json', 'client.json', '--strict'], deps);
    assert.equal(res.exitCode, 1);
    assert.match(res.standardOutput, /FOUND 1 unmatched\/mismatched call\(s\) \(1 matched\)/);
    assert.match(res.standardOutput, /DELETE \/api\/orders\/\{\}/);
    assert.match(res.standardOutput, /src\/api\.ts:7/);

    const jsonRes = await runTryCommand(['try', 'server.json', 'client.json', '--format', 'json'], deps);
    assert.equal(jsonRes.exitCode, 0);
    const data = JSON.parse(jsonRes.standardOutput) as { summary: { matchedCalls: number; methodMismatches: number } };
    assert.equal(data.summary.matchedCalls, 1);
    assert.equal(data.summary.methodMismatches, 1);
  });
});

describe('project producer detection', () => {
  const statOf = (...names: string[]) => async (path: string) =>
    (names.some((name) => path === join('/work/app', name)) ? 'file' as const : 'missing' as const);

  it('maps every supported manifest to its producer', async () => {
    const expected = [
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
    ] as const;
    for (const [manifest, producer] of expected) {
      assert.equal(await detectProjectProducer('/work/app', statOf(manifest)), producer, manifest);
    }
  });

  it('resolves several manifests by fixed priority and ignores directories', async () => {
    assert.equal(await detectProjectProducer('/work/app', statOf('package.json', 'Cargo.toml', 'go.mod')), 'gartograph');
    assert.equal(await detectProjectProducer('/work/app', statOf('package.json', 'build.gradle', 'pubspec.yaml')), 'dartograph');
    assert.equal(await detectProjectProducer('/work/app', statOf('package.json', 'manage.py')), 'pythograph');
    await assert.rejects(detectProjectProducer('/work/app', async () => 'directory'), /No supported project manifest/u);
  });

  it('builds the routes arguments each producer accepts', () => {
    const args = (producer: Parameters<typeof buildProducerCommand>[0], role: 'server' | 'client') =>
      buildProducerCommand(producer, '/p', role, 'tsograph');
    for (const role of ['server', 'client'] as const) {
      for (const command of ['gartograph', 'rustograph'] as const) {
        assert.deepEqual(args(command, role), { command, args: ['routes', '--role', role, '--dir', '/p'] });
      }
      for (const command of ['pythograph', 'kartograph', 'tsograph'] as const) {
        assert.deepEqual(args(command, role), { command, args: ['routes', '--role', role, '--project', '/p'] });
      }
    }
    assert.deepEqual(args('cartograph', 'client'), { command: 'cartograph', args: ['routes', '--project', '/p'] });
    assert.deepEqual(args('dartograph', 'client'), {
      command: 'dartograph', args: ['routes', '--role', 'client', '--project', '/p', '/p'],
    });
    assert.throws(() => args('cartograph', 'server'), /cartograph extracts client route calls only/u);
    assert.throws(() => args('dartograph', 'server'), /dartograph extracts client route calls only/u);
  });

  it('applies --tsograph to tsograph only and runs scripts through node', () => {
    assert.deepEqual(buildProducerCommand('tsograph', '/p', 'server', '/t/main.js'), {
      command: process.execPath, args: ['/t/main.js', 'routes', '--role', 'server', '--project', '/p'],
    });
    assert.equal(buildProducerCommand('tsograph', '/p', 'server', '/t/tsograph').command, '/t/tsograph');
    assert.equal(buildProducerCommand('gartograph', '/p', 'server', '/t/main.js').command, 'gartograph');
  });

  it('runs the detected producer and exits 2 without a usable manifest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'isthmus-guard-'));
    try {
      const deps = createDefaultGuardDependencies((path) => readFile(path, 'utf8'), (path, text) => writeFile(path, text));
      const producer = join(dir, 'producer.mjs');
      const doc = makeServerDoc([{ method: 'GET', channel: '/api/orders/{}', file: 'a.ts', line: 1 }]);
      const client = join(dir, 'client.json');
      await writeFile(producer, `process.stdout.write(${JSON.stringify(JSON.stringify(doc))});\n`);
      await writeFile(client, JSON.stringify(makeClientDoc('js', dir, [
        { method: 'GET', channel: '/api/orders/{}', file: 'b.ts', line: 1, symbol: 'getOrder' },
      ])));
      const command = ['try', dir, client, '--tsograph', producer];

      const missing = await runTryCommand(command, deps);
      assert.equal(missing.exitCode, 2);
      assert.match(missing.standardError, /No supported project manifest in .*go\.mod.*package\.json/u);

      await writeFile(join(dir, 'package.json'), '{}');
      const joined = await runTryCommand(command, deps);
      assert.equal(joined.exitCode, 0, joined.standardError);
      assert.match(joined.standardOutput, /OK: 1 client call\(s\) matched/u);

      await writeFile(join(dir, 'Package.swift'), '');
      const clientOnly = await runTryCommand(command, deps);
      assert.equal(clientOnly.exitCode, 2);
      assert.match(clientOnly.standardError, /cartograph extracts client route calls only/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
