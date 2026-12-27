/**
 * extract-js의 파일 한 개 스캐너다.
 *
 * 토큰 열 위에서 코어 RN과 Expo Modules의 브리지 호출 형태를 찾는다.
 * 모듈·컴포넌트 이름 경계 사실은 즉시 확정하고, 멤버 호출(`M.foo()`)은
 * 바인딩 정보와 함께 문서 조립 단계로 넘겨 같은 파일·가져오기 해석을 거친다.
 *
 * 이 스캐너는 이름을 정적으로 확정할 수 있는 형태만 fact로 낸다. 비리터럴
 * 인자는 `dynamic: true`에 원문 표현식을 실어 한계 계수에 맡긴다.
 */

import type { BridgeFact, BridgeMechanism } from '../exchange/parse.ts';
import { isSafeNonEmptyString } from '../exchange/parse.ts';
import type { JsToken } from './lexer.ts';
import { loopSeparators, plainTypeNames, templateInterpolationCode, tokenEnd, tokenizeJsSource } from './lexer.ts';
import type { ScopedDeclarationInput, ScopedResolution, TokenRange } from './js-scopes.ts';
import { sameBoundName, ScopedBindingTable } from './js-scopes.ts';

/** `requireNativeModule` 계열 — 모듈을 부르는 호출 측 API 이름이다. */
const moduleImportCalls = new Set([
  'requireNativeModule',
  'requireOptionalNativeModule',
]);

/** 모듈 부재를 허용하는 호출 측 API다 — 부재 시 던지지 않고 `null`을 돌려준다. */
const optionalModuleCalls = new Set(['requireOptionalNativeModule']);

/** TurboModuleRegistry의 이름 인자를 받는 조회 메서드다. */
const turboRegistryMethods = new Set(['get', 'getEnforcing', 'getNullable']);

/** 부재 시 `null`을 돌려주는 레지스트리 조회다 — `getEnforcing`만 던진다. */
const optionalRegistryMethods = new Set(['get', 'getNullable']);

/** 컴포넌트를 요구하는 호출 측 API 이름이다. */
const componentRequireCalls = new Set([
  'requireNativeComponent',
  'codegenNativeComponent',
  'requireNativeViewManager',
]);

/**
 * Expo SDK(`expo`·`expo-modules-core`)에만 있는 호출 측 API 이름이다.
 * 코어 RN에는 같은 이름의 진입점이 없어 이름 자체가 Expo 증거다.
 */
const expoApiCalls = new Set([
  'requireNativeModule',
  'requireOptionalNativeModule',
  'requireNativeViewManager',
]);

/** Expo API를 실어 나르는 패키지 specifier다. */
const expoSpecifierPattern = /^expo(?:-modules-core)?(?:\/|$)/u;

/** 스캔이 모은 한 파일의 결과다. */
export interface JsFileScan {
  /** 이미 확정된 경계·메서드 사실이다. location은 토큰 위치로 호출자가 채운다. */
  readonly facts: readonly ScannedFact[];
  /**
   * 베이스가 로컬·import 식별자인 멤버 호출 후보다. 문서 단계에서 바인딩을
   * 해석해 메서드 호출 사실로 바꾼다.
   */
  readonly memberCalls: readonly ScannedMemberCall[];
  /**
   * 이 파일의 선언이 모듈 값에 묶은 이름의 요약이다(이름 → 그 이름의 마지막 실효 선언 값). 바인딩은 선언의 블록
   * 범위에만 적용되므로 위치별 해석이 아니다 — 멤버 호출의 귀속은 `memberCalls[].binding`이 담는다.
   */
  readonly bindings: ReadonlyMap<string, BoundName>;
  /** 한 단계 문자열 상수(`const X = 'lit'` / 백틱)의 같은 요약이다. 인자 해석은 선언 범위 안에서만 한다. */
  readonly constStrings: ReadonlyMap<string, string>;
  /** `import X from 'spec'` 바인딩이다. 문서 단계에서 파일 해석을 거친다. */
  readonly imports: readonly ScannedImport[];
  /** 다른 파일이 이 파일의 export를 해석하는 데 쓰는 이름 지도다. */
  readonly exports: ScannedExports;
  /** 생산자 limitation에 쓰는 원시 계수다. */
  readonly counts: JsScanCounts;
  /**
   * 이 파일의 바인딩·상대 import 이름별로 값이 바인딩 추적을 벗어난 사용 횟수다. 그 이름이 모듈인지는
   * 다른 파일의 export를 봐야 알 수 있어 문서 단계가 판정한다.
   */
  readonly identifierEscapes: ReadonlyMap<string, number>;
  /** 이 파일이 제자리에서 바꾼 메서드다(네이티브 모듈 이름 → 메서드). 이 파일의 호출에는 이미 반영했다. */
  readonly overwrittenMethods: ReadonlyMap<string, ReadonlySet<string>>;
  /** import한 이름을 거쳐 바꾼 메서드다(로컬 이름 → 메서드). 그 이름이 모듈인지는 문서 단계가 안다. */
  readonly overwrittenImportMethods: ReadonlyMap<string, ReadonlySet<string>>;
  /** 네임스페이스 import를 거쳐 바꾼 메서드다(`import * as NS from './a'; NS.C.run = mock`). */
  readonly overwrittenNamespaceMethods: readonly NamespaceMethodWrite[];
}

/** 네임스페이스 import를 거친 메서드 쓰기 하나다. */
export interface NamespaceMethodWrite extends Pick<ScannedImport, 'specifier' | 'exportedName'> {
  readonly method: string;
}

/** 스캔이 세는 한계 분류다. */
export interface JsScanCounts {
  readonly dynamicModuleNames: number;
  readonly dynamicComponentNames: number;
  readonly dynamicMethodNames: number;
  /**
   * 브리지 API로 읽지 않은 접근 수다 — 다른 모듈(배럴 재수출·대역)에서 가져온 `NativeModules`의 멤버 접근과,
   * 그 API를 내보내는 모듈(react-native·Expo)로 추적되지 않는 객체의 속성으로 쓴 브리지 API 이름이다.
   */
  readonly untracedApiAccesses: number;
  /**
   * 인식한 모듈 식(`NativeModules.X`·조회 호출·레지스트리·조회 API 값)이 귀속 호출·추적 바인딩·export·원시값
   * 소비가 아닌 위치에 쓰여 스캔이 따라가지 않는 바인딩으로 넘어간 수다.
   */
  readonly escapedModuleReferences: number;
  /**
   * 출처를 스캔이 따라가지 못하는 값의 입구 수다 — 네임스페이스 import, 값을 쓰는 `require()` 호출,
   * 동적 `import()` 호출. ES default·named import는 해석이 필요해 문서 단계가 센다.
   */
  readonly untracedBindings: number;
}

/** 위치 정보가 붙기 전의 사실 골격이다. */
export interface ScannedFact {
  readonly kind: BridgeFact['kind'];
  readonly channel: string;
  readonly method?: string;
  readonly mechanism?: BridgeMechanism;
  /** 호출 API가 모듈 부재를 허용한다(`null` 반환)는 module-import 증거다. */
  readonly optional?: boolean;
  readonly dynamic: boolean;
  readonly token: JsToken;
}

/** 바인딩이 확정된 이름인지 원문 표현식인지 구분한다. */
export type BoundName =
  | { readonly name: string }
  | { readonly dynamicExpression: string };

/** `ident.method(...)` 또는 `ident[expr](...)` 호출 후보다. */
export interface ScannedMemberCall {
  /** 베이스 식별자다. */
  readonly ident: string;
  /**
   * 호출 위치에서 이 파일의 선언이 베이스 식별자를 묶은 모듈 값이다. 없으면 그 위치의 이름은 어떤 선언도
   * 차지하지 않은 import 이름이라 문서 단계가 import를 해석한다.
   */
  readonly binding?: BoundName;
  /**
   * 호출 위치가 넓게 잡힌 선언(본문이 블록이 아닌 for 머리 등)의 값 적용 구간 밖이라 베이스가 import 이름인지 로컬
   * 이름인지 정하지 못했다는 표시다. 문서 단계는 import가 모듈로 해석돼도 귀속하지 않고 범위 밖 참조로 센다.
   */
  readonly uncertain?: true;
  /** 리터럴이면 메서드명, 아니면 원문 표현식이다. */
  readonly method: string;
  readonly dynamicMethod: boolean;
  readonly token: JsToken;
}

/** 한 파일의 import 바인딩이다. */
export interface ScannedImport {
  readonly localName: string;
  readonly specifier: string;
  /** default export 해석인지 named export 해석인지 구분한다. */
  readonly exportedName: string | 'default';
  readonly token: JsToken;
}

/** 이 파일이 외부에보내는 모듈 바인딩이다. */
export interface ScannedExports {
  readonly defaultName?: BoundName;
  readonly named: ReadonlyMap<string, BoundName>;
  /**
   * `export { A as B } from 'spec'`·`export { default as X } from 'spec'`의
   * 배럴 재수출이다. 키는 이 파일이보내는 이름, 값은 원본 specifier다.
   */
  readonly reexported: ReadonlyMap<string, {
    readonly specifier: string;
    readonly exportedName: string | 'default';
  }>;
}

/**
 * 초기값의 `{…}`(함수 본문·객체 리터럴·클래스 본문)를 바깥 순회가 읽는 동안 멈춰 둔 선언문이다. 바깥 순회가
 * 닫는 `}`에 오면 선언을 그 뒤부터 이어 읽는다 — 본문 안의 선언·재대입·export를 최상위 코드와 같은 규칙으로
 * 수집하면서 재귀 없이(깊게 중첩된 본문에서도 호출 스택을 쓰지 않고) 원문 순서를 지킨다.
 */
interface SuspendedDeclaration {
  /** 선언 키워드 위치다. */
  readonly start: number;
  /** 멈춘 `{`의 짝 `}` 위치다. */
  readonly close: number;
  /** 멈춘 위치의 선언 안 괄호 깊이다. */
  readonly depth: number;
  /** `export const …`의 선언인지다. */
  readonly exported: boolean;
  /** 이름을 선언한 뒤 안의 본문을 읽으려고 멈춘 패턴의 다음 위치다. 있으면 거기서부터 이어 읽는다. */
  readonly after?: number;
  /** 클래스 머리 안(`class P<A extends {}, B> {`)에서 멈췄으면 그 본문 `{` 위치다. 이어 읽을 때도 그 앞의 `,`는 선언자를 나누지 않는다. */
  readonly headEnd?: number;
}

/** 선언 패턴의 본문 사이에서 건너뛰며 재대입만 반영할 구간이다. */
interface PatternJump {
  /** 건너뛰는 동안 재대입만 반영할 구간이다(실행 순서). */
  readonly notes: readonly TokenRange[];
  /** 이어 읽을 위치다. 중첩 패턴보다 상위 기본값을 먼저 읽으므로 지금보다 앞일 수 있다. */
  readonly to: number;
}

/**
 * 선언 하나가 react-native 레지스트리를 담았는지, 모듈 객체를 담았는지 판정할 출처다. 이름별 지도와 달리 선언마다 들고
 * 있어, 한 범위의 `const { NativeModules } = require('react-native')`·`const RN = require('react-native')`가 다른 범위의
 * 같은 이름 선언(테스트 대역)을 레지스트리·모듈 객체로 만들지 않는다.
 */
interface RegistryOrigin {
  /** 구조 분해한 최상위 속성 이름이다(`{ NativeModules: NM }`의 NativeModules). */
  readonly property?: string;
  /** 초기값이나 구조 분해 원천이 `require('spec')`로 시작하면 그 specifier다. 가져온 곳의 후보일 뿐 값의 증명이 아니다. */
  readonly specifier?: string;
  /** 초기값이 `require('spec').NAME`이면 마지막 속성 이름이다. */
  readonly member?: string;
  /** 초기값 전체가 그 `require` 식 하나인지 증명하지 못했다는 표시다(`require('spec') && mock`). */
  readonly unproven?: true;
  /** `require` 토큰 위치다. 그 이름을 이 파일이 다시 선언했는지는 수집이 끝나야 안다(requireRedeclared). */
  readonly requireAt?: number;
  /** 구조 분해 원천이 식별자 하나면 그 이름과 토큰 위치다(`= RN`). */
  readonly source?: { readonly name: string; readonly index: number };
  /**
   * 초기값이 모듈 객체 하나면 그 specifier다 — `require('spec')` 호출 하나, 네임스페이스 import 변환
   * `_interopRequireWildcard(require('spec'))`(이름별 지도 `requireModules`와 같은 조건).
   */
  readonly module?: string;
  /** 초기값이 기본 import 변환 `_interopRequireDefault(require('spec'))`이면 그 specifier다(`interopDefaultModules`). */
  readonly interopDefault?: string;
}

/**
 * 모듈 객체 출처 표의 수집 기록 하나다 — 이름 하나의 선언(모듈 객체 출처를 문자열로 실은 `literal` 포함)이나 재대입이다.
 * 어느 이름이 모듈 객체 이름인지는 수집이 끝나야 알므로 모든 이름의 기록을 남기고, 동결할 때 그 이름의 것만 다시 넣는다.
 */
type BindingEvent =
  | {
    readonly kind: 'declare';
    readonly input: ScopedDeclarationInput;
    readonly requireAt?: number;
    /** 선언이 담을 수 있는 값이다 — 초기값과 구조 분해 기본값(ValueFlows가 읽는다). */
    readonly flows?: readonly ValueFlow[];
  }
  | { readonly kind: 'invalidate'; readonly index: number; readonly floor: number; readonly certainFloor: number };

/**
 * 위치의 이름을 모듈 객체 출처 표로 해석한 결과다. OUTER_BINDING은 이 파일의 어떤 선언도 그 위치를 차지하지 않았다는
 * 표시다(import나 전역). undefined는 모듈 객체가 아닌 선언·매개변수가 차지했거나, 재대입·정하지 못한 범위 때문에 어느
 * 선언인지 정하지 못했다는 뜻이다.
 */
type ModuleObjectResolution = ModuleObjectOrigin | typeof OUTER_BINDING | undefined;

/** 모듈 객체를 담은 선언 하나의 출처다(RegistryOrigin 중 모듈 객체 판정에 쓰는 부분). */
interface ModuleObjectOrigin {
  /** 초기값이 모듈 객체 하나다(RegistryOrigin.module, `requireModules`와 같은 조건). */
  readonly module?: string;
  /** 초기값이 기본 import 변환이다(RegistryOrigin.interopDefault, `interopDefaultModules`와 같은 조건). */
  readonly interopDefault?: string;
}

/** ModuleObjectResolution에서 이 파일의 선언이 그 위치를 차지하지 않았다는 표시다. */
const OUTER_BINDING = 'outer';

/**
 * 레지스트리 출처 표에 다시 넣을 수집 기록 하나다 — 후보 이름의 선언(출처 포함)이나 재대입이다. 수집 순서대로 남긴다.
 */
type RegistryEvent =
  | { readonly kind: 'declare'; readonly input: ScopedDeclarationInput; readonly origin?: RegistryOrigin }
  | {
    readonly kind: 'invalidate';
    readonly name: string;
    readonly index: number;
    readonly floor: number;
    readonly certainFloor: number;
  };

/**
 * 수집 중 레지스트리 접근으로 읽은 `NativeModules` 자리(토큰 위치)에서 만든 값의 기록이다. 그 자리가 레지스트리인지는 수집
 * 중에 정하지 않는다 — 뒤에 오는 선언·재대입·import를 모른다. 동결한 뒤 그 자리를 판정해 레지스트리가 아니면 이 값들을
 * 거둔다(validateRegistryReads).
 */
interface RegistryRead {
  /** 그 자리의 모듈 값 객체다 — 선언·별칭·export가 같은 객체를 받는다. */
  readonly values: BoundName[];
  /** 그 자리에서 낸 사실이다(레지스트리 구조 분해의 이름별 module-import). */
  readonly facts: ScannedFact[];
  /** 레지스트리 구조 분해였으면 그 최상위 항목 수다(다른 모듈 import로 판정이 바뀌면 그만큼 센다). */
  patternEntries: number;
  /** 레지스트리 구조 분해의 중첩 패턴 항목으로 센 범위 밖 참조 수다(레지스트리가 아닌 것이 확실하면 거둔다). */
  nestedEscapes: number;
}

/** 레지스트리 출처 표에서 react-native 레지스트리를 담은 선언의 값이다. 이 표 밖으로 나가지 않는다. */
const REGISTRY_VALUE: BoundName = { name: 'NativeModules' };

/**
 * 레지스트리 출처 표에서 레지스트리를 담았는지 단정할 수 없는 선언의 값이다. 두 경우다. 하나는 `require('react-native')`에서
 * 별칭으로 구조 분해한 이름이 파일 어딘가에서 표가 가리지 않는 자리(식 본문 화살표·`catch` 매개변수, 함수·클래스 선언 이름)에도
 * 쓰이는 경우다 — 그 자리는 바깥 선언을 가리지 않는 기존 한계라, 이 출처를 레지스트리로 확정하면 거짓 사실이 새로 생긴다. 다른
 * 하나는 구조 분해 원천이 이름으로만 react-native 모듈 객체인 경우다(nameOnlyRegistrySource). 이 값에 닿는 위치는 쓰임마다 사실
 * 대신 센다(registryUndecided). 이름이 달라 REGISTRY_VALUE와 한 묶음으로 합쳐지지 않는다.
 */
const REGISTRY_AT_RISK_VALUE: BoundName = { name: 'NativeModules?' };

/** 계산 이름(`NativeModules[M]`)을 수집 중에 읽은 상수로 확정한 모듈 값이다. */
interface ConstantName {
  readonly value: BoundName;
  /** 상수 이름 토큰의 위치다. */
  readonly index: number;
  readonly literal: string;
}

/**
 * 파일이 제자리에서 바꾼 모듈 속성이다. 재대입은 이름의 값을 바꾸지만 이 쓰기는 그 이름이 가리키는 객체를 바꾸므로, 같은
 * 모듈을 담은 모든 이름에 적용한다. 쓰기와 호출의 실행 순서는 알 수 없어 위치를 가리지 않는다.
 */
interface OverwrittenModules {
  /** 레지스트리 자체를 다른 값으로 바꿨다(`RN.NativeModules = mock`, 이름을 모르는 `NativeModules[k] = mock`). */
  registry: boolean;
  /** 레지스트리 항목을 바꾼 모듈 이름이다(`NativeModules.C = mock`). */
  readonly entries: Set<string>;
  /** 모듈 이름 → 바꾼 메서드 이름이다. 이름을 모르는 모듈·메서드는 ANY_NAME이다. */
  readonly methods: Map<string, Set<string>>;
  /** import한 이름 → 바꾼 메서드 이름이다. 그 import가 모듈인지는 문서 단계가 안다. */
  readonly importMethods: Map<string, Set<string>>;
  /** 네임스페이스 import를 거쳐 바꾼 메서드다. */
  readonly namespaceMethods: NamespaceMethodWrite[];
}

/** 이름을 모르는 모듈·메서드의 표지다. 빈 이름은 사실이 될 수 없어 실제 이름과 겹치지 않는다. */
const ANY_NAME = '';

/** 비공개 이름(`C.#run`)의 표지다. 제어 문자는 사실이 될 수 없어 철자가 같은 공개 문자열 키(`C['#run']`)와 겹치지 않는다. */
const PRIVATE_NAME = '\0';

/** 토큰이 비공개 이름인지 본다. 네이티브 모듈의 속성이 아니라 클래스가 붙인 별도의 칸이다. */
function isPrivateName(token: JsToken | undefined): boolean {
  return token?.kind === 'identifier' && token.text.startsWith('#');
}

/** 멤버 경로에 담을 `.` 뒤 토큰의 이름이다. */
function memberName(token: JsToken): string {
  return isPrivateName(token) ? PRIVATE_NAME : token.text;
}

interface ScanContext {
  readonly source: string;
  readonly tokens: readonly JsToken[];
  readonly facts: ScannedFact[];
  readonly memberCalls: ScannedMemberCall[];
  /** 선언의 블록 범위 바인딩·문자열 상수 표다. 수집이 끝나면 동결한다. */
  readonly scopes: ScopedBindingTable;
  /**
   * 레지스트리 출처 표다 — `scopes`와 같은 범위로 후보 이름(`registryCandidates`)의 선언만 넣고, react-native 레지스트리를
   * 담은 선언에만 값을 준다. 그래서 위치의 이름이 레지스트리 선언을 가리키는지(값), 그런 선언이 정하지 못하게 관여하는지
   * (`hidesModule`)를 `scopes`와 같은 규칙(블록 범위·`var` 끌어올림·재대입·매개변수)으로 답한다. 수집 중에는 그때까지 본
   * import로 출처를 정해 바로 넣고, 수집이 끝나면 모든 import를 본 출처로 `registryEvents`를 다시 넣어 동결한 표로 바꾼다.
   */
  registryScopes: ScopedBindingTable;
  /** 레지스트리 출처 표에 넣는 이름이다 — `NativeModules`와 구조 분해 별칭(`{ NativeModules: NM }`의 NM)이다. */
  readonly registryCandidates: ReadonlySet<string>;
  /** 수집 중 레지스트리 접근으로 읽은 `NativeModules` 자리 → 그 자리에서 만든 값·사실이다. 동결 뒤 판정한다. */
  readonly registryReads: Map<number, RegistryRead>;
  /** 블록 범위 표가 가리지 않는 자리(식 본문 화살표·`catch` 매개변수 등)에도 쓰이는 후보 이름이다. 처음 필요할 때 만든다. */
  unshadowedCandidates?: ReadonlySet<string>;
  /** 후보 이름의 선언·재대입 기록이다(수집 순서). 수집이 끝나면 레지스트리 출처 표를 다시 만든다. */
  readonly registryEvents: RegistryEvent[];
  /**
   * 보간이 있는 템플릿 토큰 위치 → 보간 본문 조각마다 다시 토큰화한 토큰 열이다. 토크나이저는 템플릿을 토큰 하나로 두므로
   * 그 안의 이름은 이 열로만 본다(재대입 반영·범위 밖 참조 계수).
   */
  readonly interpolations: ReadonlyMap<number, readonly (readonly JsToken[])[]>;
  /** 동결한 표의 이름별 모듈 바인딩 요약이다(JsFileScan.bindings). 수집 중에는 비어 있다. */
  moduleBindings: ReadonlyMap<string, BoundName>;
  /** 바깥 순회가 본문을 읽는 동안 멈춘 선언문 더미다(닫는 위치가 안쪽일수록 위). */
  readonly suspendedDeclarations: SuspendedDeclaration[];
  /** 바깥 순회가 선언 패턴 안의 본문만 읽도록 건너뛸 구간이다(지금 위치 → 재대입을 반영할 구간과 다음에 읽을 위치). */
  readonly patternJumps: Map<number, PatternJump>;
  readonly imports: ScannedImport[];
  /**
   * `imports`를 로컬 이름별로 나눈 색인이다(각 목록은 수집 순서). 식별자마다 import
   * 전체를 훑지 않게 recordImport가 `imports`와 함께 채운다 — 바인딩 수집 중의
   * 조회도 그때까지 수집된 import만 본다.
   */
  readonly importsByLocalName: Map<string, ScannedImport[]>;
  readonly namedExports: Map<string, BoundName>;
  readonly reexports: Map<string, {
    specifier: string;
    exportedName: string | 'default';
  }>;
  readonly counts: {
    dynamicModuleNames: number;
    dynamicComponentNames: number;
    dynamicMethodNames: number;
    untracedApiAccesses: number;
    escapedModuleReferences: number;
    untracedBindings: number;
  };
  /**
   * 바인딩·export가 값을 따라가는 식의 시작 토큰 위치다. 선언 초기값은 수집이 끝난 뒤 바인딩이 살아 있을
   * 때만 넣는다 — 재대입·같은 범위의 다른 선언으로 바뀐 바인딩은 그 초기값을 따라가지 않는다.
   */
  readonly trackedValueStarts: Set<number>;
  /** 선언문이 묶은 선언자 이름 토큰 위치다. 값 사용이 아니다. */
  readonly declaratorNames: Set<number>;
  /** `const { A } = NativeModules`로 이름별 바인딩을 만든 레지스트리 토큰 위치다. */
  readonly destructuredRegistrySources: Set<number>;
  /** 괄호 그룹(여는 위치)의 값이 원시값으로 소비되는지 기억한다. */
  readonly consumedGroups: Map<number, boolean>;
  /** 괄호 그룹(여는 위치) 깊이 0에 값을 다른 바인딩으로 넘기는 연산이 있는지 기억한다. */
  readonly divertingGroups: Map<number, boolean>;
  /** 바인딩·상대 import 이름별로 값이 추적을 벗어난 사용 횟수다(JsFileScan.identifierEscapes). */
  readonly identifierEscapes: Map<string, number>;
  /**
   * 매개변수가 가리는 토큰 구간의 이름별 색인이다. `function f(M) {…}`·`f(M) {…}`·
   * `(M) => {…}` 형태의 `{…}` 본문 구간과 매개변수 이름을 담는다. 블록 범위 선언과 함께 resolveLocal이
   * 더 안쪽 것을 고른다 — 이 구간 안의 더 안쪽 선언은 매개변수를 이기고, 매개변수는 바깥 선언을 가린다.
   */
  readonly paramShadows: ParamShadowIndex;
  /**
   * 매개변수 가림을 만든 괄호 목록의 여는 `(` 위치 → 함수 머리인지 정하지 못한 목록인지다(구조 분해 대입과 매개변수
   * 패턴을 가른다).
   */
  readonly parameterListOpens: ReadonlyMap<number, boolean>;
  /** 그 밖의 여는 괄호마다 한 번 내린 판정이다. 매개변수 목록이 아니라는 결과도 남긴다. */
  readonly parameterListResults: Map<number, 'certain' | 'tentative' | 'none'>;
  /** 구조 분해 패턴 괄호(여는 위치)마다 감싼 패턴을 따라 올라 닿는 첫 괄호의 계산 결과다(-1 없음). 한 번만 오른다. */
  readonly patternRoots: Map<number, number>;
  /** 괄호(여는 위치·for 머리 여부)마다 구조 분해 대입 대상인지의 판정 결과다. */
  readonly assignmentPatterns: Map<number, boolean>;
  /**
   * 이 파일이 선언한 로컬 이름이다(`function`·`class`·`const` 등). 위치별 판정은 declaredLocallyAt을 쓴다 —
   * `const`·`let`·`var` 선언은 블록 범위 표로, 함수·클래스 선언은 파일 전체로 본다.
   */
  readonly localNames: Set<string>;
  /** `function NAME`·`class NAME` 선언 이름이다. 범위를 계산하지 않아 파일 전체의 로컬 이름으로 본다. */
  readonly functionOrClassNames: Set<string>;
  /**
   * `const X = require('spec')`·`const {X} = require('spec')`의 이름별
   * specifier다. CJS 구조 분해로 가져온 Expo API를 import와 같은 규칙으로
   * 판정한다.
   */
  readonly requireSpecifiers: Map<string, string>;
  /** `requireSpecifiers`의 이름별 `require` 위치와, 초기값 전체가 그 식 하나임을 증명했는지다. */
  readonly requireEvidence: Map<string, { readonly requireAt: number; readonly proven: boolean }>;
  /** 수집 중 상수로 확정한 계산 이름이다. 동결 뒤 다시 읽는다(validateConstantNames). */
  readonly constantNames: ConstantName[];
  readonly overwritten: OverwrittenModules;
  /** `const X = require('spec')`처럼 초기값이 require 호출 하나인 이름의 specifier다(모듈 객체 판정용). */
  readonly requireModules: Map<string, string>;
  /**
   * Babel·TS 기본 import 변환(`X = _interopRequireDefault(require('spec'))`)의 이름 → specifier다. `X.default`가
   * 그 모듈의 기본 export다.
   */
  readonly interopDefaultModules: Map<string, string>;
  /** 네임스페이스 import의 이름 → specifier다(`import * as NAME`·`import X, * as NAME`). */
  readonly namespaceImports: ReadonlyMap<string, string>;
  /** `import * as NAME from 'react-native'`의 NAME 목록이다. */
  readonly reactNativeNamespaces: ReadonlySet<string>;
  /** 이름별 선언·재대입 기록이다(수집 순서). 수집이 끝나면 모듈 객체 이름의 것으로 모듈 객체 출처 표를 만든다. */
  readonly bindingEvents: Map<string, BindingEvent[]>;
  /**
   * 모듈 객체 출처 표다 — 이름별 지도(`requireSpecifiers`·`requireModules`·`interopDefaultModules`·import)가 모듈 객체로
   * 아는 이름의 선언을 `scopes`와 같은 범위로 넣고, 모듈 객체를 담은 선언에만 그 출처를 문자열 값(`literal`)으로 준다.
   * 그래서 위치의 이름을 차지한 선언이 모듈 객체인지를 블록 범위·`var` 끌어올림·재대입·매개변수 규칙으로 답한다.
   * 수집이 끝난 뒤에 만든다(수집 중에는 undefined다).
   */
  moduleObjectScopes?: ScopedBindingTable;
  /** 바인딩마다 들어온 값의 색인이다. 수집이 끝난 뒤에 만든다. */
  valueFlows?: ValueFlows;
  /** 모듈의 증거가 아닌 `require(…)`에서 온 값을 담은 바인딩이다(bindingNode). 수집이 끝난 뒤에 만든다. */
  rejectedApis?: ReadonlySet<string>;
  /** 수집 중 이름으로 읽은 브리지 API 호출이 만든 모듈 값과 그 API 이름의 위치다. 동결 뒤 다시 읽는다(validateApiReads). */
  readonly apiReads: { readonly value: BoundName; readonly index: number }[];
  /** 선언·재대입 수집이 끝나 `scopes`가 동결됐는지다. */
  bindingsFrozen: boolean;
  /** 선언 없는 `require` 대입이 있는지의 판정 결과다(loaderReplaced). 동결 뒤에 한 번 계산한다. */
  loaderReassigned?: boolean;
  readonly unstableAliasNames: ReadonlySet<string>;
  defaultExport?: BoundName;
}

/** 매개변수 이름이 가리는 토큰 구간(토큰 인덱스, 끝은 배타적)이다. */
export interface ParamShadow {
  readonly from: number;
  readonly to: number;
  readonly names: ReadonlySet<string>;
  /** 함수 머리인지 정하지 못한 목록(호출 뒤 다음 줄 블록일 수도 있다)의 가림인지다. */
  readonly uncertain?: true;
}

/**
 * 매개변수 가림 구간을 이름별로 모은 색인이다.
 *
 * 식별자마다 파일의 모든 가림 구간을 훑으면 함수가 많은 생성 코드에서 스캔이
 * 이차가 된다. 이름별 구간을 from 오름차순으로 두고 to의 앞쪽 최댓값을 함께
 * 저장해, "from ≤ index < to인 구간이 하나라도 있는가"를 이분 탐색 한 번으로
 * 답한다 — 구간 목록 전체를 훑는 판정과 결과가 같고 구간의 중첩 여부를 가정하지 않는다.
 * 가장 안쪽 구간의 시작(`innermostFrom`)은 구간이 중첩·분리일 때 감싼 구간을 건너뛰기 포인터로 따라 올라 찾고,
 * 그렇지 않은 이름은 구간을 훑는다. 정하지 못한 가림(`uncertain`)을 뺀 확실한 가림만의 색인도 둔다.
 */
export class ParamShadowIndex {
  readonly #all: ShadowRanges;
  readonly #certain: ShadowRanges;

  constructor(shadows: Iterable<ParamShadow>) {
    const list = [...shadows];
    this.#all = new ShadowRanges(list);
    this.#certain = list.some((shadow) => shadow.uncertain === true)
      ? new ShadowRanges(list.filter((shadow) => shadow.uncertain !== true))
      : this.#all;
  }

  /** 위치 `index`의 `name`이 어떤 매개변수 구간(정하지 못한 가림 포함)에 가려졌는지 판정한다. */
  has(name: string, index: number): boolean {
    return this.#all.has(name, index);
  }

  /** 위치 `index`의 `name`을 가린 가장 안쪽 매개변수 구간(정하지 못한 가림 포함)의 시작이다. 가리지 않으면 undefined다. */
  innermostFrom(name: string, index: number): number | undefined {
    return this.#all.innermostFrom(name, index);
  }

  /** `innermostFrom`과 같되 정하지 못한 가림을 뺀다. */
  innermostCertainFrom(name: string, index: number): number | undefined {
    return this.#certain.innermostFrom(name, index);
  }
}

/** 이름별 가림 구간 색인 하나다(ParamShadowIndex 참고). */
class ShadowRanges {
  readonly #byName = new Map<string, {
    readonly froms: number[];
    readonly tos: number[];
    readonly prefixMaxTo: number[];
    /** 감싼 구간(정렬 순번, 없으면 -1)과 건너뛰기 포인터다. 중첩·분리를 어기면 undefined다. */
    readonly forest?: { readonly parents: Int32Array; readonly jumps: Int32Array };
  }>();

  constructor(shadows: Iterable<ParamShadow>) {
    const rangesByName = new Map<string, { from: number; to: number }[]>();
    for (const shadow of shadows) {
      for (const name of shadow.names) {
        let ranges = rangesByName.get(name);
        if (ranges === undefined) {
          ranges = [];
          rangesByName.set(name, ranges);
        }
        ranges.push({ from: shadow.from, to: shadow.to });
      }
    }
    for (const [name, ranges] of rangesByName) {
      ranges.sort((left, right) => left.from - right.from || right.to - left.to);
      const froms: number[] = [];
      const tos: number[] = [];
      const prefixMaxTo: number[] = [];
      for (const { from, to } of ranges) {
        froms.push(from);
        tos.push(to);
        prefixMaxTo.push(Math.max(to, prefixMaxTo.at(-1) ?? to));
      }
      const forest = rangeForest(froms, tos);
      this.#byName.set(name, { froms, tos, prefixMaxTo, ...(forest === undefined ? {} : { forest }) });
    }
  }

  has(name: string, index: number): boolean {
    const ranges = this.#byName.get(name);
    if (ranges === undefined) return false;
    const count = startedBefore(ranges.froms, index);
    return count > 0 && ranges.prefixMaxTo[count - 1]! > index;
  }

  innermostFrom(name: string, index: number): number | undefined {
    const ranges = this.#byName.get(name);
    if (ranges === undefined) return undefined;
    const { froms, tos, forest } = ranges;
    let cursor = startedBefore(froms, index) - 1;
    if (forest === undefined) {
      let best: number | undefined;
      for (; cursor >= 0; cursor--) if (tos[cursor]! > index) best = Math.max(best ?? -Infinity, froms[cursor]!);
      return best;
    }
    while (cursor !== -1 && tos[cursor]! <= index) {
      const jump = forest.jumps[cursor]!;
      cursor = jump !== cursor && tos[jump]! <= index ? jump : forest.parents[cursor]!;
    }
    return cursor === -1 ? undefined : froms[cursor];
  }
}

/** 오름차순 시작 위치 중 `index` 이하인 것의 수다. */
function startedBefore(froms: readonly number[], index: number): number {
  let low = 0;
  let high = froms.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (froms[middle]! <= index) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * 시작 오름차순(같으면 바깥 먼저)으로 정렬한 반열린 구간의 감싼 구간과 사향 이진 건너뛰기 포인터다. 겹치기만 하는
 * 쌍이 있으면 undefined다.
 */
function rangeForest(froms: readonly number[], tos: readonly number[]):
  { readonly parents: Int32Array; readonly jumps: Int32Array } | undefined {
  const parents = new Int32Array(froms.length).fill(-1);
  const depths = new Int32Array(froms.length);
  const jumps = new Int32Array(froms.length);
  const stack: number[] = [];
  for (let index = 0; index < froms.length; index++) {
    while (stack.length > 0 && tos[stack.at(-1)!]! <= froms[index]!) stack.pop();
    const parent = stack.at(-1);
    if (parent === undefined) {
      jumps[index] = index;
    } else {
      if (tos[parent]! < tos[index]!) return undefined;
      parents[index] = parent;
      depths[index] = depths[parent]! + 1;
      const jump = jumps[parent]!;
      jumps[index] = depths[parent]! - depths[jump]! === depths[jump]! - depths[jumps[jump]!]! ? jumps[jump]! : parent;
    }
    stack.push(index);
  }
  return { parents, jumps };
}

/** 한 소스 텍스트를 스캔해 사실 후보·바인딩·계수를 모은다. */
function createBoundContext(source: string, tokenize = tokenizeJsSource): ScanContext {
  const tokens = tokenize(source);
  const namespaceImports = namespaceImportSpecifiers(tokens);
  const paramShadows = collectParamShadows(tokens);
  const context: ScanContext = {
    source,
    tokens,
    facts: [],
    memberCalls: [],
    scopes: new ScopedBindingTable(),
    registryScopes: new ScopedBindingTable(),
    registryCandidates: registryCandidateNames(tokens),
    registryReads: new Map(),
    registryEvents: [],
    interpolations: interpolationTokens(tokens),
    moduleBindings: new Map(),
    suspendedDeclarations: [],
    patternJumps: new Map(),
    imports: [],
    importsByLocalName: new Map(),
    namedExports: new Map(),
    reexports: new Map(),
    counts: {
      dynamicModuleNames: 0,
      dynamicComponentNames: 0,
      dynamicMethodNames: 0,
      untracedApiAccesses: 0,
      escapedModuleReferences: 0,
      untracedBindings: 0,
    },
    trackedValueStarts: new Set(),
    declaratorNames: new Set(),
    destructuredRegistrySources: new Set(),
    consumedGroups: new Map(),
    divertingGroups: new Map(),
    identifierEscapes: new Map(),
    paramShadows: new ParamShadowIndex(paramShadows),
    parameterListResults: new Map(),
    parameterListOpens: new Map(paramShadows.flatMap(({ from, uncertain }) =>
      (tokens[from]?.text === '(' ? [[from, uncertain === true] as const] : []))),
    patternRoots: new Map(),
    assignmentPatterns: new Map(),
    localNames: new Set(),
    functionOrClassNames: new Set(),
    requireSpecifiers: new Map(),
    requireEvidence: new Map(),
    bindingsFrozen: false,
    constantNames: [],
    apiReads: [],
    overwritten: { registry: false, entries: new Set(), methods: new Map(), importMethods: new Map(), namespaceMethods: [] },
    requireModules: new Map(),
    interopDefaultModules: new Map(),
    namespaceImports,
    reactNativeNamespaces: new Set([...namespaceImports].flatMap(([name, specifier]) =>
      specifier === 'react-native' ? [name] : [])),
    bindingEvents: new Map(),
    unstableAliasNames: new Set(tokens.filter((token, index) =>
      token.kind === 'identifier' && tokens[index - 1]?.text !== 'as' &&
      (!['(', '<'].includes(tokens[index + 1]?.text ?? '') ||
        ['function', '*'].includes(tokens[index - 1]?.text ?? '')))
      .map((token) => token.text)),
  };
  collectBindings(context);
  context.scopes.freeze();
  context.bindingsFrozen = true;
  context.moduleObjectScopes = moduleObjectTable(context);
  context.registryScopes = replayRegistryEvents(context);
  const flows = new ValueFlows(context);
  context.valueFlows = flows;
  context.rejectedApis = rejectedApiBindings(context, flows);
  const writes = withAliasWrites(context, flows, propertyWrites(context));
  const bindingWrites = writes.filter((write) => !noteRegistryWrite(context, write));
  const withdrawn = new Map<BoundName, boolean>();
  validateConstantNames(context, withdrawn);
  validateRegistryReads(context, withdrawn);
  validateApiReads(context, withdrawn);
  for (const write of bindingWrites) noteBindingWrite(context, write);
  withdrawExports(context, withdrawn);
  context.moduleBindings = context.scopes.moduleBindings();
  for (const start of context.scopes.trackedInitializerStarts()) context.trackedValueStarts.add(start);
  return context;
}

/** 보간이 있는 템플릿 토큰마다 보간 본문 조각을 다시 토큰화한다(조각은 원문 글자를 겹치지 않아 길이에 선형이다). */
function interpolationTokens(tokens: readonly JsToken[]): Map<number, JsToken[][]> {
  const result = new Map<number, JsToken[][]>();
  tokens.forEach((token, index) => {
    if (token.kind !== 'template' || token.value !== undefined) return;
    const segments = templateInterpolationCode(token.text).map(tokenizeJsSource).filter((segment) => segment.length > 0);
    if (segments.length > 0) result.set(index, segments);
  });
  return result;
}

/**
 * 레지스트리 출처 표의 후보 이름이다 — `NativeModules`와, 구조 분해 별칭 꼴(`NativeModules: NM`·`'NativeModules': NM`)
 * 뒤의 이름이다. 별칭이 아닌 자리의 같은 꼴(객체 리터럴 키)도 넣는다 — 넣어도 그 이름의 선언이 표에 더 들 뿐 값은
 * 레지스트리 출처가 있는 선언에만 붙는다.
 */
function registryCandidateNames(tokens: readonly JsToken[]): Set<string> {
  const names = new Set(['NativeModules']);
  for (let index = 0; index + 2 < tokens.length; index++) {
    const token = tokens[index]!;
    const key = token.kind === 'string' ? token.value : token.kind === 'identifier' ? token.text : undefined;
    const alias = tokens[index + 2]!;
    if (key === 'NativeModules' && tokens[index + 1]!.text === ':' && alias.kind === 'identifier') names.add(alias.text);
  }
  return names;
}

/**
 * 선언 하나가 react-native 레지스트리를 담았는지 출처로 판정한다 — react-native 모듈 객체에서 구조 분해한
 * `NativeModules`(`const { NativeModules: NM } = RN`, `const { NativeModules: NM } = require('react-native')`), 또는 이름이
 * `NativeModules`이고 초기값·구조 분해 원천이 `require('react-native')`인 선언이다(`const NativeModules =
 * require('react-native').NativeModules`, `const { NativeModules } = require('react-native')`). 원천 식별자는 구조 분해
 * 위치에서 판정한다.
 */
function isRegistryOrigin(context: ScanContext, name: string, origin: RegistryOrigin | undefined): boolean {
  if (origin === undefined) return false;
  if (origin.property === 'NativeModules' && origin.source !== undefined &&
    isReactNativeNamespace(context, origin.source.name, origin.source.index)) {
    return true;
  }
  if (origin.specifier !== 'react-native' || !requireProven(context, origin)) return false;
  if (origin.property !== undefined) return origin.property === 'NativeModules';
  return name === 'NativeModules' && (origin.member === undefined || origin.member === 'NativeModules');
}

/** 출처의 `require` 식이 초기값 전체이고, 그 `require`가 이 파일이 다시 선언한 이름이 아닌지 본다. */
function requireProven(context: ScanContext, origin: RegistryOrigin): boolean {
  return origin.unproven !== true && (origin.requireAt === undefined || !requireRedeclared(context, origin.requireAt));
}

/**
 * 위치의 `require`가 CommonJS 로더가 아닐 수 있는지 본다 — 매개변수·이 파일의 선언·값 import거나, 선언 없이 대입한 이름이다.
 * 테스트 대역을 돌려주는 함수일 수 있어 모듈의 증거가 아니다. 뒤에 오는 선언·대입은 수집이 끝나야 보이므로 최종 판정은
 * 동결 뒤에 다시 한다.
 */
function requireRedeclared(context: ScanContext, index: number): boolean {
  return isShadowed(context, 'require', index) || declaredLocallyAt(context, 'require', index) || loaderReplaced(context);
}

/**
 * 파일이 `require`를 import하거나, 어떤 선언·매개변수도 차지하지 않은 자리에서 다시 대입하는지 본다. 그 대입은 로더 자체를
 * 바꾸고 언제 실행되는지 모르므로 위치와 무관하게 파일 전체에 적용한다. 자기 범위의 `require`에 대입한 것은 그 범위의
 * 일이다. 동결 전에는 대입 대상을 정할 수 없어 import만 본다.
 */
function loaderReplaced(context: ScanContext): boolean {
  if (context.importsByLocalName.has('require') || context.namespaceImports.has('require')) return true;
  if (!context.bindingsFrozen) return false;
  context.loaderReassigned ??= (context.bindingEvents.get('require') ?? []).some((event) => event.kind === 'invalidate' &&
    !isShadowed(context, 'require', event.index) && !declaredLocallyAt(context, 'require', event.index));
  return context.loaderReassigned;
}

/**
 * 레지스트리 출처 표에 넣을 선언의 값이다 — 레지스트리 출처면 REGISTRY_VALUE, 그중 `require('react-native')`의 별칭 구조
 * 분해(`const { NativeModules: NM } = require('react-native')`)이고 그 이름이 표가 가리지 않는 자리에도 쓰이면
 * REGISTRY_AT_RISK_VALUE다.
 */
function registryValueFor(context: ScanContext, name: string, origin: RegistryOrigin | undefined): BoundName | undefined {
  if (!isRegistryOrigin(context, name, origin)) return undefined;
  const requireAlias = name !== 'NativeModules' && origin?.specifier === 'react-native' && origin.source === undefined;
  if (!requireAlias) return REGISTRY_VALUE;
  context.unshadowedCandidates ??= unshadowedCandidateNames(context);
  return context.unshadowedCandidates.has(name) ? REGISTRY_AT_RISK_VALUE : REGISTRY_VALUE;
}

/** 넓게 잡은 감싼 괄호를 따라 오르는 단계 상한이다. 넘으면 표가 가리지 않는 자리로 본다(세는 쪽). */
const UNSHADOWED_WALK_LIMIT = 64;

/**
 * 레지스트리 후보 이름 중 파일 어딘가에서 블록 범위 표가 가리지 않는 자리에 쓰이는 이름이다 — 식 본문 화살표 매개변수
 * (`NM => …`, `(a, NM) => …`, `({ NM }) => …`, 반환 타입이 붙은 `(NM): T => …`·`<T,>(NM: T): T => …`), `catch (NM)`·
 * `catch ({ NM })` 매개변수, `function NM`·`function* NM`(`async` 포함)·`class NM` 선언 이름이다. 넓게 본다(기본값 식 안 이름,
 * TS 함수 타입 `(NM: string) => void`의 이름도 넣는다 — 세는 쪽). 토큰을 한 번 훑고 후보 이름의 자리만 감싼 괄호를 오른다(단계
 * 상한 있음). 생성기 메서드 이름(`*NM() {}`)은 범위에 이름을 묶지 않아 넣지 않는다.
 */
function unshadowedCandidateNames(context: ScanContext): Set<string> {
  const { tokens } = context;
  const names = new Set<string>();
  tokens.forEach((token, index) => {
    if (token.kind !== 'identifier' || names.has(token.text) || !context.registryCandidates.has(token.text) ||
      ['.', '?.'].includes(tokens[index - 1]?.text ?? '')) {
      return;
    }
    const unshadowed = ['function', 'class'].includes(tokens[index - 1]?.text ?? '') ||
      (tokens[index - 1]?.text === '*' && tokens[index - 2]?.text === 'function') ||
      (tokens[index + 1]?.text === '=>' ? tokens[index + 2]?.text !== '{' : insideUnshadowedList(tokens, index));
    if (unshadowed) names.add(token.text);
  });
  return names;
}

/**
 * 위치를 감싼 첫 `(`가 식 본문 화살표의 매개변수 목록(반환 타입 주석 `): T =>` 포함)이거나 `catch` 목록인지 본다(패턴 괄호
 * `{`·`[`는 지나 오른다).
 */
function insideUnshadowedList(tokens: readonly JsToken[], index: number): boolean {
  let open = enclosingOpen(tokens, index);
  for (let steps = 0; open !== undefined && tokens[open]!.text !== '('; steps++) {
    if (steps > UNSHADOWED_WALK_LIMIT) return true;
    open = enclosingOpen(tokens, open);
  }
  if (open === undefined) return false;
  if (tokens[open - 1]?.text === 'catch') return true;
  const close = findMatching(tokens, open, '(', ')');
  if (close === undefined) return false;
  const arrow = tokens[close + 1]?.text === ':' ? returnTypeEnd(tokens, close + 2) : close + 1;
  // 반환 타입을 읽지 못하면(`): ((x: number) => void) => …`처럼 괄호로 감싼 함수 타입) 식 본문 화살표일 수 있다 — 넣는다(세는 쪽).
  if (arrow === undefined) return true;
  return tokens[arrow]?.text === '=>' && tokens[arrow + 1]?.text !== '{';
}

/**
 * 레지스트리 후보 선언이 react-native가 아닌 모듈의 require에서 왔으면 그 specifier다(`const NativeModules =
 * require('../BatchedBridge/NativeModules').default`, `const { NativeModules } = require('other-lib')`). 같은 것을 ES import로
 * 가져온 꼴처럼 다른 모듈에서 가져온 것이라 레지스트리인지 모른다(importedFromOtherModule). react-native의 require라도 초기값
 * 전체를 증명하지 못했으면(`require('react-native').NativeModules || mock`, 다시 선언한 `require`) 같은 처지다.
 */
function otherModuleRequire(context: ScanContext, name: string, origin: RegistryOrigin | undefined): string | undefined {
  if (origin?.specifier === undefined || isRegistryOrigin(context, name, origin)) return undefined;
  return name === 'NativeModules' || origin.property === 'NativeModules' ? origin.specifier : undefined;
}

/**
 * 수집 기록을 모든 import를 본 출처로 새 레지스트리 출처 표에 다시 넣고 동결한다. 수집 중 표는 그때까지 본 import로
 * 출처를 정했다 — 구조 분해 뒤에 온 `import RN from 'react-native'`도 여기서 반영한다. 기록은 후보 이름의 선언·재대입뿐이다.
 *
 * 레지스트리 선언 중 값이 살아남지 못한 것(같은 범위에 레지스트리가 아닌 같은 이름 선언이 있거나, 재대입됐거나, 범위를
 * 가를 수 없는 이름)은 하나씩 범위 밖 참조로 센다 — 모듈 바인딩의 초기값을 세는 것과 같다. 그 바인딩의 접근은 레지스트리로
 * 읽지 않으므로(`var` 재선언 앞의 접근은 실제로 레지스트리일 수 있다) 조용히 사라지지 않게 한다.
 */
function replayRegistryEvents(context: ScanContext): ScopedBindingTable {
  const table = new ScopedBindingTable(true);
  let registryDeclarations = 0;
  context.registryEvents.forEach((event) => {
    if (event.kind === 'invalidate') {
      table.invalidate(event.name, event.index, event.floor, event.certainFloor);
      return;
    }
    // 표의 추적 초기값 위치를 선언 번호로 써서 동결 뒤 값이 살아남은 레지스트리 선언을 가린다. 다른 모듈 require에서 온
    // 선언은 그 specifier를 문자열 값(`literal`) 자리에 둔다 — 이 표에는 문자열 상수가 없고, 모듈 값·`hidesModule` 판정에 닿지
    // 않는다(importedFromOtherModule만 읽는다). 원천이 이름으로만 모듈 객체인 구조 분해는 REGISTRY_AT_RISK_VALUE로 넣고, 이름으로
    // 레지스트리를 읽던 때처럼 값이 살아남지 못하면(재대입·같은 범위의 다른 값 재선언) 그 선언도 하나 센다.
    const nameOnly = nameOnlyRegistrySource(context, event.origin);
    const value = registryValueFor(context, event.input.name, event.origin) ?? (nameOnly ? REGISTRY_AT_RISK_VALUE : undefined);
    const other = otherModuleRequire(context, event.input.name, event.origin);
    table.declare(value === REGISTRY_VALUE || (nameOnly && value === REGISTRY_AT_RISK_VALUE)
      ? { ...event.input, value, initializerStart: registryDeclarations++ }
      : value !== undefined ? { ...event.input, value } : other === undefined ? event.input : { ...event.input, literal: other });
  });
  table.freeze();
  context.counts.escapedModuleReferences += registryDeclarations - table.trackedInitializerStarts().length;
  return table;
}

/**
 * 레지스트리 구조 분해(`const { NativeModules } = RN`·`{ NativeModules: NM } = RN`)의 원천 식별자가 이름으로는 react-native
 * 모듈 객체지만 그 위치에서는 아닌지 본다 — 다른 함수의 `require('react-native')` 선언과 이름만 같은 대역·재대입한 바인딩·선언
 * 없는 전역이거나, 어느 선언인지 정하지 못한 위치다. 전에는 이름으로 레지스트리를 읽어 그 이름의 쓰임마다 사실을 냈다. 이제
 * 그 선언에 REGISTRY_AT_RISK_VALUE를 줘 레지스트리로 읽지 않되, 쓰임(멤버 접근·계산 접근·값으로 넘긴 이름, 재대입 뒤 접근)과
 * 거기서 만든 바인딩의 쓰임을 하나씩 `js-binding-scope:` 첫 수로 센다 — 한 번만 세면 여러 사실이 수 하나로 줄어든다. 확실한
 * 매개변수가 차지한 원천은 인자라 세지 않는다(전에도 레지스트리가 아니었다). 정하지 못한 목록의 매개변수나 매개변수 구간 안의
 * 더 안쪽 선언이 차지한 원천은 이름 판정의 매개변수 검사(isShadowed)가 레지스트리로 읽지 않았지만 모듈 객체일 수 있어 센다.
 */
function nameOnlyRegistrySource(context: ScanContext, origin: RegistryOrigin | undefined): boolean {
  if (origin?.property !== 'NativeModules' || origin.source === undefined) return false;
  const { name, index } = origin.source;
  return !certainlyParameter(context, name, index) && reactNativeNamespaceName(context, name) &&
    !isReactNativeNamespace(context, name, index);
}

/**
 * 위치의 이름을 확실한 매개변수가 차지하는지 본다 — 함수 머리인지 정하지 못한 목록(`wrap(RN)` 뒤 다음 줄 블록)은 매개변수가
 * 아닐 수 있고, 매개변수 구간 안의 더 안쪽 선언(이름 있는 함수식 본문의 `const RN = require('react-native')`)은 매개변수를
 * 이긴다. 둘 다 아니고 확실한 매개변수가 차지하면 그 위치의 값은 인자다.
 */
function certainlyParameter(context: ScanContext, name: string, index: number): boolean {
  const certainFloor = context.paramShadows.innermostCertainFrom(name, index);
  if (certainFloor === undefined) return false;
  const resolution = context.scopes.resolve(name, index, certainFloor);
  return resolution.claimed && resolution.parameter === true;
}

/**
 * 위치의 레지스트리 이름을 레지스트리 출처 표로 해석한다 — `resolveLocal`과 같은 매개변수 규칙(정하지 못한 목록이면 그
 * 목록이 없을 때의 해석도 본다)이다. 값이 있으면 그 위치를 차지한 선언이 레지스트리를 담았고, `hidesModule`이면 레지스트리
 * 선언이 정하지 못하게 관여한다.
 */
function resolveRegistry(context: ScanContext, name: string, index: number): ScopedResolution {
  return resolveIn(context, context.registryScopes, name, index);
}

/** 수집 중 레지스트리 접근으로 읽은 자리 `start`의 기록을 돌려준다(없으면 만든다). */
function registryRead(context: ScanContext, start: number): RegistryRead {
  let read = context.registryReads.get(start);
  if (read === undefined) {
    read = { values: [], facts: [], patternEntries: 0, nestedEscapes: 0 };
    context.registryReads.set(start, read);
  }
  return read;
}

/** 레지스트리 접근 자리 `start`에서 만든 모듈 값을 기록하고 돌려준다(동결 뒤 레지스트리가 아니면 거둔다). */
function registryValue(context: ScanContext, start: number, value: BoundName): BoundName {
  return recordRegistryValue(registryRead(context, start), value);
}

/** 레지스트리 자리의 기록에 그 자리에서 만든 모듈 값을 더하고 돌려준다. */
function recordRegistryValue(read: RegistryRead, value: BoundName): BoundName {
  read.values.push(value);
  return value;
}

/**
 * 수집 중 레지스트리 접근으로 읽은 `NativeModules` 자리를 모든 선언·재대입·import를 본 판정으로 정한다. 수집 중에는 뒤에
 * 오는 것을 모른다 — 같은 함수에서 뒤에 끌어올린 `var NativeModules = mock`, 다른 함수의 재대입, 뒤에 온 다른 모듈·
 * react-native import나 `function NativeModules`. 그 자리가 레지스트리가 아니면 그 자리에서 만든 바인딩(별칭 포함)·export·
 * 사실을 거둔다. 레지스트리일 수도 있으면(정하지 못한 관여) 거둔 바인딩의 쓰임을 센다 — 자리 자체는 두 번째 순회가 센다.
 */
function validateRegistryReads(context: ScanContext, withdrawnValues: Map<BoundName, boolean>): void {
  const withdrawnFacts = new Set<ScannedFact>();
  for (const [start, read] of context.registryReads) {
    if (isNativeModulesRegistry(context, 'NativeModules', start)) {
      // 레지스트리는 맞지만 파일이 항목을 대역으로 바꿨으면 거기서 꺼낸 값은 네이티브 모듈이 아닐 수 있다.
      for (const value of read.values) {
        if (registryEntryOverwritten(context, value)) context.scopes.withdraw(value, true, withdrawnValues);
      }
      for (const fact of read.facts) {
        if (!context.overwritten.registry && (fact.dynamic || !context.overwritten.entries.has(fact.channel))) continue;
        withdrawnFacts.add(fact);
        if (fact.dynamic) context.counts.dynamicModuleNames--;
        context.counts.escapedModuleReferences++;
      }
      continue;
    }
    // 다른 모듈(ES import·require)에서 가져온 NativeModules는 대역일 수도 레지스트리를 다시 내보낸 것일 수도 있다
    // (react-native 내부의 `require('../BatchedBridge/NativeModules')`) — 정하지 못한 것으로 보고 그 바인딩의 쓰임을 센다.
    const otherModule = importedFromOtherModule(context, 'NativeModules', start);
    const uncertain = otherModule || registryUndecided(context, 'NativeModules', start);
    for (const value of read.values) context.scopes.withdraw(value, uncertain, withdrawnValues);
    for (const fact of read.facts) {
      withdrawnFacts.add(fact);
      if (fact.dynamic) context.counts.dynamicModuleNames--;
    }
    // 레지스트리가 아닌 것이 확실하면 중첩 패턴(`{ Camera: { take } }`)으로 센 범위 밖 참조도 거둔다.
    if (!uncertain) context.counts.escapedModuleReferences -= read.nestedEscapes;
    // 다른 모듈에서 가져온 원천의 구조 분해는 꺼낸 이름마다 출처 모름으로 센다(멤버 접근은 두 번째 순회가 센다).
    if (read.patternEntries > 0 && otherModule) context.counts.untracedApiAccesses += read.patternEntries;
  }
  if (withdrawnFacts.size > 0) {
    const kept = context.facts.filter((fact) => !withdrawnFacts.has(fact));
    context.facts.length = 0;
    for (const fact of kept) context.facts.push(fact);
  }
}

/**
 * 수집 중 상수로 확정한 계산 이름을 모든 선언·재대입을 본 해석으로 다시 읽는다. 그 상수가 뒤에서 재대입됐거나(클로저가
 * 나중에 불리면 다른 모듈이다) 다른 선언이 차지했으면 그 이름으로 만든 모듈 값과 별칭을 거두고, 그 쓰임을 센다. 마지막
 * 대입 값으로 바꾸지 않는다 — 어느 값일 때 읽는지는 실행 순서에 달렸다.
 */
function validateConstantNames(context: ScanContext, withdrawnValues: Map<BoundName, boolean>): void {
  for (const { value, index, literal } of context.constantNames) {
    const resolution = resolveLocal(context, context.tokens[index]!.text, index);
    if (resolution.claimed && resolution.literal === literal) continue;
    context.scopes.withdraw(value, true, withdrawnValues);
  }
}

/**
 * 수집 중 이름으로 읽은 브리지 API 호출(`const M = requireNativeModule('A')`)의 모듈 값을 모든 선언을 본 판정으로 다시
 * 확인한다. 그 API가 모듈의 증거가 아닌 `require(…)`에서 왔으면 값을 거두고 그 쓰임을 센다.
 */
function validateApiReads(context: ScanContext, withdrawnValues: Map<BoundName, boolean>): void {
  for (const { value, index } of context.apiReads) {
    if (apiFromRejectedRequire(context, index)) context.scopes.withdraw(value, true, withdrawnValues);
  }
}

/** 이름만으로 읽는 브리지 API다. `NativeModules`는 레지스트리 출처 표가 따로 판정한다. */
const namedApis = new Set(['TurboModuleRegistry', ...moduleImportCalls, ...componentRequireCalls]);

/**
 * 위치 `index`의 브리지 API 이름이 모듈의 증거가 아닌 `require(…)`에서 꺼낸 값인지 본다(수집이 끝난 뒤에만 부른다). 그
 * 값은 테스트 대역일 수 있어 네이티브 모듈 조회로 읽지 않는다. 그 위치를 차지한 바인딩만 본다 — 다른 함수의 같은 이름은
 * 상관없다.
 */
function apiFromRejectedRequire(context: ScanContext, index: number): boolean {
  const name = context.tokens[index]!.text;
  return context.valueFlows!.keysAt(name, index).some((key) => context.rejectedApis!.has(bindingNode(name, key)));
}

/** 식이 낼 수 있는 값 하나의 경로다 — 첫 식별자나 `require(…)`에서 멤버를 따라간다. */
interface ValuePath {
  /** 첫 식별자(또는 `require`) 위치다. */
  readonly base: number;
  /** 경로의 속성 이름이다. 호출·import 변환을 거쳤거나 너무 길어 속성 경로로 적을 수 없으면 없다. */
  readonly members?: readonly string[];
  /** 식의 결과가 될 수 있는지다. 조건·`&&` 왼쪽·산술식의 피연산자는 아니다. */
  readonly result: boolean;
  /** 식의 맨 앞에 있지만 식 전체는 아닌지다(`require('spec') && mock`). */
  readonly partial: boolean;
}

/** 읽을 식 하나다. 감싼 괄호 뒤에 붙은 멤버와, 그 괄호가 식 전체에서 놓인 자리를 함께 싣는다. */
interface PendingValue {
  readonly at: number;
  readonly members: readonly string[] | undefined;
  readonly result: boolean;
  readonly leading: boolean;
  readonly grouped: boolean;
}

/** 값 경로에 적는 속성 수 상한이다. 가장 긴 쓰기 경로(모듈 객체·`default`·레지스트리·모듈·메서드)보다 짧지 않다. */
const MAX_VALUE_MEMBERS = 5;

/** 두 속성 경로를 잇는다. */
function joinMembers(left: readonly string[] | undefined, right: readonly string[] | undefined): readonly string[] | undefined {
  if (left === undefined || right === undefined || left.length + right.length > MAX_VALUE_MEMBERS) return undefined;
  return right.length === 0 ? left : [...left, ...right];
}

/** 피연산자 `end` 뒤의 멤버 접근·호출·non-null을 읽는다. 호출을 거친 값은 속성 경로가 아니다. */
function readMemberSuffix(context: ScanContext, from: number): { readonly members: readonly string[] | undefined; readonly end: number } {
  const { tokens } = context;
  let members: string[] | undefined = [];
  for (let end = from; ;) {
    const next = tokens[end + 1]?.text;
    const member = tokens[end + 2];
    if ((next === '.' || next === '?.') && (member?.kind === 'identifier' || member?.kind === 'keyword')) {
      members?.push(memberName(member));
      end += 2;
      continue;
    }
    if (next === '!') {
      end++;
      continue;
    }
    let open = next === '?.' ? end + 2 : end + 1;
    const typeClose = valueTypeArgumentsEnd(tokens, open);
    if (typeClose !== undefined) {
      // `make<A, B>()`와 `make<A, B>?.()`·`make<A, B>!()`의 여는 괄호다.
      const call = ['?.', '!'].includes(tokens[typeClose + 1]?.text ?? '') ? typeClose + 2 : typeClose + 1;
      if (tokens[call]?.text === '(') open = call;
    }
    const text = tokens[open]?.text;
    const close = text === '[' ? findMatching(tokens, open, '[', ']') : text === '(' ? findMatching(tokens, open, '(', ')') : undefined;
    if (close === undefined) return { members, end };
    if (text === '[') members?.push(elementName(context, open, close));
    else members = undefined;
    end = close;
  }
}

/** 토큰 열마다 한 번 만든, 바로 안에 `,`가 있는 여는 괄호의 집합이다. */
const commaGroupTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** 바로 안에 `,`가 있는 여는 괄호 위치다. */
function commaGroups(tokens: readonly JsToken[]): ReadonlySet<number> {
  let groups = commaGroupTables.get(tokens);
  if (groups === undefined) {
    groups = new Set(tokens.flatMap((token, index) => (token.text === ',' ? [enclosingOpen(tokens, index) ?? -1] : [])));
    commaGroupTables.set(tokens, groups);
  }
  return groups;
}

/** 식의 값을 나누는 연산자다. 그 밖의 연산자는 피연산자와 다른 새 값을 만든다. */
const valueSeparators = new Set(['=', '||=', '&&=', '??=', '||', '&&', '??', '?', ':']);

/** 식을 끝내는 토큰이다(괄호 안의 `,`는 앞 값을 버리고 이어진다). */
const valueTerminators = new Set([',', ';', ')', ']', '}']);

/** 중첩 제네릭의 `>>`·`>>>`도 닫는 값으로 읽은 typeArgumentsEnd다. */
function balancedTypeArguments(tokens: readonly JsToken[], open: number): number | undefined {
  return typeArgumentsEnd(tokens, open, true);
}

/**
 * `<`(위치 `open`)와 짝이 맞는 `>` 위치다. 바로 안의 `?`는 조건 타입(`extends`)이나 Flow의 `?T`의 것, `:`는 조건 타입의 `?`의
 * 것이어야 한다 — 아니면 비교 뒤의 삼항(`a < 31 ? b : c > (d)`)이므로 undefined다. 안쪽 괄호의 `?`는 선택 매개변수·속성·튜플
 * 요소의 표시일 수도 있다.
 */
function typeArgumentsEnd(tokens: readonly JsToken[], open: number, nestedShifts = false): number | undefined {
  const close = skipTypeArguments(tokens, open, nestedShifts);
  if (close === undefined) return undefined;
  const levels = [{ bracket: '', conditions: 0, branches: 0 }];
  for (let at = open + 1; at < close; at++) {
    const { text } = tokens[at]!;
    const level = levels.at(-1)!;
    const inner = levels.length > 1;
    if (bracketPairs.has(text)) levels.push({ bracket: text, conditions: 0, branches: 0 });
    else if (text === ')' || text === ']' || text === '}') levels.pop();
    else if (text === 'extends') level.conditions++;
    else if (text === '?') {
      if (!completesType(tokens, at - 1) || (inner && marksOptional(tokens, at, level.bracket))) continue;
      if (--level.conditions < 0) return undefined;
      level.branches++;
    } else if (text === ':' && --level.branches < 0 && !inner) return undefined;
  }
  return close;
}

/** 안쪽 괄호에서 선택 표시 `?` 뒤에 오는 토큰이다(`(a?: T)`, `[T?]`, `{ a?; b? }`). */
const optionalMarkFollowers = new Set([':', ',', ')', ']', '}', ';']);

/**
 * 여는 괄호 `bracket` 바로 안의 `?`(위치 `mark`)가 삼항이 아니라 선택 표시인지 본다. 메서드(`a?()`·`a?<T>()`)와 줄바꿈으로 끝나는 멤버는
 * 객체 타입에만 있고, 그때 `?` 앞은 멤버의 이름이다. 배열·쉼표식의 `[0, a?⏎1 : 2]`·`[a?(1) : 2]`는 삼항이다.
 */
function marksOptional(tokens: readonly JsToken[], mark: number, bracket: string): boolean {
  if (optionalMarkFollowers.has(tokens[mark + 1]!.text)) return true;
  if (bracket !== '{' || !(['(', '<'].includes(tokens[mark + 1]!.text) || breaksBefore(tokens, mark + 1))) return false;
  return startsTypeMember(tokens, memberNameStart(tokens, mark - 1));
}

/** 위치 `end`에서 끝나는 멤버 이름의 시작이다. 계산 이름(`['a']`)은 여는 `[`다. */
function memberNameStart(tokens: readonly JsToken[], end: number): number {
  return tokens[end]?.text === ']' ? openingOf(tokens, end) ?? end : end;
}

/**
 * 값 식의 `<`(위치 `open`)가 타입 인수나 타입 매개변수(`make<A, B>(x)`, `` tag<A, B>`…` ``, `make<A, B>`, `<T, U>(x) => x`)를
 * 열면 닫는 `>` 위치다. 그 안의 `,`는 값을 나누지 않는다. `>` 뒤의 `?.`·`as`·`satisfies`와 non-null `!`도 타입 인수를 받은 값에
 * 이어지고, 피연산자를 시작할 수 없는 이항 연산자(`===`·`instanceof` 등) 앞의 `>`도 타입 인수를 닫는다. 짝이 없거나 뒤에 다른
 * 피연산자가 오면(`a < b`, `a < b > c`, `a < b > -1`, `a < b > !c`) 비교 연산이므로 undefined다.
 */
function valueTypeArgumentsEnd(tokens: readonly JsToken[], open: number): number | undefined {
  if (!typeOpeners.has(tokens[open]?.text ?? '')) return undefined;
  const close = balancedTypeArguments(tokens, open);
  if (close === undefined) return undefined;
  const next = tokens[close + 1];
  const after = tokens[close + 2]?.text ?? ';';
  const ends = (text: string) => valueSeparators.has(text) || valueTerminators.has(text);
  // 줄이 바뀌면 `>` 뒤에 피연산자를 새로 시작하는 토큰이 와도 식은 타입 인수에서 끝난다(TypeScript와 같은 규칙).
  if (next !== undefined && breaksBefore(tokens, close + 1) && !['<', '<<', '>', '+', '-'].includes(next.text)) return close;
  // 화살표·함수의 반환 타입(`(): Map<A, B> =>`, `function (): Map<A, B> {`)과 배열 타입(`Map<A, B>[]`)이다.
  if (next !== undefined && (next.text === '=>' || (next.text === '[' && after === ']') ||
    (next.text === '{' && (returnTypeParamsClose(tokens, close + 1) ?? open) < open))) return close;
  return next === undefined || next.text === '(' || binaryOnlyOperators.has(next.text) ||
    (next.text === '.' && tokens[close + 2]?.kind === 'identifier') || next.kind === 'template' || ends(next.text) ||
    (assertionKeywords.has(next.text) && !ends(after)) ||
    (next.text === '!' && (['(', '?.', '.', '['].includes(after) || assertionKeywords.has(after) || ends(after))) ? close : undefined;
}

/** 식을 시작할 수 없는 이항 연산자와 선택 접근이다. 단항이나 리터럴로도 읽히는 `+`·`-`·`!`·`/`·`<`는 뺀다. */
const binaryOnlyOperators = new Set([
  '?.', '===', '!==', '==', '!=', 'instanceof', 'in', '<=', '>=', '*', '%', '**', '&', '|', '^',
]);

/** 값 식의 `<`(위치 `open`)가 여는 타입 인수와 바로 뒤에 붙은 단언(`make<A, B> as Factory`)의 마지막 위치다. 비교 연산이면 undefined다. */
function valueAnglesEnd(tokens: readonly JsToken[], open: number): number | undefined {
  const close = valueTypeArgumentsEnd(tokens, open);
  return close !== undefined && assertionKeywords.has(tokens[close + 1]?.text ?? '') && !breaksBefore(tokens, close + 1) ? assertionEnd(tokens, close + 2) - 1 : close;
}

/** 위치 `from`부터 깊이 0의 값 구분 연산자나 식의 끝까지 건너뛴다. */
function skipToValueSeparator(tokens: readonly JsToken[], start: number, from: number): number {
  let at = from;
  for (; at < tokens.length; at++) {
    const { text } = tokens[at]!;
    if (at > start && isAssertionKeyword(tokens, at)) {
      at = assertionEnd(tokens, at + 1) - 1;
      continue;
    }
    const anglesEnd = valueAnglesEnd(tokens, at);
    if (anglesEnd !== undefined) {
      at = anglesEnd;
      continue;
    }
    if (valueSeparators.has(text) || valueTerminators.has(text) || text === '=>' || endsByLineBreak(tokens, start - 2, at, 0)) break;
    if (tokens[at]!.kind === 'keyword' && (text === 'function' || text === 'class')) {
      // 함수의 반환 타입 `:`는 값을 나누지 않는다.
      at = functionBodyEnd(tokens, at) ?? at;
      continue;
    }
    const pair = bracketPairs.get(text);
    if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? tokens.length;
  }
  return Math.min(at, tokens.length);
}

/** 타입 뒤에 오면 단언이 끝나고 값 연산이 이어지는 토큰이다. 타입 안에서는 타입의 시작이나 접두사 자리에만 온다. */
const assertionOperators = new Set([
  '==', '===', '!=', '!==', '<=', '>', '>=', '+', '-', '*', '/', '%', '**', '<<', '>>', '>>>', '^', 'instanceof', 'in', '(',
]);

/** 타입 인수를 여는 토큰이다. `<<`는 첫 인수가 제네릭 함수 타입일 때다. */
const typeOpeners = new Set(['<', '<<']);

/** 값 뒤에 타입을 붙이는 단언 키워드다. */
const assertionKeywords = new Set(['as', 'satisfies']);

/** 이름처럼 보여도 뒤에 새 타입이나 제네릭 화살표가 시작되는 낱말이다. */
const typePrefixWords = new Set(['as', 'satisfies', 'extends', 'is', 'asserts', 'keyof', 'infer', 'readonly', 'unique', 'async']);

/** 뒤에 항상 피연산자 타입이나 이름이 오는 타입 연산자다. 바로 뒤의 `as`·`satisfies`는 단언이 아니라 그 피연산자다(`keyof as`). */
const typeOperators = new Set(['keyof', 'unique', 'readonly', 'infer', 'asserts']);

/** 위치 `at`이 타입이나 피연산자의 끝이 될 수 있는지 본다. 아니면 다음 토큰은 새 타입의 시작이다(`<T>(x: T) => T`, Flow의 `?T`). */
function completesType(tokens: readonly JsToken[], at: number): boolean {
  const token = tokens[at];
  if (typePrefixWords.has(token?.text ?? '') && !['.', '?.'].includes(tokens[at - 1]?.text ?? '')) {
    // `typeof` 뒤의 낱말은 값의 이름이라 타입 조회를 끝낸다(`typeof async`).
    if (tokens[at - 1]?.text === 'typeof' && !['.', '?.'].includes(tokens[at - 2]?.text ?? '')) return true;
    // 뒤에 타입이 올 수 없는 연산자가 오면 그 낱말이 타입의 이름이다(`C as is === x`).
    const next = tokens[at + 1]?.text ?? '';
    if (token!.text === 'extends') return false;
    // 술어의 `asserts`는 같은 줄의 이름 앞에만 온다. 줄이 바뀌면 타입의 이름이다(`1 as asserts⏎`).
    if (token!.text === 'asserts' && breaksBefore(tokens, at + 1)) return true;
    if (binaryOnlyOperators.has(next)) return true;
    // 뒤에 단언이 이어지면 타입이 시작될 자리의 낱말만 이름이다(`A extends B ? C : is as T`).
    if (assertionKeywords.has(next)) {
      return !typeOperators.has(token!.text) && (!isOperandEnd(tokens[at - 1]) || typePrefixWords.has(tokens[at - 1]!.text));
    }
    if (next !== '?' && (next === '(' || !assertionOperators.has(next))) return false;
    // 타입에는 `async` 접두어가 없다. 다른 낱말은 타입이 시작될 자리에 있을 때 이름이다(`T extends is ? A : B`). 앞에 이름이
    // 있으면 접두어다(`x is ?T`).
    const before = tokens[at - 1];
    return token!.text === 'async' || !isOperandEnd(before) || typePrefixWords.has(before!.text);
  }
  return isOperandEnd(token) || isBindingIdentifier(token) || plainTypeNames.has(token?.text ?? '') || ['>', '>>', '>>>', '}'].includes(token?.text ?? '');
}

/**
 * 타입 안의 `<`(위치 `open`)가 여는 타입 인수·타입 매개변수의 마지막 위치다. 타입 이름 뒤에서 짝 `>`로 닫힐 때만 타입 인수이고,
 * 그 밖에 끝난 타입 뒤의 `<`는 값의 비교이므로 undefined다. 함수 타입(`<T>(x: T) => T`)은 매개변수 목록까지 지난다.
 */
function typeAnglesEnd(tokens: readonly JsToken[], from: number, open: number): number | undefined {
  const previous = tokens[open - 1];
  const starts = open === from || !completesType(tokens, open - 1);
  const named = isBindingIdentifier(previous) && previous!.line === tokens[open]!.line &&
    (!plainTypeNames.has(previous!.text) || ['.', 'typeof'].includes(tokens[open - 2]?.text ?? ''));
  if (!starts && !named) return undefined;
  const close = balancedTypeArguments(tokens, open);
  if (close === undefined || !starts || tokens[close + 1]?.text !== '(') return close;
  return findMatching(tokens, close + 1, '(', ')');
}

/**
 * `as`·`satisfies` 뒤 타입(시작 위치 `from`)의 다음 위치다. 타입 인수 `<…>`와 괄호 안의 `,`·`=>`·`?`는 타입의 일부다.
 * 조건 타입(`A extends B ? C : D`)의 `?`·`:`도 지난다. 타입 인수가 아닌 `<`는 값의 비교이므로 거기서 끝난다.
 */
function assertionEnd(tokens: readonly JsToken[], from: number): number {
  let ends = assertionEndTables.get(tokens);
  if (ends === undefined) assertionEndTables.set(tokens, ends = new Map());
  // 이어진 단언은 모두 같은 곳에서 끝난다. 한 번 읽은 끝을 뒤 단언의 시작에도 남겨 다시 훑지 않는다.
  const starts = [from];
  const end = ends.get(from) ?? readAssertionEnd(tokens, from, starts, ends);
  for (const start of starts) ends.set(start, end);
  return end;
}

/** 토큰 열마다 읽은 단언 타입의 시작 → 다음 위치다. */
const assertionEndTables = new WeakMap<readonly JsToken[], Map<number, number>>();

/** 단언의 조건 타입이 쓴 `:`이다. 뒤의 이름은 값이 아니다. */
const typeColons = new WeakSet<JsToken>();

/** assertionEnd의 판독이다. 지나온 뒤 단언의 타입 시작을 `starts`에 더하고, 그중 이미 읽은 것이 있으면 `known`의 끝을 쓴다. */
function readAssertionEnd(tokens: readonly JsToken[], from: number, starts: number[], known: ReadonlyMap<number, number>): number {
  let conditions = 0;
  let branches = 0;
  for (let at = from; at < tokens.length; at++) {
    const { text } = tokens[at]!;
    if (text === ';' || text === ')' || text === ']' || text === '}') return at;
    if (text === '?' && conditions > 0) {
      conditions--;
      branches++;
      continue;
    }
    if (text === ':' && branches > 0) {
      branches--;
      typeColons.add(tokens[at]!);
      continue;
    }
    if (text === ',' || valueSeparators.has(text) || (at > from && endsTypeByLineBreak(tokens, at)) || isLoopSeparator(tokens, at)) return at;
    const previous = tokens[at - 1];
    if (typeOpeners.has(text)) {
      const close = typeAnglesEnd(tokens, from, at);
      if (close === undefined) return at;
      at = close;
      continue;
    }
    if (at > from && assertionOperators.has(text) && completesType(tokens, at - 1) && !(text === '(' && previous!.text === 'import')) return at;
    if (text === 'extends') conditions++;
    if (at > from && branches === 0 && assertionKeywords.has(text) && previous!.text !== '.' && completesType(tokens, at - 1)) {
      // 다음 단언은 새 타입을 연다.
      const end = known.get(at + 1);
      if (end !== undefined) return end;
      starts.push(at + 1);
      conditions = 0;
    }
    const pair = bracketPairs.get(text);
    if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? tokens.length;
  }
  return tokens.length;
}

/**
 * 화살표 함수 본문(`=>` 다음 위치 `from`)의 다음 위치다. 식 본문은 그 안의 삼항까지 지난다. 본문 안의 반환 타입을 적은 화살표
 * 함수(`() => (x): T => y`)는 그 `:`까지 지난다. `ternary`면 이 화살표는 삼항의 참 갈래라 뒤에 그 삼항의 `:`가 있어야 한다 —
 * 모자란 만큼 뒤쪽의 반환 타입 후보 `:`를 삼항의 것으로 되돌린다(`flag ? () => (x) : y => z`).
 */
function arrowBodyEnd(tokens: readonly JsToken[], from: number, ternary: boolean): number {
  if (tokens[from]?.text === '{') return (findMatching(tokens, from, '{', '}') ?? tokens.length) + 1;
  let ternaries = 0;
  // 본문에서 만난 삼항의 `?`·`:`와 반환 타입 후보의 `:`다.
  const marks: { readonly at: number; readonly kind: '?' | ':' | 'typed' }[] = [];
  let at = from;
  for (; at < tokens.length; at++) {
    const { text } = tokens[at]!;
    if (text === ':') {
      const arrow = returnTypedArrow(tokens, at, false);
      if (arrow === undefined) {
        if (ternaries === 0) return at;
        ternaries--;
        marks.push({ at, kind: ':' });
        continue;
      }
      marks.push({ at, kind: 'typed' });
      at = tokens[arrow + 1]?.text === '{' ? (findMatching(tokens, arrow + 1, '{', '}') ?? tokens.length) : arrow;
      continue;
    }
    if (valueTerminators.has(text) || startsClause(tokens[at]!) || endsByLineBreak(tokens, from - 2, at, 0)) break;
    if (text === '?') {
      ternaries++;
      marks.push({ at, kind: '?' });
    } else if (isAssertionKeyword(tokens, at)) at = assertionEnd(tokens, at + 1) - 1;
    else if (typeOpeners.has(text)) at = valueAnglesEnd(tokens, at) ?? at;
    else if (tokens[at]!.kind === 'keyword' && (text === 'class' || text === 'function')) at = functionBodyEnd(tokens, at) ?? at;
    const pair = bracketPairs.get(text);
    if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? tokens.length;
  }
  let kept = ternary ? marks.filter(({ kind }) => kind === 'typed').length - ternaries - 1 : marks.length;
  let depth = 0;
  for (const mark of marks) {
    if (mark.kind === '?') depth++;
    else if (mark.kind === 'typed' && kept-- > 0) continue;
    else if (depth-- === 0 && ternary) return mark.at;
  }
  return Math.min(at, tokens.length);
}

/**
 * 위치 `at`이 앞 값에 붙은 `as`·`satisfies` 단언인지 본다. 단언은 앞 값과 같은 줄에 있어야 한다 — 줄 첫머리의 `as`는 이름이다.
 * `as as T`처럼 이어지면 값·단언·타입 이름이 번갈아 온다.
 */
function isAssertionKeyword(tokens: readonly JsToken[], at: number): boolean {
  const word = (index: number) => assertionKeywords.has(tokens[index]?.text ?? '') && !['.', '?.'].includes(tokens[index - 1]?.text ?? '');
  if (!word(at) || breaksBefore(tokens, at)) return false;
  let first = at;
  while (at - first < ASSERTION_RUN_LIMIT && word(first - 1) && !breaksBefore(tokens, first)) first--;
  // 후위 `!`는 완결된 피연산자 뒤에만 온다. 그 밖의 `!`는 논리 부정이라 뒤의 `as`는 이름이다(`!as(C = fake)`).
  let end = first - 1;
  let joined = !breaksBefore(tokens, first);
  while (joined && tokens[end]?.text === '!') joined = !breaksBefore(tokens, end--);
  const before = tokens[end];
  const operand = joined && !isLoopSeparator(tokens, end) && !(typeOperators.has(before?.text ?? '') && isReturnType(tokens, end)) && before?.text !== 'let' &&
    !(before?.text === 'static' && ['=', ';', ':', '(', '!', '?', '}'].includes(tokens[first + 1]?.text ?? '')) &&
    !(end < first - 1 && (closesControlHead(tokens, end) || (before?.text === '}' && !closesValue(tokens, end)))) &&
    (isOperandEnd(before) || isBindingIdentifier(before) || before?.text === '}');
  return (at - first) % 2 === (operand ? 0 : 1);
}

/** 토큰 열마다 한 번 만든, 반환 타입 주석 안에 있는 토큰의 표다. */
const returnTypeTables = new WeakMap<readonly JsToken[], Uint8Array>();

/** 위치 `at`이 반환 타입 주석(`(…): T {`, `(…): T =>`) 안인지 본다. 그 안의 `keyof as`에는 단언이 없다. */
function isReturnType(tokens: readonly JsToken[], at: number): boolean {
  let table = returnTypeTables.get(tokens);
  if (table === undefined) {
    // 판독이 다시 이 표를 물을 수 있어 먼저 걸어 둔다.
    returnTypeTables.set(tokens, table = new Uint8Array(tokens.length));
    for (let close = 0; close < tokens.length; close++) {
      if (tokens[close]!.text !== ')' || tokens[close + 1]?.text !== ':') continue;
      const end = returnTypeEnd(tokens, close + 2);
      if (end !== undefined) table.fill(1, close + 2, end);
    }
  }
  return table[at] === 1;
}

/** 이어진 `as`·`satisfies`를 거슬러 볼 수 상한이다. */
const ASSERTION_RUN_LIMIT = 64;

/** 위치 `at`의 토큰과 앞 토큰의 끝 사이에 줄바꿈이 있는지 본다. 여러 줄에 걸친 템플릿·문자열은 끝난 줄로 본다. */
function breaksBefore(tokens: readonly JsToken[], at: number): boolean {
  const previous = tokens[at - 1];
  const token = tokens[at];
  if (previous === undefined || token === undefined || token.line === previous.line) return false;
  if (previous.kind !== 'template' && previous.kind !== 'string') return true;
  return previous.line + (previous.text.match(/\r\n|[\n\r\u2028\u2029]/g)?.length ?? 0) !== token.line;
}

/** 위치 `at`의 `of`가 for 머리의 구분자인지 본다. 어휘 분석이 머리마다 한 번 찾은 위치를 읽는다. */
function isLoopSeparator(tokens: readonly JsToken[], at: number): boolean {
  return tokens[at]?.text === 'of' && loopSeparators(tokens).has(at);
}

/**
 * 괄호로 끝난 매개변수 목록 뒤 `:`(위치 `colon`)가 화살표 함수의 반환 타입이면 그 `=>` 위치다. 삼항의 갈래에서는 화살표 뒤에
 * 삼항의 `:`가 또 있을 때만 그렇게 읽는다(TypeScript와 같은 규칙). 연산자 뒤의 괄호(`!(x) : y => 1`)는 매개변수 목록이 아니다.
 */
function returnTypedArrow(tokens: readonly JsToken[], colon: number, ternary: boolean): number | undefined {
  if (tokens[colon]?.text !== ':' || tokens[colon - 1]?.text !== ')') return undefined;
  const open = openingOf(tokens, colon - 1);
  if (open === undefined || !startsArrow(tokens, open) || !isParameterList(tokens, open, colon - 1)) return undefined;
  const arrow = returnTypeEnd(tokens, colon + 1);
  if (arrow === undefined || tokens[arrow]?.text !== '=>') return undefined;
  return !ternary || tokens[arrowBodyEnd(tokens, arrow + 1, true)]?.text === ':' ? arrow : undefined;
}

/**
 * 괄호(위치 `open`)가 화살표 함수의 매개변수 목록이 올 자리에 있는지 본다. 화살표는 대입식이라 앞의 `async`·타입 매개변수를 뺀 자리에
 * 대입·구분 기호나 문장의 시작이 와야 한다. 값·이름 뒤의 괄호는 호출이고, 단항·이항 연산자 뒤의 괄호는 피연산자다.
 */
function startsArrow(tokens: readonly JsToken[], open: number): boolean {
  let start = /^>+$/.test(tokens[open - 1]?.text ?? '') ? typeParametersOpen(tokens, open - 1) ?? open : open;
  if (tokens[start - 1]?.text === 'async' && !breaksBefore(tokens, start)) start--;
  const before = tokens[start - 1];
  if (before === undefined || arrowHeadPredecessors.has(before.text) || ['?', '...'].includes(before.text)) return true;
  if (['++', '--'].includes(before.text)) return breaksBefore(tokens, start);
  return (before.kind === 'keyword' && before.text !== 'async' && (arrowHeadKeywords.has(before.text) || before.text === 'case')) || isLoopSeparator(tokens, start - 1) ||
    closesControlHead(tokens, start - 1);
}

/** 예약어가 아니라 바인딩 이름으로도 쓸 수 있는데 lexer가 키워드로 나누는 낱말이다. */
const contextualKeywords = new Set(['async', 'of', 'from', 'as', 'get', 'set', 'static', 'let']);

/** 토큰이 변수·매개변수의 이름이 될 수 있는지 본다. `get`·`from` 같은 문맥 키워드도 이름이다. */
function isBindingIdentifier(token: JsToken | undefined): boolean {
  return token?.kind === 'identifier' || (token?.kind === 'keyword' && contextualKeywords.has(token.text));
}

/** 토큰 열마다 읽은 여는 괄호 → 매개변수 목록 모양인지의 결과다. 아니라는 결과도 남겨 같은 괄호를 다시 훑지 않는다. */
const parameterListTables = new WeakMap<readonly JsToken[], Map<number, boolean>>();

/** 괄호 `open`..`close`의 항목이 모두 매개변수 모양(이름이나 패턴, 뒤의 `?`·타입·기본값)인지 본다. `(x.y)`·`(a + b)`는 아니다. */
function isParameterList(tokens: readonly JsToken[], open: number, close: number): boolean {
  let known = parameterListTables.get(tokens);
  if (known === undefined) parameterListTables.set(tokens, known = new Map());
  let result = known.get(open);
  if (result === undefined) known.set(open, result = readParameterList(tokens, open, close));
  return result;
}

/** 모듈이 아닌 스크립트나 느슨한 모드에서만 매개변수 이름이 되는 키워드다. 예약어인 문맥은 suspendingGroups가 가린다. */
const scriptNames = new Set(['await', 'yield']);

/** 토큰 열마다 한 번 만든, 자기 함수의 `yield`·`await` 식을 담은 괄호의 여는 위치다. */
const suspendingTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** `yield`·`await`가 이름이 아니라 예약어인 문맥의 비트다. */
const RESERVED_YIELD = 1;
const RESERVED_AWAIT = 2;
/** 모듈의 가장 바깥에서는 `await x`가 식이다. 홀로 온 `await`는 CommonJS로 바꾸는 TS 모듈에서 매개변수의 이름일 수 있다. */
const MODULE_AWAIT = 4;

/** 이름으로 쓴 `await` 바로 뒤에 오는 토큰이다. */
const bindingFollowers = new Set([',', ')', ':', '=', '?']);

/**
 * 이름이 될 수 없는 `yield`·`await`를 담은 괄호의 여는 위치들이다. 제너레이터의 `yield`와 async 함수·정적 블록의 `await`는 예약어이고,
 * 모듈의 가장 바깥에는 `await` 식이 온다. 화살표 함수의 매개변수에는 그 식도 올 수 없으므로 이런 괄호는 매개변수 목록이 아니다. 안쪽
 * 함수의 것은 바깥 괄호에 세지 않는다. 엄격 모드의 제너레이터 밖 `yield`는 식으로도 쓸 수 없어 구별할 것이 없다.
 */
function suspendingGroups(tokens: readonly JsToken[]): ReadonlySet<number> {
  let table = suspendingTables.get(tokens);
  if (table !== undefined) return table;
  const found = new Set<number>();
  // 함수의 매개변수 목록·본문을 여는 괄호 → 그 함수의 비트, async 화살표의 `=>`, 클래스 본문을 여는 `{`다.
  const functions = new Map<number, number>();
  const asyncArrows = new Set<number>();
  const classes = new Set<number>();
  /** `own`은 괄호를 담은 함수의 비트, `arrow`는 읽고 있는 식 본문 화살표의 비트와 그 안의 삼항 수다. */
  interface Frame { readonly open: number; readonly close: number; readonly own: number; arrow?: { readonly own: number; conditions: number } }
  const frames: Frame[] = [{ open: -1, close: tokens.length, own: isModuleSource(tokens) ? MODULE_AWAIT : 0 }];
  const declare = (open: number, close: number, own: number) => {
    functions.set(open, own);
    const body = afterReturnType(tokens, close, '{');
    if (body !== undefined) functions.set(body, own);
  };
  for (let at = 0; at < tokens.length; at++) {
    if (at === frames.at(-1)!.close) frames.pop();
    const frame = frames.at(-1)!;
    const { kind, text } = tokens[at]!;
    const next = tokens[at + 1]?.text ?? '';
    if (frame.arrow !== undefined) {
      if (text === '?') frame.arrow.conditions++;
      else if ([',', ';', '='].includes(text) || (text === ':' && --frame.arrow.conditions < 0) || (breaksBefore(tokens, at) &&
        (isOperandEnd(tokens[at - 1]) || tokens[at - 1]!.text === '}') && !expressionContinuations.has(text))) delete frame.arrow;
    }
    const own = frame.arrow?.own ?? frame.own;
    const isAsync = (first: number) => tokens[first - 1]?.text === 'async' && !breaksBefore(tokens, first) ? RESERVED_AWAIT : 0;
    if (kind === 'keyword' && text === 'function') {
      let open = next === '*' ? at + 2 : at + 1;
      if (tokens[open]?.kind === 'identifier' || tokens[open]?.kind === 'keyword') open++;
      if (tokens[open]?.text === '<') open = (typeParametersEnd(tokens, open) ?? open) + 1;
      const close = tokens[open]?.text === '(' ? findMatching(tokens, open, '(', ')') : undefined;
      if (close !== undefined) declare(open, close, (next === '*' ? RESERVED_YIELD : 0) | isAsync(at));
    } else if (kind === 'keyword' && text === 'class') {
      const body = classBodyOpen(tokens, at);
      if (body !== undefined) classes.add(body);
    } else if (text === 'static' && next === '{' && classes.has(frame.open)) functions.set(at + 1, RESERVED_AWAIT);
    else if (text === 'async' && !breaksBefore(tokens, at + 1)) {
      const open = typeOpeners.has(next) ? (typeParametersEnd(tokens, at + 1) ?? at) + 1 : at + 1;
      const close = tokens[open]?.text === '(' ? findMatching(tokens, open, '(', ')') : open;
      const arrow = close === undefined ? undefined : afterReturnType(tokens, close, '=>');
      if (arrow !== undefined) asyncArrows.add(arrow);
    } else if (text === '=>') {
      const bits = asyncArrows.has(at) ? RESERVED_AWAIT : 0;
      if (next === '{') functions.set(at + 1, bits);
      else frame.arrow = { own: bits, conditions: 0 };
    } else if (text === '(' && !functions.has(at)) {
      // 클래스·객체의 메서드 약칭이다. 객체에서는 `{`나 `,` 뒤의 이름만 읽는다.
      const close = findMatching(tokens, at, '(', ')');
      const head = close === undefined ? undefined : methodHead(tokens, at, classes.has(frame.open), frame.open);
      if (head !== undefined) declare(at, close!, (head.generator ? RESERVED_YIELD : 0) | (head.async ? RESERVED_AWAIT : 0));
    } else if (kind === 'keyword' && scriptNames.has(text) && frame.arrow === undefined && !functions.has(frame.open) &&
      (own & (text === 'yield' ? RESERVED_YIELD : bindingFollowers.has(next) ? RESERVED_AWAIT : RESERVED_AWAIT | MODULE_AWAIT)) !== 0 &&
      !(tokens[frame.open]?.text === '{' && ['{', ',', ';'].includes(tokens[at - 1]!.text) && [':', '?', '('].includes(next))) {
      // 그 함수의 본문까지 감싼 괄호를 표시한다. 이미 표시한 괄호의 바깥은 표시가 끝났다. 식 본문 화살표의 것은 그 화살표 밖으로 나가지 않는다.
      for (let depth = frames.length - 1; depth > 0; depth--) {
        const { open, arrow } = frames[depth]!;
        if (arrow !== undefined || functions.has(open) || classes.has(open) || found.has(open)) break;
        found.add(open);
      }
    }
    const pair = bracketPairs.get(text);
    const close = pair === undefined ? undefined : findMatching(tokens, at, text, pair);
    if (close === undefined) continue;
    frames.push({ open: at, close, own: classes.has(at) ? 0 : functions.get(at) ?? own });
  }
  suspendingTables.set(tokens, table = found);
  return table;
}

/** 파일의 가장 바깥에 `import`·`export` 문이 있는지 본다. `import(…)`·`import.meta`는 식이다. */
function isModuleSource(tokens: readonly JsToken[]): boolean {
  for (let at = 0; at < tokens.length; at++) {
    const { kind, text } = tokens[at]!;
    if (kind === 'keyword' && (text === 'export' || (text === 'import' && !['(', '.'].includes(tokens[at + 1]?.text ?? '')))) return true;
    const pair = bracketPairs.get(text);
    if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? at;
  }
  return false;
}

/** 위치 `close` 바로 뒤나 그 뒤 반환 타입 주석 다음에 오는 `target`(본문 `{`나 `=>`)의 위치다. 함수 타입의 첫 `=>`는 지난다. */
function afterReturnType(tokens: readonly JsToken[], close: number, target: '{' | '=>'): number | undefined {
  if (tokens[close + 1]?.text === target) return close + 1;
  if (tokens[close + 1]?.text !== ':') return undefined;
  const limit = Math.min(tokens.length, close + TYPE_ARGUMENTS_TOKEN_LIMIT);
  for (let at = close + 2; at < limit; at++) {
    const { text } = tokens[at]!;
    const literal = text === '{' && typeLiteralOpeners.has(tokens[at - 1]!.text);
    if (text === target && !literal && !(text === '=>' && tokens[at - 1]!.text === ')')) return at;
    if ([';', ')', ']', '}', '=', ','].includes(text) || (text === '{' && !literal)) return undefined;
    if (typeOpeners.has(text)) at = typeParametersEnd(tokens, at) ?? at;
    else if (bracketPairs.has(text)) at = findMatching(tokens, at, text, bracketPairs.get(text)!) ?? limit;
  }
  return undefined;
}

/** 괄호 `open`이 클래스 본문(`member`)이나 객체의 메서드 약칭의 매개변수 목록이면 그 메서드가 제너레이터·async인지다. */
function methodHead(tokens: readonly JsToken[], open: number, member: boolean, outer: number): { generator: boolean; async: boolean } | undefined {
  if (tokens[outer]?.text !== '{') return undefined;
  let name = /^>+$/.test(tokens[open - 1]?.text ?? '') ? (typeParametersOpen(tokens, open - 1) ?? 0) - 1 : open - 1;
  if (tokens[name]?.text === '?') name--;
  if (tokens[name]?.text === ']') name = openingOf(tokens, name) ?? name;
  const named = tokens[name];
  if (named === undefined || name <= outer || (!member && controlHeadKeywords.has(named.text))) return undefined;
  if (named.text !== '[' && !['identifier', 'keyword', 'string', 'number'].includes(named.kind)) return undefined;
  const generator = tokens[name - 1]?.text === '*';
  let before = generator ? name - 2 : name - 1;
  const async = tokens[before]?.text === 'async';
  if (async) before--;
  const start = tokens[before]!.text;
  // 클래스 본문에서 `)`나 데코레이터 이름 뒤의 이름은 새 멤버다(`@D() *g()`, `@D g()`).
  const starts = start === '{' || start === ',' ||
    (member && (generatorPrefixes.has(start) || start === ')' || tokens[before - 1]?.text === '@' || breaksBefore(tokens, before + 1)));
  return starts ? { generator, async } : undefined;
}

/** isParameterList의 판독이다(기억하지 않는다). */
function readParameterList(tokens: readonly JsToken[], open: number, close: number): boolean {
  if (suspendingGroups(tokens).has(open)) return false;
  for (let at = open + 1; at < close; at++) {
    if (tokens[at]!.text === '...') at++;
    const pattern = bracketPairs.get(tokens[at]!.text);
    if (pattern === ')' || (pattern === undefined && !isBindingIdentifier(tokens[at]) && tokens[at]!.text !== 'this' && !scriptNames.has(tokens[at]!.text))) return false;
    at = pattern === undefined ? at + 1 : (findMatching(tokens, at, tokens[at]!.text, pattern) ?? close) + 1;
    if (at < close && ![',', ':', '=', '?'].includes(tokens[at]!.text)) return false;
    if (at < close && tokens[at]!.text === '?' && ![',', ':', '=', ')'].includes(tokens[at + 1]!.text)) return false;
    // 타입 주석의 `<…>`는 `Record<A, B>={}`처럼 기본값의 `=`가 붙은 `>=`로도 닫힌다. 기본값의 `<`는 비교일 수 있다.
    let typed = false;
    for (; at < close && tokens[at]!.text !== ','; at++) {
      const { text } = tokens[at]!;
      const pair = bracketPairs.get(text);
      if (text === ':') typed = true;
      else if (text === '=') typed = false;
      else if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? close;
      else if (typeOpeners.has(text)) {
        at = (typed ? typeParametersEnd(tokens, at) : balancedTypeArguments(tokens, at)) ?? at;
        if (tokens[at]!.text.endsWith('=')) typed = false;
      }
    }
  }
  return true;
}

/**
 * 위치 `start`에서 시작하는 식이 낼 수 있는 값의 경로를 모두 읽는다. 괄호, `await`, 정적 대괄호 접근(`RN['X']`), TS 단언과
 * non-null, Babel·TS의 import 변환 호출을 지난다. `||`·`??`·삼항은 갈래마다 읽고, 대입식의 값은 왼쪽의 옛 값이 아니라 오른쪽
 * 식이다. `receiver`면 멤버를 쓸 객체를 감싼 괄호
 * 안의 식이라 쉼표식까지 읽고, 결과가 되지 않는 피연산자는 들어가지 않는다. `onAssigned`는 식 전체가 대입의 연쇄(`a = b = 식`, `a = (b = 식)`)일 때 오른쪽 식의 위치를 받고, 이미 읽은 식이면 그 결과를 준다.
 * 깊은 중첩에서도 호출 스택을 쓰지 않는다.
 */
function readValuePaths(context: ScanContext, start: number,
  onAssigned: (expression: number) => readonly ValuePath[] | undefined, receiver = false): readonly ValuePath[] {
  const { tokens } = context;
  const found: { readonly base: number; readonly members: readonly string[] | undefined; readonly result: boolean; readonly leading: boolean }[] = [];
  // 식이 경로 하나가 아니라 여러 값·호출·연산으로 되어 있는지다.
  let composite = false;
  const pending: PendingValue[] = [{ at: start, members: [], result: true, leading: true, grouped: receiver }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const operands: { at: number; group: boolean; members: readonly string[] | undefined; result: boolean; leading: boolean }[] = [];
    // 이 식의 값이 전체 식의 값과 같은지다. 뒤에 쉼표식이 오는 괄호는 아니다.
    const tail = found.length === 0 && pending.length === 0 && !composite && item.result && item.leading &&
      item.members?.length === 0 && !(item.grouped && commaGroups(tokens).has(item.at - 1));
    let testStart = 0;
    let commaStart = 0;
    let ternaries = 0;
    let leading = item.leading;
    for (let cursor = item.at; cursor < tokens.length;) {
      while (tokens[cursor]?.text === 'await') cursor++;
      const helper = interopHelpers.has(tokens[cursor]?.text ?? '') && tokens[cursor + 1]?.text === '(';
      const open = helper ? cursor + 1 : cursor;
      let end = cursor - 1;
      let operand: (typeof operands)[number] | undefined;
      if (tokens[open]?.text === '(') {
        const close = findMatching(tokens, open, '(', ')');
        if (close === undefined) break;
        const suffix = readMemberSuffix(context, close);
        end = suffix.end;
        const opaque = helper && interopHelpers.get(tokens[cursor]!.text) === 'default';
        operand = { at: open + 1, group: true, members: opaque ? undefined : suffix.members, result: true, leading };
        if (suffix.members === undefined) composite = true;
      } else if (isBindingIdentifier(tokens[cursor]) && !(tokens[cursor]!.text === 'async' && tokens[cursor + 1]?.text === 'function')) {
        const suffix = readMemberSuffix(context, readRequireSpecifier(tokens, cursor) === undefined ? cursor : cursor + 3);
        end = suffix.end;
        operand = { at: cursor, group: false, members: suffix.members, result: true, leading };
        if (suffix.members === undefined) composite = true;
      } else {
        // 함수·클래스 식의 반환 타입 `:`를 삼항의 `:`로 읽지 않게 본문 끝까지 지난다.
        const keyword = tokens[cursor]?.text === 'async' ? cursor + 1 : cursor;
        if (['function', 'class'].includes(tokens[keyword]?.text ?? '')) end = functionBodyEnd(tokens, keyword) ?? end;
      }
      // 단언의 타입은 값을 바꾸지 않는다.
      while (operand !== undefined && assertionKeywords.has(tokens[end + 1]?.text ?? '') && !breaksBefore(tokens, end + 1)) end = assertionEnd(tokens, end + 2) - 1;
      let next = tokens[end + 1];
      let ended = next === undefined || (operand !== undefined && breaksBefore(tokens, end + 1) && !expressionContinuations.has(next.text));
      if (!ended && !valueSeparators.has(next!.text) && !valueTerminators.has(next!.text)) {
        // 다른 연산의 피연산자이거나 경로로 시작하지 않는 값이다.
        composite = true;
        if (operand !== undefined) operand.result = false;
        const at = skipToValueSeparator(tokens, cursor, end + 1);
        next = tokens[at];
        ended = next === undefined || (!valueSeparators.has(next.text) && !valueTerminators.has(next.text));
        end = at - 1;
      }
      const arrow = next?.text === '=>' ? end + 1 : returnTypedArrow(tokens, end + 1, ternaries > 0);
      if (arrow !== undefined) {
        // 화살표 함수의 값은 함수다. 머리와 본문의 이름은 이 식의 값이 아니고, 본문 뒤의 삼항 갈래는 이어서 읽는다.
        composite = true;
        operand = undefined;
        const at = arrowBodyEnd(tokens, arrow + 1, ternaries > 0);
        next = tokens[at];
        ended = next === undefined || (next.text !== ':' && !valueTerminators.has(next.text));
        end = at - 1;
      }
      const separator = ended ? undefined : next!.text;
      cursor = end + 2;
      if (separator === '=') {
        testStart = operands.length;
        if (tail && operands.length === 0 && ternaries === 0) {
          const known = onAssigned(cursor);
          if (known !== undefined) return known;
        }
        continue;
      }
      if (operand !== undefined) operands.push(operand);
      leading = false;
      if (separator === undefined) break;
      if (separator === '&&' || separator === '&&=') {
        if (operand !== undefined) operand.result = false;
      } else if (separator === '?') {
        for (const tested of operands.slice(testStart)) tested.result = false;
        testStart = operands.length;
        ternaries++;
      } else if (separator === ':') {
        if (ternaries === 0) break;
        testStart = operands.length;
        ternaries--;
      } else if (separator === ',' && item.grouped) {
        // 쉼표식의 값은 마지막 식이다.
        for (const dropped of operands.slice(commaStart)) dropped.result = false;
        commaStart = operands.length;
        testStart = operands.length;
      } else if (valueTerminators.has(separator)) {
        break;
      }
      composite = true;
    }
    for (const operand of operands) {
      if (receiver && !operand.result) continue;
      const value = { members: joinMembers(operand.members, item.members), result: item.result && operand.result, leading: operand.leading };
      // 쓰기의 객체를 찾을 때는 경로를 정하지 못했거나 메서드보다 깊은 가지를 더 읽지 않는다 — 논리 대입(`((C || a).x ||= b).x ||= b`)은
      // 왼쪽도 값이라, 단계마다 안쪽을 끝까지 읽으면 이차 시간이 든다.
      if (receiver && (value.members === undefined || value.members.length >= MAX_WRITE_MEMBERS)) continue;
      if (operand.group) pending.push({ at: operand.at, ...value, grouped: true });
      else found.push({ base: operand.at, ...value });
    }
  }
  const whole = found.length === 1 && !composite;
  return found.map(({ base, members, result, leading }) => ({ base, result, partial: leading && !whole, ...(members === undefined ? {} : { members }) }));
}

/** 별칭이 가리킬 수 있는 원천이다. */
interface AliasSource {
  readonly base: number;
  readonly members: readonly string[];
}

/** 바인딩 하나에 들어온 값이다: 식의 시작 위치와, 구조 분해로 꺼냈으면 그 속성이다(정하지 못했으면 null). */
interface ValueFlow {
  readonly expression: number;
  readonly property?: string | null;
}

/** 이 파일의 어떤 선언·매개변수도 차지하지 않은 이름(import·전역)의 바인딩 키다. */
const OUTER_KEY = 'outer';
/** 어느 바인딩인지 정하지 못한 자리의 키다. */
const UNDECIDED_KEY = 'undecided';

/** 이름과 바인딩 키를 합친 신원이다. */
function bindingNode(name: string, key: string): string {
  return `${name}|${key}`;
}

/**
 * 바인딩마다 선언 초기값과 대입으로 들어온 값의 색인이다. 이름이 아니라 그 이름을 차지한 선언(가림 구간)이나 매개변수
 * 목록을 단위로 해, 한 함수의 대입이 다른 함수의 같은 이름에 닿지 않는다. 실행 순서는 보지 않는다. 이름마다 처음 물을 때 만든다.
 */
class ValueFlows {
  readonly #context: ScanContext;
  readonly #tables = new Map<string, ScopedBindingTable>();
  readonly #flows = new Map<string, ReadonlyMap<string, readonly ValueFlow[]>>();
  readonly #paths = new Map<number, readonly ValuePath[]>();
  readonly #sources = new Map<string, readonly AliasSource[]>();
  readonly #patterns = new Map<number, ReadonlyMap<number, string | null>>();

  constructor(context: ScanContext) {
    this.#context = context;
  }

  /** 위치 `index`의 이름이 가리킬 수 있는 바인딩 키다. 함수 머리인지 정하지 못한 목록이 가렸으면 둘 이상이다. */
  keysAt(name: string, index: number): string[] {
    const { paramShadows } = this.#context;
    const table = this.#table(name);
    const keyFrom = (floor: number | undefined): string => {
      const resolution = table.resolve(name, index, floor ?? -Infinity);
      if (!resolution.claimed) return OUTER_KEY;
      return resolution.parameter === true ? `parameter:${floor}` : resolution.literal ?? UNDECIDED_KEY;
    };
    return [...new Set([keyFrom(paramShadows.innermostFrom(name, index)), keyFrom(paramShadows.innermostCertainFrom(name, index))])];
  }

  /** 이름의 바인딩 키마다 들어온 값이다. */
  of(name: string): ReadonlyMap<string, readonly ValueFlow[]> {
    const known = this.#flows.get(name);
    if (known !== undefined) return known;
    const flows = new Map<string, ValueFlow[]>();
    const add = (key: string, flow: ValueFlow): void => {
      const list = flows.get(key);
      if (list === undefined) flows.set(key, [flow]);
      else list.push(flow);
    };
    for (const event of this.#context.bindingEvents.get(name) ?? []) {
      if (event.kind === 'declare') {
        for (const flow of event.flows ?? []) add(shadowKey(event.input), flow);
        continue;
      }
      const assigned = this.#assigned(event.index);
      if (assigned.length > 0) for (const key of this.keysAt(name, event.index)) for (const flow of assigned) add(key, flow);
    }
    this.#flows.set(name, flows);
    return flows;
  }

  /** 식이 낼 수 있는 값의 경로다. 대입 연쇄(`a = b = 식`)는 한 번만 읽는다. */
  paths(expression: number): readonly ValuePath[] {
    const known = this.#paths.get(expression);
    if (known !== undefined) return known;
    const starts = [expression];
    const paths = readValuePaths(this.#context, expression, (assigned) => {
      starts.push(assigned);
      return this.#paths.get(assigned);
    });
    for (const start of starts) this.#paths.set(start, paths);
    return paths;
  }

  /**
   * 바인딩이 가리킬 수 있는 원천 중 속성 경로로 적을 수 있고 네이티브 모듈일 수 있는 것이다. 식이 버리는 값은 빼고, 같은 바인딩의
   * 같은 경로는 한 번만 담는다.
   */
  aliasSources(name: string, key: string): readonly AliasSource[] {
    const node = bindingNode(name, key);
    const known = this.#sources.get(node);
    if (known !== undefined) return known;
    const sources = new Map<string, AliasSource>();
    for (const { expression, property } of this.of(name).get(key) ?? []) {
      if (property === null) continue;
      for (const { base, members, result } of this.paths(expression)) {
        const path = joinMembers(members, property === undefined ? [] : [property]);
        if (!result || path === undefined) continue;
        const { tokens } = this.#context;
        const source = tokens[base]!.text;
        const specifier = readRequireSpecifier(tokens, base);
        // react-native가 아닌 모듈이나 가려진 `require(…)`를 바로 읽은 값에 쓴 것은 네이티브 모듈을 바꾸지 않는다. 호출이 아닌
        // 이름 `require`는 바인딩이다.
        if (specifier !== undefined && (specifier !== 'react-native' || requireRedeclared(this.#context, base))) continue;
        // 모듈이 다른 `require(…)`는 이름이 같아도 다른 원천이다.
        const identity = JSON.stringify([source, specifier ?? null, this.keysAt(source, base), path]);
        if (!sources.has(identity)) sources.set(identity, { base, members: path });
      }
    }
    const result = [...sources.values()];
    this.#sources.set(node, result);
    return result;
  }

  /** 이름의 선언마다 가림 구간을 문자열 값으로 답하는 표다. */
  #table(name: string): ScopedBindingTable {
    const known = this.#tables.get(name);
    if (known !== undefined) return known;
    const table = new ScopedBindingTable(true);
    for (const event of this.#context.bindingEvents.get(name) ?? []) {
      if (event.kind !== 'declare') continue;
      const { shadow } = event.input;
      table.declare({ name, shadow, bind: shadow, literal: shadowKey(event.input) });
    }
    table.freeze();
    this.#tables.set(name, table);
    return table;
  }

  /**
   * 대입 대상 위치 `index`에 들어올 수 있는 값이다(`NAME = 식`, `(NAME) = 식`, `({ NAME } = 식)`). 패턴 대상은 기본값
   * (`({ NAME = 기본값 } = 식)`, 감싼 중첩 패턴의 것 포함)도 든다. 증감 등이면 비어 있다.
   */
  #assigned(index: number): ValueFlow[] {
    const { tokens } = this.#context;
    const assigned: ValueFlow[] = [];
    let after = index + 1;
    while ([')', '!'].includes(tokens[after]?.text ?? '') || isAssertionKeyword(tokens, after)) {
      after = isAssertionKeyword(tokens, after) ? assertionEnd(tokens, after + 1) : after + 1;
    }
    if (valueAssignments.has(tokens[after]?.text ?? '')) assigned.push({ expression: after + 1 });
    let open = enclosingOpen(tokens, index);
    for (let steps = 0; open !== undefined && steps < UNSHADOWED_WALK_LIMIT; steps++) {
      const text = tokens[open]!.text;
      const close = text === '(' ? undefined : findMatching(tokens, open, text, bracketPairs.get(text)!);
      if (close === undefined) break;
      if (tokens[close + 1]?.text === '=') assigned.push({ expression: close + 2, property: this.#properties(open, close).get(index) ?? null });
      open = enclosingOpen(tokens, open);
    }
    return assigned;
  }

  /** 대입 패턴의 대상 위치마다 꺼낸 최상위 속성 이름이다(모르면 null). */
  #properties(open: number, close: number): ReadonlyMap<number, string | null> {
    let properties = this.#patterns.get(open);
    if (properties === undefined) {
      properties = new Map(patternBindingNames(this.#context.tokens, open, close).map(({ index, property }) => [index, property ?? null]));
      this.#patterns.set(open, properties);
    }
    return properties;
  }
}

/** 오른쪽 식의 값을 그대로 담는 대입 연산자다. */
const valueAssignments = new Set(['=', '||=', '&&=', '??=']);

/** 선언의 가림 구간을 바인딩 키로 바꾼다. */
function shadowKey({ shadow }: ScopedDeclarationInput): string {
  return `${shadow.from}:${shadow.to}`;
}

/**
 * 모듈의 증거가 아닌 `require(…)`에서 온 값을 담은 바인딩이다. 다시 선언했거나 대입한 `require`, 초기값 전체가 아닌
 * `require('spec') && mock`이 그런 출처다. 브리지 API 이름에서 값이 온 길을 거슬러 모으고, 그 출처에서 다시 앞으로 퍼뜨린다.
 */
function rejectedApiBindings(context: ScanContext, flows: ValueFlows): Set<string> {
  const { tokens } = context;
  const rejected = new Set<string>();
  const dependents = new Map<string, string[]>();
  const link = (from: string, to: string): void => {
    const known = dependents.get(from);
    if (known === undefined) dependents.set(from, [to]);
    else known.push(to);
  };
  const names = new Set<string>(namedApis);
  // 순회 중에 더한 이름도 이어서 본다.
  for (const name of names) {
    const byKey = flows.of(name);
    for (const [key, values] of byKey) {
      const node = bindingNode(name, key);
      if (key !== UNDECIDED_KEY) link(node, bindingNode(name, UNDECIDED_KEY));
      for (const { expression } of values) {
        for (const { base, result, partial } of flows.paths(expression)) {
          const source = tokens[base]!.text;
          if (source === 'require') {
            const called = readRequireSpecifier(tokens, base) !== undefined;
            if ((result && requireRedeclared(context, base)) || (called && partial)) rejected.add(node);
            continue;
          }
          if (!result) continue;
          names.add(source);
          for (const from of flows.keysAt(source, base)) link(bindingNode(source, from), node);
        }
      }
    }
    // 대상을 정하지 못한 대입은 그 이름의 어느 바인딩에도 닿을 수 있다.
    if (byKey.has(UNDECIDED_KEY)) {
      for (const event of context.bindingEvents.get(name) ?? []) {
        if (event.kind === 'declare') link(bindingNode(name, UNDECIDED_KEY), bindingNode(name, shadowKey(event.input)));
      }
    }
  }
  // 순회 중에 더한 바인딩도 이어서 본다.
  for (const node of rejected) for (const dependent of dependents.get(node) ?? []) rejected.add(dependent);
  return rejected;
}

/** 쓰기 하나의 별칭을 거슬러 볼 바인딩·값 수 상한이다. 넘으면 어느 모듈의 쓰기인지 모르는 것으로 본다. */
const ALIAS_WALK_LIMIT = 256;

/**
 * 별칭을 거친 쓰기를 원천의 쓰기로도 적는다. `const L = C; L.run = mock`은 `C.run = mock`과 같은 객체를 바꾼다. C가 import한
 * 이름이면 문서 단계가 모듈로 해석한다. 같은 바인딩의 같은 쓰기는 한 번만 본다.
 */
function withAliasWrites(context: ScanContext, flows: ValueFlows, writes: readonly PropertyWrite[]): PropertyWrite[] {
  const { tokens, overwritten } = context;
  const result = [...writes];
  const done = new Set<string>();
  for (const write of writes) {
    const visited = new Set<string>();
    const pending = [write];
    let steps = 0;
    for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
      const name = tokens[item.base]!.text;
      if (item !== write) result.push(item);
      if (readRequireSpecifier(tokens, item.base) !== undefined) continue;
      for (const key of flows.keysAt(name, item.base)) {
        const node = JSON.stringify([bindingNode(name, key), item.path]);
        if (visited.has(node) || (item === write && done.has(node))) continue;
        visited.add(node);
        if (item === write) done.add(node);
        for (const { base, members } of flows.aliasSources(name, key)) {
          if (++steps > ALIAS_WALK_LIMIT) break;
          const path = [...members, ...item.path];
          if (path.length <= MAX_WRITE_MEMBERS) pending.push({ base, path });
        }
      }
      if (steps > ALIAS_WALK_LIMIT) {
        addOverwritten(overwritten.methods, ANY_NAME, write.path.at(-1)!);
        break;
      }
    }
  }
  return result;
}

/**
 * 거둔 값의 export를 지운다 — 다른 파일은 그 import를 출처 모름으로 센다. 메서드만 바꾼 모듈은 여전히 그 모듈이므로 export를
 * 남기고, 바꾼 메서드를 문서 단계에 넘긴다(JsFileScan.overwrittenMethods).
 */
function withdrawExports(context: ScanContext, withdrawnValues: ReadonlyMap<BoundName, boolean>): void {
  const withdrawn = (value: BoundName) => withdrawnValues.has(value);
  for (const [name, value] of context.namedExports) if (withdrawn(value)) context.namedExports.delete(name);
  if (context.defaultExport !== undefined && withdrawn(context.defaultExport)) delete context.defaultExport;
}

/** 멤버 경로에 값을 쓰는 자리 하나다(`C.run = mock`·`delete NativeModules.C`·`[RN.NativeModules] = mocks`). */
interface PropertyWrite {
  /** 경로의 첫 식별자(또는 인라인 `require`) 위치다. */
  readonly base: number;
  /** 속성 이름이다. 정해지지 않은 계산 이름은 ANY_NAME이다. */
  readonly path: readonly string[];
}

/** `NativeModules.모듈.메서드`에 모듈 객체와 `default`를 더한 길이다. 더 긴 경로의 쓰기는 메서드를 바꾸지 않는다. */
const MAX_WRITE_MEMBERS = 4;

/** 파일의 멤버 경로 쓰기를 모은다. 경로마다 첫 식별자에서 한 번만 걷는다. */
function propertyWrites(context: ScanContext): PropertyWrite[] {
  const { tokens } = context;
  const writes: PropertyWrite[] = [];
  tokens.forEach((token, base) => {
    if (!isBindingIdentifier(token) || ['.', '?.'].includes(tokens[base - 1]?.text ?? '')) return;
    const { start, end, path } = readMemberPath(context, base);
    if (path.length > 0 && isWriteTarget(context, start, end)) writes.push({ base, path });
  });
  for (const open of compositeGroups(tokens)) {
    const close = findMatching(tokens, open, '(', ')');
    if (close === undefined || closesControlHead(tokens, close) || !opensReceiver(tokens, open)) continue;
    const { start, end, path } = extendMemberPath(context, open, close);
    if (path.length === 0 || path.length > MAX_WRITE_MEMBERS || !isWriteTarget(context, start, end)) continue;
    // `(C as any || {}).run = mock`은 괄호 식의 값이 될 수 있는 객체마다 쓴 것으로 본다.
    for (const { base, members, result } of readValuePaths(context, open + 1, () => undefined, true)) {
      if (result && members !== undefined && members.length + path.length <= MAX_WRITE_MEMBERS) writes.push({ base, path: [...members, ...path] });
    }
  }
  return writes;
}

/** 바로 안에 `||`·`??`·`&&`·삼항·쉼표·대입이 있어 값이 여러 식 중 하나인 `(`의 위치다. */
function compositeGroups(tokens: readonly JsToken[]): Set<number> {
  const groups = new Set<number>();
  tokens.forEach(({ text }, at) => {
    if (!['||', '??', '&&', '?', ','].includes(text) && !valueAssignments.has(text)) return;
    const open = enclosingOpen(tokens, at);
    if (open !== undefined && tokens[open]!.text === '(') groups.add(open);
  });
  return groups;
}

/**
 * 여는 `(`가 호출 인자가 아니라 멤버를 읽을 객체를 감싸는지 본다. 블록이나 제어문 머리 뒤의 `(`는 새 문장이고, 함수·클래스 식의
 * 본문과 후위 `!`(`f!(C)`) 뒤의 `(`는 호출 인자다.
 */
function opensReceiver(tokens: readonly JsToken[], open: number): boolean {
  if (tokens[open - 1]?.text === '}') return !expressionBodyEnds(tokens).has(open - 1);
  if (tokens[open - 1]?.text === '!') return !isPostfixBang(tokens, open - 1);
  return closesControlHead(tokens, open - 1) || !isCallParen(tokens, open);
}

/** 토큰 열마다 한 번 만든, 식 자리에 온 함수·클래스 본문의 닫는 `}` 위치다. */
const expressionBodyTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** 식 자리에 온 함수·클래스(`x = function () {…}`, `new class {…}`) 본문의 닫는 `}` 위치다. 선언은 빠진다. */
function expressionBodyEnds(tokens: readonly JsToken[]): ReadonlySet<number> {
  let ends = expressionBodyTables.get(tokens);
  if (ends === undefined) {
    // 뒤 함수의 판정이 앞 본문을 다시 물을 수 있어 먼저 걸어 둔다. 앞에서부터 채우므로 묻는 본문은 이미 들어 있다.
    const found = new Set<number>();
    expressionBodyTables.set(tokens, ends = found);
    tokens.forEach((token, at) => {
      if (token.kind !== 'keyword' || (token.text !== 'function' && token.text !== 'class')) return;
      const first = tokens[at - 1]?.text === 'async' && !breaksBefore(tokens, at) ? at - 1 : at;
      const before = tokens[first - 1];
      if (before === undefined || statementStarts.has(before.text) || isOperandEnd(before) || isBindingIdentifier(before) ||
        startsDeclaration(tokens, first)) return;
      const end = functionBodyEnd(tokens, at);
      if (end !== undefined) found.add(end);
    });
  }
  return ends;
}

/** 뒤에 문장이 시작되는 토큰이다. 그 자리의 `function`·`class`는 선언이다. */
const statementStarts = new Set([';', '{', '}', ')', 'else', 'do', 'export', 'default', '++', '--']);

/**
 * 식별자에서 시작하는 멤버 경로를 읽는다. 값을 바꾸지 않는 표기(TS non-null `!`, 괄호와 `as`·`satisfies` 단언)는 지나고
 * `start`·`end`에 그 괄호까지 담는다.
 */
function readMemberPath(context: ScanContext, base: number): { start: number; end: number; path: string[] } {
  return extendMemberPath(context, base, readRequireSpecifier(context.tokens, base) === undefined ? base : base + 3);
}

/** 식 `start`..`end` 뒤에 이어지는 멤버 경로를 읽는다(readMemberPath). */
function extendMemberPath(context: ScanContext, start: number, end: number): { start: number; end: number; path: string[] } {
  const { tokens } = context;
  const path: string[] = [];
  for (;;) {
    const next = tokens[end + 1]?.text;
    const member = tokens[end + 2];
    if ((next === '.' || next === '?.') && (member?.kind === 'identifier' || member?.kind === 'keyword')) {
      path.push(memberName(member));
      end += 2;
    } else if (next === '[' || (next === '?.' && member?.text === '[')) {
      const open = next === '[' ? end + 1 : end + 2;
      const close = findMatching(tokens, open, '[', ']');
      if (close === undefined) break;
      path.push(elementName(context, open, close));
      end = close;
    } else if (next === '!' && !breaksBefore(tokens, end + 1) && (memberTargetFollowers.has(member?.text ?? '') || assignmentOperators.has(member?.text ?? ''))) {
      end++;
    } else if (tokens[start - 1]?.text === '(' && next === ')' && opensReceiver(tokens, start - 1)) {
      start--;
      end++;
    } else {
      const asserted = assertedTargetEnd(tokens, start, end);
      if (asserted === undefined) break;
      end = asserted;
    }
  }
  return { start, end, path };
}

/** 멤버 식의 non-null `!` 뒤에 와서 그 식이 이어지거나 쓰기의 대상으로 끝나는 토큰이다. */
const memberTargetFollowers = new Set(['.', '?.', '[', ')', ']', '}', ',', 'as', 'satisfies', 'of', 'in', '++', '--', '!']);

/** 계산 속성 `[식]`이 문자열 하나나 상수 이름 하나면 그 이름, 아니면 ANY_NAME이다. */
function elementName(context: ScanContext, open: number, close: number): string {
  return close === open + 2 ? readArgument(context, open + 1, 'element')?.value ?? ANY_NAME : ANY_NAME;
}

/** 멤버 식 `start`..`end`가 값을 읽는 자리가 아니라 대입·증감·`delete`·구조 분해 대입·반복문의 대상인지 본다. */
function isWriteTarget(context: ScanContext, start: number, end: number): boolean {
  const { tokens } = context;
  const before = tokens[start - 1]?.text ?? '';
  const after = tokens[end + 1];
  if (assignmentOperators.has(after?.text ?? '') || before === 'delete' || isPrefixUpdate(tokens, start - 1) ||
    (['++', '--'].includes(after?.text ?? '') && after!.line === tokens[end]!.line)) {
    return true;
  }
  if (before === '(' && (after?.text === 'of' || after?.text === 'in')) return isForHeader(tokens, start - 1);
  return isPatternElement(context, start, end);
}

/** 식 `start`..`end`가 구조 분해 대입 패턴의 요소 하나인지 본다. */
function isPatternElement(context: ScanContext, start: number, end: number): boolean {
  const { tokens } = context;
  const before = tokens[start - 1]?.text ?? '';
  const after = tokens[end + 1];
  if (!['[', ',', ':', '...'].includes(before) || ![',', ']', '}'].includes(after?.text ?? '')) return false;
  const open = enclosingOpen(tokens, start);
  if (open === undefined || tokens[open]!.text === '(') return false;
  const close = findMatching(tokens, open, tokens[open]!.text, bracketPairs.get(tokens[open]!.text)!);
  const follower = close === undefined ? undefined : tokens[close + 1]?.text;
  if (coveredByEnclosingPattern(context, open)) return true;
  return (follower === '=' || follower === 'of' || follower === 'in') && isAssignmentPattern(context, open, follower !== '=');
}

/** 레지스트리를 거친 쓰기를 기록한다. 레지스트리에 닿지 않는 쓰기면 false다. */
function noteRegistryWrite(context: ScanContext, { base, path }: PropertyWrite): boolean {
  const { overwritten, tokens } = context;
  const name = tokens[base]!.text;
  let entry: readonly string[];
  if ((context.registryCandidates.has(name) || nativeModulesAlias(context, name)) &&
    (isNativeModulesRegistry(context, name, base) || registryUndecided(context, name, base))) {
    entry = path;
  } else {
    const inner = moduleObjectPath(context, base, path);
    if (inner === undefined) return false;
    if (inner[0] !== 'NativeModules' && inner[0] !== ANY_NAME) return true;
    entry = inner.slice(1);
  }
  const [module, method] = entry;
  if (module === undefined || (module === ANY_NAME && method === undefined)) overwritten.registry = true;
  else if (method === undefined) overwritten.entries.add(module);
  // 더 깊은 경로(`C.run.calls = 0`)는 메서드 자체를 바꾸지 않는다.
  else if (entry.length === 2) addOverwritten(overwritten.methods, module, method);
  return true;
}

/** 경로의 첫 식별자가 react-native 모듈 객체면 그 객체 아래의 경로다. 아니면 undefined다. */
function moduleObjectPath(context: ScanContext, base: number, path: readonly string[]): readonly string[] | undefined {
  const name = context.tokens[base]!.text;
  const specifier = readRequireSpecifier(context.tokens, base);
  if (specifier !== undefined) return specifier === 'react-native' && !requireRedeclared(context, base) ? path : undefined;
  if (isReactNativeNamespace(context, name, base)) return path[0] === 'default' ? path.slice(1) : path;
  if (path[0] !== 'default' || context.interopDefaultModules.get(name) !== 'react-native' || isShadowed(context, name, base)) {
    return undefined;
  }
  const at = moduleObjectAt(context, context.moduleObjectScopes!, name, base);
  return at !== OUTER_BINDING && at?.interopDefault === 'react-native' ? path.slice(1) : undefined;
}

/** 모듈 값을 담은 이름이나 import한 이름을 거친 메서드 쓰기를 기록한다. */
function noteBindingWrite(context: ScanContext, { base, path }: PropertyWrite): void {
  const name = context.tokens[base]!.text;
  const resolution = resolveLocal(context, name, base);
  const imported = !resolution.claimed || resolution.hidesOuter === true;
  const specifier = context.namespaceImports.get(name);
  if (path.length === 2 && imported && specifier !== undefined) {
    context.overwritten.namespaceMethods.push({ specifier, exportedName: path[0]!, method: path[1]! });
  }
  if (path.length !== 1) return;
  if (resolution.claimed && resolution.value !== undefined) {
    if ('name' in resolution.value) addOverwritten(context.overwritten.methods, resolution.value.name, path[0]!);
    return;
  }
  if (imported && context.importsByLocalName.has(name)) {
    addOverwritten(context.overwritten.importMethods, name, path[0]!);
  }
}

/** 이름별 메서드 집합에 하나를 더한다. */
function addOverwritten(target: Map<string, Set<string>>, name: string, method: string): void {
  const known = target.get(name) ?? new Set<string>();
  known.add(method);
  target.set(name, known);
}

/** 모듈의 그 메서드를 파일 어딘가에서 다른 값으로 바꿨는지 본다. */
function methodOverwritten(context: ScanContext, bound: BoundName, method: string): boolean {
  return 'name' in bound && overwritesMethod(context.overwritten.methods, bound.name, method);
}

/** 모듈 이름별 바꾼 메서드 표에 그 모듈의 그 메서드가 있는지 본다. 정하지 못한 모듈·메서드 이름은 모두를 덮는다. */
export function overwritesMethod(
  overwritten: ReadonlyMap<string, ReadonlySet<string>>,
  module: string,
  method: string,
): boolean {
  return [module, ANY_NAME].some((name) => {
    const methods = overwritten.get(name);
    return methods !== undefined && (methods.has(method) || methods.has(ANY_NAME));
  });
}

/** 레지스트리에서 꺼낸 모듈 값의 자리를 파일이 대역으로 바꿨는지 본다. */
function registryEntryOverwritten(context: ScanContext, bound: BoundName): boolean {
  return context.overwritten.registry || ('name' in bound && context.overwritten.entries.has(bound.name));
}

/** 한 소스 텍스트를 스캔해 사실 후보·바인딩·계수를 모은다. `tokenize`는 검사에서 토큰을 읽은 수를 셀 때 바꿔 넣는다. */
export function scanJsSource(source: string, tokenize = tokenizeJsSource): JsFileScan {
  const context = createBoundContext(source, tokenize);
  const importPositions = importStatementPositions(context.tokens);
  collectCalls(context, importPositions);
  collectIdentifierEscapes(context, importPositions);
  countInterpolationRegistryReferences(context);
  countUntracedEntries(context, importPositions);
  return {
    facts: context.facts,
    memberCalls: context.memberCalls,
    bindings: context.moduleBindings,
    constStrings: context.scopes.literalBindings(),
    imports: context.imports,
    exports: {
      ...(context.defaultExport === undefined
        ? {}
        : { defaultName: context.defaultExport }),
      named: context.namedExports,
      reexported: context.reexports,
    },
    counts: context.counts,
    identifierEscapes: context.identifierEscapes,
    overwrittenMethods: context.overwritten.methods,
    overwrittenImportMethods: context.overwritten.importMethods,
    overwrittenNamespaceMethods: context.overwritten.namespaceMethods,
  };
}

/** RN 전역 이벤트 구독의 이름과 실제 호출 토큰이다. */
export interface ScannedJsEvent {
  readonly channel: string;
  readonly dynamic: boolean;
  readonly token: JsToken;
}

/** 확인된 RN import와 직접 생성한 emitter에서만 구독을 읽는다. */
export function scanJsEvents(source: string): { facts: ScannedJsEvent[]; unsupported: number } {
  const context = createBoundContext(source);
  const { tokens } = context;
  const references = new Map<string, number[]>();
  tokens.forEach((token, index) => {
    if (token.kind !== 'identifier' && token.kind !== 'keyword') return;
    const positions = references.get(token.text) ?? [];
    positions.push(index);
    references.set(token.text, positions);
  });
  const declarations = eventDeclarations(tokens);
  const imports = context.imports.filter(({ specifier, exportedName }) => specifier === 'react-native' &&
    (exportedName === 'DeviceEventEmitter' || exportedName === 'NativeEventEmitter'));
  const importPositions = new Set<number>();
  for (let index = 0; index < tokens.length; index++) {
    const end = tokens[index]?.text === 'import' ? importStatementEnd(tokens, index) : undefined;
    if (end === undefined) continue;
    for (let cursor = index; cursor <= end; cursor++) importPositions.add(cursor);
    index = end;
  }
  // 선언·재대입·매개변수·다른 함수로 전달된 이름은 파일 범위에서 보수적으로 제외한다.
  const stable = (name: string, declaration = -1, constructor = false) => (references.get(name) ?? []).every((index) => {
    if (importPositions.has(index) || index === declaration ||
      ['.', '?.'].includes(tokens[index - 1]?.text ?? '')) return true;
    if (constructor && tokens[index - 1]?.text === 'new' && tokens[index + 1]?.text === '(') return true;
    return ['.', '?.'].includes(tokens[index + 1]?.text ?? '') &&
      tokens[index + 3]?.text === '(';
  });
  const constructors = new Set(imports.filter((entry) => entry.exportedName === 'NativeEventEmitter' &&
    !context.localNames.has(entry.localName) && stable(entry.localName, -1, true)).map(({ localName }) => localName));
  const receivers = new Map(imports.filter((entry) => entry.exportedName === 'DeviceEventEmitter' &&
    !context.localNames.has(entry.localName) && stable(entry.localName))
    .map(({ localName }) => [localName, { from: 0, to: tokens.length }]));
  let unsupported = imports.length - constructors.size - receivers.size;
  const namespaces = new Map<string, number>();
  const namespaceStable = (name: string, declaration: number) => (references.get(name) ?? []).every((index) => {
    if (index === declaration || importPositions.has(index) || ['.', '?.'].includes(tokens[index - 1]?.text ?? '')) return true;
    if (!['.', '?.'].includes(tokens[index + 1]?.text ?? '') ||
      tokens[index - 1]?.text === 'delete' || isPrefixUpdate(tokens, index - 1)) return false;
    const member = tokens[index + 2]?.text;
    if (member === 'NativeEventEmitter') return tokens[index - 1]?.text === 'new' && tokens[index + 3]?.text === '(';
    if (member === 'DeviceEventEmitter') return ['.', '?.'].includes(tokens[index + 3]?.text ?? '') && tokens[index + 5]?.text === '(';
    let end = index;
    while (['.', '?.'].includes(tokens[end + 1]?.text ?? '') && tokens[end + 2]?.kind === 'identifier') end += 2;
    // Namespace의 다른 export를 읽는 것은 허용하지만 멤버 대입·삭제는 제외한다.
    return !['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '??=', '&&=', '||=', '++', '--', '[']
      .includes(tokens[end + 1]?.text ?? '') &&
      !(['&&', '||', '??', '<<', '>>', '**'].includes(tokens[end + 1]?.text ?? '') && tokens[end + 2]?.text === '=');
  });
  const namespace = (name: string, declaration: number, from = 0) => {
    if (namespaceStable(name, declaration)) namespaces.set(name, from);
    else unsupported++;
  };
  for (const declaration of declarations) {
    const { nameIndex, valueIndex } = declaration;
    if (!declaration.fileScope || requireRedeclared(context, valueIndex) || readRequireSpecifier(tokens, valueIndex) !== 'react-native' ||
      !endsExpression(tokens, valueIndex + 3)) continue;
    namespace(tokens[nameIndex]!.text, nameIndex, valueIndex + 4);
  }
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index]?.text === 'import' && tokens[index + 1]?.text === '*' && tokens[index + 2]?.text === 'as' &&
      tokens[index + 3]?.kind === 'identifier' && tokens[index + 4]?.text === 'from' && tokens[index + 5]?.value === 'react-native') {
      namespace(tokens[index + 3]!.text, -1);
    }
  }
  const constructorOpen = (start: number): number | undefined => {
    if (tokens[start]?.text !== 'new' || ['.', '?.'].includes(tokens[start - 1]?.text ?? '')) return undefined;
    const name = tokens[start + 1]?.text ?? '';
    if (isShadowed(context, name, start + 1)) return undefined;
    if (constructors.has(name) && tokens[start + 2]?.text === '(') return start + 2;
    if (namespaces.has(name) && start >= namespaces.get(name)! && tokens[start + 2]?.text === '.' && tokens[start + 3]?.text === 'NativeEventEmitter' &&
      tokens[start + 4]?.text === '(') return start + 4;
    return undefined;
  };
  const handledConstructors = new Set<number>();
  for (const declaration of declarations) {
    const open = constructorOpen(declaration.valueIndex);
    if (open === undefined) continue;
    handledConstructors.add(open);
    const name = tokens[declaration.nameIndex]!;
    const end = findMatching(tokens, open, '(', ')');
    if (end === undefined || !endsExpression(tokens, end) || !stable(name.text, declaration.nameIndex) ||
      declaration.to === undefined || declaration.inForHeader ||
      (declaration.keyword !== 'const' && !declaration.fileScope)) {
      unsupported++; continue;
    }
    receivers.set(name.text, { from: end + 1, to: declaration.to });
  }
  const facts: ScannedJsEvent[] = [];
  const add = (methodIndex: number) => {
    const call = readNamedCall(context, methodIndex + 1);
    if (call === undefined) { unsupported++; return; }
    facts.push({ channel: boundChannel(call.value), dynamic: !('name' in call.value), token: tokens[methodIndex]! });
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const receiver = receivers.get(token.text);
    if (receiver !== undefined &&
      !['.', '?.'].includes(tokens[index - 1]?.text ?? '') &&
      ['.', '?.'].includes(tokens[index + 1]?.text ?? '') && tokens[index + 2]?.text === 'addListener' &&
      tokens[index + 3]?.text === '(') {
      if (index >= receiver.from && index < receiver.to && !isShadowed(context, token.text, index)) add(index + 2);
      else unsupported++;
    }
    if (namespaces.has(token.text) && index >= namespaces.get(token.text)! && !['.', '?.'].includes(tokens[index - 1]?.text ?? '') &&
      !isShadowed(context, token.text, index) && tokens[index + 1]?.text === '.' && tokens[index + 2]?.text === 'DeviceEventEmitter' &&
      ['.', '?.'].includes(tokens[index + 3]?.text ?? '') && tokens[index + 4]?.text === 'addListener' && tokens[index + 5]?.text === '(') add(index + 4);
    const open = constructorOpen(index);
    if (open !== undefined) {
      const end = findMatching(tokens, open, '(', ')');
      if (end !== undefined && tokens[end + 1]?.text === '.' && tokens[end + 2]?.text === 'addListener' &&
        tokens[end + 3]?.text === '(') add(end + 2);
      else if (!handledConstructors.has(open)) unsupported++;
    }
  }
  return { facts, unsupported };
}

/** 직접 선언의 초기화 위치·lexical 경계를 모아 파일 밖/초기화 전으로 바인딩을 퍼뜨리지 않는다. */
function eventDeclarations(tokens: readonly JsToken[]) {
  const braces: number[] = [];
  const parentheses: number[] = [];
  const ends = new Map<number, number>();
  const controlEnds = new Set<number>();
  const declarations: Array<{ keyword: string; nameIndex: number; valueIndex: number; scope: number | undefined; fileScope: boolean; inForHeader: boolean }> = [];
  tokens.forEach((token, index) => {
    if (['const', 'let', 'var'].includes(token.text) && tokens[index + 1]?.kind === 'identifier' && tokens[index + 2]?.text === '=') {
      declarations.push({ keyword: token.text, nameIndex: index + 1, valueIndex: index + 3,
        scope: braces.at(-1), fileScope: braces.length === 0 && parentheses.length === 0 &&
          !controlEnds.has(index - 1) && !['else', 'do', ':'].includes(tokens[index - 1]?.text ?? ''),
        inForHeader: parentheses.some((open) => tokens[open - 1]?.text === 'for' ||
          (tokens[open - 1]?.text === 'await' && tokens[open - 2]?.text === 'for')) });
    }
    if (token.text === '{') braces.push(index);
    else if (token.text === '}') { const open = braces.pop(); if (open !== undefined) ends.set(open, index); }
    else if (token.text === '(') parentheses.push(index);
    else if (token.text === ')') {
      const open = parentheses.pop();
      if (open !== undefined && !['.', '?.'].includes(tokens[open - 2]?.text ?? '') &&
        (['if', 'for', 'while', 'with'].includes(tokens[open - 1]?.text ?? '') ||
        (tokens[open - 1]?.text === 'await' && tokens[open - 2]?.text === 'for'))) controlEnds.add(index);
    }
  });
  return declarations.map((declaration) => ({ ...declaration,
    to: declaration.scope === undefined ? tokens.length : ends.get(declaration.scope) }));
}

/**
 * 첫 번째 순회: 바인딩·상수·import·export를 모은다.
 *
 * 호출 해석보다 선언 수집을 먼저 끝내야 선언보다 앞선 호출 위치도 같은
 * 바인딩으로 해석된다(TDZ 오류 코드는 실행 시 죽으므로 정적 탐지엔 무해하다).
 * 선언 초기값의 함수 본문도 이 순회가 읽는다(collectDeclaration이 멈춰 둔 선언을 본문 끝에서 이어 읽는다).
 */
function collectBindings(context: ScanContext): void {
  const { tokens } = context;
  for (let index = 0; index < tokens.length; index++) {
    // 선언 패턴에서는 기본값·계산 키 안의 본문만 읽고 나머지는 건너뛴다(suspendPattern).
    // 건너뛰는 기본값·계산 키의 재대입은 실행 순서대로 반영한다. 뒤 기본값의 대입은 앞 본문의 별칭에 닿지 않는다.
    for (let jump = context.patternJumps.get(index); jump !== undefined; jump = context.patternJumps.get(index)) index = followPatternJump(context, index, jump);
    const resumed = resumeDeclaration(context, index);
    if (resumed !== undefined) {
      index = resumed;
      continue;
    }
    const token = tokens[index]!;
    if (token.kind === 'keyword' && token.text === 'import') {
      index = collectImport(context, index);
      continue;
    }
    if (token.kind === 'keyword' && token.text === 'export') {
      index = collectExport(context, index);
      continue;
    }
    if (isDeclarationKeyword(tokens, index)) {
      index = collectDeclaration(context, index);
      continue;
    }
    // `function NAME`·`class NAME` 선언 — 본문도 계속 스캔한다.
    if (token.kind === 'keyword' &&
      (token.text === 'function' || token.text === 'class')) {
      let cursor = index + 1;
      if (tokens[cursor]?.text === '*') cursor++;
      const name = tokens[cursor];
      if (name !== undefined &&
        (name.kind === 'identifier' || name.kind === 'keyword') && !isAmbientRequire(tokens, index, name)) {
        context.localNames.add(name.text);
        // `require`는 가린 범위 밖의 호출이 정상 로더이므로 범위를 계산한다. 다른 이름은 파일 전체에서 로컬이다.
        if (name.text === 'require') {
          const shadow = functionNameScope(tokens, index);
          declareName(context, name.text, { shadow, bind: shadow });
        } else {
          context.functionOrClassNames.add(name.text);
        }
      }
      continue;
    }
    noteReassignment(context, index);
    // CommonJS `module.exports = <expr>`는 default export와 같다.
    if (
      token.kind === 'identifier' && token.text === 'module' &&
      tokens[index + 1]?.text === '.' &&
      tokens[index + 2]?.text === 'exports' &&
      tokens[index + 3]?.text === '='
    ) {
      const bound = readModuleExpression(context, index + 4);
      if (bound !== undefined && endsExpression(tokens, bound.endIndex)) {
        context.defaultExport = bound.value;
        context.trackedValueStarts.add(index + 4);
        // 조회 인자 안의 선언·재대입도 이 순회가 읽게 `=`까지만 지난다.
        index += 3;
      }
      continue;
    }
    // `exports.X = <expr>`는 named export다.
    if (
      token.kind === 'identifier' && token.text === 'exports' &&
      tokens[index + 1]?.text === '.' &&
      tokens[index + 2]?.kind === 'identifier' &&
      tokens[index + 3]?.text === '='
    ) {
      const bound = readModuleExpression(context, index + 4);
      if (bound !== undefined && endsExpression(tokens, bound.endIndex)) {
        context.namedExports.set(tokens[index + 2]!.text, bound.value);
        context.trackedValueStarts.add(index + 4);
        index += 3;
      }
    }
  }
}

/** 앞에 오면 `function`·`class`가 선언문이 아니라 식인 토큰이다. */
const expressionPrefixes = new Set([
  '=', '(', '[', ',', '?', ':', '=>', '||', '&&', '??', '||=', '&&=', '??=', '!', '~', '+', '-', '...',
  'return', 'typeof', 'void', 'delete', 'new', 'throw', 'yield', 'await', 'in', 'of', 'instanceof',
]);

/** 뒤에 줄바꿈이 오면 세미콜론이 끼어드는 키워드다. */
const lineTerminated = new Set(['return', 'break', 'continue', 'throw', 'yield']);

/**
 * 식이 이어질 수 있는 토큰 뒤라도 위치 `start`의 `function`·`class`가 새 문장인지 본다 — `case`·`default` 절과 라벨의 `:` 뒤, 줄이
 * 바뀐 `return` 등(주석 안의 줄바꿈 포함)의 뒤, 속성 이름(`x.delete`)의 뒤, non-null `!` 다음 줄이다. 같은 줄의 `!function`은 논리 부정이다.
 */
function startsDeclaration(tokens: readonly JsToken[], start: number): boolean {
  const before = tokens[start - 1]?.text ?? '';
  if (before === ':') return endsClause(tokens, start - 1) || endsLabel(tokens, start - 1);
  return (lineTerminated.has(before) && tokens[start - 1]!.line !== tokens[start]!.line) || ['.', '?.'].includes(tokens[start - 2]?.text ?? '') ||
    (before === '!' && breaksBefore(tokens, start) && isPostfixBang(tokens, start - 1));
}

/** 위치 `at`의 `!`가 non-null 후위 연산인지 본다. 같은 줄의 완결된 피연산자 뒤에만 오고, 제어문 머리 뒤에서는 논리 부정이다. */
function isPostfixBang(tokens: readonly JsToken[], at: number): boolean {
  let end = at;
  while (tokens[end]?.text === '!' && !breaksBefore(tokens, end)) end--;
  if (tokens[end]?.text === '}') return closesValue(tokens, end);
  return tokens[end]?.text !== '!' && !closesControlHead(tokens, end) && (isOperandEnd(tokens[end]) || isContextualName(tokens, end));
}

/** 위치 `close`의 `}`가 문장 블록이나 선언의 본문이 아니라 값(객체 리터럴, 함수·클래스 식)을 끝내는지 본다. */
function closesValue(tokens: readonly JsToken[], close: number): boolean {
  if (expressionBodyEnds(tokens).has(close)) return true;
  const open = openingOf(tokens, close);
  const before = tokens[(open ?? 0) - 1]?.text ?? '';
  if (open === undefined || before === '=>' || (before === '!' && breaksBefore(tokens, open))) return false;
  if (/^>+$/.test(before)) return !closesDeclaredType(tokens, open - 1);
  return (expressionPrefixes.has(before) || assignmentOperators.has(before) || binaryOnlyOperators.has(before) || ['<', '<<', '/'].includes(before)) &&
    (before === '!' || !startsDeclaration(tokens, open));
}

/**
 * `{` 바로 앞의 `>`(위치 `close`)가 비교·시프트 연산자(`n > {}`)가 아니라 타입을 닫는지 본다 — 클래스·인터페이스의 머리, 함수의 반환
 * 타입, 줄바꿈으로 끝난 타입 인수(`type T = A<B>⏎{}`)다. 뒤의 `{`는 본문이나 블록이다.
 */
function closesDeclaredType(tokens: readonly JsToken[], close: number): boolean {
  if (typeBodyOpens(tokens).has(close + 1) || returnTypeParamsClose(tokens, close + 1) !== undefined) return true;
  const open = breaksBefore(tokens, close + 1) ? typeParametersOpen(tokens, close) : undefined;
  return open !== undefined && balancedTypeArguments(tokens, open) === close;
}

/** 토큰 열마다 한 번 만든, 클래스·인터페이스 본문의 여는 `{` 위치다. */
const typeBodyTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** 클래스·인터페이스 본문의 여는 `{` 위치다. */
function typeBodyOpens(tokens: readonly JsToken[]): ReadonlySet<number> {
  let opens = typeBodyTables.get(tokens);
  if (opens === undefined) {
    opens = new Set(tokens.flatMap(({ kind, text }, at) => ((kind === 'keyword' && text === 'class') ||
      (text === 'interface' && isBindingIdentifier(tokens[at + 1]) && !breaksBefore(tokens, at + 1)) ? [classBodyOpen(tokens, at) ?? -1] : [])));
    typeBodyTables.set(tokens, opens);
  }
  return opens;
}

/**
 * 위치 `colon`의 `:`가 `switch`의 `case …:`·`default:` 절을 여는지 본다. 절은 `switch` 본문 바로 안에만 있으므로 객체의 키 `case:`·
 * `default:`는 아니다. 점 뒤의 `default`(`case o.default:`)는 어휘 분석이 이름으로 읽는다.
 */
function endsClause(tokens: readonly JsToken[], colon: number): boolean {
  let colons = clauseColonTables.get(tokens);
  if (colons === undefined) {
    // 판독이 다시 이 표를 물을 수 있어 먼저 걸어 두고, 덜 찬 표로 만든 반환 타입 판정은 버린다.
    clauseColonTables.set(tokens, colons = new Set());
    for (let at = 0; at < tokens.length; at++) {
      const { kind, text } = tokens[at]!;
      if (kind !== 'keyword' || (text !== 'case' && text !== 'default') || !insideSwitch(tokens, at)) continue;
      const end = text === 'case' ? caseColon(tokens, at) : tokens[at + 1]?.text === ':' ? at + 1 : undefined;
      if (end !== undefined) colons.add(end);
    }
    returnTypeTables.delete(tokens);
    returnTypeBodyTables.delete(tokens);
  }
  return colons.has(colon);
}

/** 토큰 열마다 한 번 만든, 절을 여는 `:` 위치다. */
const clauseColonTables = new WeakMap<readonly JsToken[], Set<number>>();

/** 위치 `at`이 `switch (…) {…}` 본문 바로 안인지 본다. */
function insideSwitch(tokens: readonly JsToken[], at: number): boolean {
  const body = enclosingOpen(tokens, at);
  if (body === undefined || tokens[body]!.text !== '{' || tokens[body - 1]?.text !== ')') return false;
  const keyword = tokens[(openingOf(tokens, body - 1) ?? 0) - 1];
  return keyword?.kind === 'keyword' && keyword.text === 'switch';
}

/** 토큰이 `switch`의 절을 시작하는 `case`·`default`인지 본다. 속성 이름은 어휘 분석이 이름으로 읽는다. */
function startsClause({ kind, text }: JsToken): boolean {
  return kind === 'keyword' && (text === 'case' || text === 'default');
}

/** `case`(위치 `at`)의 식을 끝내는 `:` 위치다. 삼항의 `:`는 그 `?`와 짝짓고, 함수·화살표의 반환 타입 `:`는 본문까지 지난다. */
function caseColon(tokens: readonly JsToken[], at: number): number | undefined {
  let ternaries = 0;
  for (let cursor = at + 1; cursor < tokens.length; cursor++) {
    const { kind, text } = tokens[cursor]!;
    // 같은 깊이의 다음 절까지 `:`가 없으면 끝을 알 수 없다. 뒤 절을 거듭 훑지 않는다.
    if (text === ';' || text === '}' || startsClause(tokens[cursor]!)) return undefined;
    if (text === '?') ternaries++;
    else if (text === ':') {
      const arrow = returnTypedArrow(tokens, cursor, ternaries > 0);
      if (arrow !== undefined) cursor = arrowBodyEnd(tokens, arrow + 1, ternaries > 0) - 1;
      else if (--ternaries < 0) return cursor;
    } else if (kind === 'keyword' && (text === 'function' || text === 'class')) cursor = functionBodyEnd(tokens, cursor) ?? cursor;
    const pair = bracketPairs.get(tokens[cursor]?.text ?? '');
    if (pair !== undefined) cursor = findMatching(tokens, cursor, tokens[cursor]!.text, pair) ?? tokens.length;
  }
  return undefined;
}

/**
 * 괄호 뒤의 `:`(위치 `colon`)가 반환 타입이 아니라 값을 나누는지 본다 — `case (x):` 절과, 같은 깊이 앞에 짝 없는 `?`가 있는 삼항
 * (`a ? (f()) : b`)이다. `function` 머리와 클래스 메서드의 `:`는 아니다. 클래스 멤버의 머리(이름·타입)에 있는 `?`는 삼항이 아니고, 거기가
 * 지금 멤버의 앞 경계다.
 */
function dividesValues(tokens: readonly JsToken[], colon: number): boolean {
  const heads = classFieldHeads(tokens);
  if (heads.has(colon) || opensFunctionType(tokens, colon)) return false;
  let colons = 0;
  for (let cursor = colon - 1, steps = 0; cursor >= 0 && steps <= CLAUSE_LOOKBEHIND; cursor--, steps++) {
    const { text } = tokens[cursor]!;
    if (text === ')' || text === ']' || text === '}') cursor = openingOf(tokens, cursor) ?? -1;
    // `>` 바로 뒤의 `=>`는 반환 타입의 타입 인수(`(): A<B, C> =>`)를 닫은 자리다.
    else if (/^>+$/.test(text) && tokens[cursor + 1]?.text === '=>') cursor = typeParametersOpen(tokens, cursor) ?? cursor;
    else if (text === '>' && tokens[cursor + 1]?.text === '(') cursor = arrowTypeParametersOpen(tokens, cursor) ?? cursor;
    else if (['(', '[', '{', ';', ','].includes(text) || heads.has(cursor)) break;
    else if (text === ':') {
      // 앞쪽 함수·화살표의 반환 타입 `:`는 삼항의 것이 아니다(`a ? b ? c : (): T => (f()) : d`).
      if (!opensFunctionType(tokens, cursor) && !opensArrowType(tokens, cursor)) colons++;
    } else if (text === '?' && !flowMaybeOpeners.has(tokens[cursor - 1]?.text ?? '') && --colons < 0) return true;
  }
  return endsClause(tokens, colon);
}

/** 위치 `colon`의 `:`가 `function` 머리의 반환 타입을 여는지 본다. */
function opensFunctionType(tokens: readonly JsToken[], colon: number): boolean {
  const open = tokens[colon - 1]?.text === ')' ? openingOf(tokens, colon - 1) : undefined;
  if (open === undefined) return false;
  return declaresFunction(tokens, />$/.test(tokens[open - 1]?.text ?? '') ? (typeParametersOpen(tokens, open - 1) ?? open) - 1 : open - 1);
}

/**
 * 화살표의 타입 매개변수(`<T,>(…) =>`)를 닫는 `>`(위치 `close`)에 짝인 `<` 위치다. 그 안의 쉼표는 식을 나누지 않는다. 값 뒤의 `<`는
 * 비교(`a < b ? c > (d) : e`)라 undefined다.
 */
function arrowTypeParametersOpen(tokens: readonly JsToken[], close: number): number | undefined {
  const end = findMatching(tokens, close + 1, '(', ')');
  if (end === undefined || (tokens[end + 1]?.text !== '=>' && !(tokens[end + 1]?.text === ':' && opensArrowType(tokens, end + 1)))) return undefined;
  const open = typeParametersOpen(tokens, close);
  const before = tokens[(open ?? 0) - 1];
  return before?.text === 'async' || !(isOperandEnd(before) || isBindingIdentifier(before)) ? open : undefined;
}

/** 위치 `colon`의 `:`가 매개변수 목록과 `=>` 사이의 반환 타입을 여는지 본다. */
function opensArrowType(tokens: readonly JsToken[], colon: number): boolean {
  const open = tokens[colon - 1]?.text === ')' ? openingOf(tokens, colon - 1) : undefined;
  return open !== undefined && startsArrow(tokens, open) && isParameterList(tokens, open, colon - 1) && tokens[returnTypeSpan(tokens, colon + 1) ?? -1]?.text === '=>';
}

/** 앞에 오면 그 `?`가 삼항이 아니라 Flow의 `?T`인 토큰이다. */
const flowMaybeOpeners = new Set([':', '|', '&', '=', '=>', '<']);

/** 위치 `colon`의 `:`가 문장 첫머리의 라벨을 끝내는지 본다. `{` 바로 뒤는 객체의 키일 수 있어 뺀다. */
function endsLabel(tokens: readonly JsToken[], colon: number): boolean {
  return isBindingIdentifier(tokens[colon - 1]) && [undefined, ';', '}'].includes(tokens[colon - 2]?.text);
}

/**
 * `function NAME`·`class NAME`(키워드 위치 `keyword`)의 이름이 보이는 범위다. 선언문은 감싼 블록이고, 함수가 아닌 블록에서는
 * 느슨한 모드의 끌어올림에 맞춰 감싼 함수 본문까지 넓힌다. 식의 이름은 그 함수 안에서만 보인다.
 */
function functionNameScope(tokens: readonly JsToken[], keyword: number): TokenRange {
  const sameLine = (at: number) => tokens[at - 1]?.line === tokens[at]!.line;
  const start = tokens[keyword - 1]?.text === 'async' && sameLine(keyword) ? keyword - 1 : keyword;
  if (expressionPrefixes.has(tokens[start - 1]?.text ?? '') && !startsDeclaration(tokens, start)) {
    const end = functionBodyEnd(tokens, keyword);
    if (end !== undefined) return { from: keyword, to: end };
  }
  let brace = enclosingBrace(tokens, keyword);
  for (let steps = 0; brace !== undefined && classifyBrace(tokens, brace) === 'block'; steps++) {
    // 끝까지 오르지 못하면 파일 전체로 본다(깊은 중첩에서 이차 시간이 들지 않게 한다).
    brace = steps < UNSHADOWED_WALK_LIMIT ? enclosingBrace(tokens, brace) : undefined;
  }
  return blockRange(tokens, brace);
}

/** 위치 `keyword`의 `function`·`class` 본문을 닫는 `}`다. 본문을 찾지 못하면 undefined다. */
function functionBodyEnd(tokens: readonly JsToken[], keyword: number): number | undefined {
  let body: number | undefined;
  if (tokens[keyword]!.text === 'function') {
    // 함수 머리는 `function`, `*`, 이름, 타입 매개변수, `(` 순이다. 객체의 키(`{ function: 2 }`)나 필드 이름은 뒤 함수의 본문과 이어지지 않는다.
    let open = keyword + 1;
    if (tokens[open]?.text === '*') open++;
    if (tokens[open]?.kind === 'identifier' || tokens[open]?.kind === 'keyword') open++;
    if (tokens[open]?.text === '<') {
      const angles = typeParametersEnd(tokens, open);
      if (angles !== undefined) open = angles + 1;
      else while (open < tokens.length && tokens[open]!.text !== '(' && open < keyword + UNSHADOWED_WALK_LIMIT) open++;
    }
    const close = tokens[open]?.text === '(' ? findMatching(tokens, open, '(', ')') : undefined;
    body = close === undefined ? undefined : bodyAfterParameters(tokens, close)?.body;
  } else {
    body = classBodyOpen(tokens, keyword);
  }
  return body !== undefined && tokens[body]?.text === '{' ? findMatching(tokens, body, '{', '}') : undefined;
}

/** `declare const require: …`·`declare function require(…)`인지 본다 — 실행 환경의 `require`를 알리는 타입 선언이라 가리지 않는다. */
function isAmbientRequire(tokens: readonly JsToken[], keyword: number, name: JsToken): boolean {
  return name.text === 'require' && tokens[keyword - 1]?.text === 'declare';
}

/**
 * 위치 `index`의 토큰이 재대입이면 표에 반영한다. 바깥 순회, 선언 초기값 구간(`const r = (M = x)`·`const s = [N] = a`
 * — 선언 수집이 읽고 바깥 순회는 건너뛴다), 선언 패턴의 기본값·계산 키에서 부른다.
 *
 * 모듈 객체의 재대입은 그 위치에서 이름을 차지한 선언의 바인딩을 무효화한다 — 해석 이름이 바뀌었을 수 있다. 대입·
 * 복합 대입(`&&=`·`+=` 등)·증감과 for-of/in의 선언 없는 대상이다. `obj.prop = v`의 prop은 로컬 바인딩이 아니라 속성명이다.
 * 구조 분해 대입(`({ M } = mocks)`·`[a, M] = pair`·`if (c) [M, N] = [N, M]`·`for ([k, M] of pairs)`)의 대상 이름도
 * 재대입이다. 감싼 대입 패턴의 직접 대상인 안쪽 패턴(`[[M] = x] = y`의 `[M]`)은 바깥 패턴이 함께 무효로 한다 — 패턴마다
 * 다시 훑으면 깊게 중첩된 대입에서 이차 시간이 든다.
 */
function noteReassignment(context: ScanContext, index: number): void {
  const { tokens } = context;
  const token = tokens[index]!;
  if (token.kind === 'template') {
    noteInterpolationReassignments(context, index);
    return;
  }
  if (isBindingIdentifier(token) && !['.', '?.'].includes(tokens[index - 1]?.text ?? '') &&
    reassignsName(context, index)) {
    invalidateBinding(context, token.text, index);
  }
  if ((token.text === '=' || (token.kind === 'keyword' && (token.text === 'of' || token.text === 'in'))) &&
    (tokens[index - 1]?.text === '}' || tokens[index - 1]?.text === ']')) {
    const open = openingOf(tokens, index - 1);
    if (open !== undefined && !coveredByEnclosingPattern(context, open) &&
      isAssignmentPattern(context, open, token.text !== '=')) {
      for (const { index: at } of patternBindingNames(tokens, open, index - 1)) {
        // `[C.run] = mocks`는 C가 아니라 C의 속성을 바꾼다(propertyWrites).
        if (!['.', '[', '!'].includes(tokens[at + 1]?.text ?? '')) invalidateBinding(context, tokens[at]!.text, at);
      }
    }
  }
}

/** 보간 본문 조각이 재대입할 수 있는 토큰(대입·복합 대입 연산자, 증감)이다. */
const interpolationAssigningTokens = new Set([...assignmentOperatorTexts(), '++', '--']);

/**
 * 보간 본문 조각의 위치 `at` 토큰이 재대입을 만들 수 있는지 본다 — 대입·복합 대입 연산자, 증감, 그리고 선언 없는 대상을
 * 받는 for-of/in 머리의 `for`(`` `${(() => { for (M of xs); })()}` ``)다. `for`는 반복문 머리일 때만이다 — 속성 이름
 * (`x.for`·`x.for(M)`)과 객체 키(`{ for: 1 }`)는 아니다.
 */
function assignsInInterpolation(segment: readonly JsToken[], at: number): boolean {
  const token = segment[at]!;
  if (token.kind === 'punct') return interpolationAssigningTokens.has(token.text);
  return token.kind === 'keyword' && token.text === 'for' && !['.', '?.'].includes(segment[at - 1]?.text ?? '') &&
    ['(', 'await'].includes(segment[at + 1]?.text ?? '');
}

/**
 * 템플릿 보간 안의 재대입을 반영한다(`` `${M = other}` `` 뒤의 `M.take()`). 보간은 토큰 하나라 그 안의 대입 대상을 정확히
 * 가르지 않는다 — 대입·증감·`for` 토큰이 있는 조각에서 대입 대상이 될 수 있는 이름을 모두 대상이 확실하지 않은 재대입으로
 * 템플릿 위치에 넣는다. 그래서 그 바인딩의 쓰임은 귀속하지 않고 센다. 속성 자리 이름과 멤버 접근·호출의 대상(`M.n++`의
 * M — 뒤에 `.`·`?.`·`[`·`(`·중첩 템플릿 자리)은 그 이름 자체를 바꾸지 않아 뺀다. 보간 안 함수의 매개변수·선언은 구분하지
 * 않는다(세는 쪽).
 */
function noteInterpolationReassignments(context: ScanContext, index: number): void {
  for (const segment of context.interpolations.get(index) ?? []) {
    if (!segment.some((_, at) => assignsInInterpolation(segment, at))) continue;
    const names = new Set<string>();
    segment.forEach((token, at) => {
      const after = segment[at + 1];
      if (isBindingIdentifier(token) && !['.', '?.'].includes(segment[at - 1]?.text ?? '') &&
        !(after !== undefined && (['.', '?.', '[', '('].includes(after.text) || after.kind === 'template'))) {
        names.add(token.text);
      }
    });
    for (const name of names) invalidateBinding(context, name, index, true);
  }
}

/**
 * 위치 `index`의 이름이 재대입되는지 본다 — 대입 연산자(복합 대입 포함) 앞, 같은 줄의 후위·앞의 전위 증감,
 * for-of/in 머리의 선언 없는 대상(`for (M of xs)`), 괄호로 감싼 대상(`(M) = x`). enum 멤버 초기값(`enum E { M = 1 }`)은
 * 대입이 아니다.
 */
function reassignsName(context: ScanContext, index: number): boolean {
  const { tokens } = context;
  // 값을 바꾸지 않는 non-null `!`·단언·괄호(`(M! as any) = x`)는 더 벗길 것이 없을 때까지 지난다.
  let first = index;
  let last = index;
  for (;;) {
    const next = tokens[last + 1]?.text ?? '';
    if (next === '!' && !breaksBefore(tokens, last + 1)) {
      last++;
      continue;
    }
    const asserted = assertedTargetEnd(tokens, first, last);
    if (asserted !== undefined) {
      last = asserted;
      continue;
    }
    if (tokens[first - 1]?.text !== '(' || next !== ')' || isForHeader(tokens, first - 1) ||
      (isOperandEnd(tokens[first - 2]) && !closesControlHead(tokens, first - 2))) break;
    first--;
    last++;
  }
  const after = tokens[last + 1];
  const before = tokens[first - 1]?.text;
  if (after !== undefined && (assignmentOperators.has(after.text) ||
    ((after.text === '++' || after.text === '--') && !breaksBefore(tokens, last + 1)))) {
    return !isEnumMemberName(tokens, index) && !isDeclaredMemberName(tokens, index);
  }
  // `++C.count`가 바꾸는 것은 이름이 아니라 그 멤버다.
  if (isPrefixUpdate(tokens, first - 1)) return !['.', '?.', '['].includes(after?.text ?? '');
  if (before === '(' && after?.kind === 'keyword' && (after.text === 'of' || after.text === 'in')) return isForHeader(tokens, first - 1);
  // 표기를 벗긴 패턴 요소(`[(M as any)] = x`)다. 벗길 것이 없는 이름은 패턴이 함께 무효로 한다.
  return last > index && isPatternElement(context, first, last);
}

/**
 * 대입 대상일 수 있는 자리의 식 `first`..`last`에 단언이 붙었으면 그 타입의 마지막 위치다. 단언 뒤에는 감싼 괄호·패턴의 끝이나
 * 반복문의 `of`·`in`이 와야 한다.
 */
function assertedTargetEnd(tokens: readonly JsToken[], first: number, last: number): number | undefined {
  const before = tokens[first - 1];
  if (!['(', '[', ',', ':', '...'].includes(before?.text ?? '') || typeColons.has(before!) || !isAssertionKeyword(tokens, last + 1)) return undefined;
  const end = assertionEnd(tokens, last + 2);
  return [')', ']', '}', ',', 'of', 'in'].includes(tokens[end]?.text ?? '') ? end - 1 : undefined;
}

/**
 * 위치 `index`의 이름이 값의 대입이 아니라 타입 별칭(`type get = C`), 타입 매개변수의 기본값(`class X<T = C>`), 클래스 필드
 * (`class X { get = C }`)의 선언인지 본다.
 */
function isDeclaredMemberName(tokens: readonly JsToken[], index: number): boolean {
  const before = tokens[index - 1];
  if (before?.kind === 'identifier' && before.text === 'type' && !breaksBefore(tokens, index) &&
    !['.', '?.'].includes(tokens[index - 2]?.text ?? '')) return true;
  return classFieldHeads(tokens).has(index) || (['<', ',', 'const'].includes(before?.text ?? '') && isTypeParameterName(tokens, index));
}

/** `type X<…>`·`class X<…>`·`interface X<…>`·`function f<…>`의 타입 매개변수 이름인지 거슬러 본다. 상한을 넘으면 아니다. */
function isTypeParameterName(tokens: readonly JsToken[], index: number): boolean {
  let depth = 0;
  for (let at = index - 1; at > 1 && index - at < TYPE_PARAMETER_LOOKBEHIND; at--) {
    const { text } = tokens[at]!;
    if (text === ';' || text === '(' || text === '[' || text === '{') return false;
    if (typeClosers.has(text) && !['>', '>>', '>>>'].includes(text)) {
      at = openingOf(tokens, at) ?? 0;
      continue;
    }
    if (text !== '=>') depth += typeClosers.get(text) ?? 0;
    if (text !== '<' || depth-- > 0) continue;
    const head = tokens[at - 2]?.text ?? '';
    if (!['type', 'class', 'interface', 'function'].includes(head) && tokens[at - 1]?.text !== 'function' &&
      !(head === '*' && startsGenerator(tokens, at - 2))) return false;
    return typeParametersEnd(tokens, at) !== undefined;
  }
  return false;
}

/** 위치 `star`의 `*`가 제너레이터 함수나 멤버의 표시인지 본다. 피연산자 뒤의 `*`는 곱셈이다(`2 * n < lo`). */
function startsGenerator(tokens: readonly JsToken[], star: number): boolean {
  const before = tokens[star - 1];
  if (before?.text === 'function') return true;
  const open = enclosingOpen(tokens, star);
  return open !== undefined && tokens[open]!.text === '{' && generatorPrefixes.has(before?.text ?? '') &&
    !['.', '?.'].includes(tokens[star - 2]?.text ?? '');
}

/** 객체·클래스의 제너레이터 멤버에서 `*` 앞에 오는 토큰이다. */
const generatorPrefixes = new Set(['{', ';', ',', '}', 'async', 'static', 'public', 'private', 'protected', 'readonly', 'override', 'abstract']);

/** 타입 매개변수·타입 인수 목록(여는 `<` 위치 `open`)을 닫는 토큰의 위치다. `=`가 붙은 `>=`도 닫는다. 닫히지 않으면 undefined다. */
function typeParametersEnd(tokens: readonly JsToken[], open: number): number | undefined {
  let depth = 0;
  const limit = Math.min(tokens.length, open + TYPE_ARGUMENTS_TOKEN_LIMIT);
  for (let at = open; at < limit; at++) {
    const { text } = tokens[at]!;
    if (typeOpeners.has(text)) depth += text.length;
    else if (/^>+=?$/.test(text)) {
      depth -= text.replace('=', '').length;
      if (depth <= 0) return at;
    } else if ([';', ')', ']', '}'].includes(text)) return undefined;
    const pair = bracketPairs.get(text);
    if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? limit;
  }
  return undefined;
}

/** 타입 매개변수 목록의 시작을 거슬러 찾는 토큰 수 상한이다. */
const TYPE_PARAMETER_LOOKBEHIND = 64;

/** 토큰 열마다 한 번 만든, 클래스 본문에서 필드의 첫 `=` 앞(이름·계산 이름·타입)에 있는 토큰 위치다. */
const classFieldTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** 클래스 멤버의 이름과 타입 자리다. 그 뒤의 `=`는 바깥 변수의 대입이 아니라 필드의 초기값이다. */
function classFieldHeads(tokens: readonly JsToken[]): ReadonlySet<number> {
  let heads = classFieldTables.get(tokens);
  if (heads !== undefined) return heads;
  const found = new Set<number>();
  let closings: ReadonlySet<string> | undefined;
  tokens.forEach((token, index) => {
    const open = token.kind === 'keyword' && token.text === 'class' ? classBodyOpen(tokens, index) : undefined;
    const close = open === undefined ? undefined : findMatching(tokens, open, '{', '}');
    let head = true;
    // 초기값에서 지금 읽는 단언의 타입, 아직 닫히지 않은 `<`, 타입 인수를 닫은 마지막 `>`다.
    let asserted: { readonly from: number; conditions: number; branches: number } | undefined;
    let angles: { readonly at: number; readonly tag: boolean }[] = [];
    let closed = -1;
    // 그중 피연산자 자리에서 연 JSX 태그나 타입 목록(`<Card⏎a={1}⏎/>`)의 수다. 그 안의 줄바꿈은 필드를 끝내지 않는다. 비교의 `<`는 세지 않는다.
    let tags = 0;
    // 이 초기값에서 열려 닫는 태그를 기다리는 JSX 요소의 이름이다. 이름공간·멤버 이름은 첫 낱말만 담는다.
    let elements: string[] = [];
    // 마지막으로 닫힌 JSX 요소의 끝이다.
    let element = -1;
    for (let at = open === undefined ? 0 : open + 1; close !== undefined && at < close; at++) {
      const { text } = tokens[at]!;
      if (text === ';' || (!head && tags === 0 && at !== asserted?.from && startsClassMember(tokens, at, asserted !== undefined || element === at - 1, closed))) head = true;
      else if (text === '=') head = false;
      if (head) found.add(at);
      if (head || (text === '=' && angles.length === 0)) {
        asserted = undefined;
        angles = [];
        tags = 0;
        if (head) elements = [];
      } else if (at !== asserted?.from && assertionKeywords.has(text) && !breaksBefore(tokens, at) && endsInitializer(tokens, at - 1, asserted !== undefined, closed)) {
        // 단언의 타입은 `as` 다음 줄에서 시작할 수도 있다.
        asserted = { from: at + 1, conditions: 0, branches: 0 };
      }
      else if (asserted !== undefined) {
        if (text === 'extends') asserted.conditions++;
        else if (text === '?' && asserted.conditions > 0) {
          asserted.conditions--;
          asserted.branches++;
        } else if (text === ':' && asserted.branches > 0) asserted.branches--;
        else if (valueSeparators.has(text) || (assertionOperators.has(text) && text !== '(' && completesType(tokens, at - 1))) asserted = undefined;
      }
      if (!head && typeOpeners.has(text)) {
        const angle = asserted === undefined ? undefined : balancedTypeArguments(tokens, at);
        if (angle !== undefined && angle < close) {
          at = closed = angle;
          continue;
        }
        // 열린 요소의 자식 자리에는 비교가 없다(`<A>⏎<B⏎a={1}⏎/>`).
        const tag = elements.length > 0 || !endsInitializer(tokens, at - 1, asserted !== undefined, closed);
        asserted = undefined;
        for (let count = text.length; count > 0; count--) angles.push({ at, tag });
        if (tag) tags += text.length;
      } else if (!head && /^>+=?$/.test(text)) {
        // 줄 끝의 `>`는 짝인 `<`부터 타입 인수로 읽히거나(`f<A>⏎`) JSX 요소를 닫을 때만(`<Card />⏎`) 식을 끝낸다. 아니면 비교다.
        const popped = angles.splice(-text.replace('=', '').length);
        const opened = popped[0]?.at;
        // `<`가 정규식으로 읽힌 닫는 태그 안에 있으면(`/B><C`, `/B></`) 그 토큰의 나머지가 태그의 앞부분이다.
        const embedded = opened !== undefined && tokens[opened]!.kind === 'other' ? unfinishedTag(tokens[opened]!.text) : undefined;
        const selfClosing = tokens[at - 1]!.text === '/' || (at - 1 === opened && embedded?.closing === false && tokens[opened]!.text.endsWith('/'));
        if (embedded?.closing === true) closeElement(elements, opened! + 1 === at ? '' : tokens[opened! + 1]!.text);
        else if (popped[0]?.tag === true && !selfClosing) {
          // 닫는 태그가 없으면 타입 단언(`<T>x`)이나 제네릭 화살표다.
          const name = embedded?.name ?? (opened! + 1 === at ? '' : tokens[opened! + 1]!.text);
          if ((closings ??= closingTagNames(tokens)).has(name)) elements.push(name);
        }
        if (opened !== undefined && !text.endsWith('=') && breaksBefore(tokens, at + 1) &&
          (selfClosing || embedded?.closing === true || balancedTypeArguments(tokens, opened) === at)) {
          closed = at;
          if (selfClosing || embedded?.closing === true) element = at;
        }
        for (const { tag } of popped) if (tag) tags--;
      } else if (!head && tokens[at]!.kind === 'other' && tokens[at - 1]!.text === '<' && elements.includes(closingTagName(text))) {
        // 어휘 분석은 닫는 태그(`</Card>`)의 `/`부터를 정규식으로 읽는다. 같은 줄에 닫는 태그가 이어지면(`</B></A>`) 다음 `/`에서 끊긴다.
        // 그 이름의 요소가 열려 있지 않으면 비교 뒤의 정규식이다(`0 < /><div/.source`).
        if (angles.pop()?.tag) tags--;
        closeElement(elements, closingTagName(text));
        if (continuesTag(text, elements, closings ??= closingTagNames(tokens))) {
          angles.push({ at, tag: true });
          tags++;
        } else {
          // 태그가 아닌 `/`에서 끝나면 그 뒤는 잘못 끊긴 정규식이다(`/A> : 0 < /></.source`). 그 줄의 끝까지 한 값으로 지난다.
          if (text.endsWith('/')) {
            while (at + 1 < close && !breaksBefore(tokens, at + 1)) {
              at++;
              const pair = bracketPairs.get(tokens[at]!.text);
              if (pair !== undefined) at = findMatching(tokens, at, tokens[at]!.text, pair) ?? at;
            }
          }
          element = at;
        }
      }
      // 메서드의 타입 매개변수와 필드 타입의 인수는 한 덩어리다. 그 안의 기본값 `=`는 초기값이 아니다.
      const end = head && text === '<' ? typeParametersEnd(tokens, at) : undefined;
      if (end !== undefined && end < close) {
        for (; at < end; at++) found.add(at);
        found.add(end);
        // `C: Box<any>=1`의 `>=`는 초기값의 `=`를 겸한다.
        if (tokens[end]!.text.endsWith('=')) head = false;
        continue;
      }
      const pair = bracketPairs.get(text);
      if (pair !== undefined) at = findMatching(tokens, at, text, pair) ?? close;
    }
  });
  heads = found;
  classFieldTables.set(tokens, heads);
  return heads;
}

/** 정규식으로 읽힌 닫는 태그(`/Card>…`)의 첫 이름이다. `</>`면 빈 문자열이다. */
function closingTagName(text: string): string {
  return /^\/\s*([^\s.:\-<>/]*)[^<>]*>/.exec(text)?.[1] ?? '/';
}

/** 정규식으로 읽힌 닫는 태그 안에서 이어진 태그 하나다. `from`은 `<`의 위치, `complete`는 `>`까지 있는지다. */
interface EmbeddedTag { readonly from: number; readonly name: string; readonly closing: boolean; readonly complete: boolean }

/** 정규식으로 읽힌 닫는 태그(`/A><B x={a > 1}>…`) 안의 `<`마다 태그를 읽는다. 속성의 중괄호와 따옴표 안의 `>`는 태그를 끝내지 않는다. */
function embeddedTags(text: string): EmbeddedTag[] {
  const tags: EmbeddedTag[] = [];
  let tag: { from: number; name: string; closing: boolean } | undefined;
  let braces = 0;
  let quote = '';
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '{') braces++;
    else if (char === '}') braces = Math.max(0, braces - 1);
    else if (braces > 0) continue;
    else if (char === '<' && text[at + 1] === '<') {
      // 시프트 연산이다.
      at++;
      tag = undefined;
    } else if (char === '<') {
      const [, slash, name] = /^\s*(\/?)([^\s.:\-<>/{}]*)/.exec(text.slice(at + 1, at + 129))!;
      tag = { from: at, name: name!, closing: slash === '/' };
    } else if (tag !== undefined && char === '>') {
      tags.push({ ...tag, complete: true });
      tag = undefined;
    } else if (tag !== undefined && (char === '"' || char === "'")) quote = char;
  }
  if (tag !== undefined) tags.push({ ...tag, complete: false });
  return tags;
}

/**
 * 정규식으로 읽힌 닫는 태그 뒤의 나머지에서 연 요소를 `elements`에 담고, 토큰이 끝나지 않은 태그에서 끝나는지 돌려준다. 바깥 요소가 열려
 * 있거나 앞이 연산자일 때만 태그다(`/A> : <B /`). 아니면 비교다(`/A> : 0 < /`).
 */
function continuesTag(text: string, elements: string[], closings: ReadonlySet<string>): boolean {
  for (const { from, name, closing, complete } of embeddedTags(text)) {
    let before = from - 1;
    while (/\s/.test(text[before]!)) before--;
    const opens = elements.length > 0 || (!closing && !/[\w$)\]}"'`]/.test(text[before]!));
    if (!complete) return opens;
    if (opens && closings.has(name)) elements.push(name);
  }
  return false;
}

/** 정규식으로 읽힌 닫는 태그 뒤에 같은 토큰 안에서 열리고 끝나지 않은 태그(`/B><C a`, `/B></`)다. */
function unfinishedTag(text: string): EmbeddedTag | undefined {
  const last = embeddedTags(text).at(-1);
  return last?.complete === false ? last : undefined;
}

/** 파일에 있는 닫는 태그의 첫 이름들이다. 정규식으로 읽힌 토큰 안에서 이어진 것(`/B></`)도 담는다. */
function closingTagNames(tokens: readonly JsToken[]): ReadonlySet<string> {
  const names = new Set<string>();
  tokens.forEach(({ kind, text }, at) => {
    if (kind !== 'other') return;
    if (tokens[at - 1]?.text === '<') names.add(closingTagName(text));
    if (unfinishedTag(text)?.closing === true) names.add(tokens[at + 1]?.text === '>' ? '' : tokens[at + 1]?.text ?? '');
  });
  return names;
}

/** 이름이 `name`인 가장 안쪽 JSX 요소를 그 안에서 연 것과 함께 닫는다. */
function closeElement(elements: string[], name: string): void {
  const last = elements.lastIndexOf(name);
  if (last !== -1) elements.length = last;
}

/**
 * 필드 초기값 뒤 위치 `at`에서 줄바꿈으로 새 멤버가 시작되는지 본다. `asserted`는 앞이 뒤에 접근이 오지 않는 단언의 타입이나 JSX 요소인지, `closed`는 타입 인수를 닫은 `>`다.
 */
function startsClassMember(tokens: readonly JsToken[], at: number, asserted: boolean, closed: number): boolean {
  if (!breaksBefore(tokens, at) || !endsInitializer(tokens, at - 1, asserted, closed)) return false;
  // 화살표 함수의 블록 본문 뒤에는 연산도 접근도, 후위 증감과 단언의 타입·JSX 뒤에는 접근도 오지 않는다. 다음 줄의 `[`·`*`는 계산 이름과
  // 제너레이터다.
  const previous = tokens[at - 1]!.text;
  if (previous === '}' && ['[', '*'].includes(tokens[at]!.text) && tokens[(openingOf(tokens, at - 1) ?? 0) - 1]?.text === '=>') return true;
  if (tokens[at]!.text === '[' && (asserted || ['++', '--'].includes(previous))) return true;
  return !expressionContinuations.has(tokens[at]!.text);
}

/**
 * 필드 초기값의 식이나 단언의 타입이 위치 `end`에서 끝날 수 있는지 본다. 전위 연산자(`++`·`!`·`void`)와 비교의 `>`는 다음 줄의
 * 피연산자로 이어진다.
 */
function endsInitializer(tokens: readonly JsToken[], end: number, asserted: boolean, closed: number): boolean {
  const { kind, text } = tokens[end]!;
  if (/^>+$/.test(text)) return end === closed;
  // 타입 연산자(`as keyof⏎T`)는 다음 줄의 피연산자로 이어진다.
  if (asserted && typeOperators.has(text) && !completesType(tokens, end)) return false;
  if (text === '++' || text === '--') return isPostfixUpdate(tokens, end);
  if (text === '!') {
    let operand = end;
    while (tokens[operand]!.text === '!' && !breaksBefore(tokens, operand)) operand--;
    return operand < end && tokens[operand]!.text !== '!' && endsInitializer(tokens, operand, asserted, closed);
  }
  return isOperandEnd(tokens[end]) || isBindingIdentifier(tokens[end]) || text === '}' || (kind === 'other' && /^\/./.test(text)) ||
    (asserted && (plainTypeNames.has(text) || completesType(tokens, end)));
}

/** 위치 `at`의 토큰이 뒤 피연산자를 바꾸는 전위 `++`·`--`인지 본다. `a++⏎C`의 `++`는 앞 값의 것이다. */
function isPrefixUpdate(tokens: readonly JsToken[], at: number): boolean {
  return ['++', '--'].includes(tokens[at]?.text ?? '') && !isPostfixUpdate(tokens, at);
}

/** 위치 `at`의 `++`·`--`가 앞 값에 붙은 후위 연산인지 본다. 전위 연산은 다음 줄의 피연산자로도 이어진다. */
function isPostfixUpdate(tokens: readonly JsToken[], at: number): boolean {
  let operand = at - 1;
  let joined = !breaksBefore(tokens, at);
  while (joined && tokens[operand]?.text === '!') joined = !breaksBefore(tokens, operand--);
  // 제어문 머리의 `)`와 반복문의 `of` 뒤는 새 문장이나 식의 시작이다(`if (a) ++x`).
  return joined && (isOperandEnd(tokens[operand]) || isBindingIdentifier(tokens[operand])) &&
    !closesControlHead(tokens, operand) && !isLoopSeparator(tokens, operand);
}

/** 위치 `keyword`의 `class`가 여는 본문 `{`다. 타입 인수와 상속절 안의 중괄호는 지난다. 클래스가 아니면 undefined다. */
function classBodyOpen(tokens: readonly JsToken[], keyword: number): number | undefined {
  // `class`라는 이름의 멤버·속성·JSX 속성이다.
  if (['(', ':', ',', '=', '}', ';', '?', '!'].includes(tokens[keyword + 1]?.text ?? '')) return undefined;
  let angles = 0;
  // 상속절 안에서 먼저 닫혀야 할 클래스·함수 식의 본문 수다.
  let inner = 0;
  for (let at = keyword + 1; at < tokens.length && at < keyword + TYPE_ARGUMENTS_TOKEN_LIMIT; at++) {
    const { kind, text } = tokens[at]!;
    if (kind === 'keyword' && (text === 'class' || text === 'function')) inner++;
    else if (typeOpeners.has(text)) angles += text.length;
    // `T extends A<B>=[]`의 `>=`도 타입 인수를 닫는다.
    else if (/^>+=?$/.test(text)) angles -= text.replace('=', '').length;
    else if (text === '{' && angles <= 0 && tokens[at - 1]!.text !== 'extends' && inner-- === 0) return at;
    else if (text === ';' || text === ')' || text === ']' || text === '}') return undefined;
    const pair = bracketPairs.get(text);
    if (pair !== undefined) {
      const close = findMatching(tokens, at, text, pair);
      if (close === undefined) return undefined;
      at = close;
    }
  }
  return undefined;
}

/** 위치 `close`의 `)`가 제어문 머리(`if (…)`·`while (…)`·`for (…)`·`with (…)`)를 닫는지 본다 — 뒤는 문장의 시작이다. */
function closesControlHead(tokens: readonly JsToken[], close: number): boolean {
  if (tokens[close]?.text !== ')') return false;
  const open = openingOf(tokens, close);
  if (open === undefined) return false;
  const head = tokens[open - 1]?.text ?? '';
  return isForHeader(tokens, open) ||
    (['if', 'while', 'with'].includes(head) && !['.', '?.'].includes(tokens[open - 2]?.text ?? ''));
}

/**
 * 위치의 재대입을 표에 반영한다. 그 위치를 확실히 가린 매개변수가 있으면 대입은 그 매개변수(나 그 함수 안 선언)의
 * 것이라 바깥 바인딩에 닿지 않는다. 함수 머리인지 정하지 못한 목록의 매개변수 바깥 바인딩은 대상이 확실하지 않다.
 */
function invalidateBinding(context: ScanContext, name: string, index: number, uncertain = false): void {
  // 대상이 확실하지 않은 대입(템플릿 보간 안)은 모든 바깥 묶음까지 불확실로 둔다 — 그 바인딩의 모듈 쓰임을 센다.
  const floor = uncertain ? Infinity : context.paramShadows.innermostFrom(name, index) ?? -Infinity;
  const certainFloor = context.paramShadows.innermostCertainFrom(name, index) ?? -Infinity;
  context.scopes.invalidate(name, index, floor, certainFloor);
  recordBindingEvent(context, name, { kind: 'invalidate', index, floor, certainFloor });
  if (context.registryCandidates.has(name)) {
    // 레지스트리 바인딩에 무엇을 대입했는지(레지스트리를 다시 넣었을 수도 있다) 스캔은 모른다 — 대상이 확실하지 않은
    // 재대입으로 넣어, 그 바인딩의 접근을 사실로도 조용한 누락으로도 두지 않고 센다.
    context.registryEvents.push({ kind: 'invalidate', name, index, floor: Infinity, certainFloor });
    context.registryScopes.invalidate(name, index, Infinity, certainFloor);
  }
}

/**
 * 여는 괄호 `open`의 `{…}`·`[…]`가 대입(또는 for-of/in, `forHead`)의 구조 분해 대상인지 본다. 선언 패턴은 선언 수집이
 * 읽고, 확실한 함수 머리의 매개변수 패턴(`function f({ M } = {})`)은 대입이 아니다(함수 머리인지 정하지 못한 목록의
 * 패턴은 대입으로 보고, 그 매개변수 목록 바깥의 바인딩은 대상이 확실하지 않다고 둔다). `x[i] = v`의 `[`(피연산자 뒤)는
 * 멤버 접근이다 — 제어문 머리 `)` 뒤(`if (c) [M, N] = …`)는 문장 시작이다. `:` 뒤의 `{…}`는 타입 주석이나 중첩 패턴의
 * 기본값이라 보지 않는다(`case 'x': [M] = …`의 `[`는 본다). 결과는 괄호마다 기억한다.
 */
function isAssignmentPattern(context: ScanContext, open: number, forHead: boolean): boolean {
  const key = open * 2 + (forHead ? 1 : 0);
  const known = context.assignmentPatterns.get(key);
  if (known !== undefined) return known;
  const result = decideAssignmentPattern(context, open, forHead);
  context.assignmentPatterns.set(key, result);
  return result;
}

/** isAssignmentPattern의 판정 본체다(기억하지 않는다). */
function decideAssignmentPattern(context: ScanContext, open: number, forHead: boolean): boolean {
  const { tokens } = context;
  const before = tokens[open - 1];
  if (forHead) return before?.text === '(' && isForHeader(tokens, open - 1);
  // 문맥 키워드인 이름 뒤의 `[`도 멤버 접근이고(`of[C.run] = mock`), 클래스 본문의 `[식] = 값`은 계산 이름의 필드다.
  if (tokens[open]!.text === '[' && ((before?.kind === 'keyword' && before.text !== 'let' && isBindingIdentifier(before) &&
    !isLoopSeparator(tokens, open - 1)) || classFieldHeads(tokens).has(open))) return false;
  if (before !== undefined && (['const', 'let', 'var'].includes(before.text) || (tokens[open]!.text === '['
    ? isOperandEnd(before) && !closesControlHead(tokens, open - 1)
    : before.text === ':' || !['(', ',', '=', '[', ';', '{', '}'].includes(before.text)))) {
    return false;
  }
  const root = patternRoot(context, open);
  return root === -1 || tokens[root]!.text !== '(' || parameterListCertainty(context, root) !== 'certain';
}

/** 패턴 자리의 괄호(`[`, 여는 괄호·`,`·`[`·`:` 뒤의 `{`)인지 본다. */
function isPatternBracket(tokens: readonly JsToken[], open: number): boolean {
  const text = tokens[open]?.text;
  return text === '[' || (text === '{' && ['(', ',', '[', ':'].includes(tokens[open - 1]?.text ?? ''));
}

/**
 * 감싼 패턴 괄호를 따라 올라 처음 만나는 패턴 아닌 괄호의 위치다(없으면 -1). 함수 본문·블록의 `{`에서 멈춘다 — 기본값
 * 화살표 본문 안의 대입(`f(a = () => { [M] = x; })`)은 대입이다. 지나간 패턴 괄호마다 결과를 기억해 다시 오르지 않는다.
 */
function patternRoot(context: ScanContext, open: number): number {
  const { tokens } = context;
  const path: number[] = [];
  let cursor = enclosingOpen(tokens, open);
  let root: number | undefined;
  while (cursor !== undefined && isPatternBracket(tokens, cursor)) {
    root = context.patternRoots.get(cursor);
    if (root !== undefined) break;
    path.push(cursor);
    cursor = enclosingOpen(tokens, cursor);
  }
  root ??= cursor ?? -1;
  for (const passed of path) context.patternRoots.set(passed, root);
  return root;
}

/**
 * 패턴 괄호 `open`이 감싼 대입 패턴의 직접 대상(요소·`...` 뒤·속성 값)이면 바깥 패턴이 그 이름까지 무효로 하므로 따로
 * 보지 않는다. 바깥 패턴의 기본값 식 안 대입(`[a = [M] = z] = y`)은 직접 대상이 아니라 따로 본다.
 */
function coveredByEnclosingPattern(context: ScanContext, open: number): boolean {
  const { tokens } = context;
  if (!['[', ',', ':', '...'].includes(tokens[open - 1]?.text ?? '')) return false;
  const enclosing = enclosingOpen(tokens, open);
  if (enclosing === undefined || (tokens[enclosing]!.text !== '[' && tokens[enclosing]!.text !== '{')) return false;
  // 객체 패턴의 `[식]: 대상`에서 식은 읽기만 하는 계산 키다.
  if (tokens[enclosing]!.text === '{' && tokens[open]!.text === '[' && tokens[open - 1]!.text !== ':') return false;
  const close = findMatching(tokens, enclosing, tokens[enclosing]!.text, tokens[enclosing]!.text === '[' ? ']' : '}');
  const after = close === undefined ? undefined : tokens[close + 1];
  if (after?.text === '=') return isAssignmentPattern(context, enclosing, false);
  return after?.kind === 'keyword' && (after.text === 'of' || after.text === 'in') &&
    isAssignmentPattern(context, enclosing, true);
}

/**
 * 여는 `(`가 매개변수 목록인지와 그 확실성이다. 'certain'은 `function` 머리·화살표(`) =>`, 화살표 함수 식이 올 자리의
 * `(…): T =>`), 'tentative'는 뒤 `{`로만 추론한 메서드 약칭·삼항 `?` 바로 뒤의 `(…): T =>`, 'none'은 매개변수 목록이
 * 아닌 경우다.
 */
function parameterListCertainty(context: ScanContext, open: number): 'certain' | 'tentative' | 'none' {
  const known = context.parameterListOpens.get(open);
  if (known !== undefined) return known ? 'tentative' : 'certain';
  let result = context.parameterListResults.get(open);
  if (result === undefined) context.parameterListResults.set(open, result = decideParameterList(context.tokens, open));
  return result;
}

/** parameterListCertainty의 판정 본체다(기억하지 않는다). */
function decideParameterList(tokens: readonly JsToken[], open: number): 'certain' | 'tentative' | 'none' {
  const close = findMatching(tokens, open, '(', ')');
  if (close === undefined) return 'none';
  if (tokens[close + 1]?.text === '=>') return 'certain';
  if (tokens[close + 1]?.text !== ':' || tokens[returnTypeEnd(tokens, close + 2) ?? -1]?.text !== '=>') return 'none';
  const kind = arrowParameterKind(tokens, open, true);
  return kind === 'function' ? 'certain' : kind === 'ambiguous' ? 'tentative' : 'none';
}

/**
 * 위치 `index`가 바깥 순회가 멈춰 둔 선언문의 본문 끝이면 그 선언을 이어 읽고 끝 위치를 돌려준다. 순회가 본문
 * 끝을 건너뛰었으면(끝나지 않은 타입 주석이 파일 끝까지 간 경우 등) 그 선언은 이어 읽지 않는다.
 */
function resumeDeclaration(context: ScanContext, index: number): number | undefined {
  const pending = context.suspendedDeclarations;
  while (pending.length > 0 && pending.at(-1)!.close < index) pending.pop();
  const top = pending.at(-1);
  if (top === undefined || top.close !== index) return undefined;
  pending.pop();
  return collectDeclaration(context, top.start, top.exported, top);
}

/**
 * `const`·`let`·`var` 키워드가 선언문을 시작하는지 본다. 속성 이름(`obj.var`)과 `as const` 단언은 선언이 아니고, 뒤가
 * 선언자 모양이 아니면 — 객체 리터럴 키 `{ const: 1 }`(순회가 초기값의 객체 리터럴도 읽는다), `const enum E {`,
 * `<const T>`, JSX 글자 `let you know` — 선언으로 읽지 않는다. 잘못 읽은 선언자는 같은 이름의 바깥 바인딩을 가려 참
 * 사실을 조용히 지운다.
 */
function isDeclarationKeyword(tokens: readonly JsToken[], index: number): boolean {
  const token = tokens[index]!;
  if (token.kind !== 'keyword' || (token.text !== 'const' && token.text !== 'let' && token.text !== 'var')) return false;
  return !['.', '?.'].includes(tokens[index - 1]?.text ?? '') && !isAssertionKeyword(tokens, index - 1) && index + 1 < tokens.length &&
    declaratorStarts(tokens, index + 1);
}

/** 선언자 이름 뒤에 올 수 있는 토큰이다(초기값·다음 선언자·문장 끝·타입 주석·확정 할당 `!`·for 머리·감싼 괄호 끝). */
const declaratorFollowers = new Set(['=', ',', ';', ':', '!', 'of', 'in', ')', '}']);

/**
 * 위치 `at`에서 선언자가 시작하는지 본다 — 이름 뒤에 선언자를 잇는 토큰이나 줄바꿈(ASI)이 오거나, 구조 분해 패턴
 * 뒤에 `=`·`:`·`of`·`in`이 온다.
 */
function declaratorStarts(tokens: readonly JsToken[], at: number): boolean {
  const first = tokens[at]!;
  if (first.text === '{' || first.text === '[') {
    const close = findMatching(tokens, at, first.text, first.text === '{' ? '}' : ']');
    return close !== undefined && ['=', ':', 'of', 'in'].includes(tokens[close + 1]?.text ?? '');
  }
  if (first.kind !== 'identifier' && first.kind !== 'keyword') return false;
  const after = tokens[at + 1];
  return after === undefined || after.line !== first.line || declaratorFollowers.has(after.text);
}

/** `import ... from 'spec'` 절의 로컬 바인딩을 기록한다. */
function collectImport(context: ScanContext, start: number): number {
  const { tokens } = context;
  const end = importStatementEnd(tokens, start);
  // import 문이 아닌 `import`(import.meta, 객체 키, JSX 낱말)는 문자열까지 읽어 뒤 코드를 삼키지 않는다.
  if (end === undefined) return start;
  // TS `import X = require('spec')`는 X 하나의 default import다.
  if (tokens[start + 2]?.text === '=') {
    return recordImport(context, [{ name: tokens[start + 1]!.text, exported: 'default' }], tokens[end - 1]!, end);
  }
  let index = start + 1;
  const clause: { name: string; exported: string | 'default' }[] = [];
  const inBraceClause = createBraceClauseTracker(tokens, start + 1);
  while (index < tokens.length) {
    const token = tokens[index]!;
    // `import type ...`는 문 전체가 타입 전용 — 런타임 바인딩이 아니다.
    // 키워드만 건너뛰면 절 이름이 그대로 수집되므로 specifier까지 건너뛴다.
    if (token.text === 'type' && index === start + 1) {
      let cursor = index + 1;
      while (cursor < tokens.length &&
        tokens[cursor]!.kind !== 'string' && tokens[cursor]!.text !== ';') {
        cursor++;
      }
      return cursor;
    }
    // `import { type A, B }`의 인라인 타입 지정은 그 이름만 바인딩에서 뺀다.
    if (token.text === 'type' && inBraceClause(index)) {
      const after = tokens[index + 1];
      if ((after?.kind === 'identifier' || after?.kind === 'keyword') &&
        (after.text !== 'as' || tokens[index + 2]?.text === 'as' || [',', '}'].includes(tokens[index + 2]?.text ?? ''))) {
        // `type Foo as Bar`의 별칭도 타입이다. 남기면 앞 값 import의 별칭으로 읽힌다.
        index += tokens[index + 2]?.text === 'as' ? 4 : 2;
        continue;
      }
    }
    if (token.kind === 'string') {
      // `import 'spec'` 부작용 전용이거나 절 뒤의 specifier다.
      if (clause.length > 0) return recordImport(context, clause, token, index);
      return index;
    }
    if (token.text === 'from') {
      const specifier = tokens[index + 1];
      return specifier?.kind === 'string'
        ? recordImport(context, clause, specifier, index + 1)
        : index;
    }
    if (token.text === 'as') {
      const alias = tokens[index + 1];
      const last = clause.at(-1);
      // `* as NS`의 네임스페이스는 import 목록에 넣지 않는다 — `import X, * as NS`에서 앞 default 이름 X를
      // NS로 바꾸면 X가 사라지고 NS가 default로 기록된다.
      if (tokens[index - 1]?.text !== '*' && last !== undefined &&
        (alias?.kind === 'identifier' || alias?.kind === 'keyword')) {
        clause[clause.length - 1] = { name: alias.text, exported: last.exported };
      }
      index += 2;
      continue;
    }
    if (token.kind === 'identifier' || token.kind === 'keyword') {
      // 중괄호 안이면 named export, 아니면 default다.
      clause.push({
        name: token.text,
        exported: inBraceClause(index) ? token.text : 'default',
      });
      index++;
      continue;
    }
    index++;
  }
  return index;
}

/** 수집한 import 절을 specifier와 함께 기록한다. */
function recordImport(
  context: ScanContext,
  clause: readonly { name: string; exported: string | 'default' }[],
  specifier: JsToken,
  endIndex: number,
): number {
  for (const entry of clause) {
    const scanned: ScannedImport = {
      localName: entry.name,
      specifier: specifier.value ?? specifier.text,
      exportedName: entry.exported,
      token: specifier,
    };
    context.imports.push(scanned);
    const sameName = context.importsByLocalName.get(entry.name);
    if (sameName === undefined) context.importsByLocalName.set(entry.name, [scanned]);
    else sameName.push(scanned);
  }
  return endIndex;
}

/**
 * import 절의 위치가 `{` 절 안(named import)인지 답하는 판정을 만든다.
 *
 * `from`부터 위치 `to` 앞까지의 `{`·`}` 깊이가 양수면 안이다. 판정할 위치는 줄지
 * 않아야 한다 — 이전 위치까지 센 깊이를 이어 쓰므로 한 절의 판정 전체가 절 길이에
 * 선형이다. 위치마다 처음부터 다시 세면 긴 절(`import a a a …`)에서 이차 시간이 든다.
 */
export function createBraceClauseTracker(
  tokens: readonly JsToken[],
  from: number,
): (to: number) => boolean {
  let next = from;
  let depth = 0;
  return (to) => {
    for (; next < to; next++) {
      const text = tokens[next]!.text;
      if (text === '{') depth++;
      if (text === '}') depth--;
    }
    return depth > 0;
  };
}

/** `export` 뒤의 default·named 모듈 바인딩을 수집한다. */
function collectExport(context: ScanContext, start: number): number {
  const { tokens } = context;
  const next = tokens[start + 1];
  if (next === undefined) return start;
  if (next.kind === 'keyword' && next.text === 'default') {
    const bound = readModuleExpression(context, start + 2);
    if (bound !== undefined && endsExpression(tokens, bound.endIndex)) {
      context.defaultExport = bound.value;
      context.trackedValueStarts.add(start + 2);
      return start + 1;
    }
    // `export default M` — 로컬 바인딩을 거치는 형태다.
    const ident = tokens[start + 2];
    if (ident?.kind === 'identifier') {
      const resolved = boundValueAt(context, ident.text, start + 2);
      if (resolved !== undefined) {
        context.defaultExport = resolved;
        context.trackedValueStarts.add(start + 2);
      }
      return start + 1;
    }
    return start + 1;
  }
  if (next.kind === 'keyword' &&
    (next.text === 'const' || next.text === 'let' || next.text === 'var')) {
    // `export const X = <moduleExpr>` — 이 선언이 모듈 값에 묶은 이름이 named export다.
    return collectDeclaration(context, start + 1, true);
  }
  if (next.text === '{') {
    // `export { A, B as C }`(로컬)와 `export { A as B } from 'spec'`(배럴) 둘 다다.
    const close = findMatching(tokens, start + 1, '{', '}');
    if (close === undefined) return start;
    const pairs: { source: string; exported: string }[] = [];
    for (let index = start + 2; index < close; index++) {
      const token = tokens[index]!;
      if (token.kind === 'identifier' || token.kind === 'keyword') {
        if (token.text === 'as') {
          const alias = tokens[index + 1];
          const last = pairs.at(-1);
          if (alias !== undefined &&
            (alias.kind === 'identifier' || alias.kind === 'keyword') &&
            last !== undefined) {
            pairs[pairs.length - 1] = { source: last.source, exported: alias.text };
            index++;
          }
          continue;
        }
        pairs.push({ source: token.text, exported: token.text });
      }
    }
    // `from 'spec'`이 뒤따르면 배럴 재수출이다.
    const from = tokens[close + 1];
    const specifier = tokens[close + 2];
    if (from?.text === 'from' && specifier?.kind === 'string') {
      for (const pair of pairs) {
        context.reexports.set(pair.exported, {
          specifier: specifier.value ?? specifier.text,
          exportedName: pair.source === 'default' ? 'default' : pair.source,
        });
      }
      return close + 2;
    }
    for (const pair of pairs) {
      const bound = boundValueAt(context, pair.source, start);
      if (bound !== undefined) context.namedExports.set(pair.exported, bound);
    }
    return close;
  }
  return start;
}

/**
 * `const/let/var` 선언의 바인딩을 수집한다 — 식별자와 구조 분해 둘 다.
 *
 * 선언자는 선언 키워드 직후나 같은 깊이의 `,` 뒤에만 온다 — 이 조건이 없으면
 * 세미콜론 없는 코드에서 뒤 문장의 `state.handler = Cam` 같은 대입이
 * 선언자로 오인돼 바인딩이 파일 전역으로 새어 나간다. 같은 이유로 `{`는 선언자의
 * 대상 구간(초기값 `=` 앞)에서만 구조 분해 패턴이다 — 초기값 안의 객체 리터럴·함수
 * 본문 이름을 로컬 선언으로 기록하면 그 이름(`NativeModules` 등)의 해석이 파일 전체에서 바뀐다.
 *
 * 선언자마다 블록 범위 표에 선언을 넣는다 — 모듈 값·문자열 상수가 아니어도 이름을 차지해 바깥 바인딩을 가린다.
 * 초기값의 `{…}`(함수 본문·객체 리터럴)를 만나면 선언을 멈추고 `{` 위치를 돌려준다. 바깥 순회가 본문을 최상위
 * 코드처럼 읽고 짝 `}`에서 `resume` 상태로 다시 부른다. `exported`면 모듈 값에 묶은 이름을 named export로 남긴다.
 */
function collectDeclaration(
  context: ScanContext,
  start: number,
  exported = false,
  resume?: SuspendedDeclaration,
): number {
  const { tokens } = context;
  const scope = declarationScope(tokens, start);
  // `of`는 for 머리에서만 대상과 값을 나눈다. 그 밖의 자리에서는 이름이다(`let of⏎of = C`).
  const forHead = tokens[start - 1]?.text === '(' && isForHeader(tokens, start - 1);
  let index = resume === undefined ? start + 1 : resume.after ?? resume.close + 1;
  // 선언자의 `,`는 깊이 0에만 온다 — `f(x, y = z)` 인자 안의 `,`는 무관하다.
  let depth = resume?.depth ?? 0;
  // 지금 위치가 선언자의 대상(이름·패턴) 구간인지다. 깊이 0의 `=`·`of`·`in`에서 끝나고 `,`에서 다시 시작한다.
  // 멈춘 곳은 초기값 안이거나 본문을 읽은 패턴의 끝이다.
  let target = resume === undefined || resume.after !== undefined;
  // 초기값인 클래스의 본문 `{` 위치다. 그 앞 머리의 `,`(`class Pair<A, B> implements I, J {`)는 선언자를 나누지 않는다.
  let headEnd = resume?.headEnd ?? -1;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (!target && token.kind === 'keyword' && token.text === 'class') headEnd = Math.max(headEnd, classBodyOpen(tokens, index) ?? -1);
    if (token.text === ';' && depth === 0) return index;
    // 감싼 괄호·블록을 닫는 토큰(for 머리의 `)`, 세미콜론 없는 블록의 `}`)과 ASI로 끝난 줄에서도 선언이 끝난다.
    // 선언 안의 `{`는 모두 짝까지 건너뛰므로 여기서 만나는 `}`는 감싼 블록의 것이다. 끝 바로 앞 위치를
    // 돌려줘 호출자가 경계 토큰부터 다시 읽게 한다.
    if (token.text === '}' || (depth === 0 && (token.text === ')' || token.text === ']')) ||
      endsByLineBreak(tokens, start, index, depth)) {
      return index - 1;
    }
    // 초기값 구간의 재대입(`const r = (M = x)`, 멈췄던 본문 뒤 `} = defaults`)은 바깥 순회가 보지 못한다.
    if (!target) noteReassignment(context, index);
    if (target && depth === 0 && token.kind === 'keyword' && isBindingIdentifier(token) &&
      (index === start + 1 || tokens[index - 1]!.text === ',') && declaratorStarts(tokens, index)) {
      // `const from = C`·`let get;`·`const of = C`처럼 문맥 키워드인 이름이다. 그 이름의 호출은 읽지 않으므로 모듈 값은 싣지 않고,
      // 바깥의 같은 이름을 가리고 별칭 쓰기를 거슬러 보는 데만 쓴다.
      let next = tokens[index + 1]?.text === '!' ? index + 2 : index + 1;
      const annotated = tokens[next]?.text === ':';
      if (annotated) next = skipTypeAnnotation(tokens, next + 1);
      const ended = annotated ? endsTypeByLineBreak(tokens, next)
        : tokens[next] === undefined || (tokens[next]!.line !== token.line &&
          (!declaratorFollowers.has(tokens[next]!.text) || (tokens[next]!.text === 'of' && !forHead)));
      declareName(context, token.text, scope, {}, undefined, !ended && tokens[next]?.text === '=' ? [{ expression: next + 1 }] : undefined);
      if (ended) return next - 1;
      index = next;
      continue;
    }
    if (depth === 0 && (token.text === '=' ||
      (token.kind === 'keyword' && ((token.text === 'of' && forHead) || token.text === 'in')))) {
      target = false;
      index++;
      continue;
    }
    if (depth === 0 && token.text === ',' && index > headEnd) {
      target = true;
      index++;
      continue;
    }
    // 초기값 안의 제네릭 호출·화살표 타입 인수(`useMemo<Record<string, unknown>>(…)`, `<T,>(x) => …`)는 한 덩어리로
    // 건너뛴다 — 그 안의 `,`를 선언자 구분으로 읽으면 대상 구간이 다시 열려 뒤 객체 리터럴이 패턴이 된다.
    if (!target) {
      // 단언의 타입도 한 덩어리다 — 뒤의 `<`·`>`는 값의 비교다(`v as Box<A, B> < limit`).
      const end = isAssertionKeyword(tokens, index) ? assertionEnd(tokens, index + 1) - 1 : valueAnglesEnd(tokens, index);
      if (end !== undefined) {
        // 타입에는 대입이 없지만 템플릿 보간은 토큰 하나라 여기서 가르지 못한다.
        for (let at = index; at <= end; at++) if (tokens[at]!.kind === 'template') noteReassignment(context, at);
        index = end + 1;
        continue;
      }
    }
    // 대상 구간의 `[`는 배열 구조 분해 패턴이다 — 그 이름도 선언이다.
    if (target && depth === 0 && token.text === '[') {
      const next = collectPattern(context, index, scope, exported);
      if (next === undefined || suspendPattern(context, { start, depth, exported, after: next }, index)) return index;
      index = next;
      continue;
    }
    if (token.text === '(' || token.text === '[') {
      depth++;
      index++;
      continue;
    }
    if (token.text === ')' || token.text === ']') {
      depth--;
      index++;
      continue;
    }
    if (token.kind === 'identifier') {
      const declarator = index === start + 1 ||
        (depth === 0 && target && tokens[index - 1]?.text === ',');
      // 바인딩이 풀리든 안 풀리든 선언된 이름이다 — Expo API와 동명인
      // 로컬 선언이면 그 호출은 Expo API가 아니므로 mechanism 표시를 뺀다.
      if (declarator) {
        context.localNames.add(token.text);
        context.declaratorNames.add(index);
      }
      let cursor = index + 1;
      // `const M: TurboModule = …`의 타입 주석은 건너뛰고 `=`를 찾는다.
      if (declarator && tokens[cursor]?.text === ':') {
        cursor = skipTypeAnnotation(tokens, cursor + 1);
        // 주석이 ASI 줄바꿈에서 끝났으면 선언문도 끝났다 — 다음 줄 선언의 `=`를 이 이름의 초기값으로 읽지 않는다.
        if (endsTypeByLineBreak(tokens, cursor)) {
          if (!isAmbientRequire(tokens, start, token)) declareName(context, token.text, scope);
          return cursor - 1;
        }
      }
      // `const X = require('spec')…`의 specifier다 — 이 선언의 레지스트리·모듈 객체 출처로도 싣는다.
      let origin: RegistryOrigin | undefined;
      const flows = declarator && tokens[cursor]?.text === '=' ? [{ expression: cursor + 1 }] : undefined;
      if (declarator && tokens[cursor]?.text === '=') {
        const required = readRequireInitializer(tokens, cursor + 1);
        if (required !== undefined) {
          recordRequireSpecifier(context, token.text, required);
          origin = requireOrigin(required);
          if (required.proven && required.member === undefined && !isShadowed(context, 'require', cursor + 1)) {
            context.requireModules.set(token.text, required.specifier);
            origin = { ...origin, module: required.specifier };
          }
        }
        const interop = recordInteropRequire(context, token.text, cursor + 1);
        if (interop !== undefined) origin = { ...origin, ...interop };
        const bound = readModuleExpression(context, cursor + 1);
        if (bound !== undefined && endsExpression(tokens, bound.endIndex)) {
          declareName(context, token.text, scope, { value: bound.value, initializerStart: cursor + 1 }, origin, flows);
          if (exported) context.namedExports.set(token.text, bound.value);
          // 호출 순회는 조회 인자·계산 키 안도 읽는다. 그 안의 선언·재대입을 빠뜨리지 않게 다른 초기값처럼 `=`부터 읽는다.
          index = cursor;
          continue;
        }
        const literal = readLiteralExpression(context, cursor + 1);
        if (literal !== undefined && endsExpression(tokens, literal.endIndex)) {
          declareName(context, token.text, scope, { literal: literal.value }, origin, flows);
          index = literal.endIndex + 1;
          continue;
        }
      }
      if (declarator && !isAmbientRequire(tokens, start, token)) declareName(context, token.text, scope, {}, origin, flows);
      // 타입 주석은 이름 자리가 아니다 — 그 안의 `{`·`,`를 패턴·선언자로 읽지 않게 주석 뒤로 건너뛴다.
      index = declarator && cursor > index + 1 ? cursor : index + 1;
      continue;
    }
    if (token.text === '{') {
      const close = findMatching(tokens, index, '{', '}');
      if (close === undefined) return index;
      if (!target) {
        // 초기값 안의 객체 리터럴·함수 본문이다. 구조 분해 패턴이 아니므로 이 선언의 이름으로 기록하지 않고, 바깥
        // 순회가 본문의 선언·재대입을 최상위 코드처럼 읽도록 선언을 멈춘다.
        context.suspendedDeclarations.push({ start, close, depth, exported, headEnd });
        return index;
      }
      const next = collectPattern(context, index, scope, exported);
      if (next === undefined || suspendPattern(context, { start, depth, exported, after: next }, index)) return index;
      index = next;
      continue;
    }
    index++;
  }
  return index;
}

/** 선언 하나가 이름을 차지하는 구간과 값이 적용되는 구간이다(ScopedDeclarationInput의 범위 부분). */
interface DeclarationScope {
  readonly shadow: TokenRange;
  readonly bind?: TokenRange;
  readonly uncertainExtent?: true;
  readonly undecidedAt?: number;
  /** 범위가 확실한 `var`의 키워드 위치다. 그 함수의 매개변수를 다시 선언하는지 볼 때 쓴다(declareName). */
  readonly varAt?: number;
}

/**
 * 선언자 이름 하나를 블록 범위 표에 넣는다. 범위가 확실한 `var`가 감싼 함수의 같은 이름 매개변수를 다시 선언하면
 * (`function f(M) { M.go(); var M = …; }`) 선언 앞의 값은 인자다 — 값 적용 구간을 정할 수 없어 범위를 정하지 못한
 * 선언으로 넣는다(그 쓰임은 모듈이면 센다).
 */
function declareName(
  context: ScanContext,
  name: string,
  scope: DeclarationScope,
  extra: { readonly value?: BoundName; readonly literal?: string; readonly initializerStart?: number } = {},
  origin?: RegistryOrigin,
  flows?: readonly ValueFlow[],
): void {
  const { shadow, bind, uncertainExtent, undecidedAt, varAt } = scope;
  const redeclared = varAt !== undefined && redeclaresParameter(context, name, varAt, shadow);
  const input: ScopedDeclarationInput = {
    name,
    shadow,
    ...(bind === undefined || redeclared ? {} : { bind }),
    ...(uncertainExtent === true || redeclared ? { uncertainExtent: true as const } : {}),
    ...(undecidedAt !== undefined ? { undecidedAt } : redeclared ? { undecidedAt: varAt } : {}),
  };
  context.scopes.declare({ ...input, ...extra });
  // 모듈 객체 출처 표에는 범위와 모듈 객체 출처만 넣는다 — 어느 이름이 모듈 객체 이름인지는 수집이 끝나야 안다.
  const moduleObject = moduleObjectLiteral(origin);
  recordBindingEvent(context, name, {
    kind: 'declare',
    input: moduleObject === undefined ? input : { ...input, literal: moduleObject },
    ...(moduleObject === undefined || origin?.requireAt === undefined ? {} : { requireAt: origin.requireAt }),
    ...(flows === undefined || flows.length === 0 ? {} : { flows }),
  });
  // 레지스트리 출처 표에는 범위와 출처만 넣는다 — 수집 중에는 그때까지 본 import로 출처를 정한다(replayRegistryEvents).
  if (context.registryCandidates.has(name)) {
    context.registryEvents.push({ kind: 'declare', input, ...(origin === undefined ? {} : { origin }) });
    const value = registryValueFor(context, name, origin);
    context.registryScopes.declare(value === undefined ? input : { ...input, value });
  }
}

/** 이름 하나의 선언·재대입 기록을 수집 순서대로 남긴다(moduleObjectTable이 모듈 객체 이름의 것만 다시 넣는다). */
function recordBindingEvent(context: ScanContext, name: string, event: BindingEvent): void {
  const events = context.bindingEvents.get(name);
  if (events === undefined) context.bindingEvents.set(name, [event]);
  else events.push(event);
}

/**
 * 선언 출처 중 모듈 객체 판정에 쓰는 부분을 표의 문자열 값으로 만든다. 모듈 객체 출처가 없으면 undefined다. 같은 가림
 * 구간의 선언이 모두 같은 문자열일 때만 표가 그 값을 답하므로(문자열 상수와 같은 규칙), 같은 출처의 `var` 재선언은 값을
 * 지키고 다른 출처·출처 없는 재선언은 값을 지운다.
 */
function moduleObjectLiteral(origin: RegistryOrigin | undefined): string | undefined {
  if (origin?.module === undefined && origin?.interopDefault === undefined) return undefined;
  return JSON.stringify([origin.module ?? null, origin.interopDefault ?? null]);
}

/** moduleObjectLiteral이 만든 문자열을 출처로 되돌린다. */
function parseModuleObjectLiteral(literal: string): ModuleObjectOrigin {
  const [module, interopDefault] = JSON.parse(literal) as [string | null, string | null];
  return {
    ...(module === null ? {} : { module }),
    ...(interopDefault === null ? {} : { interopDefault }),
  };
}

/** 위치 `at`의 `var` 이름이 그 `var`가 끌어올려지는 함수 본문(`body`)의 매개변수인지 본다. */
function redeclaresParameter(context: ScanContext, name: string, at: number, body: TokenRange): boolean {
  const { tokens } = context;
  const from = context.paramShadows.innermostFrom(name, at);
  if (from === undefined || body.from < 0) return false;
  if (tokens[from]!.text !== '(') return tokens[from + 1]?.text === '=>' && from + 2 === body.from;
  const close = findMatching(tokens, from, '(', ')');
  return close !== undefined && bodyAfterParameters(tokens, close)?.body === body.from;
}

/**
 * 선언문(위치 `keyword`의 `const`·`let`·`var`)의 범위다.
 *
 * `let`·`const`는 감싼 블록(`{…}`, 없으면 파일)이다. for 머리의 `let`·`const`는 그 for 문(머리의 `(`부터 본문
 * 블록 끝)이고, 본문이 블록이 아니면 값은 머리 안에만 적용하고 가림은 감싼 블록 끝까지 넓힌다(본문 문장의 끝을
 * 찾지 않는다 — 범위가 넓게 잡힌 선언). `var`는 같은 함수 안 어디서든 다른 `var`·대입으로 값이 바뀔 수 있어 값은
 * 선언한 블록에만 적용하고, 이름은 감싼 함수 본문 전체를 차지한다(varScope). 끌어올리는 길에 함수 본문인지 정하지
 * 못한 블록을 지났으면 범위를 정하지 못한 선언이다 — 값을 어디에도 적용하지 않는다.
 */
function declarationScope(tokens: readonly JsToken[], keyword: number): DeclarationScope {
  const isVar = tokens[keyword]!.text === 'var';
  const open = enclosingOpen(tokens, keyword);
  if (open !== undefined && tokens[open]!.text === '(' && isForHeader(tokens, open)) {
    const block = blockRange(tokens, enclosingBrace(tokens, open));
    if (isVar) return varDeclarationScope(tokens, open, keyword, block);
    const close = findMatching(tokens, open, '(', ')')!;
    const bodyClose = tokens[close + 1]?.text === '{' ? findMatching(tokens, close + 1, '{', '}') : undefined;
    if (bodyClose !== undefined) {
      const loop = { from: open, to: bodyClose };
      return { shadow: loop, bind: loop };
    }
    return { shadow: { from: open, to: block.to }, bind: { from: open, to: close }, uncertainExtent: true };
  }
  const block = blockRange(tokens, enclosingBrace(tokens, keyword));
  return isVar ? varDeclarationScope(tokens, keyword, keyword, block) : { shadow: block, bind: block };
}

/** 위치 `from`의 `var`(키워드 위치 `keyword`, 선언한 블록 `block`)의 범위다. */
function varDeclarationScope(tokens: readonly JsToken[], from: number, keyword: number, block: TokenRange): DeclarationScope {
  const { shadow, undecided } = varScope(tokens, from);
  return undecided ? { shadow, uncertainExtent: true, undecidedAt: keyword } : { shadow, bind: block, varAt: keyword };
}

/** 여는 `(`가 `for (…)`·`for await (…)` 머리인지 본다. */
function isForHeader(tokens: readonly JsToken[], open: number): boolean {
  const keyword = tokens[open - 1]?.text === 'await' ? open - 2 : open - 1;
  return tokens[keyword]?.text === 'for' && !['.', '?.'].includes(tokens[keyword - 1]?.text ?? '');
}

/** 여는 `{`(없으면 파일 전체)의 구간이다. 파일은 어떤 블록보다 바깥이 되도록 양 끝 밖까지 잡는다. */
function blockRange(tokens: readonly JsToken[], open: number | undefined): TokenRange {
  if (open === undefined) return { from: -1, to: tokens.length };
  return { from: open, to: findMatching(tokens, open, '{', '}')! };
}

/**
 * 토큰 열마다 한 번 만든 `var` 범위 표다 — 여는 `{` → 그 블록의 `var`가 끌어올려지는 함수 본문의 여는 `{`(-1 파일,
 * -2 미계산)와, 그 길에 함수 본문인지 정하지 못한 블록이 있었는지.
 */
const varOwnerTables = new WeakMap<readonly JsToken[], { readonly owner: Int32Array; readonly undecided: Uint8Array }>();

/**
 * 위치의 `var`가 이름을 차지하는 범위다 — 감싼 블록을 따라 오르며 처음 만나는 함수 본문(없으면 파일)이다. `var`는
 * 함수 범위라 함수 본문이 아닌 블록은 모두 지나친다. 그 길에 함수 본문인지 정하지 못한 블록(classifyBrace의 'other' —
 * 라벨 블록, `}`·ASI 줄 뒤 블록, 호출 뒤 다음 줄 블록, 알아보지 못한 함수 형태)을 지났으면 `undecided`다. 그 블록에서
 * 멈추면 블록 뒤 같은 함수의 쓰임이 바깥 바인딩으로 귀속되고(블록이면 거짓), 지나치기만 하면 그 블록이 함수 본문일 때
 * 안쪽 쓰임이 사이의 같은 이름 블록 선언으로 귀속된다 — 어느 쪽도 단정하지 않고 표가 그 쓰임을 센다. 블록마다 결과를
 * 기억해 깊이에 비례해 다시 오르지 않는다.
 */
function varScope(tokens: readonly JsToken[], index: number): { shadow: TokenRange; undecided: boolean } {
  let table = varOwnerTables.get(tokens);
  if (table === undefined) {
    table = { owner: new Int32Array(tokens.length).fill(-2), undecided: new Uint8Array(tokens.length) };
    varOwnerTables.set(tokens, table);
  }
  const path: { readonly brace: number; readonly other: boolean }[] = [];
  let brace = enclosingBrace(tokens, index);
  let owner = -1;
  let undecided = 0;
  while (brace !== undefined) {
    if (table.owner[brace]! !== -2) {
      owner = table.owner[brace]!;
      undecided = table.undecided[brace]!;
      break;
    }
    const kind = classifyBrace(tokens, brace);
    if (kind === 'function') {
      owner = brace;
      table.owner[brace] = owner;
      table.undecided[brace] = 0;
      break;
    }
    path.push({ brace, other: kind === 'other' });
    brace = enclosingBrace(tokens, brace);
  }
  // 바깥(함수 본문 쪽)부터 내려오며 지난 블록마다 그 위로 정하지 못한 블록이 있었는지 기억한다.
  for (let at = path.length - 1; at >= 0; at--) {
    const passed = path[at]!;
    if (passed.other) undecided = 1;
    table.owner[passed.brace] = owner;
    table.undecided[passed.brace] = undecided;
  }
  return { shadow: blockRange(tokens, owner === -1 ? undefined : owner), undecided: undecided === 1 };
}

/** 함수 본문을 열지 않는 `(…) {` 앞 키워드다 — 제어문의 블록이다. */
const controlHeadKeywords = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);

/** 앞에 오면 그 `{`가 함수가 아닌 문장 블록임이 확실한 토큰이다(`catch {`는 바인딩 없는 catch 절). */
const blockOpeners = new Set([';', '{', 'else', 'do', 'try', 'finally', 'catch']);

/** 반환 타입 주석에 올 수 없어 거꾸로 건너기를 멈추는 문장 키워드다. */
const statementKeywords = new Set([
  'class', 'function', 'return', 'const', 'let', 'var', 'if', 'else', 'for', 'while', 'do', 'try', 'catch', 'finally',
  'switch', 'case', 'break', 'continue', 'throw', 'export', 'static', 'delete', 'debugger', 'default', 'yield', 'await',
]);

/**
 * 여는 `{`를 `var` 범위 판정용으로 나눈다. 'function'은 함수 본문임을 토큰이 확실히 보이는 블록(화살표 `=>` 뒤,
 * `function` 머리의 매개변수 목록 뒤 — 제네릭·반환 타입 포함, 클래스 정적 블록, TS namespace), 'block'은 함수가 아님이
 * 확실한 문장 블록(제어문·`try`·`else`·`do`·문장 사이·`case`/`default` 절의 블록), 'other'는 그 밖(메서드 약칭처럼 뒤
 * `{`로만 추론하는 본문, 라벨 블록, `}`·ASI 줄 뒤 블록, 호출 뒤 다음 줄 블록, 클래스 본문·객체 리터럴, 알아보지 못한
 * 형태)이다. `case kind(): {`·삼항 갈래의 `f(x) : T {`처럼 `(…):` 뒤 블록이 절·삼항의 `:` 뒤이면 반환 타입 주석이 아니다.
 */
function classifyBrace(tokens: readonly JsToken[], open: number): 'function' | 'block' | 'other' {
  const before = tokens[open - 1];
  if (before === undefined) return 'block';
  if (before.text === '=>' || before.text === 'static') return 'function';
  if (blockOpeners.has(before.text)) return 'block';
  if (before.text === ':' && endsClause(tokens, open - 1)) return 'block';
  if (before.kind === 'identifier' && isNamespaceHead(tokens, open - 1)) return 'function';
  if (before.text === ')') {
    const paren = openingOf(tokens, open - 1);
    const kind = paren === undefined ? 'none' : parameterListKind(tokens, paren, open - 1, open, false);
    return kind === 'function' ? 'function' : kind === 'block' ? 'block' : 'other';
  }
  const close = returnTypeParamsClose(tokens, open);
  const paren = close === undefined ? undefined : openingOf(tokens, close);
  return paren !== undefined && parameterListKind(tokens, paren, close!, open, true) === 'function' ? 'function' : 'other';
}

/**
 * 매개변수 목록처럼 보이는 괄호(`open`..`close`) 뒤 `body`의 `{`가 무엇의 본문인지다. 'function'은 `function` 키워드가
 * 함수 머리임을 확실히 보이는 경우, 'block'은 제어문 머리(`try` 블록 뒤의 `catch` 포함), 'ambiguous'는 메서드 약칭처럼
 * 뒤 `{`로만 함수 머리로 추론하는 경우(호출 뒤 블록일 수도, 클래스 상속절의 호출일 수도, 줄바꿈 뒤 다른 메서드의
 * `{`일 수도 있다), 'none'은 함수 머리가 아닌 경우(`case …(…):`·같은 줄 삼항 갈래의 `(…):`, `extends mixin(…) {`의
 * 상속절 호출, 이름이 아닌 앞 토큰)다. `returnType`은 `)`와 본문 사이에 반환 타입 주석이 있는지다. 함수 머리가 확실할
 * 때만 그 매개변수가 재대입을 막고 `var`의 함수 본문이 된다 — 추론한 머리의 쓰임은 모듈에 닿으면 센다.
 */
function parameterListKind(
  tokens: readonly JsToken[],
  open: number,
  close: number,
  body: number,
  returnType: boolean,
): 'function' | 'block' | 'ambiguous' | 'none' {
  const head = tokens[open - 1];
  if (head === undefined) return 'none';
  const catchMethod = head.text === 'catch' && !isCatchClause(tokens, open - 1);
  if ((controlHeadKeywords.has(head.text) && !catchMethod) || isForHeader(tokens, open)) return returnType ? 'none' : 'block';
  // `name<T>(…)` — 이름은 타입 매개변수 앞이다. `name?(…)`는 선택 메서드다.
  let name = open - 1;
  if (/^>+$/.test(head.text)) {
    const typeOpen = typeParametersOpen(tokens, open - 1);
    if (typeOpen === undefined) return 'none';
    name = typeOpen - 1;
  }
  if (tokens[name]?.text === '?') name--;
  const nameToken = tokens[name];
  if (nameToken === undefined) return 'none';
  // 속성 자리의 이름(`foo.function(M)`·`foo.bar(M)` 뒤 다음 줄 `{`)은 멤버 호출이다 — 함수·메서드 이름은 `.` 뒤에 오지
  // 않는다. `function` 낱말도 여기서는 키워드가 아니라 속성 이름이다.
  if (['.', '?.'].includes(tokens[name - 1]?.text ?? '')) return 'none';
  if (declaresFunction(tokens, name)) return 'function';
  if (!isMethodHead(nameToken) && !(catchMethod && nameToken === head)) return 'none';
  if (isHeritageCall(tokens, name)) return 'none';
  if (returnType && dividesValues(tokens, close + 1)) return 'none';
  return 'ambiguous';
}

/** 매개변수 목록이나 타입 매개변수 바로 앞 위치 `name`이 `function`·`function f`·`function* f`의 끝인지 본다. 속성 이름 `x.function`은 아니다. */
function declaresFunction(tokens: readonly JsToken[], name: number): boolean {
  let keyword = name;
  if (tokens[keyword]?.text !== 'function' && tokens[keyword]?.text !== '*') keyword--;
  if (tokens[keyword]?.text === '*') keyword--;
  return tokens[keyword]?.text === 'function' && !['.', '?.'].includes(tokens[keyword - 1]?.text ?? '');
}

/** 위치 `index`의 `catch`가 `try {…}` 뒤의 catch 절인지 본다(아니면 `catch(…) {…}` 메서드다). */
function isCatchClause(tokens: readonly JsToken[], index: number): boolean {
  if (tokens[index - 1]?.text !== '}') return false;
  const open = openingOf(tokens, index - 1);
  return open !== undefined && tokens[open - 1]?.text === 'try';
}

/** 위치 `name`의 이름(`a.b.mixin`의 끝)이 클래스 상속절 `extends` 뒤 호출의 대상인지 본다. */
function isHeritageCall(tokens: readonly JsToken[], name: number): boolean {
  let cursor = name;
  while (['.', '?.'].includes(tokens[cursor - 1]?.text ?? '') && tokens[cursor - 2]?.kind === 'identifier') cursor -= 2;
  return tokens[cursor - 1]?.text === 'extends';
}

/** 절·삼항·클래스 머리를 찾을 때 볼 토큰 수 상한이다. 넘으면 찾지 못한 것으로 본다. */
const CLAUSE_LOOKBEHIND = 256;

/** `namespace A.B {`·`module A {`의 이름 끝(위치 `index`)인지 본다. */
function isNamespaceHead(tokens: readonly JsToken[], index: number): boolean {
  let cursor = index;
  while (tokens[cursor - 1]?.text === '.' && tokens[cursor - 2]?.kind === 'identifier') cursor -= 2;
  const keyword = tokens[cursor - 1];
  return keyword?.kind === 'identifier' && (keyword.text === 'namespace' || keyword.text === 'module') &&
    !['.', '?.'].includes(tokens[cursor - 2]?.text ?? '');
}

/** 토큰 열마다 한 번 만든 반환 타입 본문 표다(본문 `{` 위치 → 그 앞 매개변수 목록의 `)` 위치, 없으면 -1). */
const returnTypeBodyTables = new WeakMap<readonly JsToken[], Int32Array>();

/**
 * `{` 앞이 반환 타입 주석이면(`(…): T {`) 매개변수 목록의 `)` 위치를 돌려준다. `):`마다 앞으로 반환 타입을 건너
 * (returnTypeEnd — 매개변수 가림과 같은 판정이다) 닿은 본문 `{`를 한 번에 표로 만든다. 거꾸로 건너면 조건 타입
 * (`T extends U ? A : B`)의 `:`에서 멈춰 그 함수 본문을 알아보지 못했다.
 */
function returnTypeParamsClose(tokens: readonly JsToken[], open: number): number | undefined {
  let table = returnTypeBodyTables.get(tokens);
  if (table === undefined) {
    table = new Int32Array(tokens.length).fill(-1);
    for (let close = 0; close < tokens.length; close++) {
      if (tokens[close]!.text !== ')' || tokens[close + 1]?.text !== ':') continue;
      const end = returnTypeEnd(tokens, close + 2);
      if (end !== undefined && tokens[end]!.text === '{' && table[end] === -1) table[end] = close;
    }
    returnTypeBodyTables.set(tokens, table);
  }
  const close = table[open] ?? -1;
  return close === -1 ? undefined : close;
}

/**
 * 타입 매개변수 목록의 닫는 `>`(위치 `close`)에 짝인 `<` 위치다. 괄호 그룹은 짝으로 건너뛴다 — 기본값의 객체 타입
 * (`<T = {}>`)·함수 타입에서 멈추면 `function f<T = {}>(M) {…}`의 매개변수를 알아보지 못했다.
 */
function typeParametersOpen(tokens: readonly JsToken[], close: number): number | undefined {
  let depth = 0;
  const limit = Math.max(0, close - TYPE_ARGUMENTS_TOKEN_LIMIT);
  for (let cursor = close; cursor >= limit; cursor--) {
    const text = tokens[cursor]!.text;
    if (text === ')' || text === ']' || text === '}') {
      const opening = openingOf(tokens, cursor);
      if (opening === undefined) return undefined;
      cursor = opening;
      continue;
    }
    // 안쪽 목록은 기본값의 `=`가 붙은 `>=`로도 닫힌다(`T extends A<B>=[]`).
    if (/^>+=?$/.test(text)) depth += text.replace('=', '').length;
    else if (typeOpeners.has(text)) {
      // `Array<<T>() => T>`의 `<<`는 두 단계를 함께 연다. 안쪽 목록만 닫는 `>`의 짝은 그 토큰의 일부라 위치로 줄 수 없다.
      depth -= text.length;
      if (depth <= 0) return depth === 0 ? cursor : undefined;
    } else if (text === ';' || text === '{' || text === '(' || text === '[') return undefined;
  }
  return undefined;
}

/** 위치 `index`에서 이 파일의 선언이 이름을 묶은 모듈 값이다. 차지한 선언이 없거나 모듈이 아니면 undefined다. */
function boundValueAt(context: ScanContext, name: string, index: number): BoundName | undefined {
  const resolution = resolveLocal(context, name, index);
  return resolution.claimed ? resolution.value : undefined;
}

/**
 * 위치의 이름을 매개변수 가림과 블록 범위 선언을 함께 보고 해석한다 — 더 안쪽에서 시작한 쪽이 이긴다. 매개변수를
 * 둔 함수 안쪽 본문의 같은 이름 선언(`function f(M) { const run = () => { const M = …; } }`)은 매개변수를 가리고,
 * 매개변수는 바깥 선언을 가린다(그때 해석은 `parameter`다). 가장 안쪽 매개변수 목록이 함수 머리인지 정하지 못한
 * 것이면(`wrap(M)` 뒤 다음 줄 블록) 그 목록이 없을 때의 해석도 본다 — 모듈 바인딩·import에 닿으면 귀속하지 않고 센다.
 */
function resolveLocal(context: ScanContext, name: string, index: number): ScopedResolution {
  return resolveIn(context, context.scopes, name, index);
}

/** `resolveLocal`의 규칙으로 표 하나(블록 범위 표나 레지스트리 출처 표)에서 위치의 이름을 해석한다. */
function resolveIn(context: ScanContext, table: ScopedBindingTable, name: string, index: number): ScopedResolution {
  const floor = context.paramShadows.innermostFrom(name, index);
  const resolution = table.resolve(name, index, floor ?? -Infinity);
  if (floor === undefined || !resolution.claimed || resolution.value !== undefined ||
    resolution.hidesModule === true || resolution.hidesOuter === true) {
    return resolution;
  }
  const certainFloor = context.paramShadows.innermostCertainFrom(name, index);
  if (certainFloor === floor) return resolution;
  const alternative = table.resolve(name, index, certainFloor ?? -Infinity);
  // 그 목록이 없으면 import·전역(레지스트리 `NativeModules` 포함)일 수 있다.
  if (!alternative.claimed) return { claimed: true, hidesOuter: true };
  if (alternative.value !== undefined || alternative.hidesModule === true) return { claimed: true, hidesModule: true };
  return alternative.hidesOuter === true ? { claimed: true, hidesOuter: true } : resolution;
}

/**
 * 선언문이 `index` 앞의 줄바꿈에서 ASI로 끝났는지 본다. 깊이 0에서 앞 줄이 피연산자(식별자·리터럴·닫는
 * 괄호·후위 증감)로 끝나고 이 줄이 식이나 선언 목록을 잇는 토큰으로 시작하지 않으면 새 문장이다.
 */
function endsByLineBreak(tokens: readonly JsToken[], start: number, index: number, depth: number): boolean {
  const previous = tokens[index - 1];
  if (depth !== 0 || index <= start + 1 || previous === undefined || !breaksBefore(tokens, index)) {
    return false;
  }
  // 피연산자 뒤의 `!`는 TS non-null 후위 연산이고, `as const`의 `const`는 단언의 끝이다.
  const operandEnd = isOperandEnd(previous) || isContextualName(tokens, index - 1) || previous.text === '}' || (['++', '--'].includes(previous.text) && isPostfixUpdate(tokens, index - 1)) ||
    (previous.text === '!' && isOperandEnd(tokens[index - 2])) ||
    (previous.text === 'const' && tokens[index - 2]?.text === 'as');
  return operandEnd && tokens[index]!.text !== ',' && !expressionContinuations.has(tokens[index]!.text);
}

/** Babel·TS의 CommonJS import 변환 도우미와 그 결과의 모양(기본 export를 감싼 객체, 네임스페이스)이다. */
const interopHelpers: ReadonlyMap<string, 'default' | 'namespace'> = new Map([
  ['_interopRequireDefault', 'default'], ['__importDefault', 'default'],
  ['_interopRequireWildcard', 'namespace'], ['__importStar', 'namespace'],
]);

/**
 * `NAME = HELPER(require('spec'))`(위치 `start`가 HELPER)를 모듈 객체로 기록한다. 네임스페이스 변환은 NAME이 모듈
 * 객체이고, 기본 변환은 `NAME.default`가 기본 export다 — react-native의 기본 export는 모듈 객체다(`import RN`과 같다).
 * 기록했으면 그 선언의 모듈 객체 출처를 돌려준다(아니면 undefined).
 */
function recordInteropRequire(
  context: ScanContext,
  name: string,
  start: number,
): Pick<RegistryOrigin, 'module' | 'interopDefault' | 'requireAt'> | undefined {
  const { tokens } = context;
  const shape = interopHelpers.get(tokens[start]?.text ?? '');
  const specifier = readRequireSpecifier(tokens, start + 2);
  if (shape === undefined || tokens[start]!.kind !== 'identifier' || tokens[start + 1]?.text !== '(' ||
    specifier === undefined || tokens[start + 6]?.text !== ')' || !endsExpression(tokens, start + 6) ||
    isShadowed(context, 'require', start + 2)) {
    return undefined;
  }
  (shape === 'namespace' ? context.requireModules : context.interopDefaultModules).set(name, specifier);
  return { ...(shape === 'namespace' ? { module: specifier } : { interopDefault: specifier }), requireAt: start + 2 };
}

/**
 * 초기값 식이 `endIndex`에서 끝나는지 확인한다.
 *
 * `'Hel' + 'lo'`처럼 리터럴 뒤에 식이 계속되면 첫 토큰만 바인딩해 잘못된
 * 정적 이름이 되므로, 같은 줄에서는 `,`·`;`·닫는 괄호만 끝으로 인정한다.
 * 줄이 바뀌면 ASI로 문장이 끝날 수 있지만 `[`·`(`·이항 연산자 등은 여전히
 * 식을 이으므로 계속 토큰 집합에 있으면 끝이 아니다.
 */
function endsExpression(
  tokens: readonly JsToken[],
  endIndex: number,
): boolean {
  const next = tokens[endIndex + 1];
  if (next === undefined) return true;
  const sameLineEnd = next.text === ',' || next.text === ';' ||
    next.text === ')' || next.text === ']' || next.text === '}';
  if (!breaksBefore(tokens, endIndex + 1)) return sameLineEnd;
  return !expressionContinuations.has(next.text);
}

/** 줄이 바뀌어도 앞 식을 잇는 토큰이다 — ASI로 끝나지 않는 연속부다. `as`·`satisfies` 앞에서는 줄을 바꿀 수 없다. */
const expressionContinuations = new Set([
  '.', '?.', '(', '[', '`', '?', ':',
  '+', '-', '*', '/', '%', '**', '&', '|', '^', '<', '>', '=',
  '&&', '||', '??', '=>', '==', '===', '!=', '!==', '<=', '>=',
  'instanceof', 'in',
]);

/**
 * 타입 주석 구간을 건너뛰어 주석 다음 위치를 돌려준다 — 깊이 0의 `=`·`,`·`;`, 감싼 괄호를 닫는 토큰, 또는
 * ASI로 문장이 끝난 줄의 첫 토큰.
 *
 * 타입 안의 `=`(예: 제네릭 기본값 `<T = X>`)는 괄호 깊이 안에 있으므로 깊이 0에서만 멈춘다. 렉서는 `>>`·`>>>`를
 * 한 토큰으로 내므로 중첩 제네릭을 닫을 때 그만큼 깊이를 줄인다 — 줄이지 않으면 주석이 파일 끝까지 이어진다.
 * 초기값 없는 선언(`let timer: Timer`) 뒤 줄의 선언으로 넘어가지 않도록 깊이 0의 ASI 줄바꿈에서도 멈춘다.
 */
function skipTypeAnnotation(
  tokens: readonly JsToken[],
  start: number,
): number {
  let depth = 0;
  for (let index = start; index < tokens.length; index++) {
    const text = tokens[index]!.text;
    if (depth === 0 && index > start && endsTypeByLineBreak(tokens, index)) return index;
    if (text === '(' || text === '[' || text === '{' || typeOpeners.has(text)) {
      depth += text.length;
    } else if (typeClosers.has(text)) {
      depth -= typeClosers.get(text)!;
      if (depth < 0) return index;
    } else if (assigningTypeClosers.has(text)) {
      // 렉서는 `Array<string>= []`의 `>=`를 한 토큰으로 낸다 — 제네릭을 닫고 기본값을 여는 끝이다.
      depth -= assigningTypeClosers.get(text)!;
      if (depth <= 0) return index;
    } else if (depth === 0 &&
      (text === '=' || text === ',' || text === ';')) {
      return index;
    }
  }
  return tokens.length;
}

/** 제네릭을 닫으며 곧바로 기본값·초기값을 여는 한 토큰(`>=`·`>>=`·`>>>=`)과 닫는 단계 수다. */
const assigningTypeClosers: ReadonlyMap<string, number> = new Map([['>=', 1], ['>>=', 2], ['>>>=', 3]]);

/** 타입 깊이를 닫는 토큰과 닫는 단계 수다. `>>`·`>>>`는 중첩 제네릭 두세 단계를 한 번에 닫는다. */
const typeClosers: ReadonlyMap<string, number> = new Map([
  [')', 1], [']', 1], ['}', 1], ['>', 1], ['>>', 2], ['>>>', 3],
]);

/** 줄이 바뀌어도 앞 타입을 잇는 토큰이다(유니온·교차·멤버·인수·함수 타입·조건 타입·선언 목록). */
const typeContinuations = new Set([...expressionContinuations, ',', ';', 'extends']);

/** 위치 `at`이 이름으로 쓰인 문맥 키워드인지 본다. 단언의 `as`와 for 머리의 `of` 구분자는 아니다. */
function isContextualName(tokens: readonly JsToken[], at: number): boolean {
  const token = tokens[at];
  return token?.kind === 'keyword' && isBindingIdentifier(token) && !isAssertionKeyword(tokens, at) && !isLoopSeparator(tokens, at);
}

/**
 * 타입 주석이 `index` 앞 줄바꿈에서 ASI로 끝났는지 본다. 앞 줄이 타입의 끝(이름·리터럴·닫는 괄호·제네릭의 `>`·
 * `void`)으로 끝나고 이 줄이 타입을 잇는 토큰으로 시작하지 않으면 새 문장이다.
 */
function endsTypeByLineBreak(tokens: readonly JsToken[], index: number): boolean {
  const token = tokens[index];
  const previous = tokens[index - 1];
  if (token === undefined || previous === undefined || !breaksBefore(tokens, index)) return false;
  const typeEnd = isOperandEnd(previous) || isContextualName(tokens, index - 1) || typeClosers.has(previous.text) || previous.text === 'void' ||
    (previous.text === 'const' && isAssertionKeyword(tokens, index - 2));
  return typeEnd && !typeContinuations.has(token.text);
}

/**
 * 선언 대상 자리의 구조 분해 패턴(여는 `{`·`[` 위치 `open`)을 기록하고 패턴 뒤 위치를 돌려준다(짝이 없으면 undefined).
 * 패턴의 타입 주석(`const { a }: T = …`)은 패턴이 아니므로 건너뛴다. 원천이 그 위치의 react-native 레지스트리이고 초기값의
 * 값이 레지스트리 자체인 `const { A } = NativeModules`만 module-import 사실과 모듈 바인딩을 만든다 — 같은 이름의 매개변수·
 * 로컬 대역·다른 모듈 import에서 꺼낸 이름은 모듈이 아니고(다른 모듈 import는 `unattributed-js-native-modules:`로 센다),
 * `= NativeModules.Camera`에서 꺼낸 이름은 그 모듈의 속성이다.
 */
function collectPattern(context: ScanContext, open: number, scope: DeclarationScope, exported: boolean): number | undefined {
  const { tokens } = context;
  const object = tokens[open]!.text === '{';
  const close = findMatching(tokens, open, object ? '{' : '[', object ? '}' : ']');
  if (close === undefined) return undefined;
  const after = tokens[close + 1]?.text === ':' ? skipTypeAnnotation(tokens, close + 2) : close + 1;
  const sourceIndex = tokens[after]?.text === '=' ? after + 1 : undefined;
  const source = sourceIndex === undefined ? undefined : tokens[sourceIndex];
  // 원천 식의 값이 레지스트리 자체일 때만 레지스트리 구조 분해다(`= NativeModules`, `?? {}`·`|| {}` 대체값, `as`·`satisfies`).
  // `= NativeModules.Camera`의 이름은 그 모듈의 속성이다 — 모듈 사실은 멤버 접근이 내고, 구조 분해한 값은 센다.
  if (object && source?.kind === 'identifier' && source.text === 'NativeModules' &&
    registryValueEnds(tokens, sourceIndex!)) {
    // 원천이 그 위치의 react-native 레지스트리인지는 수집 중에 정하지 않는다 — 뒤에 오는 선언·재대입·import를 모른다.
    // 사실·바인딩을 만들어 기록하고, 동결 뒤 판정으로 남기거나 거둔다(validateRegistryReads: 매개변수·대역이면 거두고,
    // 다른 모듈 import면 꺼낸 이름마다 `unattributed-js-native-modules:`로 세고, 정하지 못하면 그 바인딩의 쓰임을 센다).
    const read = registryRead(context, sourceIndex!);
    const factStart = context.facts.length;
    const escapesBefore = context.counts.escapedModuleReferences;
    read.patternEntries = collectDestructuredBindings(context, open, close, scope, exported, read);
    for (const fact of context.facts.slice(factStart)) read.facts.push(fact);
    read.nestedEscapes = context.counts.escapedModuleReferences - escapesBefore;
    context.destructuredRegistrySources.add(sourceIndex!);
    return after;
  }
  // 그 외 원천의 구조 분해도 로컬 이름을 선언한다 — `require('spec')` 원천이면 이름별 specifier까지 남겨 mechanism
  // 판정에 쓰고, `const { … } = SOURCE;`처럼 식별자 하나가 원천이면 그 식별자를 남긴다(모듈 객체 판정용).
  const required = sourceIndex === undefined ? undefined : readRequireInitializer(tokens, sourceIndex);
  const traced = source?.kind === 'identifier' && endsExpression(tokens, sourceIndex!) ? sourceIndex : undefined;
  recordDestructuredLocals(context, open, close, scope, required, traced, sourceIndex);
  return after;
}

/**
 * 선언 패턴(`open`..`close`)에서 값을 계산하는 구간(계산 키와 기본값)을 실행 순서로 낸다. 항목은 왼쪽부터 읽고, 한 항목에서는 계산 키,
 * 기본값, 중첩 패턴 순이다 — `{ p: { x = f() } = (C = fake) }`는 `C = fake` 뒤에 `f()`를 부른다. 깊은 중첩에서도 호출 스택을 쓰지
 * 않는다.
 */
function patternExpressions(tokens: readonly JsToken[], open: number, close: number): TokenRange[] {
  const ranges: TokenRange[] = [];
  const pending: { readonly pattern?: TokenRange; readonly entry?: PatternEntry }[] = [{ pattern: { from: open, to: close } }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    if (item.pattern !== undefined) {
      for (const entry of topLevelPatternEntries(tokens, item.pattern.from, item.pattern.to).reverse()) pending.push({ entry });
      continue;
    }
    const { computedKey, initial, nested } = item.entry!;
    if (computedKey !== undefined) ranges.push(computedKey);
    if (initial !== undefined) ranges.push(initial);
    if (nested !== undefined) pending.push({ pattern: nested });
  }
  return ranges;
}

/**
 * 이름을 선언한 패턴(여는 위치 `open`)의 기본값·계산 키를 실행 순서로 읽는다. 재대입(`{ a = (M = x), [M = 'k']: v }`)을 반영하고,
 * 안에 본문이 있으면 선언을 멈춰 바깥 순회가 그 본문을 최상위 코드처럼 읽고 패턴 다음부터 이어 읽게 한다(그러면 참이다). 호출 순회는
 * 본문 안의 호출도 읽으므로 그 안의 선언이 빠지면 바깥 바인딩의 호출로 읽힌다. 패턴의 이름을 먼저 넣어야 본문의 별칭과 대입
 * (`{ C, x = () => { const L = C; } }`)이 바깥의 같은 이름에 닿지 않는다. 깊은 중첩에서도 호출 스택을 쓰지 않는다.
 */
function suspendPattern(context: ScanContext, declaration: Omit<SuspendedDeclaration, 'close'>, open: number): boolean {
  const { tokens } = context;
  const text = tokens[open]!.text;
  const close = findMatching(tokens, open, text, bracketPairs.get(text)!);
  if (close === undefined) return false;
  let from = open + 1;
  let notes: TokenRange[] = [];
  let suspended = false;
  for (const range of patternExpressions(tokens, open, close)) {
    let start = range.from;
    for (let index = range.from; index <= range.to; index++) {
      const end = tokens[index]!.text === '{' ? findMatching(tokens, index, '{', '}') : undefined;
      if (end === undefined || end > range.to) continue;
      if (end > index + 1) {
        notes.push({ from: start, to: index });
        context.patternJumps.set(from, { notes, to: index + 1 });
        suspended = true;
        notes = [];
        from = end;
        start = end;
      }
      index = end;
    }
    notes.push({ from: start, to: range.to });
  }
  const last = { notes, to: close };
  if (!suspended) {
    followPatternJump(context, open, last);
    return false;
  }
  context.patternJumps.set(from, last);
  context.suspendedDeclarations.push({ ...declaration, close });
  return true;
}

/** 위치 `from`에서 패턴의 다음 본문(이나 끝)으로 건너뛰며 그 사이에 실행되는 재대입을 반영하고 이어 읽을 위치를 돌려준다. */
function followPatternJump(context: ScanContext, from: number, { notes, to }: PatternJump): number {
  let position = from;
  const move = (index: number): void => {
    if (index < position) {
      context.scopes.rewind(index);
      context.registryScopes.rewind(index);
    }
    position = index;
  };
  for (const range of notes) {
    move(range.from);
    for (; position <= range.to; position++) noteReassignment(context, position);
  }
  move(to);
  return to;
}

/** 위치 `index`의 레지스트리 이름이 식의 값으로 끝나는지 본다 — 멤버 접근·호출·`&&`가 이어지면 값은 다른 것이다. */
function registryValueEnds(tokens: readonly JsToken[], index: number): boolean {
  const next = tokens[index + 1]?.text;
  if (next === '||' || next === '??' || (assertionKeywords.has(next ?? '') && !breaksBefore(tokens, index + 1))) return true;
  return next === '!' ? endsExpression(tokens, index + 1) : endsExpression(tokens, index);
}

/** 구조 분해 패턴의 최상위 항목 하나다. 위치는 모두 토큰 위치다. */
interface PatternEntry {
  /** `...rest` 항목인지다. */
  readonly rest: boolean;
  /** 객체 패턴의 이름·문자열 키 위치다(단축 속성이면 대상과 같다). */
  readonly key?: number;
  /** 계산 키 `[식]`의 구간이다. */
  readonly computedKey?: TokenRange;
  /** 대상이 이름이면 그 위치다. */
  readonly target?: number;
  /** 대상이 중첩 패턴이면 그 구간이다. */
  readonly nested?: TokenRange;
  /** 기본값 식의 구간이다(`=` 다음부터). */
  readonly initial?: TokenRange;
}

/**
 * 구조 분해 패턴 `{…}`·`[…]`(여는 위치 `open`, 닫는 위치 `close`)의 최상위 항목이다. 객체 패턴은 `키`(단축)·`키: 대상`·
 * `[식]: 대상`·`...대상`, 배열 패턴은 `대상`·`...대상`·빈 자리이고, 대상은 이름이나 중첩 패턴이다. 기본값(`= 식`)은
 * 건너뛴다.
 */
function topLevelPatternEntries(tokens: readonly JsToken[], open: number, close: number): PatternEntry[] {
  const object = tokens[open]!.text === '{';
  const entries: PatternEntry[] = [];
  let index = open + 1;
  while (index < close) {
    if (tokens[index]!.text === ',') {
      index++;
      continue;
    }
    const rest = tokens[index]!.text === '...';
    if (rest) index++;
    let key: number | undefined;
    let computedKey: TokenRange | undefined;
    if (object && !rest) {
      if (tokens[index]!.text === '[') {
        const keyClose = findMatching(tokens, index, '[', ']');
        if (keyClose === undefined || keyClose >= close) break;
        computedKey = { from: index, to: keyClose };
        index = keyClose + 1;
      } else {
        key = index++;
      }
      if (tokens[index]?.text === ':') {
        index++;
      } else {
        // 단축 속성(`{ a }`·`{ a = 1 }`)은 키가 곧 대상이다.
        const token = tokens[key ?? -1];
        if (token !== undefined && (token.kind === 'identifier' || token.kind === 'keyword')) {
          entries.push({ rest, key: key!, target: key!, ...patternInitial(tokens, index, close) });
        }
        index = patternElementEnd(tokens, index, close);
        continue;
      }
    }
    const token = tokens[index];
    let target: number | undefined;
    let nested: TokenRange | undefined;
    if (token?.text === '{' || token?.text === '[') {
      const nestedClose = findMatching(tokens, index, token.text, token.text === '{' ? '}' : ']');
      if (nestedClose === undefined || nestedClose >= close) break;
      nested = { from: index, to: nestedClose };
    } else if (token !== undefined && (token.kind === 'identifier' || token.kind === 'keyword')) {
      target = index;
    }
    entries.push({
      rest,
      ...(key === undefined ? {} : { key }),
      ...(computedKey === undefined ? {} : { computedKey }),
      ...(target === undefined ? {} : { target }),
      ...(nested === undefined ? {} : { nested }),
      ...patternInitial(tokens, (nested?.to ?? index) + 1, close),
    });
    // `(0, a).b`처럼 괄호로 시작하는 대상의 쉼표는 항목을 나누지 않는다.
    index = patternElementEnd(tokens, nested !== undefined ? nested.to + 1 : token?.text === '(' ? index : index + 1, close);
  }
  return entries;
}

/** 패턴 항목의 대상 다음 위치 `at`에 기본값이 있으면 그 구간이다. */
function patternInitial(tokens: readonly JsToken[], at: number, close: number): { readonly initial?: TokenRange } {
  if (at >= close || tokens[at]!.text !== '=') return {};
  const end = patternElementEnd(tokens, at + 1, close);
  return end > at + 1 ? { initial: { from: at + 1, to: end - 1 } } : {};
}

/** 패턴 항목의 끝(같은 깊이의 `,` 또는 패턴의 닫는 괄호) 위치다. 기본값 식의 괄호는 짝까지 건너뛴다. */
function patternElementEnd(tokens: readonly JsToken[], from: number, close: number): number {
  let index = from;
  while (index < close && tokens[index]!.text !== ',') {
    const text = tokens[index]!.text;
    if (index > from && isAssertionKeyword(tokens, index)) {
      index = assertionEnd(tokens, index + 1);
      continue;
    }
    if (tokens[index]!.kind === 'keyword' && (text === 'class' || text === 'function')) {
      // 머리의 타입 매개변수·상속절에 있는 쉼표(`class Pair<A, B> implements I, J {…}`)는 항목을 나누지 않는다.
      const body = functionBodyEnd(tokens, index);
      if (body !== undefined && body < close) index = body;
    }
    index = valueAnglesEnd(tokens, index) ?? index;
    if (bracketPairs.has(text)) {
      const inner = findMatching(tokens, index, text, bracketPairs.get(text)!);
      if (inner === undefined || inner >= close) return close;
      index = inner;
    }
    index++;
  }
  return index;
}

/** 구조 분해 패턴이 선언한 이름 하나다. */
interface PatternName {
  /** 이름 토큰 위치다. */
  readonly index: number;
  /** 최상위 객체 속성에서 바로 온 이름이면 그 속성 이름이다(`{ P: local }`·`{ P }`의 P). */
  readonly property?: string;
}

/**
 * 구조 분해 패턴이 선언한 이름을 모은다 — 키·기본값·계산 키는 이름이 아니고, 중첩 패턴은 그 안의 대상만 이름이다.
 * 깊은 중첩에서도 호출 스택을 쓰지 않도록 패턴 더미로 따라간다.
 */
function patternBindingNames(tokens: readonly JsToken[], open: number, close: number): PatternName[] {
  const names: PatternName[] = [];
  const pending: { readonly range: TokenRange; readonly top: boolean }[] = [{ range: { from: open, to: close }, top: true }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    for (const entry of topLevelPatternEntries(tokens, item.range.from, item.range.to)) {
      if (entry.nested !== undefined) {
        pending.push({ range: entry.nested, top: false });
        continue;
      }
      if (entry.target === undefined) continue;
      const property = item.top && !entry.rest && entry.key !== undefined ? propertyName(tokens[entry.key]!) : undefined;
      names.push({ index: entry.target, ...(property === undefined ? {} : { property }) });
    }
  }
  return names;
}

/** 객체 패턴 키 토큰의 속성 이름이다(이름·키워드·문자열 리터럴). */
function propertyName(token: JsToken): string | undefined {
  if (token.kind === 'identifier' || token.kind === 'keyword') return token.text;
  return token.kind === 'string' && token.value !== undefined && isSafeNonEmptyString(token.value) ? token.value : undefined;
}

/**
 * `NativeModules` 구조 분해의 각 속성을 module-import로 확정하고 바인딩한다.
 * `...rest`는 이름을 열거할 수 없어 원문을 실은 동적 사실로 남긴다.
 */
function collectDestructuredBindings(
  context: ScanContext,
  open: number,
  close: number,
  scope: DeclarationScope,
  exported: boolean,
  read: RegistryRead,
): number {
  const { tokens } = context;
  const entries = topLevelPatternEntries(tokens, open, close);
  for (const entry of entries) {
    if (entry.rest) {
      // 나머지 객체는 남은 모듈을 담는다 — 열거할 수 없어 패턴 원문을 실은 동적 사실로 남기고, 이름은 값 없이 선언한다.
      const begin = tokens[open]!.offset;
      const end = tokenEnd(tokens[close]!);
      context.facts.push({
        kind: 'module-import',
        channel: sanitizeExpression(context.source.slice(begin, end)),
        dynamic: true,
        token: tokens[(entry.target ?? open + 1) - 1]!,
      });
      context.counts.dynamicModuleNames++;
      declarePatternTargets(context, entry, scope, open);
      continue;
    }
    if (entry.computedKey !== undefined) {
      // `{ [name]: M } = NativeModules`는 `NativeModules[name]`과 같다 — 이름이 정해지지 않은 동적 사실이다.
      const { from, to } = entry.computedKey;
      const expression = sanitizeExpression(
        context.source.slice(tokens[from + 1]!.offset, tokenEnd(tokens[to - 1]!)));
      context.facts.push({ kind: 'module-import', channel: expression, dynamic: true, token: tokens[from]! });
      context.counts.dynamicModuleNames++;
      bindPatternTarget(context, entry, scope, exported, recordRegistryValue(read, { dynamicExpression: expression }), open);
      continue;
    }
    const keyToken = entry.key === undefined ? undefined : tokens[entry.key];
    const name = keyToken === undefined ? undefined : propertyName(keyToken);
    if (name === undefined) {
      declarePatternTargets(context, entry, scope, open);
      continue;
    }
    context.facts.push({ kind: 'module-import', channel: name, dynamic: false, token: keyToken! });
    bindPatternTarget(context, entry, scope, exported, recordRegistryValue(read, { name }), open);
  }
  return entries.length;
}

/**
 * 레지스트리 구조 분해 항목의 대상에 모듈 값을 묶는다. 대상이 중첩 패턴(`{ Camera: { take } }`)이면 모듈 값을 다시
 * 구조 분해한 것이라 그 이름들은 값 없이 선언하고 모듈 값을 범위 밖 참조로 센다.
 */
function bindPatternTarget(
  context: ScanContext,
  entry: PatternEntry,
  scope: DeclarationScope,
  exported: boolean,
  value: BoundName,
  open: number,
): void {
  if (entry.target !== undefined) {
    const localName = context.tokens[entry.target]!.text;
    declareName(context, localName, scope, { value }, undefined, patternDefaults(context.tokens, open, entry.target));
    if (exported) context.namedExports.set(localName, value);
    context.localNames.add(localName);
    return;
  }
  if (entry.nested !== undefined) context.counts.escapedModuleReferences++;
  declarePatternTargets(context, entry, scope, open);
}

/** 패턴(여는 위치 `open`) 항목이 선언한 이름(중첩 패턴 안 이름 포함)을 모듈 값 없이 선언한다. 기본값은 이름의 출처로 싣는다. */
function declarePatternTargets(context: ScanContext, entry: PatternEntry, scope: DeclarationScope, open: number): void {
  const names = entry.nested !== undefined
    ? patternBindingNames(context.tokens, entry.nested.from, entry.nested.to).map(({ index }) => index)
    : entry.target === undefined ? [] : [entry.target];
  for (const index of names) {
    const localName = context.tokens[index]!.text;
    context.localNames.add(localName);
    declareName(context, localName, scope, {}, undefined, patternDefaults(context.tokens, open, index));
  }
}

/**
 * `require('spec')`의 specifier를 읽는다 — `require` 리터럴 호출만 본다.
 * `require('spec').member`처럼 뒤에 멤버 접근이 붙어도 specifier는 같다.
 */
function readRequireSpecifier(
  tokens: readonly JsToken[],
  start: number,
): string | undefined {
  if (tokens[start]?.kind !== 'identifier' ||
    tokens[start]!.text !== 'require' ||
    tokens[start + 1]?.text !== '(') {
    return undefined;
  }
  const specifier = tokens[start + 2];
  if (specifier?.kind !== 'string' || specifier.value === undefined ||
    tokens[start + 3]?.text !== ')') {
    return undefined;
  }
  return specifier.value;
}

/** `require('spec')`로 시작하는 초기값 하나다. */
interface RequireInitializer {
  readonly specifier: string;
  /** 뒤에 멤버 접근이 붙었으면 마지막 속성 이름이다. */
  readonly member?: string;
  /** 초기값 전체가 이 식 하나인지다 — 뒤에 `&&`·`||`·`?` 같은 연산이 이어지면 값은 다른 것일 수 있다. */
  readonly proven: boolean;
  readonly requireAt: number;
}

/**
 * `require('spec')`와 뒤따르는 멤버 접근·TS 단언을 읽고 그것이 초기값 전체인지 판정한다. 앞부분만 보고 모듈로 읽으면
 * `require('react-native') && mock`의 대역이 네이티브 모듈이 된다.
 */
function readRequireInitializer(tokens: readonly JsToken[], start: number): RequireInitializer | undefined {
  const specifier = readRequireSpecifier(tokens, start);
  if (specifier === undefined) return undefined;
  let end = start + 3;
  let member: string | undefined;
  for (;;) {
    const next = tokens[end + 1]?.text;
    const name = tokens[end + 2];
    if ((next === '.' || next === '?.') && (name?.kind === 'identifier' || name?.kind === 'keyword')) {
      member = memberName(name);
      end += 2;
    } else if (next === '[' && name?.kind === 'string' && tokens[end + 3]?.text === ']') {
      member = name.value ?? name.text;
      end += 3;
    } else if (next === '!') {
      end++;
    } else {
      break;
    }
  }
  return { specifier, requireAt: start, proven: endsExpression(tokens, end) || endsWithAssertion(tokens, end),
    ...(member === undefined ? {} : { member }) };
}

/** 단언의 타입에 올 수 없어, 깊이 0에 있으면 식이 더 이어진다는 토큰이다(`x as T && mock`). */
const assertionBreakers = new Set(['&&', '||', '??', '?', '==', '===', '!=', '!==', '+', '-', '*', '/', '%', 'instanceof', '(']);

/** `end` 뒤가 `as T`·`satisfies T` 단언뿐이고 거기서 식이 끝나는지 본다. */
function endsWithAssertion(tokens: readonly JsToken[], end: number): boolean {
  if (!assertionKeywords.has(tokens[end + 1]?.text ?? '') || breaksBefore(tokens, end + 1)) return false;
  const stop = skipTypeAnnotation(tokens, end + 2);
  for (let index = end + 2; index < stop; index++) {
    const text = tokens[index]!.text;
    // `typeof import('spec')`의 괄호는 타입이다.
    if (text === '(' && tokens[index - 1]?.text === 'import') {
      index = findMatching(tokens, index, '(', ')') ?? stop;
      continue;
    }
    if (assertionBreakers.has(text)) return false;
    const pair = bracketPairs.get(text);
    if (pair !== undefined) index = findMatching(tokens, index, text, pair) ?? stop;
  }
  return tokens[stop]?.text !== '=';
}

/** `require` 초기값을 선언의 출처로 바꾼다. */
function requireOrigin({ specifier, member, proven, requireAt }: RequireInitializer): RegistryOrigin {
  return { specifier, requireAt, ...(member === undefined ? {} : { member }), ...(proven ? {} : { unproven: true as const }) };
}

/** 이름의 가져온 곳 후보를 기록한다. 마지막 선언이 이긴다. */
function recordRequireSpecifier(context: ScanContext, name: string, { specifier, proven, requireAt }: RequireInitializer): void {
  context.requireSpecifiers.set(name, specifier);
  context.requireEvidence.set(name, { requireAt, proven });
}

/**
 * `const { A, B: alias, ...rest } = <expr>` 구조 분해의 로컬 이름을 기록한다.
 * 원천이 `require('spec')`이면 이름별 specifier도 남긴다 — CJS로 가져온
 * Expo API를 ES import와 같은 규칙으로 판정하기 위해서다.
 */
function recordDestructuredLocals(
  context: ScanContext,
  open: number,
  close: number,
  scope: DeclarationScope,
  required: RequireInitializer | undefined,
  sourceIndex?: number,
  expression?: number,
): void {
  const { tokens } = context;
  for (const { index, property } of patternBindingNames(tokens, open, close)) {
    const localName = tokens[index]!.text;
    context.localNames.add(localName);
    // 모듈 값이 아닌 이름도 그 범위에서 바깥의 같은 이름 바인딩을 가린다. 원천의 속성 이름을 아는 최상위 항목만 출처를
    // 싣는다(중첩 패턴의 이름은 원천의 속성이 아니다).
    declareName(context, localName, scope, {}, property === undefined ? undefined : {
      property,
      // `= require('spec').NAME`에서 꺼낸 이름은 모듈의 속성이 아니라 그 속성의 속성이다.
      ...(required === undefined ? {} : requireOrigin({ ...required, proven: required.proven && required.member === undefined })),
      ...(sourceIndex === undefined ? {} : { source: { name: tokens[sourceIndex]!.text, index: sourceIndex } }),
    }, [...(expression === undefined ? [] : [{ expression, property: property ?? null }]), ...patternDefaults(tokens, open, index)]);
    if (property !== undefined && required !== undefined) recordRequireSpecifier(context, localName, required);
  }
}

/** 선언 패턴(여는 위치 `root`)의 이름 위치 `index`에 들어올 수 있는 기본값이다. 감싼 중첩 패턴의 기본값도 든다. */
function patternDefaults(tokens: readonly JsToken[], root: number, index: number): ValueFlow[] {
  const defaults: ValueFlow[] = tokens[index + 1]?.text === '=' ? [{ expression: index + 2 }] : [];
  let open = enclosingOpen(tokens, index);
  for (let steps = 0; open !== undefined && open !== root && steps < UNSHADOWED_WALK_LIMIT; steps++) {
    const text = tokens[open]!.text;
    const close = findMatching(tokens, open, text, bracketPairs.get(text)!);
    if (close !== undefined && tokens[close + 1]?.text === '=') defaults.push({ expression: close + 2, property: null });
    open = enclosingOpen(tokens, open);
  }
  return defaults;
}

/**
 * 위치 `start`에서 모듈 식(`NativeModules.N`, `TurboModuleRegistry.get*('N')`,
 * `requireNativeModule('N')` 등)을 읽어 이름·동적 표현식을 돌려준다.
 */
function readModuleExpression(
  context: ScanContext,
  start: number,
): { readonly value: BoundName; readonly endIndex: number } | undefined {
  const { tokens } = context;
  const token = tokens[start];
  if (token === undefined) return undefined;
  if (token.kind === 'identifier' && token.text === 'NativeModules') {
    // 그 위치의 NativeModules가 react-native 레지스트리일 때만 모듈 식이다 — 테스트 대역(`const NativeModules = {
    // Camera: … }`)의 멤버는 모듈이 아니다. 수집 중에는 뒤에 오는 선언·재대입·import를 모르므로 값을 만들어 기록만 하고,
    // 동결 뒤 모든 선언을 본 판정으로 남기거나 거둔다(validateRegistryReads — 정하지 못하면 그 바인딩의 쓰임을 센다).
    const next = tokens[start + 1];
    if (next?.text === '.' || next?.text === '?.') {
      const name = tokens[start + 2];
      if ((name?.kind === 'identifier' && !isPrivateName(name)) || name?.kind === 'keyword') {
        return { value: registryValue(context, start, { name: name.text }), endIndex: start + 2 };
      }
      return undefined;
    }
    if (next?.text === '[') {
      const arg = readArgument(context, start + 2, 'element');
      if (arg === undefined) return undefined;
      // endIndex는 식 전체의 끝 — `NativeModules['X'].foo`의 `.foo`까지
      // 바인딩하면 속성값을 모듈로 오인한다.
      const close = findMatching(tokens, start + 1, '[', ']');
      return {
        value: registryValue(context, start, argumentName(context, arg)),
        endIndex: close ?? arg.endIndex,
      };
    }
    return undefined;
  }
  if (token.kind === 'identifier' && token.text === 'TurboModuleRegistry') {
    if (tokens[start + 1]?.text !== '.') return undefined;
    const method = tokens[start + 2];
    if (!turboRegistryMethods.has(method?.text ?? '')) return undefined;
    const call = readNamedCall(context, start + 3);
    return call === undefined
      ? undefined
      : { value: apiValue(context, start, call.value), endIndex: call.endIndex };
  }
  const isExpoModuleAlias = token.kind === 'identifier' &&
    !isShadowed(context, token.text, start) &&
    !context.unstableAliasNames.has(token.text) &&
    (context.importsByLocalName.get(token.text) ?? []).some((entry) =>
      moduleImportCalls.has(entry.exportedName) &&
      expoSpecifierPattern.test(entry.specifier));
  if (moduleImportCalls.has(token.text) || componentRequireCalls.has(token.text) ||
    isExpoModuleAlias) {
    const call = readNamedCall(context, start + 1);
    return call === undefined
      ? undefined
      : { value: isExpoModuleAlias ? call.value : apiValue(context, start, call.value), endIndex: call.endIndex };
  }
  // 바인딩된 식별자의 추적(`const N = M`)은 한 단계만 허용한다.
  // 같은 이름의 매개변수가 가리는 구간 안에서는 파일 바인딩을 적용하지 않는다.
  if (token.kind === 'identifier') {
    const bound = boundValueAt(context, token.text, start);
    return bound === undefined
      ? undefined
      : { value: bound, endIndex: start };
  }
  return undefined;
}

/** 이름으로 읽은 브리지 API 호출(위치 `start`)의 모듈 값을 기록하고 돌려준다. */
function apiValue(context: ScanContext, start: number, value: BoundName): BoundName {
  context.apiReads.push({ value, index: start });
  return value;
}

/**
 * 호출의 첫 인자 이름을 읽는다 — `ident(` 또는 `ident<T>(` 다음의 첫 인자.
 * 이름이 문자열 리터럴이거나 한 단계 상수면 값을, 아니면 원문 표현식을 돌려준다.
 */
function readNamedCall(
  context: ScanContext,
  start: number,
): { readonly value: BoundName; readonly endIndex: number } | undefined {
  const { tokens } = context;
  let index = start;
  if (tokens[index]?.text === '<') {
    const close = typeArgumentsEnd(tokens, index);
    if (close === undefined) return undefined;
    index = close + 1;
  }
  if (tokens[index]?.text !== '(') return undefined;
  const arg = readArgument(context, index + 1);
  if (arg === undefined) return undefined;
  // endIndex는 호출의 닫는 `)` — `f('A').x`를 `f('A')`까지만 읽은 것처럼
  // 끝내면 `.x` 속성 접근이 모듈 바인딩으로 오인된다.
  const close = findMatching(tokens, index, '(', ')');
  return {
    value: argumentName(context, arg),
    endIndex: close ?? arg.endIndex,
  };
}

/** 읽은 인자를 모듈 이름으로 바꾼다. 상수 이름에서 왔으면 동결 뒤 다시 확인하도록 남긴다. */
function argumentName(context: ScanContext, arg: ScannedArgument): BoundName {
  if (arg.value === undefined) return { dynamicExpression: arg.expression };
  const value = { name: arg.value };
  if (arg.constantAt !== undefined) context.constantNames.push({ value, index: arg.constantAt, literal: arg.value });
  return value;
}

/** 이름 자리의 식 하나를 읽은 결과다. */
interface ScannedArgument {
  /** 정적으로 확정한 문자열이다. */
  readonly value?: string;
  readonly expression: string;
  readonly endIndex: number;
  /** `value`가 이 파일의 문자열 상수에서 왔으면 그 이름의 토큰 위치다. */
  readonly constantAt?: number;
}

/** 한 단계 문자열 리터럴(`'lit'`·보간 없는 백틱)만 읽는다. */
function readLiteralExpression(
  context: ScanContext,
  start: number,
): { readonly value: string; readonly endIndex: number } | undefined {
  const token = context.tokens[start];
  if ((token?.kind === 'string' || token?.kind === 'template') &&
    token.value !== undefined) {
    return { value: token.value, endIndex: start };
  }
  return undefined;
}

/**
 * 호출의 첫 인자(`argument`)나 계산 속성의 식(`element`)을 읽는다.
 *
 * 대괄호 안의 `,`는 인자 구분이 아니라 쉼표 연산자다 — `M['a', 'b']`는 b를 읽는다. 그래서 `element`는 닫는 `]`까지를 한
 * 식으로 보고, 리터럴이나 상수 하나가 식 전체일 때만 확정한다.
 */
function readArgument(
  context: ScanContext,
  start: number,
  kind: 'argument' | 'element' = 'argument',
): ScannedArgument | undefined {
  const { tokens } = context;
  const token = tokens[start];
  if (token === undefined || token.text === ')' || token.text === ',') {
    return undefined;
  }
  const end = tokens[start + 1];
  // `]`는 `NativeModules['N']`·`M['m']()`의 인자 종결이다 — 빠뜨리면
  // 리터럴이 다토큰 표현식으로 읽혀 동적으로 오분류된다.
  const singleToken = end === undefined ||
    (end.text === ',' && kind === 'argument') || end.text === ')' || end.text === ']';
  // 한 단계 상수 추적 — `const X = 'lit'` 같은 파일 선언만 본다.
  if (token.kind === 'identifier' && singleToken) {
    const resolution = resolveLocal(context, token.text, start);
    const literal = resolution.claimed ? resolution.literal : undefined;
    return literal === undefined || !isSafeNonEmptyString(literal)
      ? { expression: sanitizeExpression(token.text), endIndex: start }
      : { value: literal, expression: token.text, endIndex: start, constantAt: start };
  }
  if (singleToken &&
    (token.kind === 'string' || token.kind === 'template') &&
    token.value !== undefined) {
    // 계약이 허용하지 않는 이름(빈 값·제어 문자·짝 없는 서러게이트)은 정적
    // 사실이 될 수 없다 — 원문을 실은 동적 사실로 내려 증거를 보존한다.
    return isSafeNonEmptyString(token.value)
      ? { value: token.value, expression: token.text, endIndex: start }
      : { expression: sanitizeExpression(token.text), endIndex: start };
  }
  // 그 외 표현식은 닫는 `)`나 같은 깊이의 `,`까지 원문을 보존한다.
  let depth = 0;
  let index = start;
  // 원문은 앞부분만 남으므로(sanitizeExpression) 상한 뒤는 읽지 않는다. 닫히지 않은 괄호가 겹겹이 있어도 선형이다.
  while (index < tokens.length && index - start <= ARGUMENT_TOKEN_LIMIT) {
    const current = tokens[index]!;
    const pair = bracketPairs.get(current.text);
    if (pair !== undefined) {
      // 짝이 있으면 안쪽을 다시 훑지 않고 건너뛴다. 겹겹이 중첩된 식도 선형이다.
      const close = findMatching(tokens, index, current.text, pair);
      if (close === undefined) depth++;
      else index = close;
    } else if (
      current.text === ')' || current.text === ']' || current.text === '}'
    ) {
      if (depth === 0) break;
      depth--;
    } else if (current.text === ',' && depth === 0 && kind === 'argument') {
      break;
    }
    index++;
  }
  const last = tokens[index - 1];
  if (last === undefined || index === start) return undefined;
  return {
    expression: sanitizeExpression(
      context.source.slice(token.offset, tokenEnd(last)),
    ),
    endIndex: index - 1,
  };
}

/** 동적 인자의 원문으로 읽는 토큰 수 상한이다. 토큰마다 한 글자 이상이라 남기는 원문(200자)보다 길다. */
const ARGUMENT_TOKEN_LIMIT = 256;

/** 타입 인수 구간을 찾을 때 읽는 토큰 수 상한이다. 넘으면 타입 인수로 보지 않는다(그 호출은 이탈로 센다). */
const TYPE_ARGUMENTS_TOKEN_LIMIT = 512;

/**
 * 안쪽 괄호 밖(타입 인수 깊이 0의 괄호 바깥)에 있으면 타입 인수일 수 없는 토큰이다 — 논리·대입·산술·비교 연산과
 * 문장 끝. `>>`·`>>>`는 이 판정에서 중첩 제네릭으로 읽지 않는다(이전 판정과 같은 결과를 유지한다).
 */
const typeArgumentStops = new Set([
  ';', '&&', '||', '??', '==', '===', '!=', '!==', '<=', '>=', '!', '+', '*', '/', '%', '**', '++', '--',
  '<<', '>>', '>>>', '?.', ...assignmentOperatorTexts(),
]);

/** 안쪽 괄호 안에 있어도 타입일 수 없는 토큰이다. 객체 타입의 `;`과 mapped 타입의 `+`, 중첩 제네릭의 `>>`는 뺀다. */
const bracketedTypeStops = new Set([...typeArgumentStops].filter((text) => ![';', '+', '*', '<<', '>>', '>>>'].includes(text)));

/**
 * `<...>` 타입 인수 구간을 건너뛰어 닫는 `>`의 인덱스를 돌려준다. `nestedShifts`가 없으면 `>>`·`>>>`에서 멈춘다
 * (호출 사실 판정은 중첩 제네릭 인수를 읽지 않던 이전 결과를 유지한다).
 *
 * 비교 연산의 `<`(`M.x < 1 && M.y < 2`)를 타입 인수로 잘못 열면 짝 `>`를 찾아 파일 끝까지 훑어, `<`가 많은
 * 입력에서 이차 시간이 들었다. 타입 인수에 올 수 없는 토큰(안쪽 괄호 밖의 연산자·`;`, 짝 없는 닫는 괄호)이나
 * 상한에서 멈춘다. 타입 인수로 올 수 있는 구간의 판정은 바뀌지 않는다. `nestedShifts`면 앞에 피연산자가 없는 `<`를 타입 매개변수
 * 목록으로 보고 그 바로 안의 기본값 `=`를 지난다. 닫은 뒤에 함수 머리가 이어질 때만(`<T = any>(x: T) => T`) 그렇게 읽는다.
 */
export function skipTypeArguments(
  tokens: readonly JsToken[],
  start: number,
  nestedShifts = false,
): number | undefined {
  let depth = 0;
  // 연 `<`마다 앞에 피연산자가 없어 타입 매개변수 목록일 수 있는지와, 그 바로 안에서 기본값 `=`를 지났는지다.
  const lists: { readonly declares: boolean; defaults: boolean }[] = [];
  // 연 `<`의 위치와, 마지막으로 닫은 `<`의 위치다. 이름 뒤에서 연 타입 인수(`Box<A>`)에는 함수 타입의 매개변수가 이어지지 않는다.
  const opened: number[] = [];
  let closedFrom = -1;
  // 안쪽 괄호마다 닫는 텍스트와 그 괄호를 연 시점의 제네릭 깊이다.
  const brackets: { readonly close: string; readonly depth: number; readonly signature: boolean; listed: boolean }[] = [];
  const limit = Math.min(tokens.length, start + TYPE_ARGUMENTS_TOKEN_LIMIT);
  for (let index = start; index < limit; index++) {
    const token = tokens[index]!;
    const { text } = token;
    if (nestedShifts && text === '<<') {
      // `Map<<T>(x: T) => T, B>`의 `<<`는 타입 인수와 그 첫 인수의 타입 매개변수 목록을 함께 연다.
      depth += 2;
      opened.push(index, -1);
      lists.push({ declares: false, defaults: false }, { declares: true, defaults: false });
    } else if (text === '<') {
      depth++;
      opened.push(index);
      lists.push({ declares: nestedShifts && !completesType(tokens, index - 1) && !['!', '++', '--'].includes(tokens[index - 1]?.text ?? ''), defaults: false });
    } else if (nestedShifts && /^>+=$/.test(text) && depth - text.length + 1 > (brackets.at(-1)?.depth ?? 0) &&
      lists[depth - text.length]!.declares) {
      // `<U extends A<B>=C>`의 `>=`는 안쪽 인수를 닫고 바깥 타입 매개변수의 기본값을 연다.
      depth -= text.length - 1;
      lists.splice(depth);
      closedFrom = opened.splice(depth)[0] ?? -1;
      lists.at(-1)!.defaults = true;
    } else if (text === '>' || (nestedShifts && (text === '>>' || text === '>>>'))) {
      // `nestedShifts`면 한 토큰인 `>>`·`>>>`가 중첩 제네릭을 두세 단계 닫는다. 안쪽 괄호 안의 `>`는 그 괄호 안에서
      // 연 제네릭만 닫는다 — 밖에서 연 `<`를 닫으면(`a < f(b > (c))`, `w < 10 … { x > (y) }`) 타입 인수가 아니다.
      depth -= text.length;
      if (depth < (brackets.at(-1)?.depth ?? 0)) return undefined;
      // 기본값은 함수 머리의 타입 매개변수에만 온다 — 아니면 비교와 다음 선언자(`from < low, L = to > (high - 1)`)다.
      const closed = lists.splice(depth);
      closedFrom = opened.splice(depth)[0] ?? -1;
      if (closed.some(({ defaults }, inner) => defaults && (inner > 0 || !opensFunctionHead(tokens, index + 1)))) return undefined;
      if (depth === 0) return index;
    } else if (depth === 0) {
      return undefined;
    } else if ((text === '-' || text === '+' || text === '*') && completesType(tokens, index - 1) &&
      !['?', 'readonly'].includes(tokens[index + 1]?.text ?? '')) {
      // 완결된 타입 뒤의 부호는 이항 연산이다(`.5 - .25`). 음수 리터럴의 `-`는 타입이 시작될 자리에만 온다.
      return undefined;
    } else if ((text === '.' && !namesType(tokens, index - 1)) ||
      (text === '(' && brackets.at(-1)?.close !== '}' &&
        completesType(tokens, (/^>+$/.test(tokens[index - 1]!.text) ? closedFrom : index) - 1)) ||
      (assertionKeywords.has(text) && brackets.at(-1)?.close !== ']' && tokens[index - 1]!.text !== '.' && completesType(tokens, index - 1) &&
        !(brackets.at(-1)?.close === '}' && namesTypeMember(tokens, index)))) {
      // 끝난 타입에는 멤버 접근도 호출도 단언도 없다(`C.run < 1e-3.valueOf(), n > (0)`). 객체 타입의 `'키'(…)`는 메서드이고 `as`도
      // 멤버의 이름일 수 있으며, mapped 타입의 `[K in T as U]`는 키를 바꾼다.
      return undefined;
    } else if (bracketPairs.has(text)) {
      // 객체 타입의 메서드(`{ f(a: A, b: B): R }`)와 `import(…)`은 뒤에 `=>`가 없어도 목록이다.
      brackets.push({ close: bracketPairs.get(text)!, depth, listed: false,
        signature: text !== '(' || brackets.at(-1)?.close === '}' || tokens[index - 1]?.text === 'import' });
    } else if (text === ')' || text === ']' || text === '}') {
      // 괄호는 그 안에서 연 제네릭을 모두 닫은 뒤에만 닫힌다.
      const open = brackets.pop();
      if (open?.close !== text || open.depth !== depth) return undefined;
      // `(A, B)`는 함수 타입의 매개변수 목록일 때만 타입이다. 아니면 쉼표식이다.
      if (open.listed && !open.signature && tokens[index + 1]?.text !== '=>') return undefined;
    } else if (brackets.length > 0 && text === ',') {
      if (brackets.at(-1)!.depth === depth) brackets.at(-1)!.listed = true;
    } else if (brackets.length > 0 && bracketedTypeStops.has(text)) {
      // 괄호 안에서도 대입·연산은 값 식이다. 안쪽 타입 매개변수의 기본값(`{ f<T = any>(x: T): T }`)만 지난다.
      const { close, depth: outer } = brackets.at(-1)!;
      if (text !== '=' || lists.length <= outer || (close !== '}' && lists.at(-1)!.declares !== true)) return undefined;
    } else if (brackets.length === 0 && typeArgumentStops.has(text)) {
      const list = lists.at(-1);
      if (text !== '=' || list?.declares !== true) return undefined;
      list.defaults = true;
    }
  }
  return undefined;
}

/**
 * 객체 타입 바로 안의 `as`·`satisfies`(위치 `at`)가 멤버 이름인지 본다 — 줄이 바뀐 자리(단언은 앞 값과 같은 줄에 온다)와, 멤버가 시작될
 * 자리의 접근자 `get as(`·`set as(`다. `{ a:⏎get as T }`의 `get`은 값이다.
 */
function namesTypeMember(tokens: readonly JsToken[], at: number): boolean {
  if (breaksBefore(tokens, at)) return true;
  if (!['get', 'set'].includes(tokens[at - 1]!.text) || tokens[at + 1]?.text !== '(') return false;
  return startsTypeMember(tokens, at - 1);
}

/**
 * 객체 타입 바로 안의 위치 `name`이 멤버가 시작될 자리인지 본다. 줄바꿈은 앞 멤버가 끝난 뒤에만 새 멤버를 시작한다. 타입 없는 선택
 * 멤버(`a?⏎get as()`)와 `as`·`async`라는 이름의 타입(`a: as⏎get as()`)으로 끝난 멤버도 끝난 멤버다.
 */
function startsTypeMember(tokens: readonly JsToken[], name: number): boolean {
  let start = name;
  for (; !['{', ';', ','].includes(tokens[start - 1]?.text ?? ''); start = memberNameStart(tokens, start - 2)) {
    if (!breaksBefore(tokens, start)) return false;
    const last = tokens[start - 1]!.text;
    if (last !== '?') return completesType(tokens, start - 1) || (typeNameWords.has(last) && !completesType(tokens, start - 2));
  }
  return true;
}

/** 뒤에 줄바꿈이 오면 접두사나 연산자가 아니라 타입의 이름인 낱말이다. */
const typeNameWords = new Set(['as', 'satisfies', 'is', 'async', 'asserts']);

/** 위치 `at`이 타입 안에서 `.`로 이어질 수 있는 이름이나 `import(…)`의 끝인지 본다. 리터럴과 `this` 타입은 멤버를 갖지 않는다. */
function namesType(tokens: readonly JsToken[], at: number): boolean {
  const { kind, text } = tokens[at]!;
  if (text === ')') return tokens[(openingOf(tokens, at) ?? 0) - 1]?.text === 'import';
  if (kind !== 'identifier' && kind !== 'keyword') return false;
  const before = tokens[at - 1]?.text ?? '';
  return before === '.' || !['true', 'false', 'null', 'this'].includes(text) || (text === 'this' && before === 'typeof');
}

/** 위치 `open`이 함수 타입이나 화살표 함수의 매개변수 목록(`(…) =>`·`(…): T =>`)을 여는지 첫 항목과 뒤 토큰으로 본다. */
function opensFunctionHead(tokens: readonly JsToken[], open: number): boolean {
  const close = tokens[open]?.text === '(' ? findMatching(tokens, open, '(', ')') : undefined;
  return close !== undefined && ['=>', ':'].includes(tokens[close + 1]?.text ?? '') &&
    (['...', '{', '[', ')', 'this'].includes(tokens[open + 1]!.text) ||
      (isBindingIdentifier(tokens[open + 1]) && [',', ':', '=', '?', ')'].includes(tokens[open + 2]?.text ?? '')));
}

/** 대입 연산자 원문이다. 선언 순서상 아래 범위 계수 절의 집합보다 먼저 쓰이므로 함수로 둔다. */
function assignmentOperatorTexts(): string[] {
  return ['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??='];
}

/** 두 번째 순회: 브리지 API 호출·멤버 호출을 사실로 모은다. */
function collectCalls(context: ScanContext, importPositions: ReadonlySet<number>): void {
  const { tokens } = context;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind !== 'identifier') continue;
    const property = ['.', '?.'].includes(tokens[index - 1]?.text ?? '');
    // 속성 자리(`OBJ.NAME`)의 브리지 API 이름은 OBJ가 그 API를 내보내는 모듈일 때만 읽는다.
    if (property && propertyApiNames.has(token.text)) {
      index = collectPropertyApi(context, index);
      continue;
    }
    // 레지스트리일 수 있는 이름(`NativeModules`, 구조 분해 별칭 후보, react-native에서 가져온 별칭)은 그 위치에서 판정한다.
    // 이름이 아니라 위치다 — 다른 함수의 같은 이름 별칭이 이 위치의 로컬 선언을 레지스트리로 만들지 않는다.
    if (!property && (context.registryCandidates.has(token.text) || nativeModulesAlias(context, token.text))) {
      // 레지스트리를 가져오는 import 절·구조 분해의 이름은 값 사용이 아니고, react-native 출처가 아닌 같은 이름은
      // RN 레지스트리가 아니다(로컬 shim·다른 모듈·매개변수).
      if (importPositions.has(index) || context.declaratorNames.has(index) || isPatternDeclarator(tokens, index) ||
        (token.text !== 'NativeModules' && isRegistryNamePosition(tokens, index))) {
        continue;
      }
      if (isNativeModulesRegistry(context, token.text, index)) {
        index = collectNativeModulesAccess(context, index);
        continue;
      }
      // 그 위치를 가린 선언·매개변수가 잠정적이면(범위를 정하지 못한 `var`, 함수 머리인지 정하지 못한 목록) 레지스트리일
      // 수도 있다 — 사실로 읽지 않고 범위 밖 참조로 센다.
      if (registryUndecided(context, token.text, index)) {
        context.counts.escapedModuleReferences++;
        continue;
      }
      // 다른 모듈에서 가져온 이름(배럴 재수출·대역)은 레지스트리로 단정하지 않는다. 그래도 조용히 버리지 않고 멤버
      // 접근을 세어 문서 한계로 낸다 — 빈 결과가 청정으로 읽히지 않게.
      if (importedFromOtherModule(context, token.text, index)) {
        if (['.', '?.', '['].includes(tokens[index + 1]?.text ?? '')) context.counts.untracedApiAccesses++;
        continue;
      }
      // 그 밖(레지스트리가 아닌 로컬 선언·매개변수·전역 이름)은 다른 이름과 같다 — 아래 멤버 호출 경로로 읽는다
      // (`const NativeModules = requireNativeModule('Cam')` 뒤의 `NativeModules.take()`는 Cam의 호출이다).
    }
    // 모듈의 증거가 아닌 `require(…)`에서 꺼낸 API는 대역일 수 있다. 호출도 이어진 메서드도 사실로 읽지 않고 센다.
    if (!property && namedApis.has(token.text) && apiFromRejectedRequire(context, index)) {
      if (!isNameOnlyPosition(context, index, importPositions)) context.counts.untracedApiAccesses++;
      continue;
    }
    if (token.text === 'TurboModuleRegistry') {
      const next = collectRegistryCall(context, index);
      // 조회 호출이 아닌 레지스트리 값(`const registry = TurboModuleRegistry`)은 스캔이 따라가지 않는다.
      if (next === index && !isNameOnlyPosition(context, index, importPositions)) {
        noteModuleValue(context, index, index);
      }
      index = next;
      continue;
    }
    // `function NAME(...)`·`function* NAME(...)`의 선언부는 호출이 아니다 —
    // 이름 기반 탐지가 선언 자리를 경계 호출로 오인하지 않게 뺀다.
    const declarationSite = tokens[index - 1]?.text === 'function' ||
      (tokens[index - 1]?.text === '*' &&
        tokens[index - 2]?.text === 'function');
    if (declarationSite) continue;
    if (moduleImportCalls.has(token.text)) {
      // 호출하지 않고 값으로 넘긴 조회 API(`const load = requireNativeModule`)의 결과는 스캔이 따라가지 않는다.
      if (!boundaryCallOpens(context, index)) {
        if (!isNameOnlyPosition(context, index, importPositions)) noteModuleValue(context, index, index);
        continue;
      }
      index = collectBoundaryCall(context, index, 'module-import', token.text);
      continue;
    }
    if (componentRequireCalls.has(token.text)) {
      index = collectBoundaryCall(context, index, 'component-require', token.text);
      continue;
    }
    // `import { api as alias }`로 들어온 경계 API — 사실의 mechanism 판정은
    // 로컬 별칭이 아니라 원본 export 이름을 기준으로 한다. 같은 이름의
    // 매개변수가 가리는 구간에서는 import 바인딩이 적용되지 않는다.
    // 별칭은 로컬 import 이름이다 — 속성 자리(`obj.load`)의 같은 이름은 별칭이 아니다.
    const aliasedApi = property || isShadowed(context, token.text, index)
      ? undefined
      : boundaryAliasOf(context, token.text);
    if (aliasedApi !== undefined && boundaryCallOpens(context, index)) {
      index = collectBoundaryCall(
        context, index,
        moduleImportCalls.has(aliasedApi) ? 'module-import' : 'component-require',
        aliasedApi);
      continue;
    }
    // 별칭으로 가져온 조회 API를 값으로 넘기는 것도 같다. 멤버 호출 후보 수집은 그대로 이어 간다.
    if (aliasedApi !== undefined && moduleImportCalls.has(aliasedApi) && !property &&
      !isNameOnlyPosition(context, index, importPositions)) {
      noteModuleValue(context, index, index);
    }
    const next = tokens[index + 1];
    if (next?.text === '.' || next?.text === '?.' || next?.text === '[') {
      index = collectBoundMemberCall(context, index);
    }
  }
}

/**
 * 레지스트리 별칭 이름이 값이 아니라 이름인 자리인지 본다 — 객체·타입 리터럴 키(`{ NM: 1 }`, `{ a, NM: x }`)와 객체·클래스 본문의
 * 메서드 이름(`NM() {`, `*NM() {`, `async NM() {`, `get NM() {` — 같은 줄의 본문 `{`가 따르는 괄호 목록 앞 이름이고 감싼
 * 괄호가 `{`다. 같은 줄에서 호출 뒤에 블록이 올 수 없으므로 호출이 아니다). 전에는 베어 레지스트리 값으로 읽어 동적
 * `module-import NativeModules`를 냈다. 이름 그대로인 `NativeModules`에는 쓰지 않는다 — main부터의 동작(react-native
 * `index.js`의 `get NativeModules() { return require(…).default; }`가 동적 사실을 낸다)을 공개 패키지 출력과 함께 따로 정한다.
 */
function isRegistryNamePosition(tokens: readonly JsToken[], index: number): boolean {
  const before = tokens[index - 1]?.text ?? '';
  if (tokens[index + 1]?.text === ':' && (before === '{' || before === ',')) return true;
  if (tokens[index + 1]?.text !== '(' || before === 'function' || (before === '*' && tokens[index - 2]?.text === 'function')) {
    return false;
  }
  const open = enclosingOpen(tokens, index);
  if (open === undefined || tokens[open]!.text !== '{') return false;
  const close = findMatching(tokens, index + 1, '(', ')');
  if (close === undefined) return false;
  const body = tokens[close + 1]?.text === ':' ? returnTypeEnd(tokens, close + 2) : close + 1;
  return body !== undefined && tokens[body]?.text === '{' && tokens[body]!.line === tokens[close]!.line;
}

/**
 * 식별자가 react-native에서 다른 이름으로 가져온 `NativeModules`(`import { NativeModules as NM }`)인지 본다.
 */
function nativeModulesAlias(context: ScanContext, name: string): boolean {
  return (context.importsByLocalName.get(name) ?? []).some(({ specifier, exportedName }) =>
    specifier === 'react-native' && exportedName === 'NativeModules');
}

/**
 * 값 위치의 `NativeModules`(또는 별칭)가 react-native 레지스트리를 가리키는지 본다.
 *
 * 같은 이름의 매개변수가 가리면, 다른 모듈에서 가져왔으면, react-native가 아닌 값으로 선언했으면(테스트 shim 등)
 * 레지스트리가 아니다. 그 위치를 차지한 로컬 선언도 import도 없으면 기존처럼 전역 레지스트리로 읽는다. 로컬 선언은
 * 그 선언의 범위에서만 레지스트리를 가린다(함수·클래스 선언 이름은 파일 전체).
 */
function isNativeModulesRegistry(context: ScanContext, name: string, index: number): boolean {
  // 그 위치를 차지한 매개변수는 레지스트리가 아니다. 그 위치를 차지한 `const`·`let`·`var` 선언은 import보다 안쪽이다
  // — 그 선언이 react-native에서 꺼낸 값일 때만 레지스트리다. 출처는 이름이 아니라 그 위치를 차지한 선언의 것이다:
  // 파일 위쪽 `const { NativeModules } = require('react-native')`가 있어도 테스트 함수 안의 `const NativeModules = mock`는
  // 레지스트리가 아니다. 그런 선언이 정하지 못하게 관여하면(블록 밖의 `var` 등) 여기서는 아니고 registryUndecided가 센다.
  const local = resolveLocal(context, name, index);
  if (local.claimed) {
    if (local.parameter === true) return false;
    const registry = resolveRegistry(context, name, index);
    return registry.claimed && registry.value === REGISTRY_VALUE;
  }
  const imports = context.importsByLocalName.get(name) ?? [];
  if (imports.length > 0) return nativeModulesAlias(context, name);
  // 이 위치를 차지한 선언이 없으면 다른 범위의 레지스트리 선언은 이 위치의 값이 아니다. 이름이 `NativeModules`이면 전역
  // 레지스트리로 읽는다(그 이름의 함수·클래스 선언이 있으면 아니다).
  return name === 'NativeModules' && !context.functionOrClassNames.has(name);
}

/**
 * 위치의 레지스트리 이름(`NativeModules` 또는 react-native에서 가져온 별칭)을 잠정적인 선언·매개변수만 가리는지 본다 —
 * 범위를 정하지 못한 `var NativeModules`(라벨 블록 안 등)나 `wrap(NativeModules)` 뒤 다음 줄 블록의 인자는 그 위치를 가릴
 * 수도 아닐 수도 있다. 가려진 쪽이 전역·import 레지스트리이거나 이 파일의 레지스트리 선언(`require('react-native')`에서
 * 꺼낸 `NativeModules`)이면 센다. 레지스트리 선언이 그 위치에 정하지 못하게 관여해도(그 `var`의 블록 밖, 넓게 잡힌 선언
 * 너머, 대상이 확실하지 않은 재대입) 센다. 전역 레지스트리를 이 파일의 함수·클래스 선언이 가리면 아니다.
 */
function registryUndecided(context: ScanContext, name: string, index: number): boolean {
  const local = resolveLocal(context, name, index);
  if (local.claimed && local.parameter === true) {
    // 잠정 매개변수 목록이 가린 이름이 그 목록이 없으면 이 파일의 레지스트리 선언(`const { NativeModules } =
    // require('react-native')`)일 수도 있다.
    const certainFloor = context.paramShadows.innermostCertainFrom(name, index);
    if (certainFloor === context.paramShadows.innermostFrom(name, index)) return false;
    const alternative = context.registryScopes.resolve(name, index, certainFloor ?? -Infinity);
    return alternative.claimed && alternative.parameter !== true &&
      (alternative.value !== undefined || alternative.hidesModule === true);
  }
  if (local.claimed) {
    // 레지스트리일 수 있지만 그 위치를 차지했다고 단정할 수 없는 선언(REGISTRY_AT_RISK_VALUE)도 센다.
    const registry = resolveRegistry(context, name, index);
    if (registry.claimed && (registry.hidesModule === true || registry.value === REGISTRY_AT_RISK_VALUE)) return true;
  }
  if (!local.claimed || (local.hidesOuter !== true && local.hidesModule !== true)) return false;
  const imports = context.importsByLocalName.get(name) ?? [];
  if (imports.length > 0) return nativeModulesAlias(context, name);
  return name === 'NativeModules' && !context.functionOrClassNames.has(name);
}

/**
 * 이름이 위치 `index`에서 이 파일의 로컬 선언을 가리키는지 본다(수집이 끝난 뒤에만 부른다). `const`·`let`·`var`
 * 선언은 그 선언의 범위 안에서만 로컬이다 — 한 함수의 테스트 대역 선언이 다른 함수의 같은 이름 해석을 바꾸지
 * 않는다. 함수·클래스 선언 이름은 `require`만 범위를 계산하고(functionNameScope), 나머지는 파일 전체에서 로컬로 본다.
 */
function declaredLocallyAt(context: ScanContext, name: string, index: number): boolean {
  return context.functionOrClassNames.has(name) || context.scopes.resolve(name, index).claimed;
}

/**
 * 이름이 react-native가 아닌 모듈에서 가져온 import 바인딩인지 본다. 매개변수나 로컬 선언이 가리면 아니다(넓게 잡힌
 * 선언 너머라 import일 수도 있는 위치는 import로 본다 — 세는 쪽).
 */
function importedFromOtherModule(context: ScanContext, name: string, index: number): boolean {
  const local = resolveLocal(context, name, index);
  // `const NativeModules = require('<react-native 아닌 모듈>')`도 import 꼴처럼 다른 모듈에서 가져온 것이다.
  if (local.claimed && local.parameter !== true) {
    const registry = resolveRegistry(context, name, index);
    if (registry.claimed && registry.literal !== undefined) return true;
  }
  if (local.claimed && local.hidesOuter !== true) return false;
  const imports = context.importsByLocalName.get(name) ?? [];
  return imports.length > 0 && imports.every(({ specifier }) => specifier !== 'react-native');
}

/**
 * 위치 `index`의 식별자가 react-native 모듈 객체(`import * as RN`·`import RN`·`const RN = require('react-native')`)인지
 * 본다. 같은 이름의 매개변수가 가리면 아니다.
 *
 * 이름 판정(reactNativeNamespaceName)과 그 위치의 판정이 둘 다 모듈 객체일 때만 그렇다. 위치 판정은 그 위치를 차지한 선언의
 * 초기값이 `require('react-native')`로 시작하거나 react-native 모듈 객체 하나(네임스페이스 import 변환 포함)인지, 차지한 선언이
 * 없으면 react-native 네임스페이스·기본 import인지다. 그래서 한 함수의 `const RN = require('react-native')`가 다른 함수의
 * `const RN = mock`·재대입한 바인딩·선언 없는 전역 `RN`을 모듈 객체로 만들지 않는다. 이름 판정도 요구해 결과는 이름 판정의
 * 부분집합이다 — 식 본문 화살표·`catch` 매개변수와 함수·클래스 선언 이름은 블록 범위 표에 없어(기록된 가림 공백) 위치
 * 판정만 쓰면 이름 판정이 읽지 않던 자리를 새로 모듈 객체로 읽을 수 있다.
 */
function isReactNativeNamespace(context: ScanContext, name: string, index: number): boolean {
  if (isShadowed(context, name, index) || !reactNativeNamespaceName(context, name)) return false;
  const table = context.moduleObjectScopes;
  // 수집 중에는 표가 없다 — 이름 판정을 잠정 답으로 둔다. 이 답은 수집 중 레지스트리 출처 표에만 들어가고, 그 표는 읽히지
  // 않은 채 동결 뒤 이 판정으로 다시 만들어진다(replayRegistryEvents).
  if (table === undefined) return true;
  const at = moduleObjectAt(context, table, name, index);
  if (at === OUTER_BINDING) return importedReactNativeNamespace(context, name);
  return at?.module === 'react-native';
}

/**
 * 이름 단위 판정이다(위치를 보지 않는다) — react-native 네임스페이스·기본 import 이름이거나, 그 이름의 import가 없고
 * 파일의 마지막 같은 이름 `require('react-native')` 선언(구조 분해 포함)이 있으면 모듈 객체 이름이다.
 */
function reactNativeNamespaceName(context: ScanContext, name: string): boolean {
  if (importedReactNativeNamespace(context, name)) return true;
  return !context.importsByLocalName.has(name) && context.requireSpecifiers.get(name) === 'react-native';
}

/** 이름이 react-native 네임스페이스 import(`import * as RN`)나 기본 import(`import RN`·`import RN = require(…)`)인지 본다. */
function importedReactNativeNamespace(context: ScanContext, name: string): boolean {
  return context.reactNativeNamespaces.has(name) || (context.importsByLocalName.get(name) ?? [])
    .some(({ specifier, exportedName }) => specifier === 'react-native' && exportedName === 'default');
}

/**
 * 이름 판정이 모듈 객체로 아는 이름이다 — 네임스페이스 import, react-native 기본 import, `require()`로 시작하는 초기값·
 * `require()` 원천 구조 분해, import 변환 선언의 이름이다. 모듈 객체 출처 표는 이 이름의 선언만 넣는다(다른 이름은 이름
 * 판정이 먼저 걸러 위치를 묻지 않는다).
 */
function moduleObjectNames(context: ScanContext): Set<string> {
  const names = new Set([
    ...context.namespaceImports.keys(), ...context.requireSpecifiers.keys(), ...context.requireModules.keys(),
    ...context.interopDefaultModules.keys(),
  ]);
  for (const name of context.importsByLocalName.keys()) if (importedReactNativeNamespace(context, name)) names.add(name);
  return names;
}

/**
 * 수집 기록 중 모듈 객체 이름(moduleObjectNames)의 선언·재대입을 수집 순서대로 새 표에 넣고 동결한다. 수집 중에는 어느
 * 이름이 모듈 객체 이름인지 몰라(뒤에 오는 import·`require()`) 기록만 남겼다. 동결할 때 재대입을 모든 선언을 본 해석으로
 * 다시 반영하는 것은 `scopes`와 같다.
 */
function moduleObjectTable(context: ScanContext): ScopedBindingTable {
  const table = new ScopedBindingTable(true);
  for (const name of moduleObjectNames(context)) {
    for (const event of context.bindingEvents.get(name) ?? []) {
      if (event.kind === 'declare') {
        const { literal, ...withoutModule } = event.input;
        const replaced = literal !== undefined && event.requireAt !== undefined && requireRedeclared(context, event.requireAt);
        table.declare(replaced ? withoutModule : event.input);
      }
      else table.invalidate(name, event.index, event.floor, event.certainFloor);
    }
  }
  table.freeze();
  return table;
}

/**
 * 위치 `index`의 이름을 모듈 객체 출처 표로 해석한다(`resolveLocal`과 같은 매개변수 규칙). 그 위치를 차지한 선언이 모듈 객체를
 * 담았으면 그 출처, 이 파일의 어떤 선언도 차지하지 않았으면 OUTER_BINDING이다. 모듈 객체가 아닌 선언·매개변수가 차지했거나,
 * 재대입됐거나, 블록 밖 `var`·넓게 잡힌 선언처럼 어느 선언인지 정하지 못하면 undefined다 — 호출자는 모듈 객체로 읽지 않는다.
 */
function moduleObjectAt(
  context: ScanContext,
  table: ScopedBindingTable,
  name: string,
  index: number,
): ModuleObjectResolution {
  const resolution = resolveIn(context, table, name, index);
  if (!resolution.claimed) return OUTER_BINDING;
  // 매개변수·정하지 못한 위치(`hidesOuter` 포함)의 해석에는 문자열 값이 없다 — 넓게 잡힌 for 머리 선언의 문장 본문은 import일
  // 수도 루프 변수일 수도 있다.
  return resolution.literal === undefined ? undefined : parseModuleObjectLiteral(resolution.literal);
}

/**
 * 네임스페이스 import(`import * as NAME from 'spec'`·`import X, * as NAME from 'spec'`)의 이름 → specifier다.
 * 이 형태는 import 목록에 기록되지 않아 토큰으로 찾는다.
 */
function namespaceImportSpecifiers(tokens: readonly JsToken[]): Map<string, string> {
  const specifiers = new Map<string, string>();
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index]!.text !== 'import' || ['.', '?.'].includes(tokens[index - 1]?.text ?? '')) continue;
    const name = namespaceImportName(tokens, index);
    if (name === undefined) continue;
    // 이름 뒤는 `from 'spec'`이어야 한다 — 이름 위치는 namespaceImportName이 고정 위치에서 찾았다.
    const nameIndex = tokens[index + 1]?.text === '*' ? index + 3 : index + 5;
    const specifier = tokens[nameIndex + 2];
    if (tokens[nameIndex + 1]?.text === 'from' && specifier?.kind === 'string' && specifier.value !== undefined) {
      specifiers.set(name, specifier.value);
    }
  }
  return specifiers;
}

/** 토큰 열마다 한 번 만든 import 절 종결 표다(위치 → 그 위치부터 처음 만나는 문자열·절 밖 토큰). */
const importStopTables = new WeakMap<readonly JsToken[], Int32Array>();

/**
 * `import` 토큰(위치 `start`)이 정적 import 문이면 그 문의 마지막 토큰(specifier 문자열, `import X =
 * require('spec')`의 `)`) 위치를, 아니면 undefined를 돌려준다.
 *
 * 절에는 이름·키워드와 `{`·`}`·`,`·`*`만 올 수 있다. 문자열 전에 다른 토큰을 만나면 import 문이 아니다 —
 * `import.meta`·동적 `import(…)`·객체 키 `{ import: X }`·JSX 낱말을 문자열이 나올 때까지 import 문으로 읽으면
 * 그 사이 코드(NativeModules 접근 등)가 바인딩·사실 수집에서 빠졌다. 종결 위치는 뒤에서 한 번 계산한 표로
 * 찾아, import 낱말이 많은 입력에서도 문마다 다시 훑지 않는다.
 */
export function importStatementEnd(tokens: readonly JsToken[], start: number): number | undefined {
  if (tokens[start]?.text !== 'import' || ['.', '?.'].includes(tokens[start - 1]?.text ?? '') ||
    ['(', '.', ':'].includes(tokens[start + 1]?.text ?? '')) {
    return undefined;
  }
  if (tokens[start + 2]?.text === '=') {
    return readRequireSpecifier(tokens, start + 3) === undefined ? undefined : start + 6;
  }
  let table = importStopTables.get(tokens);
  if (table === undefined) {
    table = new Int32Array(tokens.length + 1).fill(-1);
    for (let index = tokens.length - 1; index >= 0; index--) {
      const token = tokens[index]!;
      const name = token.kind === 'identifier' || token.kind === 'keyword' || ['{', '}', ',', '*'].includes(token.text);
      table[index] = name && token.kind !== 'string' ? table[index + 1]! : index;
    }
    importStopTables.set(tokens, table);
  }
  const stop = table[start + 1] ?? -1;
  return stop !== -1 && tokens[stop]!.kind === 'string' ? stop : undefined;
}

/** 정적 `import … from '…'` 문(동적 `import(…)` 제외)과 재수출 절(`export { … } from`·`export * from`)이 차지한 토큰 위치다. */
function importStatementPositions(tokens: readonly JsToken[]): Set<number> {
  const positions = new Set<number>();
  for (let index = 0; index < tokens.length; index++) {
    if (['.', '?.'].includes(tokens[index - 1]?.text ?? '')) continue;
    let end: number | undefined;
    if (tokens[index]?.text === 'import') {
      end = importStatementEnd(tokens, index);
    } else if (tokens[index]?.text === 'export') {
      end = reexportClauseEnd(tokens, index);
    }
    if (end === undefined) continue;
    for (let cursor = index; cursor <= end; cursor++) positions.add(cursor);
    index = end;
  }
  return positions;
}

/**
 * `export { … } [from 'spec']`·`export * [as ns] from 'spec'` 절의 마지막 토큰 위치다. 그 밖의 export면 undefined다.
 *
 * 재수출 절의 이름(`export { NativeModules } from 'react-native'`)은 값 사용이 아니다. 세미콜론 없는
 * `export { a }` 뒤의 코드를 먹지 않도록 `{`의 짝과 `from` 문자열까지만 본다.
 */
function reexportClauseEnd(tokens: readonly JsToken[], index: number): number | undefined {
  const next = tokens[index + 1];
  if (next?.text === '{') {
    const close = findMatching(tokens, index + 1, '{', '}');
    if (close === undefined) return undefined;
    return tokens[close + 1]?.text === 'from' && tokens[close + 2]?.kind === 'string' ? close + 2 : close;
  }
  if (next?.text !== '*') return undefined;
  let end = index + 2;
  while (end < tokens.length && tokens[end]?.kind !== 'string' && tokens[end]?.text !== ';') end++;
  return end;
}

/** 선언 구조 분해 패턴이 감싸는 이름을 찾을 때 거슬러 오르는 토큰 수 상한이다. 긴 입력에서 이차 시간을 막는다. */
const MAX_PATTERN_LOOKBEHIND = 256;

/**
 * 토큰이 `const|let|var { … }` 선언 구조 분해 패턴 안의 이름인지 본다(`const { NativeModules } = require(…)`).
 *
 * 객체 리터럴의 단축 속성(`pass({ NativeModules })`)은 값 사용이라 선언 키워드가 앞에 없으면 패턴이 아니다.
 */
function isPatternDeclarator(tokens: readonly JsToken[], index: number): boolean {
  let depth = 0;
  for (let cursor = index - 1; cursor >= 0 && index - cursor <= MAX_PATTERN_LOOKBEHIND; cursor--) {
    const text = tokens[cursor]!.text;
    if (text === '}') depth++;
    else if (text === '{') {
      if (depth === 0) return ['const', 'let', 'var'].includes(tokens[cursor - 1]?.text ?? '');
      depth--;
    } else if (depth === 0 && [';', '(', ')', '=', '=>'].includes(text)) return false;
  }
  return false;
}

/** 속성 자리(`OBJ.NAME`)에서 읽는 브리지 API 이름이다. */
const propertyApiNames = new Set([
  'NativeModules', 'TurboModuleRegistry', ...moduleImportCalls, ...componentRequireCalls,
]);

/**
 * 속성 자리(`OBJ.NAME`)의 브리지 API 이름을 읽는다.
 *
 * OBJ가 그 API를 내보내는 모듈 객체일 때만 API로 읽는다 — Expo 조회 API(`requireNativeModule` 계열·
 * `requireNativeViewManager`)는 Expo 패키지, 나머지(`NativeModules`·`TurboModuleRegistry`·코어 컴포넌트 API)는
 * react-native. 그 밖의 객체(출처 모름·다른 모듈·매개변수)의 같은 이름은 API로 단정하지 않고 사실 없이 센다.
 */
function collectPropertyApi(context: ScanContext, index: number): number {
  const { tokens } = context;
  const name = tokens[index]!.text;
  const specifier = propertyBaseSpecifier(context, index);
  const traced = specifier !== undefined &&
    (expoApiCalls.has(name) ? expoSpecifierPattern.test(specifier) : specifier === 'react-native');
  // 속성 자리(`.` 뒤)는 선언·패턴·키 이름이 될 수 없다 — 이름 자리는 대입·증감 대상뿐이다.
  const after = tokens[index + 1]?.text ?? '';
  const valueUse = !assignmentOperators.has(after) && !['++', '--'].includes(after) &&
    !isPrefixUpdate(tokens, index - 3);
  if (!traced) {
    if (valueUse) context.counts.untracedApiAccesses++;
    return index;
  }
  if (name === 'NativeModules') return collectNativeModulesAccess(context, index);
  if (name === 'TurboModuleRegistry') {
    const next = collectRegistryCall(context, index);
    if (next === index && valueUse) noteModuleValue(context, index, index);
    return next;
  }
  const kind = moduleImportCalls.has(name) ? 'module-import' : 'component-require';
  if (!boundaryCallOpens(context, index)) {
    if (kind === 'module-import' && valueUse) noteModuleValue(context, index, index);
    return index;
  }
  return collectBoundaryCall(context, index, kind, name, true);
}

/**
 * 속성 자리 토큰 앞 객체가 가리키는 모듈의 specifier다. 객체가 식별자 하나(react-native 모듈 객체, 네임스페이스
 * import, `const X = require('spec')`, 네임스페이스 import 변환), 기본 import 변환 결과의 `X.default`, 인라인
 * `require('spec')`일 때만 알고, 그 밖(더 긴 체인, 다른 호출의 결과, 매개변수가 가린 이름)은 undefined다. 식별자는
 * 이름 판정과 그 위치를 차지한 선언(없으면 import)의 판정이 같은 모듈일 때만 안다(isReactNativeNamespace와 같은 규칙).
 */
function propertyBaseSpecifier(context: ScanContext, index: number): string | undefined {
  const { tokens } = context;
  // 속성 자리 API는 수집이 끝난 뒤(두 번째 순회)에만 읽는다 — 모듈 객체 출처 표가 있다.
  const table = context.moduleObjectScopes!;
  const base = tokens[index - 2];
  const requireIsLocal = declaredLocallyAt(context, 'require', index) || loaderReplaced(context);
  if (base?.text === ')') {
    const open = openingOf(tokens, index - 2);
    const callee = open === undefined ? undefined : open - 1;
    if (callee === undefined || tokens[callee]?.kind !== 'identifier' || tokens[callee]!.text !== 'require' ||
      ['.', '?.'].includes(tokens[callee - 1]?.text ?? '') || requireIsLocal ||
      isShadowed(context, 'require', callee)) {
      return undefined;
    }
    return readRequireSpecifier(tokens, callee);
  }
  // `X.default.NAME` — X가 기본 import 변환 결과면 `X.default`는 그 모듈의 기본 export다. 기본 export가 모듈 객체인
  // 것은 react-native뿐이다(`import RN from 'react-native'`와 같은 규칙). ESM으로 빌드된 패키지(expo-modules-core 등)는
  // `.default`가 실제 기본 export라 그 아래 이름을 API로 읽지 않는다 — `import Core from '…'`처럼 출처 모름으로 센다.
  if (base?.text === 'default' && ['.', '?.'].includes(tokens[index - 3]?.text ?? '')) {
    const object = tokens[index - 4];
    if (object?.kind !== 'identifier' || ['.', '?.'].includes(tokens[index - 5]?.text ?? '') ||
      isShadowed(context, object.text, index - 4) || requireIsLocal) {
      return undefined;
    }
    if (context.interopDefaultModules.get(object.text) !== 'react-native') return undefined;
    const at = moduleObjectAt(context, table, object.text, index - 4);
    return at !== OUTER_BINDING && at?.interopDefault === 'react-native' ? 'react-native' : undefined;
  }
  if (base?.kind !== 'identifier' || ['.', '?.'].includes(tokens[index - 3]?.text ?? '') ||
    isShadowed(context, base.text, index - 2)) {
    return undefined;
  }
  // 이름 판정이 react-native 모듈 객체면 그 위치도 그래야 한다 — 위치가 아니라고 다른 모듈(`requireModules`)로 넘어가지 않는다
  // (결과가 이름 판정의 부분집합으로 남는다).
  if (reactNativeNamespaceName(context, base.text)) {
    return isReactNativeNamespace(context, base.text, index - 2) ? 'react-native' : undefined;
  }
  const byName = context.namespaceImports.get(base.text) ??
    (requireIsLocal ? undefined : context.requireModules.get(base.text));
  if (byName === undefined) return undefined;
  // 위치의 모듈은 선언이 차지하지 않았으면 네임스페이스 import, 차지했으면 그 선언의 모듈 객체다(로컬 `require`면 모른다).
  const at = moduleObjectAt(context, table, base.text, index - 2);
  const atPosition = at === OUTER_BINDING ? context.namespaceImports.get(base.text) : requireIsLocal ? undefined : at?.module;
  return atPosition === byName ? byName : undefined;
}

/**
 * `NativeModules.N` 멤버 접근과 뒤따르는 메서드 호출을 처리한다.
 * 레지스트리 자체가 값으로 쓰이는 베어 `NativeModules`는 어느 모듈인지
 * 알 수 없어 원문을 실은 동적 사실로 남긴다.
 */
function collectNativeModulesAccess(
  context: ScanContext,
  start: number,
): number {
  const { tokens } = context;
  const member = tokens[start + 1];
  if (context.overwritten.registry) {
    // 파일이 레지스트리를 대역으로 바꿨다 — 이 접근이 바꾸기 전인지 뒤인지 몰라 모듈로 읽지 않고 센다.
    context.counts.escapedModuleReferences++;
    return start;
  }
  if (member?.text === '.' || member?.text === '?.') {
    const name = tokens[start + 2];
    if (name?.kind !== 'identifier' && name?.kind !== 'keyword') {
      // `NativeModules?.['X']`처럼 읽지 않는 접근도 레지스트리의 모듈을 꺼낸다 — 사실 없이 추적을 벗어난다.
      noteModuleValue(context, start, start);
      return start;
    }
    if (context.overwritten.entries.has(name.text)) {
      context.counts.escapedModuleReferences++;
      return start + 2;
    }
    context.facts.push({
      kind: 'module-import',
      channel: name.text,
      dynamic: false,
      token: name,
    });
    noteModuleValue(context, start, start + 2);
    return collectChainedCall(context, { name: name.text }, start + 2)
      ?? start + 2;
  }
  if (member?.text === '[') {
    const arg = readArgument(context, start + 2, 'element');
    if (arg === undefined) return start;
    const bound: BoundName = arg.value === undefined
      ? { dynamicExpression: arg.expression }
      : { name: arg.value };
    const dynamic = arg.value === undefined;
    if (registryEntryOverwritten(context, bound)) {
      context.counts.escapedModuleReferences++;
      return start + 1;
    }
    if (dynamic) context.counts.dynamicModuleNames++;
    context.facts.push({
      kind: 'module-import',
      channel: boundChannel(bound),
      dynamic,
      token: member,
    });
    const close = findMatching(tokens, start + 1, '[', ']');
    if (close === undefined) {
      // 식의 끝을 찾지 못하면 쓰임을 판정할 수 없다 — 추적한다고 단정하지 않는다.
      context.counts.escapedModuleReferences++;
      return start + 1;
    }
    noteModuleValue(context, start, close);
    const next = collectChainedCall(context, bound, close) ?? close;
    // 키가 식이면 그 안의 호출(`NativeModules[C.name()]`)도 읽게 `[`까지만 지난다.
    return dynamic ? start + 1 : next;
  }
  // 앞 토큰이 `.`·키워드면 큰 식의 일부다 — 베어 접근만 세어 중복을 피한다.
  const previous = tokens[start - 1];
  // `const { A } = NativeModules`의 레지스트리는 구조 분해 원천이다 —
  // 각 이름이 이미 module-import를 냈으므로 베어 사실을 추가하지 않는다.
  const destructured = previous?.text === '=' &&
    tokens[start - 2]?.text === '}';
  if (previous !== undefined && previous.text !== '.' &&
    previous.text !== '?.' && !destructured) {
    context.facts.push({
      kind: 'module-import',
      channel: 'NativeModules',
      dynamic: true,
      token: tokens[start]!,
    });
    context.counts.dynamicModuleNames++;
  } else if (!context.destructuredRegistrySources.has(start)) {
    // 동적 사실로 세지 않은 레지스트리 값(`RN.NativeModules`, 이름별 바인딩을 만들지 못한 구조 분해 원천)은
    // 스캔이 따라가지 않는 곳으로 넘어간다. 동적 사실로 센 베어 접근은 dynamic-module-names가 이미 센다.
    noteModuleValue(context, start, start);
  }
  return start;
}

/** `TurboModuleRegistry.get*('N')` 호출과 뒤따르는 메서드 호출을 처리한다. */
function collectRegistryCall(context: ScanContext, start: number): number {
  const { tokens } = context;
  if (tokens[start + 1]?.text !== '.') return start;
  const method = tokens[start + 2];
  if (method === undefined || !turboRegistryMethods.has(method.text)) {
    return start;
  }
  // skipTypeArguments는 닫는 `>`의 위치를 주므로 `(`는 그 다음 토큰이다.
  let open = start + 3;
  if (tokens[open]?.text === '<') {
    const closeAngle = typeArgumentsEnd(tokens, open);
    if (closeAngle === undefined) return start;
    open = closeAngle + 1;
  }
  if (tokens[open]?.text !== '(') return start;
  const arg = readArgument(context, open + 1);
  if (arg === undefined) return start;
  const dynamic = arg.value === undefined;
  if (dynamic) context.counts.dynamicModuleNames++;
  const bound: BoundName = dynamic
    ? { dynamicExpression: arg.expression }
    : { name: arg.value! };
  context.facts.push({
    kind: 'module-import',
    channel: boundChannel(bound),
    ...(optionalRegistryMethods.has(method.text) ? { optional: true } : {}),
    dynamic,
    token: method,
  });
  const close = findMatching(tokens, open, '(', ')');
  if (close === undefined) {
    context.counts.escapedModuleReferences++;
    return open;
  }
  noteModuleValue(context, start, close);
  const next = collectChainedCall(context, bound, close) ?? close;
  // 인자가 식이면 그 안의 호출도 읽게 `(`까지만 지난다.
  return dynamic ? open : next;
}

/**
 * 식별자가 `import { api as local }`로 들어온 경계 API 별칭이면 원본 export
 * 이름을 돌려준다 — 별칭 호출의 mechanism은 원본 이름 기준으로 판정한다.
 */
function boundaryAliasOf(
  context: ScanContext,
  localName: string,
): string | undefined {
  for (const entry of context.importsByLocalName.get(localName) ?? []) {
    if (moduleImportCalls.has(entry.exportedName) ||
      componentRequireCalls.has(entry.exportedName)) {
      return entry.exportedName;
    }
  }
  return undefined;
}

/** 식별자 뒤가 호출(`(` 또는 타입 인수 뒤 `(`)인지 본다. */
function boundaryCallOpens(context: ScanContext, start: number): boolean {
  const { tokens } = context;
  let open = start + 1;
  if (tokens[open]?.text === '<') {
    const close = typeArgumentsEnd(tokens, open);
    if (close === undefined) return false;
    open = close + 1;
  }
  return tokens[open]?.text === '(';
}

/** `requireNativeModule('N')` 등 단독 호출의 경계 사실과 메서드 호출을 처리한다. */
function collectBoundaryCall(
  context: ScanContext,
  start: number,
  kind: 'module-import' | 'component-require',
  apiName: string,
  viaModuleObject = false,
): number {
  const { tokens } = context;
  let open = start + 1;
  if (tokens[open]?.text === '<') {
    const closeAngle = typeArgumentsEnd(tokens, open);
    if (closeAngle === undefined) return start;
    open = closeAngle + 1;
  }
  if (tokens[open]?.text !== '(') return start;
  const arg = readArgument(context, open + 1);
  if (arg === undefined) return start;
  const dynamic = arg.value === undefined;
  if (dynamic) {
    if (kind === 'module-import') context.counts.dynamicModuleNames++;
    else context.counts.dynamicComponentNames++;
  }
  const bound: BoundName = dynamic
    ? { dynamicExpression: arg.expression }
    : { name: arg.value! };
  // 그 API를 내보내는 모듈 객체를 거친 호출(`Core.requireNativeModule`)은 해석 경로가 객체로 정해진다.
  const mechanism = viaModuleObject
    ? (expoApiCalls.has(apiName) ? 'expo' : undefined)
    : mechanismOf(context, apiName, tokens[start]!.text, start);
  context.facts.push({
    kind,
    channel: boundChannel(bound),
    ...(mechanism === undefined ? {} : { mechanism }),
    ...(optionalModuleCalls.has(apiName) ? { optional: true } : {}),
    dynamic,
    token: tokens[start]!,
  });
  // 인자가 식이면 그 안의 호출(`requireNativeModule(C.name())`)도 읽게 `(`까지만 지난다.
  if (kind !== 'module-import') return dynamic ? open : arg.endIndex;
  const close = findMatching(tokens, open, '(', ')');
  if (close === undefined) {
    context.counts.escapedModuleReferences++;
    return open;
  }
  noteModuleValue(context, start, close);
  const next = collectChainedCall(context, bound, close) ?? close;
  return dynamic ? open : next;
}

/**
 * 단독 호출의 해석 경로(mechanism)를 정한다.
 *
 * `requireNativeModule`·`requireOptionalNativeModule`·`requireNativeViewManager`는
 * Expo SDK에만 있는 공개 API다 — Expo 패키지 import·CJS `require`로
 * 확인되거나 어떤 가져오기·로컬 선언도 없이 호출되면 `expo`로 표시한다.
 * 같은 이름이 로컬에 선언됐거나(같은 파일 래퍼·쉼) Expo가 아닌 specifier에서
 * 가져온 동명 래퍼면 어느 경로로 해석되는지 알 수 없어 mechanism을 생략해
 * 추측하지 않는다 — 틀린 `expo` 표시는 조인을 끊거나 거짓 매치를 만든다.
 */
function mechanismOf(
  context: ScanContext,
  apiName: string,
  localName: string,
  start: number,
): 'expo' | undefined {
  if (!expoApiCalls.has(apiName)) return undefined;
  // 같은 이름의 매개변수가 가리는 구간에서는 import·require·선언 해석이
  // 이 호출에 적용되지 않는다 — mechanism을 생략해 추측하지 않는다.
  if (isShadowed(context, localName, start)) return undefined;
  const specifiers = (context.importsByLocalName.get(localName) ?? [])
    .map((entry) => entry.specifier);
  if (specifiers.length > 0) {
    return specifiers.some((specifier) => expoSpecifierPattern.test(specifier))
      ? 'expo'
      : undefined;
  }
  const required = context.requireSpecifiers.get(localName);
  if (required !== undefined) {
    const evidence = context.requireEvidence.get(localName)!;
    if (!evidence.proven || requireRedeclared(context, evidence.requireAt)) return undefined;
    return expoSpecifierPattern.test(required) ? 'expo' : undefined;
  }
  if (declaredLocallyAt(context, localName, start)) return undefined;
  return 'expo';
}

/**
 * `<moduleExpr>.method(...)` 연속 호출을 method-invoke 사실로 기록한다.
 * 베이스는 이미 확정된 모듈 식이라 식별자 해석을 거치지 않는다.
 */
function collectChainedCall(
  context: ScanContext,
  bound: BoundName,
  endIndex: number,
): number | undefined {
  const { tokens } = context;
  const dot = tokens[endIndex + 1];
  if (dot?.text !== '.' && dot?.text !== '?.') return undefined;
  const method = tokens[endIndex + 2];
  if (method === undefined) return endIndex;
  if (method.kind === 'identifier' || method.kind === 'keyword') {
    // `NativeModules.N.m` 참조만 있고 호출이 없으면 사실이 아니다.
    return isCallAt(tokens, endIndex + 3) && !isPrivateName(method)
      ? recordDirectMethodCall(context, bound, method, false, endIndex + 3)
      : endIndex + 2;
  }
  if (method.text === '[') {
    const arg = readArgument(context, endIndex + 3, 'element');
    if (arg === undefined) return endIndex + 2;
    const bracketClose = findMatching(tokens, endIndex + 2, '[', ']');
    if (bracketClose === undefined || !isCallAt(tokens, bracketClose + 1)) {
      return endIndex + 2;
    }
    const dynamicMethod = arg.value === undefined;
    if (dynamicMethod) context.counts.dynamicMethodNames++;
    const next = recordDirectMethodCall(
      context,
      bound,
      method,
      dynamicMethod,
      bracketClose + 1,
      dynamicMethod ? arg.expression : arg.value!,
    );
    // 키 식 안의 호출도 읽게 `[`까지만 지난다.
    return dynamicMethod ? endIndex + 2 : next;
  }
  return endIndex;
}

/** 확정된 모듈 식 위의 메서드 호출을 사실로 기록한다. */
function recordDirectMethodCall(
  context: ScanContext,
  bound: BoundName,
  token: JsToken,
  dynamicMethod: boolean,
  callIndex: number,
  methodText?: string,
): number {
  const name = 'name' in bound ? bound.name : bound.dynamicExpression;
  const dynamic = !('name' in bound);
  if (!dynamicMethod && methodOverwritten(context, bound, methodText ?? token.text)) {
    context.counts.escapedModuleReferences++;
    return callIndex;
  }
  context.facts.push({
    kind: 'method-invoke',
    channel: name,
    method: methodText ?? token.text,
    dynamic: dynamic || dynamicMethod,
    token,
  });
  return callIndex;
}

/**
 * 바인딩 식별자의 `M.foo()`·`M[expr]()` 멤버 호출을 후보로 기록한다.
 * 로컬 바인딩이나 import 바인딩이 없는 식별자는 모듈 근거가 없어 건너뛴다. 속성 자리(`obj.M`)의
 * 이름은 바인딩 M이 아니다.
 *
 * `.` 뒤의 멤버 이름은 건너뛰지 않고 다음 순회가 읽게 한다 — 건너뛰면 `a.b.c` 체인의 이름이 링크 수의 홀짝에
 * 따라 읽히거나 빠져, 속성 자리의 브리지 API 판정이 체인 길이에 좌우된다.
 */
function collectBoundMemberCall(context: ScanContext, start: number): number {
  const { tokens } = context;
  const token = tokens[start]!;
  // 그 위치에서 이름을 차지한 선언이 있으면 그 선언의 모듈 값만 쓴다(모듈이 아니면 import도 가려진다). 넓게 잡힌
  // 선언 너머라 import일 수도 있는 위치의 호출은 불확실로 표시해 문서 단계가 귀속하지 않고 센다.
  const resolution = ['.', '?.'].includes(tokens[start - 1]?.text ?? '')
    ? undefined
    : resolveLocal(context, token.text, start);
  const binding = resolution?.claimed === true ? resolution.value : undefined;
  const uncertain = resolution?.claimed === true && resolution.hidesOuter === true;
  const bound = binding !== undefined ||
    ((resolution?.claimed === false || uncertain) && context.importsByLocalName.has(token.text));
  /**
   * 호출 하나를 기록한다. 파일이 그 메서드를 다른 값으로 바꿨으면 네이티브 호출로 귀속하지 않고 센다. import한 이름을 거친
   * 변경은 어느 모듈인지 알아야 하므로 문서 단계가 반영한다.
   */
  const record = (method: string, dynamicMethod: boolean, at: JsToken): void => {
    if (binding !== undefined && !dynamicMethod && methodOverwritten(context, binding, method)) {
      context.counts.escapedModuleReferences++;
      return;
    }
    if (dynamicMethod) context.counts.dynamicMethodNames++;
    context.memberCalls.push({ ident: token.text, ...(binding !== undefined ? { binding } : uncertain ? { uncertain: true as const } : {}),
      method, dynamicMethod, token: at });
  };
  const accessor = tokens[start + 1];
  // `M[expr]()` — 대괄호 접근은 식별자 바로 뒤에 온다.
  if (accessor?.text === '[') {
    const bracketClose = bound ? findMatching(tokens, start + 1, '[', ']') : undefined;
    const arg = bracketClose !== undefined && isCallAt(tokens, bracketClose + 1) ? readArgument(context, start + 2, 'element') : undefined;
    if (arg !== undefined) record(arg.value ?? arg.expression, arg.value === undefined, accessor);
    // 키 식 안의 호출(`cache[C.run()]`)도 읽게 `[`까지만 지난다.
    return start + 1;
  }
  // accessor는 `.`·`?.` — 뒤는 메서드 식별자 또는 `M?.[expr]`의 `[`다.
  const method = tokens[start + 2];
  if (method === undefined) return start;
  if (method.kind === 'identifier' || method.kind === 'keyword') {
    // 브리지 API 이름 멤버(`RN.requireNativeComponent(…)`)는 속성 자리 판정이 사실로 읽거나 출처 모름으로 센다 —
    // 패키지 멤버 호출 후보로 또 남기면 같은 호출을 두 한계에 겹쳐 센다.
    if (bound && isCallAt(tokens, start + 3) && !propertyApiNames.has(method.text) && !isPrivateName(method)) {
      record(method.text, false, method);
    }
    return start + 1;
  }
  if (method.text === '[') {
    const bracketClose = bound ? findMatching(tokens, start + 2, '[', ']') : undefined;
    const arg = bracketClose !== undefined && isCallAt(tokens, bracketClose + 1) ? readArgument(context, start + 3, 'element') : undefined;
    if (arg !== undefined) record(arg.value ?? arg.expression, arg.value === undefined, method);
    return start + 2;
  }
  return start;
}

/** `(` 또는 `<T>(`로 시작하는 호출인지 확인한다. */
function isCallAt(tokens: readonly JsToken[], start: number): boolean {
  const token = tokens[start];
  if (token?.text === '(') return true;
  if (token?.text !== '<') return false;
  const close = typeArgumentsEnd(tokens, start);
  return close !== undefined && tokens[close + 1]?.text === '(';
}

/** BoundName을 사실의 channel 문자열로 바꾼다. */
function boundChannel(bound: BoundName): string {
  return 'name' in bound ? bound.name : bound.dynamicExpression;
}

/**
 * 매개변수가 파일 전역 바인딩을 가리는 본문 구간을 모은다.
 *
 * 인식하는 형태는 `function f(M) {…}`·`function f<T>(M: T): R {…}`·`f(M) {…}`(메서드 약칭, 반환 타입 주석
 * 포함)·`(M) => {…}`·`(M): R => {…}`·`M => {…}`다. 함수 머리인지 정하지 못한 목록 — 호출 뒤 다음 줄 블록일 수 있는
 * `name(M)` 줄바꿈 `{`, 삼항 `?` 바로 뒤의 `(M): T => {` — 은 정하지 못한 가림으로 표시한다(resolveLocal이 그 가림이
 * 없을 때의 해석이 모듈에 닿으면 센다). `case …(…):`·삼항 갈래의 호출 `wrap(M) : e => {`는 매개변수 목록이 아니다.
 * 본문이 `{`로 시작하지 않는 화살표(`M => M.x()`)는 끝을 알 수 없어 건너뛴다.
 */
function collectParamShadows(tokens: readonly JsToken[]): ParamShadow[] {
  const shadows: ParamShadow[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    // `M => {…}` 단일 매개변수 화살표다. 반환 타입 주석의 이름(`(x): T => {`의 T)은 매개변수가 아니다. 본문은 건너뛰지
    // 않는다 — 본문 안 함수의 매개변수도 가린다.
    if ((token.kind === 'identifier' || token.kind === 'keyword') &&
      tokens[index + 1]?.text === '=>' && tokens[index + 2]?.text === '{') {
      const role = arrowNameRole(tokens, index);
      const close = role === 'type' ? undefined : findMatching(tokens, index + 2, '{', '}');
      if (close !== undefined) {
        // 매개변수 자신의 위치부터 가린다 — 그 이름 토큰은 바깥 바인딩의 값 사용이 아니다.
        shadows.push({
          from: index,
          to: close + 1,
          names: new Set([token.text]),
          ...(role === 'ambiguous' ? { uncertain: true as const } : {}),
        });
      }
      continue;
    }
    // 이름 있는 클래스(`const C = class M { run() { M.go(); } }`)의 이름은 그 본문 안에서 클래스 자신이다. 잠정 가림으로
    // 둔다 — 클래스 본문은 함수 본문이 아니라, 메서드(잠정) 안 `var`가 본문 밖까지 끌어올려져 이 가림과 엇갈린다(그 `var`가
    // 이길 수도 있다). 바깥 모듈에 닿을 수 있는 쓰임은 센다.
    if (token.kind === 'keyword' && token.text === 'class' && !['.', '?.'].includes(tokens[index - 1]?.text ?? '')) {
      const body = classBody(tokens, index);
      if (body !== undefined) {
        shadows.push({ from: body.open, to: body.close + 1, names: new Set([tokens[index + 1]!.text]), uncertain: true });
      }
      continue;
    }
    if (token.text !== '(') continue;
    const close = findMatching(tokens, index, '(', ')');
    if (close === undefined) continue;
    // 본문은 `)` 바로 뒤, 화살표 뒤, 또는 반환 타입 주석(`): T {`·`): T => {`) 뒤의 `{`다.
    const after = bodyAfterParameters(tokens, close);
    if (after === undefined) continue;
    // 화살표, `function f(…)`·`function (…)`·`function f<T>(…)`, 메서드 약칭 `f(M) {…}`(이름·키워드·계산 키·
    // 문자열 키 뒤)의 매개변수 목록이다. `if (M) {…}` 같은 제어문 조건절은 매개변수가 아니다.
    const kind = after.arrow
      ? arrowParameterKind(tokens, index, after.returnType)
      : parameterListKind(tokens, index, close, after.body, after.returnType);
    if (kind === 'none' || kind === 'block') continue;
    const bodyClose = findMatching(tokens, after.body, '{', '}');
    if (bodyClose === undefined) continue;
    const names = parameterBindingNames(tokens, index, close);
    // 이름 있는 함수식(`const x = function M() { M.go(); }`)의 이름은 그 본문 안에서 함수 자신이다.
    const own = ownFunctionName(tokens, index);
    if (own !== undefined) names.add(own);
    // 매개변수 목록부터 가린다 — 매개변수 이름 토큰과 뒤 매개변수의 기본값 식은 바깥 바인딩을 보지 않는다.
    shadows.push({ from: index, to: bodyClose + 1, names, ...(kind === 'ambiguous' ? { uncertain: true as const } : {}) });
    index = close;
  }
  return shadows;
}

/** 화살표 함수 식이 시작될 수 있는 자리의 앞 토큰이다(대입식이 오는 자리). 단항·이항 연산자 뒤에는 오지 않는다. */
const arrowHeadPredecessors = new Set(['(', ',', ':', '=>', '{', '}', '[', ';', ...assignmentOperatorTexts()]);

/** 화살표 함수 식 앞에 올 수 있는 키워드다. */
const arrowHeadKeywords = new Set(['return', 'yield', 'throw', 'default', 'async', 'else', 'do']);

/** 매개변수 목록(`open`)이 `function NAME(`·`function* NAME<T>(` 머리면 그 이름이다. */
function ownFunctionName(tokens: readonly JsToken[], open: number): string | undefined {
  let name = open - 1;
  if (/^>+$/.test(tokens[name]?.text ?? '')) {
    const typeOpen = typeParametersOpen(tokens, name);
    if (typeOpen === undefined) return undefined;
    name = typeOpen - 1;
  }
  const token = tokens[name];
  if (token === undefined || (token.kind !== 'identifier' && token.kind !== 'keyword') || token.text === 'function') {
    return undefined;
  }
  const keyword = tokens[name - 1]?.text === '*' ? name - 2 : name - 1;
  return tokens[keyword]?.text === 'function' ? token.text : undefined;
}

/**
 * `class NAME …{`(위치 `index`의 `class`)의 본문 괄호다. 이름이 없거나 본문을 찾지 못하면 undefined다. 상속절의 괄호
 * 그룹은 짝으로 건너뛴다.
 */
function classBody(tokens: readonly JsToken[], index: number): { open: number; close: number } | undefined {
  const name = tokens[index + 1];
  if (name?.kind !== 'identifier' || name.text === 'extends' || name.text === 'implements') return undefined;
  for (let cursor = index + 2, steps = 0; cursor < tokens.length && steps < CLAUSE_LOOKBEHIND; cursor++, steps++) {
    const text = tokens[cursor]!.text;
    if (text === '(' || text === '[') {
      cursor = findMatching(tokens, cursor, text, text === '(' ? ')' : ']') ?? tokens.length;
      continue;
    }
    if (text === ';' || text === '}' || text === ')') return undefined;
    if (text === '{') {
      const close = findMatching(tokens, cursor, '{', '}');
      return close === undefined ? undefined : { open: cursor, close };
    }
  }
  return undefined;
}

/**
 * 화살표 앞 괄호(`open`)가 매개변수 목록인지다. 반환 타입 주석이 없으면(`) =>`) 확실하다. 있으면(`(x): T => {`) 괄호
 * (제네릭 화살표는 `<`) 앞 토큰이 화살표 함수 식이 올 수 있는 자리(대입·인자·배열·객체 값·문장 시작·`return` 등)일 때만
 * 확실하다. 그 밖(호출 대상·연산자·`case` 뒤 — `busy ? wrap(x) : e => {…}`, `c ? !(p) : M => {…}`)이면 `(…):`는
 * 삼항·절의 `:` 앞이라 매개변수가 아니고, 삼항의 `?` 바로 뒤이거나 같은 깊이 앞에 짝 없는 `?`·`case`가 있으면
 * (`c ? (x): T => {…} : d`, `a ? b ? c : (x) : M => {…}`) 정하지 않는다.
 */
function arrowParameterKind(tokens: readonly JsToken[], open: number, returnType: boolean): 'function' | 'ambiguous' | 'none' {
  if (!returnType) return 'function';
  // `a ? (f()) : e => {…}`의 괄호는 식을 묶는다.
  if (!isParameterList(tokens, open, findMatching(tokens, open, '(', ')') ?? open)) return 'none';
  let start = open;
  if (/^>+$/.test(tokens[open - 1]?.text ?? '')) start = typeParametersOpen(tokens, open - 1) ?? open;
  const before = tokens[start - 1];
  if (before === undefined) return 'function';
  if (before.text === '?') return 'ambiguous';
  if (!arrowHeadPredecessors.has(before.text) && !(before.kind === 'keyword' && arrowHeadKeywords.has(before.text)) &&
    !closesControlHead(tokens, start - 1)) {
    return 'none';
  }
  // 같은 깊이 앞에 짝 없는 `?`나 `case`가 있으면 `(…):`의 `:`가 삼항·절의 것일 수도 있다(`a ? b ? c : (x) : M => {…}`,
  // `case 1, (x): M => {…}`) — 정하지 않는다.
  return pendingConditional(tokens, start - 1) ? 'ambiguous' : 'function';
}

/**
 * 위치 `from`부터 거슬러 같은 깊이에서 짝 없는 삼항 `?`(`:`보다 많은 `?`)나 `case` 절이 열려 있는지 본다. 괄호 그룹은
 * 짝으로 건너뛰고, 여는 괄호·`;`·문장 키워드(식에 올 수 있는 `function`·`class`·연산자 키워드 제외)에서 멈춘다. 상한을
 * 넘거나 짝을 찾지 못하면 열려 있다고 본다(정하지 않는 쪽).
 */
function pendingConditional(tokens: readonly JsToken[], from: number): boolean {
  let questions = 0;
  let colons = 0;
  // `,` 앞의 `?`·`:`는 앞 피연산자의 것이다 — 그 뒤로는 `case`(`case 1, (x):`)만 찾고 앞 `:`에서 멈춘다. 긴 객체 리터럴·
  // 인자 목록의 화살표가 상한에 닿아 잠정이 되지 않게 한다.
  let afterComma = false;
  for (let cursor = from, steps = 0; cursor >= 0; cursor--, steps++) {
    if (steps > CLAUSE_LOOKBEHIND) return true;
    const token = tokens[cursor]!;
    const text = token.text;
    if (text === ')' || text === ']' || text === '}') {
      const opening = openingOf(tokens, cursor);
      if (opening === undefined) return true;
      cursor = opening;
      continue;
    }
    if (text === '(' || text === '[' || text === '{' || text === ';') break;
    if (text === ',') {
      if (questions > colons) return true;
      afterComma = true;
      continue;
    }
    if (afterComma && (text === '?' || text === ':')) break;
    if (text === '?') questions++;
    else if (text === ':') colons++;
    else if (token.kind === 'keyword' && !['.', '?.'].includes(tokens[cursor - 1]?.text ?? '')) {
      if (text === 'case') return true;
      // 식 안에 올 수 있는 키워드(함수식·클래스식·연산자)는 문장 경계가 아니다.
      if (statementKeywords.has(text) && !['await', 'yield', 'delete', 'function', 'class'].includes(text)) break;
    }
  }
  return questions > colons;
}

/**
 * `NAME => {`의 NAME(위치 `index`)이 단일 매개변수인지 반환 타입 주석의 이름인지다. 앞이 `(…):`이고 그 괄호가 화살표
 * 매개변수 목록이면 반환 타입(`(x): T => {`), 호출·`case` 절이면 삼항·절 뒤의 매개변수(`wrap(x) : e => {`)다.
 */
function arrowNameRole(tokens: readonly JsToken[], index: number): 'parameter' | 'type' | 'ambiguous' {
  if (tokens[index - 1]?.text !== ':' || tokens[index - 2]?.text !== ')') return 'parameter';
  const open = openingOf(tokens, index - 2);
  const kind = open === undefined ? 'none' : arrowParameterKind(tokens, open, true);
  return kind === 'function' ? 'type' : kind === 'ambiguous' ? 'ambiguous' : 'parameter';
}

/**
 * `(` 앞 토큰이 메서드 약칭의 이름(이름·키워드·계산 키 `]`·문자열·숫자 키)인지 본다. 키워드도 메서드 이름이다
 * (`delete(key) {…}`). 제어문 머리 키워드(`catch` 메서드는 parameterListKind가 따로 본다)와 `function`은 제외한다.
 */
function isMethodHead(token: JsToken | undefined): boolean {
  if (token === undefined) return false;
  return token.kind === 'identifier' || token.kind === 'string' || token.kind === 'number' || token.text === ']' ||
    (token.kind === 'keyword' && !controlHeadKeywords.has(token.text) && token.text !== 'function');
}

/** 앞에 오면 그 `{`가 반환 타입 안의 객체 타입 리터럴인 토큰이다. */
const typeLiteralOpeners = new Set([':', '|', '&', '<', ',', '(', '[', '=>', '?', 'extends', 'keyof', 'typeof']);

/**
 * 매개변수 목록의 `)`(위치 `close`) 뒤 함수 본문 `{`의 위치와 화살표·반환 타입 주석 여부다. 반환 타입 주석(`): T {`·
 * `): T => {`)을 건너뛴다 — 타입 안의 객체 타입·함수 타입(`(): () => void {`)은 본문이 아니다. 본문이 없으면
 * undefined다. `(…):`가 절·삼항의 `:`인지는 호출자가 머리로 판정한다.
 */
function bodyAfterParameters(
  tokens: readonly JsToken[],
  close: number,
): { body: number; arrow: boolean; returnType: boolean } | undefined {
  let index = close + 1;
  const returnType = tokens[index]?.text === ':';
  if (returnType) {
    const end = returnTypeEnd(tokens, index + 1);
    if (end === undefined) return undefined;
    index = end;
  }
  const arrow = tokens[index]?.text === '=>';
  if (arrow) index++;
  return tokens[index]?.text === '{' ? { body: index, arrow, returnType } : undefined;
}

/** 타입에 올 수 없는 키워드다 — 반환 타입 주석으로 읽던 구간이 값 식(삼항 갈래의 함수식 등)이면 여기서 멈춘다. */
const valueOnlyKeywords = new Set(['function', 'class', 'return', 'var', 'let', 'const', 'case', 'default']);

/** 완결된 타입 뒤에 오면 타입이 아니라 값 식인 연산자다. Flow의 `%checks`는 타입 뒤에 올 수 있어 `%`는 뺀다. */
const returnTypeStops = new Set(['&&', '||', '??', '?.', ...[...assertionOperators].filter((text) => text !== '%' && text !== '(')]);

/**
 * 반환 타입 주석(시작 위치 `start`) 다음 위치 — 본문 `{` 또는 화살표 `=>` — 다. 괄호·제네릭은 짝까지 건너뛰고, 타입
 * 자리의 `{`(객체 타입)와 타입 안 괄호 뒤의 `=>`(함수 타입)는 타입으로 본다. 문장 끝·완결된 타입 뒤 ASI 줄바꿈·상한에서
 * undefined다. 완결된 타입 뒤의 값 연산자·단언, 조건 타입(`extends`)에 속하지 않는 `?`·`:`도 타입이 아니라 값 식의 것이므로 undefined다.
 */
function returnTypeEnd(tokens: readonly JsToken[], start: number): number | undefined {
  const end = returnTypeSpan(tokens, start);
  // 삼항의 갈래나 `case` 절에서는 `keyof as { a: T }`의 `keyof`도 값의 이름이고 `{`는 본문이 아니다.
  return end !== undefined && tokens[end]!.text === '{' && dividesValues(tokens, start - 1) ? undefined : end;
}

/**
 * 반환 타입(시작 위치 `start`)이 타입 술어(`name is T`, `asserts name is T`)면 `T`의 시작, `asserts name`이면 그 다음 위치다. 이름은 매개변수라
 * `async`·`keyof` 같은 낱말도 접두사가 아니다. 술어가 아니면 `start`다. `async is => z`는 매개변수가 `is`인 화살표다.
 */
function predicateTypeStart(tokens: readonly JsToken[], start: number): number {
  const named = (at: number) => (isBindingIdentifier(tokens[at]) || tokens[at]?.text === 'this' || scriptNames.has(tokens[at]?.text ?? '')) &&
    !breaksBefore(tokens, at + 1);
  const joins = (at: number) => named(at) && tokens[at + 1]?.text === 'is' && tokens[at + 2]?.text !== '=>';
  if (joins(start)) return start + 2;
  if (tokens[start]?.text !== 'asserts' || !named(start)) return start;
  if (joins(start + 1)) return start + 3;
  return named(start + 1) && ['{', '=>'].includes(tokens[start + 2]?.text ?? '') ? start + 2 : start;
}

/** returnTypeEnd의 판독이다. `(…):`가 값을 나누는 자리인지는 보지 않는다. */
function returnTypeSpan(tokens: readonly JsToken[], from: number): number | undefined {
  const start = predicateTypeStart(tokens, from);
  let conditions = 0;
  let branches = 0;
  const limit = Math.min(tokens.length, start + TYPE_ARGUMENTS_TOKEN_LIMIT);
  for (let index = start; index < limit; index++) {
    const text = tokens[index]!.text;
    // 완결된 타입 뒤 ASI 줄바꿈에서 주석이 끝난다 — 세미콜론 없는 오버로드·추상 시그니처(`open(x): void` 다음 줄
    // 메서드)를 건너 다음 메서드의 `{`를 이 목록의 본문으로 읽지 않는다. 다음 줄 `{`(올맨 스타일 본문)만 이어 본다.
    if (index > start && text !== '{' && endsTypeByLineBreak(tokens, index)) return undefined;
    // `async`는 타입의 이름일 수는 있어도 접두사는 아니다. 뒤에 이름이나 괄호가 이어지면 값인 화살표다(`a ? (x) : async y => z`).
    if (index > start && tokens[index - 1]!.text === 'async' && !['.', 'typeof'].includes(tokens[index - 2]!.text) &&
      (isBindingIdentifier(tokens[index]) || text === '(') && !assertionKeywords.has(text)) return undefined;
    // `typeof keyof {`의 `keyof`는 값의 이름이라 뒤의 `{`가 본문이다.
    if (text === '(' || text === '[' || (text === '{' && (index === start && start > from ? tokens[index - 1]!.text === 'is'
      : typeLiteralOpeners.has(tokens[index - 1]?.text ?? '') && !completesType(tokens, index - 1)))) {
      const inner = findMatching(tokens, index, text, bracketPairs.get(text)!);
      if (inner === undefined) return undefined;
      index = inner;
      continue;
    }
    const completed = index > start && completesType(tokens, index - 1);
    if (typeOpeners.has(text)) {
      const close = typeAnglesEnd(tokens, start, index);
      if (close === undefined) return undefined;
      index = close;
    } else if (text === 'extends') conditions++;
    else if (text === '?') {
      // 타입 앞의 `?`는 Flow의 `?T`다.
      if (!completed) continue;
      if (--conditions < 0) return undefined;
      branches++;
    } else if (text === ':') {
      if (--branches < 0) return undefined;
    } else if (completed && (returnTypeStops.has(text) || assertionKeywords.has(text))) return undefined;
    else if (tokens[index]!.kind === 'keyword' && valueOnlyKeywords.has(text)) return undefined;
    else if (text === '{') return index;
    else if (text === '=>') {
      // 타입 안에서 연 괄호 뒤의 `=>`는 함수 타입이다.
      const paren = tokens[index - 1]?.text === ')' ? openingOf(tokens, index - 1) : undefined;
      if (paren === undefined || paren < start) return index;
    } else if (text === ';' || text === '=' || text === ',' || text === ')' || text === '}' || text === ']') {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 매개변수 목록 `(`…`)`이 묶는 이름이다.
 *
 * 매개변수마다 앞의 데코레이터(`@Dec()`)·접근 수식어(`public`·`readonly` 등)·`...`를 건너 첫 이름이나 구조 분해 패턴만
 * 바인딩이다. 뒤의 `?`·타입 주석·기본값 식은 이름이 아니다 — `(config?: Animated.Options)`의 `Animated`,
 * `(native = NativeModules.Camera)`의 `NativeModules`, `({ Camera: cam })`의 키 `Camera`는 바깥 바인딩을 읽는다(전에는
 * 이름으로 세어 바깥 모듈·import를 조용히 가렸다). 패턴은 바인딩 이름만 모은다(patternBindingNames).
 */
function parameterBindingNames(tokens: readonly JsToken[], open: number, close: number): Set<string> {
  const names = new Set<string>();
  let index = open + 1;
  while (index < close) {
    index = skipParameterPrefix(tokens, index, close);
    const token = tokens[index];
    if (token === undefined || index >= close) break;
    if (token.text === '{' || token.text === '[') {
      const end = findMatching(tokens, index, token.text, token.text === '{' ? '}' : ']');
      if (end === undefined || end >= close) break;
      for (const { index: at } of patternBindingNames(tokens, index, end)) names.add(tokens[at]!.text);
      index = end + 1;
    } else if (token.kind === 'identifier' || token.kind === 'keyword') {
      names.add(token.text);
      index++;
    }
    index = parameterEnd(tokens, index, close);
  }
  return names;
}

/** 매개변수 이름 앞에 올 수 있는 TS 접근 수식어다(매개변수 속성). */
const parameterModifiers = new Set(['public', 'private', 'protected', 'readonly', 'override']);

/** 매개변수 하나의 이름 앞(데코레이터·수식어·`...`)을 건너 이름·패턴 위치를 돌려준다. */
function skipParameterPrefix(tokens: readonly JsToken[], from: number, close: number): number {
  let index = from;
  for (;;) {
    const text = tokens[index]?.text;
    if (index >= close || text === undefined) return index;
    if (text === '...') {
      index++;
    } else if (text === '@') {
      // `@Dec`·`@ns.Dec(…)`·`@Inject<Svc>()` 데코레이터다.
      index++;
      while (tokens[index]?.kind === 'identifier' && ['.', '?.'].includes(tokens[index + 1]?.text ?? '')) index += 2;
      index++;
      if (tokens[index]?.text === '<') {
        const closeAngle = typeArgumentsEnd(tokens, index);
        if (closeAngle !== undefined) index = closeAngle + 1;
      }
      if (tokens[index]?.text === '(') index = (findMatching(tokens, index, '(', ')') ?? close) + 1;
    } else if (parameterModifiers.has(text) && ['identifier', 'keyword'].includes(tokens[index + 1]?.kind ?? '') ||
      (parameterModifiers.has(text) && ['{', '['].includes(tokens[index + 1]?.text ?? ''))) {
      index++;
    } else {
      return index;
    }
  }
}

/**
 * 매개변수 이름·패턴 뒤(`?`·타입 주석·기본값)를 건너 다음 매개변수 앞 `,` 다음 위치(없으면 목록 끝)를 돌려준다.
 * 타입 주석은 제네릭의 `,`를 건너도록 skipTypeAnnotation으로, 기본값 식은 패턴의 기본값과 같은 방법으로 건넌다.
 */
function parameterEnd(tokens: readonly JsToken[], from: number, close: number): number {
  let index = from;
  if (tokens[index]?.text === '?' || tokens[index]?.text === '!') index++;
  if (tokens[index]?.text === ':') index = Math.min(skipTypeAnnotation(tokens, index + 1), close);
  return Math.min(patternElementEnd(tokens, index, close) + 1, close);
}

/** 위치 `index`의 `name`이 매개변수에 가려졌는지 판정한다. */
function isShadowed(
  context: ScanContext,
  name: string,
  index: number,
): boolean {
  return context.paramShadows.has(name, index);
}

// ── 범위 밖 바인딩 계수(js-binding-scope) ──────────────────────────────────────
//
// 스캔은 모듈 값을 같은 파일의 선언·상대 import·export까지만 따라간다. 그 밖의 바인딩(함수 결과, 인스턴스
// 상태, 인자, 재대입·구조 분해한 이름, 다른 값의 속성)으로 넘어간 값 위의 멤버 호출은 귀속되지 않는다.
// 아래 판정은 인식한 모듈 값의 쓰임을 허용 목록으로 분류한다 — 귀속 호출·추적 바인딩·export·원시값 소비가
// 아니면 추적을 벗어난 것으로 센다. 판정할 수 없는 위치도 벗어난 것으로 센다(과소 계수보다 과다 계수 쪽).

/** 모듈 값 한 번의 쓰임이다. */
type ModuleValueUse = 'call' | 'tracked' | 'consumed' | 'escape';

/** 대입 연산자다. 뒤에 오면 앞 식은 대입 대상이고, 괄호 안 깊이 0에 있으면 값이 다른 바인딩으로 넘어간다. */
const assignmentOperators = new Set(assignmentOperatorTexts());

/** 앞에 오면 값을 원시값으로 바꿔 소비하는 연산자다. `!`는 단항일 때만이다(피연산자 뒤면 TS non-null). */
const consumingPrefixes = new Set(['!', 'typeof', 'void', 'delete', 'in', '==', '===', '!=', '!==']);

/**
 * 뒤에 오면 값을 소비하는 연산자다. `&&`의 왼쪽은 거짓 값일 때만 결과로 넘어가고 거짓 값은 모듈 객체가
 * 아니다. `?`는 삼항의 검사 위치다. 대입 연산자 앞의 식은 값이 아니라 대입 대상이다.
 */
const consumingSuffixes = new Set(['==', '===', '!=', '!==', '&&', '?', 'instanceof', ...assignmentOperators]);

/** 괄호 깊이 0에 있으면 피연산자 값이 괄호 결과가 아닌 다른 곳(대입 대상·함수 본문·생성기 밖)으로 가는 토큰이다. */
const divertingTokens = new Set([...assignmentOperators, '=>', 'yield']);

/**
 * 뒤에 `(`가 와도 호출이 아닌 키워드다(조건·연산·선언). 그 밖의 키워드(`get`·`from`·`async` 같은 문맥
 * 키워드, 동적 `import`)는 호출 대상일 수 있어 호출로 본다.
 */
const nonCallKeywords = new Set([
  'if', 'while', 'for', 'switch', 'catch', 'with', 'return', 'typeof', 'void', 'delete', 'await', 'yield',
  'in', 'of', 'instanceof', 'new', 'case', 'throw', 'else', 'do', 'function', 'class', 'extends', 'export',
  'default', 'const', 'let', 'var', 'try', 'finally', 'break', 'continue', 'debugger',
]);


/** 인식한 모듈 식의 쓰임을 분류해 추적을 벗어나면 센다. `anchor`는 식의 첫 인식 토큰, `end`는 식의 끝이다. */
function noteModuleValue(context: ScanContext, anchor: number, end: number): void {
  const start = chainStart(context.tokens, anchor);
  if (start === undefined || classifyModuleValue(context, start, end, false) === 'escape') {
    context.counts.escapedModuleReferences++;
  }
}

/**
 * 모듈 값이 `start`..`end` 구간에 쓰인 방식을 분류한다.
 *
 * 멤버 호출은 스캐너가 귀속하는 형태와 같게 본다 — `bracketCall`은 식 바로 뒤의 `[k](…)`를 귀속하는지
 * (바인딩 식별자는 귀속하고, `NativeModules.X` 같은 모듈 식은 귀속하지 않는다)를 나타낸다. 호출 없는 멤버
 * 읽기는 메서드 값인지 상수인지 구분하지 않고, 원시값으로 소비되지 않으면 추적을 벗어난 것으로 센다.
 */
function classifyModuleValue(
  context: ScanContext,
  start: number,
  end: number,
  bracketCall: boolean,
): ModuleValueUse {
  const { tokens } = context;
  const after = tokens[end + 1]?.text;
  if (after === '.' || after === '?.') {
    const member = tokens[end + 2];
    if (member?.kind === 'identifier' || member?.kind === 'keyword') {
      if (isCallAt(tokens, end + 3)) return 'call';
      return isValueConsumed(context, start, end + 2) ? 'consumed' : 'escape';
    }
    if (after === '?.' && member?.text === '[') {
      return classifyBracketMember(context, start, end + 2, true);
    }
    return 'escape';
  }
  if (after === '[') return classifyBracketMember(context, start, end + 1, bracketCall);
  if (context.trackedValueStarts.has(start)) return 'tracked';
  return isValueConsumed(context, start, end) ? 'consumed' : 'escape';
}

/**
 * 위치 `start`에서 호출·색인 인자가 시작하는지 본다 — `readArgument(…) !== undefined`와 같은 판정을 상수 시간에
 * 한다. readArgument는 인자 전체를 훑고 원문을 잘라 정리하므로, 중첩된 `M[M[…]]`의 이름마다 부르면 이차 시간이
 * 든다.
 */
function hasArgument(tokens: readonly JsToken[], start: number): boolean {
  const token = tokens[start];
  return token !== undefined && ![')', ',', ']', '}'].includes(token.text);
}

/** `value[k]` 접근(여는 `[` 위치 `open`)을 호출·소비·이탈로 분류한다. */
function classifyBracketMember(
  context: ScanContext,
  start: number,
  open: number,
  callAttributed: boolean,
): ModuleValueUse {
  const close = findMatching(context.tokens, open, '[', ']');
  if (close === undefined) return 'escape';
  if (isCallAt(context.tokens, close + 1)) {
    return callAttributed && hasArgument(context.tokens, open + 1) ? 'call' : 'escape';
  }
  return isValueConsumed(context, start, close) ? 'consumed' : 'escape';
}

/**
 * `start`..`end` 식의 값이 원시값으로 소비되는지 본다.
 *
 * 앞뒤 연산자로 바로 정해지지 않으면 감싼 괄호 그룹으로 올라간다. 그룹 깊이 0에 대입·화살표·yield가 없으면
 * 피연산자 값은 소비되거나 그룹 결과로만 가므로, 그룹이 if/while 조건이거나 그룹 자체가 소비되면 소비다.
 * 호출 괄호의 인자는 소비가 아니다. 재귀 대신 반복으로 올라가고 그룹별 결과를 기억해 깊은 중첩에서도
 * 스택을 쓰지 않고 그룹마다 한 번만 판정한다.
 */
function isValueConsumed(context: ScanContext, start: number, end: number): boolean {
  const { tokens } = context;
  const visited: number[] = [];
  let currentStart = start;
  let currentEnd = end;
  let consumed: boolean;
  for (;;) {
    // 뒤에 멤버 접근·호출·non-null이 이어지면 값은 객체·호출 대상으로 쓰인다 — 그 위의 호출은 귀속되지 않는다.
    if (continuesAsOperand(tokens, currentEnd)) {
      consumed = false;
      break;
    }
    if (isDirectlyConsumed(tokens, currentStart, currentEnd)) {
      consumed = true;
      break;
    }
    const open = enclosingOpen(tokens, currentStart);
    const close = open === undefined || tokens[open]!.text !== '('
      ? undefined
      : findMatching(tokens, open, '(', ')');
    if (open === undefined || close === undefined || close <= currentEnd ||
      groupDiverts(context, open, close) || isCallParen(tokens, open)) {
      consumed = false;
      break;
    }
    if (isConditionGroup(tokens, open)) {
      consumed = true;
      break;
    }
    const known = context.consumedGroups.get(open);
    if (known !== undefined) {
      consumed = known;
      break;
    }
    visited.push(open);
    currentStart = open;
    currentEnd = close;
  }
  for (const open of visited) context.consumedGroups.set(open, consumed);
  return consumed;
}

/**
 * `start`..`end` 식이 문장 하나 전체인지(값을 버리는 식 문장, `requireNativeModule('Y');`) 본다. 문장 시작은 파일
 * 처음·`;`·`}`·블록을 여는 `{` 뒤이거나 ASI로 앞 줄이 끝난 자리, 끝은 `;`·`}`·파일 끝이거나 식을 잇지 않는 줄바꿈이다.
 * 객체 리터럴의 `{`(`= { M }`)는 블록이 아니다.
 */
function isDiscardedStatement(tokens: readonly JsToken[], start: number, end: number): boolean {
  const before = tokens[start - 1];
  const after = tokens[end + 1];
  const startsStatement = before === undefined || before.text === ';' || before.text === '}' ||
    (before.text === '{' && opensBlock(tokens, start - 1)) ||
    (before.line < tokens[start]!.line && (isOperandEnd(before) || ['++', '--'].includes(before.text)));
  const endsStatement = after === undefined || after.text === ';' || after.text === '}' ||
    (after.line > tokens[end]!.line && !expressionContinuations.has(after.text));
  return startsStatement && endsStatement;
}

/** 위치 `open`의 `{`가 블록(함수·제어문 본문, 블록 문)을 여는지 본다. 앞 토큰으로만 판정한다. */
function opensBlock(tokens: readonly JsToken[], open: number): boolean {
  const before = tokens[open - 1];
  return before === undefined || [')', ';', '{', '}', '=>', 'else', 'do', 'try', 'finally'].includes(before.text);
}

/** `end` 뒤에 멤버 접근·호출·TS non-null·태그 템플릿이 이어져 식이 더 큰 피연산자의 일부인지 본다. */
function continuesAsOperand(tokens: readonly JsToken[], end: number): boolean {
  const after = tokens[end + 1];
  return after !== undefined &&
    (['.', '?.', '[', '(', '!'].includes(after.text) || after.kind === 'template');
}

/** 앞뒤 연산자만으로 값이 소비되는지 본다. 문장 단독으로 버려지는 값도 어디로도 넘어가지 않는다. */
function isDirectlyConsumed(tokens: readonly JsToken[], start: number, end: number): boolean {
  if (isDiscardedStatement(tokens, start, end)) return true;
  const before = tokens[start - 1];
  if (before !== undefined && consumingPrefixes.has(before.text) &&
    (before.text !== '!' || !isOperandEnd(tokens[start - 2]))) {
    return true;
  }
  return consumingSuffixes.has(tokens[end + 1]?.text ?? '');
}

/** 괄호 그룹 깊이 0에 값을 다른 곳으로 넘기는 토큰이 있는지 본다. 짝 없는 안쪽 괄호도 넘기는 것으로 본다. */
function groupDiverts(context: ScanContext, open: number, close: number): boolean {
  const known = context.divertingGroups.get(open);
  if (known !== undefined) return known;
  const { tokens } = context;
  let diverts = false;
  for (let cursor = open + 1; cursor < close; cursor++) {
    const text = tokens[cursor]!.text;
    if (text === '(' || text === '[' || text === '{') {
      const inner = findMatching(tokens, cursor, text, bracketPairs.get(text)!);
      if (inner === undefined || inner >= close) {
        diverts = true;
        break;
      }
      cursor = inner;
      continue;
    }
    if (divertingTokens.has(text)) {
      diverts = true;
      break;
    }
  }
  context.divertingGroups.set(open, diverts);
  return diverts;
}

/** 여는 `(`가 호출 인자 목록인지 본다. 판정이 애매한 `>`(제네릭 호출)·`}`도 호출로 본다(소비로 단정하지 않는다). */
function isCallParen(tokens: readonly JsToken[], open: number): boolean {
  const before = tokens[open - 1];
  if (before === undefined) return false;
  if (before.kind === 'keyword') {
    return !nonCallKeywords.has(before.text) || ['.', '?.'].includes(tokens[open - 2]?.text ?? '');
  }
  return isOperandEnd(before) || ['>', '?.', '}'].includes(before.text);
}

/** 여는 `(`가 `if`·`while` 조건 괄호인지 본다. */
function isConditionGroup(tokens: readonly JsToken[], open: number): boolean {
  const before = tokens[open - 1];
  return before?.kind === 'keyword' && (before.text === 'if' || before.text === 'while') &&
    !['.', '?.'].includes(tokens[open - 2]?.text ?? '');
}

/** 피연산자의 끝이 될 수 있는 토큰인지 본다 — 뒤의 `(`는 호출, `!`는 TS non-null이다. */
function isOperandEnd(token: JsToken | undefined): boolean {
  if (token === undefined) return false;
  return token.kind === 'identifier' || ['from', 'get', 'set'].includes(token.text) || token.kind === 'number' || token.kind === 'string' ||
    token.kind === 'template' || token.text === ')' || token.text === ']';
}

/**
 * 인식한 모듈 식의 첫 토큰 위치다(앞뒤 문맥 판정은 식 전체를 기준으로 한다). 속성 자리 식은 앞 객체부터
 * 시작한다 — collectPropertyApi는 객체가 식별자 하나, 기본 import 변환의 `X.default`, 인라인 `require('spec')`일
 * 때만 API로 읽으므로 그 세 형태만 거슬러 오르면 된다. 짝을 찾지 못하면 undefined다.
 */
function chainStart(tokens: readonly JsToken[], index: number): number | undefined {
  if (!['.', '?.'].includes(tokens[index - 1]?.text ?? '')) return index;
  // `X.default.NAME`(기본 import 변환 결과)은 X부터 시작한다.
  if (tokens[index - 2]?.text === 'default' && ['.', '?.'].includes(tokens[index - 3]?.text ?? '')) return index - 4;
  if (tokens[index - 2]?.text !== ')') return index - 2;
  const open = openingOf(tokens, index - 2);
  return open === undefined ? undefined : open - 1;
}

/**
 * 식별자가 값이 아니라 이름 자리에 있는지 본다 — import·재수출 절, 선언자·함수·클래스 이름, 구조 분해 선언
 * 패턴, 객체 키, 대입 대상, 식 본문 화살표의 매개변수, enum 멤버 이름. 속성 자리(`.` 뒤)는 호출자가 따로 판정한다.
 */
function isNameOnlyPosition(
  context: ScanContext,
  index: number,
  importPositions: ReadonlySet<number>,
): boolean {
  const { tokens } = context;
  const before = tokens[index - 1]?.text ?? '';
  const after = tokens[index + 1]?.text ?? '';
  if (importPositions.has(index) || context.declaratorNames.has(index)) return true;
  if (['const', 'let', 'var', 'function', 'class'].includes(before) ||
    (before === '*' && tokens[index - 2]?.text === 'function')) {
    return true;
  }
  if (assignmentOperators.has(after) || ['++', '--'].includes(after) || isPrefixUpdate(tokens, index - 1)) return true;
  if (after === ':' && (before === '{' || before === ',')) return true;
  if (after === '=>' || isArrowParameter(tokens, index)) return true;
  if ((before === '{' || before === ',') && ['=', ',', '}'].includes(after) && isEnumMemberName(tokens, index)) return true;
  return isPatternDeclarator(tokens, index);
}

/** `enum E { NAME }`·`const enum E { NAME = 1 }`의 멤버 이름 자리(`{`·`,` 바로 뒤)인지 본다. 초기값 안 이름은 아니다. */
function isEnumMemberName(tokens: readonly JsToken[], index: number): boolean {
  if (!['{', ','].includes(tokens[index - 1]?.text ?? '')) return false;
  const open = enclosingBrace(tokens, index);
  return open !== undefined && isBindingIdentifier(tokens[open - 1]) && tokens[open - 2]?.text === 'enum' &&
    enclosingOpen(tokens, index) === open;
}

/** `(a, M) => …`처럼 화살표 매개변수 목록의 이름 자리인지 본다. 기본값 식(`= …` 뒤)은 값이다. */
function isArrowParameter(tokens: readonly JsToken[], index: number): boolean {
  if (!['(', ',', '...'].includes(tokens[index - 1]?.text ?? '') ||
    ![',', ')', '=', ':', '?'].includes(tokens[index + 1]?.text ?? '')) {
    return false;
  }
  const open = enclosingOpen(tokens, index);
  if (open === undefined || tokens[open]!.text !== '(') return false;
  const close = findMatching(tokens, open, '(', ')');
  return close !== undefined && tokens[close + 1]?.text === '=>';
}

/**
 * 바인딩·상대 import 이름의 값 사용을 분류해 추적을 벗어난 횟수를 이름별로 센다.
 *
 * 그 위치에서 이름을 차지한 선언이 있으면 그 선언이 모듈 값일 때만, 없으면 상대 import 이름일 때만 센다 — 다른
 * 함수의 같은 이름 바인딩은 이 위치의 값이 아니다. 패키지 import는 스캔 집합 안에서 해석될 수 없어 후보가
 * 아니다(문서 단계가 출처 모름으로 센다).
 */
function collectIdentifierEscapes(context: ScanContext, importPositions: ReadonlySet<number>): void {
  const { tokens } = context;
  const relativeImports = new Set<string>();
  for (const entry of context.imports) {
    if (entry.specifier.startsWith('.')) relativeImports.add(entry.localName);
  }
  // 모듈 값 선언이 하나라도 있는 이름이 후보다 — 위치별 해석이 값을 주지 않아도 정하지 못한 모듈 바인딩으로 셀 수 있다.
  const moduleNames = context.scopes.moduleDeclarationNames();
  if (moduleNames.size === 0 && relativeImports.size === 0) return;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === 'template') {
      countInterpolationReferences(context, index, moduleNames, relativeImports);
      continue;
    }
    if (token.kind !== 'identifier' || (!moduleNames.has(token.text) && !relativeImports.has(token.text))) {
      continue;
    }
    if (['.', '?.'].includes(tokens[index - 1]?.text ?? '')) continue;
    if (isNameOnlyPosition(context, index, importPositions)) continue;
    const resolution = resolveLocal(context, token.text, index);
    // 선언 범위가 정하지 못한 모듈 바인딩(블록 밖의 `var` 등)의 쓰임은 호출이어도 귀속되지 않으니 모두 센다. import일
    // 수도 있는 위치는 import 이름처럼 센다(호출은 불확실 멤버 호출로 문서 단계가 센다).
    // 정하지 못한 모듈 바인딩의 쓰임은 이 파일의 선언이 모듈임을 이미 아는 참조라 이름 해석과 무관하게 바로 센다.
    if (resolution.claimed && resolution.hidesModule === true) {
      context.counts.escapedModuleReferences++;
      continue;
    }
    const outer = !resolution.claimed || resolution.hidesOuter === true;
    const moduleReference = outer ? relativeImports.has(token.text) : resolution.value !== undefined;
    if (moduleReference && classifyModuleValue(context, index, index, true) === 'escape') {
      context.identifierEscapes.set(token.text, (context.identifierEscapes.get(token.text) ?? 0) + 1);
    }
  }
}

/**
 * 템플릿 보간 안의 모듈 바인딩·상대 import 이름 쓰임을 센다. 보간은 토큰 하나라 그 안의 호출(`` `${M.take()}` ``)을
 * 귀속하지 않는다 — 조용히 버리지 않고 쓰임 하나를 범위 밖 참조 하나로 센다(값을 소비할 뿐인 쓰임도 가르지 않고 센다).
 * 이름은 템플릿 위치에서 해석한다(보간 안 함수의 매개변수·선언은 구분하지 않는다 — 세는 쪽). 레지스트리 이름은
 * countUntracedEntries가 브리지 API 언급으로 하한에 센다.
 */
function countInterpolationReferences(
  context: ScanContext,
  index: number,
  moduleNames: ReadonlySet<string>,
  relativeImports: ReadonlySet<string>,
): void {
  for (const segment of context.interpolations.get(index) ?? []) {
    segment.forEach((token, at) => {
      if (token.kind !== 'identifier' || ['.', '?.'].includes(segment[at - 1]?.text ?? '') ||
        (!moduleNames.has(token.text) && !relativeImports.has(token.text))) {
        return;
      }
      const resolution = resolveLocal(context, token.text, index);
      if (resolution.claimed && (resolution.value !== undefined || resolution.hidesModule === true)) {
        context.counts.escapedModuleReferences++;
      } else if ((!resolution.claimed || resolution.hidesOuter === true) && relativeImports.has(token.text)) {
        context.identifierEscapes.set(token.text, (context.identifierEscapes.get(token.text) ?? 0) + 1);
      }
    });
  }
}

/**
 * 템플릿 보간 안의 레지스트리 별칭 쓰임을 센다(`import { NativeModules as NM }` 뒤의 `` `${NM.Camera.take()}` ``). 보간 안의
 * 레지스트리 접근은 사실을 내지 않는다 — 브리지 API 이름 그대로인 `NativeModules`는 countUntracedEntries가 템플릿마다
 * 하한으로 세지만 별칭은 그 낱말 검사에 걸리지 않아 조용히 사라졌다. 이름은 템플릿 위치에서 판정하고(레지스트리이거나
 * 레지스트리일 수 있으면), 쓰임 하나를 범위 밖 참조 하나로 센다.
 */
function countInterpolationRegistryReferences(context: ScanContext): void {
  for (const [index, segments] of context.interpolations) {
    for (const segment of segments) {
      segment.forEach((token, at) => {
        if (token.kind !== 'identifier' || bridgeApiWord.test(token.text) ||
          ['.', '?.'].includes(segment[at - 1]?.text ?? '') ||
          (!context.registryCandidates.has(token.text) && !nativeModulesAlias(context, token.text))) {
          return;
        }
        if (isNativeModulesRegistry(context, token.text, index) || registryUndecided(context, token.text, index)) {
          context.counts.escapedModuleReferences++;
        }
      });
    }
  }
}

/** 브리지 API 이름이다. 겹치는 반복이 없어 입력 길이에 선형으로 찾는다. */
const bridgeApiWord =
  /\b(?:NativeModules|TurboModuleRegistry|requireNativeModule|requireOptionalNativeModule|requireNativeViewManager|requireNativeComponent|codegenNativeComponent)\b/u;

/**
 * 템플릿 원문에서 첫 보간(`${`) 뒤에 브리지 API 이름이 나오는지 본다. 보간 본문과 뒤 리터럴을 가르지 않는다(넓게
 * 센다). `${`를 한 번 찾고 나머지를 한 번 훑는다 — `/\$\{[\s\S]*\bName\b/`는 `${`마다 끝까지 되짚어 보간이 많은
 * 템플릿에서 이차였다.
 */
export function interpolationMentionsBridgeApi(text: string): boolean {
  const start = text.indexOf('${');
  return start !== -1 && bridgeApiWord.test(text.slice(start + 2));
}

/**
 * 출처를 스캔이 따라가지 못하는 값의 입구를 센다 — 네임스페이스 import, 값을 쓰는 `require()` 호출,
 * 동적 `import()` 호출, 문자열에 닿지 못한 `import` 낱말, 브리지 API를 언급하는 템플릿 보간. 이 값·코드가
 * 네이티브 모듈을 담는지는 토큰 스캔으로 알 수 없다.
 */
function countUntracedEntries(context: ScanContext, importPositions: ReadonlySet<number>): void {
  const { tokens } = context;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (['.', '?.'].includes(tokens[index - 1]?.text ?? '')) continue;
    if (token.kind === 'template' && token.value === undefined && interpolationMentionsBridgeApi(token.text)) {
      // 템플릿 보간은 토큰으로 나누지 않아 읽지 않는다 — 브리지 API를 언급하면 놓친 참조가 있을 수 있다.
      context.counts.untracedBindings++;
      continue;
    }
    if (token.kind === 'keyword' && token.text === 'import') {
      if (tokens[index + 1]?.text === '(') {
        context.counts.untracedBindings++;
        continue;
      }
      // 문자열에 닿지 못한 `import`(JSX 낱말, 깨진 문)는 무엇인지 알 수 없다 — import.meta·객체 키가 아니면 센다.
      if (!['.', ':'].includes(tokens[index + 1]?.text ?? '') && importStatementEnd(tokens, index) === undefined) {
        context.counts.untracedBindings++;
        continue;
      }
      // 네임스페이스 이름은 import 목록에 없어 여기서 센다. `import X, * as NS`의 X는 목록에 있어 문서 단계가 센다.
      if (namespaceImportName(tokens, index) !== undefined) context.counts.untracedBindings++;
      continue;
    }
    if (token.kind === 'identifier' && token.text === 'require' && tokens[index + 1]?.text === '(' &&
      !declaredLocallyAt(context, 'require', index) && !importPositions.has(index) &&
      !isShadowed(context, 'require', index)) {
      context.counts.untracedBindings += requireEntryCount(tokens, index);
    }
  }
}

/**
 * `import * as NS`·`import X, * as NS`의 네임스페이스 이름 NS다. 네임스페이스 절은 이 두 자리에만 올 수 있어
 * 고정 위치만 본다 — `import` 토큰마다 앞으로 훑으면 `import.meta`가 많은 입력에서 이차 시간이 든다. 타입 전용
 * import(`import type * as T`)는 값이 아니다.
 */
function namespaceImportName(tokens: readonly JsToken[], index: number): string | undefined {
  const star = tokens[index + 1]?.text === '*'
    ? index + 1
    : tokens[index + 2]?.text === ',' && tokens[index + 3]?.text === '*' ? index + 3 : undefined;
  if (star === undefined || tokens[star + 1]?.text !== 'as') return undefined;
  const name = tokens[star + 2];
  return name?.kind === 'identifier' || name?.kind === 'keyword' ? name.text : undefined;
}

/**
 * `require(…)` 호출 하나가 출처 모를 값을 들이는지(1) 아닌지(0)다.
 *
 * 문장 단독 호출(부작용 전용), `require('…').NativeModules` 레지스트리 접근, 스캔이 이름으로 읽는 API만
 * 구조 분해한 호출은 값의 출처를 안다. 그 밖은 결과가 스캔이 따라가지 않는 값이다.
 */
function requireEntryCount(tokens: readonly JsToken[], index: number): number {
  const close = findMatching(tokens, index + 1, '(', ')');
  if (close === undefined) return 1;
  const after = tokens[close + 1]?.text;
  if ((after === '.' || after === '?.') && tokens[close + 2]?.text === 'NativeModules') return 0;
  const before = tokens[index - 1];
  // 문장 시작 — 문장 경계 토큰 뒤이거나, 앞 줄이 피연산자로 끝나 ASI가 문장을 나눈 자리다.
  const statementStart = before === undefined || [';', '{', '}'].includes(before.text) ||
    (before.line < tokens[index]!.line && isOperandEnd(before));
  if (statementStart && endsExpression(tokens, close)) return 0;
  if (before?.text === '=' && tokens[index - 2]?.text === '}') {
    const open = openingOf(tokens, index - 2);
    if (open !== undefined &&
      destructuresOnlyScannedApis(tokens, open, index - 2, readRequireSpecifier(tokens, index))) {
      return 0;
    }
  }
  return 1;
}

/**
 * `{ … }` 구조 분해 패턴의 이름이 모두 스캔이 이름 그대로 읽는 API인지 본다. 별칭·기본값·중첩·나머지
 * 패턴이 있으면 아니다 — CJS 구조 분해의 별칭은 스캔이 API로 읽지 않는다.
 */
function destructuresOnlyScannedApis(
  tokens: readonly JsToken[],
  open: number,
  close: number,
  specifier: string | undefined,
): boolean {
  let names = 0;
  for (let cursor = open + 1; cursor < close; cursor++) {
    const token = tokens[cursor]!;
    if (token.text === ',') continue;
    if (token.kind !== 'identifier' && token.kind !== 'keyword') return false;
    if (tokens[cursor + 1]?.text !== ',' && cursor + 1 !== close) return false;
    if (!isScannedApiName(token.text, token.text, specifier)) return false;
    names++;
  }
  return names > 0;
}

/**
 * import·require로 들인 이름을 스캔이 이름 그대로 읽는 API인지 본다 — 조회·컴포넌트 API(별칭 포함, 출처
 * 무관), 이름으로 읽는 `TurboModuleRegistry`, react-native의 `NativeModules`(별칭 포함).
 */
function isScannedApiName(localName: string, exportedName: string, specifier: string | undefined): boolean {
  return moduleImportCalls.has(exportedName) || componentRequireCalls.has(exportedName) ||
    moduleImportCalls.has(localName) || componentRequireCalls.has(localName) ||
    localName === 'TurboModuleRegistry' ||
    (exportedName === 'NativeModules' && specifier === 'react-native');
}

/**
 * import 바인딩이 스캔이 이름으로 읽는 API인지 본다. 해석되지 않아도 출처를 아는 값이라 범위 밖 바인딩
 * 하한 근거로 세지 않는다.
 */
export function isScannedApiImport(entry: ScannedImport): boolean {
  return isScannedApiName(entry.localName, entry.exportedName, entry.specifier);
}

/** 토큰 열마다 한 번 만든 감싼 괄호 표다(위치 → 가장 안쪽 여는 괄호, 없으면 -1). */
const enclosingTables = new WeakMap<readonly JsToken[], Int32Array>();

/** 토큰 열마다 한 번 만든 닫는 괄호 → 여는 괄호 표다(짝이 없으면 -1). */
const openingTables = new WeakMap<readonly JsToken[], Int32Array>();

/**
 * 위치 `index`를 감싼 가장 안쪽 여는 괄호 위치다. 짝 표로 한 번에 만든다 — 위치마다 거슬러 오르면 긴
 * 괄호 그룹 안의 참조가 많은 입력에서 이차 시간이 든다. 짝 없는 여는 괄호는 감싸는 것으로 보지 않는다.
 */
function enclosingOpen(tokens: readonly JsToken[], index: number): number | undefined {
  let table = enclosingTables.get(tokens);
  if (table === undefined) {
    const matches = matchingTable(tokens);
    table = new Int32Array(tokens.length).fill(-1);
    const stack: number[] = [];
    for (let cursor = 0; cursor < tokens.length; cursor++) {
      while (stack.length > 0 && matches[stack.at(-1)!]! < cursor) stack.pop();
      table[cursor] = stack.at(-1) ?? -1;
      if (bracketPairs.has(tokens[cursor]!.text) && matches[cursor]! !== -1) stack.push(cursor);
    }
    enclosingTables.set(tokens, table);
  }
  const open = table[index] ?? -1;
  return open === -1 ? undefined : open;
}

/** 토큰 열마다 한 번 만든 감싼 중괄호 표다(위치 → 가장 안쪽 여는 `{`, 없으면 -1). */
const enclosingBraceTables = new WeakMap<readonly JsToken[], Int32Array>();

/**
 * 위치 `index`를 감싼 가장 안쪽 `{` 위치다(괄호·대괄호는 건너뛴다). 선언의 블록 범위를 정한다. 중괄호는 짝 표가
 * 같은 종류끼리만 맞추므로 다른 종류의 짝 없는 괄호에 흔들리지 않는다. 짝 없는 `{`는 감싸는 것으로 보지 않는다.
 */
function enclosingBrace(tokens: readonly JsToken[], index: number): number | undefined {
  let table = enclosingBraceTables.get(tokens);
  if (table === undefined) {
    const matches = matchingTable(tokens);
    table = new Int32Array(tokens.length).fill(-1);
    const stack: number[] = [];
    for (let cursor = 0; cursor < tokens.length; cursor++) {
      while (stack.length > 0 && matches[stack.at(-1)!]! < cursor) stack.pop();
      table[cursor] = stack.at(-1) ?? -1;
      if (tokens[cursor]!.text === '{' && matches[cursor]! !== -1) stack.push(cursor);
    }
    enclosingBraceTables.set(tokens, table);
  }
  const open = table[index] ?? -1;
  return open === -1 ? undefined : open;
}

/** 닫는 괄호 위치 `close`의 여는 괄호 위치다. */
function openingOf(tokens: readonly JsToken[], close: number): number | undefined {
  let table = openingTables.get(tokens);
  if (table === undefined) {
    const matches = matchingTable(tokens);
    table = new Int32Array(tokens.length).fill(-1);
    for (let open = 0; open < tokens.length; open++) {
      const match = matches[open]!;
      if (match !== -1) table[match] = open;
    }
    openingTables.set(tokens, table);
  }
  const open = table[close] ?? -1;
  return open === -1 ? undefined : open;
}

/** 짝 표로 답하는 괄호 종류다 — 여는 텍스트 → 닫는 텍스트. */
const bracketPairs: ReadonlyMap<string, string> = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

/** 토큰 열마다 한 번 만든 괄호 짝 표다(여는 위치 → 닫는 위치, 짝이 없으면 -1). */
const matchingTables = new WeakMap<readonly JsToken[], Int32Array>();

/**
 * 토큰 열의 괄호 짝 표를 한 번만 만든다.
 *
 * 종류별 스택이 같은 종류의 괄호만 세므로, 여는 위치에서 같은 종류만 세어 깊이가
 * 0이 되는 첫 닫는 괄호를 찾는 선형 탐색과 짝이 같다. 짝 없는 닫는 괄호는 무시한다.
 */
function matchingTable(tokens: readonly JsToken[]): Int32Array {
  let table = matchingTables.get(tokens);
  if (table === undefined) {
    table = new Int32Array(tokens.length).fill(-1);
    // 여는 텍스트와 그 닫는 텍스트가 같은 스택을 가리킨다.
    const parentheses: number[] = [];
    const brackets: number[] = [];
    const braces: number[] = [];
    const opens = new Map([['(', parentheses], ['[', brackets], ['{', braces]]);
    const closes = new Map([[')', parentheses], [']', brackets], ['}', braces]]);
    for (let index = 0; index < tokens.length; index++) {
      const text = tokens[index]!.text;
      const stack = opens.get(text);
      if (stack !== undefined) {
        stack.push(index);
        continue;
      }
      const open = closes.get(text)?.pop();
      if (open !== undefined) table[open] = index;
    }
    matchingTables.set(tokens, table);
  }
  return table;
}

/**
 * 짝 맞는 괄호 토큰을 찾는다.
 *
 * `open`이 `(`·`[`·`{` 토큰이면 토큰 열마다 한 번 만든 짝 표를 조회한다 — 여는
 * 괄호마다 끝까지 훑으면 닫히지 않은 괄호가 많은 파일에서 이차 시간이 든다. 그 밖의
 * 짝이나 시작점은 `open`부터 같은 종류만 세는 선형 탐색이다.
 */
export function findMatching(
  tokens: readonly JsToken[],
  open: number,
  openText: string,
  closeText: string,
): number | undefined {
  if (tokens[open]?.text === openText && bracketPairs.get(openText) === closeText) {
    const close = matchingTable(tokens)[open]!;
    return close === -1 ? undefined : close;
  }
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    const text = tokens[index]!.text;
    if (text === openText) depth++;
    else if (text === closeText) {
      depth--;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

/** 서로게이트 쌍의 앞 반쪽인지 본다. */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * 동적 표현식의 원문을 계약 필드가 허용하는 안전한 문자열로 바꾼다.
 *
 * 제어 문자는 공백으로 접고 길이를 제한해 원문 표현이 키 파싱을 깨지 않게 한다. 결과를 정하는 앞부분만 읽는다 — 겹겹이
 * 중첩된 식마다 원문 전체를 다시 훑으면 이차 시간이 든다.
 */
export function sanitizeExpression(expression: string): string {
  for (let length = 1_024; ; length *= 2) {
    const cleaned = expression.slice(0, length)
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // 서로게이트 쌍의 가운데에서 자르지 않는다. 짝 없는 반쪽은 계약이 거부한다.
    if (cleaned.length > 200) return `${cleaned.slice(0, isHighSurrogate(cleaned.charCodeAt(196)) ? 196 : 197)}...`;
    if (length >= expression.length) return cleaned;
  }
}
