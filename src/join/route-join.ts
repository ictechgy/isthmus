import type {
  BridgeFact,
  BridgeFactsDocument,
  BridgePlatform,
  RouteParamConstraint,
  RoutePathAnchor,
} from '../exchange/parse.ts';
import { compareStrings } from '../compare.ts';
import type { HttpMethod, RouteMethod } from '../exchange/route-template.ts';
import { catchAllOriginalTemplates, parseRouteTemplate } from '../exchange/route-template.ts';
import type { BridgeEndpoint, JoinLimitation, RouteEndpointInfo } from './join.ts';
import {
  RouteIndex,
  RouteSuffixBudgetError,
  RouteExactBudgetError,
  MAX_ROUTE_EXACT_STEPS,
  MAX_ROUTE_SUFFIX_COMPARISONS,
  type RouteDeclaration,
  type RouteSideOutcome,
  type SuffixBudget,
} from './route-index.ts';
import {
  clientRouteGapPrefixes,
  contractRouteGapPrefixes,
  dynamicDeclarationRange,
  RouteLimitationScopeIndex,
  serverRouteGapPrefixes,
  RouteScopeBudgetError,
  MAX_ROUTE_SCOPE_COMPARISONS,
  type RouteScopeEntry,
  type RouteScopeLimitation,
} from './route-limitation-scope.ts';
import {
  findRouteShadows,
  MAX_ROUTE_SHADOW_COMPARISONS,
  RouteShadowBudgetError,
  type RouteShadow,
} from './route-shadow.ts';

/**
 * http 도메인의 귀속 게이트와 scope별 route 조인이다.
 *
 * 매니페스트가 없는 입력은 유효 service가 선언 측 service와 정확히 같거나, 선언 측이 service를 전혀
 * 선언하지 않은 단일 서비스 입력에서 호출에도 service가 없을 때만 귀속한다. workspace link 하나를 조인할
 * 때(`joinLinkRouteFacts`, 현재 trace 전용)는 link의 `match`가 귀속을 정한다. 귀속되지 않은 호출은
 * 개수만 센다 — 그 경로·host는 이 모듈 밖으로 나가지 않는다. 심각도 정책은 보고 층이 정한다.
 */

/** 선언 측 사실(decl 또는 contract) 하나와 보고용 증거다. */
export interface RouteDeclarationFact {
  readonly kind: 'route-decl' | 'route-contract';
  readonly declaration: RouteDeclaration;
  readonly endpoint: BridgeEndpoint;
  readonly narrowed: boolean;
  readonly testSource: boolean;
  /** 경로 제약의 결정적 직렬화다. 제약만 다른 decl은 충돌이 아니다. */
  readonly constraintsKey: string;
  /** 이 scope에 귀속된 호출 중 method가 맞게 이 사실에 닿은(match·모호 후보) 호출이 있다. */
  readonly called: boolean;
  /**
   * 이 선언에 적용되는 호출 측 한계 문구다(스코프 없는 한계 전부 + 스코프가 이 선언과 겹치는 한계).
   * 미호출 진단 대상(호출되지 않은 root 앵커의 명시적·비테스트 선언)만 스코프로 좁히고, 나머지는 호출 측 문서의
   * 모든 한계 문구다.
   */
  readonly clientLimitations: readonly string[];
  /**
   * registration-order decl이 같은 문서·group에서 먼저 등록한 decl에 가려졌으면 있다(`full`: 경로와 method 모두,
   * `path`: 경로만). `by`는 가린 decl의 번호(`declaration.id`)다. 구체성 decl과 contract에는 없다.
   */
  readonly shadow?: RouteShadow;
}

/** 귀속된 정적 호출 하나의 양쪽 결과다. */
export interface RouteCallResult {
  readonly endpoint: BridgeEndpoint;
  readonly method?: HttpMethod;
  readonly template: string;
  readonly anchor: RoutePathAnchor;
  readonly testSource: boolean;
  readonly masked: boolean;
  /** scope에 route-decl을 스캔한 문서가 있을 때만 있다. */
  readonly decl?: RouteSideOutcome;
  /** scope에 contract 문서가 있을 때만 있다. */
  readonly contract?: RouteSideOutcome;
  /**
   * 이 호출에 적용되는 서버 측(선언 측) 한계 문구다(스코프 없는 한계 전부 + 스코프가 이 호출과 겹치는 한계).
   * 어느 측 결과가 match가 아닌 호출만 스코프로 좁힌다 — match된 호출은 한계가 심각도를 바꾸지 않으므로 서버 측
   * 문서의 모든 한계 문구를 싣는다.
   */
  readonly serverLimitations: readonly string[];
  /**
   * 이 호출에 적용되는 dynamic decl 공백이 있는지다(error 전제 (d)). `dynamicScope` 없는 dynamic decl은 모든 호출에,
   * 스코프 있는 dynamic decl은 스코프가 이 호출과 겹칠 수 있을 때만 적용된다. `serverLimitations`처럼 어느 측이 match가
   * 아닌 호출만 스코프로 좁히고, match된 호출은 scope에 dynamic decl이 있는지만 싣는다.
   */
  readonly dynamicDeclGap: boolean;
  /** 이 호출에 적용되는 dynamic contract 공백이 있는지다. 규칙은 `dynamicDeclGap`과 같다. */
  readonly dynamicContractGap: boolean;
  /**
   * base 앵커 decl이 알 수 없는 접두사 뒤에서 이 호출을 받을 수 있는지다. 접두사를 모른다는 사실은 `pathAnchor: "base"`가
   * 이미 말하므로 문서가 `unresolved-route-prefix:`를 신고하지 않아도 미매치·method 불일치를 증명하지 못한다. 그 두 결과만
   * 계산하고 다른 결과는 false다.
   */
  readonly baseDeclGap: boolean;
  /** base 앵커 contract의 같은 공백이다. */
  readonly baseContractGap: boolean;
}

/** 귀속된 dynamic 호출 중 증명된 리터럴 접두사가 있는 것이다. query 후보로만 쓴다. */
export interface RoutePrefixCall {
  readonly endpoint: BridgeEndpoint;
  readonly method?: HttpMethod;
  readonly channelPrefix: string;
}

/**
 * 귀속 게이트가 고른 한 scope(매니페스트가 없으면 service, 단일 서비스 입력이면 `default`)다.
 *
 * 한계 문구는 측별 원문 목록으로만 전달하고 접두사 해석은 보고 층이 한다. 스코프가 있는 한계는 호출
 * (`RouteCallResult.serverLimitations`)·선언(`RouteDeclarationFact.clientLimitations`)마다 적용 여부를 이 층이
 * 계산해 둔다 — 경로 비교 예산 초과를 조인의 입력 오류로 바꾸기 위해서다.
 */
export interface RouteScope {
  readonly scope: string;
  /** (f): platform이 openapi가 아니고 roles에 server가 있는 http 문서가 있다. */
  readonly declScanned: boolean;
  readonly contractDocuments: number;
  /** 이 scope에 귀속될 수 있는 client roles 문서 수다. */
  readonly clientDocuments: number;
  /** 서버 측(선언 측) 문서가 신고한 한계다. `scoped`면 스코프 안의 호출에만 적용된다. */
  readonly serverLimitations: readonly RouteScopeLimitation[];
  /** 이 scope에 귀속될 수 있는 호출 측 문서가 신고한 한계다. `scoped`면 스코프와 겹치는 선언에만 적용된다. */
  readonly clientLimitations: readonly RouteScopeLimitation[];
  readonly dynamicDecls: number;
  readonly dynamicContracts: number;
  /**
   * dynamic decl·contract 공백 항목이다(스코프 없는 사실은 `range` 없음, `message`는 내부 사실 키). 같은 위치의 같은 사실은 한 번만 세되, 스코프가
   * 서로 다르면 항목을 따로 두고 스코프 없는 사본이 하나라도 있으면 스코프 없는 항목 하나로 합친다. trace가 선택한
   * route와 겹치는 dynamic 선언을 찾을 때 쓴다.
   */
  readonly dynamicDeclEntries: readonly RouteScopeEntry[];
  readonly dynamicContractEntries: readonly RouteScopeEntry[];
  readonly dynamicCalls: number;
  /** 귀속되지 않았지만 이 scope를 불렀을 수 있는 호출 수다. */
  readonly unboundCalls: number;
  readonly decls: readonly RouteDeclarationFact[];
  readonly contracts: readonly RouteDeclarationFact[];
  readonly calls: readonly RouteCallResult[];
  readonly prefixCalls: readonly RoutePrefixCall[];
}

/** http 조인 결과다. */
export interface RouteJoinResult {
  /** client roles 문서가 하나도 없는 decl↔contract 드리프트 입력이다. */
  readonly driftOnly: boolean;
  readonly scopes: readonly RouteScope[];
  /** 소비자가 직접 센 http 한계다. */
  readonly limitations: readonly JoinLimitation[];
}

/** http 입력이 귀속 규칙을 만족하지 못함을 나타낸다. 조인 층이 입력 오류로 바꾼다. */
export class RouteJoinInputError extends Error {
  /** 입력 내용을 담지 않는 고정 문구만 보존한다. */
  constructor(message: string) {
    super(message);
    this.name = 'RouteJoinInputError';
  }
}

/** 단일 서비스 입력의 scope 이름이다. */
export const DEFAULT_ROUTE_SCOPE = 'default';

/** 끝점 정렬 비교기다. 조인 층의 비교기를 주입받아 순환 의존을 피한다. */
type CompareEndpoints = (left: BridgeEndpoint, right: BridgeEndpoint) => number;

/**
 * target `http` 문서들을 scope별로 조인한다.
 *
 * 선언 측 문서는 route-decl·route-contract 사실이 있거나 roles에 server가 있는 문서, 호출 측
 * 문서는 roles에 client가 있는 문서다. 선언 측이 service를 선언한 문서·사실과 선언하지 않은
 * 것이 섞이면 scope를 정할 수 없어 입력 오류다. `excludeTests`면 테스트 소스 선언은 scope만 정하고 결합하지 않는다.
 */
export function joinRouteFacts(
  documents: readonly BridgeFactsDocument[],
  compareEndpoints: CompareEndpoints,
  excludeTests = false,
): RouteJoinResult {
  const http = documents.filter(({ target }) => target === 'http');
  const joins = (fact: BridgeFact) => !excludeTests || !isTestDeclaration(fact);
  const services = declarationServices(http, joins);
  const scopeNames = services === undefined ? [DEFAULT_ROUTE_SCOPE] : [...services].sort(compareStrings);
  const budgets = createRouteJoinBudgets();
  const inputs = partitionScopes(http, services, scopeNames, joins);
  const scopes = scopeNames.map((scope) =>
    buildScope(scope, inputs.get(scope)!, { ...budgets, baseGapBudget: newBaseGapBudget() }, compareEndpoints));
  return {
    driftOnly: !http.some(isClientDocument),
    scopes,
    limitations: routeConsumerLimitations(http, {
      countsDeclarations: (_document, fact) => joins(fact),
      countsCalls: () => true,
      isAttributed: (document, fact) => attributedScope(effectiveService(document, fact), services) !== undefined,
    }),
  };
}

/**
 * workspace link 하나의 조인 규칙이다.
 *
 * link는 member 사이 http 조인을 허용하는 유일한 예외다. 선언 측은 server member(와 contract member)의
 * 문서, 호출 측은 client member의 문서로 **문서 신원**으로 정한다 — 한 문서가 server·client roles를
 * 겸해도 다른 member의 호출이 섞이지 않게 하기 위해서다. link 하나가 scope 하나이고 이름이 link 이름이며,
 * 선언 측 사실 중 어느 것을 이 link의 선언으로 볼지(서비스 범위)는 `includesDeclaration`이 정한다.
 */
export interface RouteLinkRule {
  /** 진단 신원·trace route 키의 scope가 되는 link 이름이다. */
  readonly scope: string;
  /** 선언 측(server member 또는 contract) 문서인지다. */
  readonly isServerDocument: (document: BridgeFactsDocument) => boolean;
  /** 호출 측(client member) 문서인지다. */
  readonly isClientDocument: (document: BridgeFactsDocument) => boolean;
  /** 호출 하나가 link `match`에 걸리는지다. 걸리지 않으면 개수만 센다. */
  readonly attributes: (document: BridgeFactsDocument, fact: BridgeFact) => boolean;
  /**
   * 선언 측 사실(route-decl·route-contract) 하나가 이 link의 선언인지다. 선언 측 member가 여러 서비스를 낼 때
   * link가 좁힌 서비스의 선언만 잇기 위해서다 — 다른 서비스의 선언에 호출을 잇지 않는다.
   */
  readonly includesDeclaration: (document: BridgeFactsDocument, fact: BridgeFact) => boolean;
  /** 호출을 그 선언 측과 비교할지다. 아니면 그 측의 결과가 없다. 없으면 두 측을 모두 비교한다. */
  readonly evaluates?: (call: BridgeEndpoint, side: 'decl' | 'contract') => boolean;
  /** 여러 조인이 나눠 쓸 작업 예산이다. 없으면 이 조인만의 새 예산을 쓴다. */
  readonly budgets?: RouteJoinBudgets;
}

/**
 * workspace link 하나의 http 사실을 scope 하나로 조인한다.
 *
 * 입력 문서의 project가 서로 달라도 된다(member 단위 project 검사는 호출자가 한다). 매칭·구체성·
 * 끝점 규칙은 매니페스트 없는 조인과 같고, 귀속만 `rule.attributes`가 정한다. client member의
 * 귀속되지 않은 호출은 모두 이 link를 불렀을 수 있으므로 `unboundCalls`로 센다.
 */
export function joinLinkRouteFacts(
  documents: readonly BridgeFactsDocument[],
  rule: RouteLinkRule,
  compareEndpoints: CompareEndpoints,
): RouteJoinResult {
  const http = documents.filter(({ target }) => target === 'http');
  const servers = http.filter((document) => rule.isServerDocument(document) && isDeclarationDocument(document));
  const clients = http.filter((document) => rule.isClientDocument(document) && isClientDocument(document));
  const attributed = (document: BridgeFactsDocument, fact: BridgeFact) =>
    clients.includes(document) && rule.attributes(document, fact);
  const scope = buildLinkScope(servers, clients, rule, attributed, compareEndpoints);
  return {
    driftOnly: clients.length === 0,
    scopes: [scope],
    limitations: routeConsumerLimitations(http, {
      countsDeclarations: (document, fact) => servers.includes(document) && rule.includesDeclaration(document, fact),
      countsCalls: (document) => clients.includes(document),
      isAttributed: attributed,
    }),
  };
}

/** link 하나의 scope를 만든다. 선언 측은 server 문서 전체, 호출은 client 문서의 귀속된 호출이다. */
function buildLinkScope(
  servers: readonly BridgeFactsDocument[],
  clients: readonly BridgeFactsDocument[],
  rule: RouteLinkRule,
  attributed: (document: BridgeFactsDocument, fact: BridgeFact) => boolean,
  compareEndpoints: CompareEndpoints,
): RouteScope {
  const declarations = positionedDeclarations(servers, rule.includesDeclaration);
  const decls = collectDeclarations(declarations, 'route-decl', compareEndpoints);
  const contracts = collectDeclarations(declarations, 'route-contract', compareEndpoints);
  const declScanned = servers.some((document) =>
    document.platform !== 'openapi' && (document.roles?.includes('server') ?? false));
  const contractDocuments = servers.filter(({ platform }) => platform === 'openapi').length;
  const { budget, exactBudget, scopeBudget, shadowBudget, baseGapBudget } = rule.budgets ?? createRouteJoinBudgets();
  const shadows = findRouteShadows(decls, shadowBudget);
  const declIndex = new RouteIndex(indexedDeclarations(decls, shadows), budget, exactBudget);
  const contractIndex = new RouteIndex(contracts.map(({ declaration }) => declaration), budget, exactBudget);
  const serverScopes = new RouteLimitationScopeIndex(servers, scopeBudget);
  const clientScopes = new RouteLimitationScopeIndex(clients, scopeBudget);
  const dynamic = dynamicGaps(declarations, scopeBudget, baseGapBudget);
  const calls: RouteCallResult[] = [];
  const prefixCalls: RoutePrefixCall[] = [];
  let dynamicCalls = 0;
  let unboundCalls = 0;
  for (const document of clients) {
    for (const fact of document.facts) {
      if (fact.kind !== 'route-call') continue;
      if (!attributed(document, fact)) {
        unboundCalls += 1;
        continue;
      }
      const endpoint = routeEndpoint(document.platform, fact);
      if (fact.dynamic || fact.channel === null) {
        dynamicCalls += 1;
        if (fact.channelPrefix !== undefined) {
          prefixCalls.push({ endpoint, channelPrefix: fact.channelPrefix, ...methodField(fact) });
        }
        continue;
      }
      const sides = { decl: rule.evaluates?.(endpoint, 'decl') ?? true, contract: rule.evaluates?.(endpoint, 'contract') ?? true };
      calls.push(matchCall(fact, endpoint, declScanned && sides.decl ? declIndex : undefined,
        contractDocuments > 0 && sides.contract ? contractIndex : undefined, serverScopes, dynamic, sides));
    }
  }
  return {
    scope: rule.scope,
    declScanned,
    contractDocuments,
    clientDocuments: clients.length,
    serverLimitations: serverScopes.limitations,
    clientLimitations: clientScopes.limitations,
    ...dynamic.summary,
    dynamicCalls,
    unboundCalls,
    decls: withShadows(markCalled(decls, calls, 'decl', clientScopes), shadows),
    contracts: markCalled(contracts, calls, 'contract', clientScopes),
    calls: uniqueCalls(calls, compareEndpoints),
    prefixCalls: prefixCalls.sort((left, right) => compareEndpoints(left.endpoint, right.endpoint)),
  };
}

/**
 * 색인에 넣을 decl 선언이다. 경로와 method가 모두 가려진 decl은 `unreachable`을 달아 suffix 후보에서 빠지게 한다.
 * 색인·조인 결과의 선언 객체가 같아야 호출 결과의 대상 번호가 증거와 맞으므로 가려지지 않은 선언은 그대로 둔다.
 */
function indexedDeclarations(
  decls: ReadonlyArray<{ readonly declaration: RouteDeclaration }>,
  shadows: ReadonlyMap<number, RouteShadow>,
): RouteDeclaration[] {
  return decls.map(({ declaration }) =>
    (shadows.get(declaration.id)?.kind === 'full' ? { ...declaration, unreachable: true as const } : declaration));
}

/** 가림 결과를 decl 증거에 붙인다. */
function withShadows(facts: readonly RouteDeclarationFact[], shadows: ReadonlyMap<number, RouteShadow>): RouteDeclarationFact[] {
  return facts.map((fact) => {
    const shadow = shadows.get(fact.declaration.id);
    return shadow === undefined ? fact : { ...fact, shadow };
  });
}

/** roles에 client가 있는 문서인지 확인한다. */
export function isClientDocument(document: BridgeFactsDocument): boolean {
  return document.roles?.includes('client') ?? false;
}

/** 선언 측 문서인지 확인한다. */
export function isDeclarationDocument(document: BridgeFactsDocument): boolean {
  return (document.roles?.includes('server') ?? false) ||
    document.facts.some(({ kind }) => kind === 'route-decl' || kind === 'route-contract');
}

/** 사실의 유효 service다. 사실 값이 있으면 그 값, 없으면 문서 값이다. */
function effectiveService(document: BridgeFactsDocument, fact: BridgeFact): string | undefined {
  return fact.service ?? document.service;
}

/** 테스트 소스에서 온 서버 선언인지다. */
export function isTestDeclaration(fact: BridgeFact): boolean {
  return fact.kind === 'route-decl' && fact.testSource === true;
}

/** 선언 측 사실인지 확인한다. */
function isDeclarationFact(fact: BridgeFact): boolean {
  return fact.kind === 'route-decl' || fact.kind === 'route-contract';
}

/**
 * 선언 측 service 집합이다. 하나도 없으면 단일 서비스 입력(undefined)이다.
 *
 * 선언 측 문서·사실 중 일부만 service를 가지면 이름 없는 선언을 어느 scope에 둘지 정할 수
 * 없다. 추측하지 않고 입력 오류로 거부한다.
 *
 * `joins`가 뺀 선언도 그 문서가 스캔한 service를 밝히므로 집합에 넣는다. 빼면 마지막 선언이 테스트로 옮겨 간 service의
 * 호출이 미매치가 아니라 미귀속이 된다. 다만 결합하는 선언이 모두 이름이 없으면 단일 서비스 입력이다.
 */
function declarationServices(
  documents: readonly BridgeFactsDocument[],
  joins: (fact: BridgeFact) => boolean,
): Set<string> | undefined {
  const declared = new Set<string>();
  const scanned = new Set<string>();
  let undeclared = false;
  for (const document of documents.filter(isDeclarationDocument)) {
    const declarations = document.facts.filter(isDeclarationFact);
    const facts = declarations.filter(joins);
    const excluded = declarations.filter((fact) => !joins(fact))
      .flatMap((fact) => effectiveService(document, fact) ?? []);
    for (const service of excluded) scanned.add(service);
    if (facts.length === 0) {
      if (document.service !== undefined) declared.add(document.service);
      else if (excluded.length === 0) undeclared = true;
    }
    for (const fact of facts) {
      const service = effectiveService(document, fact);
      if (service === undefined) undeclared = true;
      else declared.add(service);
    }
  }
  if (declared.size > 0 && undeclared) {
    throw new RouteJoinInputError(
      'Http declaration documents must either all declare a service or none of them; '
      + 'set service on every route-decl/route-contract document (or fact) or remove it from all.',
    );
  }
  if (undeclared) return undefined;
  const services = new Set([...declared, ...scanned]);
  return services.size === 0 ? undefined : services;
}

/** 호출 하나가 귀속되는 scope 이름이다. 귀속되지 않으면 undefined다. */
function attributedScope(service: string | undefined, services: Set<string> | undefined): string | undefined {
  if (services === undefined) return service === undefined ? DEFAULT_ROUTE_SCOPE : undefined;
  return service !== undefined && services.has(service) ? service : undefined;
}

/**
 * service가 `service`인 문서·호출이 닿을 수 있는 scope다. 둘 다 service가 있고 다를 때만 닿지 않는다.
 *
 * 귀속되지 않은 호출이 어느 scope의 호출 측 공백이 되는지, 호출 측 문서의 한계가 어느
 * scope에 적용되는지를 같은 규칙으로 정한다. 단일 서비스 입력의 scope는 service가 없어 모두 닿는다.
 */
function reachableScopes(
  service: string | undefined,
  services: Set<string> | undefined,
  inputs: ReadonlyMap<string, ScopeInputs>,
): ScopeInputs[] {
  if (services === undefined || service === undefined) return [...inputs.values()];
  const scope = inputs.get(service);
  return scope === undefined ? [] : [scope];
}

/** 문서 순번과 함께 둔 사실이다. registration-order decl의 group 키가 입력 순번으로 문서를 구분한다. */
interface PositionedFact {
  readonly documentIndex: number;
  readonly document: BridgeFactsDocument;
  readonly fact: BridgeFact;
}

/** scope 하나가 쓰는 문서·사실이다. 목록마다 입력 순서(문서 순서, 문서 안 순서)를 지킨다. */
interface ScopeInputs {
  /**
   * 서버 측 문서: 유효 service가 이 scope인 선언 측 사실을 담았거나, 선언 측 사실이 없고 문서 service가 이 scope인
   * 문서다. 파서가 문서·사실 service 불일치를 거부하므로 둘은 겹치지 않는다.
   */
  readonly serverDocuments: BridgeFactsDocument[];
  /** 이 scope에 귀속될 수 있는 client roles 문서다: 문서 service로 닿거나(`reachableScopes`) 이 scope에 귀속된 호출이 있다. */
  readonly clientDocuments: BridgeFactsDocument[];
  /** 유효 service가 이 scope인(단일 서비스 입력이면 모든) 선언 측 사실이다. 정적·dynamic을 함께 둔다. */
  readonly declarations: PositionedFact[];
  /** 이 scope에 귀속된 호출이다. 정적·dynamic을 함께 둔다. */
  readonly calls: PositionedFact[];
  /** 귀속되지 않았지만 이 scope를 불렀을 수 있는 호출(dynamic 포함) 수다. */
  unboundCalls: number;
}

/**
 * 문서·사실을 한 번만 훑어 scope마다 쓸 입력으로 나눈다.
 *
 * scope마다 입력 전체를 다시 거르면 비용이 service 수 × 사실 수가 된다(service가 수백 개인 모노레포 문서). 귀속 규칙은
 * scope마다 거르던 것과 같아서 각 scope가 받는 문서·사실 집합과 입력 순서가 그대로다. 단일 서비스 입력(`services`
 * 없음)은 scope가 `default` 하나이고 모든 선언 측 문서·사실과 client 문서가 그 scope다. `joins`가 뺀 선언은 문서를 그
 * scope의 서버 측 문서로 두기만 한다.
 */
function partitionScopes(
  documents: readonly BridgeFactsDocument[],
  services: Set<string> | undefined,
  scopeNames: readonly string[],
  joins: (fact: BridgeFact) => boolean,
): Map<string, ScopeInputs> {
  const inputs = new Map(scopeNames.map((scope): [string, ScopeInputs] =>
    [scope, { serverDocuments: [], clientDocuments: [], declarations: [], calls: [], unboundCalls: 0 }]));
  // 선언 측 사실·문서가 속한 scope다. 단일 서비스 입력은 모두 `default`다.
  const ownerOf = (service: string | undefined): ScopeInputs | undefined => {
    if (services === undefined) return inputs.get(DEFAULT_ROUTE_SCOPE);
    return service === undefined ? undefined : inputs.get(service);
  };
  // 귀속되지 않은 호출은 service별 개수만 모은다. scope마다 목록을 다시 거르지 않기 위해서다.
  const unattributed = new Map<string | undefined, number>();
  for (const [documentIndex, document] of documents.entries()) {
    const owners = new Set<ScopeInputs>();
    const callScopes = new Set<ScopeInputs>();
    let declares = false;
    for (const fact of document.facts) {
      const service = effectiveService(document, fact);
      if (isDeclarationFact(fact)) {
        declares = true;
        const owner = ownerOf(service);
        if (joins(fact)) owner?.declarations.push({ documentIndex, document, fact });
        if (owner !== undefined) owners.add(owner);
      } else if (fact.kind === 'route-call') {
        const scope = attributedScope(service, services);
        if (scope === undefined) {
          unattributed.set(service, (unattributed.get(service) ?? 0) + 1);
          continue;
        }
        const owner = inputs.get(scope)!;
        owner.calls.push({ documentIndex, document, fact });
        callScopes.add(owner);
      }
    }
    if (isDeclarationDocument(document)) {
      for (const owner of declares ? owners : [ownerOf(document.service)]) owner?.serverDocuments.push(document);
    }
    if (isClientDocument(document)) {
      for (const owner of new Set([...reachableScopes(document.service, services, inputs), ...callScopes])) {
        owner.clientDocuments.push(document);
      }
    }
  }
  for (const [service, count] of unattributed) {
    for (const owner of reachableScopes(service, services, inputs)) owner.unboundCalls += count;
  }
  return inputs;
}

/** 문서들의 선언 측 사실 중 `includes`가 받는 것을 문서 순번과 함께 입력 순서대로 모은다. */
function positionedDeclarations(
  documents: readonly BridgeFactsDocument[],
  includes: (document: BridgeFactsDocument, fact: BridgeFact) => boolean,
): PositionedFact[] {
  const found: PositionedFact[] = [];
  for (const [documentIndex, document] of documents.entries()) {
    for (const fact of document.facts) {
      if (isDeclarationFact(fact) && includes(document, fact)) found.push({ documentIndex, document, fact });
    }
  }
  return found;
}

/** 한 조인의 모든 scope(또는 같은 예산을 받은 여러 link 조인)가 공유하는 작업 예산이다. 어느 하나라도 넘으면 부분 결과 없이 실패한다. */
export interface RouteJoinBudgets {
  /** base 앵커 suffix 후보 비교다. */
  readonly budget: SuffixBudget;
  /** root↔root 정확 매칭의 trie 방문과 후보 평가다. */
  readonly exactBudget: { remaining: number };
  /** 한계 스코프 대조다. */
  readonly scopeBudget: { remaining: number };
  /** registration-order 가림 분석이다. */
  readonly shadowBudget: { remaining: number };
  /** base 앵커 선언이 만드는 공백의 대조다. */
  readonly baseGapBudget: { remaining: number };
}

/** 상한만큼 남은 새 작업 예산이다. */
export function createRouteJoinBudgets(): RouteJoinBudgets {
  return {
    budget: { remaining: MAX_ROUTE_SUFFIX_COMPARISONS },
    exactBudget: { remaining: MAX_ROUTE_EXACT_STEPS },
    scopeBudget: { remaining: MAX_ROUTE_SCOPE_COMPARISONS },
    shadowBudget: { remaining: MAX_ROUTE_SHADOW_COMPARISONS },
    baseGapBudget: newBaseGapBudget(),
  };
}

/**
 * 새 base 공백 예산이다. suffix 비교 예산이 이미 (호출, 선언) 쌍 수를 묶으므로, 쌍마다 몇 칸을 쓰는 만큼 넓힌 자기 예산을
 * 쓴다 — 신고된 스코프가 쓸 예산을 줄이지 않기 위해서다.
 */
function newBaseGapBudget(): { remaining: number } {
  return { remaining: MAX_ROUTE_SUFFIX_COMPARISONS * BASE_GAP_CELLS_PER_PAIR };
}

/** 한 scope의 선언·호출을 모으고 호출마다 양쪽 결과를 계산한다. 입력은 `partitionScopes`가 이 scope 몫으로 나눴다. */
function buildScope(
  scope: string,
  inputs: ScopeInputs,
  { budget, exactBudget, scopeBudget, shadowBudget, baseGapBudget }: RouteJoinBudgets,
  compareEndpoints: CompareEndpoints,
): RouteScope {
  const { serverDocuments, clientDocuments } = inputs;
  const decls = collectDeclarations(inputs.declarations, 'route-decl', compareEndpoints);
  const contracts = collectDeclarations(inputs.declarations, 'route-contract', compareEndpoints);
  // (f): platform이 openapi가 아니고 roles에 server가 있는 문서다. 파서가 server 역할 없는
  // route-decl을 거부하지만, 계약 문장을 그대로 검사해 판정이 파서 규칙에 기대지 않게 한다.
  const declScanned = serverDocuments.some((document) =>
    document.platform !== 'openapi' && (document.roles?.includes('server') ?? false));
  const contractDocuments = serverDocuments.filter(({ platform }) => platform === 'openapi').length;
  const shadows = findRouteShadows(decls, shadowBudget);
  const declIndex = new RouteIndex(indexedDeclarations(decls, shadows), budget, exactBudget);
  const contractIndex = new RouteIndex(contracts.map(({ declaration }) => declaration), budget, exactBudget);
  const serverScopes = new RouteLimitationScopeIndex(serverDocuments, scopeBudget);
  const clientScopes = new RouteLimitationScopeIndex(clientDocuments, scopeBudget);
  const dynamic = dynamicGaps(inputs.declarations, scopeBudget, baseGapBudget);
  const calls: RouteCallResult[] = [];
  const prefixCalls: RoutePrefixCall[] = [];
  let dynamicCalls = 0;
  for (const { document, fact } of inputs.calls) {
    const endpoint = routeEndpoint(document.platform, fact);
    if (fact.dynamic || fact.channel === null) {
      dynamicCalls += 1;
      if (fact.channelPrefix !== undefined) {
        prefixCalls.push({ endpoint, channelPrefix: fact.channelPrefix, ...methodField(fact) });
      }
      continue;
    }
    calls.push(matchCall(fact, endpoint, declScanned ? declIndex : undefined,
      contractDocuments > 0 ? contractIndex : undefined, serverScopes, dynamic));
  }
  return {
    scope,
    declScanned,
    contractDocuments,
    clientDocuments: clientDocuments.length,
    serverLimitations: serverScopes.limitations,
    clientLimitations: clientScopes.limitations,
    ...dynamic.summary,
    dynamicCalls,
    unboundCalls: inputs.unboundCalls,
    decls: withShadows(markCalled(decls, calls, 'decl', clientScopes), shadows),
    contracts: markCalled(contracts, calls, 'contract', clientScopes),
    calls: uniqueCalls(calls, compareEndpoints),
    prefixCalls: prefixCalls.sort((left, right) => compareEndpoints(left.endpoint, right.endpoint)),
  };
}

/**
 * 호출 하나를 양쪽 색인과 맞춘다. 색인이 없는 쪽은 평가하지 않는다. 어느 측이 match가 아니면 그 호출에
 * 적용되는 서버 측 한계를 스코프로 좁혀 둔다.
 */
function matchCall(
  fact: BridgeFact,
  endpoint: BridgeEndpoint,
  declIndex: RouteIndex | undefined,
  contractIndex: RouteIndex | undefined,
  serverScopes: RouteLimitationScopeIndex,
  dynamic: DynamicGaps,
  sides: { readonly decl: boolean; readonly contract: boolean } = { decl: true, contract: true },
): RouteCallResult {
  const parsed = parseRouteTemplate(fact.channel as string);
  // 파서가 이미 검증한 템플릿이라 실패하면 내부 불변 위반이다.
  if (!parsed.ok) throw new Error('Validated route template failed to parse.');
  const probe = {
    segments: parsed.segments,
    anchor: fact.pathAnchor!,
    ...(fact.method === undefined ? {} : { method: fact.method as HttpMethod }),
  };
  const decl = declIndex?.match(probe);
  const contract = contractIndex?.match(probe);
  // match되지 않은 측이 있으면 좁힌다. error 판정(missing·method-mismatch)뿐 아니라 diff가 증명하지 못한 전제를
  // reason으로 나열할 때(모호·끝 슬래시·대소문자)도 호출 단위의 공백을 쓰기 위해서다.
  const unbound = [decl, contract].some((outcome) => outcome !== undefined && outcome.status !== 'matched');
  const applies = (index: RouteLimitationScopeIndex): boolean =>
    (unbound ? index.applicable({ ...probe, side: 'call' }) : index.messages).length > 0;
  return {
    endpoint,
    ...methodField(fact),
    template: fact.channel as string,
    anchor: fact.pathAnchor!,
    testSource: fact.testSource === true,
    masked: (fact.maskedSegments ?? 0) > 0,
    ...(decl === undefined ? {} : { decl }),
    ...(contract === undefined ? {} : { contract }),
    // 판정하는 측의 공백만 결과에 쓰인다. 나머지 한계는 비교하지 않는다.
    serverLimitations: unbound ? serverScopes.applicable({ ...probe, side: 'call' },
      [...(sides.decl ? serverRouteGapPrefixes : []), ...(sides.contract ? contractRouteGapPrefixes : [])]) : serverScopes.messages,
    dynamicDeclGap: sides.decl && applies(dynamic.decls),
    dynamicContractGap: sides.contract && applies(dynamic.contracts),
    baseDeclGap: isUnbound(decl) && dynamic.baseDecls.applicable({ ...probe, side: 'call' }).length > 0,
    baseContractGap: isUnbound(contract) && dynamic.baseContracts.applicable({ ...probe, side: 'call' }).length > 0,
  };
}

/** 선언에 닿지 않았다고 단정하는 결과(미매치·method 불일치)인지다. */
function isUnbound(outcome: RouteSideOutcome | undefined): boolean {
  return outcome?.status === 'missing' || outcome?.status === 'method-mismatch';
}

/** method가 확정된 사실이면 method 필드를 만든다. */
function methodField(fact: BridgeFact): { method?: HttpMethod } {
  return fact.method === undefined ? {} : { method: fact.method as HttpMethod };
}

/**
 * scope의 정적 선언 측 사실을 모아 매칭용 선언과 증거로 만든다. 중복 증거는 하나로 합친다.
 *
 * registration-order 문서의 decl은 `registration`을 단다. group 키는 입력 순번의 문서까지 구분한다 — 순서는 한
 * 생산자 실행(한 라우터 체인) 안에서만 뜻이 있어, 다른 문서의 같은 group 문자열(모노레포의 두 Django 앱 등)과 섞으면
 * 다른 앱의 decl이 먼저 등록한 것처럼 보인다. 선언 측 사실이 모두 같은 문서를 두 번 주면 같은 체인이다(`chainOwners`). 중복 증거는 `order`까지 같아야 합친다(같은 위치를 두 번 등록한
 * 목록의 앞 순번이 사라지지 않게). `facts`는 이 scope의 선언 측 사실이고 입력 순서를 지킨다.
 */
function collectDeclarations(
  facts: readonly PositionedFact[],
  kind: 'route-decl' | 'route-contract',
  compareEndpoints: CompareEndpoints,
): Array<Omit<RouteDeclarationFact, 'called' | 'clientLimitations'>> {
  const collected = new Map<string, Omit<RouteDeclarationFact, 'called' | 'clientLimitations' | 'declaration'> & {
    readonly declaration: Omit<RouteDeclaration, 'id'>;
  }>();
  const chains = chainOwners(facts);
  for (const { documentIndex, document, fact } of facts) {
    if (fact.kind !== kind || fact.dynamic || fact.channel === null) continue;
    const parsed = parseRouteTemplate(fact.channel);
    if (!parsed.ok) throw new Error('Validated route template failed to parse.');
    const endpoint = routeEndpoint(document.platform, fact);
    const registration = registrationField(document, chains.get(documentIndex)!, fact);
    const constraints = new Map<number, RouteParamConstraint['kind']>(
      (fact.paramConstraints ?? []).map(({ segment, kind: constraintKind }) => [segment, constraintKind]));
    const entry = {
      kind,
      declaration: {
        template: fact.channel,
        segments: parsed.segments,
        method: fact.method as RouteMethod,
        anchor: fact.pathAnchor!,
        ...(fact.trailingSlash === undefined ? {} : { trailingSlash: fact.trailingSlash }),
        caseInsensitive: fact.caseInsensitive === true,
        catchAllPrefix: fact.catchAllPrefix === true,
        constraints,
        ...registration,
        ...(fact.narrowed === true ? { narrowed: true as const } : {}),
      },
      endpoint,
      narrowed: fact.narrowed === true,
      testSource: fact.testSource === true,
      constraintsKey: JSON.stringify(fact.paramConstraints ?? []),
    };
    // 같은 위치·심볼·route 정보의 사실은 증거 하나다. 매칭 속성과 디스패치 단위까지 같아야 합친다 — 다른 체인의 사본이
    // 덮어쓰면 문서 순서에 따라 단위가 바뀌고, 합성 접두사 decl이 명시적 decl을 덮어쓰면 품질이 바뀐다.
    collected.set(JSON.stringify([endpointKey(endpoint), entry.declaration.trailingSlash ?? null,
      entry.declaration.caseInsensitive, entry.narrowed, entry.constraintsKey, entry.declaration.catchAllPrefix,
      registration.registration === undefined ? null
        : [registration.registration.group ?? null, registration.registration.index ?? null]]), entry);
  }
  return [...collected.values()]
    .sort((left, right) => compareEndpoints(left.endpoint, right.endpoint) ||
      compareStrings(JSON.stringify([left.narrowed, left.constraintsKey, left.declaration.trailingSlash ?? null,
        left.declaration.caseInsensitive, left.declaration.catchAllPrefix, left.declaration.registration?.index ?? null]), JSON.stringify([right.narrowed, right.constraintsKey,
        right.declaration.trailingSlash ?? null, right.declaration.caseInsensitive, right.declaration.catchAllPrefix,
        right.declaration.registration?.index ?? null])))
    .map((entry, id) => ({ ...entry, declaration: { ...entry.declaration, id } }));
}

/**
 * 문서 순번마다 그 문서의 체인을 대표하는 문서 순번이다.
 *
 * 선언 측 사실 전체가 같은 registration-order 문서(같은 문서를 두 번 준 입력)는 첫 문서가 대표해 사실이 하나로 합쳐진다.
 * 일부만 같은 문서는 다른 실행의 체인이므로 자기 자신이 대표다.
 */
function chainOwners(facts: readonly PositionedFact[]): Map<number, number> {
  const contents = new Map<number, { readonly document: BridgeFactsDocument; readonly facts: BridgeFact[] }>();
  for (const { documentIndex, document, fact } of facts) {
    const content = contents.get(documentIndex);
    if (content === undefined) contents.set(documentIndex, { document, facts: [fact] });
    else content.facts.push(fact);
  }
  const owners = new Map<number, number>();
  const first = new Map<string, number>();
  const ordered = [...contents].filter(([, { document }]) => document.dispatch === 'registration-order');
  for (const documentIndex of contents.keys()) owners.set(documentIndex, documentIndex);
  // 비교할 상대가 없으면 직렬화하지 않는다.
  if (ordered.length < 2) return owners;
  for (const [documentIndex, { document, facts: declared }] of ordered) {
    const key = JSON.stringify([document.platform, document.project, document.tool.name, document.service ?? null, declared]);
    const owner = first.get(key);
    if (owner === undefined) first.set(key, documentIndex);
    else owners.set(documentIndex, owner);
  }
  return owners;
}

/**
 * registration-order 문서의 decl이면 등록 순서 필드를 만든다. `order`가 없는 decl은 순서를 비교하지 않는 decl이다.
 * group 키에 체인을 대표하는 문서의 입력 순번을 넣어 다른 문서의 같은 group 문자열과 구분한다.
 */
function registrationField(
  document: BridgeFactsDocument,
  documentIndex: number,
  fact: BridgeFact,
): Pick<RouteDeclaration, 'registration'> {
  if (document.dispatch !== 'registration-order' || fact.kind !== 'route-decl') return {};
  if (fact.order === undefined) return { registration: {} };
  return { registration: { group: JSON.stringify([documentIndex, fact.order.group]), index: fact.order.index } };
}

/**
 * 호출 결과에서 method가 맞게 닿은 선언을 표시한다. 모호 후보도 닿았을 수 있는 선언이다. 미호출 진단 대상인
 * 선언(호출되지 않은 root 앵커의 명시적·비테스트 선언)에는 적용되는 호출 측 한계를 스코프로 좁혀 둔다.
 */
function markCalled(
  facts: ReadonlyArray<Omit<RouteDeclarationFact, 'called' | 'clientLimitations'>>,
  calls: readonly RouteCallResult[],
  side: 'decl' | 'contract',
  clientScopes: RouteLimitationScopeIndex,
): RouteDeclarationFact[] {
  const called = new Set<number>();
  for (const call of calls) {
    const outcome = call[side];
    if (outcome?.status === 'matched' || outcome?.status === 'ambiguous') {
      for (const target of outcome.targets) called.add(target.id);
    }
  }
  // catch-all 접두사 decl은 원본 `{**}` decl을 펼친 것이다 — 접두사로 닿은 호출은 같은
  // 핸들러를 부르므로 원본도 호출된 것으로 본다. 원본 키는 파서가 검증한 규칙과 같다.
  const originals = new Map<string, number[]>();
  for (const { declaration, endpoint } of facts) {
    if (declaration.catchAllPrefix) continue;
    const key = JSON.stringify([declaration.method, endpoint.symbol?.usr ?? null, declaration.template]);
    const ids = originals.get(key);
    if (ids === undefined) originals.set(key, [declaration.id]);
    else ids.push(declaration.id);
  }
  for (const { declaration, endpoint } of facts) {
    if (!declaration.catchAllPrefix || !called.has(declaration.id)) continue;
    for (const template of catchAllOriginalTemplates(declaration.template, declaration.trailingSlash)) {
      const key = JSON.stringify([declaration.method, endpoint.symbol?.usr ?? null, template]);
      for (const id of originals.get(key) ?? []) called.add(id);
    }
  }
  return facts.map((fact) => {
    const isCalled = called.has(fact.declaration.id);
    const { declaration } = fact;
    const reported = !isCalled && !declaration.catchAllPrefix && !fact.testSource && declaration.anchor === 'root';
    return {
      ...fact,
      called: isCalled,
      clientLimitations: reported
        ? clientScopes.applicable({
          segments: declaration.segments, anchor: declaration.anchor, method: declaration.method, side: 'declaration',
        }, clientRouteGapPrefixes)
        : clientScopes.messages,
    };
  });
}

/** 같은 호출 증거(위치·심볼·route 정보)를 하나로 합치고 결정적으로 정렬한다. */
function uniqueCalls(calls: readonly RouteCallResult[], compareEndpoints: CompareEndpoints): RouteCallResult[] {
  const unique = new Map<string, RouteCallResult>();
  for (const call of calls) unique.set(JSON.stringify([endpointKey(call.endpoint), call.masked]), call);
  return [...unique.values()].sort((left, right) =>
    compareEndpoints(left.endpoint, right.endpoint) || Number(left.masked) - Number(right.masked));
}

/**
 * scope 하나에서 선언 사실 자체가 만드는 공백이다: dynamic 선언과 base 앵커 정적 선언. 색인은 호출마다 적용 여부를 볼 때,
 * `summary`(dynamic만)는 scope 결과에 싣는다.
 */
interface DynamicGaps {
  readonly decls: RouteLimitationScopeIndex;
  readonly contracts: RouteLimitationScopeIndex;
  readonly baseDecls: RouteLimitationScopeIndex;
  readonly baseContracts: RouteLimitationScopeIndex;
  readonly summary: Pick<RouteScope, 'dynamicDecls' | 'dynamicContracts' | 'dynamicDeclEntries' | 'dynamicContractEntries'>;
}

/**
 * scope의 dynamic decl·contract와 base 앵커 선언을 모아 공백 색인을 만든다. dynamic 비교 예산은 한계 스코프 색인과
 * 공유하고, base 선언은 자기 예산을 쓴다.
 */
function dynamicGaps(
  facts: readonly PositionedFact[],
  scopeBudget: { remaining: number },
  baseBudget: { remaining: number },
): DynamicGaps {
  const decls = collectDynamic(facts, 'route-decl');
  const contracts = collectDynamic(facts, 'route-contract');
  return {
    baseDecls: new RouteLimitationScopeIndex(collectBase(facts, 'route-decl'), baseBudget),
    baseContracts: new RouteLimitationScopeIndex(collectBase(facts, 'route-contract'), baseBudget),
    decls: new RouteLimitationScopeIndex(decls.entries, scopeBudget),
    contracts: new RouteLimitationScopeIndex(contracts.entries, scopeBudget),
    summary: {
      dynamicDecls: decls.count,
      dynamicContracts: contracts.count,
      dynamicDeclEntries: decls.entries,
      dynamicContractEntries: contracts.entries,
    },
  };
}

/** base 앵커 공백 비교가 (호출, 선언) 쌍마다 쓸 수 있는 칸 수의 평균 상한이다. */
const BASE_GAP_CELLS_PER_PAIR = 8;

/** base 앵커 정적 선언이 받을 수 있는 요청이다: 알 수 없는 앞부분 뒤의 템플릿과 선언의 method. 같은 범위는 하나로 둔다. */
function collectBase(facts: readonly PositionedFact[], kind: 'route-decl' | 'route-contract'): RouteScopeEntry[] {
  const entries = new Map<string, RouteScopeEntry>();
  for (const { fact } of facts) {
    if (fact.kind !== kind || fact.dynamic || fact.channel === null || fact.pathAnchor !== 'base') continue;
    const key = JSON.stringify([fact.method, fact.channel]);
    entries.set(key, {
      message: key,
      range: {
        templateSuffixes: [fact.channel],
        ...(fact.method === undefined || fact.method === 'ANY' ? {} : { methods: [fact.method as HttpMethod] }),
      },
    });
  }
  return [...entries.values()];
}

/**
 * scope에 속한 dynamic 선언 측 사실 수와 공백 항목이다. 같은 위치의 중복은 한 번만 센다.
 *
 * 같은 사실 키가 스코프 없는 사본을 하나라도 가지면 스코프 없는 항목 하나로 합친다(넓은 쪽). 그렇지 않으면 서로 다른
 * 스코프마다 항목을 둔다 — 어느 사본이 맞는지 고르지 않고 모두 공백으로 본다.
 */
function collectDynamic(
  facts: readonly PositionedFact[],
  kind: 'route-decl' | 'route-contract',
): { count: number; entries: RouteScopeEntry[] } {
  const ranges = new Map<string, Map<string, RouteScopeEntry> | null>();
  for (const { document, fact } of facts) {
    if (fact.kind !== kind || !(fact.dynamic || fact.channel === null)) continue;
    const key = factKey(document.platform, fact);
    const range = dynamicDeclarationRange(fact);
    const known = ranges.get(key);
    if (known === null) continue;
    if (range === undefined) {
      ranges.set(key, null);
      continue;
    }
    const group = known ?? new Map<string, RouteScopeEntry>();
    // 문구는 사실 키다 — 한 사실의 여러 스코프 사본이 겹쳐도 trace가 사실 하나로 세게 한다(출력에는 싣지 않는다).
    group.set(JSON.stringify(range), { message: key, range });
    ranges.set(key, group);
  }
  const entries = [...ranges.entries()].sort(([left], [right]) => compareStrings(left, right))
    .flatMap(([key, group]): RouteScopeEntry[] => group === null ? [{ message: key }]
      : [...group.entries()].sort(([left], [right]) => compareStrings(left, right)).map(([, entry]) => entry));
  return { count: ranges.size, entries };
}

/** route 사실을 보고용 끝점으로 바꾼다. authority·baseRef는 싣지 않는다. */
export function routeEndpoint(platform: BridgePlatform, fact: BridgeFact): BridgeEndpoint {
  const route: RouteEndpointInfo = {
    kind: fact.kind as RouteEndpointInfo['kind'],
    ...(fact.method === undefined ? {} : { method: fact.method }),
    ...(fact.dynamic || fact.channel === null ? {} : { template: fact.channel }),
    pathAnchor: fact.pathAnchor!,
    ...(fact.testSource === undefined ? {} : { testSource: fact.testSource }),
  };
  return {
    platform,
    ...(fact.location === undefined ? {} : { location: fact.location }),
    ...(fact.symbol === undefined ? {} : { symbol: fact.symbol }),
    route,
  };
}

/** 끝점의 결정적 직렬화 키다. */
function endpointKey(endpoint: BridgeEndpoint): string {
  return JSON.stringify([endpoint.platform, endpoint.location ?? null, endpoint.symbol ?? null, endpoint.route ?? null]);
}

/** 계수용 사실 키다. 같은 위치의 같은 사실은 한 번만 센다. */
function factKey(platform: BridgePlatform, fact: BridgeFact): string {
  return JSON.stringify([platform, fact.kind, fact.channel, fact.method ?? null,
    fact.location?.path ?? null, fact.location?.line ?? null, fact.location?.column ?? null]);
}

/** 소비자 계수가 어느 문서의 어떤 사실을 세는지다. 매니페스트 없는 조인과 link 조인이 같은 계수기를 쓴다. */
interface ConsumerCountRule {
  /** 이 문서의 이 dynamic 선언 측 사실을 센다(link 조인은 그 link의 서비스 범위 밖 선언을 세지 않는다). */
  readonly countsDeclarations: (document: BridgeFactsDocument, fact: BridgeFact) => boolean;
  /** 이 문서의 호출(dynamic·미귀속)을 센다. */
  readonly countsCalls: (document: BridgeFactsDocument) => boolean;
  /** 호출이 선언 측에 귀속됐는지다. */
  readonly isAttributed: (document: BridgeFactsDocument, fact: BridgeFact) => boolean;
}

/**
 * 소비자가 직접 센 http 한계다. 플랫폼별로 dynamic 선언 측 사실, dynamic 호출, 귀속되지
 * 않은 정적 호출을 센다. 문구에는 개수만 싣는다 — 귀속되지 않은 호출의 경로·host는
 * 어떤 출력에도 싣지 않는다. dynamic 선언 중 `dynamicScope`를 실은 것이 있으면 그 수를 문구 끝에 더한다(없으면
 * 이전 문구와 바이트가 같다).
 */
function routeConsumerLimitations(
  documents: readonly BridgeFactsDocument[],
  rule: ConsumerCountRule,
): JoinLimitation[] {
  const counts = new Map<string, {
    platform: BridgePlatform; prefix: string; subject: string; keys: Set<string>; scoped: Set<string>;
  }>();
  const add = (platform: BridgePlatform, prefix: string, subject: string, fact: BridgeFact): void => {
    const groupKey = `${platform}\u0000${prefix}`;
    const group = counts.get(groupKey) ?? { platform, prefix, subject, keys: new Set<string>(), scoped: new Set<string>() };
    group.keys.add(factKey(platform, fact));
    if (fact.dynamicScope !== undefined) group.scoped.add(factKey(platform, fact));
    counts.set(groupKey, group);
  };
  for (const document of documents) {
    for (const fact of document.facts) {
      const dynamic = fact.dynamic || fact.channel === null;
      if (isDeclarationFact(fact)) {
        if (dynamic && rule.countsDeclarations(document, fact)) {
          add(document.platform, 'unjoined-dynamic-routes', 'route declaration or contract facts with a non-literal template', fact);
        }
      } else if (fact.kind !== 'route-call' || !rule.countsCalls(document)) {
        continue;
      } else if (dynamic) {
        add(document.platform, 'unjoined-dynamic-route-calls', 'route call facts with a non-literal template', fact);
      } else if (!rule.isAttributed(document, fact)) {
        add(document.platform, 'unjoined-unbound-route-calls',
          'route call facts without an attributed declaration side (paths and hosts are not reported)', fact);
      }
    }
  }
  return [...counts.values()].map(({ platform, prefix, subject, keys, scoped }) => ({
    platform,
    target: 'http',
    tool: 'isthmus',
    origin: 'consumer',
    message: `${prefix}: ${keys.size} ${subject} were not joined`
      + (scoped.size === 0 ? '' : `; ${scoped.size} of them declare a dynamicScope and only affect calls inside it`),
  }));
}

export { RouteExactBudgetError, RouteSuffixBudgetError, RouteScopeBudgetError, RouteShadowBudgetError };
