import type { BridgeFact, BridgeFactsDocument, RoutePathAnchor } from '../exchange/parse.ts';
import { isChannelLimitationScope } from '../exchange/parse.ts';
import {
  clientRouteGapPrefixes, contractRouteGapPrefixes, serverRouteGapPrefixes, type RouteLimitationRange,
} from '../exchange/route-limitation-scope.ts';
import { parseRouteTemplate, type HttpMethod, type RouteMethod, type RouteSegment } from '../exchange/route-template.ts';

/**
 * http limitation 스코프의 경로 비교다.
 *
 * 스코프는 한계가 가릴 수 있는 요청(method, 경로) 집합의 보수적 상한이다. 한계가 호출(서버·계약 측 한계) 또는
 * 선언(호출 측 한계)에 "적용되는지"는 두 경로 집합이 **겹칠 수 있는지**로 정한다. 비교는 항상 넓게 근사한다 —
 * 겹친다고 잘못 보면 error 하나가 `-unverified`로 내려갈 뿐이지만, 겹치지 않는다고 잘못 보면 거짓 error가 된다.
 *
 * 근사 규칙(계약 GRAPH-EXCHANGE "http limitation 스코프"):
 * - 리터럴은 ASCII 대소문자를 접어 비교한다. 끝 슬래시 하나(빈 끝 세그먼트)는 있어도 없어도 같다고 본다.
 * - `{}`와 부분 세그먼트의 파라미터는 빈 값도 받는다고 본다. `{**}`는 0개 이상의 세그먼트다.
 * - 접두사 P는 P와 그 아래 전체, 접미사 S는 알 수 없는 0개 이상 세그먼트 뒤의 S, base 앵커 사실은 알 수 없는
 *   앞부분 뒤의 템플릿이다.
 */

// 공백 접두사는 교환 문서의 한계 문법이라 exchange가 소유한다(surface 검증도 쓴다). 기존 import 경로를 위해 다시 내보낸다.
export { clientRouteGapPrefixes, contractRouteGapPrefixes, serverRouteGapPrefixes };

/**
 * 스코프 원소를 출력에 그대로 실어도 되는 한계인지다. 서버·계약 측 공백의 스코프는 선언 측 경로(이미 증거로
 * 나가는 정보)를 적지만, 호출 측이나 모르는 접두사의 스코프는 귀속되지 않은 호출의 경로를 담을 수 있다 — 그런
 * 경로는 어떤 출력에도 싣지 않는다는 보안 규칙 때문에 원소 수만 싣는다.
 */
export function isDeclarationSideGap(message: string): boolean {
  return [...serverRouteGapPrefixes, ...contractRouteGapPrefixes].some((prefix) => message.startsWith(prefix));
}

/** scope에 전달하는 한계 하나다. `scoped`면 문서 전체가 아니라 스코프 안의 요청에만 적용된다. */
export interface RouteScopeLimitation {
  readonly message: string;
  readonly scoped: boolean;
}

/** 한 조인에서 스코프 비교가 방문할 수 있는 비교 칸 수의 상한이다. 넘으면 부분 결과 대신 실패한다. */
export const MAX_ROUTE_SCOPE_COMPARISONS = 5_000_000;

/** 스코프 비교 예산을 넘었음을 나타낸다. 조인 층이 입력 오류로 바꾼다. */
export class RouteScopeBudgetError extends Error {
  /** 입력 내용을 담지 않는 고정 문구만 보존한다. */
  constructor() {
    super('RouteScopeBudgetError');
    this.name = 'RouteScopeBudgetError';
  }
}

/** 비교용 경로 토큰이다. `star`는 0개 이상 세그먼트, `any`는 빈 값을 포함한 세그먼트 하나다. */
type Token =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'any' }
  | { readonly kind: 'partial'; readonly prefix: string; readonly suffix: string }
  | { readonly kind: 'star' };

/** 0개 이상 세그먼트 토큰이다. */
const star: Token = { kind: 'star' };

/** 스코프 원소 하나의 비교 형태다. `scope`는 스코프 있는 한계 목록의 번호다. */
interface CompiledElement {
  readonly scope: number;
  readonly tokens: readonly Token[];
}

/**
 * 같은 method 조건의 원소 묶음이다. 원소마다 끝 슬래시가 없는 형태와 있는 형태를 모두 담는다 — 경로 쪽만 변형을
 * 만들면 빈 값을 받는 `{}`가 스코프의 빈 끝 세그먼트와 겹치는 경우를 한쪽 방향에서만 찾는다.
 */
interface ElementBucket {
  readonly all: CompiledElement[];
  /** 첫 토큰으로 묶은 것이다. 리터럴이 아니면 `*` 키다. */
  readonly byHead: Map<string, CompiledElement[]>;
  /** 마지막 토큰(빈 리터럴 제외)으로 묶은 것이다. 리터럴이 아니면 `*` 키다. */
  readonly byTail: Map<string, CompiledElement[]>;
}

/** 스코프 비교에 넣는 요청 측 경로(호출) 또는 선언 측 경로(decl·contract)다. */
export interface RouteScopeProbe {
  readonly segments: readonly RouteSegment[];
  readonly anchor: RoutePathAnchor;
  /**
   * 호출이면 호출 동사(없으면 동적 동사), 선언이면 선언 method다. `side`가 해석을 정한다.
   */
  readonly method?: RouteMethod;
  readonly side: 'call' | 'declaration';
}

/**
 * 색인에 넣는 공백 하나다. `range`가 없으면 모든 요청에 적용되는(문서 전체 효과) 공백이다.
 *
 * 문서의 한계(`limitations`와 `limitationScopes`)뿐 아니라 dynamic 선언의 `dynamicScope`도 같은 비교를 쓴다 — 둘 다
 * "이 공백이 가릴 수 있는 요청의 보수적 상한"이기 때문이다.
 */
export interface RouteScopeEntry {
  readonly message: string;
  readonly range?: RouteLimitationRange;
}

/** 입력이 문서인지(한계 목록을 펼칠 대상인지) 공백 항목인지 구분한다. */
function isDocument(value: BridgeFactsDocument | RouteScopeEntry): value is BridgeFactsDocument {
  return 'format' in value;
}

/** 문서들의 한계를 문서 순서·문서 안 순서대로 공백 항목으로 펼친다. */
function documentEntries(document: BridgeFactsDocument): RouteScopeEntry[] {
  const ranges = routeRanges(document);
  return document.limitations.map((message, index) => {
    const range = ranges.get(index);
    return range === undefined ? { message } : { message, range };
  });
}

/**
 * dynamic 선언 하나가 받을 수 있는 요청의 상한이다. `dynamicScope`가 없으면 undefined(모든 요청 — 하위 호환)다.
 *
 * 스코프가 있으면 선언의 method도 상한에 넣는다: `ANY`가 아닌 decl·contract는 그 method의 요청만 받는다(HEAD·OPTIONS
 * 예외는 비교가 적용한다). `ANY` decl은 스코프의 `methods`(없으면 모든 method)다. 스코프를 싣지 않은 선언에는 method로도
 * 좁히지 않는다 — 옛 문서의 dynamic 선언은 이전처럼 scope 전체의 공백이어야 하기 때문이다.
 */
export function dynamicDeclarationRange(fact: BridgeFact): RouteLimitationRange | undefined {
  const scope = fact.dynamicScope;
  if (scope === undefined) return undefined;
  if (fact.method === undefined || fact.method === 'ANY') return scope;
  return { ...scope, methods: [fact.method as HttpMethod] };
}

/**
 * 한 측(서버 측 문서들 또는 호출 측 문서들)의 한계와 스코프 색인이다.
 *
 * 스코프 없는 한계는 모든 요청에 적용되고(기존 문서 전체 효과), 스코프 있는 한계는 비교가 겹칠 때만 적용된다.
 * 문서 대신 공백 항목(`RouteScopeEntry`)을 받으면 그 항목들을 같은 규칙으로 색인한다(dynamic 선언 공백).
 */
export class RouteLimitationScopeIndex {
  /** 이 측 문서들의 모든 한계다. 문서 순서·문서 안 순서를 유지한다. */
  readonly limitations: readonly RouteScopeLimitation[];
  /** 모든 한계 문구다. 스코프가 없으면 어느 요청에나 이 목록이 적용된다. */
  readonly messages: readonly string[];
  readonly #unscoped: readonly string[];
  /** 스코프 있는 한계 문구다. 원소의 `scope` 번호가 이 목록을 가리킨다. */
  readonly #scoped: readonly string[];
  /** 모든 원소다. method로 좁힐 수 없는 요청(동적 동사·OPTIONS·`ANY`)이 쓴다. */
  readonly #anyMethod: ElementBucket = createBucket();
  /** method 조건이 없는 원소다. 모든 요청이 본다. */
  readonly #unrestricted: ElementBucket = createBucket();
  /** method 조건이 있는 원소를 method마다 묶은 것이다. */
  readonly #byMethod = new Map<HttpMethod, ElementBucket>();
  readonly #budget: { remaining: number };

  /** 문서들의 한계(또는 공백 항목)를 색인한다. 예산은 같은 조인의 모든 색인이 공유한다. */
  constructor(sources: ReadonlyArray<BridgeFactsDocument | RouteScopeEntry>, budget: { remaining: number }) {
    this.#budget = budget;
    const limitations: RouteScopeLimitation[] = [];
    const unscoped: string[] = [];
    const scoped: string[] = [];
    const entries = sources.flatMap((source) => (isDocument(source) ? documentEntries(source) : [source]));
    for (const { message, range } of entries) {
      limitations.push({ message, scoped: range !== undefined });
      if (range === undefined) {
        unscoped.push(message);
        continue;
      }
      this.#index(scoped.length, range);
      scoped.push(message);
    }
    this.limitations = limitations;
    this.messages = limitations.map(({ message }) => message);
    this.#unscoped = unscoped;
    this.#scoped = scoped;
  }

  /** 스코프 하나의 원소를 method 묶음마다 넣는다. */
  #index(scope: number, range: RouteLimitationRange): void {
    const buckets = [this.#anyMethod];
    if (range.methods === undefined) buckets.push(this.#unrestricted);
    for (const method of new Set(range.methods ?? [])) {
      const bucket = this.#byMethod.get(method) ?? createBucket();
      this.#byMethod.set(method, bucket);
      buckets.push(bucket);
    }
    for (const tokens of rangeElements(range)) {
      for (const bucket of buckets) addElement(bucket, { scope, tokens });
    }
  }

  /** 스코프 있는 한계가 하나라도 있는지다. 없으면 모든 요청에 `messages`가 적용된다. */
  get hasScopes(): boolean {
    return this.#scoped.length > 0;
  }

  /**
   * 요청·선언 하나에 적용되는 한계 문구다: 스코프 없는 한계 전부와, 스코프가 겹치는 한계.
   * 스코프가 없는 색인은 공유 배열을 그대로 돌려준다. `compared`가 있으면 그 접두사의
   * 한계만 비교하고 싣는다 — 판정하지 않는 측의 공백과 문서 정보(`producer-note:` 등)는 비교 예산을 쓰지 않는다.
   */
  applicable(probe: RouteScopeProbe, compared?: readonly string[]): readonly string[] {
    if (this.#scoped.length === 0) return this.messages;
    const variants = pathVariants([...(probe.anchor === 'base' ? [star] : []), ...probe.segments.map(segmentToken)]);
    const matched = new Set<number>();
    for (const bucket of this.#buckets(probe)) {
      for (const tokens of variants) {
        forEachCandidate(bucket, tokens, ({ scope, tokens: element }) => {
          if (matched.has(scope) || compared?.some((prefix) => this.#scoped[scope]!.startsWith(prefix)) === false) return;
          if (overlaps(element, tokens, this.#budget)) matched.add(scope);
        });
      }
    }
    if (matched.size === 0) return this.#unscoped;
    // 문구는 신고한 순서로 싣는다.
    return [...this.#unscoped, ...[...matched].sort((left, right) => left - right).map((scope) => this.#scoped[scope]!)];
  }

  /** 요청의 method가 닿을 수 있는 원소 묶음이다. method가 다른 원소는 열지 않는다. */
  #buckets(probe: RouteScopeProbe): ElementBucket[] {
    const methods = reachableMethods(probe);
    if (methods === undefined) return [this.#anyMethod];
    return [this.#unrestricted, ...methods.flatMap((method) => this.#byMethod.get(method) ?? [])];
  }
}

/** 문서의 경로 스코프를 인덱스별로 모은다. http 문서가 아니면 비어 있다. */
function routeRanges(document: BridgeFactsDocument): Map<number, RouteLimitationRange> {
  const ranges = new Map<number, RouteLimitationRange>();
  if (document.target !== 'http') return ranges;
  for (const scope of document.limitationScopes ?? []) {
    if (!isChannelLimitationScope(scope)) ranges.set(scope.limitationIndex, scope);
  }
  return ranges;
}

/** 빈 원소 묶음을 만든다. */
function createBucket(): ElementBucket {
  return { all: [], byHead: new Map(), byTail: new Map() };
}

/** 원소 하나를 첫·끝 토큰 색인과 함께 묶음에 넣는다. */
function addElement(bucket: ElementBucket, element: CompiledElement): void {
  bucket.all.push(element);
  const keyed = [[bucket.byHead, keyOf(element.tokens[0])], [bucket.byTail, keyOf(lastMeaningful(element.tokens))]] as const;
  for (const [map, key] of keyed) {
    const group = map.get(key);
    if (group === undefined) map.set(key, [element]);
    else group.push(element);
  }
}

/** 스코프의 원소(정확 템플릿·접두사·접미사)를 끝 슬래시 변형까지 펼친 토큰열이다. */
function rangeElements(range: RouteLimitationRange): Token[][] {
  return [
    ...(range.templates ?? []).flatMap((template) => pathVariants(templateTokens(template))),
    ...(range.templatePrefixes ?? []).map((prefix) => [...trimTrailingEmpty(templateTokens(prefix)), star]),
    ...(range.templateSuffixes ?? []).flatMap((suffix) => pathVariants([star, ...templateTokens(suffix)])),
  ];
}

/** 검증된 템플릿을 토큰으로 바꾼다. */
function templateTokens(template: string): Token[] {
  const parsed = parseRouteTemplate(template);
  // 파서가 이미 검증한 템플릿이라 실패하면 내부 불변 위반이다.
  if (!parsed.ok) throw new Error('Validated scope template failed to parse.');
  return parsed.segments.map(segmentToken);
}

/** 세그먼트 하나의 토큰이다. 리터럴은 ASCII 소문자로 접는다. */
function segmentToken(segment: RouteSegment): Token {
  switch (segment.kind) {
    case 'literal': return { kind: 'literal', value: foldCase(segment.value) };
    case 'param': return { kind: 'any' };
    case 'partial': return { kind: 'partial', prefix: foldCase(segment.prefix), suffix: foldCase(segment.suffix) };
    case 'catch-all': return star;
  }
}

/** ASCII 대소문자만 접는다. 정규 템플릿은 ASCII와 `%XX`만 담는다. */
function foldCase(value: string): string {
  return value.replace(/[A-Z]/gu, (character) => character.toLowerCase());
}

/** 끝의 빈 리터럴 세그먼트 하나를 뗀다. */
function trimTrailingEmpty(tokens: Token[]): Token[] {
  const last = tokens.at(-1);
  return last?.kind === 'literal' && last.value === '' ? tokens.slice(0, -1) : tokens;
}

/**
 * 경로의 비교 변형이다. 끝 슬래시 하나를 뗀 형태와 붙인 형태를 모두 비교해 끝 슬래시 차이로 겹침을 놓치지 않는다.
 * 스코프 원소와 요청·선언 경로가 같은 변형을 쓰므로 겹침은 두 쪽을 바꿔도 같다.
 */
function pathVariants(tokens: readonly Token[]): Token[][] {
  const base = trimTrailingEmpty([...tokens]);
  if (base.at(-1)?.kind === 'star') return [base];
  return [base, [...base, { kind: 'literal', value: '' }]];
}

/**
 * 요청·선언이 닿을 수 있는 스코프 method다. undefined면 method로 좁힐 수 없어 모든 원소를 본다.
 *
 * 호출: 동사가 동적이면 모두 본다. HEAD는 GET도, OPTIONS는 경로만 맞으면 된다(조인의 head-as-get·options-any와
 * 같은 방향). 선언: `ANY`는 모두, GET 선언은 HEAD 호출로도, 모든 선언은 OPTIONS 호출로도 닿을 수 있다.
 */
function reachableMethods({ method, side }: RouteScopeProbe): HttpMethod[] | undefined {
  if (method === undefined || method === 'ANY' || method === 'OPTIONS' && side === 'call') return undefined;
  if (side === 'call') return method === 'HEAD' ? ['HEAD', 'GET'] : [method];
  return [...new Set<HttpMethod>([method, 'OPTIONS', ...(method === 'GET' ? ['HEAD' as const] : [])])];
}

/** 색인 키다. 리터럴이면 그 값, 아니면 `*`다. */
function keyOf(token: Token | undefined): string {
  return token?.kind === 'literal' ? `=${token.value}` : '*';
}

/** 끝 색인에 쓰는 마지막 토큰이다. 빈 리터럴(끝 슬래시 변형)은 건너뛴다. */
function lastMeaningful(tokens: readonly Token[]): Token | undefined {
  const last = tokens.at(-1);
  return last?.kind === 'literal' && last.value === '' ? tokens.at(-2) : last;
}

/**
 * 경로와 겹칠 수 있는 원소만 고른다. 두 리터럴이 다르면 그 자리를 맞출 수 없으므로 첫·끝 토큰이 리터럴인 쪽의 색인을
 * 쓰고, 둘 다 리터럴이면 후보가 적은 쪽을 쓴다. 원소가 그 끝에 `star`나 비리터럴을 두면 `*` 묶음에 있어 항상 비교한다.
 * 경로의 두 끝이 모두 리터럴이 아니면 전체다.
 */
function forEachCandidate(bucket: ElementBucket, tokens: readonly Token[], visit: (element: CompiledElement) => void): void {
  const groups = [candidateGroups(bucket.byHead, tokens[0]), candidateGroups(bucket.byTail, lastMeaningful(tokens))]
    .filter((candidates) => candidates !== undefined)
    .sort((left, right) => groupSize(left) - groupSize(right));
  for (const group of groups[0] ?? [bucket.all]) for (const element of group) visit(element);
}

/** 토큰이 리터럴이면 같은 리터럴 묶음과 `*` 묶음이다. 리터럴이 아니면 색인으로 좁힐 수 없다. */
function candidateGroups(
  map: ReadonlyMap<string, readonly CompiledElement[]>,
  token: Token | undefined,
): Array<readonly CompiledElement[]> | undefined {
  if (token?.kind !== 'literal') return undefined;
  return [map.get(keyOf(token)) ?? [], map.get('*') ?? []];
}

/** 묶음들의 원소 수다. */
function groupSize(groups: ReadonlyArray<readonly CompiledElement[]>): number {
  return groups.reduce((total, { length }) => total + length, 0);
}

/**
 * 두 토큰열이 같은 구체 경로를 하나라도 가질 수 있는지다(교집합이 비어 있지 않은지).
 *
 * `star`는 양쪽 어디에나 올 수 있는 0개 이상 세그먼트다. 칸마다 한 번만 계산하고(메모), 방문한 칸 수를 예산에서
 * 뺀다. 메모는 방문한 칸만 담는다 — 긴 템플릿끼리 첫 칸에서 어긋나는 흔한 경우에 두 길이의 곱만큼 할당하지 않기
 * 위해서다. 재귀 깊이는 두 토큰열 길이의 합(템플릿 상한 2,048자 → 약 2,050) 이하다.
 */
function overlaps(left: readonly Token[], right: readonly Token[], budget: { remaining: number }): boolean {
  const width = right.length + 1;
  const memo = new Map<number, boolean>();
  const visit = (i: number, j: number): boolean => {
    const cell = i * width + j;
    const known = memo.get(cell);
    if (known !== undefined) return known;
    budget.remaining -= 1;
    if (budget.remaining < 0) throw new RouteScopeBudgetError();
    const result = step(i, j);
    memo.set(cell, result);
    return result;
  };
  const step = (i: number, j: number): boolean => {
    if (i < left.length && left[i]!.kind === 'star') return visit(i + 1, j) || (j < right.length && visit(i, j + 1));
    if (j < right.length && right[j]!.kind === 'star') return visit(i, j + 1) || (i < left.length && visit(i + 1, j));
    if (i === left.length || j === right.length) return i === left.length && j === right.length;
    return segmentsOverlap(left[i]!, right[j]!) && visit(i + 1, j + 1);
  };
  return visit(0, 0);
}

/** 세그먼트 토큰 둘이 같은 값을 가질 수 있는지다. 부분 세그먼트끼리는 항상 겹친다고 본다. */
function segmentsOverlap(left: Token, right: Token): boolean {
  if (left.kind === 'any' || right.kind === 'any') return true;
  if (left.kind === 'literal' && right.kind === 'literal') return left.value === right.value;
  if (left.kind === 'literal' && right.kind === 'partial') return partialAccepts(right, left.value);
  if (left.kind === 'partial' && right.kind === 'literal') return partialAccepts(left, right.value);
  return true;
}

/** 부분 세그먼트가 리터럴 값을 받을 수 있는지다. 가운데 빈 값도 받는다고 본다. */
function partialAccepts(partial: Extract<Token, { kind: 'partial' }>, value: string): boolean {
  return value.length >= partial.prefix.length + partial.suffix.length &&
    value.startsWith(partial.prefix) && value.endsWith(partial.suffix);
}
