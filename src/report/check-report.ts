import type { BridgeReceiverPlatform, BridgeTarget } from '../exchange/parse.ts';
import { isBridgeReceiverDocument, isReceiverPlatform } from '../exchange/parse.ts';
import type { BridgeMessageTransport } from '../exchange/messages.ts';
import { messageTarget } from '../exchange/messages.ts';
import type {
  BridgeEndpoint,
  BridgeJoinResult,
  JoinLimitation,
  RelationResolver,
} from '../join/join.ts';
import {
  isAmbiguousColumnName,
  compareLimitations, isBridgeJoinDeferred, platformUnhandledInvocations, RelationNameScope,
} from '../join/join.ts';
import { MessageAddressIndex } from '../join/message-address.ts';
import type { MessageBridgeJoin } from '../join/messages.ts';
import { countMatchedRoutes, createRouteIssues } from './route-issues.ts';
import { encodeSortedJson } from './sorted-json.ts';

/** check 결과 개수를 빠르게 판단할 요약이다. */
export interface CheckSummary {
  readonly errors: number;
  readonly warnings: number;
  readonly matchedChannels: number;
  readonly matchedMethods: number;
  readonly matchedModules: number;
  readonly matchedComponents: number;
  /**
   * persistence 도메인 입력이 있을 때만 실리는, 양쪽이 관찰된 관계·컬럼 수다.
   * bridge만 입력하면 키가 빠져 기존 소비자의 요약 비교를 깨지 않는다.
   */
  readonly matchedRelations?: number;
  readonly matchedColumns?: number;
  /**
   * v2 BasicMessageChannel 입력이 있을 때만 실린다 — 양쪽이 관찰된 채널 수다.
   *
   * v1만 입력하면 필드 자체가 없어 기존 소비자의 요약 비교를 깨지 않는다.
   */
  readonly matchedMessages?: number;
  /** v2 EventChannel 입력이 있을 때만 실리는, 양쪽이 관찰된 스트림 수다. */
  readonly matchedStreams?: number;
  /** RN 전역 이벤트에서 구독과 방출이 모두 관찰된 이름 수다. */
  readonly matchedEvents?: number;
  /**
   * http 입력이 있을 때만 실리는, 선언 측(decl 또는 contract)과 match된 귀속 호출 키
   * (scope·method·템플릿·앵커) 수다. 없으면 키가 빠져 기존 요약을 깨지 않는다.
   */
  readonly matchedRoutes?: number;
  /** 입력 문서 전체가 관찰한 fact 수다. 0이면 아무것도 관찰하지 못한 실행이다. */
  readonly observedFacts: number;
  /** 이 실행에 보고된 분석 한계 수다. */
  readonly observedLimitations: number;
  /** 베이스라인이 적용된 실행에서만 실리는 억제된 이슈 수다. */
  readonly suppressed?: number;
  /** 베이스라인이 적용된 실행에서만 실리는, 현재 이슈와 맞지 않는 항목 수다. */
  readonly staleBaselineEntries?: number;
}

/**
 * http 도메인 진단 종류다. SARIF 규칙 목록은 http 입력이 있을 때만 이 코드를 싣는다 —
 * http가 없는 입력의 SARIF 출력을 바이트 단위로 유지하기 위해서다.
 */
export const httpIssueCodes = [
  'route-call-without-decl',
  'route-call-without-decl-unverified',
  'route-method-mismatch',
  'route-method-mismatch-unverified',
  'route-call-without-contract',
  'route-call-without-contract-unverified',
  'route-decl-without-call',
  'route-decl-without-call-unverified',
  'route-contract-without-call',
  'route-contract-without-call-unverified',
  'route-contract-without-decl',
  'route-decl-without-contract',
  'ambiguous-route-call',
  'route-trailing-slash-mismatch',
  'route-case-mismatch',
  'route-decl-conflict',
  'route-decl-shadowed',
  'route-decl-path-shadowed',
] as const;

/**
 * 같은 채널을 등록한 수신 플랫폼 하나에서만 핸들러가 빠진 호출의 진단 종류다. 둘 다 warning이다 —
 * `Platform.isIOS` 분기처럼 의도적으로 한 플랫폼에만 구현하는 호출이 있다. SARIF 규칙 목록은 이
 * 진단이 있을 때만 이 코드를 싣는다. 수신 플랫폼이 하나뿐인 입력의 SARIF를 바이트 단위로 유지한다.
 */
export const platformIssueCodes = [
  'invocation-unhandled-on-platform',
  'invocation-unhandled-on-platform-unverified',
] as const;

/**
 * check가 보고하는 안정적인 진단 종류다.
 *
 * `-unverified` 종류는 수신 측이 스스로 분석 공백을 신고해, 핸들러가 없는 것인지
 * 보지 못한 것인지 구분할 수 없는 경우다. 사실과 증거는 같지만 판정이 아니다.
 */
export const checkIssueCodes = [
  'unhandled-invocation',
  'unhandled-invocation-unverified',
  ...platformIssueCodes,
  'unregistered-channel-creation',
  'unregistered-channel-creation-unverified',
  'registration-without-creation',
  'handler-without-invocation',
  'handler-without-invocation-unverified',
  'module-import-without-export',
  'module-import-without-export-unverified',
  'module-import-without-export-optional',
  'module-import-mechanism-mismatch',
  'module-export-without-import',
  'module-export-without-import-unverified',
  'module-export-mechanism-mismatch',
  'component-require-without-export',
  'component-require-without-export-unverified',
  'component-require-mechanism-mismatch',
  'component-export-without-require',
  'component-export-without-require-unverified',
  'component-export-mechanism-mismatch',
  'unhandled-message-send',
  'unhandled-message-send-unverified',
  'message-handler-without-send',
  'unhandled-stream-listen',
  'unhandled-stream-listen-unverified',
  'stream-handler-without-listen',
  'event-listen-without-emit',
  'event-listen-without-emit-unverified',
  'event-emit-without-listen',
  'event-emit-without-listen-unverified',
  'relation-use-without-decl',
  'relation-use-without-decl-unverified',
  'ambiguous-relation-use',
  'relation-decl-without-use',
  'relation-decl-without-use-unverified',
  'column-use-without-decl',
  'column-use-without-decl-unverified',
  ...httpIssueCodes,
] as const;

/** check가 보고하는 안정적인 진단 종류다. */
export type CheckIssueCode = (typeof checkIssueCodes)[number];

/**
 * channel에 선언 측 이름(해석된 선언의 철자)을 싣는 persistence 진단 코드다.
 *
 * 나머지 persistence 진단(`relation-use-without-decl*`, `ambiguous-relation-use`)은
 * 생산자가 쓴 사용 측 이름을 싣는다. 선택한 사실과 진단을 같은 관계로 대조하는
 * 소비자(impact)는 어느 쪽 이름인지 알아야 조인과 같은 해석 규칙을 적용할 수 있다.
 */
const declNamedPersistenceIssueCodes: ReadonlySet<CheckIssueCode> = new Set<CheckIssueCode>([
  'column-use-without-decl',
  'column-use-without-decl-unverified',
  'relation-decl-without-use',
  'relation-decl-without-use-unverified',
]);

/** persistence 진단 하나가 속한 논리 관계 키와 (컬럼 진단이면) (관계, 컬럼) 키다. */
export interface PersistenceIssueKeys {
  /** 진단 채널의 관계 키. 모호한 사용이면 후보 선언들의 키도 뒤에 붙는다. */
  readonly relations: readonly string[];
  readonly column?: string;
  /** 컬럼 이름의 뜻이 갈리는 사용의 진단인지다. 같은 철자를 쓴 다른 생산자의 진단과 구분한다. */
  readonly ambiguousColumn?: true;
}

/**
 * persistence 진단을 조인과 같은 해석 규칙의 관계 키로 바꾼다.
 *
 * 선택한 사실(impact)이나 질의한 관계(query)와 진단을 원문 문자열로 대조하면
 * 비한정 사용 'users'와 한정 선언 이름 'public.users'가 서로 다른 관계로 보인다.
 * 채널이 선언 측 이름인지 사용 측 이름인지에 따라 같은 해석기의 다른 키를 쓴다.
 */
export function persistenceIssueKeys(
  issue: CheckIssue,
  resolver: RelationResolver,
): PersistenceIssueKeys {
  const key = declNamedPersistenceIssueCodes.has(issue.code) ? resolver.declKey : resolver.useKey;
  return {
    relations: [key(issue.channel), ...(issue.candidates ?? []).map((candidate) => resolver.declKey(candidate))],
    ...(issue.method === undefined ? {} : { column: key(issue.channel, issue.method) }),
    // 조인이 뜻이 갈리는 사용을 따로 묶으므로 증거 하나로 정해진다.
    ...(issue.method !== undefined && issue.evidence.some(({ platform }) => isAmbiguousColumnName(platform, issue.method!))
      ? { ambiguousColumn: true as const } : {}),
  };
}

/** 삭제 판정 없이 경계 불일치 사실과 증거만 전달한다. */
export interface CheckIssue {
  readonly severity: 'error' | 'warning';
  readonly code: CheckIssueCode;
  readonly target: BridgeTarget;
  readonly channel: string;
  readonly method?: string;
  /**
   * `invocation-unhandled-on-platform*`에서 핸들러가 빠진 수신 플랫폼이다. 진단 신원의 원소라
   * 베이스라인 억제와 지문이 플랫폼마다 갈린다. 다른 코드에는 없어 기존 진단의 출력·신원이 그대로다.
   */
  readonly platform?: BridgeReceiverPlatform;
  /**
   * `invocation-unhandled-on-platform*`에서 상한 때문에 증거에 싣지 않은 빠진 플랫폼의 채널 등록 수다.
   * 0이면 키가 없다.
   */
  readonly omittedRegistrations?: number;
  readonly evidence: readonly BridgeEndpoint[];
  /**
   * `ambiguous-relation-use`에서 비한정 이름이 닿을 수 있는 선언 측 한정
   * 이름 후보다. 다른 코드에는 없다.
   */
  readonly candidates?: readonly string[];
  /**
   * http 진단 신원의 5번째 원소다(매니페스트가 없으면 service 문자열, 단일 서비스 입력이면
   * `default`). 두 scope가 같은 (method, 템플릿)에 진단을 내도 베이스라인 억제와 지문이 섞이지
   * 않게 한다. http 외 진단에는 없어 기존 키가 바이트 단위로 유지된다.
   */
  readonly scope?: string;
  /**
   * 베이스라인이 이 이슈를 인정된 상태로 억제했다는 표시다.
   *
   * 사실·증거·심각도는 그대로 보존하고, 요약의 error·warning 계산과
   * `--strict`에서만 빼는다. 억제 자체를 지우면 베이스라인이 무엇을
   * 삼켰는지 보고서에서 사라진다.
   */
  readonly suppressed?: true;
}

/** 에이전트와 CI가 소비할 check 문서다. */
export interface CheckReport {
  readonly format: 'isthmus-check';
  readonly version: 1;
  readonly summary: CheckSummary;
  readonly issues: readonly CheckIssue[];
  readonly limitations: readonly JoinLimitation[];
}

/** check 문서를 결정적인 JSON 문자열로 인코딩한다. */
export function encodeCheckReport(report: CheckReport): string {
  return encodeSortedJson(report);
}

/**
 * v1 조인 결과와 선택적 v2 메시지 조인을 정책 심각도가 포함된 check 문서로 바꾼다.
 *
 * `messages`를 주면 transport별 진단 코드와 수신 공백 완화를 함께 싣고,
 * 요약에 `matchedMessages`/`matchedStreams`를 더한다. v1만 쓰는 호출자의
 * 출력은 그대로 유지된다.
 */
export function createCheckReport(
  joined: BridgeJoinResult,
  messages?: MessageBridgeJoin,
): CheckReport {
  if (isBridgeJoinDeferred(joined)) {
    throw new Error('Cannot create a check report from a deferred bridge join.');
  }
  const limitations = messages === undefined
    ? joined.limitations
    : [...joined.limitations, ...messages.limitations,
        ...unmatchedPrefixLimitations(messages)].sort(compareLimitations);
  const gaps = receiverCoverageGaps([...joined.limitations,
    ...(messages?.limitations ?? []).filter(hidesWholeSource)]);
  const hidesCallers = callerCoverageGap(limitations);
  const issues: CheckIssue[] = [
    ...joined.unhandledInvocations.map<CheckIssue>((item) => ({
      severity: gaps.hidesHandlers(item.target, item.channel) ? 'warning' : 'error',
      code: gaps.hidesHandlers(item.target, item.channel)
        ? 'unhandled-invocation-unverified'
        : 'unhandled-invocation',
      target: item.target,
      channel: item.channel,
      method: item.method,
      evidence: item.invocations,
    })),
    ...platformUnhandledInvocations(joined).map<CheckIssue>((item) => ({
      severity: 'warning',
      code: gaps.hidesHandlersOn(item.platform, item.target, item.channel)
        ? 'invocation-unhandled-on-platform-unverified'
        : 'invocation-unhandled-on-platform',
      target: item.target,
      channel: item.channel,
      method: item.method,
      platform: item.platform,
      // 호출 위치, 빠진 플랫폼의 채널 등록(핸들러를 더할 곳, 상한까지), 다른 플랫폼의 핸들러 순이다.
      evidence: [...item.invocations, ...item.registrations, ...item.handlers],
      ...(item.omittedRegistrations === 0 ? {} : { omittedRegistrations: item.omittedRegistrations }),
    })),
    ...joined.unregisteredChannelCreations.map<CheckIssue>((item) => ({
      severity: gaps.hidesRegistrations(item.target, item.channel) ? 'warning' : 'error',
      code: gaps.hidesRegistrations(item.target, item.channel)
        ? 'unregistered-channel-creation-unverified'
        : 'unregistered-channel-creation',
      target: item.target,
      channel: item.channel,
      evidence: item.creations,
    })),
    ...joined.registrationsWithoutCreations.map<CheckIssue>((item) => ({
      severity: 'warning',
      code: 'registration-without-creation',
      target: item.target,
      channel: item.channel,
      evidence: item.registrations,
    })),
    ...joined.handlersWithoutInvocations.map<CheckIssue>((item) => ({
      severity: 'warning',
      code: hidesCallers(item.target) ? 'handler-without-invocation-unverified' : 'handler-without-invocation',
      target: item.target,
      channel: item.channel,
      method: item.method,
      evidence: item.handlers,
    })),
    ...joined.moduleImportsWithoutExports.map<CheckIssue>((item) => {
      // 같은 이름의 export가 mechanism만 다르게 관찰됐다면 진짜 공백이 아니라
      // 해석 경로 불일치다 — 코어 호출×Expo export의 상호운용 여부가 미해결이므로
      // error가 아니라 별도 warning으로 내린다. optional 판정보다 앞서야 한다 —
      // 수신 측 export가 관찰된 상황에 "미검증" 문구를 붙이면 틀리다.
      const mismatched = item.incompatibleReceivers !== undefined;
      // 호출자 전부가 부재 허용 API(requireOptionalNativeModule·Registry.get)를
      // 썼다면 미수출은 크래시가 아니라 null 반환이다 — 호출자가 감당하므로
      // warning으로 내린다. 하나라도 던지는 호출자가 있으면 error를 유지한다.
      const allOptional = item.callers.length > 0 &&
        item.callers.every((caller) => caller.optional === true);
      return {
        severity: mismatched || allOptional || gaps.hidesExports(item.target)
          ? 'warning'
          : 'error',
        code: mismatched
          ? 'module-import-mechanism-mismatch'
          : allOptional
            ? 'module-import-without-export-optional'
            : gaps.hidesExports(item.target)
              ? 'module-import-without-export-unverified'
              : 'module-import-without-export',
        target: item.target,
        channel: item.channel,
        // 불일치 수신 측 위치까지 실어야 어느 export가 다른 경로로
        // 해석되는지 보고서에서 보인다.
        evidence: [...item.callers, ...(item.incompatibleReceivers ?? [])],
      };
    }),
    ...joined.moduleExportsWithoutImports.map<CheckIssue>((item) => ({
      severity: 'warning',
      // 같은 이름의 호출이 mechanism만 다르게 관찰됐다면 미호출이 아니라
      // 해석 경로 불일치다.
      code: item.incompatibleCallers !== undefined
        ? 'module-export-mechanism-mismatch'
        : hidesCallers(item.target)
          ? 'module-export-without-import-unverified'
          : 'module-export-without-import',
      target: item.target,
      channel: item.channel,
      evidence: [...item.receivers, ...(item.incompatibleCallers ?? [])],
    })),
    ...joined.componentRequiresWithoutExports.map<CheckIssue>((item) => {
      const mismatched = item.incompatibleReceivers !== undefined;
      // Expo 측 requireNativeViewManager에는 코어 폴백이 없어, 관찰된 export가
      // 모두 코어라면 호출은 확정된 미수출 error다. 코어 호출×Expo export만은
      // 상호운용이 미해결이므로 warning으로 내린다.
      const allExpoCallers = item.callers.length > 0 &&
        item.callers.every((caller) => caller.mechanism === 'expo');
      const unresolved = mismatched && !allExpoCallers;
      return {
        severity: unresolved || gaps.hidesExports(item.target)
          ? 'warning'
          : 'error',
        code: unresolved
          ? 'component-require-mechanism-mismatch'
          : gaps.hidesExports(item.target)
            ? 'component-require-without-export-unverified'
            : 'component-require-without-export',
        target: item.target,
        channel: item.channel,
        evidence: [...item.callers, ...(item.incompatibleReceivers ?? [])],
      };
    }),
    ...joined.componentExportsWithoutRequires.map<CheckIssue>((item) => ({
      severity: 'warning',
      code: item.incompatibleCallers !== undefined
        ? 'component-export-mechanism-mismatch'
        : hidesCallers(item.target)
          ? 'component-export-without-require-unverified'
          : 'component-export-without-require',
      target: item.target,
      channel: item.channel,
      evidence: [...item.receivers, ...(item.incompatibleCallers ?? [])],
    })),
    ...joined.relationUsesWithoutDecls.map<CheckIssue>((item) => ({
      severity: gaps.hidesDecls(item.target, item.channel) ? 'warning' : 'error',
      code: gaps.hidesDecls(item.target, item.channel)
        ? 'relation-use-without-decl-unverified'
        : 'relation-use-without-decl',
      target: item.target,
      channel: item.channel,
      evidence: item.uses,
    })),
    ...joined.columnUsesWithoutDecls.map<CheckIssue>((item) => ({
      severity: item.ambiguousEncoding === true || gaps.hidesDecls(item.target, item.channel) ? 'warning' : 'error',
      code: item.ambiguousEncoding === true || gaps.hidesDecls(item.target, item.channel)
        ? 'column-use-without-decl-unverified'
        : 'column-use-without-decl',
      target: item.target,
      channel: item.channel,
      method: item.column,
      evidence: item.uses,
    })),
    ...joined.ambiguousRelationUses.map<CheckIssue>((item) => ({
      severity: 'warning',
      code: 'ambiguous-relation-use',
      target: item.target,
      channel: item.channel,
      evidence: item.uses,
      candidates: item.candidates,
    })),
    ...joined.relationDeclsWithoutUses.map<CheckIssue>((item) => ({
      severity: 'warning',
      code: gaps.hidesRelationUses(item.target) || item.ambiguouslyUsed === true
        ? 'relation-decl-without-use-unverified'
        : 'relation-decl-without-use',
      target: item.target,
      channel: item.channel,
      evidence: item.decls,
    })),
    ...(joined.routes === undefined ? [] : createRouteIssues(joined.routes)),
    ...(messages === undefined ? [] : createMessageIssues(messages, joined.limitations, hidesCallers)),
  ];
  return {
    format: 'isthmus-check',
    version: 1,
    summary: {
      errors: issues.filter(({ severity }) => severity === 'error').length,
      warnings: issues.filter(({ severity }) => severity === 'warning').length,
      matchedChannels: joined.matchedChannels.length,
      matchedMethods: joined.matchedMethods.length,
      matchedModules: joined.matchedModules.length,
      matchedComponents: joined.matchedComponents.length,
      // persistence 입력이 있을 때만 실린다 — bridge만 있는 요약을 깨지 않는다.
      ...(joined.matchedRelations.length > 0 ||
          joined.relationUsesWithoutDecls.length > 0 ||
          joined.relationDeclsWithoutUses.length > 0 ||
          joined.ambiguousRelationUses.length > 0 ||
          joined.matchedColumns.length > 0 ||
          joined.columnUsesWithoutDecls.length > 0
        ? {
          matchedRelations: joined.matchedRelations.length,
          matchedColumns: joined.matchedColumns.length,
        }
        : {}),
      ...(joined.routes === undefined ? {} : { matchedRoutes: countMatchedRoutes(joined.routes) }),
      ...(messages === undefined ? {} : {
        matchedMessages: matchedMessageRoutes(messages, 'basic-message-channel'),
        matchedStreams: matchedMessageRoutes(messages, 'event-channel'),
        ...(messages.routes.some(({ transport }) => transport === 'react-native-event') ? {
          matchedEvents: matchedMessageRoutes(messages, 'react-native-event'),
        } : {}),
      }),
      observedFacts: joined.observedFacts + (messages?.observedFacts ?? 0),
      observedLimitations: limitations.length,
    },
    issues,
    limitations,
  };
}

/** v2 transport별 check 진단 코드·수신 공백 접두사·미대응 한계 이름이다. */
const messageTransportPolicies = {
  'basic-message-channel': {
    send: 'unhandled-message-send',
    sendUnverified: 'unhandled-message-send-unverified',
    handler: 'message-handler-without-send',
    handlerUnverified: 'message-handler-without-send',
    gap: 'unattributed-message-handles:',
    unmatched: 'unmatched-message-boundary',
    subject: 'message',
  },
  'event-channel': {
    send: 'unhandled-stream-listen',
    sendUnverified: 'unhandled-stream-listen-unverified',
    handler: 'stream-handler-without-listen',
    handlerUnverified: 'stream-handler-without-listen',
    gap: 'unattributed-stream-handles:',
    unmatched: 'unmatched-stream-boundary',
    subject: 'stream',
  },
  'react-native-event': {
    send: 'event-listen-without-emit',
    sendUnverified: 'event-listen-without-emit-unverified',
    handler: 'event-emit-without-listen',
    handlerUnverified: 'event-emit-without-listen-unverified',
    gap: 'unattributed-event-emits:',
    unmatched: 'unmatched-event-boundary',
    subject: 'event',
  },
} as const satisfies Record<BridgeMessageTransport, {
  send: CheckIssueCode;
  sendUnverified: CheckIssueCode;
  handler: CheckIssueCode;
  /** 호출 측이 읽지 않은 소스를 신고했을 때의 코드다. JS가 호출 측인 transport만 다르다. */
  handlerUnverified: CheckIssueCode;
  gap: string;
  unmatched: string;
  subject: string;
}>;

/**
 * literal channel을 그 방향에서 관찰한 prefix가 덮는지 찾는다.
 *
 * prefix 경계의 `senders`·`handlers`에는 literal 상대편도 투영되므로 그 목록으로 판단하면, 발신 측 접두사 하나가 형제
 * literal 핸들러를 끌어와 모든 literal 발신을 덮는다. 생산자가 신고한 방향(`prefixes`)만 근거로 쓴다.
 */
function prefixCoverage(messages: MessageBridgeJoin):
  (route: { readonly channel: string; readonly transport: BridgeMessageTransport }, side: 'senders' | 'handlers') => boolean {
  const indexes = new Map<string, MessageAddressIndex<true>>();
  for (const { transport, side, channel } of messages.prefixes) {
    const key = JSON.stringify([transport, side]);
    const index = indexes.get(key) ?? new MessageAddressIndex<true>();
    index.add(channel, 'prefix', true);
    indexes.set(key, index);
  }
  return (route, side) => (indexes.get(JSON.stringify([route.transport, side]))?.matching(route.channel).length ?? 0) > 0;
}

/**
 * v1과 같은 짝 규칙으로 v2 메시지·스트림 경계 진단을 만든다.
 *
 * 수신 공백은 같은 transport의 문서가 신고한 것과, 소스 전체를 가려 transport를 가리지 않는 것만 본다. v1 MethodChannel의
 * 공백이나 카탈로그 문서의 한계는 v2 핸들러를 가리지 못한다.
 */
function createMessageIssues(
  messages: MessageBridgeJoin,
  methodLimitations: readonly JoinLimitation[],
  hidesCallers: (target: BridgeTarget) => boolean,
): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const coveredByPrefix = prefixCoverage(messages);
  const shared = [...methodLimitations, ...messages.limitations].filter(hidesWholeSource);
  const transportGaps = new Map<BridgeMessageTransport, { gaps: ReceiverCoverageGaps; unattributed: boolean }>();
  const gapsOf = (transport: BridgeMessageTransport) => {
    const known = transportGaps.get(transport);
    if (known !== undefined) return known;
    const own = messages.limitationsByTransport.get(transport) ?? [];
    const created = {
      gaps: receiverCoverageGaps([...own, ...shared]),
      unattributed: own.some(({ platform, message }) =>
        isReceiverPlatform(platform) && message.startsWith(messageTransportPolicies[transport].gap)),
    };
    transportGaps.set(transport, created);
    return created;
  };
  for (const route of messages.routes) {
    const policy = messageTransportPolicies[route.transport];
    const target = messageTarget(route.transport);
    const hasSenders = route.senders.length > 0;
    const hasHandlers = route.handlers.length > 0;
    // 양쪽이 관찰됐거나 dynamic prefix 후보뿐이면 error/warning을 내지 않는다.
    // prefix 후보의 미대응은 아래 소비자 한계로 남긴다. literal 경계라도
    // 그 prefix 후보가 빠진 쪽을 채우면 후보로 강등해 오탐을 만들지 않는다.
    if ((hasSenders && hasHandlers) || route.matching === 'prefix') continue;
    if (hasSenders && coveredByPrefix(route, 'handlers')) continue;
    if (hasHandlers && coveredByPrefix(route, 'senders')) continue;
    if (hasSenders) {
      const { gaps, unattributed } = gapsOf(route.transport);
      const hidden = gaps.hidesHandlers(target, route.channel) || unattributed ||
        (route.transport === 'react-native-event' && messages.unresolved.some((endpoint) =>
          endpoint.transport === 'react-native-event' && isReceiverPlatform(endpoint.platform)));
      issues.push({
        severity: hidden || route.transport === 'react-native-event' ? 'warning' : 'error',
        code: hidden ? policy.sendUnverified : policy.send,
        target,
        channel: route.channel,
        evidence: route.senders,
      });
    } else {
      issues.push({
        severity: 'warning',
        code: hidesCallers(target) ? policy.handlerUnverified : policy.handler,
        target,
        channel: route.channel,
        evidence: route.handlers,
      });
    }
  }
  return issues;
}

/** 한 transport에서 literal로 발신·수신이 모두 관찰된 경계 수를 센다. */
function matchedMessageRoutes(
  messages: MessageBridgeJoin,
  transport: BridgeMessageTransport,
): number {
  return messages.routes.filter((route) =>
    route.transport === transport && route.matching === 'literal' &&
    route.senders.length > 0 && route.handlers.length > 0,
  ).length;
}

/**
 * 상대편이 관찰되지 않은 prefix 후보를 check의 한계로 남긴다.
 *
 * error가 아니라 한계다 — 실제 suffix/instance가 맞는지는 정적 사실로 확정할 수 없다. 확정하지 못한 주소 자체의 한계는
 * 조인이 이미 세어 `messages.limitations`에 싣는다.
 */
function unmatchedPrefixLimitations(
  messages: MessageBridgeJoin,
): JoinLimitation[] {
  const limitations: JoinLimitation[] = [];
  for (const route of messages.routes) {
    if (route.matching !== 'prefix') continue;
    const policy = messageTransportPolicies[route.transport];
    if (route.senders.length > 0 && route.handlers.length > 0) continue;
    limitations.push({
      platform: 'cross-platform',
      target: messageTarget(route.transport),
      tool: 'isthmus',
      origin: 'consumer',
      message: `${policy.unmatched}: a related ${policy.subject} boundary has no observed `
        + `counterpart for the proven prefix ${route.channel}`,
      channels: [route.channel],
    });
  }
  return limitations;
}

/** 수신 측이 스스로 알린 분석 공백이 target별로 무엇을 가리는지 나타낸다. */
interface ReceiverCoverageGaps {
  hidesHandlers(target: BridgeTarget, channel: string): boolean;
  /**
   * 수신 플랫폼 하나가 스스로 알린(또는 소비자가 그 플랫폼 사실에서 센) 공백이 핸들러를 가리는지다.
   * 다른 수신 플랫폼의 공백은 이 플랫폼의 핸들러를 가리지 못한다.
   */
  hidesHandlersOn(platform: BridgeReceiverPlatform, target: BridgeTarget, channel: string): boolean;
  hidesRegistrations(target: BridgeTarget, channel: string): boolean;
  /**
   * 동적 export 계수는 소비자만 세며 소비자 한계는 채널 범위를 갖지 않으므로
   * 이 공백은 target 단위로만 적용된다.
   */
  hidesExports(target: BridgeTarget): boolean;
  /**
   * persistence 수신 측(sql 문서)이 카탈로그 커버리지 공백을 신고했는지다.
   * 스캔 범위를 벗어난 스키마를 못 봤을 수 있으면 미선언 진단은 판정 불가다. 공백에 채널 범위가 있으면 그
   * 관계일 수 있는 이름에만 적용한다.
   */
  hidesDecls(target: BridgeTarget, channel: string): boolean;
  /**
   * 호출 측이 관계 사용을 동적으로 숨겼는지다 — 소비자가 직접 센
   * `unjoined-dynamic-relations` 한계다. 미참조 선언 진단을 무른다.
   */
  hidesRelationUses(target: BridgeTarget): boolean;
}

/**
 * 수신 측이 핸들러나 등록을 놓쳤을 수 있다고 스스로 알렸는지 target별로 확인한다.
 *
 * 이때 "핸들러 없는 호출"은 경계 불일치가 아니라 판정 불가다. Objective-C로 쓰인
 * Flutter 핸들러처럼 수신 측 분석에 아예 나타나지 않는 코드가 실제로 있어서,
 * error로 단정하면 이 도구가 없애려던 오탐을 이 도구가 만든다.
 *
 * 공백의 종류는 구분한다. 이름이 리터럴이 아닌 채널 등록 하나가 무관한 메서드
 * 진단까지 무르게 하면 안 된다. 호출 측 한계는 네이티브 코드를 가리지 않으므로
 * 수신 측 플랫폼의 한계만 본다.
 *
 * 완화 단위는 진단의 target이다. 사실은 target별로만 조인되므로, 다른 target의
 * 수신 문서가 신고한 공백은 현재 target의 핸들러를 가릴 수 없다. target이 없는
 * (사실이 없는) 수신 문서는 어느 target을 분석했는지 특정할 수 없어 모든 target에
 * 적용한다. 같은 target에 귀속된 수신 문서가 사실과 함께 존재해도 마찬가지다.
 * 수신 문서 여러 개가 소스 트리를 나누어 가졌을 수 있으므로, 귀속 없는 문서가
 * 본 소스가 해당 target의 핸들러를 가릴 가능성을 배제할 수 없기 때문이다.
 *
 * `unjoined-` 접두사는 isthmus가 직접 세어 자신을 출처로 밝힌 한계만 인정한다.
 * 생산자 문자열은 신뢰의 근거가 아니므로, 같은 접두사를 차용한 생산자 신고는
 * 완화 근거가 되지 못한다.
 */
function receiverCoverageGaps(
  limitations: readonly JoinLimitation[],
): ReceiverCoverageGaps {
  // persistence 도메인의 수신 측은 sql이다 — sql 문서가 스스로 신고한
  // 카탈로그 공백도 수신 측 한계로 모은다. bridge 수신 측은 명시 규칙으로 가려
  // kotlin·swift persistence 문서의 한계가 bridge 수신 공백으로 읽히지 않게 한다.
  const receiverLimitations = limitations.filter((limitation) =>
    isBridgeReceiverDocument(limitation) || limitation.platform === 'sql',
  );
  const memoized = new Map<BridgeTarget, {
    allHandlers: boolean; allRegistrations: boolean; allExports: boolean;
    allDecls: boolean; allRelationUses: boolean;
    handlerChannels: Set<string>; registrationChannels: Set<string>; declChannels: RelationNameScope;
  }>();
  const isHandlerGap = ({ tool, message, origin }: JoinLimitation) =>
    startsWithAny(producerHandlerGapPrefixes)(message) ||
    (origin === 'consumer' && tool === 'isthmus' && startsWithAny(isthmusHandlerGapPrefixes)(message));
  const platformHandlerGaps = new Map<string, { all: boolean; channels: Set<string> }>();
  const handlerGapsOn = (platform: BridgeReceiverPlatform, target: BridgeTarget) => {
    const key = `${platform}\u0000${target}`;
    const existing = platformHandlerGaps.get(key);
    if (existing !== undefined) return existing;
    const gaps = { all: false, channels: new Set<string>() };
    for (const limitation of receiverLimitations) {
      if (limitation.platform !== platform) continue;
      if (limitation.target !== null && limitation.target !== target) continue;
      if (!isHandlerGap(limitation)) continue;
      if (limitation.channels === undefined) gaps.all = true;
      else for (const channel of limitation.channels) gaps.channels.add(channel);
    }
    platformHandlerGaps.set(key, gaps);
    return gaps;
  };
  const gapsFor = (target: BridgeTarget) => {
    const existing = memoized.get(target);
    if (existing !== undefined) return existing;
    const gaps = {
      allHandlers: false, allRegistrations: false, allExports: false,
      allDecls: false, allRelationUses: false,
      handlerChannels: new Set<string>(), registrationChannels: new Set<string>(), declChannels: new RelationNameScope(),
    };
    for (const limitation of receiverLimitations) {
      const { platform, target: gapTarget, tool, message, channels, origin } = limitation;
      if (gapTarget !== null && gapTarget !== target) continue;
      // sql 문서는 카탈로그 판정에만 근거가 된다. 같은 접두사를 달아도 bridge 핸들러·등록을 가리지 못한다.
      const bridge = platform !== 'sql';
      const handlers = bridge && isHandlerGap(limitation);
      const registrations = bridge && (startsWithAny(sourceCoverageGapPrefixes)(message) ||
        (origin === 'consumer' && tool === 'isthmus' && startsWithAny(isthmusRegistrationGapPrefixes)(message)));
      const exports = bridge && origin === 'consumer' && tool === 'isthmus' &&
        startsWithAny(isthmusExportGapPrefixes)(message);
      // 카탈로그 커버리지 공백은 sql 문서의 자기 신고만 인정한다 — 다른
      // 플랫폼 문서가 같은 접두사를 달아도 스키마 스캔 범위의 근거가 아니다.
      const decls = platform === 'sql' && startsWithAny(schemaDeclGapPrefixes)(message);
      // 하나라도 범위가 불명확한 공백이 있으면 같은 target의 좁은 범위로 덮지 않는다.
      if (channels === undefined) {
        gaps.allHandlers ||= handlers;
        gaps.allRegistrations ||= registrations;
        gaps.allExports ||= exports;
        gaps.allDecls ||= decls;
      } else {
        for (const channel of channels) {
          if (handlers) gaps.handlerChannels.add(channel);
          if (registrations) gaps.registrationChannels.add(channel);
          if (decls) gaps.declChannels.add(channel);
        }
      }
    }
    // 호출 측이 관계 사용을 숨긴 공백은 수신 측 한계가 아니라 소비자가 직접 센
    // 계수다 — 플랫폼과 무관하게 같은 target의 미참조 선언 진단만 무른다.
    for (const { target: gapTarget, tool, message, origin } of limitations) {
      if (gapTarget !== null && gapTarget !== target) continue;
      if (origin === 'consumer' && tool === 'isthmus' &&
        startsWithAny(isthmusRelationUseGapPrefixes)(message)) {
        gaps.allRelationUses = true;
      }
    }
    memoized.set(target, gaps);
    return gaps;
  };
  return {
    hidesHandlers: (target, channel) => {
      const gaps = gapsFor(target);
      return gaps.allHandlers || gaps.handlerChannels.has(channel);
    },
    hidesHandlersOn: (platform, target, channel) => {
      const gaps = handlerGapsOn(platform, target);
      return gaps.all || gaps.channels.has(channel);
    },
    hidesRegistrations: (target, channel) => {
      const gaps = gapsFor(target);
      return gaps.allRegistrations || gaps.registrationChannels.has(channel);
    },
    hidesExports: (target) => gapsFor(target).allExports,
    hidesDecls: (target, channel) => {
      const gaps = gapsFor(target);
      return gaps.allDecls || gaps.declChannels.covers(channel);
    },
    hidesRelationUses: (target) => gapsFor(target).allRelationUses,
  };
}

/**
 * JS 생산자가 읽지 않은 소스를 신고해 "호출 없음"을 확정할 수 없는 target을 가리는 술어를 만든다.
 *
 * 읽지 않은 파일은 어떤 이름의 호출이든 담을 수 있고, 어느 문서(호출·이벤트)가 신고했든 같은 소스다. 읽은 파일 안의
 * 미귀속(`js-binding-scope:` 등)은 거의 모든 RN 프로젝트에 있어, 그것까지 넣으면 확정 진단이 사라지므로 한계로만 보인다.
 */
function callerCoverageGap(limitations: readonly JoinLimitation[]): (target: BridgeTarget) => boolean {
  const skipped = limitations.some(({ platform, message }) => platform === 'js' && message.startsWith('skipped-js-sources:'));
  return (target) => skipped && target === 'react-native';
}

/** 주어진 접두사 중 하나로 시작하는지 검사하는 술어를 만든다. */
function startsWithAny(
  prefixes: readonly string[],
): (message: string) => boolean {
  return (message) => prefixes.some((prefix) => message.startsWith(prefix));
}

/**
 * 수신 측 소스 자체가 분석되지 않아 등록과 핸들러를 모두 가리는 한계다.
 *
 * 알려진 접두사만 인정한다. 모르는 한계를 공백으로 넓게 해석하면 진짜 불일치가
 * 경고로 묻힌다.
 */
const sourceCoverageGapPrefixes = [
  'objective-c-sources:',
  'shadowed-flutter-method-channel:',
];

/**
 * 소스 파일 전체를 못 읽었다는 신고라 그 문서가 다룬 전송 방식과 무관하게 핸들러를 가리는 한계인지다.
 *
 * MethodChannel 문서와 Basic·Event 문서는 같은 소스를 전송 방식별로 나눠 신고하므로, 이 한계만 서로 공유한다. 나머지
 * (동적 메서드 이름, 핸들러 본문, 가려진 타입 이름)는 신고한 전송 방식의 사실에만 뜻이 있다.
 */
function hidesWholeSource(limitation: JoinLimitation): boolean {
  return isBridgeReceiverDocument(limitation) && limitation.message.startsWith('objective-c-sources:');
}

/** 생산자가 신고하는, 핸들러 본문만 가리는 한계다. */
const handlerBodyCoverageGapPrefixes = ['opaque-handler-bodies:'];

/** 생산자 신고 중 핸들러를 가릴 수 있는 한계 전체다. */
const producerHandlerGapPrefixes = [
  ...sourceCoverageGapPrefixes,
  ...handlerBodyCoverageGapPrefixes,
];

/**
 * isthmus가 직접 센 한계 중 핸들러를 가리는 접두사다.
 *
 * 생산자의 신고 개수에 의존하지 않으므로 `tool`이 `isthmus`인 항목만 인정한다.
 */
const isthmusHandlerGapPrefixes = [
  'unjoined-dynamic-methods:',
  'unjoined-unattributed-handlers:',
];

/** isthmus가 직접 센 한계 중 채널 등록을 가리는 접두사다. */
const isthmusRegistrationGapPrefixes = ['unjoined-dynamic-channels:'];

/**
 * isthmus가 직접 센 한계 중 모듈·컴포넌트 export를 가리는 접두사다.
 *
 * RN의 export 사실은 이름이 리터럴일 때만 조인되므로, 동적 이름을 가진
 * 수신 측 사실이 곧 가려진 export의 상한이다.
 */
const isthmusExportGapPrefixes = ['unjoined-dynamic-exports:'];

/**
 * sql 문서가 스스로 신고하는 카탈로그 커버리지 공백이다 — 스캔 범위 밖
 * 스키마를 못 봤을 수 있어 미선언 진단을 판정 불가로 내린다.
 */
const schemaDeclGapPrefixes = ['catalog-coverage:'];

/**
 * 호출 측 관계 참조가 동적이라 조인하지 못한 소비자 계수다 — 미참조 선언이
 * 진짜 미참조인지 판정할 수 없게 하는 호출 측 공백이다.
 */
const isthmusRelationUseGapPrefixes = ['unjoined-dynamic-relations:'];
