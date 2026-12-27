import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { parseBridgeFactsDocument } from '../exchange/parse.ts';
import { traversalGraphFromImpact } from '../exchange/language-traversal.ts';
import { normalizeTraceAnalysis, parseTraceContext, type TraceAnalysis } from '../exchange/trace-context.ts';
import { joinBridgeDocuments, BridgeJoinValidationError } from '../join/join.ts';
import { createTraceReport, hasTraceGaps, TraceInputError, type TraceInput, type TraceReport } from './trace.ts';
import { encodeSortedJson } from './sorted-json.ts';

const read = async (name: string) => JSON.parse(await readFile(new URL(`../../fixtures/trace/${name}`, import.meta.url), 'utf8'));

/** 합성 미니 프로젝트 fixture 전체다. 테스트마다 복제해 변형한다. */
const fixture = {
  context: await read('context.json'),
  docs: {
    server: await read('server.http.json'),
    persistence: await read('server.persistence.json'),
    sql: await read('db.sql.json'),
    android: await read('android.http.json'),
  } as Record<string, any>,
  analyses: {
    'server-forward': await read('server-forward.json'),
    'server-reverse': await read('server-reverse.json'),
    db: await read('db-dependents.json'),
    'android-reverse': await read('android-reverse.json'),
  } as Record<string, any>,
};

type Fixture = typeof fixture;

/** fixture를 복제·변형해 검증된 trace 입력으로 만든다. 빠진 문서·분석은 context에서도 뺀다. */
function build(mutate: (value: Fixture) => void = () => {}, extra: TraceAnalysis[] = []): TraceInput {
  const value = structuredClone(fixture);
  mutate(value);
  const context = parseTraceContext({ ...value.context,
    analyses: value.context.analyses.filter(({ id }: { id: string }) => value.analyses[id] !== undefined) });
  return {
    context,
    documents: Object.values(value.docs).filter((document) => document !== undefined).map(parseBridgeFactsDocument),
    analyses: [...context.analyses.map((reference) => normalizeTraceAnalysis(value.analyses[reference.id], reference, context.project!)),
      ...extra],
  };
}

const report = (mutate?: (value: Fixture) => void, extra?: TraceAnalysis[]) => createTraceReport(build(mutate, extra));
const codes = (result: TraceReport) => [...new Set(result.gaps.map(({ code }) => code))].sort();
const select = (selection: unknown) => (value: Fixture) => { value.context.selection = selection; };

test('route 선택은 핸들러→정방향→relation-use→VertexId→DB 의존자와 route→호출→클라이언트 영향을 잇는다', () => {
  const result = report();
  assert.equal(result.complete, false);
  assert.deepEqual(result.scope, { granularity: 'route', fieldCompatibility: 'not-assessed', queryAndHeaders: 'not-assessed' });
  assert.deepEqual(result.gaps, []);
  assert.equal(hasTraceGaps(result), false);
  const [chain] = result.chains;
  assert.deepEqual(chain?.selector, { route: { method: 'GET', template: '/api/users/{}' } });
  assert.deepEqual(chain?.handlers.map(({ usr, routes }) => [usr, routes]),
    [['ts:api/users.get', [{ scope: 'default', method: 'GET', template: '/api/users/{}' }]]]);
  assert.deepEqual(chain?.relationUses.map(({ relation, column, resolved, reachedFrom }) =>
    [relation, column, resolved, reachedFrom[0]?.path]), [
    ['users', undefined, { relation: 'main.users' }, ['ts:api/users.get', 'ts:service/users.load', 'ts:repo/users.findById']],
    ['users', 'email', { relation: 'main.users', column: 'email' },
      ['ts:api/users.get', 'ts:service/users.load', 'ts:repo/users.findById']],
  ]);
  assert.deepEqual(chain?.database.map(({ vertex, dependents }) => [vertex, dependents.map(({ usr, witnessRoot }) => [usr, witnessRoot])]), [
    ['main.users', [['main.active_users', undefined], ['main.orders', undefined]]],
    ['main.users.email', [['main.active_users', 'main.users']]],
  ]);
  const [route] = chain!.routes;
  assert.deepEqual(route?.calls.map(({ call, side, quality, affected }) =>
    [call.symbol?.usr, side, quality, affected.map(({ usr, depth }) => [usr, depth])]),
  [['kt:UsersApi.get', 'decl', 'exact', [['kt:UsersRepository.load', 1], ['kt:ProfileViewModel.refresh', 2]]]]);
  // relation-use 도달 2건(dispatch 선언 문서)과 DB 의존자 3건(sql)은 direct, 등급을 분류하지 않는 kotlin 역방향
  // 문서의 클라이언트 영향 2건은 unassessed다.
  assert.deepEqual(result.summary, { chains: 1, routes: 1, handlers: 1, relationUses: 2, databaseVertices: 2,
    databaseDependents: 3, calls: 1, clientSymbols: 2, upstreamRoutes: 0, gaps: 0, notices: 0,
    evidence: { direct: 5, bound: 0, candidate: 0, unassessed: 2 } });
  assert.deepEqual(chain?.relationUses.map(({ reachedFrom }) => reachedFrom[0]?.evidence), ['direct', 'direct']);
  assert.deepEqual(route?.calls[0]?.affected.map(({ evidence }) => evidence), ['unassessed', 'unassessed']);
  assert.deepEqual(result.analyses.map(({ id, dispatch, evidenceReported, unresolvedCallsReported }) =>
    [id, dispatch, evidenceReported, unresolvedCallsReported]), [
    ['android-reverse', undefined, false, false],
    ['db', undefined, false, false],
    ['server-forward', 'direct', true, true],
    ['server-reverse', 'direct', true, true],
  ]);
});

test('relation 선택은 사용 심볼에서 역방향으로 핸들러·route·클라이언트까지 잇고 다른 root의 목격을 표시한다', () => {
  const result = report(select({ relations: ['users'] }));
  assert.deepEqual(result.gaps, []);
  const [chain] = result.chains;
  assert.deepEqual(chain?.routes.map(({ method, template, calls }) => [method, template, calls.map(({ call }) => call.symbol?.usr)]), [
    ['POST', '/api/users', ['kt:UsersApi.create']], ['GET', '/api/users/{}', ['kt:UsersApi.get']],
  ]);
  assert.deepEqual(chain?.handlers.map(({ usr, reachedFrom }) => [usr, reachedFrom.map(({ from, depth, witnessRoot }) =>
    [from, depth, witnessRoot])]), [
    ['ts:api/users.create', [['ts:repo/users.findById', 1, 'ts:repo/audit.write']]],
    ['ts:api/users.get', [['ts:repo/users.findById', 2, undefined]]],
  ]);
  assert.deepEqual(chain?.database.map(({ vertex }) => vertex), ['main.users', 'main.users.email']);
  assert.ok(chain?.relationUses.every(({ reachedFrom }) => reachedFrom.length === 0));
});

test('심볼 선택은 핸들러 자신도 route로 잇고, 핸들러에 닿지 않으면 non-http-entry로 남긴다', () => {
  const handler = report(select({ symbols: [{ platform: 'js', usr: 'ts:api/users.get' }] }));
  assert.deepEqual(handler.chains[0]?.routes.map(({ template }) => template), ['/api/users/{}']);
  assert.deepEqual(codes(handler), ['analysis-missing']);
  const job = report(select({ symbols: [{ platform: 'js', usr: 'ts:jobs/purge.run' }] }));
  assert.deepEqual(codes(job), ['analysis-missing', 'non-http-entry']);
  assert.deepEqual(job.chains[0]?.routes, []);
  assert.equal(hasTraceGaps(job), true);
});

test('같은 입력은 문서·분석 순서와 무관하게 바이트 단위로 같은 출력을 낸다', () => {
  const forward = build();
  const shuffled: TraceInput = { ...forward, documents: [...forward.documents].reverse(), analyses: [...forward.analyses].reverse() };
  assert.equal(encodeSortedJson(createTraceReport(shuffled)), encodeSortedJson(createTraceReport(forward)));
  const relation = build(select({ relations: ['users', 'audit_log'] }));
  assert.equal(encodeSortedJson(createTraceReport({ ...relation, documents: [...relation.documents].reverse() })),
    encodeSortedJson(createTraceReport(relation)));
});

test('다른 root에서 닿은 root 테이블도 DB 의존자로 싣고 그 너머는 목격 root를 표시한다', () => {
  const result = report((value) => {
    const db = value.analyses.db;
    db.roots.push({ id: 'main.orders', symbol: { usr: 'main.orders', kind: 'table' } });
    db.reached.push({ symbol: { usr: 'main.order_items', kind: 'table' }, via: 'main.orders', depth: 1, roots: [0, 2],
      relationships: ['references'] });
    db.reached.sort((left: any, right: any) => left.depth - right.depth || (left.symbol.usr < right.symbol.usr ? -1 : 1));
  });
  assert.deepEqual(result.gaps, []);
  const users = result.chains[0]!.database.find(({ vertex }) => vertex === 'main.users')!;
  assert.deepEqual(users.dependents.map(({ usr, path, witnessRoot }) => [usr, path, witnessRoot]), [
    ['main.active_users', ['main.users', 'main.active_users'], undefined],
    ['main.order_items', ['main.orders', 'main.order_items'], 'main.orders'],
    ['main.orders', ['main.users', 'main.orders'], undefined],
  ]);
});

test('root를 거쳐 돌아오는 목격 경로는 지어내지 않고 witness-partial로 표시한다', () => {
  const result = report((value) => {
    const db = value.analyses.db;
    db.roots.push({ id: 'main.orders', symbol: { usr: 'main.orders' } });
    db.reached = [
      { symbol: { usr: 'main.audit_view' }, via: 'main.users', depth: 1, roots: [0] },
      { symbol: { usr: 'main.v' }, via: 'main.orders', depth: 1, roots: [0, 2] },
      { symbol: { usr: 'main.orders' }, via: 'main.v', depth: 3, roots: [0] },
    ];
  });
  const users = result.chains[0]!.database.find(({ vertex }) => vertex === 'main.users')!;
  assert.deepEqual(users.dependents.map(({ usr, depth, path, witnessRoot, witnessPartial }) =>
    [usr, depth, path, witnessRoot, witnessPartial]), [
    ['main.audit_view', 1, ['main.users', 'main.audit_view'], undefined, undefined],
    ['main.v', 1, ['main.orders', 'main.v'], 'main.orders', undefined],
    ['main.orders', 3, ['main.v', 'main.orders'], undefined, true],
  ]);
  assert.deepEqual(result.gaps.map(({ code, analysis, symbol }) => [code, analysis, symbol]),
    [['witness-partial', 'db', { platform: 'sql', usr: 'main.orders' }]]);
});

test('핸들러·relation-use 도달에서도 root 순환 목격은 witness-partial이다', () => {
  const forward = report((value) => {
    const graph = value.analyses['server-forward'];
    graph.roots.push({ id: 'ts:repo/users.findById', symbol: { usr: 'ts:repo/users.findById' } });
    graph.reached = [
      { symbol: { usr: 'ts:repo/audit.write' }, via: 'ts:api/users.create', depth: 1, roots: [0] },
      { symbol: { usr: 'ts:service/users.load' }, via: 'ts:repo/users.findById', depth: 1, roots: [0, 1, 2] },
      { symbol: { usr: 'ts:repo/users.findById' }, via: 'ts:service/users.load', depth: 2, roots: [0, 1] },
    ];
  });
  assert.ok(forward.chains[0]!.relationUses.every(({ reachedFrom }) => reachedFrom[0]?.witnessPartial === true));
  assert.deepEqual(forward.gaps.map(({ code, symbol }) => [code, symbol?.usr]), [['witness-partial', 'ts:repo/users.findById']]);
  const reverse = report((value) => {
    const graph = value.analyses['server-reverse'];
    graph.roots.push({ id: 'ts:api/users.get', symbol: { usr: 'ts:api/users.get' } });
    graph.reached = [
      { symbol: { usr: 'ts:api/users.create' }, via: 'ts:repo/audit.write', depth: 1, roots: [0, 1] },
      { symbol: { usr: 'ts:service/users.load' }, via: 'ts:api/users.get', depth: 1, roots: [1, 2] },
      { symbol: { usr: 'ts:api/users.get' }, via: 'ts:service/users.load', depth: 2, roots: [1] },
    ];
    value.context.selection = { relations: ['users'] };
  });
  const get = reverse.chains[0]!.handlers.find(({ usr }) => usr === 'ts:api/users.get')!;
  assert.deepEqual(get.reachedFrom.map(({ path, witnessPartial }) => [path, witnessPartial]),
    [[['ts:service/users.load', 'ts:api/users.get'], true]]);
  assert.ok(reverse.gaps.some(({ code, symbol }) => code === 'witness-partial' && symbol?.usr === 'ts:api/users.get'));
});

test('같은 root의 분석이 여럿이면 root 자신의 경로, depth, 분석 id 순으로 한 근거만 싣는다', () => {
  const result = report((value) => {
    for (const id of ['server-forward', 'android-reverse']) {
      const copy = structuredClone(value.analyses[id]);
      value.analyses[`z-${id}`] = copy;
      value.context.analyses.push({ ...value.context.analyses.find((entry: any) => entry.id === id), id: `z-${id}` });
    }
    // z-android-reverse에서는 ProfileViewModel이 더 가깝지만 다른 root의 목격으로만 닿는다.
    const reverse = value.analyses['z-android-reverse'];
    reverse.reached = [...reverse.reached.filter((row: any) => row.symbol.usr !== 'kt:ProfileViewModel.refresh'),
      { symbol: { usr: 'kt:ProfileViewModel.refresh' }, via: 'kt:UsersApi.create', depth: 1, roots: [0, 1] }]
      .sort((left: any, right: any) => left.depth - right.depth || (left.symbol.usr < right.symbol.usr ? -1 : 1));
  });
  const chain = result.chains[0]!;
  assert.deepEqual(chain.relationUses.map(({ reachedFrom }) => reachedFrom.map(({ analysis }) => analysis)),
    [['server-forward'], ['server-forward']]);
  assert.deepEqual(chain.routes[0]?.calls[0]?.affected.map(({ usr, analysis, witnessRoot }) => [usr, analysis, witnessRoot]), [
    ['kt:UsersRepository.load', 'android-reverse', undefined],
    ['kt:ProfileViewModel.refresh', 'android-reverse', undefined],
  ]);
});

test('핸들러·호출·선언 측 심볼이 없으면 각 hop을 gap으로 남긴다', () => {
  assert.deepEqual(codes(report((value) => { delete value.docs.server.facts[0].symbol; })), ['handler-without-symbol']);
  assert.deepEqual(codes(report((value) => { delete value.docs.android.facts[0].symbol; })), ['call-without-symbol']);
  assert.deepEqual(codes(report((value) => { delete value.docs.sql.facts[0].symbol.usr; })), ['relation-decl-without-symbol']);
  const unsymbolized = report((value) => { delete value.docs.persistence.facts[2].symbol; });
  assert.deepEqual(codes(unsymbolized), ['relation-use-without-symbol']);
  assert.match(unsymbolized.gaps[0]!.detail, /^1 js relation use/);
  const relation = report((value) => {
    delete value.docs.persistence.facts[2].symbol;
    value.context.selection = { relations: ['audit_log'] };
  });
  assert.deepEqual(codes(relation), ['analysis-missing', 'relation-use-without-symbol']);
  assert.equal(relation.gaps.find(({ code }) => code === 'relation-use-without-symbol')?.evidence?.location?.path,
    'server/db/audit.ts');
});

test('계약만 있는 route와 없는 route는 핸들러를 만들지 않고 gap이다', () => {
  const contract = report((value) => {
    value.docs.openapi = { format: 'bridge-facts', version: 1, tool: { name: 'synthetic', version: '0' },
      generatedAt: '2026-09-27T00:00:00Z', platform: 'openapi', target: 'http', project: '/work/trace-example', roles: ['server'],
      limitations: [], facts: [{ kind: 'route-contract', method: 'GET', channel: '/api/health', dynamic: false, pathAnchor: 'root',
        location: { path: 'openapi.yaml', line: 3, column: 3 }, symbol: { qualifiedName: 'getHealth' } }] };
    value.context.documents.push('openapi.json');
    value.context.selection = { routes: [{ method: 'GET', template: '/api/health' }] };
  });
  assert.deepEqual(codes(contract), ['route-contract-only']);
  assert.equal(contract.chains[0]?.routes[0]?.contracts.length, 1);
  const missing = report(select({ routes: [{ method: 'GET', template: '/nope' }, { method: 'GET', template: '/api/users/{}', scope: 'x' }] }));
  assert.deepEqual(codes(missing), ['route-without-decl']);
  assert.equal(missing.gaps.length, 2);
  assert.deepEqual(missing.chains, []);
});

test('선언이 없는 route 선택은 그 route와 겹칠 수 있는 dynamic 선언이 있을 때만 route-dynamic-decls를 더한다', () => {
  const withDynamic = (dynamicScope?: unknown) => (value: Fixture) => {
    value.docs.server.facts.push({ kind: 'route-decl', method: 'ANY', channel: null, dynamic: true, pathAnchor: 'root',
      location: { path: 'server/routes/admin.ts', line: 5, column: 3 }, symbol: { qualifiedName: 'admin.any', usr: 'ts:api/admin' },
      ...(dynamicScope === undefined ? {} : { dynamicScope }) });
    value.context.selection = { routes: [{ method: 'GET', template: '/admin/panel' }, { method: 'POST', template: '/nope' }] };
  };
  const scoped = report(withDynamic({ templatePrefixes: ['/admin'], methods: ['GET'] }));
  assert.deepEqual(codes(scoped), ['route-dynamic-decls', 'route-without-decl']);
  assert.deepEqual(scoped.gaps.filter(({ code }) => code === 'route-dynamic-decls').map(({ route, detail }) => [route, detail]), [[
    { scope: 'default', method: 'GET', template: '/admin/panel' },
    '1 dynamic route declaration(s) or contract(s) in this scope may serve this route; their templates are unknown, so their '
      + 'handlers and callers are not in this trace.',
  ]]);
  assert.equal(scoped.gaps.filter(({ code }) => code === 'route-without-decl').length, 2);
  // 같은 사실을 다른 스코프로 실은 문서가 하나 더 있어도(둘 다 겹침) 선언 하나로 센다.
  const duplicated = report((value) => {
    withDynamic({ templatePrefixes: ['/admin'], methods: ['GET'] })(value);
    value.docs.serverCopy = structuredClone(value.docs.server);
    value.docs.serverCopy.facts.at(-1).dynamicScope = { templatePrefixes: ['/admin/panel'] };
    value.context.documents.push('server-copy.http.json');
  });
  assert.match(duplicated.gaps.find(({ code }) => code === 'route-dynamic-decls')!.detail, /^1 dynamic route declaration/);
  // 스코프 없는 dynamic 선언은 어떤 route든 받을 수 있다.
  const unscoped = report(withDynamic());
  assert.deepEqual(unscoped.gaps.filter(({ code }) => code === 'route-dynamic-decls').map(({ route }) => route?.template),
    ['/admin/panel', '/nope']);
});

test('분석이 없거나 잘렸거나 root 귀속이 부분적이면 gap이다', () => {
  assert.deepEqual(codes(report((value) => { delete value.analyses['server-forward']; })), ['analysis-missing']);
  assert.deepEqual(codes(report((value) => { delete value.analyses.db; })), ['analysis-missing']);
  assert.deepEqual(codes(report((value) => { delete value.analyses['android-reverse']; })), ['analysis-missing']);
  const truncated = report((value) => {
    value.analyses['server-forward'].truncated = true;
    value.analyses['server-forward'].truncationReasons = ['depth'];
  });
  assert.deepEqual(codes(truncated), ['analysis-truncated']);
  assert.match(truncated.gaps[0]!.detail, /\(depth\)/);
  const capped = report((value) => {
    const forward = value.analyses['server-forward'];
    const others = Array.from({ length: 64 }, (_, index) => `ts:aa/${String(index).padStart(2, '0')}`);
    forward.roots = [...others.map((id) => ({ id })), ...forward.roots];
    forward.rootsTruncated = true;
    forward.reached = [
      { symbol: { usr: 'ts:shared' }, via: others[0], depth: 1, roots: others.map((_, index) => index) },
      ...forward.reached.map((row: any) => ({ ...row, roots: row.roots.map((index: number) => index + 64) })),
    ].sort((left: any, right: any) => left.depth - right.depth || (left.symbol.usr < right.symbol.usr ? -1 : 1));
  });
  assert.deepEqual(codes(capped), ['analysis-truncated']);
  assert.match(capped.gaps[0]!.detail, /64 roots/);
  // 생산자가 해석하지 못한 요청은 symbol 없는 root로 남는다. 같은 문자열이어도 생산자 id로 잇지 않는다.
  const unresolved = report((value) => {
    const forward = value.analyses['server-forward'];
    forward.roots[1] = { id: 'ts:api/users.get' };
    forward.reached = forward.reached.filter((row: any) => row.symbol.usr === 'ts:repo/audit.write');
    forward.truncated = true;
    forward.truncationReasons = ['root-not-found'];
  });
  // 생산자가 root-not-found로 신고한 root를 따라가야 하는 hop은 analysis-missing이 아니라 root별 gap이다.
  assert.deepEqual(unresolved.gaps.map(({ code, analysis, symbol }) => [code, analysis, symbol?.usr]),
    [['analysis-root-not-found', 'server-forward', 'ts:api/users.get']]);
  const legacy = traversalGraphFromImpact({ id: 'android-legacy', platform: 'kotlin', tool: { name: 'kartograph', version: '1' },
    requested: { files: [], symbols: ['x'] },
    roots: [{ id: 'kt:UsersApi.create', qualifiedName: 'create' }, { id: 'kt:UsersApi.get', qualifiedName: 'get' }],
    affected: [{ symbol: { id: 'kt:Screen', qualifiedName: 'Screen' }, via: 'kt:UsersApi.get', depth: 1, relationships: [] }],
    limitations: [], truncated: false }, 'kartograph-impact');
  const witness = report((value) => { delete value.analyses['android-reverse']; },
    [{ id: 'android-legacy', platform: 'kotlin', role: 'reverse', graph: legacy }]);
  assert.deepEqual(codes(witness), ['analysis-revision-unknown', 'roots-provenance-partial']);
  assert.equal(witness.analyses.find(({ id }) => id === 'android-legacy')?.tool, undefined);
});

test('root-not-found는 못 찾은 root를 쓰는 hop에만 gap이고 찾은 root의 hop은 잘리지 않은 것으로 본다', () => {
  /** Android 역방향 분석이 POST 호출 root(kt:UsersApi.create)를 찾지 못했다고 신고하게 한다. */
  const notFound = (reasons: string[], symbolless = true) => (value: Fixture) => {
    const android = value.analyses['android-reverse'];
    if (symbolless) android.roots[0] = { id: 'kt:UsersApi.create' };
    android.reached = android.reached.filter((row: any) => row.roots[0] !== 0);
    Object.assign(android, { truncated: true, truncationReasons: reasons, limitations: ['root-not-found: kt:UsersApi.create'] });
  };
  // GET 호출(찾은 root)만 쓰는 체인은 온전하다 — --strict가 실패하지 않는다.
  const found = report(notFound(['root-not-found']));
  assert.deepEqual(found.gaps, []);
  assert.equal(hasTraceGaps(found), false);
  assert.deepEqual(found.chains[0]?.routes[0]?.calls[0]?.affected.map(({ usr }) => usr),
    ['kt:UsersRepository.load', 'kt:ProfileViewModel.refresh']);
  assert.deepEqual(found.analysisLimitations, [{ analysis: 'android-reverse', message: 'root-not-found: kt:UsersApi.create' }]);
  // 못 찾은 root를 따라가야 하는 POST 체인만 root별 gap을 받는다.
  const post = report((value) => {
    notFound(['root-not-found'])(value);
    value.context.selection = { routes: [{ method: 'POST', template: '/api/users' }] };
  });
  // (fixture의 DB 의존자 순회가 main.audit_log를 root로 받지 않아 남는 analysis-missing은 이 변경과 무관하다.)
  assert.deepEqual(post.gaps.filter(({ symbol }) => symbol?.platform === 'kotlin').map(({ code, analysis, symbol }) =>
    [code, analysis, symbol?.usr]), [['analysis-root-not-found', 'android-reverse', 'kt:UsersApi.create']]);
  assert.ok(!post.gaps.some(({ code }) => code === 'analysis-truncated'));
  // 다른 사유가 함께 있으면 찾은 root의 hop도 그 사유로 잘렸다.
  const depth = report(notFound(['depth', 'root-not-found']));
  assert.deepEqual(depth.gaps.map(({ code, detail }) => [code, /\(depth\)/.test(detail)]), [['analysis-truncated', true]]);
  // symbol 없는 root 없이 root-not-found만 신고한 문서는 계약 밖이라 보수적으로 잘린 것으로 본다.
  const orphan = report(notFound(['root-not-found'], false));
  assert.deepEqual(orphan.gaps.map(({ code, detail }) => [code, /\(root-not-found\)/.test(detail)]), [['analysis-truncated', true]]);
});

test('revision이 context나 서로와 다르면 stale-analysis다', () => {
  assert.deepEqual(codes(report((value) => { value.analyses['server-forward'].revision = 'rev-0'; })), ['stale-analysis']);
  assert.deepEqual(codes(report((value) => { delete value.analyses['server-forward'].revision; })), ['analysis-revision-unknown']);
  const noContext = report((value) => {
    delete value.context.revision;
    value.analyses['server-forward'].revision = 'rev-0';
  });
  assert.deepEqual(codes(noContext), ['stale-analysis']);
  assert.equal(noContext.gaps.length, 4);
  assert.deepEqual(codes(report((value) => { delete value.context.revision; })), []);
  const partial = report((value) => {
    delete value.context.revision;
    delete value.analyses['server-forward'].revision;
  });
  assert.deepEqual(codes(partial), ['analysis-revision-unknown']);
  assert.equal(partial.gaps[0]?.analysis, 'server-forward');
  assert.match(partial.gaps[0]!.detail, /other analyses/i);
  const graphs = report((value) => {
    const other = structuredClone(value.analyses.db);
    other.graphRevision = 'catalog-2';
    other.roots = [{ id: 'main.audit_log' }];
    other.reached = [];
    value.analyses['db-2'] = other;
    value.context.analyses.push({ id: 'db-2', platform: 'sql', role: 'db-dependents', path: 'db-2.json' });
  });
  assert.deepEqual(codes(graphs), ['stale-analysis']);
  assert.equal(graphs.gaps.length, 2);
});

test('귀속되지 않은 호출은 개수만 gap으로 싣고 경로·host는 어떤 필드에도 싣지 않는다', () => {
  const result = report((value) => {
    value.docs.server.service = 'api';
    value.docs.android.facts.push({ kind: 'route-call', method: 'POST', channel: '/secret-hook/{}', dynamic: false, pathAnchor: 'root',
      authority: 'hooks.example.com', service: 'other', location: { path: 'android/Hook.kt', line: 3, column: 1 },
      symbol: { qualifiedName: 'Hook.send', usr: 'kt:Hook.send' } });
    value.docs.android.facts[0].service = 'api';
    value.context.selection = { routes: [{ method: 'GET', template: '/api/users/{}', scope: 'api' }] };
  });
  assert.deepEqual(codes(result), ['unattributed-calls-omitted']);
  const text = encodeSortedJson(result);
  assert.doesNotMatch(text, /secret-hook|hooks\.example\.com|Hook\.send/);
  // service가 다른 호출은 이 scope에 닿을 수 없어 세지 않는다. 이름 없는 호출 하나만 이 scope의 공백이다.
  assert.match(result.gaps[0]!.detail, /^1 route call/);
  assert.equal(result.chains[0]?.routes[0]?.calls.length, 1);
});

test('모호·테스트 소스·동적 호출과 클라이언트 미스캔을 gap으로 남긴다', () => {
  const ambiguous = report((value) => {
    value.docs.server.facts.push(
      { kind: 'route-decl', method: 'GET', channel: '/f/a{}', dynamic: false, pathAnchor: 'root',
        location: { path: 'server/f.ts', line: 1, column: 1 }, symbol: { qualifiedName: 'f.a', usr: 'ts:f.a' } },
      { kind: 'route-decl', method: 'GET', channel: '/f/{}b', dynamic: false, pathAnchor: 'root',
        location: { path: 'server/f.ts', line: 2, column: 1 }, symbol: { qualifiedName: 'f.b', usr: 'ts:f.b' } });
    value.docs.android.facts.push({ kind: 'route-call', method: 'GET', channel: '/f/axb', dynamic: false, pathAnchor: 'root',
      location: { path: 'android/F.kt', line: 1, column: 1 }, symbol: { qualifiedName: 'F.get', usr: 'kt:F.get' } });
    value.context.selection = { routes: [{ method: 'GET', template: '/f/a{}' }] };
  });
  assert.ok(codes(ambiguous).includes('ambiguous-route-call'));
  assert.deepEqual(ambiguous.chains[0]?.routes[0]?.calls, []);
  const testSource = report((value) => {
    value.docs.android.sourceSets = { tests: 'included' };
    value.docs.android.facts[0].testSource = true;
    value.docs.server.sourceSets = { tests: 'included' };
    value.docs.server.facts.push({ ...value.docs.server.facts[0], testSource: true,
      location: { path: 'server/test/users.test.ts', line: 1, column: 1 } });
  });
  assert.deepEqual(codes(testSource), ['test-source-omitted']);
  const testOnly = report((value) => {
    value.docs.server.sourceSets = { tests: 'included' };
    value.docs.server.facts[0].testSource = true;
  });
  assert.deepEqual(codes(testOnly), ['test-source-omitted']);
  assert.deepEqual(testOnly.chains[0]?.handlers, []);
  assert.match(testSource.gaps[0]!.detail, /^2 test-source/);
  assert.deepEqual(testSource.chains[0]?.routes[0]?.calls, []);
  const dynamic = report((value) => {
    value.docs.android.facts.push({ kind: 'route-call', method: 'GET', channel: 'base + path', dynamic: true, pathAnchor: 'root',
      location: { path: 'android/D.kt', line: 1, column: 1 } });
  });
  assert.deepEqual(codes(dynamic), ['dynamic-route-calls']);
  const serverOnly = report((value) => { delete value.docs.android; });
  assert.deepEqual(codes(serverOnly), ['http-clients-unscanned']);
  assert.equal(serverOnly.chains[0]?.relationUses.length, 2);
});

test('trace 구성은 한쪽 http 문서만으로도 조인하지만 strict 구성은 그대로 거부한다', () => {
  const documents = build((value) => { delete value.docs.android; }).documents;
  assert.throws(() => joinBridgeDocuments(documents), BridgeJoinValidationError);
  assert.equal(joinBridgeDocuments(documents, { composition: 'trace' }).routes?.scopes.length, 1);
});

test('원문인지 escape인지 모르는 dart 컬럼은 같은 철자의 선언으로 잇지 않는다', () => {
  const columns = (platform: string) => report((value) => {
    value.docs.persistence.platform = platform;
    const base = value.docs.persistence.facts.find(({ channel }: { channel: string }) => channel.endsWith('users'));
    value.docs.persistence.facts.push({ ...base, method: 'a%2Eb', location: { path: 'lib/users.x', line: 8, column: 1 } });
    value.docs.sql.facts.push({ kind: 'relation-decl', channel: 'main.users', method: 'a%2Eb', dynamic: false,
      symbol: { qualifiedName: 'main.users.a%2Eb', usr: 'main.users.a%2Eb' } });
    value.context.selection = { relations: ['main.users'] };
  });
  const resolved = (document: ReturnType<typeof report>) => document.chains[0]?.relationUses.map(({ resolved: found }) => found?.column);
  assert.ok(resolved(columns('python'))?.includes('a%2Eb'));
  assert.ok(!resolved(columns('dart'))?.includes('a%2Eb'));
  assert.ok(columns('dart').gaps.some(({ code, detail }) => code === 'column-use-without-decl' && /percent-escaped/.test(detail)));
});

test('조인하지 못한 relation-use와 모호한 선택은 hop 대신 gap이다', () => {
  const unjoined = report((value) => {
    const base = value.docs.persistence.facts[0];
    value.docs.persistence.facts.push(
      { ...base, channel: 'ghosts', location: { path: 'server/db/users.ts', line: 7, column: 1 } },
      { ...base, method: 'nickname', location: { path: 'server/db/users.ts', line: 8, column: 1 } },
      { ...base, channel: 'tableFor(kind)', dynamic: true, location: { path: 'server/db/users.ts', line: 9, column: 1 } });
  });
  assert.deepEqual(codes(unjoined), ['column-use-without-decl', 'dynamic-relation-use', 'relation-use-without-decl']);
  assert.equal(unjoined.gaps.filter(({ code }) => code === 'relation-use-without-decl').length, 1);
  assert.ok(unjoined.chains[0]?.relationUses.every(({ relation }) => relation !== 'tableFor(kind)'));
  const ambiguous = (selection: unknown) => report((value) => {
    value.docs.sql.facts.push({ kind: 'relation-decl', channel: 'audit.users', dynamic: false,
      symbol: { qualifiedName: 'audit.users', usr: 'audit.users' } });
    value.context.selection = selection;
  });
  assert.deepEqual(codes(ambiguous({ relations: ['users'] })), ['relation-selection-ambiguous']);
  assert.deepEqual(ambiguous({ relations: ['users'] }).chains, []);
  const qualified = ambiguous({ relations: ['main.users'] });
  assert.deepEqual(codes(qualified), ['relation-use-ambiguous', 'relation-without-use']);
  assert.deepEqual(qualified.chains[0]?.database.map(({ vertex }) => vertex), ['main.users']);
  assert.ok(codes(ambiguous({ routes: [{ method: 'GET', template: '/api/users/{}' }] })).includes('relation-use-ambiguous'));
});

test('relation 선택도 dynamic 사용을 gap으로 밝히고 사용 없음 문구를 약하게 쓴다', () => {
  const result = report((value) => {
    value.docs.persistence.facts.push({ ...value.docs.persistence.facts[0], channel: 'tableFor(kind)', dynamic: true,
      location: { path: 'server/db/users.ts', line: 9, column: 1 } });
    value.docs.sql.facts.push({ kind: 'relation-decl', channel: 'main.unused', dynamic: false,
      symbol: { qualifiedName: 'main.unused', usr: 'main.unused' } });
    value.context.selection = { relations: ['main.unused'] };
  });
  assert.deepEqual(codes(result), ['analysis-missing', 'dynamic-relation-use', 'relation-without-use']);
  assert.equal(result.gaps.find(({ code }) => code === 'dynamic-relation-use')?.evidence?.location?.line, 9);
  assert.match(result.gaps.find(({ code }) => code === 'relation-without-use')!.detail, /1 relation use\(s\) with a non-literal name/);
  assert.deepEqual(result.chains[0]?.relationUses, []);
});

test('dynamic relation-use는 이름이 우연히 해석돼도 hop이 아니고 선택마다 gap 하나다', () => {
  // 원문 식이 선언 이름과 같아도 조인은 dynamic 사실을 잇지 않는다(join의 unjoined-dynamic-relations).
  const addDynamic = (value: Fixture) => {
    value.docs.persistence.facts.push({ ...value.docs.persistence.facts[0], dynamic: true,
      location: { path: 'server/db/users.ts', line: 9, column: 1 } });
  };
  const count = (result: TraceReport) => result.gaps.filter(({ code }) => code === 'dynamic-relation-use').length;
  const route = report(addDynamic);
  assert.equal(count(route), 1);
  assert.equal(route.gaps.length, 1);
  assert.equal(route.chains[0]!.relationUses.length, 2);
  const relation = report((value) => { addDynamic(value); value.context.selection = { relations: ['users', 'main.users'] }; });
  assert.equal(count(relation), 2);
  assert.equal(new Set(relation.gaps.map(({ selector }) => JSON.stringify(selector))).size, 2);
  assert.ok(relation.chains.every(({ relationUses }) => relationUses.length === 2));
});

test('선언이나 사용이 없는 relation 선택은 없음이 아니라 gap이다', () => {
  const ghost = report((value) => {
    value.docs.persistence.facts.push({ ...value.docs.persistence.facts[0], channel: 'ghosts',
      location: { path: 'server/db/users.ts', line: 7, column: 1 } });
    value.context.selection = { relations: ['ghosts', 'nothing'] };
  });
  assert.deepEqual(codes(ghost), ['relation-use-without-decl', 'relation-without-decl']);
  assert.equal(ghost.chains.length, 1);
  assert.deepEqual(ghost.chains[0]?.selector, { relation: 'ghosts' });
  assert.deepEqual(ghost.chains[0]?.handlers.map(({ usr }) => usr), ['ts:api/users.create', 'ts:api/users.get']);
});

test('입력에 없는 측은 전역 gap이다', () => {
  assert.deepEqual(codes(report((value) => { delete value.docs.sql; })), ['persistence-unscanned', 'relation-use-without-decl']);
  const noServer = report((value) => {
    delete value.docs.server;
    value.context.selection = { relations: ['users'] };
  });
  assert.deepEqual(codes(noServer), ['http-server-unscanned', 'non-http-entry']);
  assert.deepEqual(codes(report((value) => {
    delete value.docs.sql;
    delete value.docs.persistence;
    value.context.selection = { symbols: [{ platform: 'js', usr: 'ts:repo/users.findById' }] };
  })), []);
});

test('다른 project·bridge 문서·mixed-targets 입력은 거부한다', () => {
  const input = build();
  assert.throws(() => createTraceReport({ ...input, context: { ...input.context, project: '/elsewhere' } }), TraceInputError);
  const bridge = parseBridgeFactsDocument({ format: 'bridge-facts', version: 1, tool: { name: 't', version: '0' },
    generatedAt: '2026-09-27T00:00:00Z', platform: 'dart', target: 'flutter', project: '/work/trace-example', limitations: [],
    facts: [{ kind: 'channel-create', channel: 'c', dynamic: false, location: { path: 'lib/a.dart', line: 1, column: 1 } }] });
  assert.throws(() => createTraceReport({ ...input, documents: [...input.documents, bridge] }), /bridge-target/);
  const mixed = build((value) => { value.docs.persistence.limitations = ['mixed-targets: synthetic']; });
  assert.throws(() => createTraceReport(mixed), /mixed bridge targets/);
  const empty = parseBridgeFactsDocument({ format: 'bridge-facts', version: 1, tool: { name: 't', version: '0' },
    generatedAt: '2026-09-27T00:00:00Z', platform: 'kotlin', target: null, project: '/work/trace-example', limitations: [], facts: [] });
  assert.deepEqual(createTraceReport({ ...input, documents: [...input.documents, empty] }).gaps, []);
});

/** 순회 문서에서 usr의 도달 정점을 찾는다. */
const row = (graph: any, usr: string) => graph.reached.find(({ symbol }: any) => symbol.usr === usr);

test('근거 등급은 hop마다 실리고 candidate만 candidate-dispatch gap이며 bound는 품질로만 보인다', () => {
  const bound = report((value) => {
    const forward = value.analyses['server-forward'];
    forward.dispatch = 'bound';
    row(forward, 'ts:service/users.load').evidence = 'bound';
    row(forward, 'ts:repo/users.findById').evidence = 'bound';
  });
  assert.deepEqual(bound.gaps, []);
  assert.deepEqual(bound.chains[0]!.relationUses.map(({ reachedFrom }) => reachedFrom[0]?.evidence), ['bound', 'bound']);
  assert.equal(bound.summary.evidence.bound, 2);
  const candidate = report((value) => {
    const forward = value.analyses['server-forward'];
    forward.dispatch = 'candidates';
    row(forward, 'ts:service/users.load').evidence = 'bound';
    row(forward, 'ts:repo/users.findById').evidence = 'candidate';
  });
  const chain = candidate.chains[0]!;
  // hop은 빼지 않고 등급을 표시한다.
  assert.deepEqual(chain.relationUses.map(({ column, reachedFrom }) => [column, reachedFrom[0]?.evidence, reachedFrom[0]?.path]), [
    [undefined, 'candidate', ['ts:api/users.get', 'ts:service/users.load', 'ts:repo/users.findById']],
    ['email', 'candidate', ['ts:api/users.get', 'ts:service/users.load', 'ts:repo/users.findById']],
  ]);
  assert.deepEqual(candidate.gaps.map(({ code, analysis, symbol, evidence }) => [code, analysis, symbol, evidence?.location?.line]), [
    ['candidate-dispatch', 'server-forward', { platform: 'js', usr: 'ts:api/users.get' }, 5],
    ['candidate-dispatch', 'server-forward', { platform: 'js', usr: 'ts:api/users.get' }, 6],
  ]);
  assert.deepEqual(candidate.summary.evidence, { direct: 3, bound: 0, candidate: 2, unassessed: 2 });
  assert.equal(hasTraceGaps(candidate), true);
});

test('클라이언트·DB 영향 목록의 candidate 정점은 시작 심볼·분석별 개수와 예시로 묶는다', () => {
  const result = report((value) => {
    const android = value.analyses['android-reverse'];
    android.dispatch = 'candidates';
    row(android, 'kt:UsersRepository.load').evidence = 'candidate';
    row(android, 'kt:ProfileViewModel.refresh').evidence = 'candidate';
    row(value.analyses.db, 'main.orders').evidence = 'candidate';
  });
  const [client, database] = ['kt:UsersApi.get', 'main.users'].map((usr) =>
    result.gaps.find(({ code, symbol }) => code === 'candidate-dispatch' && symbol?.usr === usr)!);
  assert.equal(result.gaps.length, 2);
  assert.deepEqual(client?.route, { scope: 'default', method: 'GET', template: '/api/users/{}' });
  assert.equal(client?.analysis, 'android-reverse');
  assert.equal(client?.evidence?.symbol?.usr, 'kt:UsersApi.get');
  assert.match(client!.detail, /^2 client symbol\(s\) .*\(e\.g\. kt:UsersRepository\.load, kt:ProfileViewModel\.refresh\)\.$/);
  assert.equal(database?.analysis, 'db');
  assert.match(database!.detail, /^1 database symbol\(s\) .*\(e\.g\. main\.orders\)\.$/);
  // android 문서가 dispatch를 선언하므로 등급 없는 정점도 없고, DB는 sql이라 direct다.
  assert.deepEqual(result.summary.evidence, { direct: 4, bound: 0, candidate: 3, unassessed: 0 });
});

test('역방향 핸들러 도달이 candidate면 hop마다 gap이고, 더 강한 근거의 분석이 있으면 그 근거를 쓴다', () => {
  const candidateReverse = (value: Fixture) => {
    row(value.analyses['server-reverse'], 'ts:api/users.get').evidence = 'candidate';
    value.context.selection = { relations: ['users'] };
  };
  const result = report(candidateReverse);
  const get = result.chains[0]!.handlers.find(({ usr }) => usr === 'ts:api/users.get')!;
  assert.deepEqual(get.reachedFrom.map(({ from, evidence }) => [from, evidence]), [['ts:repo/users.findById', 'candidate']]);
  assert.deepEqual(result.gaps.map(({ code, symbol }) => [code, symbol?.usr]), [['candidate-dispatch', 'ts:api/users.get']]);
  assert.match(result.gaps[0]!.detail, /from ts:repo\/users\.findById only through possible-implementation/);
  // 같은 root의 다른 분석이 direct로 닿으면 그 hop은 candidate에만 기대지 않는다.
  const merged = report((value) => {
    candidateReverse(value);
    value.analyses['z-server-reverse'] = structuredClone(fixture.analyses['server-reverse']);
    value.context.analyses.push({ id: 'z-server-reverse', platform: 'js', role: 'reverse', path: 'z.json' });
  });
  const mergedGet = merged.chains[0]!.handlers.find(({ usr }) => usr === 'ts:api/users.get')!;
  assert.deepEqual(mergedGet.reachedFrom.map(({ analysis, evidence }) => [analysis, evidence]), [['z-server-reverse', 'direct']]);
  assert.deepEqual(merged.gaps, []);
});

test('핸들러 root나 그 도달 정점에 잇지 못한 호출이 있으면 reach-possibly-incomplete다', () => {
  const result = report((value) => {
    const forward = value.analyses['server-forward'];
    forward.roots[1].unresolvedCalls = 2;
    row(forward, 'ts:service/users.load').unresolvedCalls = 3;
    // POST 핸들러에서만 닿는 정점은 GET 체인의 공백이 아니다.
    row(forward, 'ts:repo/audit.write').unresolvedCalls = 7;
  });
  assert.deepEqual(result.gaps.map(({ code, analysis, symbol }) => [code, analysis, symbol]),
    [['reach-possibly-incomplete', 'server-forward', { platform: 'js', usr: 'ts:api/users.get' }]]);
  assert.equal(result.gaps[0]!.detail, '5 outgoing call site(s) in 2 symbol(s) reachable from this handler could not be '
    + 'linked by the producer, so relation uses behind them may be missing (e.g. ts:api/users.get, ts:service/users.load).');
  // 체인 hop은 그대로다.
  assert.equal(result.chains[0]!.relationUses.length, 2);
  // 예시는 핸들러, 그다음 문서의 (depth, usr) 순으로 5개까지다.
  const many = report((value) => {
    const forward = value.analyses['server-forward'];
    const extra = Array.from({ length: 6 }, (_, index) => ({ symbol: { usr: `ts:lib/x${index}` }, via: 'ts:repo/users.findById',
      depth: 3, roots: [0, 1], unresolvedCalls: 1 }));
    forward.reached.push(...extra);
    row(forward, 'ts:repo/users.findById').unresolvedCalls = 1;
  });
  assert.match(many.gaps[0]!.detail, /^7 outgoing call site\(s\) in 7 symbol\(s\) .*\(e\.g\. ts:repo\/users\.findById, ts:lib\/x0, ts:lib\/x1, ts:lib\/x2, ts:lib\/x3, and 2 more\)\.$/);
});

test('잇지 못한 호출을 신고하지 않는 정방향 분석은 reach-completeness-unknown이다', () => {
  const unknown = report((value) => { delete value.analyses['server-forward'].dispatch; });
  assert.deepEqual(unknown.gaps.map(({ code, analysis, selector }) => [code, analysis, selector]),
    [['reach-completeness-unknown', 'server-forward', { route: { method: 'GET', template: '/api/users/{}' } }]]);
  // dispatch도 등급도 없으면 relation-use hop은 unassessed다(gap 없음).
  assert.deepEqual(unknown.chains[0]!.relationUses.map(({ reachedFrom }) => reachedFrom[0]?.evidence), ['unassessed', 'unassessed']);
  assert.equal(unknown.analyses.find(({ id }) => id === 'server-forward')?.unresolvedCallsReported, false);
  // dispatch가 없어도 어느 정점이든 unresolvedCalls를 실으면 신고하는 문서다. 이 핸들러에서 닿지 않으면 gap이 없다.
  const inferred = report((value) => {
    const forward = value.analyses['server-forward'];
    delete forward.dispatch;
    row(forward, 'ts:repo/audit.write').unresolvedCalls = 1;
  });
  assert.deepEqual(inferred.gaps, []);
  // 역방향·DB 분석은 신고하지 않아도 이 gap을 만들지 않는다(fixture의 android·db 문서).
  assert.deepEqual(report().gaps, []);
  // 핸들러가 둘인 route 선택도 분석별 gap 하나다.
  const twoHandlers = report((value) => {
    delete value.analyses['server-forward'].dispatch;
    value.docs.server.facts.push({ ...value.docs.server.facts.find((fact: any) => fact.channel === '/api/users/{}'),
      location: { path: 'server/api/users-v2.ts', line: 1, column: 1 },
      symbol: { qualifiedName: 'users.create', usr: 'ts:api/users.create' } });
  });
  assert.equal(twoHandlers.gaps.filter(({ code }) => code === 'reach-completeness-unknown').length, 1);
});

test('근거 등급·완전성 gap이 있는 출력도 입력 순서와 무관하게 바이트 단위로 같다', () => {
  const mutate = (value: Fixture) => {
    const forward = value.analyses['server-forward'];
    forward.roots[1].unresolvedCalls = 2;
    row(forward, 'ts:repo/users.findById').evidence = 'candidate';
    row(value.analyses['android-reverse'], 'kt:ProfileViewModel.refresh').evidence = 'bound';
    value.analyses['z-forward'] = structuredClone(fixture.analyses['server-forward']);
    delete value.analyses['z-forward'].dispatch;
    value.context.analyses.push({ id: 'z-forward', platform: 'js', role: 'forward', path: 'z.json' });
  };
  const input = build(mutate);
  const first = encodeSortedJson(createTraceReport(input));
  assert.equal(encodeSortedJson(createTraceReport({ ...input, analyses: [...input.analyses].reverse(),
    documents: [...input.documents].reverse() })), first);
  const result = createTraceReport(input);
  // z-forward는 direct가 아니라 unassessed이므로 relation-use hop은 server-forward의 candidate를 고른다.
  assert.deepEqual(codes(result), ['candidate-dispatch', 'reach-completeness-unknown', 'reach-possibly-incomplete']);
});

test('같은 핸들러를 root로 한 분석 중 신고하지 않는 쪽이 있으면 신고하는 쪽이 깨끗해도 completeness gap이다', () => {
  // 합친 hop은 신고하지 않는 분석에서만 올 수 있다. 여기서는 z-forward만 GET 핸들러에서 audit.write에 닿으므로,
  // server-forward의 "잇지 못한 호출 0"은 그 hop의 완전성을 보증하지 않는다.
  const result = report((value) => {
    const legacy = structuredClone(value.analyses['server-forward']);
    delete legacy.dispatch;
    row(legacy, 'ts:repo/audit.write').roots = [0, 1];
    value.analyses['z-forward'] = legacy;
    value.context.analyses.push({ id: 'z-forward', platform: 'js', role: 'forward', path: 'z.json' });
  });
  // audit_log 사용이 새로 닿아 그 VertexId의 DB 분석이 없다는 gap도 함께 남는다(fixture의 DB 분석은 users만 root).
  assert.deepEqual(result.gaps.map(({ code, analysis, symbol }) => [code, analysis ?? symbol?.usr]),
    [['reach-completeness-unknown', 'z-forward'], ['analysis-missing', 'main.audit_log']]);
  const audit = result.chains[0]!.relationUses.find(({ relation }) => relation === 'audit_log')!;
  assert.deepEqual(audit.reachedFrom.map(({ analysis, evidence }) => [analysis, evidence]), [['z-forward', 'unassessed']]);
  assert.equal(hasTraceGaps(result), true);
});

test('platform python 서버 문서와 python forward·reverse 순회도 같은 route→핸들러→relation-use 체인을 만든다', () => {
  const baseline = report();
  const python = report((value) => {
    for (const name of ['server', 'persistence']) value.docs[name].platform = 'python';
    for (const id of ['server-forward', 'server-reverse']) value.analyses[id].platform = 'python';
    value.context.analyses = value.context.analyses.map((entry: { id: string; platform: string }) =>
      (entry.id.startsWith('server-') ? { ...entry, platform: 'python' } : entry));
  });
  assert.deepEqual(python.gaps, []);
  const [chain] = python.chains;
  assert.deepEqual(chain?.handlers.map(({ usr, platform }) => [usr, platform]), [['ts:api/users.get', 'python']]);
  assert.deepEqual(chain?.relationUses.map(({ relation, column }) => [relation, column]),
    baseline.chains[0]!.relationUses.map(({ relation, column }) => [relation, column]));
  assert.deepEqual(python.summary, baseline.summary);
});

test('platform go·rust 서버 문서와 그 forward·reverse 순회도 같은 route→핸들러→relation-use 체인을 만든다', () => {
  const baseline = report();
  for (const platform of ['go', 'rust']) {
    const result = report((value) => {
      for (const name of ['server', 'persistence']) value.docs[name].platform = platform;
      for (const id of ['server-forward', 'server-reverse']) value.analyses[id].platform = platform;
      value.context.analyses = value.context.analyses.map((entry: { id: string; platform: string }) =>
        (entry.id.startsWith('server-') ? { ...entry, platform } : entry));
    });
    assert.deepEqual(result.gaps, [], platform);
    assert.deepEqual(result.chains[0]?.handlers.map(({ usr, platform: value }) => [usr, value]), [['ts:api/users.get', platform]]);
    assert.deepEqual(result.summary, baseline.summary, platform);
  }
});

/**
 * GET /api/users/{}를 부르는 Android 호출 `calls`개를 더하고, 호출마다 자기 정점 `rows`개에만 닿는 역방향 분석
 * `android-bulk`를 더한다. 호출 hop 하나가 1 + rows 항목이라 체인 항목은 fixture의 13개 + calls × (1 + rows)다.
 */
const bulkCalls = (calls: number, rows: number) => (value: Fixture) => {
  const id = (index: number) => `kt:Bulk.${String(index).padStart(3, '0')}`;
  const reached = [];
  for (let index = 0; index < calls; index++) {
    value.docs.android.facts.push({ kind: 'route-call', method: 'GET', channel: '/api/users/{}', dynamic: false, pathAnchor: 'root',
      location: { path: 'android/Bulk.kt', line: index + 1, column: 1 }, symbol: { qualifiedName: `Bulk.call${index}`, usr: id(index) } });
    for (let row = 0; row < rows; row++) {
      reached.push({ symbol: { usr: `${id(index)}.${String(row).padStart(3, '0')}` }, via: id(index), depth: 1, roots: [index] });
    }
  }
  value.analyses['android-bulk'] = { ...structuredClone(fixture.analyses['android-reverse']),
    roots: Array.from({ length: calls }, (_, index) => ({ id: id(index), symbol: { usr: id(index) } })), reached };
  value.context.analyses.push({ id: 'android-bulk', path: 'android-bulk.json', platform: 'kotlin', role: 'reverse' });
};

/**
 * 분석 `id`의 정점 행을 감싸 depth를 읽은 행의 usr를 `touched`에 모은다. route 선택에서 정점의 depth는 영향 행을
 * 만들 때만 읽으므로, 실제로 만든 영향 행을 시간에 기대지 않고 센다.
 */
function touching(input: TraceInput, id: string, touched: Set<string>): TraceInput {
  return { ...input, analyses: input.analyses.map((analysis) => analysis.id !== id ? analysis : { ...analysis,
    graph: { ...analysis.graph, reached: analysis.graph.reached.map((row) => new Proxy(row, {
      get(target, property, receiver) {
        if (property === 'depth') touched.add(target.symbol.usr);
        return Reflect.get(target, property, receiver);
      },
    })) } }) };
}

test('출력 항목 수가 상한과 같은 입력은 그대로 성공하고 하나 작은 상한에서만 실패한다', () => {
  // fixture 13개 + 호출 3개 × (호출 1 + 영향 4) = 28개다. 조립 중 미리 세는 수가 최종 수를 넘으면 경계가 당겨진다.
  for (const [input, items] of [[build(), 13], [build(bulkCalls(3, 4)), 28]] as const) {
    assert.equal(encodeSortedJson(createTraceReport(input, { maxOutputItems: items })), encodeSortedJson(createTraceReport(input)));
    assert.throws(() => createTraceReport(input, { maxOutputItems: items - 1 }),
      new RegExp(`^TraceInputError: Trace output exceeds ${items - 1} items; narrow the selection and retry\\. No partial trace is emitted\\.$`));
  }
});

test('출력 상한의 몇 배인 체인은 끝까지 만들지 않고 처음 상한을 넘긴 호출 hop에서 실패한다', () => {
  // 호출 20개 × 영향 50개 = 1,020개 넘는 체인을 상한 100으로 만든다. 상한을 넘긴 hop까지만 영향 행을 만들어야 한다.
  const touched = new Set<string>();
  const input = touching(build(bulkCalls(20, 50)), 'android-bulk', touched);
  assert.throws(() => createTraceReport(input, { maxOutputItems: 100 }), /Trace output exceeds 100 items/);
  assert.ok(touched.size <= 100 + 50, `built ${touched.size} affected rows before failing`);
});

/** 배열 원소를 읽을 때마다 `counter.reads`를 올리는 사본이다. 입력 목록을 몇 번 훑는지 시간에 기대지 않고 잰다. */
function countingArray<T>(items: readonly T[], counter: { reads: number }): readonly T[] {
  return new Proxy(items, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/u.test(property)) counter.reads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
}

test('파일 선택은 고른 파일 수와 무관하게 분석 정점과 사실 목록을 같은 횟수만 읽는다', () => {
  const reads = (files: string[]): number => {
    const counter = { reads: 0 };
    const input = build(select({ files }));
    createTraceReport({ ...input,
      documents: input.documents.map((document) => ({ ...document, facts: countingArray(document.facts, counter) })),
      analyses: input.analyses.map((analysis) => ({ ...analysis, graph: { ...analysis.graph,
        roots: countingArray(analysis.graph.roots, counter), reached: countingArray(analysis.graph.reached, counter) } })) });
    return counter.reads;
  };
  // 사실이 있는 파일 하나에 아무것도 놓이지 않은 파일 19개를 더한다. 파일마다 입력 전체를 다시 훑으면 읽기가 파일 수에 비례한다.
  const others = Array.from({ length: 19 }, (_, index) => `server/other${index}.ts`);
  assert.equal(reads(['server/db/users.ts', ...others]), reads(['server/db/users.ts']));
});

test('root 목록이 잘린 분석의 잘림 판정은 hop마다 모든 정점의 root 목록을 다시 읽지 않는다', () => {
  const reads = (template: string): number => {
    const counter = { reads: 0 };
    const input = build((value) => {
      bulkCalls(10, 5)(value);
      value.analyses['android-bulk'].rootsTruncated = true;
      value.context.selection = { routes: [{ method: 'GET', template }] };
    });
    createTraceReport({ ...input, analyses: input.analyses.map((analysis) => analysis.id !== 'android-bulk' ? analysis : { ...analysis,
      graph: { ...analysis.graph, reached: analysis.graph.reached.map((row) => new Proxy(row, {
        get(target, property, receiver) {
          if (property === 'roots') counter.reads += 1;
          return Reflect.get(target, property, receiver);
        },
      })) } }) });
    return counter.reads;
  };
  // 이 분석에 호출 hop 10개를 만드는 route 선택과 hop이 없는 선택이 정점의 root 목록을 같은 횟수만 읽어야 한다.
  assert.equal(reads('/api/users/{}'), reads('/nope'));
});

test('단일 project의 upstream route는 service scope를 싣고, 체인이 이미 싣는 route(재귀 호출)에는 따라가지 않음 gap을 만들지 않는다', () => {
  /** Android 문서가 자기 route GET /api/admin/{}도 선언하고, 그 핸들러(kt:UsersApi.get)가 그 route를 다시 부른다. */
  const selfCalling = (template: string) => (value: Fixture) => {
    const android = value.docs.android;
    Object.assign(android, { roles: ['server', 'client'], dispatch: 'specificity' });
    android.facts.push(
      { kind: 'route-decl', method: 'GET', channel: '/api/admin/{}', dynamic: false, pathAnchor: 'root',
        location: { path: 'android/app/src/main/java/example/AdminRoutes.kt', line: 4, column: 5 },
        symbol: { qualifiedName: 'UsersApi.get', usr: 'kt:UsersApi.get' } },
      { kind: 'route-call', method: 'GET', channel: '/api/admin/{}', dynamic: false, pathAnchor: 'root',
        location: { path: 'android/app/src/main/java/example/UsersApi.kt', line: 13, column: 5 },
        symbol: { qualifiedName: 'UsersApi.get', usr: 'kt:UsersApi.get' } });
    value.context.selection = { routes: [{ method: 'GET', template }] };
  };
  // 사용자 route를 따라가면 호출 심볼 자신(depth 0)이 admin route의 핸들러다 — 체인 밖 route라 호출자를 따라가지 않았다고 밝힌다.
  const users = report(selfCalling('/api/users/{}'));
  const call = users.chains[0]!.routes[0]!.calls.find(({ call: endpoint }) => endpoint.route?.template === '/api/users/{}')!;
  assert.deepEqual(call.upstreamRoutes?.map(({ template, depth, scopes, member }) => [template, depth, scopes, member]),
    [['/api/admin/{}', 0, ['default'], undefined]]);
  assert.deepEqual(users.gaps.map(({ code, route }) => [code, route?.template]),
    [['upstream-route-callers-not-followed', '/api/admin/{}']]);
  // admin route 자신을 따라가면 upstream이 같은 route라 그 호출자는 이미 이 체인에 있다.
  const admin = report(selfCalling('/api/admin/{}'));
  assert.deepEqual(admin.chains[0]!.routes[0]!.calls[0]!.upstreamRoutes?.map(({ template }) => template), ['/api/admin/{}']);
  assert.ok(!admin.gaps.some(({ code }) => code === 'upstream-route-callers-not-followed'));
});
