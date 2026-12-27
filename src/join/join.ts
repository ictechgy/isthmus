import type {
  BridgeFact,
  BridgeFactsDocument,
  BridgeHandlerDependency,
  BridgeHandlerScope,
  BridgeLocation,
  BridgeMechanism,
  BridgePlatform,
  BridgeSymbol,
  BridgeSourceLanguage,
  BridgeTarget,
} from '../exchange/parse.ts';
import { compareStrings } from '../compare.ts';
import {
  bridgeReceiverPlatforms,
  isBridgeCallerDocument,
  isBridgeDomainDocument,
  isBridgeReceiverDocument,
  isChannelLimitationScope,
  type BridgeLimitationScope,
  type BridgeReceiverPlatform,
} from '../exchange/parse.ts';
import { normalizeRouteRange } from '../exchange/route-limitation-scope.ts';
import type { BridgeMessageTransport } from '../exchange/messages.ts';
import type { HttpMethod } from '../exchange/route-template.ts';
import type { RoutePathAnchor } from '../exchange/parse.ts';
import {
  isClientDocument,
  isDeclarationDocument,
  joinLinkRouteFacts,
  joinRouteFacts,
  RouteJoinInputError,
  RouteShadowBudgetError,
  RouteSuffixBudgetError,
  RouteExactBudgetError,
  type RouteJoinResult,
  type RouteLinkRule,
} from './route-join.ts';
import { MAX_ROUTE_EXACT_STEPS, MAX_ROUTE_SUFFIX_COMPARISONS } from './route-index.ts';
import { MAX_ROUTE_SHADOW_COMPARISONS } from './route-shadow.ts';
import { isDeclarationSideGap, MAX_ROUTE_SCOPE_COMPARISONS, RouteScopeBudgetError } from './route-limitation-scope.ts';

/**
 * http 증거 끝점의 route 정보다. 증거만 봐도 호출·선언·계약과 그 키를 구분할 수 있게 한다.
 *
 * authority·baseRef는 싣지 않는다. dynamic 사실은 원문을 싣지 않으므로 template이 없다.
 */
export interface RouteEndpointInfo {
  readonly kind: 'route-decl' | 'route-call' | 'route-contract';
  /** HTTP 동사(또는 decl의 `ANY`). 동사가 동적인 호출에는 없다. */
  readonly method?: string;
  readonly template?: string;
  readonly pathAnchor: RoutePathAnchor;
  readonly testSource?: true;
}

/** 한 언어 문서가 제공한 브리지 증거 위치다. */
export interface BridgeEndpoint {
  readonly platform: BridgePlatform;
  /** `relation-decl` 증거는 live catalog 객체라 소스 위치가 없을 수 있다. */
  readonly location?: BridgeLocation;
  readonly symbol?: BridgeSymbol;
  readonly sourceLanguage?: BridgeSourceLanguage;
  /**
   * 이름 경계 증거가 속한 해석 경로다. `react-native` 사실만 가질 수 있고
   * 생략은 `core`다. mechanism이 다른 호출·수신 쌍의 불일치 판정 근거다.
   */
  readonly mechanism?: BridgeMechanism;
  /**
   * 호출 API가 모듈 부재를 허용한다는 호출 측 증거다.
   * `module-import`에만 온다 — 부재 시 크래시가 아니라 `null` 반환이다.
   */
  readonly optional?: boolean;
  /** method-handle 분기 근거다. v2 handler 사실과 같은 형태를 공유한다. */
  readonly handlerScope?: BridgeHandlerScope;
  readonly dependencies?: readonly BridgeHandlerDependency[];
  /** http 증거에만 실린다. bridge·persistence 끝점의 직렬화는 그대로다. */
  readonly route?: RouteEndpointInfo;
}

/** 논리 채널 하나에 모인 양쪽 생성·등록 증거다. */
export interface MatchedChannel {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly creations: readonly BridgeEndpoint[];
  readonly registrations: readonly BridgeEndpoint[];
}

/** 등록을 찾지 못한 논리 채널과 모든 생성 증거다. */
export interface UnregisteredChannelCreation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly creations: readonly BridgeEndpoint[];
}

/** 생성을 찾지 못한 논리 채널과 모든 등록 증거다. */
export interface RegistrationWithoutCreation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly registrations: readonly BridgeEndpoint[];
}

/** 논리 메서드 하나에 모인 양쪽 호출·핸들러 증거다. */
export interface MatchedMethod {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly method: string;
  readonly invocations: readonly BridgeEndpoint[];
  readonly handlers: readonly BridgeEndpoint[];
}

/** 핸들러를 찾지 못한 논리 호출과 모든 호출 증거다. */
export interface UnhandledInvocation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly method: string;
  readonly invocations: readonly BridgeEndpoint[];
}

/**
 * 다른 수신 플랫폼에서는 처리되지만, 같은 채널을 등록한 수신 플랫폼 하나에서
 * 핸들러가 관찰되지 않은 match 메서드다.
 *
 * match 판정(`MatchedMethod`)은 그대로다. 한 메서드 키에 빠진 플랫폼마다 항목이 하나다.
 */
export interface PlatformUnhandledInvocation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly method: string;
  /** 채널을 등록했지만 이 메서드의 핸들러가 관찰되지 않은 수신 플랫폼이다. */
  readonly platform: BridgeReceiverPlatform;
  readonly invocations: readonly BridgeEndpoint[];
  /**
   * 빠진 플랫폼이 같은 채널에 남긴 등록 증거 중 위치 순 앞의 최대
   * `MAX_PLATFORM_REGISTRATION_EVIDENCE`개다. 같은 등록이 그 채널의 모든 메서드 항목에 반복되므로
   * 상한 없이 복사하면 출력이 메서드 수 × 등록 수로 커진다.
   */
  readonly registrations: readonly BridgeEndpoint[];
  /** 상한 때문에 싣지 않은 등록 증거 수다. 이슈의 같은 이름 필드(0이면 생략)로 그대로 옮긴다. */
  readonly omittedRegistrations: number;
  /** 다른 수신 플랫폼에서 관찰된 핸들러 증거다. */
  readonly handlers: readonly BridgeEndpoint[];
}

/** 호출자를 찾지 못한 논리 핸들러와 모든 네이티브 증거다. */
export interface HandlerWithoutInvocation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly method: string;
  readonly handlers: readonly BridgeEndpoint[];
}

/**
 * 논리 모듈·컴포넌트 이름 하나에 모인 호출 측·수신 측 증거다.
 *
 * 호출 측은 `module-import`·`component-require`, 수신 측은 `module-export`·
 * `component-export` 사실이다. `channel` 필드에는 RN 모듈·컴포넌트 이름이 든다.
 */
export interface MatchedBoundaryName {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly callers: readonly BridgeEndpoint[];
  readonly receivers: readonly BridgeEndpoint[];
}

/**
 * 수신 측 export를 찾지 못한 논리 이름과 모든 호출 측 증거다.
 *
 * `incompatibleReceivers`는 같은 이름으로 관찰됐지만 mechanism이 달라
 * 이 호출들에게 도달할 수 없는 수신 측 증거다. 이름이 아예 없는 경우와
 * 구분해 보고 층이 불일치 경고로 내린다.
 */
export interface UnexportedBoundaryName {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly callers: readonly BridgeEndpoint[];
  readonly incompatibleReceivers?: readonly BridgeEndpoint[];
}

/**
 * 호출 측 import·require를 찾지 못한 논리 이름과 모든 수신 측 증거다.
 *
 * `incompatibleCallers`는 같은 이름으로 관찰됐지만 mechanism이 달라
 * 이 수신들에게 도달할 수 없는 호출 측 증거다. 호출이 아예 없는 경우와
 * 구분해 보고 층이 불일치 경고로 내린다.
 */
export interface UnrequiredBoundaryName {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly receivers: readonly BridgeEndpoint[];
  readonly incompatibleCallers?: readonly BridgeEndpoint[];
}

/**
 * 생산 문서가 밝힌 분석 한계와 출처다.
 *
 * `target`은 이 한계를 신고한 문서의 브리지 메커니즘이다. 사실은 target별로만
 * 조인되므로, 보고서는 이 값으로 한계를 해당 target의 진단에만 귀속시킨다.
 * 사실이 없는 문서의 한계, 선언한 target을 신뢰할 수 없는 mixed-targets 문서의
 * 한계, 교차 입력 한계는 어느 target이 가려졌는지 특정할 수 없어 `null`이다.
 */
export interface JoinLimitation {
  readonly platform: BridgePlatform | 'cross-platform';
  readonly target: BridgeTarget | null;
  readonly tool: string;
  readonly message: string;
  readonly channels?: readonly string[];
  /**
   * http 문서의 한계에 붙은 경로 스코프다(GRAPH-EXCHANGE "http limitation 스코프"). 서버·계약 측 공백 접두사의
   * 한계만 원소를 싣고, 그 밖(호출 측·모르는 접두사)은 귀속되지 않은 호출 경로를 담을 수 있어 원소 수
   * (`withheldElements`)만 싣는다.
   */
  readonly routeScope?: JoinRouteScope;
  /** 소비자가 직접 센 한계에만 부여하며 생산 문서에서는 복사하지 않는다. */
  readonly origin?: 'consumer';
  /** 한계를 신고한 v2 문서의 transport다. 같은 문장도 transport마다 다른 공백이다. v1 문서와 소비자 한계에는 없다. */
  readonly transport?: BridgeMessageTransport;
}

/** 조인 한계에 싣는 http 경로 스코프다. 원소 배열은 중복 없이 문자열 순이다. */
export interface JoinRouteScope {
  readonly templates?: readonly string[];
  readonly templatePrefixes?: readonly string[];
  readonly templateSuffixes?: readonly string[];
  readonly methods?: readonly HttpMethod[];
  /** 원소를 싣지 않은 스코프의 경로 원소 수다. 이때 세 경로 필드는 없다. */
  readonly withheldElements?: number;
}

/** 논리 관계 이름 하나에 모인 코드 참조·스키마 선언 증거다. channel은 선언 측 한정 이름이다. */
export interface MatchedRelation {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly uses: readonly BridgeEndpoint[];
  readonly decls: readonly BridgeEndpoint[];
}

/** 선언을 찾지 못한 논리 관계 이름과 모든 코드 참조 증거다. */
export interface RelationUseWithoutDecl {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly uses: readonly BridgeEndpoint[];
}

/** 코드 참조를 찾지 못한 논리 관계 이름과 모든 선언 증거다. */
export interface RelationDeclWithoutUse {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly decls: readonly BridgeEndpoint[];
  /**
   * 모호한 비한정 사용의 후보라 실제로 쓰일 수 있는 선언이면 있다. 사용됨으로 세지는 않지만 미참조로 확정할 수도 없다.
   */
  readonly ambiguouslyUsed?: true;
}

/**
 * 비한정 이름이 여러 스키마의 선언과 동시에 맞아 어느 객체인지 추측하지 못한
 * 사용이다. match도 missing도 아니며 후보 한정 이름을 함께 낸다.
 */
export interface AmbiguousRelationUse {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly uses: readonly BridgeEndpoint[];
  readonly candidates: readonly string[];
}

/** 논리 (관계, 컬럼) 하나에 모인 참조·선언 증거다. channel은 선언 측 한정 관계다. */
export interface MatchedColumn {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly column: string;
  readonly uses: readonly BridgeEndpoint[];
  readonly decls: readonly BridgeEndpoint[];
}

/** 관계는 맞았지만 그 안에 컬럼 선언이 없는 참조다. */
export interface ColumnUseWithoutDecl {
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly column: string;
  readonly uses: readonly BridgeEndpoint[];
  /**
   * 사용 측 컬럼 이름이 원문인지 escape된 것인지 알 수 없어 선언과 대조하지 못했다(isAmbiguousColumnName). 선언이 없다는
   * 확정 근거가 아니다.
   */
  readonly ambiguousEncoding?: true;
}

/** 검증된 교환 문서들의 논리 조인 결과다. */
export interface BridgeJoinResult {
  readonly deferred: boolean;
  /** 입력 문서 전체가 관찰한 fact 수다. 조인 여부와 무관한 관찰량이다. */
  readonly observedFacts: number;
  readonly matchedChannels: readonly MatchedChannel[];
  readonly unregisteredChannelCreations: readonly UnregisteredChannelCreation[];
  readonly registrationsWithoutCreations: readonly RegistrationWithoutCreation[];
  readonly matchedMethods: readonly MatchedMethod[];
  readonly unhandledInvocations: readonly UnhandledInvocation[];
  readonly handlersWithoutInvocations: readonly HandlerWithoutInvocation[];
  readonly matchedModules: readonly MatchedBoundaryName[];
  readonly moduleImportsWithoutExports: readonly UnexportedBoundaryName[];
  readonly moduleExportsWithoutImports: readonly UnrequiredBoundaryName[];
  readonly matchedComponents: readonly MatchedBoundaryName[];
  readonly componentRequiresWithoutExports: readonly UnexportedBoundaryName[];
  readonly componentExportsWithoutRequires: readonly UnrequiredBoundaryName[];
  readonly matchedRelations: readonly MatchedRelation[];
  readonly relationUsesWithoutDecls: readonly RelationUseWithoutDecl[];
  readonly ambiguousRelationUses: readonly AmbiguousRelationUse[];
  readonly relationDeclsWithoutUses: readonly RelationDeclWithoutUse[];
  readonly matchedColumns: readonly MatchedColumn[];
  readonly columnUsesWithoutDecls: readonly ColumnUseWithoutDecl[];
  /** target `http` 문서가 있을 때만 실린다. 없으면 기존 결과와 같은 모양이다. */
  readonly routes?: RouteJoinResult;
  readonly limitations: readonly JoinLimitation[];
}

/** 한 번의 조인에서 허용하는 최대 생산 문서 수다. */
export const MAX_DOCUMENTS_PER_JOIN = 256;

/** 함께 조인할 입력 문서 집합이 논리 계약을 위반했음을 나타낸다. */
export class BridgeJoinValidationError extends Error {
  /** 입력 경로를 노출하지 않는 안전한 메시지를 보존한다. */
  constructor(message: string) {
    super(message);
    this.name = 'BridgeJoinValidationError';
  }
}

/**
 * 조인 입력 구성 검사 방식이다.
 *
 * `strict`(기본)는 check·query 등 진단 명령의 도메인별 구성 요건(호출 측·수신 측 문서가 모두
 * 있어야 함)을 적용한다. 한쪽만 관찰한 입력을 불일치로 오독하지 않기 위해서다. `trace`는
 * 미관찰을 진단으로 바꾸지 않고 trace gap으로만 보고하는 소비자용이다 — 한쪽 문서가 없어도
 * 조인은 하되, 빠진 쪽을 호출자가 gap으로 밝혀야 한다. 매칭 규칙 자체는 두 방식이 같다.
 */
export type JoinComposition = 'strict' | 'trace';

/** 조인 선택 사항이다. */
export interface JoinOptions {
  readonly composition?: JoinComposition;
  /**
   * workspace link 하나를 조인한다(`trace` 구성 전용). 문서의 project가 member마다 달라도 되며 —
   * 호출자가 member 단위로 project를 검사한다 — http 귀속은 link 규칙이 정한다.
   */
  readonly link?: RouteLinkRule;
  /**
   * 테스트 소스 서버 선언(`testSource`)을 결합하지 않는다. 그 선언의 service는 여전히 scope를 정한다. `link`가 있으면
   * 쓰지 않는다(link 규칙의 `includesDeclaration`이 정한다).
   */
  readonly excludeTestDeclarations?: boolean;
}

/** 위치가 아니라 문자열 키로 검증된 교환 문서를 조인한다. */
export function joinBridgeDocuments(
  documents: readonly BridgeFactsDocument[],
  options: JoinOptions = {},
): BridgeJoinResult {
  if (documents.length > MAX_DOCUMENTS_PER_JOIN) {
    throw new BridgeJoinValidationError(
      `Bridge join exceeds the ${MAX_DOCUMENTS_PER_JOIN} document limit.`,
    );
  }
  if (options.link !== undefined && options.composition !== 'trace') {
    throw new Error('A workspace link join requires the trace composition.');
  }
  // link 조인은 여러 member(project)의 문서를 함께 받는다. project 일치는 호출자가 member마다 검사했다.
  if (options.link === undefined) validateProjects(documents);
  // trace 구성은 빠진 측을 gap으로 보고하므로 구성 요건을 여기서 강제하지 않는다.
  if (options.composition !== 'trace') validatePlatformComposition(documents);
  const observedFacts = documents.reduce(
    (total, document) => total + document.facts.length,
    0,
  );
  // 보류 판정을 route 조인보다 먼저 한다. 보류된 입력에서 route 조인의 귀속·예산 오류가 먼저
  // 던져지면 실제 원인(mixed-targets)이 다른 문구로 가려진다. 보류 결과는 출력되지 않으므로
  // route 계수 한계 없이 입력 한계만 전달한다.
  if (documents.some(hasMixedTargets)) {
    return emptyJoinResult(collectLimitations(documents, []), observedFacts);
  }
  const routes = joinRoutes(documents, options);
  const limitations = collectLimitations(documents, routes?.limitations ?? []);
  const groups = collectChannelGroups(documents);
  const matchedChannels = [...groups.values()]
    .filter((group) => group.creations.length > 0 && group.registrations.length > 0)
    .sort(compareChannels);
  const unregisteredChannelCreations = [...groups.values()]
    .filter((group) => group.creations.length > 0 && group.registrations.length === 0)
    .map(({ target, channel, creations }) => ({ target, channel, creations }))
    .sort(compareChannels);
  const registrationsWithoutCreations = [...groups.values()]
    .filter((group) => group.registrations.length > 0 && group.creations.length === 0)
    .map(({ target, channel, registrations }) => ({
      target,
      channel,
      registrations,
    }))
    .sort(compareChannels);
  const methodGroups = collectMethodGroups(documents);
  const matchedMethods = [...methodGroups.values()]
    .filter((group) => group.invocations.length > 0 && group.handlers.length > 0)
    .sort(compareMethodKeys);
  const unhandledInvocations = [...methodGroups.values()]
    .filter((group) => group.invocations.length > 0 && group.handlers.length === 0)
    .map(({ target, channel, method, invocations }) => ({
      target,
      channel,
      method,
      invocations,
    }))
    .sort(compareMethodKeys);
  const handlersWithoutInvocations = [...methodGroups.values()]
    .filter((group) => group.handlers.length > 0 && group.invocations.length === 0)
    .map(({ target, channel, method, handlers }) => ({
      target,
      channel,
      method,
      handlers,
    }))
    .sort(compareMethodKeys);
  const moduleGroups = collectNameGroups(documents, 'module-import', 'module-export');
  const componentGroups = collectNameGroups(documents, 'component-require', 'component-export');
  const moduleNames = classifyNameGroups(moduleGroups, 'module-import');
  const componentNames = classifyNameGroups(componentGroups, 'component-require');
  const relations = joinRelationFacts(documents);
  return {
    deferred: false,
    observedFacts,
    matchedChannels,
    unregisteredChannelCreations,
    registrationsWithoutCreations,
    matchedMethods,
    unhandledInvocations,
    handlersWithoutInvocations,
    matchedModules: moduleNames.matched,
    moduleImportsWithoutExports: moduleNames.unexported,
    moduleExportsWithoutImports: moduleNames.unrequired,
    matchedComponents: componentNames.matched,
    componentRequiresWithoutExports: componentNames.unexported,
    componentExportsWithoutRequires: componentNames.unrequired,
    matchedRelations: relations.matchedRelations,
    relationUsesWithoutDecls: relations.relationUsesWithoutDecls,
    ambiguousRelationUses: relations.ambiguousRelationUses,
    relationDeclsWithoutUses: relations.relationDeclsWithoutUses,
    matchedColumns: relations.matchedColumns,
    columnUsesWithoutDecls: relations.columnUsesWithoutDecls,
    ...(routes === undefined ? {} : { routes }),
    limitations,
  };
}

/**
 * http 문서가 있으면 route 조인을 실행한다. 없으면 undefined라 기존 결과 모양이 그대로다.
 *
 * mixed-targets 보류는 호출자가 결과를 버리므로 여기서 따로 막지 않는다. 귀속 규칙 위반과
 * suffix·정확 매칭·가림·한계 스코프 예산 초과는 원인과 해결 방향을 담은 입력 오류로 바꾼다.
 */
function joinRoutes(documents: readonly BridgeFactsDocument[], options: JoinOptions): RouteJoinResult | undefined {
  if (!documents.some(({ target }) => target === 'http')) return undefined;
  try {
    const { link, excludeTestDeclarations = false } = options;
    return link === undefined
      ? joinRouteFacts(documents, compareEndpoints, excludeTestDeclarations)
      : joinLinkRouteFacts(documents, link, compareEndpoints);
  } catch (error) {
    if (error instanceof RouteJoinInputError) throw new BridgeJoinValidationError(error.message);
    if (error instanceof RouteSuffixBudgetError) {
      throw new BridgeJoinValidationError(
        `Http suffix matching exceeds ${MAX_ROUTE_SUFFIX_COMPARISONS} comparisons; narrow the inputs `
        + '(fewer base-anchored calls or declarations per join) and retry. No partial result is emitted.',
      );
    }
    if (error instanceof RouteExactBudgetError) {
      throw new BridgeJoinValidationError(
        `Http exact route matching exceeds ${MAX_ROUTE_EXACT_STEPS} steps; narrow the inputs `
        + '(fewer fully dynamic call paths such as /{}/{}, or fewer declarations per join) and retry. '
        + 'No partial result is emitted.',
      );
    }
    if (error instanceof RouteShadowBudgetError) {
      throw new BridgeJoinValidationError(
        `Http registration-order shadow analysis exceeds ${MAX_ROUTE_SHADOW_COMPARISONS} comparisons; split the `
        + 'registration-order documents (fewer declarations per order group or per join) and retry. No partial result is emitted.',
      );
    }
    if (error instanceof RouteScopeBudgetError) {
      throw new BridgeJoinValidationError(
        `Http limitation scope matching exceeds ${MAX_ROUTE_SCOPE_COMPARISONS} comparisons; narrow the scoped `
        + 'templates (fewer or more specific elements per limitation) or the inputs and retry. No partial result is emitted.',
      );
    }
    throw error;
  }
}

/** 입력 한계 때문에 조인 전체가 보류된 결과인지 확인한다. */
export function isBridgeJoinDeferred(joined: BridgeJoinResult): boolean {
  return joined.deferred;
}

/** 한 번의 조인 입력이 정확히 하나의 project를 기술하는지 검증한다. */
function validateProjects(documents: readonly BridgeFactsDocument[]): void {
  if (new Set(documents.map(({ project }) => project)).size > 1) {
    throw new BridgeJoinValidationError(
      'Bridge documents must describe the same project; regenerate them from one project root.',
    );
  }
}

/** 호출 측·수신 측 문서가 모두 있어야 경계 사실로 조인할 수 있다 — 도메인별로 검사한다. */
function validatePlatformComposition(
  documents: readonly BridgeFactsDocument[],
): void {
  // 사실이 없는 sql 문서(target null)는 persistence 도메인을 만들지 않는다 —
  // 선언이 없는 카탈로그가 bridge-only 조인을 막는 일이 없게 한다. 파싱이
  // `target null ⟺ facts 빈`을 강제하므로(`parse.ts`의 target 검사) target만
  // 보면 되고, 사실 있는 null-target 문서는 여기 도달하기 전에 거절된다.
  const hasPersistenceDomain = documents.some(
    (document) => document.target === 'persistence',
  );
  // http 도메인은 target으로만 성립한다. http 문서는 bridge·persistence 어느 쪽 요건도
  // 채우지 않는다(`isBridgeDomainDocument`가 target http를 bridge에서 뺀다).
  const hasHttpDomain = documents.some((document) => document.target === 'http');
  // bridge 역할은 platform이 아니라 명시 규칙(`isBridgeDomainDocument`)으로 정한다 —
  // kotlin·swift·dart persistence 문서가 bridge 호출·수신 요건을 채우지 못하게 한다.
  const bridgeDocuments = documents.filter(isBridgeDomainDocument);
  // 다른 도메인이 없으면(도메인이 하나도 성립하지 않는 입력 포함) bridge 구성 규칙을
  // 그대로 적용하고, 혼합 입력이면 bridge 문서가 있을 때만 적용한다.
  if ((!hasPersistenceDomain && !hasHttpDomain) || bridgeDocuments.length > 0) {
    validateBridgeComposition(bridgeDocuments, hasPersistenceDomain);
  }
  if (hasHttpDomain) validateHttpComposition(documents);
  if (!hasPersistenceDomain) return;
  // persistence 도메인: sql 선언 문서 하나와, 이 경계를 실제로 스캔한
  // (target이 persistence인) 비sql 호출 측 문서 하나를 요구한다. target이
  // null인 문서는 이 도메인의 호출 측으로 세지 않는다 — 스키마 경계를
  // 보지 않은 문서를 "참조 없음"으로 읽으면 모든 선언이 거짓 미사용이 된다.
  const hasSqlDecls = documents.some(({ platform }) => platform === 'sql');
  const hasPersistenceCaller = documents.some(
    (document) => document.target === 'persistence' && document.platform !== 'sql',
  );
  if (!hasSqlDecls || !hasPersistenceCaller) {
    throw new BridgeJoinValidationError(
      'Persistence documents must include at least one sql declaration document '
      + 'and one non-sql caller document with the persistence target; run a producer for the missing side.',
    );
  }
}

/**
 * bridge 도메인 문서에 호출 측과 수신 측이 각각 하나 이상 있는지 검사한다.
 *
 * persistence 입력과 섞였는데 bridge 문서가 모두 사실 0건(target null)이면, 대개
 * kartograph·cartograph·dartograph `schema`가 관계 사용을 하나도 찾지 못한 문서다.
 * 사실이 없으면 target을 실을 수 없어 bridge 문서와 구분되지 않으므로, 일반 문구
 * 대신 그 원인을 알려 빈 문서를 빼거나 빠진 bridge 쪽을 생산하게 한다.
 */
function validateBridgeComposition(
  bridgeDocuments: readonly BridgeFactsDocument[],
  hasPersistenceDomain: boolean,
): void {
  const hasCaller = bridgeDocuments.some(isBridgeCallerDocument);
  const hasReceiver = bridgeDocuments.some(isBridgeReceiverDocument);
  if (hasCaller && hasReceiver) {
    validateBridgeTargetComposition(bridgeDocuments);
    return;
  }
  const requirement = 'Bridge documents must include at least one caller platform (dart, js) document '
    + 'and one receiver platform (swift, kotlin) document; ';
  if (hasPersistenceDomain && bridgeDocuments.every(({ target }) => target === null)) {
    throw new BridgeJoinValidationError(
      `${requirement}every bridge-platform document here has no facts, and a document without facts `
      + 'carries a null target that counts as a bridge document even when a persistence producer wrote it. '
      + 'Remove the empty document or run a producer for the missing bridge side.',
    );
  }
  throw new BridgeJoinValidationError(`${requirement}run a producer for the missing side.`);
}

/**
 * 사실이 있는 bridge target마다 호출 측과 수신 측 문서가 각각 하나 이상 있는지 검사한다.
 *
 * 사실은 target별로만 조인되므로, flutter 호출 측과 react-native 수신 측만 있는 입력은 플랫폼 기준 요건을 채워도
 * 어느 target도 양쪽을 갖지 못해 한쪽 관찰 전부를 경계 불일치로 오독한다. 사실 0건 문서(target null)는 어느 target을
 * 스캔했는지 실을 수 없으므로 기존처럼 모든 target의 근거로 센다. mixed-targets 문서의 target은 대표값일 뿐이라
 * 이 검사를 하지 않는다 — 그 입력은 조인 전체가 보류된다.
 */
function validateBridgeTargetComposition(bridgeDocuments: readonly BridgeFactsDocument[]): void {
  if (bridgeDocuments.some(hasMixedTargets)) return;
  const sides = (predicate: (document: BridgeFactsDocument) => boolean, target: BridgeTarget) =>
    bridgeDocuments.some((document) => predicate(document) && (document.target === null || document.target === target));
  const targets = [...new Set(bridgeDocuments.flatMap(({ target }) => (target === null ? [] : [target])))]
    .sort(compareStrings);
  const missing = targets.flatMap((target) => [
    ...(sides(isBridgeCallerDocument, target) ? [] : [`${target} has no caller document`]),
    ...(sides(isBridgeReceiverDocument, target) ? [] : [`${target} has no receiver document`]),
  ]);
  if (missing.length === 0) return;
  throw new BridgeJoinValidationError(
    'Bridge documents must include a caller platform (dart, js) document and a receiver platform (swift, kotlin) '
    + `document for each target; ${joinWithAnd(missing)}. A zero-fact document (target null) counts for every target. `
    + 'Run a producer for the missing side or pass only the documents of targets that have both sides.',
  );
}

/** 사람이 읽는 목록을 `a`, `a and b`, `a, b and c` 형태로 잇는다. */
function joinWithAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
}

/**
 * http 도메인 입력에 선언 측과 호출 측 문서가 각각 하나 이상 있는지 검사한다.
 *
 * 선언 측은 route-decl·route-contract 사실이 있거나 roles에 server가 있는 문서, 호출 측은
 * roles에 client가 있는 문서다. 사실 0건 문서도 roles로 "스캔했으나 없음"을 밝히면 센다.
 * 예외는 호출 측 없이 decl과 contract만 비교하는 드리프트 입력이다 — 이때는 route-decl을
 * 스캔한 서버 문서와 openapi 문서가 모두 있어야 한다.
 */
function validateHttpComposition(documents: readonly BridgeFactsDocument[]): void {
  const http = documents.filter(({ target }) => target === 'http');
  const declarations = http.filter(isDeclarationDocument);
  if (declarations.length > 0 && http.some(isClientDocument)) return;
  const driftMode = declarations.some(({ platform }) => platform === 'openapi') &&
    declarations.some(({ platform, roles }) => platform !== 'openapi' && (roles?.includes('server') ?? false));
  if (driftMode) return;
  throw new BridgeJoinValidationError(
    'Http documents must include at least one declaration-side document (route-decl or route-contract '
    + 'facts, or roles with "server") and one caller-side document (roles with "client"); '
    + 'run a producer for the missing side or pass a zero-fact document that declares its roles.',
  );
}

/** 사실별 target이 없는 혼합 문서인지 확인한다. 조인 보류와 surface 내보내기가 같은 판정을 쓴다. */
export function hasMixedTargets(document: BridgeFactsDocument): boolean {
  // 단어 경계로 판정한다. 낱말 안에 붙은 표기("non-mixed-targets workspaces",
  // "mixed-targets-like")는 문구 변형이 아니라 다른 낱말이라 보류의 근거가 못 된다.
  // 앞 공백·대소문자·콜론 누락 변형은 계속 보수적으로 인정한다.
  return document.limitations.some((message) =>
    mixedTargetToken.test(message),
  );
}

/** 문구 변형을 인정하는 mixed-targets 토큰 경계다. */
const mixedTargetToken = /(?<![\w-])mixed-targets(?![\w-])/i;

/**
 * 한계를 귀속시킬 target을 결정한다.
 *
 * mixed-targets 문서의 선언 target은 대표값일 뿐 사실별 메커니즘을 복원할 수
 * 없으므로, 그 문서의 한계와 조인 제외 사실 계수는 귀속 없이(null) 남긴다.
 * 귀속을 잃어도 관찰 자체는 보존해야 한다.
 */
function limitationTarget(document: BridgeFactsDocument): BridgeTarget | null {
  return hasMixedTargets(document) ? null : document.target;
}

/**
 * v1 사실이 없는 입력에서 v2 전용 보고를 만들 때 쓰는 빈 결과다.
 *
 * 조인을 보류하지 않는다 — 사실이 아예 없었을 뿐이므로 보류와 구분한다.
 */
export function emptyBridgeJoinResult(): BridgeJoinResult {
  return {
    deferred: false,
    observedFacts: 0,
    matchedChannels: [],
    unregisteredChannelCreations: [],
    registrationsWithoutCreations: [],
    matchedMethods: [],
    unhandledInvocations: [],
    handlersWithoutInvocations: [],
    matchedModules: [],
    moduleImportsWithoutExports: [],
    moduleExportsWithoutImports: [],
    matchedComponents: [],
    componentRequiresWithoutExports: [],
    componentExportsWithoutRequires: [],
    matchedRelations: [],
    relationUsesWithoutDecls: [],
    ambiguousRelationUses: [],
    relationDeclsWithoutUses: [],
    matchedColumns: [],
    columnUsesWithoutDecls: [],
    limitations: [],
  };
}

/** 안전하게 조인을 보류하면서 입력 한계만 전달한다. 관찰량은 보존한다. */
function emptyJoinResult(
  limitations: readonly JoinLimitation[],
  observedFacts: number,
): BridgeJoinResult {
  return {
    deferred: true,
    observedFacts,
    matchedChannels: [],
    unregisteredChannelCreations: [],
    registrationsWithoutCreations: [],
    matchedMethods: [],
    unhandledInvocations: [],
    handlersWithoutInvocations: [],
    matchedModules: [],
    moduleImportsWithoutExports: [],
    moduleExportsWithoutImports: [],
    matchedComponents: [],
    componentRequiresWithoutExports: [],
    componentExportsWithoutRequires: [],
    matchedRelations: [],
    relationUsesWithoutDecls: [],
    ambiguousRelationUses: [],
    relationDeclsWithoutUses: [],
    matchedColumns: [],
    columnUsesWithoutDecls: [],
    limitations,
  };
}

/** 입력 limitation에 생산 플랫폼과 도구 이름을 붙이고 조인하지 못한 사실을 함께 센다. */
function collectLimitations(
  documents: readonly BridgeFactsDocument[],
  routeLimitations: readonly JoinLimitation[],
): JoinLimitation[] {
  const limitations: JoinLimitation[] = documents.flatMap((document) => {
    const scopes = new Map(document.limitationScopes?.map((scope) => [scope.limitationIndex, scope]));
    return document.limitations.map((message, index) => {
      const scope = scopes.get(index);
      return {
        platform: document.platform,
        target: limitationTarget(document),
        tool: document.tool.name,
        message,
        ...limitationScopeFields(message, scope),
      };
    });
  });
  limitations.push(...unjoinedFactLimitations(documents), ...routeLimitations, ...caseFoldedRelationLimitations(documents));
  const freshness = freshnessLimitation(documents);
  if (freshness !== undefined) limitations.push(freshness);
  return limitations.sort(compareLimitations);
}

/**
 * 한계 하나의 스코프 출력 필드다. 채널 스코프는 `channels`, http 경로 스코프는 `routeScope`다.
 *
 * 경로 스코프는 서버·계약 측 공백 접두사일 때만 원소를 싣는다. 호출 측·모르는 접두사의 스코프는 귀속되지
 * 않은 호출의 경로를 담을 수 있어(생산자는 귀속을 모른다) 원소 수와 method만 싣는다.
 */
function limitationScopeFields(message: string, scope: BridgeLimitationScope | undefined):
  Pick<JoinLimitation, 'channels' | 'routeScope'> {
  if (scope === undefined) return {};
  if (isChannelLimitationScope(scope)) return { channels: scope.channels };
  const range = normalizeRouteRange(scope);
  if (isDeclarationSideGap(message)) return { routeScope: range };
  const elements = (range.templates?.length ?? 0) + (range.templatePrefixes?.length ?? 0) +
    (range.templateSuffixes?.length ?? 0);
  return { routeScope: { ...(range.methods === undefined ? {} : { methods: range.methods }), withheldElements: elements } };
}

/**
 * 조인에서 제외한 사실을 isthmus 자신의 관찰 한계로 남긴다.
 *
 * 생산자가 같은 사실을 limitation으로 신고하지 않아도, 또는 신고한 개수가 실제와
 * 달라도 관찰 공백이 보고서에서 사라지지 않아야 한다. 교환 계약은 이 사실들을
 * 세도록 요구하지만 문서의 limitation 문자열은 생산자의 자발적인 신고라
 * 소비자가 신뢰의 근거로 삼을 수 없다.
 */
function unjoinedFactLimitations(
  documents: readonly BridgeFactsDocument[],
): JoinLimitation[] {
  return [
    ...unjoinedLimitations(
      documents,
      isUnjoinedDynamicChannel,
      'unjoined-dynamic-channels',
      'channel facts with a non-literal name',
    ),
    ...unjoinedLimitations(
      documents,
      isUnjoinedDynamicMethod,
      'unjoined-dynamic-methods',
      'method facts with a non-literal name',
    ),
    ...unjoinedLimitations(
      documents,
      isUnattributedHandler,
      'unjoined-unattributed-handlers',
      'method handler facts without a channel',
    ),
    ...unjoinedLimitations(
      documents,
      isUnjoinedDynamicImport,
      'unjoined-dynamic-imports',
      'module import or component require facts with a non-literal name',
    ),
    ...unjoinedLimitations(
      documents,
      isUnjoinedDynamicRelation,
      'unjoined-dynamic-relations',
      'relation use facts with a non-literal name',
    ),
    ...unjoinedLimitations(
      documents.filter(({ platform }) => platform === 'dart'),
      isAmbiguousDartColumnUse,
      'ambiguous-column-encoding',
      'column use facts whose name may be raw or percent-escaped',
    ).map((limitation) => ({ ...limitation, channels: ambiguousColumnRelations(documents, limitation) })),
    ...unjoinedLimitations(
      documents,
      isUnjoinedDynamicExport,
      'unjoined-dynamic-exports',
      'module or component export facts with a non-literal name',
    ),
  ];
}

/** 접은 관계 선언 한계에 예로 싣는 이름 수다. 나머지는 개수로만 남긴다. */
const MAX_CASE_FOLDED_EXAMPLES = 3;

/**
 * 철자가 다른 관계 수준 선언을 조인 키(소문자 접기·escape 해제)가 한 그룹으로 합친 수를 플랫폼·target별로 센다.
 *
 * 인용 식별자는 데이터베이스에서 대소문자를 구분할 수 있는데 조인은 방언 규칙 차이를 흡수하려고 접는다. 접힌
 * 그룹에서는 한 철자 선언의 미사용이 다른 철자의 사용에 가려지므로, 접은 사실을 관찰로 남긴다. 같은 철자가
 * 반복된 것은 접은 것이 아니다. 예는 그룹의 대표(최소) 철자 순으로 [MAX_CASE_FOLDED_EXAMPLES]개까지 싣는다.
 */
function caseFoldedRelationLimitations(documents: readonly BridgeFactsDocument[]): JoinLimitation[] {
  const groups = new Map<string, { platform: BridgePlatform; target: BridgeTarget | null; spellings: Map<string, Set<string>> }>();
  for (const document of documents) {
    if (document.target !== 'persistence') continue;
    const target = limitationTarget(document);
    const attribution = JSON.stringify([document.platform, target]);
    const entry = groups.get(attribution) ?? { platform: document.platform, target, spellings: new Map() };
    for (const fact of document.facts) {
      if (fact.kind !== 'relation-decl' || fact.dynamic || typeof fact.channel !== 'string' || fact.method !== undefined) continue;
      const key = normalizeRelationKey(fact.channel);
      entry.spellings.set(key, (entry.spellings.get(key) ?? new Set()).add(fact.channel));
    }
    groups.set(attribution, entry);
  }
  return [...groups.values()].flatMap(({ platform, target, spellings }) => {
    const folded = [...spellings.values()].filter((names) => names.size > 1)
      .map((names) => [...names].sort(compareStrings)[0]!).sort(compareStrings);
    if (folded.length === 0) return [];
    const examples = folded.slice(0, MAX_CASE_FOLDED_EXAMPLES).join(', ')
      + (folded.length > MAX_CASE_FOLDED_EXAMPLES ? ', ...' : '');
    return [{
      platform, target, tool: 'isthmus', origin: 'consumer' as const,
      message: `case-folded-relations: ${folded.length} relation declarations merge spellings that differ only in case `
        + `or escaping (${examples}); they are joined as one relation, which is wrong only where the database `
        + 'keeps them distinct (such as case-sensitive quoted identifiers)',
    }];
  });
}

/** 조건에 맞는 사실 수를 플랫폼·target별로 세어 한계 문장으로 바꾼다. */
function unjoinedLimitations(
  documents: readonly BridgeFactsDocument[],
  matchesFact: (fact: BridgeFact) => boolean,
  prefix: string,
  subject: string,
): JoinLimitation[] {
  return countFactsByPlatformTarget(documents, matchesFact).map(
    ({ platform, target, count }) => ({
      platform,
      target,
      tool: 'isthmus',
      origin: 'consumer',
      message: `${prefix}: ${count} ${subject} were not joined`,
    }),
  );
}

/**
 * 주어진 조건의 서로 다른 사실 수를 생산 플랫폼·target별로 모은다.
 *
 * 사실은 target별로만 조인되므로 다른 target의 사실을 한 한계로 합산하면
 * 관찰 공백의 귀속이 사라진다. mixed-targets 문서의 사실은 귀속 없이(null)
 * 센다. 사실이 없는 문서는 교환 계약상 target이 null이고 사실도 없으므로
 * 여기에서 자연스럽게 제외된다.
 */
function countFactsByPlatformTarget(
  documents: readonly BridgeFactsDocument[],
  matchesFact: (fact: BridgeFact) => boolean,
): Array<{
  platform: BridgePlatform;
  target: BridgeTarget | null;
  count: number;
}> {
  const distinctFacts = new Map<
    string,
    {
      platform: BridgePlatform;
      target: BridgeTarget | null;
      keys: Set<string>;
    }
  >();
  for (const document of documents) {
    const target = limitationTarget(document);
    // BridgeTarget은 닫힌 어휘라 문자열화된 null과 충돌하지 않는다.
    const groupKey = `${document.platform}\u0000${target}`;
    for (const fact of document.facts) {
      if (!matchesFact(fact)) continue;
      const group = distinctFacts.get(groupKey) ?? {
        platform: document.platform,
        target,
        keys: new Set<string>(),
      };
      group.keys.add(unjoinedFactKey(fact));
      distinctFacts.set(groupKey, group);
    }
  }
  return [...distinctFacts.values()].map(({ platform, target, keys }) => ({
    platform,
    target,
    count: keys.size,
  }));
}

/**
 * 같은 위치의 중복 사실을 한 번만 세는 키를 만든다.
 *
 * 위치 기준은 증거 dedup과 같지만 symbol은 비교하지 않아, 같은 위치의 서로
 * 다른 symbol은 하나로 센다. `channel`은 null일 수 있어 구분자 결합 대신
 * JSON으로 만든다. 그래야 미귀속 핸들러와 이름이 `null`인 채널의 사실이
 * 같은 키로 합쳐지지 않는다.
 */
function unjoinedFactKey(fact: BridgeFact): string {
  const location = fact.location;
  return JSON.stringify([
    fact.kind,
    fact.channel,
    fact.method ?? null,
    location?.path ?? null,
    location?.line ?? null,
    location?.column ?? null,
  ]);
}

/** 이름이 리터럴이 아니어서 조인하지 못한 채널 사실인지 확인한다. */
function isUnjoinedDynamicChannel(fact: BridgeFact): boolean {
  return (
    fact.dynamic &&
    (fact.kind === 'channel-create' || fact.kind === 'channel-register')
  );
}

/** 이름이 리터럴이 아니어서 조인하지 못한 메서드 사실인지 확인한다. */
function isUnjoinedDynamicMethod(fact: BridgeFact): boolean {
  return (
    fact.dynamic &&
    (fact.kind === 'method-invoke' || fact.kind === 'method-handle')
  );
}

/**
 * 어느 채널에 속하는지 몰라 조인하지 못한 핸들러 사실인지 확인한다.
 *
 * dynamic 사실은 위에서 이미 세므로 여기서 다시 세지 않는다.
 */
function isUnattributedHandler(fact: BridgeFact): boolean {
  return fact.kind === 'method-handle' && fact.channel === null && !fact.dynamic;
}

/** 이름이 리터럴이 아니어서 조인하지 못한 모듈 import·컴포넌트 require 사실인지 확인한다. */
function isUnjoinedDynamicImport(fact: BridgeFact): boolean {
  return (
    fact.dynamic &&
    (fact.kind === 'module-import' || fact.kind === 'component-require')
  );
}

/** 이름이 리터럴이 아니어서 조인하지 못한 모듈·컴포넌트 export 사실인지 확인한다. */
function isUnjoinedDynamicExport(fact: BridgeFact): boolean {
  return (
    fact.dynamic &&
    (fact.kind === 'module-export' || fact.kind === 'component-export')
  );
}

/** 뜻이 갈리는 컬럼을 쓴 관계 이름이다. 한계가 다른 관계의 판정에 닿지 않게 범위로 싣는다. */
function ambiguousColumnRelations(
  documents: readonly BridgeFactsDocument[],
  { platform, target }: Pick<JoinLimitation, 'platform' | 'target'>,
): string[] {
  const relations = new Set(documents.filter((document) => document.platform === platform && limitationTarget(document) === target)
    .flatMap(({ facts }) => facts.flatMap((fact) => (isAmbiguousDartColumnUse(fact) && fact.channel !== null ? [fact.channel] : []))));
  return [...relations].sort(compareStrings);
}

/** 관계 이름이 리터럴이 아니어서 조인하지 못한 코드 참조 사실인지 확인한다. */
function isUnjoinedDynamicRelation(fact: BridgeFact): boolean {
  return fact.dynamic && fact.kind === 'relation-use';
}

/** dart 문서의 컬럼 이름이 원문인지 escape된 것인지 정할 수 없어 선언과 대조하지 않은 사실인지 확인한다. */
function isAmbiguousDartColumnUse(fact: BridgeFact): boolean {
  return fact.kind === 'relation-use' && !fact.dynamic && fact.method !== undefined && isAmbiguousColumnName('dart', fact.method);
}

/** 생성 시각 차이가 하루를 넘을 때 교차 입력 한계를 만든다. */
function freshnessLimitation(
  documents: readonly BridgeFactsDocument[],
): JoinLimitation | undefined {
  if (documents.length < 2) return undefined;
  let earliest = Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;
  for (const document of documents) {
    const timestamp = Date.parse(document.generatedAt);
    earliest = Math.min(earliest, timestamp);
    latest = Math.max(latest, timestamp);
  }
  const difference = latest - earliest;
  if (difference <= millisecondsPerDay) return undefined;
  const hours = Math.round(difference / millisecondsPerHour);
  return {
    platform: 'cross-platform',
    target: null,
    tool: 'isthmus',
    origin: 'consumer',
    message: `input-freshness: bridge documents differ by ${hours} hours`,
  };
}

/** limitation을 플랫폼·target·도구·문장 순으로 고정한다. */
export function compareLimitations(left: JoinLimitation, right: JoinLimitation): number {
  return (
    compareStrings(left.platform, right.platform) ||
    compareTargets(left.target, right.target) ||
    compareStrings(left.tool, right.tool) ||
    compareStrings(left.message, right.message) ||
    compareOptionalStrings(left.origin, right.origin) ||
    compareStrings(JSON.stringify(left.channels ?? null), JSON.stringify(right.channels ?? null)) ||
    compareStrings(JSON.stringify(left.routeScope ?? null), JSON.stringify(right.routeScope ?? null)) ||
    compareOptionalStrings(left.transport, right.transport)
  );
}

/** target을 문자열 순으로 고정하고 귀속이 없는(null) 한계를 뒤에 둔다. */
function compareTargets(
  left: BridgeTarget | null,
  right: BridgeTarget | null,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return compareStrings(left, right);
}

/** 메서드 키별로 호출과 핸들러 증거를 모은다. */
function collectMethodGroups(
  documents: readonly BridgeFactsDocument[],
): Map<string, MutableMethodGroup> {
  const groups = new Map<string, MutableMethodGroup>();
  for (const document of documents) collectDocumentMethods(document, groups);
  for (const group of groups.values()) {
    sortUniqueEndpoints(group.invocations);
    sortUniqueEndpoints(group.handlers);
  }
  return groups;
}

/**
 * match 메서드 중 채널을 등록한 수신 플랫폼 하나에서 핸들러가 빠진 항목을 찾는다.
 *
 * 메서드 키에는 수신 플랫폼이 없어, 한 플랫폼의 핸들러만으로 호출이 match된다. Flutter에서
 * iOS에만 구현하고 Android에서 빠뜨린 메서드는 런타임 `MissingPluginException`·`notImplemented`
 * 가 되지만 match 판정으로는 보이지 않는다. 그 누락을 match를 바꾸지 않는 별도 항목으로 낸다.
 *
 * 빠진 플랫폼이 같은 (target, channel)을 등록했다는 정적 사실이 있을 때만 낸다. 채널을 아예
 * 관찰하지 않은 플랫폼은 그 채널을 쓰지 않는 플랫폼 전용 구현일 수 있으므로 추측해 연결하지
 * 않는다. 조인 결과만으로 계산하므로 결과 모양과 다른 진단은 바뀌지 않는다.
 */
export function platformUnhandledInvocations(
  joined: BridgeJoinResult,
): PlatformUnhandledInvocation[] {
  // (target, channel, platform)별 등록 증거를 한 번만 나눠 둔다. 등록은 이미 위치 순이라 앞에서
  // 자른 증거도 결정적이다.
  const registrations = new Map<string, { readonly shown: readonly BridgeEndpoint[]; readonly omitted: number }>();
  for (const group of [...joined.matchedChannels, ...joined.registrationsWithoutCreations]) {
    for (const platform of bridgeReceiverPlatforms) {
      const endpoints = group.registrations.filter((endpoint) => endpoint.platform === platform);
      if (endpoints.length === 0) continue;
      registrations.set(JSON.stringify([group.target, group.channel, platform]), {
        shown: endpoints.slice(0, MAX_PLATFORM_REGISTRATION_EVIDENCE),
        omitted: Math.max(0, endpoints.length - MAX_PLATFORM_REGISTRATION_EVIDENCE),
      });
    }
  }
  const result: PlatformUnhandledInvocation[] = [];
  for (const method of joined.matchedMethods) {
    for (const platform of bridgeReceiverPlatforms) {
      if (method.handlers.some((handler) => handler.platform === platform)) continue;
      const platformRegistrations = registrations.get(JSON.stringify([method.target, method.channel, platform]));
      if (platformRegistrations === undefined) continue;
      result.push({
        target: method.target,
        channel: method.channel,
        method: method.method,
        platform,
        invocations: method.invocations,
        registrations: platformRegistrations.shown,
        omittedRegistrations: platformRegistrations.omitted,
        handlers: method.handlers,
      });
    }
  }
  // matchedMethods가 이미 메서드 키 순이고 플랫폼 순서가 고정이라 순서가 결정적이다.
  return result;
}

/** 플랫폼별 핸들러 누락 항목 하나에 싣는 빠진 플랫폼의 채널 등록 증거 상한이다. */
export const MAX_PLATFORM_REGISTRATION_EVIDENCE = 3;

/**
 * 끝점의 판정에 쓰는 값이다. 위치·심볼이 같아도 이 값이 다르면 다른 관찰이다 — 필수 호출을 선택 호출의 중복으로,
 * 불완전한 핸들러를 완전한 핸들러의 중복으로 지우면 남는 쪽이 입력 순서로 정해진다. 의존 목록의 순서는 뜻이 없다.
 */
function endpointSemantics(endpoint: BridgeEndpoint): string {
  return JSON.stringify([endpoint.optional ?? false, endpoint.mechanism ?? 'core', endpoint.handlerScope ?? null,
    endpoint.dependencies?.map((dependency) => JSON.stringify(dependency)).sort(compareStrings) ?? null]);
}

/** 표시 순서로 비교하고, 같으면 판정 값으로 비교한다. 0이면 완전히 같은 관찰이다. */
function compareObservations(left: BridgeEndpoint, right: BridgeEndpoint): number {
  return compareEndpoints(left, right) || compareStrings(endpointSemantics(left), endpointSemantics(right));
}

/** 증거 위치와 심볼을 정렬하고 완전히 같은 관찰을 한 번만 남긴다. */
function sortUniqueEndpoints(endpoints: BridgeEndpoint[]): void {
  endpoints.sort(compareObservations);
  if (endpoints.length < 2) return;
  let writeIndex = 1;
  for (let readIndex = 1; readIndex < endpoints.length; readIndex++) {
    const previous = endpoints[writeIndex - 1];
    const current = endpoints[readIndex];
    if (
      previous !== undefined &&
      current !== undefined &&
      compareObservations(previous, current) !== 0
    ) {
      endpoints[writeIndex] = current;
      writeIndex++;
    }
  }
  endpoints.length = writeIndex;
}

/**
 * 증거 위치와 선택 심볼을 완전한 결정 순서로 비교한다.
 * 보고 층이 조인 결과를 다시 묶을 때(`check --pairs`)도 같은 순서를 쓰도록 노출한다.
 */
export function compareEndpoints(left: BridgeEndpoint, right: BridgeEndpoint): number {
  const platformOrder = compareStrings(left.platform, right.platform);
  if (platformOrder !== 0) return platformOrder;
  // 카탈로그 선언처럼 위치가 없는 증거는 있는 증거 뒤에 두고, 둘 다 없으면
  // 심볼 비교로 내려간다.
  const locationOrder = left.location === undefined
    ? right.location === undefined ? 0 : 1
    : right.location === undefined
      ? -1
      : compareStrings(left.location.path, right.location.path) ||
        left.location.line - right.location.line ||
        left.location.column - right.location.column;
  if (locationOrder !== 0) return locationOrder;
  const languageOrder = compareOptionalStrings(left.sourceLanguage, right.sourceLanguage);
  if (languageOrder !== 0) return languageOrder;
  if (left.symbol === undefined) {
    if (right.symbol !== undefined) return 1;
  } else if (right.symbol === undefined) {
    return -1;
  } else {
    const symbolOrder = compareStrings(left.symbol.qualifiedName, right.symbol.qualifiedName) ||
      compareOptionalStrings(left.symbol.usr, right.symbol.usr);
    if (symbolOrder !== 0) return symbolOrder;
  }
  // http 끝점만 route 정보를 가진다. 같은 위치의 catch-all 원본과 접두사 decl처럼 위치·심볼이
  // 같아도 키가 다른 증거가 입력 순서에 따라 합쳐지지 않게 끝까지 비교한다. bridge·persistence
  // 끝점은 둘 다 없어 기존 순서와 같다.
  return compareOptionalStrings(
    left.route === undefined ? undefined : JSON.stringify(left.route),
    right.route === undefined ? undefined : JSON.stringify(right.route),
  );
}

/** 존재하는 선택 문자열을 없는 값보다 먼저 두고 비교한다. */
function compareOptionalStrings(
  left: string | undefined,
  right: string | undefined,
): number {
  if (left === undefined) return right === undefined ? 0 : 1;
  if (right === undefined) return -1;
  return compareStrings(left, right);
}

/** 문서 하나의 정적 메서드 사실을 그룹에 추가한다. */
function collectDocumentMethods(
  document: BridgeFactsDocument,
  groups: Map<string, MutableMethodGroup>,
): void {
  if (document.target === null) return;
  for (const fact of document.facts) {
    if (!isStaticMethodFact(fact)) continue;
    const key = `${document.target}\u0000${fact.channel}\u0000${fact.method}`;
    const group = groups.get(key) ?? createMethodGroup(document.target, fact.channel, fact.method);
    const endpoints = fact.kind === 'method-invoke' ? group.invocations : group.handlers;
    endpoints.push(toEndpoint(document.platform, fact));
    groups.set(key, group);
  }
}

/** 조인 가능한 정적 메서드 호출·핸들러 사실인지 확인한다. */
function isStaticMethodFact(
  fact: BridgeFactsDocument['facts'][number],
): fact is BridgeFactsDocument['facts'][number] & {
  channel: string;
  method: string;
} {
  return (
    (fact.kind === 'method-invoke' || fact.kind === 'method-handle') &&
    !fact.dynamic &&
    fact.channel !== null &&
    fact.method !== undefined
  );
}

/** 빈 메서드 그룹을 만든다. */
function createMethodGroup(
  target: BridgeTarget,
  channel: string,
  method: string,
): MutableMethodGroup {
  return { target, channel, method, invocations: [], handlers: [] };
}

/** 채널 키별로 생성과 등록 증거를 모은다. */
function collectChannelGroups(
  documents: readonly BridgeFactsDocument[],
): Map<string, MutableChannelGroup> {
  const groups = new Map<string, MutableChannelGroup>();
  for (const document of documents) collectDocumentChannels(document, groups);
  for (const group of groups.values()) {
    sortUniqueEndpoints(group.creations);
    sortUniqueEndpoints(group.registrations);
  }
  return groups;
}

/** 문서 하나의 정적 채널 사실을 그룹에 추가한다. */
function collectDocumentChannels(
  document: BridgeFactsDocument,
  groups: Map<string, MutableChannelGroup>,
): void {
  if (document.target === null) return;
  for (const fact of document.facts) {
    if (!isStaticChannelFact(fact)) continue;
    const key = `${document.target}\u0000${fact.channel}`;
    const group = groups.get(key) ?? createChannelGroup(document.target, fact.channel);
    const endpoints = fact.kind === 'channel-create' ? group.creations : group.registrations;
    endpoints.push(toEndpoint(document.platform, fact));
    groups.set(key, group);
  }
}

/** 조인 가능한 정적 채널 생성·등록 사실인지 확인한다. */
function isStaticChannelFact(
  fact: BridgeFactsDocument['facts'][number],
): fact is BridgeFactsDocument['facts'][number] & { channel: string } {
  return (
    (fact.kind === 'channel-create' || fact.kind === 'channel-register') &&
    !fact.dynamic &&
    fact.channel !== null
  );
}

/** 빈 채널 그룹을 만든다. */
function createChannelGroup(
  target: BridgeTarget,
  channel: string,
): MutableChannelGroup {
  return { target, channel, creations: [], registrations: [] };
}

/**
 * 모듈·컴포넌트 이름 키별로 호출 측·수신 측 증거를 모은다.
 *
 * RN의 `module-import`↔`module-export`와 `component-require`↔`component-export`는
 * 같은 (target, channel=모듈·컴포넌트 이름) 조인 규칙을 공유하므로 수집기를
 * 재사용한다. dynamic 사실은 조인하지 않고 소비자 계수 한계로 넘긴다.
 */
function collectNameGroups(
  documents: readonly BridgeFactsDocument[],
  callerKind: BridgeFact['kind'],
  receiverKind: BridgeFact['kind'],
): Map<string, MutableNameGroup> {
  const groups = new Map<string, MutableNameGroup>();
  for (const document of documents) {
    if (document.target === null) continue;
    for (const fact of document.facts) {
      if (fact.dynamic || fact.channel === null) continue;
      if (fact.kind !== callerKind && fact.kind !== receiverKind) continue;
      const key = `${document.target}\u0000${fact.channel}`;
      const group = groups.get(key) ?? {
        target: document.target,
        channel: fact.channel,
        callers: [],
        receivers: [],
      };
      const endpoints = fact.kind === callerKind ? group.callers : group.receivers;
      endpoints.push(toEndpoint(document.platform, fact));
      groups.set(key, group);
    }
  }
  for (const group of groups.values()) {
    sortUniqueEndpoints(group.callers);
    sortUniqueEndpoints(group.receivers);
  }
  return groups;
}

/** 이름 그룹 하나의 mechanism-aware 분류 결과다. */
interface NameClassification {
  readonly matched: MatchedBoundaryName[];
  readonly unexported: UnexportedBoundaryName[];
  readonly unrequired: UnrequiredBoundaryName[];
}

/**
 * 이름 그룹을 mechanism 규칙으로 매치·미수출·미호출로 나눈다.
 *
 * 한 이름 아래 호출자·수신자가 mechanism이 섞여 있을 수 있으므로 그룹
 * 전체가 아니라 증거 쌍 단위로 판정한다. 만족한 호출자·도달한 수신자만
 * 매치로 고정하고, 나머지는 각각 미수출·미호출 증거로 남긴다 — 한 이름이
 * 두 컬렉션에 동시에 나타날 수 있다.
 */
function classifyNameGroups(
  groups: Map<string, MutableNameGroup>,
  callerKind: 'module-import' | 'component-require',
): NameClassification {
  const matched: MatchedBoundaryName[] = [];
  const unexported: UnexportedBoundaryName[] = [];
  const unrequired: UnrequiredBoundaryName[] = [];
  for (const group of groups.values()) {
    // 호환 여부는 양쪽 mechanism에만 달렸으므로, 반대편에 관찰된 mechanism 집합(최대 두 값)과만
    // 비교한다. 증거 쌍마다 비교하던 O(호출자×수신자)와 같은 분류를 O(호출자+수신자)로 낸다.
    const receiverMechanisms = endpointMechanisms(group.receivers);
    const callerMechanisms = endpointMechanisms(group.callers);
    const isSatisfied = (caller: BridgeEndpoint) => receiverMechanisms.some((receiverMechanism) =>
      boundaryCompatible(callerKind, caller.mechanism ?? 'core', receiverMechanism));
    const isReached = (receiver: BridgeEndpoint) => callerMechanisms.some((callerMechanism) =>
      boundaryCompatible(callerKind, callerMechanism, receiver.mechanism ?? 'core'));
    const satisfied = group.callers.filter(isSatisfied);
    const unsatisfied = group.callers.filter((caller) => !isSatisfied(caller));
    const reached = group.receivers.filter(isReached);
    const unreached = group.receivers.filter((receiver) => !isReached(receiver));
    // 만족한 호출자가 있으면 그와 호환되는 수신자가 존재하므로 도달한
    // 수신자도 비어 있지 않다.
    if (satisfied.length > 0) {
      matched.push({
        target: group.target,
        channel: group.channel,
        callers: satisfied,
        receivers: reached,
      });
    }
    if (unsatisfied.length > 0) {
      // unsatisfied 호출자에게는 이 그룹의 수신자가 모두 도달 불가다 —
      // 호환되는 수신자가 하나라도 있었다면 그 호출자는 만족했을 것이다.
      // mechanism이 두 값뿐이라 미만족 호출자는 항상 한 mechanism으로
      // 모인다(비어 있지 않은 수신자가 한 mechanism이면 그 mechanism의
      // 호출자는 만족한다) — 호출자 mechanism 구성은 엔트리 증거에 남고
      // 보고 층이 Expo의 폴백 없는 require(error)와 코어 require의 미해결
      // 상호운용(warning)을 구분한다.
      unexported.push({
        target: group.target,
        channel: group.channel,
        callers: unsatisfied,
        ...(group.receivers.length === 0
          ? {}
          : { incompatibleReceivers: group.receivers }),
      });
    }
    if (unreached.length > 0) {
      // 도달 못한 수신자에게는 모든 호출자가 비호환이다 — 호환 호출자가
      // 있었다면 도달했을 것이다. 호출자가 있으면 mechanism 불일치 증거다.
      unrequired.push({
        target: group.target,
        channel: group.channel,
        receivers: unreached,
        ...(group.callers.length === 0
          ? {}
          : { incompatibleCallers: group.callers }),
      });
    }
  }
  matched.sort(compareChannels);
  unexported.sort(compareChannels);
  unrequired.sort(compareChannels);
  return { matched, unexported, unrequired };
}

/** 증거들에 관찰된 mechanism을 중복 없이 모은다. 생략된 mechanism은 `core`로 읽는다. */
function endpointMechanisms(endpoints: readonly BridgeEndpoint[]): BridgeMechanism[] {
  return [...new Set(endpoints.map((endpoint) => endpoint.mechanism ?? 'core'))];
}

/**
 * mechanism이 다른 호출·수신 쌍이 실제로 연결되는지 판정한다.
 *
 * `module-import`: Expo의 `requireNativeModule`·`requireOptionalNativeModule`은
 * `TurboModuleRegistry` 폴백이 있어 `expo` 호출자는 어느 mechanism의 export도
 * 만족시킨다. 코어 호출자는 코어 export만 도달한다.
 * `component-require`: `requireNativeViewManager`에는 그런 폴백이 없어
 * 같은 mechanism끼리만 잇는다. 생략된 mechanism은 `core`로 읽는다. graph 간선도 이 규칙으로 쌍을 고른다.
 */
export function boundaryCompatible(
  callerKind: 'module-import' | 'component-require',
  callerMechanism: BridgeMechanism,
  receiverMechanism: BridgeMechanism,
): boolean {
  if (callerKind === 'module-import') {
    return callerMechanism === 'expo' || receiverMechanism === 'core';
  }
  return callerMechanism === receiverMechanism;
}

/** 사실을 플랫폼이 포함된 증거 위치로 바꾼다. */
function toEndpoint(
  platform: BridgePlatform,
  fact: BridgeFactsDocument['facts'][number],
): BridgeEndpoint {
  return {
    platform,
    ...(fact.location === undefined ? {} : { location: fact.location }),
    ...(fact.symbol === undefined ? {} : { symbol: fact.symbol }),
    ...(fact.mechanism === undefined ? {} : { mechanism: fact.mechanism }),
    ...(fact.optional === undefined ? {} : { optional: fact.optional }),
    ...(fact.sourceLanguage === undefined ? {} : { sourceLanguage: fact.sourceLanguage }),
    ...(fact.handlerScope === undefined ? {} : { handlerScope: fact.handlerScope, dependencies: fact.dependencies! }),
  };
}

/** 채널 결과를 target과 이름 순으로 고정한다. */
function compareChannels(left: ChannelKey, right: ChannelKey): number {
  return (
    compareStrings(left.target, right.target) ||
    compareStrings(left.channel, right.channel)
  );
}

/** 결정적 정렬에 필요한 논리 채널 키다. */
type ChannelKey = Pick<MatchedChannel, 'target' | 'channel'>;

/** 메서드 결과를 target·채널·메서드 순으로 고정한다. */
function compareMethodKeys(left: MethodKey, right: MethodKey): number {
  return (
    compareStrings(left.target, right.target) ||
    compareStrings(left.channel, right.channel) ||
    compareStrings(left.method, right.method)
  );
}

/** 결정적 정렬에 필요한 논리 메서드 키다. */
type MethodKey = Pick<MatchedMethod, 'target' | 'channel' | 'method'>;

/** 조립 중인 채널 증거 그룹이다. */
interface MutableChannelGroup extends MatchedChannel {
  readonly creations: BridgeEndpoint[];
  readonly registrations: BridgeEndpoint[];
}

/** 조립 중인 메서드 증거 그룹이다. */
interface MutableMethodGroup extends MatchedMethod {
  readonly invocations: BridgeEndpoint[];
  readonly handlers: BridgeEndpoint[];
}

/** 조립 중인 모듈·컴포넌트 이름 증거 그룹이다. */
interface MutableNameGroup extends MatchedBoundaryName {
  readonly callers: BridgeEndpoint[];
  readonly receivers: BridgeEndpoint[];
}

const millisecondsPerHour = 60 * 60 * 1_000;
const millisecondsPerDay = 24 * millisecondsPerHour;

/** persistence 도메인 조인의 분류 결과다. */
interface RelationJoinResult {
  readonly matchedRelations: MatchedRelation[];
  readonly relationUsesWithoutDecls: RelationUseWithoutDecl[];
  readonly ambiguousRelationUses: AmbiguousRelationUse[];
  readonly relationDeclsWithoutUses: RelationDeclWithoutUse[];
  readonly matchedColumns: MatchedColumn[];
  readonly columnUsesWithoutDecls: ColumnUseWithoutDecl[];
}

/**
 * `target: "persistence"` 문서의 관계·컬럼 사실을 이름 키로 조인한다.
 *
 * 선언 측(sql)은 항상 `schema.name` 한정 이름을 내고 사용 측은 코드에 쓰인
 * 그대로 낸다. 비한정 사용은 마지막 세그먼트로 선언을 찾되 후보가 둘 이상이면
 * 어느 쪽인지 추측하지 않고 모호함으로 보고한다. 컬럼 사용은 관계가 유일하게
 * 해석된 뒤에만 (관계, 컬럼) 쌍으로 판정한다. 선언 인덱스와 해석 규칙은
 * `createRelationResolver`와 공유한다.
 */
function joinRelationFacts(
  documents: readonly BridgeFactsDocument[],
): RelationJoinResult {
  const declIndex = collectRelationDecls(documents);
  const { objectDecls, columnDecls } = declIndex;
  // 사용 측은 버킷 키(한정 여부 + 정규화 키) 아래 원문 채널과 끝점을 모은다 —
  // 보고는 생산자가 쓴 원문 이름으로 해야 한다.
  const relationUses = new Map<string, { channel: string; uses: BridgeEndpoint[] }>();
  // 컬럼 버킷은 관계 채널 철자도 함께 담는다 — 컬럼만 관측된 관계의 진단이
  // 생산자 원문 이름을 필요로 한다.
  const columnUses = new Map<string, { channel: string; column: string; ambiguous: boolean; uses: BridgeEndpoint[] }>();
  for (const document of documents) {
    if (document.target !== 'persistence') continue;
    for (const fact of document.facts) {
      if (fact.kind !== 'relation-use' || fact.dynamic || typeof fact.channel !== 'string') continue;
      const endpoint = toEndpoint(document.platform, fact);
      const bucketKey = relationUseBucketKey(fact.channel);
      if (fact.method === undefined) {
        const entry = relationUses.get(bucketKey) ?? { channel: fact.channel, uses: [] };
        // 대소문자가 다른 철자는 같은 키로 묶인다 — 보고 채널은 최소 철자로
        // 고정해 입력 순서와 무관한 출력을 보장한다.
        if (compareStrings(fact.channel, entry.channel) < 0) {
          entry.channel = fact.channel;
        }
        entry.uses.push(endpoint);
        relationUses.set(bucketKey, entry);
      } else {
        const ambiguous = isAmbiguousColumnName(document.platform, fact.method);
        const key = JSON.stringify([bucketKey, normalizeColumn(fact.method), ambiguous]);
        const entry = columnUses.get(key) ??
          { channel: fact.channel, column: fact.method, ambiguous, uses: [] };
        if (compareStrings(fact.channel, entry.channel) < 0) {
          entry.channel = fact.channel;
        }
        if (compareStrings(fact.method, entry.column) < 0) {
          entry.column = fact.method;
        }
        entry.uses.push(endpoint);
        columnUses.set(key, entry);
      }
    }
  }

  // 사용 버킷 하나가 어느 선언에 닿는지 한 번만 해석한다 — 컬럼 수준 판정도
  // 같은 해석을 재사용한다.
  const resolution = new Map<string, RelationBucketOutcome>();
  const resolveUse = (bucketKey: string): RelationBucketOutcome => {
    const cached = resolution.get(bucketKey);
    if (cached !== undefined) return cached;
    const outcome = resolveRelationBucket(declIndex, bucketKey);
    resolution.set(bucketKey, outcome);
    return outcome;
  };

  const matchedRelations: MatchedRelation[] = [];
  const relationUsesWithoutDecls: RelationUseWithoutDecl[] = [];
  const ambiguousRelationUses: AmbiguousRelationUse[] = [];
  const usedDeclKeys = new Set<string>();
  const possiblyUsedDeclKeys = new Set<string>();
  for (const [bucketKey, { channel, uses }] of relationUses) {
    sortUniqueEndpoints(uses);
    const outcome = resolveUse(bucketKey);
    if (outcome.status === 'missing') {
      relationUsesWithoutDecls.push({ target: 'persistence', channel, uses });
    } else if (outcome.status === 'ambiguous') {
      for (const key of outcome.keys) possiblyUsedDeclKeys.add(key);
      ambiguousRelationUses.push({
        target: 'persistence',
        channel,
        uses,
        candidates: outcome.candidates,
      });
    } else {
      usedDeclKeys.add(outcome.key);
      const group = objectDecls.get(outcome.key)!;
      matchedRelations.push({
        target: 'persistence',
        channel: group.channel,
        uses,
        decls: group.decls,
      });
    }
  }

  const matchedColumns: MatchedColumn[] = [];
  const columnUsesWithoutDecls: ColumnUseWithoutDecl[] = [];
  // 관계 수준 사용이 없는 버킷(컬럼 참조만 관측)이 미해석·모호로 끝나면
  // 관계 진단이 아무것도 없어 사실이 조용히 사라진다 — 컬럼 증거로 관계
  // 수준 진단을 채운다.
  const columnOnlyUses = new Map<string, { channel: string; uses: BridgeEndpoint[] }>();
  // 비한정·한정 철자가 한 관계로 해석되면 같은 논리 컬럼의 누락은 하나다.
  const missingColumns = new Map<string, { channel: string; column: string; ambiguous: boolean; uses: BridgeEndpoint[] }>();
  for (const { channel, column, ambiguous, uses } of columnUses.values()) {
    sortUniqueEndpoints(uses);
    const bucketKey = relationUseBucketKey(channel);
    const outcome = resolveUse(bucketKey);
    if (outcome.status !== 'resolved') {
      if (!relationUses.has(bucketKey)) {
        const entry = columnOnlyUses.get(bucketKey) ?? { channel, uses: [] };
        if (compareStrings(channel, entry.channel) < 0) {
          entry.channel = channel;
        }
        for (const use of uses) entry.uses.push(use);
        columnOnlyUses.set(bucketKey, entry);
      }
      continue;
    }
    const declChannel = objectDecls.get(outcome.key)!.channel;
    const decls = ambiguous ? [] : columnDecls.get(
      `${outcome.key}${COLUMN_KEY_SEPARATOR}${normalizeColumn(column)}`,
    ) ?? [];
    if (decls.length > 0) {
      matchedColumns.push({
        target: 'persistence', channel: declChannel, column, uses, decls,
      });
    } else {
      const key = JSON.stringify([relationDeclKey(declChannel, column), ambiguous]);
      const entry = missingColumns.get(key) ?? { channel: declChannel, column, ambiguous, uses: [] };
      if (compareStrings(column, entry.column) < 0) entry.column = column;
      for (const use of uses) entry.uses.push(use);
      missingColumns.set(key, entry);
    }
  }
  for (const { channel, column, ambiguous, uses } of missingColumns.values()) {
    sortUniqueEndpoints(uses);
    columnUsesWithoutDecls.push({ target: 'persistence', channel, column, uses,
      ...(ambiguous ? { ambiguousEncoding: true as const } : {}) });
  }
  for (const [bucketKey, { channel, uses }] of columnOnlyUses) {
    sortUniqueEndpoints(uses);
    const outcome = resolveUse(bucketKey);
    if (outcome.status === 'missing') {
      relationUsesWithoutDecls.push({ target: 'persistence', channel, uses });
    } else if (outcome.status === 'ambiguous') {
      for (const key of outcome.keys) possiblyUsedDeclKeys.add(key);
      ambiguousRelationUses.push({
        target: 'persistence',
        channel,
        uses,
        candidates: outcome.candidates,
      });
    }
  }
  const relationDeclsWithoutUses: RelationDeclWithoutUse[] = [...objectDecls.entries()]
    .filter(([key]) => !usedDeclKeys.has(key))
    .map(([key, group]) => ({
      target: 'persistence' as const,
      channel: group.channel,
      decls: group.decls,
      ...(possiblyUsedDeclKeys.has(key) ? { ambiguouslyUsed: true as const } : {}),
    }));

  return {
    matchedRelations: matchedRelations.sort(compareRelationKeys),
    relationUsesWithoutDecls: relationUsesWithoutDecls.sort(compareRelationKeys),
    ambiguousRelationUses: ambiguousRelationUses.sort(compareRelationKeys),
    relationDeclsWithoutUses: relationDeclsWithoutUses.sort(compareRelationKeys),
    matchedColumns: matchedColumns.sort(compareColumnKeys),
    columnUsesWithoutDecls: columnUsesWithoutDecls.sort((left, right) => compareColumnKeys(left, right) ||
      Number(left.ambiguousEncoding ?? false) - Number(right.ambiguousEncoding ?? false)),
  };
}

/** persistence 관계 이름 하나를 조인과 같은 규칙으로 해석한 결과다. channel은 선언 측 철자다. */
export type RelationResolution =
  | { readonly status: 'resolved'; readonly channel: string }
  | { readonly status: 'missing' }
  | { readonly status: 'ambiguous'; readonly candidates: readonly string[] };

/**
 * persistence 입력의 선언 인덱스로 관계 이름을 조인과 같은 규칙으로 해석한다.
 *
 * 조인 결과는 보고용 철자만 남기므로, 선택한 사실(impact)이나 질의한 이름을 조인
 * 진단과 대조하려면 같은 정규화·해석 규칙이 필요하다. 규칙을 복제하면 두 경로가
 * 어긋나므로 조인이 쓰는 선언 인덱스와 버킷 해석 함수를 그대로 재사용한다.
 */
export interface RelationResolver {
  /**
   * 사용 측 이름을 해석한다. 한정 이름은 정확히, 비한정 이름은 마지막 세그먼트로
   * 찾으며 후보가 여럿이면 추측하지 않고 모호함을 돌려준다.
   */
  resolveUse(channel: string): RelationResolution;
  /**
   * 사용 측 이름(과 선택적 컬럼)의 논리 관계 키다. 유일하게 해석되면 그 선언의
   * `declKey`와 같고, 미해석·모호하면 같은 사용 버킷(한정 여부 + 정규화 이름)끼리만 같다.
   */
  useKey(channel: string, column?: string): string;
  /** 선언 측 한정 이름(과 선택적 컬럼)의 논리 관계 키다. */
  declKey(channel: string, column?: string): string;
}

/** 입력 문서의 persistence 선언으로 관계 해석기를 만든다. 선언이 없으면 모든 사용이 missing이다. */
export function createRelationResolver(
  documents: readonly BridgeFactsDocument[],
): RelationResolver {
  const index = collectRelationDecls(documents);
  const cache = new Map<string, RelationBucketOutcome>();
  const resolveBucket = (bucketKey: string): RelationBucketOutcome => {
    const cached = cache.get(bucketKey) ?? resolveRelationBucket(index, bucketKey);
    cache.set(bucketKey, cached);
    return cached;
  };
  const useRelationKey = (bucketKey: string, column: string | undefined): string =>
    JSON.stringify(column === undefined ? ['use', bucketKey] : ['use', bucketKey, normalizeColumn(column)]);
  return {
    resolveUse: (channel) => {
      const outcome = resolveBucket(relationUseBucketKey(channel));
      if (outcome.status === 'missing') return outcome;
      return outcome.status === 'resolved'
        ? { status: 'resolved', channel: index.objectDecls.get(outcome.key)!.channel }
        : { status: 'ambiguous', candidates: outcome.candidates };
    },
    useKey: (channel, column) => {
      const bucketKey = relationUseBucketKey(channel);
      const outcome = resolveBucket(bucketKey);
      // 유일하게 해석된 사용은 그 선언과 같은 키를 받는다 — 선언 키의 정규화는
      // 버킷 키의 정규화와 같은 함수(`normalizeRelationKey`)라 문자열이 일치한다.
      return outcome.status === 'resolved'
        ? relationDeclKey(index.objectDecls.get(outcome.key)!.channel, column)
        : useRelationKey(bucketKey, column);
    },
    declKey: relationDeclKey,
  };
}

/**
 * 선언 측 한정 이름(과 선택적 컬럼)의 논리 관계 키다. `RelationResolver.declKey`와 같다.
 *
 * 선언 이름은 해석이 필요 없으므로 입력 문서 없이 계산한다 — 조인 결과의 같은 선언을
 * 가리키는 항목(대소문자만 다른 컬럼 철자 포함)을 다시 합칠 때 쓴다.
 */
export function relationDeclKey(channel: string, column?: string): string {
  const identity = ['decl', normalizeRelationKey(channel)];
  return JSON.stringify(column === undefined ? identity : [...identity, normalizeColumn(column)]);
}

/**
 * 한계의 채널 범위가 가리키는 관계 이름 집합이다. 조인과 같은 정규화로 비교한다.
 *
 * 한쪽이라도 비한정 이름이면 어느 스키마인지 알 수 없으므로 마지막 세그먼트가 같으면 덮는다고 본다. 넓게 보면 error
 * 하나가 `-unverified`로 내려가지만, 놓치면 신고된 공백 위에서 거짓 error가 난다.
 */
export class RelationNameScope {
  readonly #qualified = new Set<string>();
  readonly #unqualified = new Set<string>();
  readonly #lastSegments = new Set<string>();

  /** 범위에 관계 이름 하나를 더한다. */
  add(channel: string): void {
    const key = normalizeRelationKey(channel);
    (channel.includes('.') ? this.#qualified : this.#unqualified).add(key);
    this.#lastSegments.add(lastRelationSegment(key));
  }

  /** 관계 이름이 범위 안일 수 있는지 확인한다. */
  covers(channel: string): boolean {
    const key = normalizeRelationKey(channel);
    const last = lastRelationSegment(key);
    return channel.includes('.') ? this.#qualified.has(key) || this.#unqualified.has(last) : this.#lastSegments.has(last);
  }
}

/** persistence 선언 측 인덱스다 — 조인과 관계 해석기가 같은 규칙을 공유한다. */
interface RelationDeclIndex {
  /** 정규화된 한정 키별 관계 수준 선언 그룹이다. */
  readonly objectDecls: Map<string, MutableRelationDeclGroup>;
  /** 정규화된 (관계 키, 컬럼) 키별 컬럼 선언 증거다. */
  readonly columnDecls: Map<string, BridgeEndpoint[]>;
  /** 마지막 세그먼트별로 그 세그먼트로 끝나는 한정 키 집합이다 — 비한정 사용이 여기로 잇는다. */
  readonly lastSegmentIndex: Map<string, Set<string>>;
}

/**
 * 사용 버킷 하나를 선언으로 해석한 내부 결과다.
 * 문자열 표식 대신 판별 유니온을 써서 'missing' 같은 이름의 관계와 충돌하지 않게 한다.
 */
type RelationBucketOutcome =
  | { readonly status: 'resolved'; readonly key: string }
  | { readonly status: 'missing' }
  | { readonly status: 'ambiguous'; readonly keys: readonly string[]; readonly candidates: readonly string[] };

/** persistence 문서의 정적 선언을 관계·컬럼 인덱스로 모으고 증거를 정렬·중복 제거한다. */
function collectRelationDecls(documents: readonly BridgeFactsDocument[]): RelationDeclIndex {
  const index: RelationDeclIndex = {
    objectDecls: new Map(), columnDecls: new Map(), lastSegmentIndex: new Map(),
  };
  for (const document of documents) {
    if (document.target !== 'persistence') continue;
    for (const fact of document.facts) {
      if (fact.kind !== 'relation-decl' || fact.dynamic || typeof fact.channel !== 'string') continue;
      collectRelationDecl(fact, toEndpoint(document.platform, fact), index.objectDecls,
        index.columnDecls, index.lastSegmentIndex);
    }
  }
  // 선언 증거도 사용 증거와 같이 정렬·중복 제거한다 — 입력 문서 순서가
  // evidence 배열에 새면 같은 입력이 다른 보고서를 만든다.
  for (const group of index.objectDecls.values()) sortUniqueEndpoints(group.decls);
  for (const list of index.columnDecls.values()) sortUniqueEndpoints(list);
  return index;
}

/**
 * 사용 측 이름의 버킷 키다. 앞 한 글자가 한정 여부, 나머지가 정규화 키다.
 * 한정 여부는 원문의 escape되지 않은 `.`로 판정한다 — `%2E`는 한정자가 아니라
 * 식별자 안의 점이라 정규화 키가 이를 보존하지 않는다.
 */
function relationUseBucketKey(channel: string): string {
  return `${channel.includes('.') ? '1' : '0'}${normalizeRelationKey(channel)}`;
}

/** 사용 버킷 하나가 어느 선언에 닿는지 조인 규칙대로 해석한다. */
function resolveRelationBucket(index: RelationDeclIndex, bucketKey: string): RelationBucketOutcome {
  const useKey = bucketKey.slice(1);
  if (bucketKey[0] === '1') {
    return index.objectDecls.has(useKey) ? { status: 'resolved', key: useKey } : { status: 'missing' };
  }
  const candidates = [...(index.lastSegmentIndex.get(useKey) ?? [])].sort(compareStrings);
  if (candidates.length === 1) return { status: 'resolved', key: candidates[0]! };
  if (candidates.length === 0) return { status: 'missing' };
  // 후보 보고는 정규화 키가 아니라 생산자가 쓴 한정 이름으로 한다.
  // 키 순과 철자 순이 어긋날 수 있으므로 매핑 뒤에 다시 정렬한다.
  return {
    status: 'ambiguous',
    keys: candidates,
    candidates: candidates.map((key) => index.objectDecls.get(key)!.channel).sort(compareStrings),
  };
}

/** 조립 중인 선언 그룹 — channel은 관측된 철자 중 최솟값으로 고정한다. */
interface MutableRelationDeclGroup {
  channel: string;
  readonly decls: BridgeEndpoint[];
}

/** 선언 사실을 관계 수준·컬럼 수준 인덱스에 나눠 담는다. */
function collectRelationDecl(
  fact: BridgeFactsDocument['facts'][number],
  endpoint: BridgeEndpoint,
  objectDecls: Map<string, MutableRelationDeclGroup>,
  columnDecls: Map<string, BridgeEndpoint[]>,
  lastSegmentIndex: Map<string, Set<string>>,
): void {
  const qualifiedKey = normalizeRelationKey(fact.channel as string);
  if (fact.method === undefined) {
    const group = objectDecls.get(qualifiedKey) ??
      { channel: fact.channel as string, decls: [] };
    // 대소문자가 다른 선언 철자는 같은 키로 묶인다 — 보고 이름은 최소 철자로
    // 고정해 입력 순서와 무관한 출력을 보장한다.
    if (compareStrings(fact.channel as string, group.channel) < 0) {
      group.channel = fact.channel as string;
    }
    group.decls.push(endpoint);
    objectDecls.set(qualifiedKey, group);
    const segment = lastRelationSegment(qualifiedKey);
    const keys = lastSegmentIndex.get(segment) ?? new Set<string>();
    keys.add(qualifiedKey);
    lastSegmentIndex.set(segment, keys);
    return;
  }
  const key = `${qualifiedKey}${COLUMN_KEY_SEPARATOR}${normalizeColumn(fact.method)}`;
  const list = columnDecls.get(key) ?? [];
  list.push(endpoint);
  columnDecls.set(key, list);
}

/**
 * 관계 이름을 조인 키로 정규화한다.
 *
 * `.`는 한정 구분자이고 `%XX` escape 안의 문자는 구분자로 세지 않는다 —
 * `a%2Eb`처럼 이름 자체에 점이 있는 객체는 escape된 세그먼트로 남는다.
 * 세그먼트는 escape가 풀린 뒤 다시 점을 담을 수 있으므로 결합에는 식별자에
 * 올 수 없는 제어 문자를 쓴다. 비교는 방언별 대소문자 규칙 차이를 흡수하는
 * 기본 소문자 접기다.
 */
function normalizeRelationKey(channel: string): string {
  return channel
    .split('.')
    .map(normalizeIdentifier)
    .join(SEGMENT_SEPARATOR);
}

/**
 * 컬럼 이름(`method`)을 조인 키로 접는다. 컬럼은 한정 구분자가 없는 원문 이름이라 escape를 풀지 않는다 — 풀면 이름이
 * 실제로 `price%C3%A4`인 컬럼과 `priceä`인 컬럼이 하나가 된다.
 */
function normalizeColumn(column: string): string {
  return column.toLowerCase();
}

/**
 * 사용 측 컬럼 이름이 어느 이름을 뜻하는지 정할 수 없는지 본다.
 *
 * `platform: "dart"`의 기존 v1 생산자는 컬럼의 `%`·`.`도 `%25`·`%2E`로 바꿔 냈고 문서에 그 표시가 없다. 그래서
 * `a%2Eb`는 원문일 수도 `a.b`일 수도 있다. 두 해석이 같은 이름(`a.b`, `100%`)은 모호하지 않다.
 */
export function isAmbiguousColumnName(platform: BridgePlatform, column: string): boolean {
  return platform === 'dart' && /%(?:25|2E)/i.test(column);
}

/** 관계 이름의 한 세그먼트의 escape를 풀고 소문자로 접는다. */
function normalizeIdentifier(segment: string): string {
  return unescapeIdentifier(segment).toLowerCase();
}

/**
 * 생산자가 `%XX`로 escape한 식별자 세그먼트를 원래 문자로 되돌린다.
 *
 * 이어진 `%XX`는 UTF-8 바이트열이다. 바이트마다 문자 하나로 바꾸면 `%C3%A4`가 원문 `ä`와 다른 키가 된다. UTF-8이 아닌
 * 바이트는 어떤 문자인지 알 수 없으므로 escape 그대로 둔다.
 */
function unescapeIdentifier(segment: string): string {
  return segment.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Uint8Array.from(run.slice(1).split('%'), (hex) => Number.parseInt(hex, 16));
    let text = '';
    for (let index = 0; index < bytes.length;) {
      const length = utf8SequenceLength(bytes[index]!);
      const character = decodeUtf8(bytes.subarray(index, index + length));
      // %00·%01은 디코딩하면 조인 키의 구조 구분자(SEGMENT/COLUMN)와 같은 문자가 되어 키 경계를 오염시킨다 —
      // 식별자가 담을 수 없는 문자라 escape 그대로 둔다.
      if (character === undefined || character <= '\u0001') {
        text += run.slice(index * 3, index * 3 + 3);
        index += 1;
      } else {
        text += character;
        index += length;
      }
    }
    return text;
  });
}

/** UTF-8 첫 바이트가 말하는 문자 길이다. 첫 바이트가 될 수 없는 값은 1이고 디코딩이 거부한다. */
function utf8SequenceLength(lead: number): number {
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  return lead >= 0xc0 ? 2 : 1;
}

/** 문자 하나의 바이트열을 엄격하게 읽는다. 잘렸거나 UTF-8이 아니면 undefined다. */
function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** 바이트 순서 표시도 이름의 일부로 남기는 엄격한 UTF-8 해석기다. */
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** 정규화된 한정 키의 마지막 세그먼트다 — 비한정 사용이 여기로 잇는다. */
function lastRelationSegment(key: string): string {
  const index = key.lastIndexOf(SEGMENT_SEPARATOR);
  return index < 0 ? key : key.slice(index + SEGMENT_SEPARATOR.length);
}

/** 관계 결과를 target·채널 순으로 고정한다. */
function compareRelationKeys(
  left: Pick<MatchedRelation, 'target' | 'channel'>,
  right: Pick<MatchedRelation, 'target' | 'channel'>,
): number {
  return (
    compareStrings(left.target, right.target) ||
    compareStrings(left.channel, right.channel)
  );
}

/** 컬럼 결과를 target·채널·컬럼 순으로 고정한다. */
function compareColumnKeys(
  left: Pick<MatchedColumn, 'target' | 'channel' | 'column'>,
  right: Pick<MatchedColumn, 'target' | 'channel' | 'column'>,
): number {
  return (
    compareStrings(left.target, right.target) ||
    compareStrings(left.channel, right.channel) ||
    compareStrings(left.column, right.column)
  );
}

/**
 * 정규화된 관계 키 안에서 한정 세그먼트를 가르는 구분자다.
 * 식별자가 이 문자를 담을 수 없어 `%2E`가 풀린 세그먼트 안의 점과
 * 섞이지 않는다.
 */
const SEGMENT_SEPARATOR = '\u0000';

/** 컬럼 인덱스 키에서 관계와 컬럼을 가르는 구분자다. */
const COLUMN_KEY_SEPARATOR = '\u0001';
