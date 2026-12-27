import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBridgeFactsDocument } from '../exchange/parse.ts';
import { joinBridgeDocuments } from '../join/join.ts';
import { createRetentionsDocument } from '../report/retentions.ts';
import { createJsFactsDocument } from './js-document.ts';
import { scanJsSource } from './js-scan.ts';
import { tokenizeJsSource } from './lexer.ts';

/** 소스 하나(또는 경로별 여러 개)를 문서로 만든다. */
function extract(source: string | Record<string, string>) {
  const files = typeof source === 'string' ? { 'app.ts': source } : source;
  return createJsFactsDocument(Object.entries(files).map(([path, text]) => ({ path, text })), '1', '2026-12-26T00:00:00Z', '/app');
}

/** 정적으로 확정한 사실을 `종류 채널.메서드`로 적는다. */
function staticFacts(source: string | Record<string, string>): string[] {
  return extract(source).facts.filter(({ dynamic }) => !dynamic)
    .map(({ kind, channel, method }) => `${kind} ${channel}${method === undefined ? '' : `.${method}`}`);
}

/** 한계 접두사만 모은다. */
function gaps(source: string | Record<string, string>): string[] {
  return extract(source).limitations.map((limitation) => limitation.split(':')[0]!);
}

const run = 'RN.NativeModules.A.run();';
const attributed = ['module-import A', 'method-invoke A.run'];

test('가려진 require와 복합 초기값은 react-native 모듈의 증거가 아니다', () => {
  for (const source of [
    `function f(require) { const RN = require('react-native'); ${run} }`,
    `const require = fake; const RN = require('react-native'); ${run}`,
    `const RN = require('react-native'); ${run} function require(name) { return mocks[name]; }`,
    `const RN = require('react-native') && mock; ${run}`,
    `const RN = require('react-native') || mock; ${run}`,
    `const RN = require('react-native') ? mock : other; ${run}`,
    `const RN = require('react-native') as Native && mock; ${run}`,
    `const RN = require('react-native')\n  && mock; ${run}`,
    `const RN = require('react-native').Platform; ${run}`,
    `const { NativeModules } = require('react-native') && mock; NativeModules.A.run();`,
    `const { NativeModules: NM } = require('react-native') || mock; NM.A.run();`,
    `const NativeModules = require('react-native').NativeModules || mock; NativeModules.A.run();`,
    `function f(require) { const { NativeModules } = require('react-native'); NativeModules.A.run(); }`,
    `function f(require) { const RN = _interopRequireWildcard(require('react-native')); ${run} }`,
  ]) {
    assert.deepEqual(staticFacts(source), [], source);
    assert.ok(gaps(source).length > 0, source);
  }
});

test('값을 바꾸지 않는 단언과 ambient require 선언은 모듈 판정을 지키고 다른 범위의 가림은 닿지 않는다', () => {
  for (const source of [
    `const RN = require('react-native'); ${run}`,
    `const RN = require('react-native') as typeof import('react-native'); ${run}`,
    `const RN = require('react-native')!; ${run}`,
    `declare const require: any;\nconst RN = require('react-native'); ${run}`,
    `declare function require(name: string): any;\nconst RN = require('react-native'); ${run}`,
    `const NativeModules = require('react-native').NativeModules; NativeModules.A.run();`,
    `const { NativeModules } = require('react-native') as any; NativeModules.A.run();`,
    `function other(require) { return require('x'); } const RN = require('react-native'); ${run}`,
  ]) assert.deepEqual(staticFacts(source), attributed, source);
});

test('나중에 재대입되는 상수로 만든 계산 이름은 별칭·export까지 귀속하지 않는다', () => {
  for (const source of [
    `let M = 'A'; function f() { const C = NativeModules[M]; C.run(); } M = 'B'; f();`,
    `let M = 'A'; function f() { const C = NativeModules[M]; const D = C; D.run(); } M = 'B'; f();`,
    `let M = 'A'; const f = () => { const C = TurboModuleRegistry.get(M); C.run(); }; if (x) M = 'B'; f();`,
    `let M = 'A'; const C = requireNativeModule(M); const f = () => C.run(); function g() { M = 'B'; }`,
  ]) {
    assert.deepEqual(staticFacts(source), [], source);
    assert.ok(gaps(source).includes('js-binding-scope'), source);
  }
  assert.deepEqual(staticFacts({ 'a.ts': `let M = 'A'; export const C = NativeModules[M]; M = 'B';`,
    'b.ts': `import { C } from './a'; C.run();` }), []);
  assert.deepEqual(staticFacts(`const M = 'A'; const C = NativeModules[M]; C.run();`), attributed);
});

test('재대입된 이름의 호출은 네이티브 보존 근거로 전파되지 않는다', () => {
  const js = parseBridgeFactsDocument(extract(`let M = 'A'; function f() { const C = NativeModules[M]; C.run(); } M = 'B'; f();`));
  const swift = parseBridgeFactsDocument({ format: 'bridge-facts', version: 1, project: '/app', platform: 'swift', target: 'react-native',
    generatedAt: '2026-12-26T00:00:00Z', tool: { name: 'cartograph', version: '1' }, limitations: [],
    facts: ['A', 'B'].map((channel, index) => ({ kind: 'method-handle', channel, method: 'run', dynamic: false,
      location: { path: 'ios/M.swift', line: index + 1, column: 1 }, symbol: { qualifiedName: `${channel}.run`, usr: `s:${channel}` } })) });
  const document = createRetentionsDocument(joinBridgeDocuments([js, swift]), '2026-12-26T00:00:00Z', '1');
  assert.deepEqual(document.retentions, []);
  assert.ok(document.provenance!.limitations.some(({ message }) => message.startsWith('js-binding-scope:')));
});

test('제자리에서 바꾼 메서드만 귀속하지 않고 같은 모듈의 다른 이름에도 적용한다', () => {
  for (const write of ['C.run = mock', "C['run'] = mock", 'C!.run = mock', '(C as any).run = mock', 'delete C.run', '[C.run] = mocks',
    '({ run: C.run } = mocks)', 'NativeModules.C.run = mock', 'RN.NativeModules.C.run = mock', 'C[key] = mock']) {
    const source = `import * as RN from 'react-native'; const C = NativeModules.C; const D = NativeModules.C; ${write}; C.run(); D.run();`;
    assert.equal(staticFacts(source).includes('method-invoke C.run'), false, write);
    assert.ok(gaps(source).includes('js-binding-scope'), write);
  }
  assert.deepEqual(staticFacts('const C = NativeModules.C; C.listener = fn; C.run.calls = 0; C.run(); if (C.run === x) {}'),
    ['module-import C', 'method-invoke C.run']);
  assert.deepEqual(staticFacts('const C = NativeModules.C; C.run = mock; C.stop();'), ['module-import C', 'method-invoke C.stop']);
});

test('레지스트리나 그 항목을 바꾸면 거기서 꺼낸 모듈을 네이티브 모듈로 읽지 않는다', () => {
  const head = "import * as RN from 'react-native'; ";
  for (const source of [
    `${head}RN.NativeModules = mock; RN.NativeModules.C.run();`,
    `${head}RN.NativeModules = mock; const { C } = NativeModules; C.run();`,
    `require('react-native').NativeModules = mock; NativeModules.C.run();`,
    `${head}NativeModules.C = mock; const C = NativeModules.C; C.run(); NativeModules.C.run(); NativeModules['C'].run();`,
    `NativeModules[key] = mock; NativeModules.C.run();`,
    `NativeModules.C = mock; const { C } = NativeModules; C.run();`,
  ]) {
    assert.deepEqual(staticFacts(source), [], source);
    assert.ok(gaps(source).includes('js-binding-scope'), source);
  }
  assert.deepEqual(staticFacts('NativeModules.C = mock; NativeModules.D.run();'), ['module-import D', 'method-invoke D.run']);
  assert.deepEqual(staticFacts('const NativeModules = {}; NativeModules.C = mock; TurboModuleRegistry.get("C").run();'),
    ['module-import C', 'method-invoke C.run']);
});

test('다른 파일의 모듈 바인딩도 어느 쪽 파일이 바꾸든 바꾼 메서드를 귀속하지 않는다', () => {
  const declared = 'export const C = NativeModules.C;';
  const importer = { 'a.ts': declared, 'b.ts': `import { C } from './a'; C.run = mock; C.run(); C.stop();` };
  assert.deepEqual(staticFacts(importer), ['module-import C', 'method-invoke C.stop']);
  assert.ok(gaps(importer).includes('js-binding-scope'));
  const exporter = { 'a.ts': `${declared} C.run = mock;`, 'b.ts': `import { C } from './a'; C.run();` };
  assert.deepEqual(staticFacts(exporter), ['module-import C']);
  assert.ok(gaps(exporter).includes('js-binding-scope'));
});

/** JS 문서를 Swift 핸들러와 이어 보존되는 심볼을 돌려준다. */
function retained(source: string | Record<string, string>, channel: string, methods: readonly string[]): string[] {
  const swift = parseBridgeFactsDocument({ format: 'bridge-facts', version: 1, tool: { name: 'cartograph', version: '1' },
    generatedAt: '2026-12-26T00:00:00Z', platform: 'swift', target: 'react-native', project: '/app', limitations: [],
    facts: methods.map((method, index) => ({ kind: 'method-handle', channel, method, dynamic: false,
      location: { path: 'ios/Native.swift', line: index + 1, column: 1 },
      symbol: { qualifiedName: `${channel}.${method}`, usr: `s:${channel}.${method}` } })) });
  const documents = [parseBridgeFactsDocument(JSON.parse(JSON.stringify(extract(source)))), swift];
  return createRetentionsDocument(joinBridgeDocuments(documents), '2026-12-26T00:00:00Z', '1')
    .retentions.map(({ symbol }) => symbol.usr!).sort();
}

test('같은 export의 별칭 하나로 바꾼 메서드는 다른 별칭의 호출에서도 빼고 나머지 메서드는 보존한다', () => {
  const declared = 'export const C = NativeModules.C;';
  const cases: Record<string, Record<string, string>> = {
    '두 별칭': { 'a.ts': declared, 'b.ts': `import { C as A, C as B } from './a'; A.run = mock; B.run(); B.stop();` },
    '내보낸 파일이 변경': { 'a.ts': `${declared} C.run = mock;`, 'b.ts': `import { C } from './a'; C.run(); C.stop();` },
    '별칭 export': { 'a.ts': `const X = NativeModules.C; export { X as C, X as D };`,
      'b.ts': `import { C, D } from './a'; C.run = mock; D.run(); D.stop();` },
    '같은 모듈의 직접 접근': { 'a.ts': declared,
      'b.ts': `import { C } from './a'; const L = NativeModules.C; C.run = mock; L.run(); NativeModules.C.run(); L.stop();` },
    '배럴이 변경': { 'a.ts': declared, 'index.ts': `export { C } from './a'; import { C as Own } from './a'; Own.run = mock;`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` },
    '로컬 바인딩으로 변경': { 'a.ts': declared,
      'b.ts': `import { C } from './a'; const L = NativeModules.C; L.run = mock; C.run(); C.stop();` },
    '레지스트리 경로로 변경': { 'a.ts': declared, 'b.ts': `import { C } from './a'; NativeModules.C.run = mock; C.run(); C.stop();` },
    '배럴이 다른 별칭으로 변경': { 'a.ts': declared, 'index.ts': `export { C } from './a'; import { C as D } from './a'; D.run = mock;`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` },
    '배럴이 다른 export 별칭으로 변경': { 'a.ts': `const X = NativeModules.C; export { X as C, X as D };`,
      'index.ts': `export { C } from './a'; import { D } from './a'; D.run = mock;`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` },
    '배럴이 다른 경로로 변경': { 'src/a.ts': declared, 'src/other.ts': `export { C as D } from './a';`,
      'src/index.ts': `export { C } from './a'; import { D } from '../src/other'; D.run = mock;`,
      'src/b.ts': `import { C } from './index'; C.run(); C.stop();` },
    '배럴이 로컬 바인딩으로 변경': { 'a.ts': declared, 'index.ts': `export { C } from './a'; const L = NativeModules.C; L.run = mock;`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` },
    '두 단계 배럴 중 바깥이 변경': { 'a.ts': declared, 'in.ts': `export { C } from './a';`,
      'index.ts': `export { C } from './in'; import { C as D } from './a'; D.run = mock;`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` },
    'export한 파일이 되돌아온 import로 변경': { 'a.ts': `${declared} import { C as D } from './index'; D.run = mock;`,
      'index.ts': `export { C } from './a';`, 'b.ts': `import { C } from './index'; C.run(); C.stop();` },
  };
  const aliased: Record<string, string> = {
    '초기값': 'const L = C; L.run = mock;', '대입': 'let L; L = C; L.run = mock;', '두 단계': 'const K = C; const L = K; L.run = mock;',
    '연쇄 대입': 'let K; const L = K = C; L.run = mock;', '괄호와 단언': 'const L = (C as any); L.run = mock;', '대체값': 'const L = C ?? {}; L.run = mock;',
    '계산 이름': `const L = C; L['run'] = mock;`, '다른 함수': 'let L; function init() { L = C; } function patch() { L.run = mock; }',
    '레지스트리 별칭': 'const NM = NativeModules; NM.C.run = mock;', '구조 분해 대입': 'let L; ({ C: L } = NativeModules); L.run = mock;',
    '늦은 대입': 'let L; L = NativeModules.C; L.run = mock;', '순환': 'let K; let L = K; K = L; L = C; K.run = mock;',
    '괄호 안 대체값': 'const L = (C ?? {}); L.run = mock;', '괄호 안 대입': 'let K; const L = (K = C); L.run = mock;',
    '뒤쪽 대체값': 'const L = mocked || C; L.run = mock;', '삼항': 'const L = (flag ? {} : (C)); L.run = mock;', '논리곱': 'const L = flag && C; L.run = mock;',
    '쉼표식': 'const L = (init(), C); L.run = mock;', '괄호 뒤 멤버': 'const L = (NativeModules ?? {}).C; L.run = mock;',
    '대체값 단언': 'const L = (C as any) ?? {}; L.run = mock;', '세미콜론 없음': 'const L = C\nL.run = mock\n',
    '삼항의 화살표 갈래': 'const L = flag ? () => {} : C; L.run = mock;', '삼항의 식 본문 화살표': 'const L = flag ? (x) => x ? 1 : 2 : C; L.run = mock;',
    '삼항의 반환 타입 화살표': 'const L = flag ? async (x: A): Promise<B> => { x(); } : C; L.run = mock;', '삼항의 함수식': 'const L = flag ? function (): void {} : C; L.run = mock;',
    '레지스트리 구조 분해의 기본값': 'const { Missing: L = C } = NativeModules; L.run = mock;', '계산 키의 기본값': 'const { [name]: L = C } = NativeModules; L.run = mock;',
    '타입 인수 호출 뒤 쉼표': 'const L = (make<A, B>(1), C); L.run = mock;', '긴 쉼표식의 마지막': `const L = (${'x, '.repeat(300)}C); L.run = mock;`,
    '같은 후보 반복': `const L = ${'x || '.repeat(300)}C; L.run = mock;`, '조건 타입 단언': 'const L = (C as A extends B ? D : E); L.run = mock;',
    '구조 분해 대입의 기본값': 'let L; ({ x: L = C } = {}); L.run = mock;', '구조 분해 선언의 기본값': 'const { x: L = C } = {}; L.run = mock;',
    '괄호 안 연쇄 대입': 'let K; let J; const L = (J = (K = C)); L.run = mock;', '쉼표식 안 대입': 'let K; const L = (K = {}, C); L.run = mock;',
    '논리 대입': 'let K; const L = (K ??= C); L.run = mock;',
    '반환 타입을 적은 화살표를 돌려주는 갈래': 'const L = flag ? () => (x: A): Map<A, B> => x : C; L.run = mock;', '화살표 본문의 괄호 뒤 갈래': 'const L = flag ? () => (x) : C; L.run = mock;',
    '블록 본문 화살표를 돌려주는 갈래': 'const L = flag ? () => (x): A => { x(); } : C; L.run = mock;', '화살표 본문의 비교와 삼항': 'const L = flag ? () => a < b ? 1 : 2 : C; L.run = mock;', '삼항의 제네릭 화살표': 'const L = flag ? <T, U>(x: T) => x : C; L.run = mock;',
    '제네릭 함수 타입 단언': 'const L = C as <T, U>(x: T, y: U) => void; L.run = mock;', '한정한 타입 이름의 타입 인수': 'const L = C as Types.object<A, B>; L.run = mock;',
    '조건 타입 인수': 'const L = C as Pick<A extends B ? D : E, F>; L.run = mock;', '뒤에 꺾쇠가 또 오는 비교': 'const L = v as number < 31 ? C : other > (d); L.run = mock;',
    '타입 인수의 비교': 'const L = v as Box<A, B> < 31 ? C : {}; L.run = mock;', '패턴 기본값의 타입 인수': 'const { y = make<A, B>(1), x: L = C } = {}; L.run = mock;',
  };
  for (const type of ['number', 'string', 'boolean', 'any', 'unknown', 'never', 'bigint', 'object', 'Version', 'A[]', 'A | number']) {
    for (const value of [`v as ${type} < 31 ? C : {}`, `(v as ${type}) < 31 ? C : {}`, `(v as ${type} < 31 ? C : {})`, `v satisfies ${type} < 31 ? {} : C`,
      `flag ? () => v as ${type} < 31 : C`]) {
      aliased[`단언 뒤 비교 ${value}`] = `const L = ${value}; L.run = mock;`;
    }
  }
  for (const call of ['make<A>()', 'make<A, B>()', 'make<A, Map<B, D>>(1, 2)', 'o.make<A, B>(1).x', 'make?.<A, B>()', 'new Map<A, B>()', 'new Map<A, B>', 'tag<A, B>`x`', '<T, U>(y: T) => y']) {
    for (const value of [`flag ? () => ${call} : C`, `(flag ? () => ${call} : C)`, `flag ? () => (${call}) : C`, `flag ? async (x) => ${call} : C`,
      `flag ? (x): A => ${call} : C`, `flag ? C : () => ${call}`]) {
      aliased[`화살표 본문의 타입 인수 ${value}`] = `const L = ${value}; L.run = mock;`;
    }
  }
  for (const type of ['Record<string, any>', 'Record<string, Map<string, any>>', '{ a: 1, b: 2 }', '(a: A, b: B) => void', 'unknown as Record<string, any>']) {
    for (const keyword of ['as', 'satisfies']) {
      for (const value of [`C ${keyword} ${type}`, `(C ${keyword} ${type})`, `((C ${keyword} ${type}))`, `(C ${keyword} ${type}) ?? {}`, `(flag ? {} : C ${keyword} ${type})`]) {
        aliased[`단언 ${value}`] = `const L = ${value}; L.run = mock;`;
      }
    }
  }
  for (const value of ['C as Record<string, <T = any>(x: T) => T>', 'C satisfies Record<string, <T = any>(x: T) => T>', 'C as <T = any, U extends A = B>(x: T) => U', 'C satisfies <T = any, U = B>(x: T) => U',
    'flag ? async <T = any, U = B>(x: T) => x : C',
    'C as Record<string, new <T = Map<A, B>>(x: T) => T>', 'C as { f: <T = any>(x: T) => T }', 'flag ? <T = any, U = B>(x: T) => x : C', 'flag ? () => <T = any, U = B>(x: T): U => x : C',
    'flag ? () => make<Record<A, <T = any>(x: T) => T>, B>() : C', 'v as Box<<T = any>(x: T) => T> < 31 ? C : {}', 'v as Box<A, <T = any>(x: T) => T> < 31 ? C : {}',
    'a ? () => (x) : b ? C : d ? y => y : {}', 'a ? () => (x) : b ? {} : d ? y => y : C', 'a ? () => (x, y) : b ? C : (y) => y', 'a ? () => (x) : b < 3 ? C : d > 2 ? y => y : {}',
    'a ? () => (x) : b && C', 'a ? () => (x.y) : b ? C : d ? y => y : {}', 'a ? (x) : b ? C : d ? y => y : {}', 'a ? (x): T => y : C', 'a ? () => (x): A extends B ? U : V => y : C',
    'a ? (x): A extends B ? U : V => y : C', 'a ? () => c ? (x): T => y : z : C', 'a ? () => c ? (x): T => y : C', 'a ? () => c ? (x) : (y): T => y : C', 'a ? () => (x): ?T => y : C',
    'a ? () => (x): Array<?T> => y : C', 'a ? () => (x): x is T => y : C', 'a ? () => (x): typeof v => y : C', 'a ? () => (x): (y: A) => B => z : C', 'a ? ({ p }: Q, [q] = [], ...r): T => y : C',
    'a ? C : () => (x): T => y', '(() => (x): T => y, C)', '(() => c ? (x) : y, C)', 'a ? () => c ? (x) : (y) : C', 'a ? make<?A, B>() : C',
  ]) aliased[`타입과 삼항의 경계 ${value}`] = `const L = ${value}; L.run = mock;`;
  for (const call of ['make<A, B>?.()', 'make<A, B>?.().x', 'make<A, B>!()', 'make<A, B>!', 'make<A, B> as Factory', 'make<A, B> satisfies Factory', 'make<A, B> as Map<A, B>',
    'make<A, B> as A extends B ? D : E', 'make<A, B>! as Factory', 'make<A, B>() as Factory', 'o.make<A, B>?.(1, 2)', 'new Map<A, B> as Factory', 'v as number < 31', 'v < 31']) {
    for (const value of [`flag ? () => ${call} : C`, `(flag ? () => ${call} : C)`, `flag ? () => (${call}) : C`, `flag ? ${call} : C`, `(${call}, C)`]) {
      aliased[`타입 인수 뒤에 이어지는 식 ${value}`] = `const L = ${value}; L.run = mock;`;
    }
  }
  for (const name of ['get', 'set', 'from', 'of', 'as', 'async', 'static', 'type', 'readonly', 'declare', 'module', 'namespace', 'require', 'global', 'abstract', 'override',
    'satisfies', 'out', 'infer', 'is', 'asserts', 'keyof', 'unique', 'fn']) {
    aliased[`매개변수 이름 ${name}`] = `const L = flag ? (${name}: () => number): number => ${name}() : C; L.run = mock;`;
    aliased[`둘째 매개변수 이름 ${name}`] = `const L = flag ? ({ x }, ${name} = 1, ...rest): number => 1 : C; L.run = mock;`;
    aliased[`비교하는 속성 이름 ${name}`] = `const ok = range.${name} < low, L = range.to > (high - 1) ? C : {}; L.run = mock;`;
    aliased[`비교하는 선택 속성 이름 ${name}`] = `const ok = range?.${name} < low, L = range.to > (high) ? C : {}; L.run = mock;`;
    aliased[`비교하는 변수 이름 ${name}`] = `const ok = ${name} < low, L = to > (high - 1) ? C : {}; L.run = mock;`;
  }
  for (const operator of ['===', '!==', '==', '!=', 'instanceof', 'in', '<=', '>=', '*', '%', '**', '&', '|', '^']) {
    for (const value of [`flag ? () => make<A, B> ${operator} other : C`, `(flag ? () => make<A, B> ${operator} other : C)`, `flag ? make<A, B> ${operator} other : C`,
      `flag ? () => (make<A, B> ${operator} other) : C`]) {
      aliased[`타입 인수 뒤 이항 연산 ${value}`] = `const L = ${value}; L.run = mock;`;
    }
    aliased[`앞 선언자의 타입 인수 뒤 이항 연산 ${operator}`] = `const ok = make<A, B> ${operator} other, L = C; L.run = mock;`;
  }
  Object.assign(aliased, {
    '호출이 아닌 require': 'const require = C; const L = require; L.run = mock;', '문맥 키워드인 별칭': 'const from = C; from.run = mock;',
    '문맥 키워드를 거친 별칭': 'const get: any = C; const L = get; L.run = mock;', '비교 뒤 산술': 'const L = a < b && c > d === ok ? {} : C; L.run = mock;',
    '제네릭 화살표 선언 뒤': 'const f = <T = any, U = B>(x: T): U => x, L = C; L.run = mock;', '호출 뒤 화살표 갈래': 'const L = a ? get(b) : c ? C : d => e; L.run = mock;',
  });
  for (const [name, write] of Object.entries(aliased)) {
    cases[`로컬 별칭(${name})`] = { 'a.ts': declared, 'b.ts': `import { C } from './a'; ${write} C.run(); C.stop();` };
    cases[`배럴의 로컬 별칭(${name})`] = { 'a.ts': declared, 'index.ts': `export { C } from './a'; import { C } from './a'; ${write}`,
      'b.ts': `import { C } from './index'; C.run(); C.stop();` };
  }
  cases['네임스페이스 import로 변경'] = { 'a.ts': declared, 'b.ts': `import { C } from './a'; import * as NS from './a'; NS.C.run = mock; C.run(); C.stop();` };
  cases['require로 이름 붙인 import'] = { 'a.ts': declared, 'b.ts': `import { C as require, C } from './a'; const L = require; L.run = mock; C.run(); C.stop();` };
  cases['네임스페이스에서 꺼낸 별칭'] = { 'a.ts': declared,
    'b.ts': `import { C } from './a'; import * as NS from './a'; const { C: L } = NS; L.run = mock; C.run(); C.stop();` };
  for (const [name, files] of Object.entries(cases)) {
    assert.deepEqual(retained(files, 'C', ['run', 'stop']), ['s:C.stop'], name);
    assert.ok(gaps(files).includes('js-binding-scope'), name);
  }
  // 다른 함수의 같은 이름 별칭이나 별칭이 아닌 값에 쓴 것은 닿지 않는다.
  for (const write of ['function f() { const L = C; } function g(L) { L.run = mock; }', 'const L = make(C); L.run = mock;', 'const L = C.stop; L.run = mock;',
    'let K = C; const L = K = {}; L.run = mock;', 'let K = C; const L = (K = {}); L.run = mock;', 'let K = C; let J; const L = J = K = make(); L.run = mock;',
    `const x = 0; const L = (${'x, '.repeat(300)}{}); L.run = mock;`, `const L = (${'C, '.repeat(300)}{}); L.run = mock;`, 'const L = (C): void => {}; L.run = mock;',
    'const L = flag ? () => C : {}; L.run = mock;', 'const L = flag ? (C): void => {} : {}; L.run = mock;', 'const L = (other as Record<C, any>); L.run = mock;',
    'const L = (C as number > 3); L.run = mock;', 'const L = (C as number < 3); L.run = mock;', 'const L = C as number < 3 ? {} : other; L.run = mock;',
    'const L = a ? () => (x) : b ? {} : d ? C => C : {}; L.run = mock;', 'const L = a ? () => (C) : b ? {} : other; L.run = mock;', 'const L = flag ? () => make<A, B>?.(C) : {}; L.run = mock;',
    'const L = flag ? () => C as Factory : {}; L.run = mock;', 'const L = (C < b, a > {}); L.run = mock;', 'const L = (C < b, a > !c); L.run = mock;', 'const L = a < b > C; L.run = mock;',
    'const L = (C < b, a > -1); L.run = mock;', 'const L = (C < b, a > +c); L.run = mock;', 'const L = a < b && C > d === ok; L.run = mock;', 'const L = flag ? () => make<A, B> === C : {}; L.run = mock;',
    'const ok = range.from < low, L = range.to > (high - 1) ? {} : other, D = C; L.run = mock;',
    'const L = flag ? (x): T => C : {}; L.run = mock;', 'const L = a < C, D = {}; L.run = mock;',
    'const L = flag ? () => make<A, B>(C) : {}; L.run = mock;', 'const L = flag ? () => C < b : {}; L.run = mock;', 'const { Missing: L = {} } = NativeModules; L.run = mock;',
    'const L = C ? {} : other; L.run = mock;', 'const L = (C && {}); L.run = mock;', 'const L = (C, {}); L.run = mock;', 'let K; const L = (K = C, {}); L.run = mock;', 'const L = () => C; L.run = mock;',
    'const L = null\nlet K = C\nL.run = mock;', 'const L = !C; L.run = mock;', 'const L = (x) => (C ?? x); L.run = mock;', 'const L = new Mock(C); L.run = mock;']) {
    assert.deepEqual(retained({ 'a.ts': declared, 'b.ts': `import { C } from './a'; ${write} C.run();` }, 'C', ['run', 'stop']), ['s:C.run'], write);
  }
  // 사슬 밖의 파일(테스트 대역 등)이 바꾼 것은 다른 파일의 호출을 지우지 않는다.
  assert.deepEqual(retained({ 'a.ts': declared, 'app.ts': `import { C } from './a'; C.run();`,
    'app.test.ts': `import { C } from './a'; C.run = jest.fn();` }, 'C', ['run', 'stop']), ['s:C.run']);
});

test('모듈이 다른 require에서 꺼낸 같은 경로의 별칭 후보를 하나로 합치지 않는다', () => {
  const kept = (value: string, declared = 'const C = NativeModules.C;') => retained(
    `import { NativeModules } from 'react-native'; ${declared} const L = ${value}; L.run = mock; C.run(); C.stop();`, 'C', ['run', 'stop']);
  const native = `require('react-native').NativeModules.C`;
  for (const mock of [`require('./mock').NativeModules.C`, `require("./mock").NativeModules.C`, `require(name).NativeModules.C`]) {
    for (const value of [`flag ? ${mock} : ${native}`, `!flag ? ${native} : ${mock}`, `(flag ? ${mock} : ${native})`, `${mock} ?? ${native}`, `${native} || ${mock}`,
      `a ? ${mock} : b ? require('./other').NativeModules.C : ${native}`]) {
      assert.deepEqual(kept(value), ['s:C.stop'], value);
    }
    // react-native가 아닌 모듈의 같은 경로는 네이티브 모듈을 바꾸지 않는다.
    assert.deepEqual(kept(`flag ? ${mock} : {}`), ['s:C.run', 's:C.stop'], mock);
  }
  assert.deepEqual(kept(`${`${native} || `.repeat(300)}{}`), ['s:C.stop']);
  // react-native가 아닌 직접 출처는 몇 개든 별칭 추적 상한을 쓰지 않아 무관한 모듈의 호출을 지우지 않는다.
  const mocks = (count: number, name: string) => Array.from({ length: count }, (_, index) => `require('./m${index}').NativeModules.${name}`).join(' || ');
  for (const count of [256, 257, 600]) {
    assert.deepEqual(kept(mocks(count, 'D')), ['s:C.run', 's:C.stop'], String(count));
    assert.deepEqual(kept(`${mocks(count, 'C')} || ${native}`), ['s:C.stop'], String(count));
    assert.deepEqual(kept(`${native} || ${mocks(count, 'C')}`), ['s:C.stop'], String(count));
  }
  // 어디서 왔는지 모르는 지역 이름이 상한을 넘으면 여전히 보수적으로 뺀다.
  assert.deepEqual(kept(Array.from({ length: 257 }, (_, index) => `m${index}.D`).join(' || ')), ['s:C.stop']);
});

test('import하거나 선언 없이 대입한 require는 react-native 모듈의 증거가 아니다', () => {
  const swift = (source: string) => retained(source, 'A', ['run']);
  assert.deepEqual(swift(`const RN = require('react-native'); ${run}`), ['s:A.run']);
  for (const loader of [`import require from './shim';`, `import { load as require } from './shim';`, `import * as require from './shim';`,
    'require = mock;', 'function install() { require = mock; }', '({ require } = mocks);', '[require] = mocks;', 'require ||= mock;']) {
    for (const use of [`const RN = require('react-native'); ${run}`, `${run} var RN = require('react-native');`,
      `require('react-native').NativeModules.A.run();`, `const { NativeModules } = require('react-native'); NativeModules.A.run();`,
      `const RN = _interopRequireWildcard(require('react-native')); ${run}`]) {
      const source = `${loader} ${use}`;
      assert.deepEqual(staticFacts(source), [], source);
      assert.deepEqual(swift(source), [], source);
      assert.ok(gaps(source).length > 0, source);
    }
  }
  assert.deepEqual(staticFacts(`const RN = require('react-native'); ${run} require = mock;`), []);
  // 자기 범위의 require에 대입한 것은 로더를 바꾸지 않는다.
  assert.deepEqual(staticFacts(`const RN = require('react-native'); ${run} function f(require) { require = mock; }`), attributed);
  assert.deepEqual(staticFacts(`const RN = require('react-native'); ${run} require.cache = {};`), attributed);
});

test('모듈의 증거가 아닌 require에서 꺼낸 브리지 API로 네이티브 모듈을 귀속하지 않는다', () => {
  const uses = [
    `const { TurboModuleRegistry } = require('react-native'); TurboModuleRegistry.get('A').run();`,
    `const { TurboModuleRegistry } = require('react-native'); const M = TurboModuleRegistry.getEnforcing('A'); M.run();`,
    `const TurboModuleRegistry = require('react-native').TurboModuleRegistry; TurboModuleRegistry.get('A').run();`,
    `const RN = require('react-native'); const { TurboModuleRegistry } = RN; TurboModuleRegistry.get('A').run();`,
    `const RN = require('react-native'); const TurboModuleRegistry = RN.TurboModuleRegistry; TurboModuleRegistry.get('A').run();`,
    `const { requireNativeModule } = require('expo-modules-core'); requireNativeModule('A').run();`,
    `const { requireOptionalNativeModule } = require('expo'); const M = requireOptionalNativeModule('A'); M?.run();`,
    `let requireNativeModule; requireNativeModule = require('expo').requireNativeModule; requireNativeModule('A').run();`,
    `let requireNativeModule; ({ requireNativeModule } = require('expo')); requireNativeModule('A').run();`,
    `const RN = require('react-native'); const TurboModuleRegistry = RN['TurboModuleRegistry']; TurboModuleRegistry.get('A').run();`,
    `const { TurboModuleRegistry } = (require('react-native')); TurboModuleRegistry.get('A').run();`,
    `const { TurboModuleRegistry } = ((require('react-native') as any)); TurboModuleRegistry.get('A').run();`,
    `const TurboModuleRegistry = (require('react-native'))['TurboModuleRegistry']; TurboModuleRegistry.get('A').run();`,
    `const RN = (require('react-native')); const Same = RN; const { TurboModuleRegistry } = Same!; TurboModuleRegistry.get('A').run();`,
    `const RN = _interopRequireWildcard(require('react-native')); const { TurboModuleRegistry } = RN; TurboModuleRegistry.get('A').run();`,
    `let requireNativeModule; ({ requireNativeModule = fallback } = require('expo-modules-core')); requireNativeModule('A').run();`,
    `let TurboModuleRegistry; ({ TurboModuleRegistry = fallback } = require('react-native')); TurboModuleRegistry.get('A').run();`,
    `let requireNativeModule; ({ requireNativeModule: requireNativeModule = fallback } = require('expo')); requireNativeModule('A').run();`,
    `let requireNativeModule; ({ requireNativeModule = require('expo').requireNativeModule } = {}); requireNativeModule('A').run();`,
    `const { requireNativeModule = require('expo').requireNativeModule } = {}; requireNativeModule('A').run();`,
    `const { TurboModuleRegistry = fallback } = require('react-native'); TurboModuleRegistry.get('A').run();`,
    ...['as', 'satisfies'].flatMap((keyword) => [`Core ${keyword} Record<string, any>`, `(Core ${keyword} Record<string, any>)`].flatMap((source) => [
      `const Core = require('expo'); const { requireNativeModule = fallback } = ${source}; requireNativeModule('A').run();`,
      `const Core = require('react-native'); const { TurboModuleRegistry } = ${source}; TurboModuleRegistry.get('A').run();`])),
    `const Core = require('expo'); const ok = range.from < low, { requireNativeModule = fallback } = range.to > (high - 1) ? Core : {}; requireNativeModule('A').run();`,
    ...['flag ? (get: () => number): number => get() : Core', 'flag ? () => make<A, B> === other : Core', 'flag ? () => make<A, B> instanceof Function : Core',
      'Core as Record<string, <T = any>(x: T) => T>', 'Core satisfies Record<string, <T = any>(x: T) => T>', 'a ? () => (x) : b ? Core : d ? y => y : {}',
      'flag ? () => make<A, B>?.() : Core', 'flag ? () => make<A, B> as Factory : Core', 'flag ? () => make<A, B>!() : Core'].map((source) =>
      `const Core = require('expo'); const { requireNativeModule = fallback } = ${source}; requireNativeModule('A').run();`),
    ...['number', 'any', 'Version'].flatMap((type) => [`Platform.Version as ${type} < 31 ? Core : {}`, `(Platform.Version as ${type}) < 31 ? Core : {}`,
      `flag ? () => make<A, B>() : Core`, `(flag ? () => make<${type}>() : Core)`].map((source) =>
      `const Core = require('expo'); const { requireNativeModule = fallback } = ${source}; requireNativeModule('A').run();`)),
    `const requireNativeModule = flag ? () => {} : require('expo').requireNativeModule; requireNativeModule('A').run();`,
    `let Core; Core = require('expo'); const requireNativeModule = Core.requireNativeModule; requireNativeModule('A').run();`,
  ];
  for (const use of uses) {
    assert.deepEqual(staticFacts(use), attributed, use);
    for (const source of [
      `require = mock; ${use}`,
      `${use} require = mock;`,
      `const require = mock; ${use}`,
      `function f(require) { ${use} }`,
      `function f() { ${use} function require() {} }`,
      `import { require } from './shim'; ${use}`,
      `import { require, type Foo as Bar } from './shim'; ${use}`,
    ]) {
      assert.deepEqual(staticFacts(source), [], source);
      assert.deepEqual(retained(source, 'A', ['run']), [], source);
      assert.ok(gaps(source).includes('unattributed-js-native-modules'), source);
    }
  }
  const view = `const { requireNativeComponent } = require('react-native'); requireNativeComponent('V');`;
  assert.deepEqual(staticFacts(view), ['component-require V']);
  assert.deepEqual(staticFacts(`require = mock; ${view}`), []);
  assert.deepEqual(staticFacts(`const { requireNativeModule } = require('expo') && mock; requireNativeModule('A').run();`), []);
  // 거부한 값은 다른 파일로 내보내도 모듈이 아니다.
  const exported = {
    'a.ts': `require = mock; const { requireNativeModule } = require('expo'); export const M = requireNativeModule('A');`,
    'b.ts': `import { M } from './a'; M.run();`,
  };
  assert.deepEqual(staticFacts(exported), []);
  // 한 함수의 가려진 require는 다른 함수의 같은 이름에 닿지 않는다. 대입으로 받았어도 그 바인딩만 거부한다.
  for (const use of uses) {
    for (const source of [`function f(require) { ${use} } function g() { ${use} }`, `function g() { ${use} } function f(require) { ${use} }`,
      `function f() { function require() {} ${use} } function g() { ${use} }`, `function g() { ${use} } function f() { if (x) { function require() {} } ${use} }`,
      `const f = () => { ${use} async function require() {} }; function g() { ${use} }`, `class K { f() { function require() {} ${use} } g() { ${use} } }`,
      `const load = function require() { ${use} }; ${use}`]) {
      assert.deepEqual(staticFacts(source), attributed, source);
      assert.deepEqual(retained(source, 'A', ['run']), ['s:A.run'], source);
      assert.ok(gaps(source).includes('unattributed-js-native-modules'), source);
    }
  }
  const parameter = `function f(require, requireNativeModule) { requireNativeModule = require('expo').requireNativeModule; requireNativeModule('B').go(); }`;
  assert.deepEqual(staticFacts(`${parameter} function g() { ${uses[5]} }`), attributed);
  // 선언 없는 이름의 대입은 그 이름을 선언하지 않은 모든 자리에 닿는다.
  assert.deepEqual(staticFacts(`function f(require) { requireNativeModule = require('expo').requireNativeModule; } requireNativeModule('A').run();`), []);
});

test('줄바꿈으로 끝난 return 뒤의 function require는 그 함수의 로더를 가리는 선언이다', () => {
  const use = `const { requireNativeModule } = require('expo-modules-core'); requireNativeModule('A').run();`;
  const nested = (between: string, keyword = 'return') => `function f(flag) { if (flag) ${keyword}${between}function require() { return mock }\n${use} }`;
  for (const between of ['\n', '\r', '\r\n', '\u2028', '\u2029', ' /*\n*/ ', ' // 끝\n', '\nasync ']) {
    for (const keyword of ['return', 'throw x', 'continue', 'break']) {
      const source = nested(between, keyword);
      assert.deepEqual(retained(source, 'A', ['run']), [], JSON.stringify(source));
      assert.deepEqual(retained(`${source} ${use}`, 'A', ['run']), ['s:A.run'], JSON.stringify(source));
    }
  }
  // 같은 줄이면 함수식이라 이름이 그 함수 안에서만 보인다.
  for (const between of [' ', ' /* 주석 */ ', ' async ', ' (\n']) {
    const source = `function f(flag) { if (flag) return${between}function require() { return mock }${between.includes('(') ? ')' : ''}\n${use} }`;
    assert.deepEqual(retained(source, 'A', ['run']), ['s:A.run'], JSON.stringify(source));
  }
});

test('인라인 타입 import는 별칭까지 건너뛰고 앞뒤 값 import를 지킨다', () => {
  const use = 'NM.A.run();';
  for (const clause of ['NativeModules as NM, type Foo as Bar', 'type Foo as Bar, NativeModules as NM', 'type as as Bar, NativeModules as NM',
    'NativeModules as NM, type as', 'NativeModules as NM, type type as Bar']) {
    assert.deepEqual(staticFacts(`import { ${clause} } from 'react-native'; ${use}`), attributed, clause);
  }
  // `type as Bar`는 이름이 type인 값의 별칭이다.
  assert.deepEqual(staticFacts({ 'a.ts': 'export const type = NativeModules.A;', 'b.ts': `import { type as Bar } from './a'; Bar.run();` }), attributed);
});

test('계산 속성과 조회 인자의 식 안에 있는 호출과 대입을 읽는다', () => {
  const held = (source: string) => retained(`const C = NativeModules.C; ${source} C.stop();`, 'C', ['run', 'stop']);
  for (const key of ['cache.default[C.run()]', 'cache.default?.[C.run()]', 'cache.foo[C.run()]', 'cache.foo?.[C.run()]()', 'cache[C.run()]', 'this.m[C.run()]',
    'cache[C.run()][other]', 'cache[other][C.run()]', 'C[C.run()]', 'C[C.run()]()', 'C?.[C.run()]()', 'NativeModules[C.run()].go()', 'NativeModules[C.run()][other]()',
    'NativeModules.D?.[C.run()]()', 'NativeModules.D?.[C.run()]', 'requireNativeModule(C.run()).go()', 'TurboModuleRegistry.get(C.run())?.go()', 'requireNativeComponent(C.run())']) {
    assert.deepEqual(held(`const v = ${key};`), ['s:C.run', 's:C.stop'], key);
  }
  for (const key of ['cache.default[C.run = mock]', 'cache.default?.[C.run = mock]', 'C[C.run = mock]', 'NativeModules[C.run = mock]']) {
    assert.deepEqual(held(`const v = ${key}; C.run();`), ['s:C.stop'], key);
  }
  // 키 안의 호출을 읽어도 바깥 동적 호출은 한 번만 센다.
  const { facts, limitations } = extract('const C = NativeModules.C; C[C.run()]();');
  assert.deepEqual(facts.map(({ kind, method, dynamic }) => [kind, method, dynamic]), [
    ['module-import', undefined, false], ['method-invoke', 'C.run()', true], ['method-invoke', 'run', false]]);
  assert.ok(limitations.some((limitation) => limitation.startsWith('dynamic-method-names: 1 ')));
});

test('문맥 키워드인 이름은 선언·대입·타입 어디서나 다른 이름과 같다', () => {
  const held = (source: string) => retained(`const C = NativeModules.C; ${source} C.stop();`, 'C', ['run', 'stop']);
  const patched = ['let X; X = C; X.run = mock;', 'let X: any; X = C; X.run = mock;', 'let X: any\nX = C; X.run = mock;', 'let X\nX = C; X.run = mock;', 'let X!: any; X = C; X.run = mock;',
    'const X = C; X.run = mock;', 'let a, X, b; X = C; X.run = mock;', 'var X; let a\nX = C; X.run = mock;', 'var X; let a: any\nX = C; X.run = mock;', 'let X; (X) = C; X.run = mock;',
    'const r = X / 2, L = C, q = 1 / 2; L.run = mock;',
    'type X<T, U> = T; const L = C as X<any, number>; L.run = mock;', 'type X<T, U> = T; const L = C satisfies X<any, number>; L.run = mock;', 'const L = C as X; L.run = mock;',
    'const L = C as Box<X<A, B>, D>; L.run = mock;', 'const L = C as A | X<B, D>; L.run = mock;', 'const L = flag ? (): X<A, B> => 1 : C; L.run = mock;', 'const L: X<A, B> = C; L.run = mock;'];
  const untouched = ['const X = C; function f() { let X; X = { run() {} }; X.run = mock; } f();', 'const X = C; function f() { let X\nX = {}; X.run = mock; } f();',
    'const X = C; function f() { let a, X: any; X = {}; X.run = mock; } f();', 'const X = C; for (const X of mocks) { X.run = mock; }', 'const X = C; for (let X in mocks) { X.run = mock; }',
    'const X = C; function f(X) { X.run = mock; }', 'let X = C; X = {}; X.run = mock;'];
  const names = ['value', 'get', 'set', 'from', 'of', 'async', 'as', 'type', 'module', 'namespace', 'global', 'require', 'satisfies', 'is', 'declare', 'abstract'];
  for (const name of names) {
    for (const [sources, expected] of [[patched, ['s:C.stop']], [untouched, ['s:C.run', 's:C.stop']]] as const) {
      for (const source of sources) {
        // 이름이 재대입된 별칭은 어느 값에 썼는지 정하지 못해 보수적으로 귀속하지 않는다.
        const reassigned = source.startsWith('let X = C; X = {}');
        const named = source.replace(/\bX\b/g, name);
        assert.deepEqual(held(`${named} C.run();`), reassigned ? held(`${source} C.run();`) : expected, named);
      }
    }
  }
});

test('점으로 시작하는 소수 앞의 `>`는 비교다', () => {
  for (const high of ['.5', '0.5', '.25e3', '.1_0E-2']) {
    const source = `let M = NativeModules.C; const flags = [lo < (M = fake), hi > ${high}]; M.run();`;
    assert.deepEqual(retained(source, 'C', ['run']), [], source);
  }
  // 멤버 접근이 이어지면 타입 인수다.
  assert.deepEqual(retained('const C = NativeModules.C; const L = flag ? make<A, B>.x : C; L.run = mock; C.run();', 'C', ['run']), []);
});

test('가려진 require의 호출은 별칭 추적 상한을 쓰지 않는다', () => {
  const chain = Array.from({ length: 257 }, (_, index) => `require('./m${index}')`).join(' || ');
  const native = Array.from({ length: 257 }, () => `require('react-native').NativeModules.C`).join(' || ');
  for (const value of [chain, native, `${chain} || ${native}`]) {
    for (const scope of [`function f(require) { const F = ${value}; F.run = mock; }`, `function f() { const F = ${value}; F.run = mock; function require() {} }`]) {
      assert.deepEqual(retained(`const C = NativeModules.C; ${scope} C.run();`, 'C', ['run']), ['s:C.run'], scope.slice(0, 60));
    }
  }
});

/** 네이티브 모듈 C를 가리키는 이름을 둔 소스에서 살아 있다고 보는 네이티브 메서드다. */
const heldMethods = (source: string): string[] => retained(`let C = NativeModules.C; ${source} C.stop();`, 'C', ['run', 'stop']);
/** 문맥 키워드이거나 타입 연산자이지만 이름으로도 쓸 수 있는 낱말이다. */
const contextualNames = ['value', 'get', 'set', 'from', 'of', 'async', 'as', 'type', 'module', 'satisfies', 'is', 'declare', 'readonly', 'infer', 'asserts', 'require'];

test('호출 순회가 읽는 조회 인자·계산 키·기본값 안의 선언과 재대입을 바인딩 순회도 읽는다', () => {
  const shadowed = '(() => { const C = { run() {} }; return C.run(); })()';
  for (const source of [`const D = NativeModules[${shadowed}];`, `const D = requireNativeModule(${shadowed});`, `const D = TurboModuleRegistry.get(${shadowed});`,
    `export const D = NativeModules[${shadowed}];`, `export default NativeModules[${shadowed}];`, `module.exports = NativeModules[${shadowed}];`, `exports.D = NativeModules[${shadowed}];`,
    `const D = NativeModules[(() => { const E = NativeModules[${shadowed}]; return E; })()];`, `const { a = ${shadowed} } = o;`, `const { [${shadowed}]: a } = o;`, `const { a: { b } = { b: ${shadowed} } } = o;`,
    `const [a = ${shadowed}, b = ${shadowed}] = o, D = ${shadowed};`]) {
    assert.deepEqual(heldMethods(source), ['s:C.stop'], source);
  }
  for (const source of ['const D = requireNativeModule((C = fake, C.run()));', 'export const D = requireNativeModule((C = fake, C.run()));', 'export default requireNativeModule((C = fake, C.run()));',
    'module.exports = requireNativeModule((C = fake, C.run()));', 'const D = requireNativeModule(`${C = fake}`); C.run();', "const D = requireNativeModule('x', (C = fake)); C.run();"]) {
    assert.deepEqual(heldMethods(source), [], source);
  }
  // 안쪽에서 가리지 않은 호출은 그대로 네이티브 호출이다.
  for (const source of ['const D = NativeModules[(() => { const E = 1; return C.run(); })()];', 'const { a = (() => { const E = 1; return C.run(); })() } = o;']) {
    assert.deepEqual(heldMethods(source), ['s:C.run', 's:C.stop'], source);
  }
});

test('클래스 필드·타입 별칭·타입 매개변수의 이름은 바깥 변수의 대입이 아니다', () => {
  for (const name of contextualNames) {
    for (const declared of ['class K { X = C }', 'class K { X = C; }', 'class K { static X = C }', 'class K { a = 1\nX = C }', 'class K { a = X\nb = C }', 'class K { m() {} X = C }', 'class K { @dec() X = C }',
      'class K extends mixin({ a: 1 }) { X = C }', 'const K = class { X = C };', 'type X = C;', 'type X<T> = C;', 'export type X = C;', 'class K<T, X = C> {}', 'enum E { X = C }']) {
      const source = `${declared.replace(/\bX\b/g, name)} const ${name} = { run() {} }; ${name}.run = mock; C.run();`;
      assert.deepEqual(heldMethods(source), ['s:C.run', 's:C.stop'], source);
    }
  }
  for (const source of ['class K { [C] = 1 }', 'class K { C: number = 1 }', 'class K { a: C = 1 }', 'class K { a = 1\n[C.stop] = 2 }', 'class K<C = 1> {}']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
  // 필드 초기값·메서드·정적 블록 안의 대입은 대입이다.
  for (const source of ['class K { a = (C = fake) }', 'class K { a = C = fake }', 'class K { a = 1; b = C = fake }', 'class K { a = b ? c : C = fake }', 'class K { m() { C = fake } }', 'class K { static { C = fake } }',
    'class K { a = () => { C = fake } }', 'class K { a = x\n+ (C = fake) }', 'const o = { class() { C = fake } };']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
  }
});

test('괄호·non-null·단언으로 감싼 대상의 재대입을 읽는다', () => {
  for (const source of ['for (C! of mocks) {}', 'for ((C) of mocks) {}', 'for ((C as any) of mocks) {}', '(C as any) = fake;', '(C!) = fake;', '((C)) = fake;', '(C satisfies any)++;', '++(C);', 'if (a) (C) = fake;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
  }
  assert.deepEqual(heldMethods('let L; (L as any) = C; L.run = mock; C.run();'), ['s:C.stop']);
  assert.deepEqual(heldMethods('f(C)\nx = 1; C.run();'), ['s:C.run', 's:C.stop']);
});

test('문맥 키워드인 이름에서도 문장·타입·멤버 접근의 경계가 같다', () => {
  for (const name of contextualNames) {
    const named = (source: string) => source.replace(/\bX\b/g, name);
    for (const source of ['const X = C\nX.run = mock;', 'type X = any; let t: X\nconst L = C; L.run = mock;', 'type X = any; let t = v as X\nconst L = C; L.run = mock;', 'let t = X\nconst L = C; L.run = mock;',
      'const X = C; const L = X as X; L.run = mock;', 'const X = C; (X as any).run = mock;',
      ...['number extends X ? any : never', 'X extends X ? X : X', 'A extends B ? X : X'].flatMap((type) => ['as', 'satisfies'].flatMap((keyword) => [
        `const L = C ${keyword} Box<${type}, string>; L.run = mock;`, `const L = C ${keyword} ${type}; L.run = mock;`])),
      'const L = flag ? (): A extends X ? B : D => 1 : C; L.run = mock;', 'const L = v as X ? C : {}; L.run = mock;', 'const L = v as X === w ? C : {}; L.run = mock;']) {
      assert.deepEqual(heldMethods(`${named(source)} C.run();`), ['s:C.stop'], named(source));
    }
    // `이름[C.run] = mock`은 계산 이름의 속성을 쓴다. C를 바꾸지 않는다.
    for (const source of ['const X: any = {}; X[C.run] = mock;', 'const X: any = {}; X[C] = mock;', 'const X: any = {}; X\n[C.run] = mock;']) {
      assert.deepEqual(heldMethods(`${named(source)} C.run();`), ['s:C.run', 's:C.stop'], named(source));
    }
  }
  for (const source of ['for (x of [C] = mocks) {}', 'for (const x of [C] = mocks) {}']) assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
  // 여러 줄 템플릿은 끝난 줄에서 단언이 이어진다.
  assert.deepEqual(heldMethods('const a = `x\ny` as any, L = C; L.run = mock; C.run();'), ['s:C.stop']);
});

test('for 머리의 of 뒤에서만 정규식이 시작된다', () => {
  for (const target of ['x!', 'x', '(x)', '[x]', '{ x }', 'x.y', 'x[0]', 'of', 'get', 'const x', 'const of', 'let of', 'const { x }']) {
    assert.deepEqual(heldMethods(`for (${target} of /C.run()/.source) {}`), ['s:C.stop'], target);
  }
  for (const source of ['const y = of /C.run()/ 2;', 'for (let i = of /C.run()/ 2;;) {}', 'for (; of /C.run()/ 2;) {}', 'for (let of = 1; of /C.run()/ 2;) {}', 'for (const x of of /C.run()/ 2) {}', 'f(x!, of /C.run()/ 2);']) {
    assert.deepEqual(heldMethods(source), ['s:C.run', 's:C.stop'], source);
  }
});

test('괄호 안에 값 식이 있는 `<…>`는 타입 인수가 아니다', () => {
  for (const value of ['((C = fake), 0)', '(x, (C = fake))', '[C = fake][0]', 'f(C = fake)', 'f(() => { C = fake })', '(`${C = fake}`)', '((C) = fake)', '(C++)', '(([C] = mocks), 0)', '(C &&= fake)', '(a < b, C = fake)']) {
    for (const high of ['(.5)', '(5)', '(x)']) {
      const source = `const flags = [lo < ${value}, hi > ${high}]; C.run();`;
      assert.deepEqual(heldMethods(source), [], source);
    }
  }
  for (const type of ['(a: A, b: B) => R', '{ f(a: A, b: B): R }', '{ f(a: A, b: B); g: 1 }', 'new (a: A, b: B) => R', '{ f<T = any>(x: T): T }', '(x: <T = any>(y: T) => T) => R', '[a: A, b?: B]', '{ -readonly [K in T]+?: B }', '(A | B)', '-1', 'typeof import("x")']) {
    assert.deepEqual(heldMethods(`const L = flag ? make<${type}, Q>() : C; L.run = mock; C.run();`), ['s:C.stop'], type);
  }
  // 반환 타입과 단언의 타입 인수 안에 있는 쉼표는 선언자를 나누지 않는다.
  for (const source of ['const f = (): Map<A, B> => (C = fake);', 'const f = function (): Map<A, B> { C = fake; };', 'const f = function (): Map<A, B>[] { C = fake; };', 'const f = v as Map<A, B> > (0, (C = fake));']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
  }
  assert.deepEqual(heldMethods('const L = a < function (): A { return x; } ? C : {}; L.run = mock; C.run();'), ['s:C.stop']);
});

test('동적 이름의 원문은 서로게이트 쌍의 가운데에서 잘리지 않는다', () => {
  for (let length = 190; length <= 200; length++) {
    const { facts } = extract(`const C = NativeModules.C; cache[C['${'a'.repeat(length)}😀more' + s]()]; C.stop();`);
    const method = facts.find(({ dynamic }) => dynamic)?.method ?? '';
    assert.ok(method.endsWith('...') && method.length <= 200 && method.isWellFormed(), `${length}: ${method}`);
  }
});

/** 소스를 스캔하며 토큰을 읽은 수다. */
function tokenReads(source: string): number {
  let count = 0;
  scanJsSource(source, (text) => new Proxy(tokenizeJsSource(text), {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) count++;
      return Reflect.get(target, key, receiver) as unknown;
    },
  }));
  return count;
}

test('닫히지 않은 계산 키·조회 인자와 for 머리의 of가 겹겹이 있어도 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  // 실행 시간은 기계마다 달라 토큰을 읽은 수의 증가율로 본다. 입력이 네 배면 이차 시간은 열여섯 배를 읽는다.
  const inputs = [
    ...['cache[', 'C[', 'C?.[', 'NativeModules[', 'requireNativeModule('].map((open) => (size: number) => `const v = ${open.repeat(size)}x;`),
    (size: number) => `const of = 1; for (let i = ${'of as number + '.repeat(size)}0; false;) {}`,
  ];
  for (const input of inputs) {
    const [small, large] = [2_000, 8_000].map((size) => tokenReads(`const C = NativeModules.C; ${input(size)}`)) as [number, number];
    assert.ok(large < small * 6, `${input(1)}: ${small} -> ${large}`);
  }
});

test('계산 속성의 쉼표 연산자는 첫 식을 이름으로 확정하지 않는다', () => {
  const source = `NativeModules['A', 'B'].run(); const C = NativeModules.A; C['x', 'y']();`;
  assert.deepEqual(staticFacts(source), ['module-import A']);
  assert.deepEqual(extract(source).facts.filter(({ dynamic }) => dynamic).map(({ channel, method }) => [channel, method]), [
    ["'A', 'B'", undefined], ["'A', 'B'", 'run'], ['A', "'x', 'y'"]]);
  assert.deepEqual(staticFacts(`requireNativeModule('A', options).run();`), attributed);
});

test('비ASCII 식별자를 한 이름으로 읽는다', () => {
  assert.deepEqual(staticFacts('가NativeModules.Camera.open(); NativeModules가.Camera.open(); 𠮷NativeModules.Camera.open();'), []);
  assert.deepEqual(staticFacts('NativeModules.Camera한글.open();'), ['module-import Camera한글', 'method-invoke Camera한글.open']);
  assert.deepEqual(staticFacts('const 카메라 = NativeModules.A; 카메라.run();'), attributed);
  assert.deepEqual(staticFacts('Native\\u004dodules.A.run();'), attributed);
  assert.deepEqual(staticFacts('const C = NativeModules.A; \\u0043 = mock; C.run();'), ['module-import A']);
  const [held, dot] = tokenizeJsSource('Native\\u{zz}Modules.A');
  assert.equal(held?.kind, 'other');
  assert.equal(dot?.kind, 'punct');
  assert.deepEqual(tokenizeJsSource('a\\u0020b').map(({ kind }) => kind), ['other']);
});

test('모든 ECMAScript 줄 끝이 줄 주석과 위치를 나눈다', () => {
  for (const [name, terminator] of [['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n'], ['LS', '\u2028'], ['PS', '\u2029']] as const) {
    const [fact] = extract(`// note${terminator}  NativeModules.Camera.open();`).facts;
    assert.deepEqual([fact?.channel, fact?.location?.line, fact?.location?.column], ['Camera', 2, 17], name);
  }
  assert.deepEqual(staticFacts('\ufeffNativeModules\u00a0.A.run();'), attributed);
  assert.deepEqual(staticFacts("NativeModules['Cam\\\r\nera'].open();"), ['module-import Camera', 'method-invoke Camera.open']);
  assert.deepEqual(staticFacts('const s = `${x // } `\u2028}`; NativeModules.A.run();'), attributed);
});

test('별칭이 아주 많은 바인딩의 쓰기는 어느 모듈인지 정하지 않고 그 메서드를 귀속하지 않는다', () => {
  const count = 5_000;
  const lines = Array.from({ length: count }, (_, index) => `L = a${index}; L.m${index} = mock;`).join('\n');
  assert.deepEqual(staticFacts(`const C = NativeModules.C; let L = C;\n${lines}\nC.m1(); C.stop();`), ['module-import C', 'method-invoke C.stop']);
});

test('미해석 import의 호출 수는 import 수와 호출 수의 곱으로 늘지 않는다', () => {
  const count = 20_000;
  const names = Array.from({ length: count }, (_, index) => `n${index}`);
  const document = extract(`import { ${names.join(', ')} } from 'pkg';\n${names.map((name) => `${name}.go();`).join('\n')}`);
  assert.ok(document.limitations.some((limitation) => limitation.startsWith(`unattributed-js-package-calls: ${count} `)));
});

test('구조 분해 패턴의 이름은 기본값 본문의 별칭보다 먼저 바깥 이름을 가린다', () => {
  for (const pattern of ['{ C, x = ((): void => { const L = C; L.run(); })() }', '{ x = () => { const L = C; L.run(); }, C }',
    '[C, x = () => { const L = C; L.run(); }]', '{ a: { C }, [(() => { const L = C; L.run(); })()]: x }']) {
    assert.deepEqual(heldMethods(`{ const ${pattern} = source; }`), ['s:C.stop'], pattern);
  }
  assert.deepEqual(heldMethods('for (const { C, x = () => { const L = C; L.run(); } } of xs) {}'), ['s:C.stop']);
  assert.deepEqual(heldMethods('{ const { x = () => { const L = C; L.run(); } } = source; }'), ['s:C.run', 's:C.stop']);
  // 앞선 기본값의 대입은 뒤 본문의 별칭에도 닿는다. 패턴이 선언한 이름의 대입은 바깥에 닿지 않는다.
  assert.deepEqual(heldMethods('{ const { a = (C = fake), x = () => { const L = C; L.run(); } } = source; }'), []);
  assert.deepEqual(heldMethods('{ const { C, a = (C = 1) } = source; } const L = C; L.run();'), ['s:C.run', 's:C.stop']);
  assert.deepEqual(staticFacts("import { NativeModules } from 'react-native';\nconst { C, x = () => { const L = C; L.run(); } } = NativeModules;")
    .filter((fact) => fact.startsWith('method')), ['method-invoke C.run']);
});

test('곱셈 뒤의 비교는 제너레이터의 타입 매개변수가 아니다', () => {
  for (const source of ['const pair = [2 * n < lo, C = fake];', 'f(2 * n < lo, C = fake);', 'const pair = [2 * n < lo, C = fake > (1)];',
    'x = { a: 2 * n < lo, b: C = fake };']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
  }
  for (const source of ['function* g<C = 1>() {}', 'const o = { *g<C = 1>() {}, async *h<T, C = 1>() {} };',
    'class A { *g<C = 1>() {} static async *h<C = Map<string, any>>() {} }', 'type T<A, C = 1> = A;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
});

test('논리 부정 뒤의 as·satisfies는 이름이고, non-null 뒤에서만 단언이다', () => {
  for (const name of ['as', 'satisfies']) {
    for (const source of [`const y = !${name}(C = fake);`, `const y = !!${name}(C = fake);`, `if (a) !${name}(C = fake);`,
      `for (const x of !${name}(C = fake)) {}`, `return !${name}(C = fake);`]) {
      assert.deepEqual(heldMethods(`const ${name} = (x: unknown) => !!x; ${source} C.run();`), [], source);
    }
    for (const value of ['x!', 'x!!', 'f()!', 'x[0]!', 'get!']) {
      assert.deepEqual(heldMethods(`const y = ${value} ${name} Box<C>; C.run();`), ['s:C.run', 's:C.stop'], value);
    }
  }
});

test('for 머리의 of는 반복 대상 전체 뒤에서만 구분자다', () => {
  for (const head of ['let i = +!of / C.run() / 2; i; i--', 'let i = x as of / C.run() / 2; i; i--', 'i = !of / C.run() / 2; i; i--',
    'let i = 0; i < of / C.run() / 2; i++']) {
    assert.deepEqual(heldMethods(`const of = 1; for (${head}) {}`), ['s:C.run', 's:C.stop'], head);
  }
  for (const target of ['x as Box<string>', 'x as Box<Box<string>>', 'x satisfies any', "x as 'a'", 'x! as { a: 1 }', '(x as any)!', 'x as Map<of, string>',
    'x as of', 'a[0]!.b!', 'const of', 'const [a, b = !c]', 'of']) {
    assert.deepEqual(heldMethods(`for (${target} of /C.run()/.source) {}`), ['s:C.stop'], target);
  }
});

test('점으로 시작하는 수도 리터럴 타입이다', () => {
  assert.deepEqual(heldMethods('C.run<.5>();'), ['s:C.run', 's:C.stop']);
  assert.deepEqual(heldMethods('const L = C as Box<any, .5>; L.run = mock; C.run();'), ['s:C.stop']);
  assert.deepEqual(heldMethods('const v = [lo < ((C = fake), 0), hi > (.5)]; C.run();'), []);
});

test('제네릭 메서드 뒤 같은 줄의 클래스 필드는 재대입이 아니다', () => {
  for (const members of ['m<T = unknown>() {} C = 1;', 'm<T extends Map<string, any> = Map<string, any>>(a = 1): void {} C = 1;', 'x: Box<any>=1; C = 1;',
    'm<C = 1>() {}', 'x: Box<T>; C: Box<T> = 1']) {
    assert.deepEqual(heldMethods(`class A { ${members} } C.run();`), ['s:C.run', 's:C.stop'], members);
  }
  for (const members of ['x = a < b; y = (C = 1)', 'm<T = unknown>() { C = 1; }', 'x: Box<any>=(C = fake);']) {
    assert.deepEqual(heldMethods(`class A { ${members} } C.run();`), [], members);
  }
  // 클래스 필드는 모듈 객체 이름도 바꾸지 않는다.
  assert.deepEqual(staticFacts("const RN = require('react-native'); class K { RN = 1 } RN.NativeModules.C.run();"), ['module-import C', 'method-invoke C.run']);
});

test('대입·반복문 대상의 non-null·단언·괄호는 모두 벗긴다', () => {
  const targets = (value: string) => [`${value}!`, `(${value}! as any)`, `((${value} as any)! satisfies any)`, `(((${value})!) as Box<any>)`];
  for (const target of targets('C')) {
    for (const source of [`${target} = fake;`, `for (${target} of [fake]) {}`, `for (${target} in fake) {}`, `[${target}] = [fake];`, `({ a: ${target} } = fake);`]) {
      assert.deepEqual(heldMethods(`${source} C.run();`), [], source);
    }
  }
  for (const target of targets('C.run')) {
    for (const source of [`${target} = fake;`, `for (${target} of [fake]) {}`, `[${target}] = [fake];`]) {
      assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.stop'], source);
    }
  }
  assert.deepEqual(heldMethods('for (C as any of [fake]) {} C.run();'), []);
  assert.deepEqual(heldMethods('for (C! as Box<any> in fake) {} C.run();'), []);
  assert.deepEqual(heldMethods('for (C.run as any of [fake]) {} C.run();'), ['s:C.stop']);
  assert.deepEqual(heldMethods('let L; (L! as any) = C; L.run = mock; C.run();'), ['s:C.stop']);
  // 값으로 읽는 단언은 대입이 아니다.
  assert.deepEqual(heldMethods('f([C.x as any], { a: C.y as any }); C.run();'), ['s:C.run', 's:C.stop']);
});

test('for 머리의 of는 제네릭 호출·한정 이름 뒤에서 구분자이고, 짝 없는 `>` 뒤에서는 이름이다', () => {
  for (const target of ['box<string, number>().x', 'box<Map<A, B>, C>()!.x', 'x as typeof item.is', 'x as typeof item.as', 'x as ns.satisfies', '<any>x',
    'x as A extends B ? C : D', 'x as A extends B ? C : is']) {
    assert.deepEqual(heldMethods(`for (${target} of /C.run()/.source) {}`), ['s:C.stop'], target);
  }
  for (const head of ['n as number > of / C.run() / 2; false;', 'n as number >> of / C.run() / 2; false;', 'n as number < m, k > of / C.run() / 2; false;',
    'n > of / C.run() / 2; false;', 'a < b, c > of / C.run() / 2; false;', 'x as any in of / C.run() / 2']) {
    assert.deepEqual(heldMethods(`const of = 2, n = 1; for (${head}) {}`), ['s:C.run', 's:C.stop'], head);
  }
});

test('비교 두 개 사이의 삼항과 이항 뺄셈은 타입 인수가 아니다', () => {
  for (const source of ['const n = 3; const ok = C.run < .5 ? false : n > (1);', '[C.run < .5 - .25, n > (0)];', '[C.run < (a ? .5 : b), n > (0)];', '[C.run < [a - b], n > (0)];']) {
    assert.deepEqual(heldMethods(source), ['s:C.stop'], source);
  }
  for (const types of ['.5', '-.5', 'A extends B ? .5 : -1', '{ a?: T; -readonly [K in T]-?: X; b?(): Y }, [A?], (x?: T) => void']) {
    assert.deepEqual(heldMethods(`C.run<${types}>(1);`), ['s:C.run', 's:C.stop'], types);
  }
});

test('객체 패턴의 계산 키는 읽기만 하고, 그 안의 대입과 `:` 뒤 대상만 쓴다', () => {
  assert.deepEqual(heldMethods("const KEY = 'run'; let v, x; ({ a: v, [(KEY)]: x } = { a: 0, run: 1 }); C[KEY]();"), ['s:C.run', 's:C.stop']);
  for (const key of ['(C as any)', 'C.run', '(C.run)']) assert.deepEqual(heldMethods(`({ a: v, [${key}]: x } = o); C.run();`), ['s:C.run', 's:C.stop'], key);
  assert.deepEqual(heldMethods('({ a: v, [(C = fake)]: x } = o); C.run();'), []);
  assert.deepEqual(heldMethods('({ a: v, [(C.run = mock)]: x } = o); C.run();'), ['s:C.stop']);
  assert.deepEqual(heldMethods('({ a: v, [k]: (C as any) } = o); C.run();'), []);
});

test('괄호 식의 값이 될 수 있는 객체에 쓴 메서드는 네이티브 호출이 아니다', () => {
  for (const receiver of ['C as any || {}', 'C as any ?? {}', 'C || {}', '(C as any || {})! as any', 'flag ? C : {}', '0, C as any', 'x && C']) {
    for (const source of [`(${receiver}).run = mock;`, `(${receiver})['run'] = mock;`, `[(${receiver}).run] = [mock];`, `if (a) {} (${receiver}).run = mock;`]) {
      assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.stop'], source);
    }
  }
  for (const source of ['(C && x).run = mock;', '(C, x).run = mock;', '(C ? x : y).run = mock;', 'f(C, 1).run = mock;', 'if (a || C) [x] = y;', 'const r = (C as any || {}).run;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
  assert.deepEqual(heldMethods('(NativeModules as any || {}).C.run = mock; C.run();'), ['s:C.stop']);
});

test('구조 분해의 기본값과 계산 키는 원문 순서대로 읽는다', () => {
  const held = (pattern: string) => retained(`let C = NativeModules.C; const ${pattern} = source;`, 'C', ['run', 'stop']);
  const call = (method: string) => `((): void => { const L = C; L.${method}(); })()`;
  assert.deepEqual(held(`{ x = ${call('run')}, y = (C = fake) }`), ['s:C.run']);
  assert.deepEqual(held(`{ x = ${call('run')}, y = (C = fake), z = ${call('stop')} }`), ['s:C.run']);
  assert.deepEqual(held(`[x = ${call('run')}, [y = (C = fake)], z = ${call('stop')}]`), ['s:C.run']);
  assert.deepEqual(held(`{ [${call('run')}]: x, [(C = fake)]: y, [${call('stop')}]: z }`), ['s:C.run']);
  assert.deepEqual(held(`{ y = (C = fake), x = ${call('run')} }`), []);
  assert.deepEqual(held(`{ C, x = ${call('run')}, y = (C = fake) }`), []);
});

test('이어진 조건 타입 단언과 패턴 기본값의 반복은 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  const inputs = [
    (size: number) => `const x = 1; (x${' as any extends any ? any : T'.repeat(size)});`,
    (size: number) => `[x${' as any extends any extends any ? any : T'.repeat(size)}];`,
    (size: number) => '{ const { x = ((): void => { const L = C; L.run(); })(), y = (C = fake) } = {}; } '.repeat(size),
    (size: number) => `${'(a || '.repeat(size)}C${').x'.repeat(size)} = 1;`,
  ];
  for (const input of inputs) {
    const [small, large] = [128, 512].map((size) => tokenReads(`const C = NativeModules.C; ${input(size)}`)) as [number, number];
    assert.ok(large < small * 5, `${input(1)}: ${small} -> ${large}`);
  }
});

test('for 머리의 삼항·숫자 뒤의 비교는 타입 인수가 아니고, typeof 뒤의 이름은 타입 인수를 받는다', () => {
  for (const head of ['3<1 ? 0 : 3>of/C.run()/2;false;', 'a<1 ? 0 : 3>of/C.run()/2;false;', 'a<b ? c : d>of/C.run()/2;false;', 'n as number ? 0 : 3>of/C.run()/2;false;', 'n as 3 < b, c > of / C.run()/2;false;']) {
    assert.deepEqual(heldMethods(`const of = 2; for(${head}){}`), ['s:C.run', 's:C.stop'], head);
  }
  for (const head of ['x as typeof number<string> of /C.run()/.source as any', 'x as typeof any.b<string> of /C.run()/.source as any', 'x as A<B extends C ? D : E> of /C.run()/.source as any',
    'box<A extends B ? D : E>().x of /C.run()/.source as any', 'x as A extends B ? C extends D ? E : F : G of /C.run()/.source as any']) {
    assert.deepEqual(heldMethods(`function number<T>(){} let x: any; for(${head}){}`), ['s:C.stop'], head);
  }
  assert.deepEqual(heldMethods('const L = C as typeof number<string>; L.run = mock; C.run();'), ['s:C.stop']);
});

test('부호 있는 지수는 수 하나라 리터럴 타입 인수가 된다', () => {
  for (const literal of ['1e-3', '1e+3', '1E-3', '1.25e-3', '1_000e-3', '1.e-3', '.5e-3']) {
    assert.deepEqual(heldMethods(`C.run<${literal}>();`), ['s:C.run', 's:C.stop'], literal);
    assert.deepEqual(heldMethods(`type Box<T, N> = T; const L = C as Box<any, ${literal}>; L.run = mock; C.run();`), ['s:C.stop'], literal);
  }
  assert.deepEqual(heldMethods('const x = 0x1e-C.run();'), ['s:C.run', 's:C.stop']);
});

test('호출 인자 목록은 쓰기의 수신 객체가 될 괄호 식이 아니다', () => {
  for (const source of ['const r = function(x) { return { run: mock } }(C).run = mock;', 'const r = function(x) { return { run: mock } }(0, C).run = mock;', 'const r = async function* g(x) {}(C || a).run = mock;',
    'const r = new class A { run = 1; constructor(x) {} }(C).run = mock;', 'const f = (...xs: unknown[]) => ({ run: mock }); f!(0, C).run = mock;', 'f!!(C).run = mock;', 'f<T>(0, C).run = mock;',
    '(f as F)(0, C).run = mock;', 'a[0]!(0, C).run = mock;', '((C || a).x++ || a).run = mock;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
  // 선언의 본문·제어문 머리 뒤의 괄호는 새 문장의 묶음 식이다.
  for (const source of ['function f() {}\n(C || {}).run = mock;', 'class A {}\n(C || {}).run = mock;', 'if (a) (C || {}).run = mock;', 'if (a) {} else (C || {}).run = mock;', 'const g = () => {}\n(C || {}).run = mock;',
    'switch (a) { case 1: function f() {}\n(C || {}).run = mock; }', '((b || c).x = C || a).run = mock;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.stop'], source);
  }
});

test('중첩 패턴은 바깥 기본값을 읽은 뒤에, 형제 기본값은 차례대로 읽는다', () => {
  const held = (pattern: string) => retained(`let C = NativeModules.C; const ${pattern} = {};`, 'C', ['run', 'stop']);
  const call = (method: string) => `(() => { const L = C; L.${method}() })()`;
  assert.deepEqual(held(`{ p: { x = ${call('run')} } = (C = fake) }`), []);
  assert.deepEqual(held(`[[x = ${call('run')}] = (C = fake)]`), []);
  assert.deepEqual(held(`{ x = ${call('run')}, y = (C = fake) }`), ['s:C.run']);
  assert.deepEqual(held(`{ p: { x = (C = fake) } = ${call('run')} }`), ['s:C.run']);
  assert.deepEqual(held(`{ p: { q: { x = ${call('stop')} } = (C = fake) } = ${call('run')} }`), ['s:C.run']);
  assert.deepEqual(held(`{ a = ${call('run')}, p: { x = ${call('stop')} } = (C = fake), z = ${call('stop')} }`), ['s:C.run']);
  assert.deepEqual(held(`{ p: { x = ${call('run')} } = ${call('stop')} }`), ['s:C.run', 's:C.stop']);
});

test('이름인 타입 키워드·증감이 붙은 괄호·긴 경로의 반복은 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  const inputs = [
    ...['is', 'as', 'of', 'infer', 'keyof', 'readonly'].map((name) => (size: number) => `type ${name} = any; const x = 1; (x${` as any extends any ? any : ${name}`.repeat(size)});`),
    (size: number) => `${'('.repeat(size)}C${' || a).x++'.repeat(size)};`,
    (size: number) => `${'('.repeat(size)}C${' || a).x = 1'.repeat(size)};`,
    ...['||=', '??=', '&&='].map((operator) => (size: number) => `${'('.repeat(size)}C${` || a).x ${operator} a`.repeat(size)};`),
    (size: number) => `(${'a||'.repeat(size)}a)${'.x'.repeat(size)}=1;`,
    (size: number) => '{ const { p: { x = (() => { const L = C; L.run() })() } = (C = fake) } = {}; } '.repeat(size),
  ];
  for (const input of inputs) {
    const [small, middle, large] = [128, 256, 512].map((size) => tokenReads(`const C = NativeModules.C; ${input(size)}`)) as [number, number, number];
    assert.ok(middle < small * 2.5 && large < middle * 2.5, `${input(1)}: ${small} -> ${middle} -> ${large}`);
  }
});

test('삼항 갈래의 괄호 뒤 단언은 메서드의 반환 타입이 아니다', () => {
  for (const branch of ['C as { a: any }', 'a satisfies { b: any }', 'C as A as { a: any }']) {
    assert.deepEqual(heldMethods(`const v = is ? (C.run()) : ${branch};`), ['s:C.run', 's:C.stop'], branch);
  }
  // `as`라는 이름의 타입은 반환 타입이다.
  for (const type of ['as', 'A | as', 'x is as']) assert.deepEqual(heldMethods(`const o = { run(C): ${type} { C.run(); } };`), ['s:C.stop'], type);
});

/** 스캔이 배열을 펼치거나 순회하며 꺼낸 원소 수다. 경로 복사는 토큰을 읽지 않아 `tokenReads`로 보이지 않는다. */
function iteratedElements(source: string): number {
  const original = Array.prototype[Symbol.iterator];
  let count = 0;
  Array.prototype[Symbol.iterator] = function* (this: unknown[]) {
    for (let at = 0; at < this.length; at++) {
      count++;
      yield this[at];
    }
  } as typeof original;
  try {
    scanJsSource(source);
  } finally {
    Array.prototype[Symbol.iterator] = original;
  }
  return count;
}

test('모듈의 메서드보다 긴 경로의 쓰기는 후보마다 경로를 복사하지 않는다', () => {
  const [small, large] = [128, 256].map((size) => iteratedElements(`const C = NativeModules.C; (${'a||'.repeat(size)}a)${'.x'.repeat(size)}=1;`)) as [number, number];
  assert.ok(large < small * 2.5, `${small} -> ${large}`);
  assert.deepEqual(heldMethods('(C || a).x.y.z.w.run = 1; C.run();'), ['s:C.run', 's:C.stop']);
});

test('for 머리에서 괄호·인덱스·호출로 끝난 값도 타입 인수를 받는다', () => {
  for (const target of ['(box)<string>().x', 'arr[0]<string>().x', 'create()<string>().x', 'create()<string, A<B>>()!.x', 'tag`a`<string>().x']) {
    assert.deepEqual(heldMethods(`for (${target} of /C.run()/.source) {}`), ['s:C.stop'], target);
  }
  for (const head of ['(a) < b, c > of / C.run() / 2; false;', 'arr[0] < b ? c : d > of / C.run() / 2; false;', 'x as (A) < b, c > of / C.run() / 2; false;']) {
    assert.deepEqual(heldMethods(`const of = 2; for (${head}) {}`), ['s:C.run', 's:C.stop'], head);
  }
});

test('리터럴과 this의 멤버 접근·호출은 타입 인수가 아니다', () => {
  for (const value of ['1e-3.valueOf()', '.5.toFixed()', '3..valueOf()', "'a'.length", '`a`.length', 'true.x', 'this.x', '1(x)', '1n.x', '1e3.x', 'f().x', 'f<3>(1).x', '(a as A)']) {
    assert.deepEqual(heldMethods(`const n = 3; [C.run < ${value}, n > (0)];`), ['s:C.stop'], value);
  }
  for (const type of ["{ 'a'(x: A): B; 1(x: A): B }", 'typeof this.x', "3['x']", 'ns.this.x']) {
    assert.deepEqual(heldMethods(`C.run<${type}, 3>(0);`), ['s:C.run', 's:C.stop'], type);
  }
});

test('절·라벨 뒤의 선언과 객체 키 function은 뒤의 괄호를 호출 인자로 만들지 않는다', () => {
  for (const source of ['switch (1) { default: class A {} (C || {}).run = mock; }', 'switch (1) { default: function f() {} (C || {}).run = mock; }', 'switch (1) { case 1: default: class A {} (C || {}).run = mock; }',
    'const obj = { a: 1, function: 2 }; function f() {} (C || {}).run = mock;', 'interface I { a: A, function?: B } function f() {} (C || {}).run = mock;', 'foo: function f() {} (C || {}).run = mock;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.stop'], source);
  }
  for (const source of ['const o = { default: class A {}(C).run = mock };', 'const o = { a, default: class A {}(C).run = mock };', 'const o = { case: class A {}(C).run = mock };']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
});

test('클래스 머리의 쉼표는 패턴 항목·선언자·매개변수를 나누지 않는다', () => {
  for (const head of ['class Pair<A, B>', 'class <A, B>', 'class Pair<A, B> extends Base<A, B> implements I<A, B>, J', 'class Pair implements I, J']) {
    for (const declared of [(value: string) => `const { x = ${value} } = {};`, (value: string) => `const [x = ${value}, y] = [];`, (value: string) => `const x = ${value}, y = 1;`]) {
      assert.deepEqual(heldMethods(declared(`${head} { static { const L = C; L.run(); } }`)), ['s:C.run', 's:C.stop'], declared(head));
      assert.deepEqual(heldMethods(declared(`${head} { static { const C = fake; C.run(); } }`)), ['s:C.stop'], declared(head));
    }
  }
  for (const value of ['class Pair<A, C> {}', 'box<A, C>()', '() => class Pair<A, C> {}']) {
    assert.deepEqual(heldMethods(`function f(x = ${value}) { C.run(); } const y = ${value}; C.run();`), ['s:C.run', 's:C.stop'], value);
  }
});

test('타입 연산자 뒤의 as·satisfies는 단언이 아니라 그 피연산자다', () => {
  for (const type of ['keyof as', 'keyof satisfies', 'typeof as', 'typeof satisfies', 'readonly as[]', 'unique satisfies', 'asserts as', "keyof as | 'x'"]) {
    assert.deepEqual(heldMethods(`function f(C: any): ${type} { C.run(); return 'ok'; } f({ run: mock });`), ['s:C.stop'], type);
    assert.deepEqual(heldMethods(`const f = (C: any): ${type} => { C.run(); }; f({ run: mock });`), ['s:C.stop'], type);
  }
  for (const head of ['function f<A, B>(): keyof as {', '(q: A<B, C>): keyof satisfies => {']) {
    assert.deepEqual(heldMethods(`const x = ${head} const L = C; L.run(); }, y = 1;`), ['s:C.run', 's:C.stop'], head);
    assert.deepEqual(heldMethods(`const x = ${head} const C = fake; C.run(); }, y = 1;`), ['s:C.stop'], head);
  }
  assert.deepEqual(heldMethods('const L = C as keyof as as any; L.run = mock; C.run();'), ['s:C.stop']);
});

test('타입 인수의 객체 타입에서 as·satisfies는 멤버 이름이다', () => {
  for (const type of ['{ get as(): number }', '{ set satisfies(x: number) }', '{\n a: number\n as: number\n}', '{\n a: A\n as?: B\n satisfies<T>(x: T): T\n get as(): B }', '{ a: A, get as(): B; set as(x) }', '{ readonly as: B, [K in T as U]: V }']) {
    assert.deepEqual(heldMethods(`C.run<${type}>();`), ['s:C.run', 's:C.stop'], type);
    assert.deepEqual(heldMethods(`type Box<T, U> = T; const L = C as Box<any, ${type}>; L.run = mock; C.run();`), ['s:C.stop'], type);
  }
  for (const value of ['{ a: get as A }.a', '{ a: 1 as A }.a']) assert.deepEqual(heldMethods(`[C.run < ${value}, n > (0)];`), ['s:C.stop'], value);
});

test('switch의 절은 속성 이름·삼항·쉼표가 든 case 식 뒤에서도 절이다', () => {
  for (const clause of ['case o.default:', 'case o?.default:', 'case o.case:', 'case a ? b : c:', 'case a, b:', 'case (a):']) {
    assert.deepEqual(heldMethods(`switch (1) { ${clause} class A {} (C || {}).run = mock; } C.run();`), ['s:C.stop'], clause);
    assert.deepEqual(heldMethods(`switch (1) { ${clause} { var L = NativeModules.C; L.run(); } }`), ['s:C.run', 's:C.stop'], clause);
  }
  for (const value of ['{ default: class A {}(C).run = mock }', 'a ? b : class A {}(C).run = mock']) {
    assert.deepEqual(heldMethods(`switch (1) { case 1: x = ${value}; } C.run();`), ['s:C.run', 's:C.stop'], value);
  }
});

test('제어문 머리나 줄바꿈 뒤의 !function은 논리 부정이고 뒤 괄호는 호출 인자다', () => {
  for (const source of ['if (true) !function(x) { return { run: 1 }; }(C).run++;', 'foo()\n!function(x) { return { run: 1 }; }(C).run++;', 'while (a) !async function(x) {}(C).run++;', 'if (a) !class { constructor(x) {} }(C).run++;', 'x\n!!function(x) {}(C).run++;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.run', 's:C.stop'], source);
  }
  // 후위 `!` 다음 줄의 함수·클래스는 선언이고, 그 뒤 괄호는 새 문장이다.
  for (const source of ['x!\nfunction f() {} (C || {}).run = mock;', 'x!!\nclass A {} (C || {}).run = mock;', 'if (a) !(C || {}).run++;']) {
    assert.deepEqual(heldMethods(`${source} C.run();`), ['s:C.stop'], source);
  }
});

test('삼항 갈래와 case 절의 괄호 뒤 콜론은 반환 타입을 열지 않는다', () => {
  for (const name of ['keyof', 'readonly', 'infer', 'unique', 'asserts']) {
    for (const test of ['true ? (C.run())', 'true ?\n (C.run())', 'true ?\n f(C.run())', 'a ? b ? c : (C.run())', 'a ? {}.x((C.run()))']) {
      for (const keyword of ['as', 'satisfies']) {
        const source = `const ${name} = {}; const v = ${test} : ${name} ${keyword} { a?: any };`;
        assert.deepEqual(heldMethods(source), ['s:C.run', 's:C.stop'], source);
      }
    }
  }
  assert.deepEqual(heldMethods('switch (1) { case (C.run()): keyof as { a: any } }'), ['s:C.run', 's:C.stop']);
  for (const source of ['const v = a ? function(C): keyof as { C.run() } : 1;', 'const v = a ? function* f<T>(C): keyof as { C.run() } : 1;', 'const v = a ? (C): keyof as => { C.run() } : 1;', 'class K { m?(C): keyof as { C.run() } }',
    'class K { label?\n other?\n m(C): keyof as { C.run() } }', 'class K { p = a ? b : c\n m(C): keyof as { C.run() } }', 'class K { case(C): keyof as { C.run() } }', 'class K { p: ?T\n m(C): U { C.run() } }', 'const o = { a: b ? c : d, m(C): keyof as { C.run() } };']) {
    assert.deepEqual(heldMethods(source), ['s:C.stop'], source);
  }
});

test('클래스 타입 매개변수의 제약에 든 중괄호 뒤에서도 선언자를 나누지 않는다', () => {
  for (const head of ['class Pair<A extends {}, B>', 'class Pair<A extends {}, B extends { a: 1 }, D = {}> extends Q<A, B> implements I, J']) {
    assert.deepEqual(heldMethods(`const x = ${head} { static { const L = C; L.run(); } };`), ['s:C.run', 's:C.stop'], head);
    assert.deepEqual(heldMethods(`const x = ${head} { static { const C = fake; C.run(); } };`), ['s:C.stop'], head);
    assert.deepEqual(heldMethods(`const x = ${head} {}, y = C; y.run = mock; C.run();`), ['s:C.stop'], head);
  }
  assert.deepEqual(heldMethods('const x = class Pair<A extends {}, C> {}; C.run();'), ['s:C.run', 's:C.stop']);
});

test('객체 타입의 접근자는 멤버가 시작될 자리에서 이름 뒤에 괄호가 올 때만 접근자다', () => {
  for (const value of ['{ a:\n get as any }', '{ a:\n set as any }', '{ a: b,\n c: d |\n get as any }', '{ a:\n get satisfies any }']) {
    assert.deepEqual(heldMethods(`const get = 1, set = 1, n = 2; [C.run < ${value}['a'], n > (0)];`), ['s:C.stop'], value);
  }
  for (const type of ['{ get as(): number }', '{ a: void\n get as(): number\n set as(x) }', '{ a?\n get as(): number }', '{ a?\n b?\n set as(x) }', '{ a: as\n get as(): number }', '{ a(): B[]\n get\n as(): number }']) {
    assert.deepEqual(heldMethods(`C.run<${type}>();`), ['s:C.run', 's:C.stop'], type);
  }
});

test('case 식과 삼항에서 함수·화살표의 반환 타입 콜론을 세지 않는다', () => {
  const iife = 'function(x: unknown) { return { run: 1 }; }(C).run++';
  for (const branch of ['(): number => 1', 'function(): number {}', '(a: A): number => a ? 1 : 2', '(a): A => (b): B => 1', 'async <T>(a: T): Map<A, B> => {}', '(b)']) {
    assert.deepEqual(heldMethods(`switch (1) { case false ? ${branch} : ${iife}: break; } C.run();`), ['s:C.run', 's:C.stop'], branch);
    for (const clause of [`false ? 1 : ${branch}`, branch]) {
      assert.deepEqual(heldMethods(`switch (1) { case ${clause}: function f(x) {} (C || {}).run++; break; } C.run();`), ['s:C.stop'], clause);
    }
  }
  for (const value of ['a ? b ? c : (): T => (C.run()) : keyof as { a: any }', 'a ? <T,>(): T => f(C.run()) : keyof as { a: any }', 'a ? (b: T): A<B, C<D, E>> => f(C.run()) : keyof as { a: any }', 'a ? async <T, U>(b: T) => f(C.run()) : keyof as { a: any }', 'a < b ? c > (C.run()) : keyof as { a: any }', 'a ? (): T => 1 : b ? (C.run()) : keyof as { a: any }', 'a ? function(): T {} : b ? (C.run()) : keyof as { a: any }']) {
    assert.deepEqual(heldMethods(`const v = ${value};`), ['s:C.run', 's:C.stop'], value);
  }
});

test('문장 블록과 선언의 본문 뒤의 !는 줄이 바뀌어도 논리 부정이다', () => {
  for (const block of ['if (true) {}', '{}', 'if (a) {} else {}', 'for (;;) {}', 'try {} catch (e) {}', 'try {} finally {}', 'switch (a) {}', 'function g() {}', 'class G {}', 'do {} while (a)', 'if (a)', ';']) {
    for (const value of ['!\nfunction(x) { return { run: 1 }; }', '!!\nasync function f(x) {}', '!\nclass {}', '!function(x) {}']) {
      assert.deepEqual(heldMethods(`${block} ${value}(C).run++; C.run();`), ['s:C.run', 's:C.stop'], `${block} ${value}`);
    }
    assert.deepEqual(heldMethods(`${block} !(C || {}).run++; C.run();`), ['s:C.stop'], block);
  }
  for (const value of ['x', 'x!', 'x = {}', 'x = function() {}', 'x = class {}', 'x = []', 'f()']) {
    assert.deepEqual(heldMethods(`${value}!\nfunction f() {} (C || {}).run = mock; C.run();`), ['s:C.stop'], value);
    assert.deepEqual(heldMethods(`${value}!(C).run++; C.run();`), ['s:C.run', 's:C.stop'], value);
  }
});

test('클래스 멤버의 선택 표시는 뒤 메서드의 매개변수 가림을 지우지 않는다', () => {
  for (const name of ['m', 'm?', "['m']", "['m']?", "['m']?<T>", '*m', '*m?', '#m?', "'m'?", 'static async *m?', '@D() private m?']) {
    for (const field of ['', 'label? = true;', 'label? = () => {}\n', 'label?: A\n', 'label? = b ? c : d;']) {
      assert.deepEqual(heldMethods(`class K { ${field} ${name}(C: any): void { C.run(); } }`), ['s:C.stop'], `${field}${name}`);
    }
  }
  for (const field of ['label? = true', 'label? = /x/', 'label? = a++', 'label? = b as { a: any }', 'label?', 'label?\n other?', 'label?: B extends C ? D : E']) {
    for (const name of ['m', 'm?', '#m?', ...(/\+$|as/.test(field) ? ["['m']?"] : [])]) assert.deepEqual(heldMethods(`class K { ${field}\n ${name}(C: any): void { C.run(); } }`), ['s:C.stop'], field);
  }
  for (const value of ['b ? (C.run()) : keyof as { a: any }', 'b ?\n (C.run()) : keyof as { a: any }', 'b\n ? (C.run())\n : keyof as { a: any }']) {
    assert.deepEqual(heldMethods(`class K { label? = ${value}\n m(): void {} }`), ['s:C.run', 's:C.stop'], value);
  }
});

test('배열·쉼표식·객체 값의 삼항 ?는 줄이 바뀌어도 선택 표시가 아니다', () => {
  for (const value of ['[0, a?\n 1:2][1]', '[a?\n 1:2, 3]', '[0, a?(1):2][1]', "{ a: b?\n 1:2 }['a']", "{ a: b?(1):2 }['a']", '(0, a?\n 1:2)']) {
    assert.deepEqual(heldMethods(`const n = 2; [C.run < ${value}, n > (0)];`), ['s:C.stop'], value);
  }
  for (const type of ['{ a?\n get as(): number }', "{ ['a']?\n get as(): number }", '{ a?(): B }', '{ a?<T>(b: T): B }', "{ x: A\n ['a']?(): B }", '[a?: A, b?: B]', '[A?, B?]']) {
    assert.deepEqual(heldMethods(`C.run<${type}>();`), ['s:C.run', 's:C.stop'], type);
  }
});

test('typeof 뒤의 문맥 키워드는 타입 조회를 끝내는 값의 이름이다', () => {
  for (const name of ['async', 'as', 'is', 'of', 'from', 'get', 'set', 'type', 'satisfies', 'keyof', 'readonly', 'infer', 'x.async', 'x.keyof']) {
    const type = `{ a: typeof ${name}\n get as(): number }`;
    assert.deepEqual(heldMethods(`C.run<${type}>();`), ['s:C.run', 's:C.stop'], name);
    assert.deepEqual(heldMethods(`const L = C as Box<any, ${type}>; L.run = mock; C.run();`), ['s:C.stop'], name);
    assert.deepEqual(heldMethods(`function g(C: any): typeof ${name} { C.run(); }`), ['s:C.stop'], name);
    assert.deepEqual(heldMethods(`for (x as typeof ${name} of /C.run()/.source as any) {}`), ['s:C.stop'], name);
  }
  assert.deepEqual(heldMethods('C.run<{ a: async\n get as(): number }>();'), ['s:C.run', 's:C.stop']);
});

test('연산자나 값 뒤의 괄호는 화살표의 매개변수 목록이 아니다', () => {
  const written = 'function f() {} (C || {}).run = mock; break; } C.run();';
  for (const value of ['!(x)', '~(x)', '-(x)', 'typeof (x)', 'void (x)', 'a + (x)', 'a || (x)', 'a > (x)', 'g(x)', 'g<A>(x)', '!async (x)', '!((): y => 1)']) {
    assert.deepEqual(heldMethods(`switch (true) { case true ? ${value} : y => 1: ${written}`), ['s:C.stop'], value);
    assert.deepEqual(heldMethods(`switch (true) { case true ? ${value} : y => 1: { const L = C; L.run(); } break; }`), ['s:C.run', 's:C.stop'], value);
  }
  for (const value of ['(x): y => 1', 'async (x): y => 1', '<T,>(x): y => 1', 'a = (x): y => 1', '(x)', 'true ? (x): y => 1 : 2']) {
    assert.deepEqual(heldMethods(`switch (true) { case ${value}: ${written}`), ['s:C.stop'], value);
  }
  // 식을 묶은 괄호 안의 실제 호출은 뒤 화살표의 매개변수가 아니다.
  for (const value of ['(C.run()) : y => {}', '(C.run()) : async y => {}', '(b ? 1 : C.run()) : y => {}']) {
    assert.deepEqual(heldMethods(`const v = a ? ${value};`), ['s:C.run', 's:C.stop'], value);
  }
});

test('case 절의 반복과 클래스 필드의 비교 반복은 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  const inputs = [
    (size: number) => `const x = false; switch (true) { ${'case true ? !(x) : y => 1: '.repeat(size)}default: function f() {} (C || {}).run = mock; break; } C.run();`,
    (size: number) => `switch (true) { ${'case true ? (x) : (y) => (z): '.repeat(size)}default: break; } C.run();`,
    (size: number) => `switch (true) { ${'case (x): (y): T => (z); case a ? async (x): T => b : (c): '.repeat(size)}default: break; } C.run();`,
    (size: number) => `class K { p = ${'a < '.repeat(size)}b\n ${'q = f<A>\n '.repeat(size)}}`,
  ];
  for (const input of inputs) {
    const [small, large] = [64, 256].map((size) => tokenReads(`const C = NativeModules.C; ${input(size)}`)) as [number, number];
    assert.ok(large < small * 5, `${input(1)}: ${small} -> ${large}`);
  }
});

test('비교 연산자 뒤의 객체는 값이고, 선언 머리와 반환 타입의 > 뒤는 본문이다', () => {
  for (const value of ['n > {}', 'n >\n{}', 'n < {}', 'n >= {}', 'n >> {}', 'n << {}', 'a < b > {}', 'n > { a: 1 }', 'n > function() {}', 'n > class {}']) {
    assert.deepEqual(heldMethods(`const v = ${value}!\nfunction f() {} (C).run = mock; C.run();`), ['s:C.stop'], value);
    assert.deepEqual(heldMethods(`const v = ${value} !\nfunction f() {} (C).run = mock; C.run();`), ['s:C.stop'], `${value} !`);
  }
  for (const block of ['class Box<T> {}', 'class A extends B<C<D>> {}', 'class A implements B<C, D> {}', 'interface Box<T> {}', 'interface A extends B<C> {}', 'function g(): A<B> {}', 'function g<T>() {}', 'type T = A<B>\n{}', 'type T = Array<<U>() => U>\n{}', 'type T = A<B<C>>\n{}']) {
    assert.deepEqual(heldMethods(`${block}\n!\nfunction(x) { return { run: 1 }; }(C).run++; C.run();`), ['s:C.run', 's:C.stop'], block);
    assert.deepEqual(heldMethods(`${block} !\nfunction(x) { return { run: 1 }; }(C).run++; C.run();`), ['s:C.run', 's:C.stop'], `${block} !`);
  }
});

test('클래스 필드의 초기값은 완결된 단언 타입에서 끝나고 전위 연산자와 비교 뒤로 이어진다', () => {
  for (const type of ['const', 'void', 'null', 'undefined', 'never', 'unknown', 'any', 'number', 'string', 'boolean', 'bigint', 'symbol', 'object', 'A | void', '() => void', 'A<void>', 'typeof async', 'A extends B ? C : void']) {
    for (const name of ['m?', "['m']?", '#m?', 'm']) {
      assert.deepEqual(heldMethods(`class K { label = [1] as ${type}\n ${name}(C: any): void { C.run(); } }`), ['s:C.stop'], `${type} ${name}`);
    }
  }
  for (const value of ['x++', 'x!--', 'x!', 'f<A>', 'a > b', 'x satisfies void', '[0][0]++']) {
    assert.deepEqual(heldMethods(`class K { p = ${value}\n m?(C: any): void { C.run(); } }`), ['s:C.stop'], value);
  }
  for (const value of ['++\n[0][0]', '--\nx.y', '!\nb', 'void\n0', 'typeof\nb', 'a >\nb', 'a <\nb', 'a +\nb', 'a -\nb', 'a as A >\nb', 'a ? b as A : void\n0']) {
    assert.deepEqual(heldMethods(`class K { p = ${value} ? (C.run()) : keyof as { a: number } }`), ['s:C.run', 's:C.stop'], value);
  }
});

/** TSX 소스에서 보존한 메서드다. */
function heldInTsx(body: string): string[] {
  const facts = extract({ 'app.tsx': `import { NativeModules } from 'react-native';\nlet C = NativeModules.C;\n${body}\nC.stop();` }).facts;
  return facts.filter(({ kind, dynamic }) => kind === 'method-invoke' && !dynamic).map(({ channel, method }) => `${channel}.${method}`).sort();
}

test('클래스 필드의 단언 타입은 as·satisfies 다음 줄에서도 시작한다', () => {
  for (const operator of ['as', 'satisfies']) {
    for (const type of ['boolean', 'A', 'A[]', 'keyof\n A', 'readonly\n A[]', 'void']) {
      const value = `true ${operator}\n ${type} ? Number(C.run()) : keyof as { a: number }`;
      assert.deepEqual(heldMethods(`class K { label = ${value} } new K();`), ['s:C.run', 's:C.stop'], value);
      assert.deepEqual(heldMethods(`class K { label = x ${operator}\n ${type}\n m?(C: any): void { C.run(); } }`), ['s:C.stop'], `${operator} ${type}`);
    }
    assert.deepEqual(heldMethods(`class K { label = x ${operator} as\n m?(C: any): void { C.run(); } }`), ['s:C.stop'], operator);
  }
});

test('타입 술어의 이름은 접두사가 아니라 매개변수다', () => {
  for (const name of ['async', 'as', 'is', 'asserts', 'keyof', 'readonly', 'infer', 'of', 'x']) {
    for (const type of [`${name} is number`, `${name} is { a: B }`, `${name} is -1`, `asserts ${name} is number`, ...(name === 'is' ? [] : [`asserts ${name}`])]) {
      assert.deepEqual(heldMethods(`function f(C: any, ${name}: any): ${type} { C.run(); } f({ run: mock }, 1);`), ['s:C.stop'], type);
      assert.deepEqual(heldMethods(`const f = (C: any, ${name}: any): ${type} => { C.run(); };`), ['s:C.stop'], type);
    }
  }
  assert.deepEqual(heldMethods('const v = a ? (C.run()) : async is => {};'), ['s:C.run', 's:C.stop']);
});

test('기본값의 =가 붙은 >=와 스크립트의 await도 화살표의 매개변수 목록이다', () => {
  for (const list of ['C: any, x: Record<string, number>={}', 'x: Record<string, number>={}, C: any', 'C: any, x: A<B<D>>=y', 'C: Record<string, number>={}', 'C: any, x: Array<<T>() => T>=[]',
    'x: Array<<T>() => T>, C: any', 'C: any, await: number', 'await, C: any', 'C: any, x: A<B> = a < b, y = 1']) {
    assert.deepEqual(heldMethods(`const f = (${list}): void => { C.run(); }; f({ run: mock });`), ['s:C.stop'], list);
    assert.deepEqual(heldMethods(`const f = (${list}): void => { C.run = mock; }; C.run();`), ['s:C.run', 's:C.stop'], list);
  }
});

test('비공개 이름은 예약어나 바깥 바인딩과 철자가 같아도 속성이다', () => {
  for (const name of ['default', 'if', 'case', 'function', 'class', 'return', 'for', 'async', 'C']) {
    assert.deepEqual(heldMethods(`class K { static #${name} = 1; static { switch (true) { case this.#${name} === 1: { var L = NativeModules.C; L.run(); } break; } } }`), ['s:C.run', 's:C.stop'], name);
    assert.deepEqual(heldMethods(`class K { #${name} = 0; p = this.#${name}++\n C = 1 } new K(); C.run();`), ['s:C.run', 's:C.stop'], name);
    assert.deepEqual(heldMethods(`class K { #${name}?(C: any): void { C.run(); } }`), ['s:C.stop'], name);
  }
  assert.deepEqual(heldMethods('class K { #C: any; m() { this.#C.run(); } }'), ['s:C.stop']);
});

test('후위 증감 다음 줄의 이름은 증감의 대상이 아니다', () => {
  for (const value of ['a++', 'a.b--', 'this.#a++', 'a[0]++', 'a!++']) assert.deepEqual(heldMethods(`${value}\nC.run();`), ['s:C.run', 's:C.stop'], value);
  for (const value of ['++C', '--\nC', 'a\n++C']) {
    assert.deepEqual(heldMethods(`${value}.run; C.run();`), ['s:C.stop'], value);
    assert.deepEqual(heldMethods(`${value}; C.run();`), [], value);
  }
});

test('클래스 필드의 초기값은 JSX 요소의 끝에서 끝난다', () => {
  for (const element of ['<Card />', '<Card a="1" b={2} />', '<Card\n a={1}\n b\n />', '<A.B />', '<Card>x</Card>', '<Card>{x}</Card>', '<A><B>x</B></A>', '<A><B>x</B><D /></A>', '<A>\n <B />\n text\n </A>', '<><A /></>', 'a && <Card />']) {
    assert.deepEqual(heldInTsx(`class K { p = ${element}\n C = {} } new K(); C.run();`), ['C.run', 'C.stop'], element);
    for (const name of ['m?', "['m']?"]) assert.deepEqual(heldInTsx(`class K { p = ${element}\n ${name}(C: any): void { C.run(); } }`), ['C.stop'], `${element} ${name}`);
  }
});

test('타입 매개변수의 기본값은 클래스 필드의 꺾쇠를 닫지 않는다', () => {
  for (const value of ['id<<U = string>() => U>', 'id<<U=string>() => U>', 'id<<U extends A<B>=A<B>>() => U>', 'id<<U>() => U>', 'id< <U = string>() => U>']) {
    assert.deepEqual(heldMethods(`class K { p = ${value}\n m?(C: any): void { C.run(); } } new K().m!({ run: mock });`), ['s:C.stop'], value);
  }
});

test('거부한 매개변수 목록 안의 대입 패턴 반복은 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  const inputs = [
    (size: number) => `let x; const a = [1]; const v = true ? (${'[x] = a, '.repeat(size)}1) : y => {}; C.run();`,
    (size: number) => `let x; const a = {}; const v = true ? (${'{ x } = a, '.repeat(size)}1): y => {}; C.run();`,
    (size: number) => `const f = (${'x: A<B<D>>={}, '.repeat(size)}C: any): void => { C.run(); };`,
    (size: number) => `class K { ${'p = <A x={1}><B /></A>\n '.repeat(size)}}`,
  ];
  for (const input of inputs) {
    const [small, large] = [64, 256].map((size) => tokenReads(`const C = NativeModules.C; ${input(size)}`)) as [number, number];
    assert.ok(large < small * 5, `${input(1)}: ${small} -> ${large}`);
  }
});

test('제어문 머리와 반복문의 of 뒤 증감은 전위 연산이다', () => {
  const guarded = "if (typeof C.run === 'function') C.run();";
  for (const head of ['if (true) ', 'if (true) !', 'while (a) ', 'for (;;) ', 'for (const v of b) ', 'do {} while (a) ', 'with (a) ', 'if (a) {} else ']) {
    for (const operator of ['++', '--']) assert.deepEqual(heldMethods(`const L = C; ${head}${operator}L.run; ${guarded}`), ['s:C.stop'], head + operator);
  }
  assert.deepEqual(heldMethods('const L = C; for (const v of ++L.run || []) {} C.run();'), ['s:C.stop']);
  assert.deepEqual(heldMethods('if (true) ++C; C.run();'), []);
  for (const value of ['a++', 'f(a)++', 'o.if(a)++', 'of++', 'a!++']) assert.deepEqual(heldMethods(`${value}\nC.run()\n`), ['s:C.run', 's:C.stop'], value);
});

test('클래스 필드의 비교는 JSX 태그가 아니고 열린 요소가 있을 때만 닫는 태그가 온다', () => {
  for (const value of ['1 < 2 ? <Card /> : null', '(1 < 2) ? <Card /> : null', 'a << 2 ? <Card>x</Card> : null', 'a < b && <A><B>x</B><D>y</D></A>', '1 < 2 ? <Card\n a={1}\n b\n /> : null', 'a < b ? <A>x</A> : <B />',
    'a ? <A>x</A> : b < 3', 'a ? <A>x</A> : b << 3', '<A><B>x</B><D x={() => {}}><B x={a > 1} /></D></A>', '<A><B>x</B><D x="a > b" y={a > 1}\n z\n >y</D></A>', 'a ? <A>x</A> : 0 < /></.source', 'a ? <A>x</A> : 0 < /><div/.source.length', '0 < /><div/.source.length', '<A><B>x</B><D\n a={2}\n /></A>', '<A><B>x</B><D\n a={2}\n >\n text\n </D></A>', '<A>\n <A\n x={2}\n >x</A>\n </A>', '<Foo<T> a={1}\n b />']) {
    assert.deepEqual(heldInTsx(`const Card = () => null; class K { p = ${value}\n C = {} } new K(); C.run();`), ['C.run', 'C.stop'], value);
    assert.deepEqual(heldInTsx(`class K { p = ${value}\n m?(C: any): void { C.run(); } }`), ['C.stop'], value);
  }
  for (const value of ['0 < /><div/.source.length', '0 < /a><b/.source.length', '0 < /></', '1 < 2 ? 0 < /><div/.source : 1']) {
    assert.deepEqual(heldMethods(`class K { p = ${value}\n C = {} } new K(); C.run();`), ['s:C.run', 's:C.stop'], value);
  }
});

test('타입 매개변수의 기본값이 붙은 >=도 꺾쇠를 닫는다', () => {
  for (const list of ['T extends Array<<U>() => U>=[]', 'T extends Array<<U>() => U> =[]', 'T extends A<B>={}', 'T extends A<B<D>>=X', 'T extends A<B<D<E>>>=[]', 'T extends Array<<U extends Array<string>=[]>() => U>=[]', 'T extends A<B>={}, U = T']) {
    assert.deepEqual(heldMethods(`class K<${list}> { C = {} } new K(); C.run();`), ['s:C.run', 's:C.stop'], list);
    for (const shadowed of [`function f<${list}>(C: any): void { C.run(); } f({ run: mock });`, `const f = <${list}>(C: any): void => { C.run(); };`, `const o = { f<${list}>(C: any) { C.run(); } };`, `class K { f<${list}>(C: any): void { C.run(); } }`]) {
      assert.deepEqual(heldMethods(shadowed), ['s:C.stop'], shadowed);
    }
  }
});

test('단언의 타입 asserts는 줄 끝에서 완결된 이름이다', () => {
  for (const operator of ['as', 'satisfies']) {
    for (const type of ['asserts', 'T', 'A | asserts', '() => asserts']) {
      assert.deepEqual(heldMethods(`type asserts = number; class K { p = 1 ${operator} ${type}\n C = {} } new K(); C.run();`), ['s:C.run', 's:C.stop'], `${operator} ${type}`);
      assert.deepEqual(heldMethods(`class K { p = 1 ${operator} ${type}\n m?(C: any): void { C.run(); } }`), ['s:C.stop'], `${operator} ${type}`);
    }
  }
});

test('자기 함수의 yield·await를 담은 괄호는 매개변수 목록이 아니다', () => {
  const branch = (list: string) => `const v = false ? (${list}) : x => { C.run(); }; v(1);`;
  const kept = ['s:C.run', 's:C.stop'];
  for (const list of ['C, yield', 'yield, C', 'C, (yield)', 'C, y = yield 1', 'C, [yield]']) {
    for (const [head, tail] of [['function* g() {', '}'], ['function* g(): Generator<number, { a: 1 }> { if (a) { f(1); {', '} } }'], ['async function* g<T>() {', '}'], ['class K { *g() {', '} }'], ['class K { @D() static async *[g](): A<B> {', '} }'], ['const o = { a, *g() {', '} };']]) {
      assert.deepEqual(heldMethods(`${head} ${branch(list)} ${tail}`), kept, `${head} ${list}`);
    }
  }
  for (const [head, tail] of [['async function g() {', '}'], ['const g = async (): Promise<A> => {', '};'], ['class K { async g() {', '} }']]) {
    for (const list of ['C, await', 'C, await x', 'C, y = await x']) assert.deepEqual(heldMethods(`${head} ${branch(list)} ${tail}`), kept, `${head} ${list}`);
  }
  assert.deepEqual(heldMethods(`export ${branch('C, y = await x')}`), kept);
  // 이름으로 쓴 자리와 안쪽 함수의 것은 그대로 매개변수 목록이다.
  for (const list of ['C, await: number', 'C, yield: number', 'C: any, y = async () => await x', 'C: any, y = async () => (await x)', 'C: any, y = function* () { yield 1; }', 'C: any, y = { async m() { await x; } }',
    'C: any, y = class { *m() { yield; } }', 'C: any, { yield: y }: any', 'C: any, y: { await: number }']) {
    assert.deepEqual(heldMethods(`const f = (${list}): void => { C.run(); };`), ['s:C.stop'], list);
    assert.deepEqual(heldInTsx(`const f = (${list}): void => { C.run(); };`), ['C.stop'], list);
    if (!/^C, /.test(list)) assert.deepEqual(heldMethods(`async function* g() { const f = (${list}): void => { C.run(); }; await f; yield f; }`), ['s:C.stop'], list);
  }
});

test('비공개 이름의 호출과 쓰기는 철자가 같은 공개 문자열 키와 관계없다', () => {
  const held = (body: string) => retained(`let C = NativeModules.C; class B { constructor() { return C; } } class K extends B { #run = mock; static f() { ${body} } } new K(); K.f();`, 'C', ['run', '#run']);
  for (const body of ['C.#run();', 'C?.#run();', 'NativeModules.C.#run();', 'const L = C; L.#run();', "C['#run'] = mock; C['#run']();"]) assert.deepEqual(held(body), [], body);
  for (const body of ["C['#run']();", "C?.['#run']();", "C.#run = mock; C['#run']();", "const L = C; ++L.#run; C['#run']();", "[C.#run] = [mock]; C['#run']();", "C.#run(); C['#run']();"]) assert.deepEqual(held(body), ['s:C.#run'], body);
  assert.deepEqual(held('C.#run = mock; C.run();'), ['s:C.run']);
});

test('제너레이터·JSX·증감 판정은 토큰을 선형으로 읽는다', { timeout: 30_000 }, () => {
  const inputs = [
    (size: number) => `const L = C; ${'if (a) ++L.run; '.repeat(size)}`,
    (size: number) => `function* g() { x = ${'(yield, '.repeat(size)}1${')'.repeat(size)}; }`,
    (size: number) => `function* g() { ${'const v = a ? (C, yield) : x => { C.run(); }; '.repeat(size)} }`,
    (size: number) => `class K { p = ${'a < b ? <A>x</A> : '.repeat(size)}1\n C = 1 }`,
    (size: number) => `class K<${'T extends A<B>=[], '.repeat(size)}U> { C = 1 }`,
  ];
  for (const input of inputs) {
    const [small, large] = [64, 256].map((size) => tokenReads(`let C = NativeModules.C; ${input(size)}`)) as [number, number];
    assert.ok(large < small * 5, `${input(1)}: ${small} -> ${large}`);
  }
});
