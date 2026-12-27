import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBridgeFactsDocument, type BridgeFactsDocument } from '../exchange/parse.ts';
import { createCheckReport } from '../report/check-report.ts';
import { parseWorkspaceManifest } from '../exchange/trace-context.ts';
import { createHttpSurfaceDiff, createHttpWorkspaceDiff } from '../report/http-diff.ts';
import { createHttpDiffFindings, type HttpDiffScopePair } from '../report/http-diff-findings.ts';
import { joinWorkspaceLink } from '../report/trace-inputs.ts';
import { joinBridgeDocuments } from './join.ts';
import { RouteIndex, RouteSuffixBudgetError, type RouteSideOutcome } from './route-index.ts';
import type { RouteScope } from './route-join.ts';

/**
 * 여러 모델의 교차 리뷰가 찾은 http 매칭 결함의 회귀 테스트다. 증명하지 못한 결합·미결합이 error나 확정 파손이 되지
 * 않는지, 같은 사실 집합이 입력 순서와 무관하게 같은 결과를 내는지를 고정한다.
 */

/** 합성 http 문서를 계약 파서로 검증해 만든다. */
function document(platform: string, roles: string[], facts: unknown[], extra: Record<string, unknown> = {}): BridgeFactsDocument {
  return parseBridgeFactsDocument({
    format: 'bridge-facts', version: 1, tool: { name: 'synthetic', version: '0.0.0' },
    generatedAt: '2026-12-26T00:00:00Z', platform, target: 'http', project: '/work/example',
    roles, facts, limitations: [],
    ...(roles.includes('server') && platform !== 'openapi' ? { dispatch: 'specificity' } : {}),
    ...extra,
  });
}
const server = (facts: unknown[], extra: Record<string, unknown> = {}) => document('js', ['server'], facts, extra);
const client = (...facts: unknown[]) => document('kotlin', ['client'], facts);

let line = 0;
/** 위치가 겹치지 않는 route 사실이다. */
function fact(kind: string, method: string, channel: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  line += 1;
  return {
    kind, channel, method, dynamic: false, pathAnchor: 'root',
    location: { path: kind === 'route-call' ? 'app/Api.kt' : 'src/routes.ts', line, column: 1 }, ...extra,
  };
}
const decl = (method: string, channel: string, extra: Record<string, unknown> = {}) => fact('route-decl', method, channel, extra);
const call = (method: string, channel: string, extra: Record<string, unknown> = {}) => fact('route-call', method, channel, extra);
const regex = (segment: number) => ({ paramConstraints: [{ segment, kind: 'regex', pattern: '[0-9]+' }] });

/** 진단을 비교하기 쉬운 문자열로 줄인다. */
function codes(...documents: BridgeFactsDocument[]): string[] {
  return createCheckReport(joinBridgeDocuments(documents)).issues
    .map(({ severity, code, method, channel }) => `${severity} ${code} ${method ?? '-'} ${channel}`);
}

/** 단일 scope 조인 결과다. */
function scopeOf(...documents: BridgeFactsDocument[]): RouteScope {
  return joinBridgeDocuments(documents).routes!.scopes[0]!;
}

/** 첫 호출의 decl 결과를 `상태:품질:대상`으로 줄인다. */
function outcome(...documents: BridgeFactsDocument[]): string {
  return describe(scopeOf(...documents).calls[0]!.decl!);
}

/** 결과를 문자열로 줄인다. */
function describe(result: RouteSideOutcome): string {
  if (result.status === 'matched') return `matched:${result.quality}:${result.targets.map(({ template }) => template).sort().join(',')}`;
  if (result.status === 'ambiguous') return `ambiguous:${result.capped}:${result.targets.map(({ template }) => template).sort().join(',')}`;
  if (result.status === 'method-mismatch') return `method-mismatch:${result.provable}`;
  return result.status;
}

/** 선언 측만 바뀐 두 시점의 `diff --http` 결과다. */
function surfaceDiff(before: BridgeFactsDocument, after: BridgeFactsDocument, clients: BridgeFactsDocument): ReturnType<typeof createHttpSurfaceDiff> {
  return createHttpSurfaceDiff({ before: [before], after: [after], clients: [clients] });
}

test('호출 리터럴에 맞은 부분 세그먼트 decl은 {} decl보다 구체적이다(root·suffix)', () => {
  const facts = [decl('GET', '/files/{}'), decl('GET', '/files/{}.json')];
  for (const declared of [facts, [...facts].reverse()]) {
    assert.equal(outcome(server(declared), client(call('GET', '/files/a.json'))), 'matched:param-to-literal:/files/{}.json');
    assert.equal(outcome(server(declared), client(call('GET', '/files/a.json', { pathAnchor: 'base' }))),
      'matched:suffix:/files/{}.json');
  }
  // 호출 파라미터는 여전히 decl 리터럴·부분 세그먼트에 기대지 않는 decl에 붙는다.
  assert.equal(outcome(server(facts), client(call('GET', '/files/{}'))), 'matched:exact:/files/{}');
});

test('정규식 제약은 호출이 리터럴·{}·부분 세그먼트 중 무엇이든 증명 불가다', () => {
  for (const template of ['/orders/57', '/orders/{}', '/orders/abc{}']) {
    const constrained = server([decl('GET', '/orders/{}', regex(1))]);
    assert.deepEqual(codes(constrained, client(call('POST', template))).filter((code) => code.includes('mismatch')),
      [`warning route-method-mismatch-unverified POST ${template}`]);
    assert.equal(outcome(constrained, client(call('GET', template))), 'matched:param-to-literal-constrained:/orders/{}');
    // 정규식 제약 decl만 사라진 변경은 확정 파손이 아니다.
    const report = surfaceDiff(constrained, server([decl('GET', '/health')]), client(call('GET', template)));
    assert.equal(report.summary.provenBrokenCalls, 0, template);
    const broken = report.findings.find(({ code }) => code === 'removed-bound-route-unverified')!;
    assert.deepEqual(broken.calls![0]!.reasons, ['before-binding-unproven']);
  }
});

test('정규식 제약 부분 세그먼트도 증명 불가다', () => {
  const constrained = server([decl('GET', '/r/v{}', regex(1))]);
  for (const template of ['/r/v1', '/r/v{}', '/r/{}']) {
    assert.deepEqual(codes(constrained, client(call('POST', template))).filter((code) => code.includes('mismatch')),
      [`warning route-method-mismatch-unverified POST ${template}`]);
  }
});

test('정규식 제약 decl은 fallback과 함께 match 대상이라 어느 쪽도 미호출로 보고하지 않는다', () => {
  const fallback = server([decl('GET', '/orders/{}', regex(1)), decl('GET', '/orders/{**}')]);
  assert.equal(outcome(fallback, client(call('GET', '/orders/57'))), 'matched:param-to-literal-constrained:/orders/{**},/orders/{}');
  assert.deepEqual(codes(fallback, client(call('GET', '/orders/57'))), []);
  const sameTemplate = server([decl('GET', '/orders/{}', regex(1)), decl('GET', '/orders/{}')]);
  assert.equal(outcome(sameTemplate, client(call('GET', '/orders/{}'))), 'matched:exact:/orders/{},/orders/{}');
  assert.deepEqual(codes(sameTemplate, client(call('GET', '/orders/{}'))), []);
  // 이긴 리터럴 decl보다 덜 구체적인 정규식 decl은 끼어들지 않는다.
  assert.equal(outcome(server([decl('GET', '/orders/me'), decl('GET', '/orders/{}', regex(1))]), client(call('GET', '/orders/me'))),
    'matched:exact:/orders/me');
});

test('호출 {}는 정규식 decl이 있으면 리터럴 decl에 기대지 않는다(구체성·등록 순서)', () => {
  const literals = [decl('GET', '/users/me'), decl('GET', '/users/you'), decl('GET', '/users/{}', regex(1))];
  assert.equal(outcome(server(literals), client(call('GET', '/users/{}'))), 'matched:param-to-literal-constrained:/users/{}');
  const ordered = literals.map((item, index) => ({ ...item, order: { group: 'r', index } }));
  assert.equal(outcome(server(ordered, { dispatch: 'registration-order' }), client(call('GET', '/users/{}'))),
    'matched:param-to-literal-constrained:/users/{}');
  // 단위가 갈라져도 리터럴에만 기대는 단위가 정규식 단위를 밀어내지 않는다.
  const split = [server([ordered[2]], { dispatch: 'registration-order' }), document('python', ['server'], [literals[0]])];
  assert.equal(outcome(...split, client(call('GET', '/users/{}'))), 'matched:param-to-literal-constrained:/users/{}');
});

test('끝 슬래시 스코프는 한계와 dynamicScope 모두 빈 파라미터 호출을 덮는다', () => {
  const calls = client(call('GET', '/files/{}'));
  const limited = server([], {
    limitations: ['framework-provided-routes: example'], limitationScopes: [{ limitationIndex: 0, templates: ['/files/'] }],
  });
  assert.deepEqual(codes(limited, calls), ['warning route-call-without-decl-unverified GET /files/{}']);
  const dynamic = server([{ ...decl('GET', '/x'), channel: null, dynamic: true, dynamicScope: { templates: ['/files/'] } }]);
  assert.deepEqual(codes(dynamic, calls), ['warning route-call-without-decl-unverified GET /files/{}']);
});

test('suffix 매칭은 양방향에서 optional 끝 슬래시를 받고 strict는 받지 않는다', () => {
  const optional = { trailingSlash: 'optional' };
  const strict = { trailingSlash: 'strict' };
  for (const [declared, called] of [['/api/orders', '/orders/'], ['/api/orders/', '/orders'], ['/api/{}/', '/api/{}'],
    ['/api/orders/{}/', '/orders/7'], ['/api/orders/{}', '/orders/7/']] as const) {
    const probe = client(call('GET', called, { pathAnchor: 'base' }));
    assert.equal(outcome(server([decl('GET', declared, optional)]), probe), `matched:suffix:${declared}`, `${declared} ← ${called}`);
    assert.equal(outcome(server([decl('GET', declared, strict)]), probe), 'missing', `${declared} ← ${called}`);
  }
  for (const [declared, called] of [['/orders', '/api/orders/'], ['/orders/', '/api/orders']] as const) {
    const base = { pathAnchor: 'base' };
    assert.equal(outcome(server([decl('GET', declared, { ...base, ...optional })]), client(call('GET', called))),
      `matched:suffix:${declared}`);
    assert.equal(outcome(server([decl('GET', declared, { ...base, ...strict })]), client(call('GET', called))), 'missing');
  }
});

test('unresolved-route-prefix 한계가 없어도 base 앵커 decl이 받을 수 있는 호출은 error가 아니다', () => {
  const base = { pathAnchor: 'base' };
  const declared = server([decl('GET', '/Items', base), decl('GET', '/things/', base), decl('GET', '/api/users'),
    decl('POST', '/users', base)]);
  const calls = client(call('GET', '/api/items'), call('GET', '/api/things'), call('GET', '/api/orders'),
    call('POST', '/api/users'), call('DELETE', '/api/users'));
  assert.deepEqual(codes(declared, calls).filter((code) => code.includes('route-call') || code.includes('mismatch')), [
    'warning route-call-without-decl-unverified GET /api/items',
    // 어느 base decl로도 끝나지 않는 경로와 method는 여전히 증명된 error다.
    'error route-call-without-decl GET /api/orders',
    'warning route-call-without-decl-unverified GET /api/things',
    'error route-method-mismatch DELETE /api/users',
    'warning route-method-mismatch-unverified POST /api/users',
  ]);
  assert.deepEqual(codes(server([decl('GET', '/{}', base)]), client(call('GET', '/api/orders')))
    .filter((code) => code.includes('route-call')), ['warning route-call-without-decl-unverified GET /api/orders']);
  const report = surfaceDiff(server([decl('GET', '/api/items')]), server([decl('GET', '/Items', base)]), client(call('GET', '/api/items')));
  assert.equal(report.summary.provenBrokenCalls, 0);
});

test('완전히 가려진 decl은 suffix 상한 자리를 쓰지 않는다', () => {
  const strict = { trailingSlash: 'strict' };
  const duplicates = Array.from({ length: 65 }, (_, index) => decl('GET', '/v1/orders', { ...strict, order: { group: 'r', index } }));
  const probe = client(call('GET', '/orders', { pathAnchor: 'base' }));
  assert.equal(outcome(server(duplicates, { dispatch: 'registration-order' }), probe), 'matched:suffix:/v1/orders');
  const distinct = (count: number) => server(Array.from({ length: count }, (_, index) => decl('GET', `/v${index}/orders`)));
  assert.match(outcome(distinct(64), probe), /^ambiguous:false:/u);
  assert.match(outcome(distinct(65), probe), /^ambiguous:true:/u);
});

test('명시적 decl이 이기면 합성 접두사 decl은 suffix 대상이 아니고 사실 순서가 품질을 바꾸지 않는다', () => {
  const symbol = { qualifiedName: 'Files.get', usr: 'files-get' };
  const location = { path: 'src/files.ts', line: 1, column: 1 };
  const facts = [decl('GET', '/api/files', { symbol, location }), decl('GET', '/api/files/{**}', { symbol, location }),
    decl('GET', '/api/files', { symbol, location, catchAllPrefix: true })];
  for (const declared of [facts, [...facts].reverse()]) {
    assert.equal(outcome(server(declared), client(call('GET', '/api/files'))), 'matched:exact:/api/files');
    assert.equal(outcome(server(declared), client(call('GET', '/files', { pathAnchor: 'base' }))), 'matched:suffix:/api/files');
  }
});

test('일부만 같은 registration-order 문서는 체인을 섞지 않고 문서 순서가 결과를 바꾸지 않는다', () => {
  const ordered = { dispatch: 'registration-order' };
  const register = (channel: string, index: number) => ({ ...decl('GET', channel, { trailingSlash: 'strict', order: { group: 'r', index } }),
    location: { path: 'src/urls.ts', line: index, column: 1 } });
  const whole = server([register('/users/{}', 1), register('/users/me', 2)], ordered);
  const partial = server([register('/users/me', 2)], ordered);
  const probe = client(call('GET', '/users/me'));
  const expected = [outcome(whole, partial, probe), codes(whole, partial, probe)];
  assert.deepEqual([outcome(partial, whole, probe), codes(partial, whole, probe)], expected);
  assert.equal(expected[0], 'ambiguous:false:/users/me,/users/{}');
  // 같은 위치의 같은 등록을 두 문서가 신고한 것은 충돌이 아니다.
  assert.ok(!expected[1]!.includes('warning route-decl-conflict GET /users/me'));
  // 수집 시각만 다른 같은 문서는 한 체인이다.
  const later = { ...whole, generatedAt: '2026-12-26T01:00:00Z' };
  assert.equal(scopeOf(whole, later, probe).decls.length, 2);
  assert.equal(outcome(whole, later, probe), 'matched:exact:/users/{}');
});

test('테스트 소스 decl은 OpenAPI 드리프트를 가리지 않고 http diff 표면에도 나오지 않는다', () => {
  const spec = document('openapi', ['server'], [fact('route-contract', 'GET', '/only-test'), fact('route-contract', 'PUT', '/any')]);
  const tested = { testSource: true };
  const sources = { sourceSets: { tests: 'included' } };
  const declared = server([decl('GET', '/only-test', tested), decl('ANY', '/any')], sources);
  assert.deepEqual(codes(declared, spec), ['warning route-contract-without-decl GET /only-test']);
  const report = surfaceDiff(server([decl('GET', '/a'), decl('GET', '/old', tested)], sources),
    server([decl('GET', '/a'), decl('GET', '/new', tested)], sources), client(call('GET', '/a')));
  assert.deepEqual(report.findings.filter(({ category }) => category === 'surface'), []);
});

test('http diff는 두 조인 모두에서 테스트 소스 decl을 뺀다(surface·workspace)', () => {
  const tests = { sourceSets: { tests: 'included' } };
  const declared = (...facts: unknown[]) => server([decl('GET', '/health'), ...facts], tests);
  const x = (testSource: boolean) => decl('GET', '/x', testSource ? { testSource: true } : {});
  const calls = client(call('GET', '/x', { authority: 'api.example.com' }));
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } }] });
  const snapshot = (side: BridgeFactsDocument) => ({ workspace, documents: new Map([['server.json', side], ['client.json', calls]]) });
  const cases: ReadonlyArray<[string, BridgeFactsDocument, BridgeFactsDocument, [number, number, number]]> = [
    ['운영 → 테스트', declared(x(false)), declared(x(true)), [1, 1, 0]],
    ['테스트 삭제', declared(x(true)), declared(), [0, 0, 0]],
    ['테스트 → 운영', declared(x(true)), declared(x(false)), [0, 0, 1]],
    ['운영 옆 테스트 삭제', declared(x(false), x(true)), declared(x(false)), [0, 0, 0]],
  ];
  for (const [name, before, after, expected] of cases) {
    for (const { summary } of [surfaceDiff(before, after, calls), createHttpWorkspaceDiff(snapshot(before), snapshot(after))]) {
      assert.deepEqual([summary.provenBrokenCalls, summary.routesRemoved, summary.routesAdded], expected, name);
    }
  }
});

test('마지막 decl이 테스트로 옮겨 간 service도 scope를 지켜 호출의 파손을 증명한다', () => {
  const tests = { sourceSets: { tests: 'included' } };
  const api = { service: 'api' };
  const x = (extra: Record<string, unknown>) => server([decl('GET', '/x', extra)], tests);
  const calls = client(call('GET', '/x', { ...api, authority: 'api.example.com' }));
  const health = (extra: Record<string, unknown>) => server([decl('GET', '/health', extra)], tests);
  const diff = (before: BridgeFactsDocument[], after: BridgeFactsDocument[]) => {
    const { summary } = createHttpSurfaceDiff({ before, after, clients: [calls] });
    return [summary.provenBrokenCalls, summary.routesRemoved, summary.routesAdded];
  };
  const moved = [x(api), x({ ...api, testSource: true })] as const;
  assert.deepEqual(diff([moved[0]], [moved[1]]), [1, 1, 0]);
  assert.deepEqual(diff([moved[0], health(api)], [moved[1], health(api)]), [1, 1, 0]);
  // 문서 service만 있어도, 다른 service의 운영 decl이 남아도 같다.
  const named = (extra: Record<string, unknown>) => server([decl('GET', '/x', extra)], { ...tests, ...api });
  assert.deepEqual(diff([named({})], [named({ testSource: true })]), [1, 1, 0]);
  assert.deepEqual(diff([moved[0], health({ service: 'web' })], [moved[1], health({ service: 'web' })]), [1, 1, 0]);
  // 이름 없는 운영 decl 옆의 테스트 전용 service는 입력을 혼합으로 만들지 않는다.
  const unnamed = client(call('GET', '/health'));
  const mock = decl('GET', '/mock', { service: 'mock', testSource: true });
  const single = createHttpSurfaceDiff({ before: [server([decl('GET', '/health'), mock], tests)], after: [server([], tests)], clients: [unnamed] });
  assert.equal(single.summary.provenBrokenCalls, 1);

  for (const match of [{ hosts: ['api.example.com'] }, { services: ['api'] }]) {
    const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
      members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json', 'health.json'] },
        { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
      links: [{ name: 'app-api', client: 'app', server: 'api', match }] });
    const snapshot = (side: BridgeFactsDocument) => ({ workspace,
      documents: new Map([['server.json', side], ['health.json', health(api)], ['client.json', calls]]) });
    const { summary } = createHttpWorkspaceDiff(snapshot(moved[0]), snapshot(moved[1]));
    assert.deepEqual([summary.provenBrokenCalls, summary.routesRemoved, summary.routesAdded], [1, 1, 0], JSON.stringify(match));
  }
});

test('workspace link: 테스트 decl의 service는 이름 없는 운영 decl을 밀어내지 않고, 모호한 귀속은 파손을 증명하지 않는다', () => {
  const tests = { sourceSets: { tests: 'included' }, dispatch: 'specificity' };
  const api = { service: 'api' };
  const calls = client(call('GET', '/x', api));
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { services: ['api'] } }] });
  const diff = (before: Array<ReturnType<typeof decl>>, after: Array<ReturnType<typeof decl>>) => {
    const snapshot = (facts: Array<ReturnType<typeof decl>>) => ({ workspace,
      documents: new Map([['server.json', server(facts, tests)], ['client.json', calls]]) });
    const { summary, findings } = createHttpWorkspaceDiff(snapshot(before), snapshot(after));
    return { counts: [summary.provenBrokenCalls, summary.routesRemoved, summary.routesAdded], codes: findings.map(({ code }) => code),
      reasons: findings.flatMap((finding) => finding.calls ?? []).flatMap(({ reasons }) => reasons ?? []) };
  };
  const x = decl('GET', '/x');
  const mock = (extra: Record<string, unknown>) => decl('GET', '/mock', { ...api, ...extra });
  assert.deepEqual(diff([x], [x, mock({ testSource: true })]), { counts: [0, 0, 0], codes: [], reasons: [] });
  // 유일한 운영 decl이 테스트로 옮겨 가면 이름 없는 운영 decl이 곁에 있어도 파손이다.
  const named = decl('GET', '/x', api);
  const moved = decl('GET', '/x', { ...api, testSource: true });
  assert.deepEqual(diff([named], [moved]).counts, [1, 1, 0]);
  const beside = diff([named, decl('GET', '/health')], [moved, decl('GET', '/health')]);
  assert.equal(beside.counts[0], 1);
  assert.equal(beside.codes.includes('removed-bound-route'), true);
  // 운영 decl이 service를 밝혀 이름 없는 운영 decl이 빠지면 귀속이 모호하므로 확정하지 않는다.
  const ambiguous = diff([x], [x, mock({})]);
  assert.equal(ambiguous.counts[0], 0);
  assert.equal(ambiguous.codes.includes('link-service-ambiguous'), true);
  assert.equal(ambiguous.codes.includes('removed-bound-route-unverified'), true);
  assert.deepEqual(ambiguous.reasons, ['after-service-ambiguous']);
  const billing = decl('GET', '/health', { service: 'billing' });
  const ping = decl('GET', '/ping', api);
  // 범위 밖 서비스의 경고는 service 없는 호출에만 해당한다. service를 밝힌 호출의 삭제는 증명된 파손이다.
  const outside = diff([named, ping, billing], [ping, billing]);
  assert.deepEqual(outside, { counts: [1, 1, 0], codes: outside.codes, reasons: [] });
  assert.equal(outside.codes.includes('link-service-ambiguous'), true);
  assert.equal(outside.codes.includes('removed-bound-route'), true);
  assert.equal(outside.codes.includes('removed-bound-route-unverified'), false);
  // 뺀 이름 없는 선언이 그 호출을 받을 수 있을 때만 확정하지 않는다.
  for (const [excluded, proven] of [[[x], 0], [[decl('GET', '/{}')], 0], [[decl('GET', 'path', { dynamic: true })], 0],
    [[decl('GET', '/health')], 1], [[decl('POST', '/x')], 1]] as const) {
    const mixed = diff([named, ping], [ping, ...excluded]);
    assert.equal(mixed.counts[0], proven, JSON.stringify(excluded));
    assert.deepEqual(mixed.reasons, proven === 1 ? [] : ['after-service-ambiguous'], JSON.stringify(excluded));
  }
});

test('workspace link: 뺀 서비스마다 따로 비교해 한 서비스의 경로가 다른 서비스의 불확실성을 없애지 않는다', () => {
  const host = { authority: 'api.example.com' };
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } }] });
  const snapshot = (facts: Array<ReturnType<typeof decl>>) => ({ workspace,
    documents: new Map([['server.json', server(facts, { dispatch: 'specificity' })], ['client.json', client(call('GET', '/x', host))]]) });
  const api = (method: string, channel: string) => decl(method, channel, { service: 'api' });
  const billing = (method: string, channel: string) => decl(method, channel, { service: 'billing' });
  for (const [after, proven] of [
    [[api('GET', '/x/'), billing('POST', '/x')], 0],
    [[api('GET', '/X'), billing('POST', '/x')], 0],
    [[billing('POST', '/x'), api('GET', '/x/')], 0],
    [[api('GET', '/x/'), decl('POST', '/x')], 0],
    [[api('POST', '/x'), decl('GET', '/X')], 0],
    [[api('GET', '/ping'), billing('GET', '/x')], 0],
    [[api('GET', '/ping'), billing('POST', '/x')], 1],
    [[api('POST', '/x'), billing('GET', '/health')], 1],
  ] as const) {
    const { summary, findings } = createHttpWorkspaceDiff(snapshot([api('GET', '/x')]), snapshot([...after]));
    const name = JSON.stringify(after.map(({ method, channel, service }) => [method, channel, service]));
    assert.equal(summary.provenBrokenCalls, proven, name);
    const broken = findings.filter(({ code }) => code.startsWith('removed-bound-route') || code.startsWith('changed-bound-route'));
    assert.deepEqual(broken.flatMap(({ calls }) => calls ?? []).map(({ reasons }) => reasons ?? []), [proven === 1 ? [] : ['after-service-ambiguous']], name);
    assert.ok(findings.some(({ code }) => code === 'link-service-ambiguous'), name);
  }
});

/** 서비스를 좁히지 않은 link를 base·head 선언과 조인해 짝짓는다. 뺀 서비스의 결과를 몇 개 읽었는지 함께 센다. */
function excludedPair(before: unknown[], after: unknown[], calls: unknown[]) {
  const link = { name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } };
  const clients = [client(...calls)];
  const base = joinWorkspaceLink(link, [server(before)], [], clients, true);
  const head = joinWorkspaceLink(link, [server(after)], [], clients, true);
  const read: RouteScope[] = [];
  const pair: HttpDiffScopePair = {
    scope: link.name, before: base.joined.routes!.scopes[0]!, after: head.joined.routes!.scopes[0]!, contractAuthoritative: false,
    afterExcluded: function* (needs) {
      for (const { routes } of head.joinExcluded!(needs)) {
        read.push(routes!.scopes[0]!);
        yield routes!.scopes[0]!;
      }
    },
  };
  return { pair, read };
}

test('workspace link: 뺀 서비스는 결합이 끊긴 호출과만 하나씩 비교하고, 모두 정해지면 멈춘다', () => {
  const host = { authority: 'api.example.com' };
  const services = Array.from({ length: 64 }, (_, index) => `s${String(index).padStart(2, '0')}`);
  const calls = Array.from({ length: 512 }, (_, index) => call('GET', `/r${index}`, host));
  const own = calls.map((_, index) => decl('GET', `/r${index}`));
  const others = services.map((service) => decl('GET', `/${service}`, { service }));
  // base에서 결합하던 호출이 둘뿐이면 뺀 서비스마다 그 둘만 비교한다.
  const narrow = excludedPair(own.slice(0, 2), others, calls);
  const broken = createHttpDiffFindings([narrow.pair]).flatMap((finding) => finding.calls ?? []);
  assert.deepEqual(broken.map(({ reasons }) => reasons ?? []), [[], []]);
  assert.equal(narrow.read.length, 64);
  assert.ok(narrow.read.every((scope) => scope.calls.length === 2));
  // 첫 서비스가 두 호출을 모두 받을 수 있으면 나머지 서비스는 조인하지 않는다.
  const early = excludedPair(own.slice(0, 2), [decl('GET', '/{}', { service: 'a' }), ...others], calls);
  assert.deepEqual(createHttpDiffFindings([early.pair]).flatMap((finding) => finding.calls ?? []).map(({ reasons }) => reasons),
    [['after-service-ambiguous'], ['after-service-ambiguous']]);
  assert.equal(early.read.length, 1);
  // 서비스마다 다른 호출을 받을 수 있으면 결과를 모두 합친다.
  const split = excludedPair(own.slice(0, 3), [...others, decl('GET', '/R0', { service: 's00' }), decl('GET', '/r2', { service: 's63' })], calls);
  assert.deepEqual(createHttpDiffFindings([split.pair]).flatMap((finding) => finding.calls ?? [])
    .map(({ call: { route }, reasons }) => [route!.template, reasons ?? []]),
  [['/r0', ['after-service-ambiguous']], ['/r1', []], ['/r2', ['after-service-ambiguous']]]);
  // 끊긴 호출이 없으면 어느 서비스도 조인하지 않는다.
  const none = excludedPair([decl('GET', '/elsewhere')], others, calls);
  assert.deepEqual(createHttpDiffFindings([none.pair]).flatMap((finding) => finding.calls ?? []), []);
  assert.equal(none.read.length, 0);
});

test('workspace link: 이미 정해진 호출은 남은 서비스와 다시 비교하지 않는다', () => {
  const extra = { authority: 'api.example.com', pathAnchor: 'base' };
  const calls = [...Array.from({ length: 1_000 }, (_, index) => call('GET', `/a${index}/end`, extra)), call('GET', '/pending', extra)];
  const own = [...Array.from({ length: 1_000 }, (_, index) => decl('GET', `/a${index}/end`)), decl('GET', '/pending')];
  const others = Array.from({ length: 3 }, (_, service) => Array.from({ length: 1_800 }, (__, index) =>
    decl('GET', `/v/o${index}/end`, { service: `s${service}` }))).flat();
  const { pair, read } = excludedPair(own, [decl('GET', '/{}/end', { service: 'a' }), ...others], calls);
  const reasons = createHttpDiffFindings([pair]).flatMap((finding) => finding.calls ?? [])
    .map(({ call: { route }, reasons: found }) => [route!.template, (found ?? []).includes('after-service-ambiguous')] as const);
  assert.deepEqual(reasons.filter(([, ambiguous]) => !ambiguous), [['/pending', false]]);
  assert.equal(reasons.length, 1_001);
  assert.deepEqual(read.map((scope) => scope.calls.length), [1_001, 1, 1, 1]);
});

test('workspace link: 계약 측만 미결이면 이미 판정한 선언 측을 다시 비교하지 않는다', () => {
  const extra = { authority: 'api.example.com', pathAnchor: 'base' };
  const calls = client(...Array.from({ length: 1_000 }, (_, index) => call('GET', `/a${index}/end`, extra)));
  const own = Array.from({ length: 1_000 }, (_, index) => `/a${index}/end`);
  const others = Array.from({ length: 3 }, (_, service) => Array.from({ length: 1_800 }, (__, index) =>
    decl('GET', `/v/o${index}/end`, { service: `s${service}` }))).flat();
  const contract = (path: string, more: Record<string, unknown> = {}) => fact('route-contract', 'GET', path, more);
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json', 'spec.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } }] });
  const snapshot = (decls: unknown[], contracts: unknown[]) => ({ workspace, documents: new Map([
    ['server.json', server(decls)], ['spec.json', document('openapi', ['server'], contracts)], ['client.json', calls]]) });
  const reasons = (contracts: unknown[]) => {
    const { findings } = createHttpWorkspaceDiff(snapshot(own.map((path) => decl('GET', path)), own.map((path) => contract(path))),
      snapshot([decl('GET', '/{}/end', { service: 'a' }), ...others], contracts));
    return (['decl', 'contract'] as const).map((side) => findings.filter((finding) => finding.side === side).flatMap((finding) => finding.calls ?? [])
      .filter(({ reasons: found }) => (found ?? []).includes('after-service-ambiguous')).length);
  };
  assert.deepEqual(reasons([contract('/unrelated', { service: 'a' })]), [1_000, 0]);
  // 뒤 서비스의 계약이 받을 수 있으면 계약 측의 불확실성은 그대로 남는다.
  assert.deepEqual(reasons([contract('/unrelated', { service: 'a' }), contract('/{}/end', { service: 's2' })]), [1_000, 1_000]);
});

test('workspace link: 계약 측만 미결인 호출은 동적 선언 범위를 다시 비교하지 않는다', () => {
  const extra = { authority: 'api.example.com', pathAnchor: 'root' };
  const paths = [...Array.from({ length: 1_000 }, (_, index) => `/a${index}/end`), '/pending'];
  const contract = (path: string, more: Record<string, unknown> = {}) => fact('route-contract', 'GET', path, more);
  const scoped = Array.from({ length: 1_800 }, (_, index) => ({ ...decl('GET', '/x', { service: 'b' }), channel: null, dynamic: true,
    dynamicScope: { templates: ['/{}/end'] }, location: { path: `src/dynamic${index}.ts`, line: 1, column: 1 } }));
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json', 'spec.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } }] });
  const snapshot = (decls: unknown[], contracts: unknown[]) => ({ workspace, documents: new Map([['server.json', server(decls)],
    ['spec.json', document('openapi', ['server'], contracts)], ['client.json', client(...paths.map((path) => call('GET', path, extra)))]]) });
  const { findings } = createHttpWorkspaceDiff(snapshot(paths.map((path) => decl('GET', path)), paths.slice(0, -1).map((path) => contract(path))),
    snapshot([decl('GET', '/{}/end', { service: 'a' }), ...scoped], [contract('/unrelated', { service: 'a' })]));
  const declared = findings.filter((finding) => finding.side === 'decl').flatMap((finding) => finding.calls ?? []);
  assert.deepEqual(declared.filter(({ reasons }) => !(reasons ?? []).includes('after-service-ambiguous')).map(({ call: { route } }) => route!.template), ['/pending']);
  assert.equal(declared.length, 1_001);
});

for (const [prefix, side] of [['route-coverage', '선언 측 한계'], ['producer-note', '문서 정보']] as const) test(`workspace link: 계약 측만 미결인 호출은 ${side}의 범위를 비교하지 않는다`, () => {
  const extra = { authority: 'api.example.com', pathAnchor: 'root' };
  const paths = [...Array.from({ length: 1_000 }, (_, index) => `/a${index}/end`), '/pending'];
  const contract = (path: string, more: Record<string, unknown> = {}) => fact('route-contract', 'GET', path, more);
  const workspace = parseWorkspaceManifest({ format: 'isthmus-workspace', version: 1,
    members: [{ name: 'api', project: '/work/example', revision: 'r1', documents: ['server.json', 'spec.json'] },
      { name: 'app', project: '/work/example', revision: 'r1', documents: ['client.json'] }],
    links: [{ name: 'app-api', client: 'app', server: 'api', match: { hosts: ['api.example.com'] } }] });
  // 문서 한계는 모든 서비스에 닿는다.
  const limited = (decls: unknown[], count: number) => parseBridgeFactsDocument({ ...JSON.parse(JSON.stringify(server(decls))),
    limitations: Array.from({ length: count }, (_, index) => `${prefix}: ${index}`),
    ...(count === 0 ? {} : { limitationScopes: Array.from({ length: count }, (_, limitationIndex) => ({ limitationIndex, templates: ['/{}/end'] })) }) });
  const snapshot = (decls: unknown[], contracts: unknown[], count = 0) => ({ workspace, documents: new Map([['server.json', limited(decls, count)],
    ['spec.json', document('openapi', ['server'], contracts)], ['client.json', client(...paths.map((path) => call('GET', path, extra)))]]) });
  const { findings } = createHttpWorkspaceDiff(snapshot(paths.map((path) => decl('GET', path)), paths.slice(0, -1).map((path) => contract(path))),
    snapshot([decl('GET', '/{}/end', { service: 'a' }), decl('GET', '/other', { service: 'b' })], [contract('/unrelated', { service: 'a' })], 900));
  const declared = findings.filter((finding) => finding.side === 'decl').flatMap((finding) => finding.calls ?? []);
  assert.deepEqual(declared.filter(({ reasons }) => !(reasons ?? []).includes('after-service-ambiguous')).map(({ call: { route } }) => route!.template), ['/pending']);
  assert.equal(declared.length, 1_001);
});

test('판정에 쓰지 않는 한계의 범위는 비교 예산을 쓰지 않고 문서 정보로 남는다', () => {
  const documents = (prefix: string) => {
    const limitations = Array.from({ length: 900 }, (_, index) => `${prefix}: ${index}`);
    return [parseBridgeFactsDocument({ ...JSON.parse(JSON.stringify(server([decl('GET', '/x')]))), limitations,
      limitationScopes: limitations.map((_, limitationIndex) => ({ limitationIndex, templates: ['/{}/end'] })) }),
    client(...Array.from({ length: 3_000 }, (_, index) => call('GET', `/a${index}/end`)))];
  };
  assert.throws(() => joinBridgeDocuments(documents('route-coverage')));
  assert.ok(JSON.stringify(joinBridgeDocuments(documents('producer-note'))).includes('producer-note: 899'));
});

test('길이가 맞지 않는 방문의 나머지는 색인이 바뀌어도 공유 예산에 이어진다', () => {
  const declaration = { id: 0, template: '/end', segments: [{ kind: 'literal', value: 'end' }], method: 'GET', anchor: 'root',
    caseInsensitive: false, catchAllPrefix: false, constraints: new Map() } as const;
  const spent = (services: number, count: number) => {
    const budget = { remaining: 1_000 };
    for (let service = 0; service < services; service++) {
      const index = new RouteIndex([declaration], budget);
      for (let at = 0; at < count; at++) {
        assert.equal(index.match({ segments: [{ kind: 'literal', value: `a${at}` }, { kind: 'literal', value: 'end' }], method: 'GET', anchor: 'base' }).status, 'missing');
      }
    }
    return 1_000 - budget.remaining;
  };
  assert.deepEqual([spent(64, 63), spent(64, 64), spent(1, 63)], [63, 64, 0]);
});

test('비교할 선언이 없는 조회도 공유 예산을 하나씩 쓴다', () => {
  const declaration = { id: 0, template: '/x/end', segments: [{ kind: 'literal', value: 'x' }, { kind: 'literal', value: 'end' }], method: 'GET', anchor: 'root',
    caseInsensitive: false, catchAllPrefix: false, constraints: new Map() } as const;
  const budget = { remaining: 64 * 512 };
  const exact = { remaining: 64 * 512 };
  for (let service = 0; service < 64; service++) {
    const index = new RouteIndex([declaration], budget, exact);
    for (let count = 0; count < 512; count++) {
      const probe = { segments: [{ kind: 'literal', value: `r${count}` }], method: 'GET' } as const;
      assert.equal(index.match({ ...probe, anchor: 'base' }).status, 'missing');
      if (count === 0) assert.equal(index.match({ ...probe, anchor: 'root' }).status, 'missing');
    }
  }
  assert.equal(budget.remaining, 0);
  assert.ok(exact.remaining <= 64 * 511);
  assert.throws(() => new RouteIndex([], budget, exact).match({ segments: [{ kind: 'literal', value: 'r' }], method: 'GET', anchor: 'base' }), RouteSuffixBudgetError);
});

test('workspace link: 뺀 서비스의 조인은 비교 예산 하나를 나눠 쓴다', () => {
  const calls = Array.from({ length: 1_000 }, (_, index) => call('GET', `/a${index}/end`, { authority: 'api.example.com', pathAnchor: 'base' }));
  const own = calls.map((_, index) => decl('GET', `/a${index}/end`));
  const others = (count: number) => Array.from({ length: count }, (_, service) => Array.from({ length: 1_800 }, (__, index) =>
    decl('GET', `/v/o${index}/end`, { service: `s${service}` }))).flat();
  // 한 서비스는 180만 번이라 상한(500만) 안이다. 셋이면 합이 넘는다.
  assert.equal(createHttpDiffFindings([excludedPair(own, others(2), calls).pair]).flatMap((finding) => finding.calls ?? []).length, 1_000);
  assert.throws(() => createHttpDiffFindings([excludedPair(own, others(3), calls).pair]), /Http suffix matching exceeds 5000000 comparisons/);
});

test('suffix 결합도 이긴 decl보다 구체적인 정규식 decl을 대상에 남긴다', () => {
  const base = client(call('GET', '/orders/{}', { pathAnchor: 'base' }));
  const fallback = [decl('GET', '/orders/{}', regex(1)), decl('GET', '/orders/{**}')];
  for (const declared of [fallback, [...fallback].reverse()]) {
    assert.equal(outcome(server(declared), base), 'matched:suffix:/orders/{**},/orders/{}');
    assert.deepEqual(codes(server(declared), base).filter((code) => code.includes('route-decl-without-call')), []);
  }
  // base가 달라 같은 순위인 정규식 decl은 정규식이 없을 때와 같이 모호하다.
  const versions = server([decl('GET', '/v1/orders/{}', regex(2)), decl('GET', '/v2/orders/{}')]);
  assert.equal(outcome(versions, base), 'ambiguous:false:/v1/orders/{},/v2/orders/{}');
  // 덜 구체적인 정규식 decl은 끼어들지 않는다.
  assert.equal(outcome(server([decl('GET', '/orders/me'), decl('GET', '/orders/{}', regex(1))]),
    client(call('GET', '/orders/me', { pathAnchor: 'base' }))), 'matched:suffix:/orders/me');
});

test('끝 슬래시 변형으로 두 번 찾은 suffix 선언은 상한 자리를 하나만 쓴다', () => {
  const outcomeOf = (count: number) => {
    const facts = Array.from({ length: count }, () => decl('GET', '/api/orders//', { narrowed: true, trailingSlash: 'optional' }));
    return scopeOf(server(facts), client(call('GET', '/orders/', { pathAnchor: 'base' }))).calls[0]!.decl!;
  };
  for (const count of [33, 64]) {
    const result = outcomeOf(count);
    assert.ok(result.status === 'matched', String(count));
    assert.equal(result.targets.length, count);
  }
  const capped = outcomeOf(65);
  assert.ok(capped.status === 'ambiguous' && capped.capped);
  assert.equal(capped.targets.length, 64);
});

test('한 위치에 선언이 아주 많아도 스택을 넘기지 않는다', () => {
  const many = () => server(Array.from({ length: 90_000 }, () => decl('GET', '/x', { narrowed: true })));
  assert.equal(scopeOf(many(), many(), client(call('GET', '/x'))).calls[0]!.decl!.status, 'matched');
});
