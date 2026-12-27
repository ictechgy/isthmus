import assert from 'node:assert/strict';
import test from 'node:test';

import { parseImpactSelection } from '../exchange/impact-selection.ts';
import { parseMessageBridgeDocument, type BridgeMessageTransport } from '../exchange/messages.ts';
import { parseBridgeFactsDocument, type BridgeFactsDocument } from '../exchange/parse.ts';
import {
  BridgeJoinValidationError, createRelationResolver, emptyBridgeJoinResult, joinBridgeDocuments, RelationNameScope,
} from '../join/join.ts';
import { joinMessageBridges } from '../join/messages.ts';
import { createCheckReport } from './check-report.ts';
import { createBridgeDiff } from './diff.ts';
import { createBridgeGraph, renderBridgeGraph } from './graph.ts';
import { createBridgeImpact, hasImpactBlockers } from './impact.ts';
import { createBridgeQuery, createRelationQuery } from './query.ts';
import { createRetentionsDocument } from './retentions.ts';

type Platform = 'dart' | 'python' | 'swift' | 'kotlin' | 'js' | 'sql';
type RawFact = Record<string, unknown> & { readonly location?: unknown };

const generatedAt = '2026-12-26T00:00:00Z';

/** 파일과 줄만 다른 위치를 만든다. */
function at(path: string, line = 1, column = 1) {
  return { path, line, column };
}

/** v1 문서를 만든다. 정적 이름이 기본이고 `scope`는 첫 한계의 채널 범위다. */
function facts(platform: Platform, target: string | null, entries: readonly RawFact[], limitations: readonly string[] = [],
  scope?: readonly string[]): BridgeFactsDocument {
  return parseBridgeFactsDocument({ format: 'bridge-facts', version: 1, project: '/app', generatedAt, platform, target,
    tool: { name: `${platform}ograph`, version: '1' }, limitations,
    ...(scope === undefined ? {} : { limitationScopes: [{ limitationIndex: 0, channels: scope }] }),
    facts: entries.map((entry) => ({ dynamic: false, location: at(`src/${platform}.txt`), ...entry })) });
}

/** v2 문서를 만든다. */
function messages(transport: BridgeMessageTransport, platform: Platform, entries: readonly RawFact[],
  limitations: readonly string[] = [], tool = `${platform}ograph`) {
  return parseMessageBridgeDocument({ format: 'bridge-facts', version: 2, transport, project: '/app', generatedAt, platform,
    target: entries.length === 0 ? null : transport === 'react-native-event' ? 'react-native' : 'flutter',
    tool: { name: tool, version: '1' }, limitations,
    facts: entries.map((entry) => ({ dynamic: false, location: at(`src/${platform}.txt`), ...entry })) });
}

const send = (channel: string, line = 1) => ({ kind: 'message-send', channel, location: at('lib/a.dart', line) });
const dynamicSend = (channelPrefix: string, line = 1) =>
  ({ kind: 'message-send', channel: 'name', dynamic: true, channelPrefix, location: at('lib/a.dart', line) });
const handle = (channel: string, line = 1) => ({ kind: 'message-handle', channel, location: at('ios/A.swift', line) });

const declaration = { kind: 'relation-decl', symbol: { qualifiedName: 'schema' } };

/** 진단의 코드와 심각도, 채널만 모은다. */
function codes(report: ReturnType<typeof createCheckReport>) {
  return report.issues.map(({ code, severity, channel }) => [code, severity, channel]);
}

test('발신 측 접두사는 형제 literal 핸들러를 끌어와도 다른 literal 발신을 덮지 못한다', () => {
  const joined = joinMessageBridges([
    messages('basic-message-channel', 'dart', [dynamicSend('camera.'), send('camera.missing', 2)]),
    messages('basic-message-channel', 'swift', [handle('camera.known')]),
  ], '/app');
  assert.deepEqual(joined.prefixes, [{ transport: 'basic-message-channel', side: 'senders', channel: 'camera.' }]);
  const report = createCheckReport(emptyBridgeJoinResult(), joined);
  assert.ok(codes(report).some(([code, severity, channel]) =>
    code === 'unhandled-message-send' && severity === 'error' && channel === 'camera.missing'));
});

test('수신 측 접두사는 같은 transport의 literal 발신만 덮는다', () => {
  const joined = joinMessageBridges([
    messages('basic-message-channel', 'dart', [send('camera.read')]),
    messages('basic-message-channel', 'swift', [
      { kind: 'message-handle', channel: 'name', dynamic: true, channelPrefix: 'camera.', location: at('ios/A.swift') }]),
    messages('event-channel', 'dart', [{ kind: 'stream-listen', channel: 'camera.read', location: at('lib/a.dart', 9) }]),
    messages('event-channel', 'swift', []),
  ], '/app');
  const errors = createCheckReport(emptyBridgeJoinResult(), joined).issues.filter(({ severity }) => severity === 'error');
  assert.deepEqual(errors.map(({ channel, code }) => [channel, code]), [['camera.read', 'unhandled-stream-listen']]);
});

test('v1과 다른 transport의 수신 공백은 v2 오류를 낮추지 않고 원본 소스 공백만 공유한다', () => {
  const v1 = (limitation: string) => joinBridgeDocuments([
    facts('dart', null, []), facts('swift', 'flutter', [{ kind: 'channel-register', channel: 'c' }], [limitation])]);
  const documents = (basic: string[], stream: string[] = []) => joinMessageBridges([
    messages('basic-message-channel', 'dart', [send('camera')]), messages('basic-message-channel', 'swift', [], basic),
    messages('event-channel', 'dart', []), messages('event-channel', 'swift', [], stream)], '/app');
  const verdict = (joined: ReturnType<typeof v1>, joinedMessages: ReturnType<typeof documents>) =>
    codes(createCheckReport(joined, joinedMessages)).filter(([code]) => String(code).startsWith('unhandled-message-send'));
  const exact = [['unhandled-message-send', 'error', 'camera']];
  const unverified = [['unhandled-message-send-unverified', 'warning', 'camera']];
  assert.deepEqual(verdict(v1('dynamic-method-names: 1'), documents([])), exact);
  assert.deepEqual(verdict(v1('merged: 1'), documents([], ['dynamic-method-names: 1'])), exact);
  assert.deepEqual(verdict(v1('merged: 1'), documents(['unattributed-message-handles: 1'])), unverified);
  assert.deepEqual(verdict(v1('objective-c-sources: 1'), documents([])), unverified);
});

test('sql 문서의 핸들러 접두사는 bridge 호출 오류를 낮추지 않는다', () => {
  const joined = joinBridgeDocuments([
    facts('dart', 'flutter', [{ kind: 'channel-create', channel: 'c' }, { kind: 'method-invoke', channel: 'c', method: 'm' }]),
    facts('swift', 'flutter', [{ kind: 'channel-register', channel: 'c' }]),
    facts('kotlin', 'persistence', [{ kind: 'relation-use', channel: 'users' }]),
    facts('sql', 'persistence', [{ ...declaration, channel: 'app.users' }], ['objective-c-sources: 1']),
  ]);
  assert.ok(codes(createCheckReport(joined)).some(([code, severity]) => code === 'unhandled-invocation' && severity === 'error'));
});

/** 관계 사용과 선언으로 이뤄진 persistence 조인을 만든다. */
function relations(uses: readonly RawFact[], decls: readonly RawFact[], limitations: readonly string[] = [],
  scope?: readonly string[]) {
  return joinBridgeDocuments([
    facts('kotlin', 'persistence', uses.map((entry, index) => ({ kind: 'relation-use', location: at('src/U.kt', index + 1), ...entry }))),
    facts('sql', 'persistence', decls.map((entry, index) => ({ ...declaration, location: at('db/s.sql', index + 1), ...entry })),
      limitations, scope),
  ]);
}

test('범위가 있는 카탈로그 공백은 그 관계의 미선언 진단만 낮춘다', () => {
  const joined = relations([{ channel: 'App.Orders' }, { channel: 'app.users' }], [{ channel: 'app.items' }],
    ['catalog-coverage: partial'], ['app.orders']);
  assert.deepEqual(codes(createCheckReport(joined)).filter(([code]) => String(code).startsWith('relation-use')), [
    ['relation-use-without-decl-unverified', 'warning', 'App.Orders'],
    ['relation-use-without-decl', 'error', 'app.users'],
  ]);
});

test('한계 범위의 관계 이름은 정규화하고 비한정 이름은 넓게 본다', () => {
  const scope = new RelationNameScope();
  scope.add('App.Orders');
  assert.deepEqual(['app.orders', 'orders', 'other.orders', 'users'].map((name) => scope.covers(name)), [true, true, false, false]);
  const unqualified = new RelationNameScope();
  unqualified.add('orders');
  assert.equal(unqualified.covers('other.ORDERS'), true);
});

test('escape한 식별자는 UTF-8로 읽고 잘못된 바이트와 제어 구분자는 그대로 둔다', () => {
  const matched = (use: string, decl: string) => relations([{ channel: `app.${use}` }], [{ channel: `app.${decl}` }]).matchedRelations.length;
  assert.equal(matched('%C3%A4pfel', 'äpfel'), 1);
  assert.equal(matched('%EC%A3%BC%EB%AC%B8', '주문'), 1);
  assert.equal(matched('%F0%9F%8D%8E', '🍎'), 1);
  assert.equal(matched('a%2Eb', 'a%2eb'), 1);
  assert.equal(matched('%E4pfel', 'äpfel'), 0);
  assert.equal(matched('a%C3', 'a%C3'), 1);
  assert.equal(matched('a%00b', 'a%01b'), 0);
});

test('컬럼 이름은 원문으로 비교하고, 원문인지 escape인지 모르는 dart 철자는 확정하지 않는다', () => {
  const join = (platform: 'python' | 'dart' | 'kotlin', use: string, ...decls: string[]) => joinBridgeDocuments([
    facts(platform, 'persistence', [undefined, use].map((method, index) => ({ kind: 'relation-use', channel: 'public.users',
      location: at('src/u', index + 1), ...(method === undefined ? {} : { method }) }))),
    facts('sql', 'persistence', [undefined, ...decls].map((method) => ({ ...declaration, channel: 'public.users',
      ...(method === undefined ? {} : { method }) }))),
  ]);
  const outcome = (...input: Parameters<typeof join>) => {
    const report = createCheckReport(join(...input));
    return [report.summary.matchedColumns, report.issues.filter(({ code }) => code.startsWith('column')).map(({ code }) => code).join()];
  };
  const names = ['price%C3%A4', '100%', 'a.b', 'priceä', 'a%2Eb', 'a%25b'];
  // 원문을 내는 생산자는 같은 이름만 잇는다.
  for (const platform of ['python', 'kotlin'] as const) for (const use of names) for (const decl of names) {
    assert.deepEqual(outcome(platform, use, decl), use === decl ? [1, ''] : [0, 'column-use-without-decl'], `${platform} ${use} ${decl}`);
  }
  assert.deepEqual(outcome('python', 'PRICEÄ', 'priceä'), [1, '']);
  // dart는 두 해석이 같은 이름만 확정하고, 갈리는 철자는 어느 선언이 있어도 경고로 남긴다.
  for (const name of ['price%C3%A4', '100%', 'a.b', 'priceä']) assert.deepEqual(outcome('dart', name, name), [1, ''], name);
  assert.deepEqual(outcome('dart', 'priceä', 'price%C3%A4'), [0, 'column-use-without-decl']);
  for (const [legacy, raw] of [['price%25C3%25A4', 'price%C3%A4'], ['100%25', '100%'], ['a%2Eb', 'a.b']] as const) {
    for (const decls of [[raw], [legacy], [raw, legacy], ['id']]) {
      assert.deepEqual(outcome('dart', legacy, ...decls), [0, 'column-use-without-decl-unverified'], `${legacy} ${decls}`);
    }
    assert.ok(join('dart', legacy, raw).limitations.some(({ message }) => message.startsWith('ambiguous-column-encoding: 1 ')));
  }
});

test('뜻이 갈리는 dart 컬럼은 다른 생산자의 같은 철자와 섞지 않는다', () => {
  const use = (platform: 'python' | 'dart') => facts(platform, 'persistence', [undefined, 'a%2Eb'].map((method, index) => ({
    kind: 'relation-use', channel: 'public.users', location: at(`src/${platform}`, index + 1), ...(method === undefined ? {} : { method }) })));
  const sql = (...columns: string[]) => facts('sql', 'persistence', [undefined, ...columns].map((method) => ({ ...declaration,
    channel: 'public.users', ...(method === undefined ? {} : { method }) })));
  const declared = [use('dart'), use('python'), sql('a%2Eb')];
  for (const documents of [declared, [...declared].reverse()]) {
    const joined = joinBridgeDocuments(documents);
    assert.deepEqual(joined.matchedColumns.map(({ uses }) => uses.map(({ platform }) => platform)), [['python']]);
    assert.deepEqual(joined.columnUsesWithoutDecls.map(({ uses, ambiguousEncoding }) => [uses.map(({ platform }) => platform), ambiguousEncoding]),
      [[['dart'], true]]);
    const query = createRelationQuery(joined, createRelationResolver(documents), 'relation:public.users');
    assert.ok(query.status === 'found');
    assert.deepEqual(query.result?.columns?.map(({ usedBy, dependsOn }) => [usedBy.map(({ platform }) => platform), dependsOn.length]),
      [[['python'], 1], [['dart'], 0]]);
  }
  const missing = [use('dart'), use('python'), sql('id')];
  const codesOf = (documents: typeof missing) => codes(createCheckReport(joinBridgeDocuments(documents))).filter(([code]) => String(code).startsWith('column'));
  assert.deepEqual(codesOf(missing), codesOf([...missing].reverse()));
  assert.deepEqual(codesOf(missing).map(([code]) => code), ['column-use-without-decl', 'column-use-without-decl-unverified']);
});

test('뜻이 갈리는 dart 컬럼의 진단과 한계는 impact에서 고른 사용과 관계에만 닿는다', () => {
  const use = (platform: 'python' | 'dart', channel: string, method?: string) => ({ kind: 'relation-use', channel,
    location: at(`src/${platform}/${channel}`), ...(method === undefined ? {} : { method }) });
  const documents = [
    facts('dart', 'persistence', [use('dart', 'public.users'), use('dart', 'public.users', 'a%2Eb')]),
    facts('python', 'persistence', [use('python', 'public.users'), use('python', 'public.users', 'a%2Eb'), { ...use('python', 'public.orders'), location: at('src/other') },
      use('python', 'public.orders', 'id')]),
    facts('sql', 'persistence', [['public.users'], ['public.users', 'id'], ['public.orders'], ['public.orders', 'id']].map(([channel, method]) => (
      { ...declaration, channel: channel!, location: at(`db/${channel}.${method ?? ''}`), ...(method === undefined ? {} : { method }) }))),
  ];
  const run = (file: string) => createBridgeImpact(documents, parseImpactSelection({ format: 'isthmus-changes', version: 1, files: [file], symbols: [] }));
  const columnCodes = (file: string) => run(file).issues.flatMap(({ code, method }) => (method === undefined ? [] : [code]));
  const encoding = (file: string) => run(file).relevantLimitations.filter(({ message }) => message.startsWith('ambiguous-column-encoding: 1 '));

  assert.deepEqual(columnCodes('src/dart/public.users'), ['column-use-without-decl-unverified']);
  assert.deepEqual(columnCodes('src/python/public.users'), ['column-use-without-decl']);
  assert.deepEqual(encoding('src/dart/public.users').map(({ channels }) => channels), [['public.users']]);
  for (const file of ['src/python/public.orders', 'db/public.orders.id']) {
    const report = run(file);
    assert.deepEqual([report.selectedFacts.length, report.relevantLimitations, report.issues], [1, [], []], file);
    assert.equal(hasImpactBlockers(report), false, file);
  }
});

test('한 관계로 해석되는 두 철자의 같은 컬럼 누락은 하나로 보고한다', () => {
  const joined = relations([{ channel: 'users', method: 'mail' }, { channel: 'app.users', method: 'MAIL' }],
    [{ channel: 'app.users' }, { channel: 'app.users', method: 'id' }]);
  assert.equal(joined.columnUsesWithoutDecls.length, 1);
  assert.deepEqual(joined.columnUsesWithoutDecls[0]?.uses.map(({ location }) => location?.line), [1, 2]);
});

test('모호한 사용의 후보 선언은 미참조로 확정하지 않는다', () => {
  const joined = relations([{ channel: 'users' }], [{ channel: 'a.users' }, { channel: 'b.users' }, { channel: 'c.items' }]);
  assert.deepEqual(codes(createCheckReport(joined)).filter(([code]) => String(code).startsWith('relation-decl')), [
    ['relation-decl-without-use-unverified', 'warning', 'a.users'],
    ['relation-decl-without-use-unverified', 'warning', 'b.users'],
    ['relation-decl-without-use', 'warning', 'c.items'],
  ]);
});

test('같은 위치의 필수·선택 호출은 입력 순서와 무관하게 둘 다 남고 진짜 중복만 합친다', () => {
  const imported = (optional: boolean) => ({ kind: 'module-import', channel: 'Camera', location: at('app.ts'),
    ...(optional ? { optional: true } : {}) });
  for (const order of [[true, false], [false, true], [true, false, false, true]]) {
    const joined = joinBridgeDocuments([facts('js', 'react-native', order.map(imported)),
      facts('swift', 'react-native', [{ kind: 'module-export', channel: 'Other' }])]);
    assert.equal(joined.moduleImportsWithoutExports[0]?.callers.length, 2);
    assert.ok(createCheckReport(joined).issues.some(({ severity }) => severity === 'error'));
  }
});

test('RN 이름만 선택해도 그 target의 공백이 impact 관련 한계가 된다', () => {
  const documents = (scope?: readonly string[]) => [
    facts('js', 'react-native', [{ kind: 'module-import', channel: 'Camera', location: at('app.ts') }],
      ['js-binding-scope: 1'], scope),
    facts('swift', 'react-native', [{ kind: 'module-export', channel: 'Camera', location: at('ios/A.swift') }])];
  const select = parseImpactSelection({ format: 'isthmus-changes', version: 1, files: ['app.ts'], symbols: [] });
  const report = createBridgeImpact(documents(), select);
  assert.deepEqual(report.relevantLimitations.map(({ message }) => message), ['js-binding-scope: 1']);
  assert.equal(hasImpactBlockers(report), true);
  assert.deepEqual(createBridgeImpact(documents(['Other']), select).relevantLimitations, []);
});

test('DB 관계만 선택하면 그 관계를 덮는 persistence 공백만 impact 관련 한계가 된다', () => {
  const run = (scope?: string) => createBridgeImpact([
    facts('dart', 'flutter', [{ kind: 'channel-create', channel: 'c' }]),
    facts('swift', 'flutter', [{ kind: 'channel-register', channel: 'c' }]),
    facts('kotlin', 'persistence', [{ kind: 'relation-use', channel: 'users', location: at('src/U.kt') }]),
    facts('sql', 'persistence', [{ ...declaration, channel: 'app.users' }], ['catalog-coverage: 1'], scope === undefined ? undefined : [scope]),
  ], parseImpactSelection({ format: 'isthmus-changes', version: 1, files: ['src/U.kt'], symbols: [] }));
  assert.equal(run().relevantLimitations.length, 1);
  assert.equal(run('App.Users').relevantLimitations.length, 1);
  assert.equal(run('other.users').relevantLimitations.length, 0);
  assert.deepEqual(run().channels, []);
});

test('diff는 v2 수신 언어나 도구 구성이 바뀐 스냅샷을 거부하고 생산자를 싣는다', () => {
  const base = [facts('dart', null, []), facts('swift', null, [])];
  const kotlinBase = [facts('dart', null, []), facts('kotlin', null, [])];
  const side = (platform: Platform, tool?: string) => [messages('basic-message-channel', 'dart', [send('c')]),
    messages('basic-message-channel', platform, [{ ...handle('c'), location: at('native/A') }], [], tool)];
  const diff = (before: ReturnType<typeof side>, after: ReturnType<typeof side>, v1 = base) =>
    createBridgeDiff(v1, v1, before, after);
  assert.throws(() => diff(side('swift'), side('kotlin')), BridgeJoinValidationError);
  assert.throws(() => diff(side('swift'), side('swift', 'another')), /matching caller\/native producer inventories/);
  assert.throws(() => diff(side('swift'), side('swift'), kotlinBase), /one native language/);
  assert.deepEqual(diff(side('swift'), side('swift')).producers.after.map(({ platform, transport }) => [platform, transport]), [
    ['dart', undefined], ['dart', 'basic-message-channel'], ['swift', undefined], ['swift', 'basic-message-channel']]);
});

test('diff는 다른 transport로 옮겨 간 같은 문장의 v2 한계를 추가·삭제로 낸다', () => {
  const opaque = 'opaque-handler-bodies: 1';
  const base = [facts('dart', null, []), facts('swift', null, [])];
  const side = (...gaps: BridgeMessageTransport[]) => [
    messages('basic-message-channel', 'dart', [send('cam')]),
    messages('event-channel', 'dart', [{ ...send('cam'), kind: 'stream-listen' }]),
    ...(['basic-message-channel', 'event-channel'] as const).map((transport) =>
      messages(transport, 'swift', [], gaps.includes(transport) ? [opaque] : [])),
  ];
  const { limitations } = createBridgeDiff(base, base, side('basic-message-channel'), side('event-channel'));
  const brief = (items: typeof limitations.added) => items.map(({ message, transport }) => [message, transport]);
  assert.deepEqual(brief(limitations.added), [[opaque, 'event-channel']]);
  assert.deepEqual(brief(limitations.removed), [[opaque, 'basic-message-channel']]);
  const same = createBridgeDiff(base, base, side('event-channel'), side('event-channel').reverse()).limitations;
  assert.deepEqual([same.added, same.removed], [[], []]);
  // v1 한계에는 transport가 없다.
  const v1 = createBridgeDiff([facts('dart', null, []), facts('swift', null, [], [opaque])], base).limitations;
  assert.deepEqual(v1.removed.map((item) => 'transport' in item), [false]);
});

test('graph는 이어지는 mechanism 쌍만 잇고 같은 간선을 한 번만 낸다', () => {
  const graph = (caller: string, receiver: string) => {
    const fact = (kind: string, path: string, line: number, extra: Record<string, unknown> = {}) =>
      ({ kind, channel: 'Camera', location: at(path, line), ...extra });
    return createBridgeGraph(joinBridgeDocuments([
      facts('js', 'react-native', [fact(caller, 'app.ts', 1), fact(caller, 'app.ts', 1, { symbol: { qualifiedName: 'App' } }),
        fact(caller, 'app.ts', 2, { mechanism: 'expo' })]),
      facts('swift', 'react-native', [fact(receiver, 'ios/A.swift', 1), fact(receiver, 'ios/B.swift', 1, { mechanism: 'expo' })]),
    ])).edges.map(({ from, to }) => `${from} ${to}`);
  };
  const core = 'js:app.ts:1:1 swift:ios/A.swift:1:1';
  const expo = 'js:app.ts:2:1 swift:ios/B.swift:1:1';
  assert.deepEqual(graph('component-require', 'component-export'), [core, expo]);
  // Expo 모듈 호출만 코어 export로 폴백한다. 코어 호출은 Expo export에 닿지 않는다.
  assert.deepEqual(graph('module-import', 'module-export'), [core, 'js:app.ts:2:1 swift:ios/A.swift:1:1', expo]);
});

test('보존 근거는 두 target의 호출자를 합치고 줄 번호를 숫자로 정렬한다', () => {
  const symbol = { qualifiedName: 'P.handle', usr: 's:p' };
  const side = (platform: 'dart' | 'js', target: string, path: string) => facts(platform, target, [
    { kind: 'channel-create', channel: 'c', location: at(path) },
    { kind: 'method-invoke', channel: 'c', method: 'm', location: at(path, 5) }]);
  const native = (target: string) => facts('swift', target, [{ kind: 'channel-register', channel: 'c' },
    { kind: 'method-handle', channel: 'c', method: 'm', location: at('ios/P.swift', 3), symbol }]);
  const joined = joinBridgeDocuments([side('dart', 'flutter', 'lib/a.dart'), side('js', 'react-native', 'app.ts'),
    native('flutter'), native('react-native')]);
  const v2 = joinMessageBridges([messages('basic-message-channel', 'dart', [send('b', 10), send('b', 2)]),
    messages('basic-message-channel', 'swift', [{ ...handle('b'), symbol }])], '/app');
  const document = createRetentionsDocument(joined, generatedAt, '1', v2);
  assert.deepEqual(document.retentions.map(({ evidence }) =>
    [evidence.channel, evidence.caller.line, evidence.callers?.map(({ path, line }) => `${path}:${line}`)]), [
    ['c', 5, ['lib/a.dart:5', 'app.ts:5']],
    ['b', 2, ['lib/a.dart:2', 'lib/a.dart:10']],
  ]);
});

test('같은 문자열의 literal 주소와 접두사는 서로 다른 질의 이름을 갖는다', () => {
  const joined = joinMessageBridges([messages('basic-message-channel', 'dart', [send('camera'), dynamicSend('camera', 2)]),
    messages('basic-message-channel', 'swift', [handle('camera')])], '/app');
  const ambiguous = createBridgeQuery(emptyBridgeJoinResult(), 'camera', joined);
  assert.equal(ambiguous.status, 'ambiguous');
  for (const [name, matching] of [['flutter:message:camera', 'literal'], ['flutter:message-prefix:camera', 'prefix']] as const) {
    const found = createBridgeQuery(emptyBridgeJoinResult(), name, joined);
    assert.equal(found.status, 'found');
    assert.equal(found.result?.subject.matching, matching);
  }
});

test('미확정 주소의 한계는 transport별로 세고 graph와 보존 문서에도 싣는다', () => {
  const unresolved = (kind: string) => ({ kind, channel: 'name', dynamic: true, location: at('lib/a.dart', 3) });
  const joined = joinMessageBridges([
    messages('basic-message-channel', 'dart', [unresolved('message-send'), dynamicSend('x.')]),
    messages('basic-message-channel', 'swift', []),
    messages('event-channel', 'dart', [unresolved('stream-listen')]), messages('event-channel', 'swift', [])], '/app');
  assert.equal(joined.unresolved.length, 2);
  const expected = ['dynamic-message-address', 'unresolved-message-addresses'];
  const prefixes = (limitations: ReadonlyArray<{ readonly message: string }>) =>
    limitations.map(({ message }) => message.split(':')[0]!).filter((name) => expected.includes(name)).sort();
  assert.deepEqual(prefixes(joined.limitations), expected);
  assert.deepEqual(prefixes(createBridgeGraph(emptyBridgeJoinResult(), joined).limitations), expected);
  assert.deepEqual(prefixes(createCheckReport(emptyBridgeJoinResult(), joined).limitations), expected);
  // 텍스트 그래프의 주석도 같은 문장을 transport로 가른다.
  const same = joinMessageBridges([
    messages('basic-message-channel', 'dart', [], ['merged: 1']), messages('basic-message-channel', 'swift', []),
    messages('event-channel', 'dart', [], ['merged: 1']), messages('event-channel', 'swift', [])], '/app');
  const graph = createBridgeGraph(emptyBridgeJoinResult(), same);
  for (const format of ['dot', 'mermaid'] as const) {
    const comments = renderBridgeGraph(graph, format).split('\n').filter((text) => text.includes('merged: 1'));
    assert.deepEqual(comments.map((text) => / \[transport: ([a-z-]+)\]$/u.exec(text)?.[1]), ['basic-message-channel', 'event-channel'], format);
  }
  assert.deepEqual(prefixes(createRetentionsDocument(emptyBridgeJoinResult(), generatedAt, '1', joined).provenance!.limitations), expected);
});
