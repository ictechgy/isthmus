import { compareStrings } from '../compare.ts';
import type { BridgeHandlerDependency, BridgeHandlerScope, BridgeMessageDocument, BridgeMessageTransport } from '../exchange/messages.ts';
import { messageTarget, validateMessageDocuments } from '../exchange/messages.ts';
import type { BridgeLocation } from '../exchange/parse.ts';
import type { BridgeEndpoint, JoinLimitation } from './join.ts';
import { BridgeJoinValidationError, compareEndpoints } from './join.ts';
import { MessageAddressIndex } from './message-address.ts';

/** 동적 접두사의 원래 표현식도 근거에 보존한다. */
export interface MessageEndpoint extends BridgeEndpoint {
  /** v2 메시지 사실은 카탈로그 선언이 없어 위치가 항상 존재한다. */
  readonly location: BridgeLocation;
  /** RN 이벤트 근거가 Flutter 미해석 주소 한계로 섞이지 않게 한다. */
  readonly transport?: 'react-native-event';
  readonly channelExpression?: string;
  readonly handlerScope?: BridgeHandlerScope;
  readonly dependencies?: readonly BridgeHandlerDependency[];
}

/** literal 주소와 prefix 후보를 다른 키로 연결한다. transport는 같은 주소라도 섞지 않는다. */
export interface MessageBridgeRoute {
  readonly transport: BridgeMessageTransport;
  readonly channel: string;
  readonly matching: 'literal' | 'prefix';
  readonly senders: readonly MessageEndpoint[];
  readonly handlers: readonly MessageEndpoint[];
}

/** v2 transport 범위에서 관찰한 경계와 끝내 연결하지 못한 사실이다. */
export interface MessageBridgeJoin {
  readonly routes: readonly MessageBridgeRoute[];
  readonly unresolved: readonly MessageEndpoint[];
  /**
   * 생산자가 신고한 한계와, 확정하지 못한 주소를 소비자가 센 한계(`origin: "consumer"`)다. 명령마다 따로 세면 같은 입력의
   * 공백이 어떤 출력에서는 사라지므로 조인이 한 번만 센다.
   */
  readonly limitations: readonly JoinLimitation[];
  /**
   * 생산자 한계를 신고한 문서의 transport별로 나눈 것이다. 한 transport의 수신 공백은 다른 transport의 핸들러를 가리지
   * 못하는데 `JoinLimitation`은 transport를 싣지 않는다.
   */
  readonly limitationsByTransport: ReadonlyMap<BridgeMessageTransport, readonly JoinLimitation[]>;
  /**
   * 생산자가 실제로 관찰한 동적 접두사와 그 방향이다. `routes`의 prefix 경계에는 literal 상대편도 후보로 투영되므로
   * 어느 쪽이 접두사를 신고했는지는 이 목록만 말한다.
   */
  readonly prefixes: readonly MessagePrefix[];
  /** 입력 v2 문서 전체가 관찰한 fact 수다. 조인 여부와 무관한 관찰량이다. */
  readonly observedFacts: number;
}

/** 한 방향에서 관찰한 동적 주소의 증명된 접두사다. */
export interface MessagePrefix {
  readonly transport: BridgeMessageTransport;
  readonly side: 'senders' | 'handlers';
  readonly channel: string;
}

/** 확정하지 못한 주소를 세는 소비자 한계의 이름과 주어다. */
const addressLimitationNames = {
  'basic-message-channel': { dynamic: 'dynamic-message-address', subject: 'message' },
  'event-channel': { dynamic: 'dynamic-stream-address', subject: 'stream' },
  'react-native-event': { dynamic: 'dynamic-event-address', subject: 'event' },
} as const satisfies Record<BridgeMessageTransport, { dynamic: string; subject: string }>;

/**
 * literal로 확정되지 않은 prefix 후보와 literal도 prefix도 없는 주소를 소비자 한계로 만든다.
 *
 * 이들은 error가 아니라 한계다 — 실제 suffix/instance가 맞는지는 정적 사실로 확정할 수 없다. query·graph·retentions가 확정
 * 연결에서 prefix를 빼는 이유도 이 한계로만 보인다.
 */
function addressLimitations(
  routes: readonly MessageBridgeRoute[], unresolved: readonly MessageEndpoint[],
): JoinLimitation[] {
  const consumer = { platform: 'cross-platform', tool: 'isthmus', origin: 'consumer' } as const;
  const limitations: JoinLimitation[] = routes.filter(({ matching }) => matching === 'prefix').map((route) => ({
    ...consumer, target: messageTarget(route.transport),
    message: `${addressLimitationNames[route.transport].dynamic}: ${addressLimitationNames[route.transport].subject} channel prefix `
      + `${route.channel} describes possible routes; suffix and instance wiring are not resolved`,
    channels: [route.channel],
  }));
  const events = unresolved.filter(({ transport }) => transport === 'react-native-event').length;
  const messages = unresolved.length - events;
  if (messages > 0) limitations.push({ ...consumer, target: 'flutter',
    message: `unresolved-message-addresses: ${messages} message facts have no literal or proven prefix and were not joined` });
  if (events > 0) limitations.push({ ...consumer, target: 'react-native',
    message: `unresolved-event-names: ${events} event facts have no literal name and were not joined` });
  return limitations;
}

/** 발신 측 사실 종류다. Dart 문서만 이 종류를 담는다. */
function isSenderKind(kind: string): boolean {
  return kind === 'message-send' || kind === 'stream-listen' || kind === 'event-listen';
}

/** 서로 같은 project의 양쪽 v2 문서만 조인하며 transport와 MethodChannel 키 공간을 분리한다. */
export function joinMessageBridges(documents: readonly BridgeMessageDocument[], project: string): MessageBridgeJoin {
  if (documents.length === 0) {
    return { routes: [], unresolved: [], limitations: [], limitationsByTransport: new Map(), prefixes: [], observedFacts: 0 };
  }
  validateMessageDocuments(documents, project);
  const observedFacts = documents.reduce((total, document) => total + document.facts.length, 0);
  const groups = new Map<string, { transport: BridgeMessageTransport; channel: string; matching: 'literal' | 'prefix';
    senders: Map<string, MessageEndpoint>; handlers: Map<string, MessageEndpoint> }>();
  const unresolved = new Map<string, MessageEndpoint>();
  const limitations: JoinLimitation[] = [];
  const limitationsByTransport = new Map<BridgeMessageTransport, JoinLimitation[]>();
  for (const document of documents) {
    const declared = document.limitations.map((message): JoinLimitation => ({ platform: document.platform,
      target: messageTarget(document.transport), tool: document.tool.name, message }));
    const known = limitationsByTransport.get(document.transport) ?? [];
    limitationsByTransport.set(document.transport, known);
    for (const limitation of declared) {
      limitations.push(limitation);
      known.push(limitation);
    }
    for (const fact of document.facts) {
      const endpoint: MessageEndpoint = { platform: document.platform, location: fact.location,
        ...(document.transport === 'react-native-event' ? { transport: 'react-native-event' } : {}),
        ...(fact.symbol === undefined ? {} : { symbol: fact.symbol }),
        ...(fact.sourceLanguage === undefined ? {} : { sourceLanguage: fact.sourceLanguage }),
        ...(fact.handlerScope === undefined ? {} : { handlerScope: fact.handlerScope, dependencies: fact.dependencies! }),
        ...(fact.dynamic && fact.channel !== null ? { channelExpression: fact.channel } : {}) };
      const identity = JSON.stringify([document.platform, fact.location.path, fact.location.line, fact.location.column,
        fact.symbol?.usr ?? null, fact.symbol?.qualifiedName ?? null, fact.sourceLanguage ?? null,
        fact.dynamic, fact.channel, fact.channelPrefix ?? null, fact.handlerScope ?? null, fact.dependencies ?? null]);
      const channel = fact.dynamic ? fact.channelPrefix : fact.channel;
      // 같은 위치·표현식이라도 transport나 방향이 다르면 다른 사실이다.
      if (!channel) { unresolved.set(JSON.stringify([document.transport, fact.kind, identity]), endpoint); continue; }
      const matching = fact.dynamic ? 'prefix' : 'literal';
      const key = JSON.stringify([document.transport, matching, channel]);
      let group = groups.get(key);
      if (group === undefined) {
        group = { transport: document.transport, channel, matching, senders: new Map(), handlers: new Map() };
        groups.set(key, group);
      }
      (isSenderKind(fact.kind) ? group.senders : group.handlers).set(identity, endpoint);
    }
  }
  const endpoints = (values: Map<string, MessageEndpoint>) => [...values.entries()]
    // 줄·열은 숫자로 비교한다. 직렬화한 신원만 비교하면 10행이 2행보다 앞서 대표 위치가 뒤바뀐다.
    .sort(([a, left], [b, right]) => compareEndpoints(left, right) || compareStrings(a, b)).map(([, value]) => value);
  // 전파로 추가한 literal을 더 좁은 prefix로 다시 복사하면 서로 다른 주소가 연결된다.
  // 원래 prefix 사실만 스냅샷으로 두고, 교집합 범위에 한 번씩 투영한다.
  const prefixes = [...groups.values()].filter(({ matching }) => matching === 'prefix').map((group) => ({
    group, senders: new Map(group.senders), handlers: new Map(group.handlers),
  }));
  const prefixIndex = new MessageAddressIndex<(typeof prefixes)[number]>();
  for (const prefix of prefixes) prefixIndex.add(prefix.group.channel, 'prefix', prefix);
  let projections = 0;
  const merge = (target: Map<string, MessageEndpoint>, source: Map<string, MessageEndpoint>) => {
    for (const [key, endpoint] of source) if (!target.has(key)) {
      if (++projections > 1_000_000) throw new BridgeJoinValidationError('Message prefix projection budget exceeded.');
      target.set(key, endpoint);
    }
  };
  for (const group of groups.values()) {
    for (const prefix of prefixIndex.matching(group.channel)) {
      // transport가 다른 주소는 같은 이름이라도 서로 다른 경계다.
      if (prefix.group === group || prefix.group.transport !== group.transport) continue;
      if (group.matching === 'literal') {
        merge(prefix.group.senders, group.senders); merge(prefix.group.handlers, group.handlers);
      } else {
        merge(group.senders, prefix.senders); merge(group.handlers, prefix.handlers);
      }
    }
  }
  const routes = [...groups.entries()].sort(([a], [b]) => compareStrings(a, b)).map(([, group]): MessageBridgeRoute => ({
    transport: group.transport, channel: group.channel, matching: group.matching,
    senders: endpoints(group.senders), handlers: endpoints(group.handlers),
  }));
  const unresolvedEndpoints = endpoints(unresolved);
  return {
    routes, unresolved: unresolvedEndpoints,
    limitations: [...limitations, ...addressLimitations(routes, unresolvedEndpoints)],
    limitationsByTransport, observedFacts,
    prefixes: prefixes.flatMap(({ group: { transport, channel }, senders, handlers }): MessagePrefix[] => [
      ...(senders.size === 0 ? [] : [{ transport, side: 'senders' as const, channel }]),
      ...(handlers.size === 0 ? [] : [{ transport, side: 'handlers' as const, channel }]),
    ]).sort((left, right) => compareStrings(JSON.stringify(left), JSON.stringify(right))),
  };
}
