import type { BridgeTarget } from '../exchange/parse.ts';
import { compareStrings } from '../compare.ts';
import type {
  BridgeEndpoint,
  BridgeJoinResult,
  JoinLimitation,
  MatchedBoundaryName,
  RelationResolver,
  UnexportedBoundaryName,
  UnrequiredBoundaryName,
} from '../join/join.ts';
import {
  compareEndpoints,
  compareLimitations,
  isBridgeJoinDeferred,
  relationDeclKey,
} from '../join/join.ts';
import type { MessageBridgeJoin } from '../join/messages.ts';
import { messageTarget } from '../exchange/messages.ts';
import { httpMethods, parseRouteTemplate } from '../exchange/route-template.ts';
import type { CheckIssue } from './check-report.ts';
import { createCheckReport, persistenceIssueKeys } from './check-report.ts';
import { encodeSortedJson } from './sorted-json.ts';

/**
 * persistence 관계 주체를 요청하는 접두사다(`relation:users`, `relation:public.users`).
 *
 * bridge 주체와 이름 공간을 나눈다. 이름이 `relation:`으로 시작하는 bridge 키는 같은 이름의
 * 관계가 없을 때 이전처럼 그 이름으로 찾고(`createRelationPrefixedQuery`), 관계와 겹치면
 * 인코딩된 qualifiedName(`flutter:relation%3A…`)으로 질의한다.
 */
export const RELATION_SUBJECT_PREFIX = 'relation:';

/** query가 식별한 채널·메서드·모듈·컴포넌트·메시지·스트림·관계 키다. */
export interface BridgeQuerySubject {
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: 'channel' | 'method' | 'module' | 'component' | 'message' | 'stream' | 'event' | 'relation' | 'route';
  /** v2 주체에만 있다. `prefix`면 이름이 확정된 주소가 아니라 동적 주소의 증명된 접두사다. */
  readonly matching?: 'literal' | 'prefix';
}

/** relation 주체의 컬럼 하나에서 본 사용·선언 증거다. 사용이 관찰된 컬럼만 싣는다. */
export interface RelationQueryColumn {
  readonly column: string;
  readonly usedBy: readonly BridgeEndpoint[];
  readonly dependsOn: readonly BridgeEndpoint[];
}

/**
 * 한 브리지 키에서 본 호출 측과 수신 측 증거다.
 *
 * relation 주체에서 `usedBy`는 관계 수준 코드 사용, `dependsOn`은 카탈로그 선언이다.
 * `columns`와 `issues`는 relation 주체에만 실린다 — bridge 주체의 출력은 그대로다.
 */
export interface BridgeQueryResult {
  readonly subject: BridgeQuerySubject;
  readonly usedBy: readonly BridgeEndpoint[];
  readonly dependsOn: readonly BridgeEndpoint[];
  readonly columns?: readonly RelationQueryColumn[];
  readonly issues?: readonly CheckIssue[];
  /**
   * route 주체에만 실린다. 귀속된 dynamic 호출 중 증명된 리터럴 접두사(`channelPrefix`)가
   * 요청 템플릿의 접두사인 호출이다(품질 `prefix-candidate`). 판정에 쓰지 않는 후보다.
   */
  readonly prefixCandidates?: readonly BridgeEndpoint[];
}

/** cartograph query와 같은 상태 외피를 쓰는 브리지 질의 문서다. */
export interface BridgeQueryDocument {
  readonly status: 'found' | 'ambiguous' | 'notFound';
  readonly requested: string;
  /** bridge 주체는 `bridge`, relation 주체는 `persistence`, route 주체는 `http`다. */
  readonly level: 'bridge' | 'persistence' | 'http';
  readonly limitations: readonly JoinLimitation[];
  readonly result?: BridgeQueryResult;
  readonly candidates?: ReadonlyArray<{
    readonly qualifiedName: string;
  }>;
}

/** query 문서를 결정적인 JSON 문자열로 인코딩한다. */
export function encodeBridgeQuery(document: BridgeQueryDocument): string {
  return encodeSortedJson(document);
}

/**
 * 조인된 브리지에서 채널 또는 메서드 문자열을 질의한다.
 *
 * `messages`를 주면 BasicMessageChannel·EventChannel 경계도 `message`·`stream`
 * 주체로 질의할 수 있다. v1 채널과 이름이 같아도 qualifiedName의 kind 세그먼트로
 * 구분된다.
 */
export function createBridgeQuery(
  joined: BridgeJoinResult,
  requested: string,
  messages?: MessageBridgeJoin,
): BridgeQueryDocument {
  if (isBridgeJoinDeferred(joined)) {
    throw new Error('Cannot query a deferred bridge join.');
  }
  const limitations = messages === undefined
    ? joined.limitations
    : [...joined.limitations, ...messages.limitations].sort(compareLimitations);
  const results = [
    ...channelResults(joined),
    ...methodResults(joined),
    ...nameResults(joined.matchedModules, joined.moduleImportsWithoutExports,
      joined.moduleExportsWithoutImports, 'module'),
    ...nameResults(joined.matchedComponents, joined.componentRequiresWithoutExports,
      joined.componentExportsWithoutRequires, 'component'),
    ...(messages === undefined ? [] : messageResults(messages)),
  ];
  const exact = results.filter(
    ({ subject }) => subject.qualifiedName === requested,
  );
  if (exact.length > 1) return ambiguousQuery(limitations, requested, exact);
  if (exact[0] !== undefined) return foundQuery(limitations, requested, exact[0]);

  const named = results.filter(({ subject }) => subject.name === requested);
  if (named.length > 1) return ambiguousQuery(limitations, requested, named);
  if (named[0] !== undefined) return foundQuery(limitations, requested, named[0]);
  return {
    status: 'notFound',
    requested,
    level: 'bridge',
    limitations,
  };
}

/**
 * `relation:` 접두사로 요청한 주체를 질의한다.
 *
 * 먼저 persistence 관계로 해석하고, 관계가 선언으로도 사용으로도 없을(notFound) 때만 요청
 * 문자열 그대로를 bridge 키(채널·메서드·모듈·컴포넌트·메시지)로 찾는다. 접두사가 생기기
 * 전에는 `relation:foo` 같은 이름이 bridge 이름 그대로 질의됐으므로, 그런 bridge 키를 가진
 * 기존 입력(과 MCP `query` 호출)의 결과를 바꾸지 않기 위해서다. 문자열이 정확히 같은
 * 키만 찾으므로 추측한 연결이 아니다. 관계가 찾아지거나 모호하면 접두사를 명시한 관계가
 * 이기고, 그 bridge 키는 인코딩된 qualifiedName으로 질의한다. 둘 다 없으면 요청한 이름
 * 공간인 persistence의 notFound를 돌려준다.
 */
export function createRelationPrefixedQuery(
  joined: BridgeJoinResult,
  resolver: RelationResolver,
  requested: string,
  messages?: MessageBridgeJoin,
): BridgeQueryDocument {
  const relationQuery = createRelationQuery(joined, resolver, requested);
  if (relationQuery.status !== 'notFound') return relationQuery;
  const literalBridgeQuery = createBridgeQuery(joined, requested, messages);
  return literalBridgeQuery.status === 'notFound' ? relationQuery : literalBridgeQuery;
}

/**
 * persistence 관계 하나를 조인과 같은 해석 규칙으로 질의한다.
 *
 * 한정 이름은 정확히 같은 선언만, 비한정 이름은 마지막 세그먼트가 같은 선언이 하나일
 * 때만 찾고, 여럿이면 추측하지 않고 후보 선언으로 모호함을 돌려준다. 선언이 없어도 같은
 * 이름의 코드 사용이 관찰됐으면 선언 없는 관계로 찾는다(`relation-use-without-decl`).
 * 선언도 사용도 없으면 notFound다. 진단은 check 정책 그대로 이 관계에 속한 것만 싣는다.
 */
export function createRelationQuery(
  joined: BridgeJoinResult,
  resolver: RelationResolver,
  requested: string,
): BridgeQueryDocument {
  if (isBridgeJoinDeferred(joined)) {
    throw new Error('Cannot query a deferred bridge join.');
  }
  const name = requested.slice(RELATION_SUBJECT_PREFIX.length);
  const envelope = { requested, level: 'persistence' as const, limitations: joined.limitations };
  const resolution = resolver.resolveUse(name);
  if (resolution.status === 'ambiguous') {
    return {
      status: 'ambiguous', ...envelope,
      candidates: resolution.candidates.map((candidate) => ({
        qualifiedName: `${RELATION_SUBJECT_PREFIX}${candidate}`,
      })),
    };
  }
  const identity = resolver.useKey(name);
  const issues = createCheckReport(joined).issues.filter((issue) => issue.target === 'persistence' &&
    persistenceIssueKeys(issue, resolver).relations.includes(identity));
  const result = resolution.status === 'resolved'
    ? declaredRelationResult(joined, name, resolution.channel, issues)
    : undeclaredRelationResult(joined, resolver, name, identity, issues);
  return result === undefined ? { status: 'notFound', ...envelope } : { status: 'found', ...envelope, result };
}

/** 선언으로 해석된 관계의 관계·컬럼 사용과 선언을 모은다. 여러 사용 버킷을 합친다. */
function declaredRelationResult(
  joined: BridgeJoinResult,
  name: string,
  declChannel: string,
  issues: readonly CheckIssue[],
): BridgeQueryResult {
  const matched = joined.matchedRelations.filter(({ channel }) => channel === declChannel);
  const decls = matched[0]?.decls ??
    joined.relationDeclsWithoutUses.find(({ channel }) => channel === declChannel)?.decls ?? [];
  const columns = new Map<string, { column: string; usedBy: BridgeEndpoint[]; dependsOn: BridgeEndpoint[] }>();
  const columnEvidence = [
    ...joined.matchedColumns,
    ...joined.columnUsesWithoutDecls.map((item) => ({ ...item, decls: [] })),
  ].filter(({ channel }) => channel === declChannel);
  for (const { column, uses, decls: columnDecls, ...evidence } of columnEvidence) {
    // 대소문자만 다른 컬럼 철자는 조인과 같이 한 컬럼으로 합치고 최소 철자를 보고한다. 뜻을 정하지 못한 철자는 같은 철자의
    // 선언과 잇지 않은 채 따로 둔다.
    const key = JSON.stringify([relationDeclKey(declChannel, column), 'ambiguousEncoding' in evidence]);
    const entry = columns.get(key) ?? { column, usedBy: [], dependsOn: [] };
    if (compareStrings(column, entry.column) < 0) entry.column = column;
    for (const endpoint of uses) entry.usedBy.push(endpoint);
    for (const endpoint of columnDecls) entry.dependsOn.push(endpoint);
    columns.set(key, entry);
  }
  return {
    subject: relationSubject(name, declChannel),
    usedBy: uniqueSortedEndpoints(matched.flatMap(({ uses }) => uses)),
    dependsOn: uniqueSortedEndpoints(decls),
    columns: [...columns.values()]
      .map(({ column, usedBy, dependsOn }) => ({
        column, usedBy: uniqueSortedEndpoints(usedBy), dependsOn: uniqueSortedEndpoints(dependsOn),
      }))
      .sort((left, right) => compareStrings(left.column, right.column)),
    issues,
  };
}

/** 선언이 없는 이름이 코드에서 관찰됐으면 그 사용을 결과로, 아니면 undefined를 돌려준다. */
function undeclaredRelationResult(
  joined: BridgeJoinResult,
  resolver: RelationResolver,
  name: string,
  identity: string,
  issues: readonly CheckIssue[],
): BridgeQueryResult | undefined {
  // 사용 버킷(한정 여부 + 접은 이름)이 같은 항목은 조인 결과에 하나뿐이다.
  const undeclared = joined.relationUsesWithoutDecls
    .find(({ channel }) => resolver.useKey(channel) === identity);
  if (undeclared === undefined) return undefined;
  return {
    subject: relationSubject(name, undeclared.channel),
    usedBy: uniqueSortedEndpoints(undeclared.uses),
    dependsOn: [],
    columns: [],
    issues,
  };
}

/** relation 주체다. qualifiedName은 그대로 다시 질의하면 같은 관계로 해석되는 형태다. */
function relationSubject(name: string, channel: string): BridgeQuerySubject {
  return { name, qualifiedName: `${RELATION_SUBJECT_PREFIX}${channel}`, kind: 'relation' };
}

/** 여러 조인 항목에서 모은 끝점을 조인과 같은 순서로 정렬하고 중복을 없앤다. */
function uniqueSortedEndpoints(endpoints: readonly BridgeEndpoint[]): BridgeEndpoint[] {
  const sorted = [...endpoints].sort(compareEndpoints);
  return sorted.filter((endpoint, index) =>
    index === 0 || compareEndpoints(sorted[index - 1]!, endpoint) !== 0);
}

/** 유일하게 식별된 논리 키와 증거를 found 문서로 감싼다. */
function foundQuery(
  limitations: readonly JoinLimitation[],
  requested: string,
  result: BridgeQueryResult,
): BridgeQueryDocument {
  return {
    status: 'found',
    requested,
    level: 'bridge',
    limitations,
    result,
  };
}

/** 여러 논리 키가 같은 요청과 맞을 때 선택 가능한 정규화 이름을 돌려준다. */
function ambiguousQuery(
  limitations: readonly JoinLimitation[],
  requested: string,
  results: readonly BridgeQueryResult[],
): BridgeQueryDocument {
  return {
    status: 'ambiguous',
    requested,
    level: 'bridge',
    limitations,
    candidates: [
      ...new Map(
        results.map(({ subject }) => [
          subject.qualifiedName,
          { qualifiedName: subject.qualifiedName },
        ]),
      ).values(),
    ].sort((left, right) => compareStrings(left.qualifiedName, right.qualifiedName)),
  };
}

/**
 * v2 메시지·스트림 경계를 query result로 만든다. 양쪽 증거를 그대로 보존한다.
 *
 * 같은 문자열의 literal 주소와 접두사는 다른 주체다. 접두사는 kind 세그먼트를 `<kind>-prefix`로 나눠, 모호한 이름이
 * 돌려준 후보를 다시 질의하면 언제나 하나만 나오게 한다. literal의 식별자는 그대로다.
 */
function messageResults(messages: MessageBridgeJoin): BridgeQueryResult[] {
  return messages.routes.map((route) => {
    const kind = route.transport === 'react-native-event' ? 'event' : route.transport === 'event-channel' ? 'stream' : 'message';
    return {
      subject: {
        name: route.channel,
        qualifiedName: `${messageTarget(route.transport)}:${kind}${route.matching === 'prefix' ? '-prefix' : ''}:${encodeSubjectComponent(route.channel)}`,
        kind,
        matching: route.matching,
      },
      usedBy: route.senders,
      dependsOn: route.handlers,
    } satisfies BridgeQueryResult;
  });
}

/** 요청 문자열과 정확히 같은 논리 메서드 결과를 만든다. */
function methodResults(
  joined: BridgeJoinResult,
): BridgeQueryResult[] {
  const matched = joined.matchedMethods
    .map(({ target, channel, method, invocations, handlers }) =>
      makeMethodResult(target, channel, method, invocations, handlers),
    );
  const unhandled = joined.unhandledInvocations
    .map(({ target, channel, method, invocations }) =>
      makeMethodResult(target, channel, method, invocations, []),
    );
  const handlers = joined.handlersWithoutInvocations
    .map(({ target, channel, method, handlers }) =>
      makeMethodResult(target, channel, method, [], handlers),
    );
  return [...matched, ...unhandled, ...handlers];
}

/** 메서드 키와 양쪽 증거를 query result로 바꾼다. */
function makeMethodResult(
  target: BridgeTarget,
  channel: string,
  method: string,
  usedBy: readonly BridgeEndpoint[],
  dependsOn: readonly BridgeEndpoint[],
): BridgeQueryResult {
  return {
    subject: {
      name: method,
      qualifiedName:
        `${target}:${encodeSubjectComponent(channel)}#${encodeSubjectComponent(method)}`,
      kind: 'method',
    },
    usedBy,
    dependsOn,
  };
}

/** 요청 문자열과 정확히 같은 논리 채널 결과를 만든다. */
function channelResults(
  joined: BridgeJoinResult,
): BridgeQueryResult[] {
  const matched = joined.matchedChannels
    .map(({ target, channel, creations, registrations }) =>
      makeQueryResult(target, channel, 'channel', creations, registrations),
    );
  const unregistered = joined.unregisteredChannelCreations
    .map(({ target, channel, creations }) =>
      makeQueryResult(target, channel, 'channel', creations, []),
    );
  const registrations = joined.registrationsWithoutCreations
    .map(({ target, channel, registrations }) =>
      makeQueryResult(target, channel, 'channel', [], registrations),
    );
  return [...matched, ...unregistered, ...registrations];
}

/**
 * 요청 문자열과 정확히 같은 논리 모듈·컴포넌트 이름 결과를 만든다.
 *
 * mechanism이 섞인 이름은 매치·미수출·미호출 컬렉션에 동시에 나타날 수
 * 있으므로 (target, 이름)별로 합친다 — 같은 qualifiedName의 결과가 여럿이면
 * 재질의로도 풀리지 않는 영구 모호 상태가 된다.
 */
function nameResults(
  matched: readonly MatchedBoundaryName[],
  unexported: readonly UnexportedBoundaryName[],
  unrequired: readonly UnrequiredBoundaryName[],
  kind: 'module' | 'component',
): BridgeQueryResult[] {
  const merged = new Map<string, {
    target: BridgeTarget;
    name: string;
    usedBy: BridgeEndpoint[];
    dependsOn: BridgeEndpoint[];
  }>();
  const merge = (
    target: BridgeTarget,
    name: string,
    usedBy: readonly BridgeEndpoint[],
    dependsOn: readonly BridgeEndpoint[],
  ): void => {
    // 합침 키의 NUL 구분자는 파서가 이름의 제어문자를 거부한다는 데 의존한다 —
    // parse를 우회해 조립하는 경로가 생기면 이 구분자는 안전하지 않다.
    const key = `${target}\u0000${name}`;
    const entry = merged.get(key) ??
      { target, name, usedBy: [], dependsOn: [] };
    for (const endpoint of usedBy) entry.usedBy.push(endpoint);
    for (const endpoint of dependsOn) entry.dependsOn.push(endpoint);
    merged.set(key, entry);
  };
  for (const { target, channel, callers, receivers } of matched) {
    merge(target, channel, callers, receivers);
  }
  for (const { target, channel, callers } of unexported) {
    merge(target, channel, callers, []);
  }
  for (const { target, channel, receivers } of unrequired) {
    merge(target, channel, [], receivers);
  }
  return [...merged.values()].map(({ target, name, usedBy, dependsOn }) =>
    makeQueryResult(target, name, kind, usedBy, dependsOn));
}

/** 조인 키와 양쪽 증거를 query result 골격으로 바꾼다. */
function makeQueryResult(
  target: BridgeTarget,
  name: string,
  kind: 'channel' | 'method' | 'module' | 'component',
  usedBy: readonly BridgeEndpoint[],
  dependsOn: readonly BridgeEndpoint[],
): BridgeQueryResult {
  return {
    subject: {
      name,
      // 모듈·컴포넌트는 kind 세그먼트를 넣어야 같은 이름의 채널·서로 다른 종류와
      // qualifiedName이 충돌하지 않아 모호성을 재질의로 풀 수 있다.
      qualifiedName: kind === 'channel'
        ? `${target}:${encodeSubjectComponent(name)}`
        : `${target}:${kind}:${encodeSubjectComponent(name)}`,
      kind,
    },
    usedBy,
    dependsOn,
  };
}

/**
 * qualifiedName 구분자(:와 #)와 이스케이프 문자(%)를 가역적인 퍼센트 표기로
 * 바꾼다. 세 문자를 모두 이스케이프하므로 첫 `:`와 `#` 기준으로 나눠 되돌릴 수
 * 있다 — 채널·메서드 이름에 `:`가 들어도 소비자의 분해가 모호해지지 않는다.
 */
function encodeSubjectComponent(value: string): string {
  return value
    .replaceAll('%', '%25')
    .replaceAll('#', '%23')
    .replaceAll(':', '%3A');
}

/**
 * http route 주체를 요청하는 접두사다(`route:GET /api/v1/items/{}`).
 *
 * 형식은 `route:[<METHOD> ]<template>[ <scope>]`다. METHOD는 HTTP 동사·`ANY`·`?`(동사가
 * 동적인 호출)이고 생략하면 모든 method다. 템플릿에는 공백이 올 수 없으므로 템플릿 뒤의
 * 나머지 전체가 scope다. 찾은 주체의 qualifiedName은 세 부분을 모두 적은 형태라 다시
 * 질의하면 같은 주체로 해석된다.
 */
export const ROUTE_SUBJECT_PREFIX = 'route:';

/** 해석한 route 주체 요청이다. */
export interface RouteSubjectRequest {
  readonly method?: string;
  readonly template: string;
  readonly scope?: string;
}

/** route 주체 요청을 해석한다. 형식이 틀리면 undefined다(호출 오류). */
export function parseRouteSubject(requested: string): RouteSubjectRequest | undefined {
  const body = requested.slice(ROUTE_SUBJECT_PREFIX.length);
  const tokens = body.split(' ');
  const hasMethod = !(tokens[0] ?? '').startsWith('/');
  const method = hasMethod ? tokens[0] : undefined;
  const template = hasMethod ? tokens[1] : tokens[0];
  const scope = tokens.slice(hasMethod ? 2 : 1).join(' ');
  if (template === undefined || !parseRouteTemplate(template).ok) return undefined;
  if (method !== undefined && !routeSubjectMethods.has(method)) return undefined;
  return {
    ...(method === undefined ? {} : { method }),
    template,
    ...(scope.length === 0 ? {} : { scope }),
  };
}

/** route 주체에 쓸 수 있는 method 토큰이다. `?`는 동사가 동적인 호출이다. */
const routeSubjectMethods = new Set<string>([...httpMethods, 'ANY', '?']);

/**
 * `route:` 접두사로 요청한 주체를 질의한다.
 *
 * 먼저 http route로 찾고, 없을(notFound) 때만 요청 문자열 그대로를 bridge 키로 찾는다.
 * 접두사가 생기기 전에 `route:`로 시작하는 bridge 이름을 질의하던 입력의 결과를 바꾸지
 * 않기 위해서다. 둘 다 없으면 http의 notFound를 돌려준다.
 */
export function createRoutePrefixedQuery(
  joined: BridgeJoinResult,
  requested: string,
  subject: RouteSubjectRequest,
  messages?: MessageBridgeJoin,
): BridgeQueryDocument {
  const routeQuery = createRouteQuery(joined, requested, subject);
  if (routeQuery.status !== 'notFound') return routeQuery;
  const literalBridgeQuery = createBridgeQuery(joined, requested, messages);
  return literalBridgeQuery.status === 'notFound' ? routeQuery : literalBridgeQuery;
}

/**
 * http route 하나를 질의한다. 요청 템플릿과 정확히 같은 선언 측 키(decl·contract)와 호출 키를
 * (scope, method)별 주체로 모은다. 주체가 여럿이면 qualifiedName 후보로 모호함을 돌려준다.
 *
 * `usedBy`는 그 키의 귀속 호출과 그 키의 선언에 match된 귀속 호출, `dependsOn`은 그 키의
 * decl·contract와 그 키의 호출이 match된 선언이다. 귀속되지 않은 호출은 어디에도 싣지 않는다.
 */
export function createRouteQuery(
  joined: BridgeJoinResult,
  requested: string,
  subject: RouteSubjectRequest,
): BridgeQueryDocument {
  if (isBridgeJoinDeferred(joined)) {
    throw new Error('Cannot query a deferred bridge join.');
  }
  const envelope = { requested, level: 'http' as const, limitations: joined.limitations };
  const subjects = collectRouteSubjects(joined, subject);
  if (subjects.length > 1) {
    return {
      status: 'ambiguous', ...envelope,
      candidates: subjects.map(({ qualifiedName }) => ({ qualifiedName }))
        .sort((left, right) => compareStrings(left.qualifiedName, right.qualifiedName)),
    };
  }
  const found = subjects[0];
  if (found === undefined) return { status: 'notFound', ...envelope };
  const issues = joined.routes === undefined ? [] : createCheckReport(joined).issues.filter((issue) =>
    issue.target === 'http' && issue.scope === found.scope && issue.channel === subject.template &&
    (issue.method ?? '?') === found.method);
  return {
    status: 'found', ...envelope,
    result: {
      subject: {
        name: `${found.method} ${subject.template}`,
        qualifiedName: found.qualifiedName,
        kind: 'route',
      },
      usedBy: uniqueSortedEndpoints(found.usedBy),
      dependsOn: uniqueSortedEndpoints(found.dependsOn),
      issues,
      prefixCandidates: uniqueSortedEndpoints(found.prefixCandidates),
    },
  };
}

/** 조립 중인 route 주체다. */
interface RouteSubjectEntry {
  readonly scope: string;
  readonly method: string;
  readonly qualifiedName: string;
  readonly usedBy: BridgeEndpoint[];
  readonly dependsOn: BridgeEndpoint[];
  readonly prefixCandidates: BridgeEndpoint[];
}

/** 요청과 맞는 (scope, method) 주체를 모은다. */
function collectRouteSubjects(joined: BridgeJoinResult, subject: RouteSubjectRequest): RouteSubjectEntry[] {
  const entries = new Map<string, RouteSubjectEntry>();
  const entry = (scope: string, method: string): RouteSubjectEntry => {
    const qualifiedName = `${ROUTE_SUBJECT_PREFIX}${method} ${subject.template} ${scope}`;
    const existing = entries.get(qualifiedName) ??
      { scope, method, qualifiedName, usedBy: [], dependsOn: [], prefixCandidates: [] };
    entries.set(qualifiedName, existing);
    return existing;
  };
  const wanted = (scope: string, method: string, template: string): boolean =>
    template === subject.template && (subject.method === undefined || subject.method === method) &&
    (subject.scope === undefined || subject.scope === scope);
  for (const scope of joined.routes?.scopes ?? []) {
    for (const fact of [...scope.decls, ...scope.contracts]) {
      if (wanted(scope.scope, fact.declaration.method, fact.declaration.template)) {
        entry(scope.scope, fact.declaration.method).dependsOn.push(fact.endpoint);
      }
    }
    for (const call of scope.calls) {
      const callMethod = call.method ?? '?';
      const callWanted = wanted(scope.scope, callMethod, call.template);
      for (const [side, facts] of [['decl', scope.decls], ['contract', scope.contracts]] as const) {
        const outcome = call[side];
        if (outcome?.status !== 'matched') continue;
        for (const target of outcome.targets) {
          if (callWanted) entry(scope.scope, callMethod).dependsOn.push(facts[target.id]!.endpoint);
          if (wanted(scope.scope, target.method, target.template)) {
            entry(scope.scope, target.method).usedBy.push(call.endpoint);
          }
        }
      }
      if (callWanted) entry(scope.scope, callMethod).usedBy.push(call.endpoint);
    }
    for (const found of entries.values()) {
      if (found.scope !== scope.scope) continue;
      for (const prefixCall of scope.prefixCalls) {
        if (subject.template.startsWith(prefixCall.channelPrefix) &&
          (prefixCall.method === undefined || found.method === 'ANY' || prefixCall.method === found.method)) {
          found.prefixCandidates.push(prefixCall.endpoint);
        }
      }
    }
  }
  return [...entries.values()];
}
