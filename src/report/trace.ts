import { compareStrings } from '../compare.ts';
import type { BridgeFact, BridgeFactsDocument, BridgePlatform } from '../exchange/parse.ts';
import {
  MAX_ROOTS_PER_REACHED,
  reachedEvidence,
  traversalWitness,
  type TraversalEvidenceQuality,
  type TraversalLocation,
  type TraversalPlatform,
  type TraversalReached,
  type TraversalSymbol,
  type TraversalEntryKind,
} from '../exchange/language-traversal.ts';
import type { HttpSurfacePrivacy, ImportedHttpSurface } from '../exchange/http-surface.ts';
import {
  isTraceUpstreamDepth,
  MAX_TRACE_UPSTREAM_DEPTH,
  type TraceAnalysis,
  type TraceAnalysisRole,
  type TraceContext,
  type TraceLibrary,
  type TraceLinkMatch,
  type TracePrecomputed,
  type TraceRouteSelection,
  type TraceSelection,
  type TraceSymbolSelection,
} from '../exchange/trace-context.ts';
import { parseRouteTemplate, type HttpMethod, type RouteMethod } from '../exchange/route-template.ts';
import { compareEndpoints, isAmbiguousColumnName, relationDeclKey, type BridgeEndpoint } from '../join/join.ts';
import type { RouteDeclarationFact } from '../join/route-join.ts';
import type { RouteMatchQuality } from '../join/route-index.ts';
import {
  MAX_ROUTE_SCOPE_COMPARISONS,
  RouteLimitationScopeIndex,
  RouteScopeBudgetError,
} from '../join/route-limitation-scope.ts';
import { createPersistenceMatches, toPairEndpoint, type PairEndpoint, type PersistenceMatch } from './pairs.ts';
import { canonicalJsonKey, valuesSortedByKey } from './sorted-json.ts';
import {
  prepareTraceInputs,
  TraceInputError,
  type PreparedTrace,
  type TraceLimitation,
  type TraceLinkedScope,
  type TraceMemberInput,
  type TraceSurfaces,
} from './trace-inputs.ts';

export { TraceInputError };
export type { TraceLimitation };

/**
 * `isthmus trace` 보고서 — route 단위 영향 후보를 생산자 id 정확 일치로만 잇는다.
 *
 * 한 project(또는 workspace의 여러 member)의 bridge-facts(http·persistence)와 생산자 순회 숲을 받아 잇는다.
 *
 * - route 선택: route-decl → 핸들러 usr → 정방향 순회 → relation-use → persistence 조인 →
 *   relation-decl VertexId → schemagraph 의존자, 그리고 route → 귀속된 route-call → 클라이언트
 *   역방향 순회.
 * - relation·심볼·파일 선택: relation-use(또는 심볼, 파일에 놓인 심볼) → 역방향 순회 → route-decl 핸들러 →
 *   route → 클라이언트.
 *
 * workspace에서는 체인 키가 `[member, platform, id]`다. persistence·언어 순회는 member 안에서만, http는
 * link에 선언된 쌍에서만 잇는다. 결과는 항상 `complete: false`다. 끊긴 곳은 gap으로만 보고하고
 * "닿지 않는다"를 주장하지 않는다. 출력의 모든 id는 생산자가 준 문자열이며, 귀속되지 않은 호출의
 * 경로·host는 싣지 않는다.
 */

/**
 * trace 입력 묶음이다. CLI가 경로를 읽어 검증한 뒤 넘긴다.
 *
 * workspace context면 `documents`는 `context.documents`(member 순서대로 이어 붙인 경로)와 같은 순서여야 한다.
 */
export interface TraceInput {
  readonly context: TraceContext;
  readonly documents: readonly BridgeFactsDocument[];
  readonly analyses: readonly TraceAnalysis[];
  /** workspace surface member 이름 → 가져온 `isthmus-http-surface`다(CLI가 sha256 대조·검증 후 넘긴다). */
  readonly surfaces?: TraceSurfaces;
  /**
   * upstream route 추적 깊이(1..8)다. CLI `--upstream-depth`가 준다. 없으면 context `upstreamDepth`, 그것도 없으면 1(v1 동작)이다.
   */
  readonly upstreamDepth?: number;
}

/** 체인의 시작 선택 하나다. workspace면 relation·파일 선택에 `member`가 붙는다. */
export type TraceSelector =
  | { readonly route: TraceRouteSelection }
  | { readonly relation: string; readonly member?: string }
  | { readonly symbol: TraceSymbolSelection }
  | { readonly file: string; readonly member?: string };

/** route 키다. scope는 check 진단 신원과 같은 규칙(service 또는 `default`, workspace면 link 이름)이다. */
export interface TraceRouteKey {
  readonly scope: string;
  readonly method: RouteMethod;
  readonly template: string;
}

/** 끝점이다. `check --pairs`와 같은 투영에, workspace면 그 사실을 낸 member를 더한다. */
export type TraceEndpoint = PairEndpoint & { readonly member?: string };

/**
 * hop의 근거 등급이다(`direct`·`bound`·`candidate`, 생산자가 분류하지 않았으면 `unassessed`).
 * 도달 정점의 등급이며 목격 경로에서 가장 약한 등급과 같다. `candidate`는 `candidate-dispatch` gap을 동반한다.
 */
export type TraceEvidence = TraversalEvidenceQuality;

/** 순회가 닿은 정점이다. `path`는 생산자 via 목격을 따른 root부터 이 정점까지의 id다. */
export interface TraceAffected {
  readonly platform: TraversalPlatform;
  readonly usr: string;
  /** workspace면 이 정점을 순회한 분석의 member다. */
  readonly member?: string;
  readonly qualifiedName?: string;
  readonly kind?: string;
  readonly location?: TraversalLocation;
  readonly relationships?: readonly string[];
  readonly analysis: string;
  readonly depth: number;
  readonly path: readonly string[];
  readonly evidence: TraceEvidence;
  /** 목격 경로가 이 hop의 시작 root가 아닌 다른 root에서 시작하면 그 root id다. */
  readonly witnessRoot?: string;
  /** root 항목의 목격이 그 root 자신으로 돌아와 경로 앞부분을 알 수 없다(`witness-partial` gap). */
  readonly witnessPartial?: true;
}

/**
 * 체인 시작점(`from`)에서 이 정점까지의 도달 근거다. 시작점 자체면 depth 0이고 analysis가 없다.
 * `witnessRoot`가 있으면 depth·path는 생산자가 목격한 다른 root 기준이다.
 */
export interface TraceReach {
  readonly from: string;
  readonly analysis?: string;
  readonly depth: number;
  readonly path: readonly string[];
  /** 시작점 자신(depth 0)은 간선이 없으므로 `direct`다. */
  readonly evidence: TraceEvidence;
  readonly witnessRoot?: string;
  readonly witnessPartial?: true;
}

/**
 * 공유 SDK(library provider member)의 호출에서 그 SDK를 쓰는 앱(consumer member)으로 이어 간 영향이다.
 *
 * `entries`는 실제로 이어 간 (provider id, consumer root id) 쌍이다 — 호출을 감싼 SDK 심볼과 그 SDK 안의 역방향 영향
 * 심볼 중 library 선언(`ids`)으로 consumer id를 정할 수 있고 consumer 역방향 분석이 그 id를 root로 받아 심볼로 찾은
 * 것만이다. `notInConsumerGraph`는 consumer 분석이 root로 받았지만 생산자가 앱 그래프에서 찾지 못한(root-not-found)
 * id 수, `notPublic`은 선언한 공개 API(`publicSymbols` 또는 `symbolMap`) 밖이라 잇지 않은 SDK id 수다(공개 API를 선언한
 * library에만 있다).
 */
export interface TraceLibraryHop {
  readonly library: string;
  readonly member: string;
  readonly ids: TraceLibrary['ids'];
  readonly entries: ReadonlyArray<Readonly<{ provider: string; consumer: string }>>;
  readonly notInConsumerGraph: number;
  readonly notPublic?: number;
  readonly affected: readonly TraceAffected[];
  /** consumer member 자신의 route 중 핸들러가 `affected`에 든 것이다(호출 hop과 같은 규칙). 있을 때만 싣는다. */
  readonly upstreamRoutes?: readonly TraceUpstreamRoute[];
}

/**
 * 호출 member 자신의 route 하나다 — 호출을 감싼 심볼의 역방향 도달(또는 그 심볼 자신)이 그 member가 선언한 route-decl의
 * 핸들러 usr와 정확히 같았다. 서비스 A가 B를 부르면서 자기 route도 가질 때(B route → A 호출 → A 핸들러) 체인의 위쪽
 * 진입 route다.
 *
 * 같은 member 안의 정확한 usr 일치로만 잇는다(platform 포함). 도달 근거(depth·path·등급)는 같은 hop `affected`의 그 핸들러
 * 행이고, `depth` 0은 호출을 감싼 심볼이 곧 핸들러라는 뜻이다. `scopes`는 이 route를 server 선언으로 잇는 link(단일
 * project면 service scope) 이름이다 — 비었으면 어떤 link도 이 member를 server로 잇지 않아 호출자를 모른다
 * (`route-decl-unlinked`). 기본(`upstreamDepth` 1)은 한 단계만 올라간다: scope가 있어도 그 route의 호출자는 따라가지 않고
 * `upstream-route-callers-not-followed`로 남긴다(그 route를 선택해 이어 간다). 깊이를 늘리면 따라간 scope마다 `callers`에
 * 그 route에 match된 호출 hop을 싣고, 그 호출 hop이 다시 자기 upstream route를 싣는다.
 */
export interface TraceUpstreamRoute {
  readonly method: RouteMethod;
  readonly template: string;
  /** workspace면 route를 선언한 member(= 호출 member)다. */
  readonly member?: string;
  readonly handler: Readonly<{ platform: BridgePlatform; usr: string; qualifiedName?: string }>;
  readonly depth: number;
  readonly declarations: readonly TraceEndpoint[];
  readonly scopes: readonly string[];
  /**
   * 따라간 scope마다 이 route에 match된 호출 hop이다(`upstreamDepth` 2 이상에서 그 단계가 깊이 안이고 순환·상한에 걸리지 않은
   * scope만, scope 이름 순). 호출이 없어도 따라갔으면 빈 `calls`로 싣는다 — 따라가지 않은 scope(키 없음)와 구분하기 위해서다.
   */
  readonly callers?: readonly TraceUpstreamCallers[];
}

/** upstream route 하나를 한 scope(link)에서 따라간 결과다. `calls`는 route 선택의 호출 hop과 같은 모양이다. */
export interface TraceUpstreamCallers {
  readonly scope: string;
  readonly calls: readonly TraceCallHop[];
}

/** route에 match된 귀속 호출 하나와 그 호출을 감싼 심볼의 클라이언트 영향이다. */
export interface TraceCallHop {
  readonly call: TraceEndpoint;
  readonly side: 'decl' | 'contract';
  readonly quality: RouteMatchQuality;
  readonly affected: readonly TraceAffected[];
  /** 호출 member 자신의 route 중 핸들러가 이 호출에서 역방향으로 닿은 것이다. 있을 때만 싣는다. */
  readonly upstreamRoutes?: readonly TraceUpstreamRoute[];
  /** 호출 member가 library provider일 때만 있다 — consumer 앱마다 하나다. */
  readonly consumers?: readonly TraceLibraryHop[];
}

/** route 하나의 선언 측 증거와 클라이언트 hop이다. */
export interface TraceRouteHop extends TraceRouteKey {
  readonly declarations: readonly TraceEndpoint[];
  readonly contracts: readonly TraceEndpoint[];
  readonly calls: readonly TraceCallHop[];
}

/** route-decl 핸들러다. 역방향 선택이면 시작점에서의 도달 근거가 실린다. */
export interface TraceHandlerHop {
  readonly platform: BridgePlatform;
  readonly usr: string;
  /** workspace면 핸들러를 선언한 server member다. */
  readonly member?: string;
  readonly qualifiedName?: string;
  readonly routes: readonly TraceRouteKey[];
  readonly reachedFrom: readonly TraceReach[];
}

/** 역방향 선택에서 닿은 비HTTP 진입점이다. 생산자 표식과 도달 근거만 싣고 route를 합성하지 않는다. */
export interface TraceEntryPointHop {
  readonly platform: BridgePlatform;
  readonly usr: string;
  readonly member?: string;
  readonly qualifiedName?: string;
  readonly location?: TraversalLocation;
  readonly entries: readonly TraversalEntryKind[];
  readonly reachedFrom: readonly TraceReach[];
}

/** relation-use 사실 하나와 persistence 조인이 해석한 선언이다. */
export interface TraceRelationUseHop {
  readonly use: TraceEndpoint;
  readonly relation: string;
  readonly column?: string;
  /** 조인이 해석한 선언 측 관계(와 컬럼)다. 해석하지 못하면 없고 gap이 실린다. */
  readonly resolved?: Readonly<{ relation: string; column?: string }>;
  readonly decls: readonly TraceEndpoint[];
  /** route 선택에서 핸들러부터의 정방향 도달 근거다. */
  readonly reachedFrom: readonly TraceReach[];
}

/** relation-decl VertexId 하나와 schemagraph 의존자다. */
export interface TraceDatabaseHop {
  readonly vertex: string;
  /** workspace면 그 선언(카탈로그)을 가진 member다. */
  readonly member?: string;
  readonly dependents: readonly TraceAffected[];
}

/** 선택 하나의 체인이다. */
export interface TraceChain {
  readonly selector: TraceSelector;
  readonly routes: readonly TraceRouteHop[];
  readonly handlers: readonly TraceHandlerHop[];
  /** 관찰된 비HTTP 진입점이 있을 때만 싣는다. 없으면 옛 보고서 모양을 유지한다. */
  readonly entryPoints?: readonly TraceEntryPointHop[];
  readonly relationUses: readonly TraceRelationUseHop[];
  readonly database: readonly TraceDatabaseHop[];
}

/** 체인이 끊긴 곳이다. 없음의 증거가 아니라 확인하지 못한 공백이다. */
export interface TraceGap {
  readonly code: string;
  readonly detail: string;
  readonly selector?: TraceSelector;
  /** workspace면 공백이 난 member다. */
  readonly member?: string;
  /** workspace link 수준 공백이면 그 link 이름이다. */
  readonly link?: string;
  /** workspace library 수준 공백이면 그 library 이름이다. */
  readonly library?: string;
  readonly route?: TraceRouteKey;
  readonly symbol?: Readonly<{ platform: string; usr: string }>;
  readonly analysis?: string;
  readonly evidence?: TraceEndpoint;
}

/** 입력 분석의 출처 메타데이터다. */
export interface TraceAnalysisSummary {
  readonly id: string;
  readonly platform: TraversalPlatform;
  readonly role: TraceAnalysisRole;
  readonly member?: string;
  readonly source: string;
  readonly direction: string;
  readonly tool?: Readonly<{ name: string; version: string }>;
  readonly revision?: string;
  /** revision이 분석 문서가 아니라 사전 계산 artifact의 증언에서 왔다. */
  readonly revisionSource?: 'attested';
  readonly precomputed?: TracePrecomputed;
  readonly graphRevision?: string;
  readonly dispatch?: string;
  readonly truncated: boolean;
  readonly rootsTruncated: boolean;
  readonly rootProvenance: 'complete' | 'witness';
  /** 분석이 근거 등급을 분류하는지다. 거짓이면 언어 hop은 `unassessed`(sql은 `direct`)다. */
  readonly evidenceReported: boolean;
  /** 분석이 잇지 못한 호출 수를 신고하는지다. 거짓인 정방향 분석은 `reach-completeness-unknown`이다. */
  readonly unresolvedCallsReported: boolean;
  readonly roots: number;
  readonly reached: number;
}

/** 등급별 도달 근거 수다. */
export type TraceEvidenceCounts = Readonly<Record<TraceEvidence, number>>;

/**
 * workspace 출력의 입력 요약이다. 문서 경로는 싣지 않는다. surface member는 project·revision 대신 artifact의 신원
 * (`surface`: 이름·revision·파일 sha256·공개 수준)을 싣는다. `libraries`는 선언이 있을 때만 싣는다.
 */
export interface TraceWorkspaceSummary {
  readonly members: ReadonlyArray<Readonly<{
    name: string; project?: string; revision?: string; catalog?: Readonly<{ graphSha?: string; source?: string }>;
    surface?: Readonly<{ name: string; revision: string; sha256: string; privacy: HttpSurfacePrivacy }>;
  }>>;
  readonly links: ReadonlyArray<Readonly<{
    name: string; client: string; server: string; match: TraceLinkMatch;
    contract?: Readonly<{ member: string; authoritative?: boolean }>;
  }>>;
  readonly libraries?: ReadonlyArray<Readonly<{
    name: string; consumer: string; provider: string; ids: TraceLibrary['ids']; symbolMapEntries?: number; publicSymbols?: number;
  }>>;
}

/** `isthmus-trace` v1 보고서다. 단일 project면 `project`, workspace면 `workspace`가 실린다. */
export interface TraceReport {
  readonly format: 'isthmus-trace';
  readonly version: 1;
  readonly project?: string;
  readonly revision?: string;
  readonly workspace?: TraceWorkspaceSummary;
  /** upstream route 추적 깊이다. 기본값 1이면 싣지 않는다(v1 출력 바이트 유지). */
  readonly upstreamDepth?: number;
  readonly complete: false;
  readonly scope: Readonly<{ granularity: 'route'; fieldCompatibility: 'not-assessed'; queryAndHeaders: 'not-assessed' }>;
  readonly selection: TraceSelection;
  readonly chains: readonly TraceChain[];
  readonly gaps: readonly TraceGap[];
  /** 과소 보고를 뜻하지 않는 알림(과대 근사 등)이다. `--strict` 실패와 `summary.gaps`에 들지 않는다. */
  readonly notices: readonly TraceGap[];
  readonly limitations: readonly TraceLimitation[];
  readonly analysisLimitations: ReadonlyArray<Readonly<{ analysis: string; message: string }>>;
  readonly analyses: readonly TraceAnalysisSummary[];
  readonly summary: Readonly<{
    chains: number; routes: number; handlers: number; relationUses: number; databaseVertices: number;
    databaseDependents: number; calls: number; clientSymbols: number;
    /** 호출·consumer hop의 upstream route 수다(같은 route가 여러 hop에 실리면 hop마다 센다, 따라간 호출 hop의 것 포함). */
    upstreamRoutes: number;
    /** 관찰된 비HTTP 진입점 hop 수다. 0이면 생략한다(옛 보고서 모양 유지). */
    entryPoints?: number;
    gaps: number; notices: number;
    /** 보고서의 모든 도달 근거(relation-use·핸들러 reachedFrom, 클라이언트 affected, DB dependents)의 등급별 수다. */
    evidence: TraceEvidenceCounts;
  }>;
}

/** 보고서가 실을 수 있는 hop·정점·gap 총상한이다. 넘으면 부분 결과 대신 실패한다. */
export const MAX_TRACE_OUTPUT_ITEMS = 1_000_000;

/**
 * 알림(notice) 등급 코드다. 이 코드들은 영향을 숨길 수 없고 과대 보고만 할 수 있다 — 그래서 `gaps`가 아니라
 * `notices`에 싣고 `--strict` 실패로 세지 않는다. 파일 단위 과대 근사와, 이미 체인에 있는 route로 돌아온 upstream 순환이다
 * (그 route의 호출자는 체인의 앞쪽에 이미 실려 있다).
 */
export const TRACE_NOTICE_CODES: ReadonlySet<string> = new Set(['file-selection-coarse', 'upstream-route-cycle']);

/**
 * `upstreamDepth` 2 이상에서 한 체인이 따라간 upstream 호출 hop에 실을 수 있는 행(호출 hop과 그 `affected`) 수의 상한이다.
 * 다 쓰면 남은 upstream route는 `upstream-route-callers-not-followed`로 멈춘다(부분 결과가 아니라 멈춘 곳을 밝힌다).
 */
export const MAX_TRACE_UPSTREAM_ROWS = 10_000;

/** 개수를 싣는 gap이 문구에 함께 드는 예시 id 수 상한이다. 문구가 무한정 길어지지 않게 한다. */
export const MAX_GAP_EXAMPLES = 5;

/**
 * trace 보고서를 만든다. 같은 입력이면 항상 같은 바이트로 직렬화된다.
 *
 * `limits`는 상한 동작을 작은 입력으로 확인하려는 테스트용 내부 값이다. CLI·MCP는 넘기지 않으므로 문서화된
 * {@link MAX_TRACE_OUTPUT_ITEMS}를 쓴다.
 */
export function createTraceReport(input: TraceInput,
  limits: Readonly<{ maxOutputItems: number }> = { maxOutputItems: MAX_TRACE_OUTPUT_ITEMS }): TraceReport {
  validateAnalysisMembers(input);
  const prepared = prepareTraceInputs(input.context, input.documents, input.surfaces);
  const upstreamDepth = input.upstreamDepth ?? input.context.upstreamDepth ?? 1;
  if (!isTraceUpstreamDepth(upstreamDepth)) {
    throw new TraceInputError(`Trace upstreamDepth must be an integer from 1 to ${MAX_TRACE_UPSTREAM_DEPTH}.`);
  }
  const builder = new TraceBuilder(input, prepared, upstreamDepth, limits.maxOutputItems);
  const chains = builder.buildChains();
  const gaps = builder.finishGaps();
  const notices = builder.finishNotices();
  const analyses = [...input.analyses].sort((left, right) => compareStrings(left.id, right.id));
  const { context } = input;
  return {
    format: 'isthmus-trace', version: 1,
    ...(context.project === undefined ? {} : { project: context.project }),
    ...(context.revision === undefined ? {} : { revision: context.revision }),
    ...(context.workspace === undefined ? {} : { workspace: summarizeWorkspace(context, prepared) }),
    ...(upstreamDepth === 1 ? {} : { upstreamDepth }),
    complete: false,
    scope: { granularity: 'route', fieldCompatibility: 'not-assessed', queryAndHeaders: 'not-assessed' },
    selection: context.selection,
    chains, gaps, notices, limitations: prepared.limitations,
    analysisLimitations: analyses.flatMap(({ id, graph }) => graph.limitations.map((message) => ({ analysis: id, message }))),
    analyses: analyses.map(summarizeAnalysis),
    summary: summarize(chains, gaps.length, notices.length),
  };
}

/**
 * `--strict`가 실패로 볼 공백이 있는지다. trace는 완전성을 주장하지 않으므로 gap만 본다.
 * 알림(`notices`)은 과소 보고를 뜻하지 않으므로 세지 않는다.
 */
export function hasTraceGaps(report: TraceReport): boolean {
  return report.gaps.length > 0;
}

/** workspace 분석은 member에 속해야 하고, 단일 project 분석은 member가 없어야 한다. */
function validateAnalysisMembers({ context, analyses }: TraceInput): void {
  const members = new Set(context.workspace?.members.map(({ name }) => name) ?? []);
  for (const analysis of analyses) {
    const valid = context.workspace === undefined ? analysis.member === undefined
      : analysis.member !== undefined && members.has(analysis.member);
    if (!valid) throw new TraceInputError('Every workspace analysis must belong to a member, and single-project analyses must not.');
  }
}

/** 한 relation-use 사실과 조인 해석이다. */
interface UseRecord {
  readonly member: string;
  readonly platform: BridgePlatform;
  readonly fact: BridgeFact;
  readonly endpoint: TraceEndpoint;
  readonly usr?: string;
  readonly match?: PersistenceMatch;
  /** 조인이 해석한 선언 끝점(member 포함)이다. */
  readonly decls: readonly TraceEndpoint[];
  /** dynamic 사실은 조인이 잇지 않으므로 이름 해석과 무관하게 항상 `dynamic`이다. */
  readonly outcome: 'resolved' | 'missing' | 'ambiguous' | 'column-missing' | 'column-ambiguous' | 'dynamic';
  /** 모호한 비한정 사용의 후보 선언 이름이다. */
  readonly candidates?: readonly string[];
}

/** 역방향 선택의 시작 심볼이다. */
interface StartSymbol {
  readonly member: string;
  readonly platform: BridgePlatform;
  readonly usr: string;
}

/** 분석 root 적중이다. */
interface RootHit {
  readonly analysis: TraceAnalysis;
  readonly rootIndex: number;
}

/** DB hop을 만들 선언 끝점 묶음이다. */
interface DeclGroup {
  readonly member: string;
  readonly decls: readonly TraceEndpoint[];
}

/** 파일 선택의 (member, 파일 경로) 색인이다. 키는 {@link memberKey}(member, 경로)다. */
interface FileIndex {
  /** 언어 분석(sql 제외)이 그 파일에 위치시킨 root·도달 심볼이다. */
  readonly analysisSymbols: ReadonlyMap<string, readonly StartSymbol[]>;
  /** context `fileSymbols`가 그 파일에 놓은 심볼이다. */
  readonly listedSymbols: ReadonlyMap<string, readonly StartSymbol[]>;
  /** member 문서(sql·openapi 제외)에서 그 파일에 위치한 사실의 `symbol.usr`다. */
  readonly factSymbols: ReadonlyMap<string, readonly StartSymbol[]>;
  /** 그 파일에 위치한 relation-use 기록이다(색인 순서). */
  readonly uses: ReadonlyMap<string, readonly UseRecord[]>;
}

/** route 키 하나의 선언 측 사실이다(scope 순서, 테스트 소스 포함). */
interface RouteKeyFacts {
  readonly decls: RouteDeclarationFact[];
  readonly contracts: RouteDeclarationFact[];
}

/** scope 하나의 route hop 색인이다. */
interface ScopeRouteIndex {
  /** {@link routeFactsKey}(method, template) → 그 키의 선언 측 사실이다. */
  readonly facts: ReadonlyMap<string, RouteKeyFacts>;
  /** 측별 선언 id → 그 id를 matched·ambiguous 대상으로 가리키는 호출의 `scope.calls` 인덱스다(오름차순). */
  readonly callsByTarget: Readonly<Record<'decl' | 'contract', ReadonlyMap<number, readonly number[]>>>;
}

/** 체인과 gap을 모으는 작업 상태다. 입력 색인을 한 번만 만든다. */
class TraceBuilder {
  private readonly gaps = new Map<string, TraceGap>();
  private readonly notices = new Map<string, TraceGap>();
  private readonly uses: UseRecord[] = [];
  private readonly usesBySymbol = new Map<string, UseRecord[]>();
  private readonly relationDecls = new Map<string, TraceEndpoint[]>();
  private readonly members: ReadonlyMap<string, TraceMemberInput>;
  private readonly scopes: readonly TraceLinkedScope[];
  private readonly declsByHandler = new Map<string, Array<{ scope: TraceLinkedScope; fact: RouteDeclarationFact }>>();
  /** link가 server로 잇지 않은 member 자신의 route-decl을 (member, platform, 핸들러 usr)로 색인한다. */
  private readonly unlinkedByHandler = new Map<string, RouteDeclarationFact[]>();
  private readonly roots = new Map<string, RootHit[]>();
  /**
   * 분석이 root로 받았지만 생산자가 그래프에서 찾지 못한(symbol 없는) root id → 그렇게 신고한 분석 id다. 키는 `roots`와 같다.
   */
  private readonly missingRoots = new Map<string, string[]>();
  private readonly surfaces = new Map<string, ImportedHttpSurface>();
  private readonly librariesByProvider = new Map<string, TraceLibrary[]>();
  private readonly rowsByRoot = new Map<TraceAnalysis, Map<number, TraversalReached[]>>();
  /**
   * 분석별로 64개로 잘린 정점 root 목록의 마지막 인덱스 중 가장 작은 값이다(잘린 목록이 없으면 Infinity). 이보다 큰
   * root index만 어떤 정점의 목록에서 빠졌을 수 있다 — hop마다 모든 정점을 다시 훑지 않으려고 색인할 때 구한다.
   */
  private readonly cappedRootIndex = new Map<TraceAnalysis, number>();
  /** 파일 선택 색인이다. 첫 파일 선택 때 {@link fileIndex}가 만든다. */
  private files: FileIndex | undefined;
  /** scope별 route hop 색인이다. 그 scope의 첫 route hop 때 {@link routeIndex}가 만든다. */
  private readonly routeIndexes = new Map<TraceLinkedScope, ScopeRouteIndex>();
  private readonly workspace: boolean;
  /**
   * 지금 만드는 체인이 싣는 route의 upstream 조상 키(member, scope, method, template)다. upstream route가 이 중 하나면 그
   * 호출자가 이미 체인에 있으므로 따라가지도, `upstream-route-callers-not-followed`를 만들지도 않는다. route hop을 만들기 전에
   * 체인마다 정하고, 따라간 upstream route는 그 아래 단계의 조상에 더한다.
   */
  private chainRoutes: ReadonlySet<string> = new Set();
  /** 지금 만드는 체인에서 upstream 호출 hop에 더 실을 수 있는 행 수다. 체인마다 {@link MAX_TRACE_UPSTREAM_ROWS}로 되돌린다. */
  private upstreamRows = MAX_TRACE_UPSTREAM_ROWS;
  private outputItems = 0;
  /**
   * 지금 만드는 체인에서 이미 만든 영향 행(호출·library consumer·DB hop)을 미리 센 수다. 만든 hop은 모두 그 체인
   * 출력에 실리므로 {@link count}가 셀 수의 하한이고, count가 0으로 되돌린 뒤 체인 전체를 센다.
   */
  private pendingItems = 0;
  /** dynamic 선언 스코프 비교의 예산이다. 한 보고서의 모든 route 선택이 공유한다. */
  private readonly dynamicScopeBudget = { remaining: MAX_ROUTE_SCOPE_COMPARISONS };

  private readonly input: TraceInput;
  private readonly prepared: PreparedTrace;
  /** upstream route를 따라갈 단계 수다(1이면 v1처럼 한 단계). */
  private readonly upstreamDepth: number;
  /** 보고서 항목 상한이다. 테스트가 아니면 {@link MAX_TRACE_OUTPUT_ITEMS}다. */
  private readonly maxOutputItems: number;

  constructor(input: TraceInput, prepared: PreparedTrace, upstreamDepth: number, maxOutputItems: number) {
    this.input = input;
    this.prepared = prepared;
    this.upstreamDepth = upstreamDepth;
    this.maxOutputItems = maxOutputItems;
    this.workspace = prepared.workspace;
    this.members = new Map(prepared.members.map((member) => [member.key, member]));
    this.scopes = prepared.scopes;
    for (const member of prepared.members) if (member.surface !== undefined) this.surfaces.set(member.key, member.surface);
    for (const library of input.context.workspace?.libraries ?? []) appendTo(this.librariesByProvider, library.provider, library);
    for (const member of prepared.members) this.indexRelations(member);
    this.indexHandlers();
    for (const { member, fact } of prepared.unlinkedRoutes) {
      appendTo(this.unlinkedByHandler, memberSymbolKey(member, fact.endpoint.platform, fact.endpoint.symbol!.usr!), fact);
    }
    this.indexAnalyses();
  }

  /** 선택 종류별로 체인을 만든다. 선택은 context 파서가 이미 정렬했다. */
  buildChains(): TraceChain[] {
    this.addRevisionGaps();
    this.addCoverageGaps();
    const selection = this.input.context.selection;
    if ('routes' in selection) return selection.routes.flatMap((route) => this.routeChain({ route }));
    if ('relations' in selection) {
      return selection.relations.flatMap((item) => this.relationChain(typeof item === 'string'
        ? { relation: item } : { relation: item.name, member: item.member }));
    }
    if ('files' in selection) {
      return selection.files.flatMap((item) => this.fileChain(typeof item === 'string'
        ? { file: item } : { file: item.path, member: item.member }));
    }
    return selection.symbols.map((symbol) => this.symbolChain({ symbol }));
  }

  /** gap을 결정적 순서로 돌려준다. */
  finishGaps(): TraceGap[] {
    return sortedGaps(this.gaps);
  }

  /** 알림을 결정적 순서로 돌려준다. */
  finishNotices(): TraceGap[] {
    return sortedGaps(this.notices);
  }

  /** route 선택 하나의 체인이다. 선언 측 키가 없으면 체인 없이 gap만 남긴다. */
  private routeChain(selector: { route: TraceRouteSelection }): TraceChain[] {
    const { method, template, scope } = selector.route;
    const scopes = this.scopes.filter((candidate) => scope === undefined || candidate.scope.scope === scope);
    this.chainRoutes = new Set(scopes.filter((candidate) => this.routeIndex(candidate).facts.has(routeFactsKey(method, template)))
      .map((candidate) => upstreamKey(candidate.server, candidate.scope.scope, method, template)));
    this.upstreamRows = MAX_TRACE_UPSTREAM_ROWS;
    const found = scopes.flatMap((candidate) => {
      const hop = this.routeHop(selector, candidate, method, template);
      return hop === undefined ? [] : [{ linked: candidate, ...hop }];
    });
    if (found.length === 0) {
      this.missingRouteGap(selector);
      return [];
    }
    const handlers = new Map<string, MutableHandler>();
    const uses = new Map<string, MutableUse>();
    for (const { linked, declFacts } of found) {
      const key = routeKey(linked.scope.scope, method, template);
      const surface = this.surfaces.get(linked.server);
      for (const fact of declFacts) {
        const usr = fact.endpoint.symbol?.usr;
        if (surface !== undefined) {
          this.surfaceGap(selector, key, linked.server, surface, fact);
          if (usr !== undefined) this.addHandler(handlers, linked.server, fact.endpoint.platform, usr, undefined, key, undefined);
          continue;
        }
        if (usr === undefined) {
          this.gap({ code: 'handler-without-symbol', selector, route: key, evidence: this.endpoint(linked.server, fact.endpoint),
            detail: 'The route declaration carries no symbol.usr, so its handler cannot be followed into the language graph.' });
          continue;
        }
        this.addHandler(handlers, linked.server, fact.endpoint.platform, usr, fact.endpoint.symbol?.qualifiedName, key, undefined);
        this.forwardUses(selector, linked.server, fact.endpoint.platform, usr, uses);
      }
      // 테스트 소스 decl만 있는 경우는 test-source-omitted가 이미 밝힌다. 계약만 있는 route만 여기서 남긴다.
      // found의 scope에는 decl이나 contract가 있으므로 decl이 없으면 계약만 있는 route다.
      if ((this.routeIndex(linked).facts.get(routeFactsKey(method, template))?.decls.length ?? 0) === 0) {
        this.gap({ code: 'route-contract-only', selector, route: key,
          detail: 'The route is declared only by a contract (no route-decl), so there is no handler to follow.' });
      }
    }
    const relationUses = finishUses(uses);
    return [this.count({
      selector,
      routes: found.map(({ hop }) => hop),
      handlers: finishHandlers(handlers),
      relationUses,
      database: this.database(selector, declGroups(uses)),
    })];
  }

  /**
   * 선택한 route의 선언 측 키가 어느 scope에도 없을 때의 공백이다. scope를 지정하지 않았고 link 없는 member 자신의
   * route-decl이 정확히 같은 키면 선언이 없는 것이 아니라 link가 잇지 않은 것이므로 member마다 `route-decl-unlinked`다.
   */
  private missingRouteGap(selector: { route: TraceRouteSelection }): void {
    const { method, template, scope } = selector.route;
    this.dynamicDeclarationGaps(selector);
    const members = scope !== undefined ? [] : [...new Set(this.prepared.unlinkedRoutes
      .filter(({ fact }) => fact.declaration.method === method && fact.declaration.template === template)
      .map(({ member }) => member))].sort(compareStrings);
    if (members.length === 0) {
      this.gap({ code: 'route-without-decl', selector,
        detail: 'No route-decl or route-contract fact has exactly this method and template in the selected scope.' });
      return;
    }
    for (const member of members) {
      this.gap({ code: 'route-decl-unlinked', selector, member,
        detail: 'This route is declared only in server-role http documents of this member that no workspace link joins as '
          + 'server, so it has no callers or handler chain in this trace; add a link naming this member as server.' });
    }
  }

  /**
   * 선언 측 키가 없는 route 선택에서, 그 route를 받을 수 있는 dynamic 선언이 있는 scope마다 `route-dynamic-decls`를 남긴다.
   *
   * dynamic 선언은 템플릿을 몰라 체인에 싣지 않는다. `dynamicScope`가 없는 dynamic 선언은 어떤 route든 받을 수 있고, 스코프가
   * 있으면 선택한 (method, 템플릿)과 겹칠 수 있을 때만 센다(check의 error 전제 (d)와 같은 비교). 그래서 스코프가 증명한
   * 범위 밖의 route 선택은 이 gap 없이 `route-without-decl`만 남는다. 선택의 `ANY`는 모든 method로 비교한다.
   */
  private dynamicDeclarationGaps(selector: { route: TraceRouteSelection }): void {
    const { method, template, scope } = selector.route;
    const parsed = parseRouteTemplate(template);
    if (!parsed.ok) return;
    const probe = { segments: parsed.segments, anchor: 'root' as const, side: 'call' as const,
      ...(method === 'ANY' ? {} : { method: method as HttpMethod }) };
    for (const candidate of this.scopes) {
      if (scope !== undefined && candidate.scope.scope !== scope) continue;
      const entries = [...candidate.scope.dynamicDeclEntries, ...candidate.scope.dynamicContractEntries];
      if (entries.length === 0) continue;
      let overlapping: number;
      try {
        // 항목의 문구는 사실 키다 — 한 사실의 스코프 사본 여럿이 겹쳐도 한 번만 센다.
        overlapping = new Set(new RouteLimitationScopeIndex(entries, this.dynamicScopeBudget).applicable(probe)).size;
      } catch (error) {
        if (error instanceof RouteScopeBudgetError) {
          throw new TraceInputError(`Dynamic declaration scope comparisons exceed ${MAX_ROUTE_SCOPE_COMPARISONS}; `
            + 'narrow the dynamicScope elements or the selection and retry. No partial trace is emitted.');
        }
        throw error;
      }
      if (overlapping === 0) continue;
      this.gap({ code: 'route-dynamic-decls', selector, route: routeKey(candidate.scope.scope, method, template),
        detail: `${overlapping} dynamic route declaration(s) or contract(s) in this scope may serve this route; their `
          + 'templates are unknown, so their handlers and callers are not in this trace.' });
    }
  }

  /** relation 선택 하나의 체인이다. persistence는 member 밖으로 나가지 않으므로 그 member 안에서만 찾는다. */
  private relationChain(selector: { relation: string; member?: string }): TraceChain[] {
    const member = selector.member ?? '';
    const { resolver } = this.members.get(member)!;
    const memberUses = this.uses.filter((use) => use.member === member);
    const outcome = resolver.resolveUse(selector.relation);
    if (outcome.status === 'ambiguous') {
      this.gap({ code: 'relation-selection-ambiguous', selector, ...this.memberField(member),
        detail: `The relation name matches several declarations (${outcome.candidates.join(', ')}); select a qualified name.` });
      return [];
    }
    const target = outcome.status === 'resolved' ? resolver.declKey(outcome.channel) : resolver.useKey(selector.relation);
    const uses = memberUses.filter((use) => use.outcome !== 'dynamic' && resolver.useKey(use.fact.channel!) === target);
    if (outcome.status === 'resolved') {
      for (const use of memberUses) {
        if (use.candidates?.includes(outcome.channel) === true) {
          this.gap({ code: 'relation-use-ambiguous', selector, evidence: use.endpoint,
            detail: 'This unqualified relation use may refer to the selected relation among other candidates; it is not followed.' });
        }
      }
    }
    // dynamic 사용은 원문 식이 이름이 아니라 어느 relation을 가리키는지 모른다. hop으로 싣지 않고 모두 gap으로 밝힌다.
    const dynamicUses = memberUses.filter((use) => use.outcome === 'dynamic');
    for (const use of dynamicUses) this.useOutcomeGap(selector, use);
    if (outcome.status === 'missing') {
      this.gap({ code: 'relation-without-decl', selector, ...this.memberField(member),
        detail: 'No relation-decl matches this name, so no schema vertex or database dependents can be followed.' });
      if (uses.length === 0) return [];
    } else if (uses.length === 0) {
      this.gap({ code: 'relation-without-use', selector, ...this.memberField(member),
        detail: dynamicUses.length === 0
          ? 'No relation-use of this relation was observed in the scanned code; this is not evidence that no code uses it.'
          : `No literal relation-use of this relation was observed; ${dynamicUses.length} relation use(s) with a `
            + 'non-literal name may refer to it.' });
    }
    const { hops, starts } = this.useHops(selector, uses);
    const declared = outcome.status === 'resolved' ? this.relationDecls.get(memberKey(member, target)) ?? [] : [];
    const reverse = this.reverseRoutes(selector, uniqueStarts(starts));
    return [this.count({ selector, ...reverse, relationUses: finishUses(hops),
      database: this.database(selector, [{ member, decls: declared }, ...declGroups(hops)]) })];
  }

  /** relation-use 사실들을 hop으로 모으고, usr가 있는 사용을 역방향 시작 심볼로 돌려준다. */
  private useHops(selector: TraceSelector, uses: readonly UseRecord[]): { hops: Map<string, MutableUse>; starts: StartSymbol[] } {
    const hops = new Map<string, MutableUse>();
    const starts: StartSymbol[] = [];
    for (const use of uses) {
      addUse(hops, use, undefined);
      if (use.usr === undefined) {
        this.gap({ code: 'relation-use-without-symbol', selector, evidence: use.endpoint,
          detail: 'The relation use carries no symbol.usr, so it cannot be followed into the language graph.' });
      } else {
        starts.push({ member: use.member, platform: use.platform, usr: use.usr });
      }
      this.useOutcomeGap(selector, use);
    }
    return { hops, starts };
  }

  /** 심볼 선택 하나의 체인이다. */
  private symbolChain(selector: { symbol: TraceSymbolSelection }): TraceChain {
    const { member, platform, usr } = selector.symbol;
    return this.count({ selector, ...this.reverseRoutes(selector, [{ member: member ?? '', platform, usr }]),
      relationUses: [], database: [] });
  }

  /**
   * 파일 선택 하나의 체인이다 — 파일 단위 과대 근사다.
   *
   * 그 member의 분석이 이 파일에 위치시킨 심볼(root·도달 정점)과, 이 파일에 위치한 사실(route-decl·route-call·
   * relation-use)의 `symbol.usr`(사실 위치 fallback)를 모두 바뀐 것으로 보고 역방향으로 route·클라이언트를 찾는다.
   * 이 파일에 위치한 relation-use는 hop과 DB 의존자로 싣는다. 바뀐 줄을 모르므로 항상 `file-selection-coarse`를
   * 남기고, 아무것도 찾지 못하면 없음이 아니라 `file-without-symbols`다.
   */
  private fileChain(selector: { file: string; member?: string }): TraceChain[] {
    const member = selector.member ?? '';
    const byAnalyses = this.locatedAnalysisSymbols(member, selector.file);
    // 생산자 목록(`fileSymbols`)의 심볼은 분석 위치와 같은 근거다 — 둘 다 생산자가 이 파일에 둔 심볼이다.
    // 시작 심볼은 모두 이 member의 것이라 (platform, usr) 비교는 체인 키 비교와 같다.
    const byAnalysisKeys = new Set(byAnalyses.map(startKey));
    const listed = this.listedFileSymbols(member, selector.file).filter((start) => !byAnalysisKeys.has(startKey(start)));
    const located = [...byAnalyses, ...listed];
    const locatedKeys = new Set(located.map(startKey));
    const facts = this.locatedFactSymbols(member, selector.file).filter((start) => !locatedKeys.has(startKey(start)));
    const uses = this.fileIndex().uses.get(memberKey(member, selector.file)) ?? [];
    if (located.length === 0 && facts.length === 0 && uses.length === 0) {
      this.gap({ code: 'file-without-symbols', selector, ...this.memberField(member),
        detail: 'No analysis symbol or bridge fact is located in this file, so nothing was followed; this is not evidence '
          + 'that the file affects no route (producers may not report locations, or the file is outside their scan).' });
      return [];
    }
    const counts = listed.length === 0 ? `${located.length} symbol(s) located by analyses and `
      : `${byAnalyses.length} symbol(s) located by analyses, ${listed.length} more listed in fileSymbols and `;
    this.gap({ code: 'file-selection-coarse', selector, ...this.memberField(member),
      detail: `File selection is a file-level over-approximation: ${counts}`
        + `${facts.length} more located by bridge facts are all treated as changed, so routes reached only through `
        + 'unchanged symbols of this file may be reported.' });
    if (located.length === 0) {
      // 과대 근사와 달리 이쪽은 영향을 숨길 수 있다(사실이 없는 심볼이 빠진다) — 알림이 아니라 gap이다.
      this.gap({ code: 'file-selection-fact-fallback', selector, ...this.memberField(member),
        detail: `No analysis${this.input.context.fileSymbols === undefined ? '' : ' or fileSymbols listing'} locates a `
          + 'symbol in this file, so only bridge fact locations were used (fact-location fallback); symbols of this '
          + 'file without route or relation facts are missing.' });
    }
    // dynamic 사용의 원문 식은 관계 이름이 아니므로 hop으로 싣지 않고 gap 증거로만 남긴다.
    for (const use of uses) if (use.outcome === 'dynamic') this.useOutcomeGap(selector, use);
    const { hops } = this.useHops(selector, uses.filter(({ outcome }) => outcome !== 'dynamic'));
    const reverse = this.reverseRoutes(selector, uniqueStarts([...located, ...facts]));
    return [this.count({ selector, ...reverse, relationUses: finishUses(hops), database: this.database(selector, declGroups(hops)) })];
  }

  /** member의 언어 분석(sql 제외)이 이 파일에 위치시킨 root·도달 심볼이다. */
  private locatedAnalysisSymbols(member: string, path: string): StartSymbol[] {
    return uniqueStarts(this.fileIndex().analysisSymbols.get(memberKey(member, path)) ?? []);
  }

  /** context `fileSymbols`가 이 member·파일에 놓은 심볼이다. 없으면 빈 목록이다. */
  private listedFileSymbols(member: string, path: string): StartSymbol[] {
    return uniqueStarts(this.fileIndex().listedSymbols.get(memberKey(member, path)) ?? []);
  }

  /** member 문서에서 이 파일에 위치한 사실의 `symbol.usr`다(sql·openapi 제외). */
  private locatedFactSymbols(member: string, path: string): StartSymbol[] {
    return uniqueStarts(this.fileIndex().factSymbols.get(memberKey(member, path)) ?? []);
  }

  /**
   * 파일 선택이 쓰는 (member, 파일 경로) 색인이다. 첫 파일 선택 때 분석 정점·fileSymbols·사실·relation-use를 한 번씩만
   * 훑어 만든다 — 파일마다 입력 전체를 다시 훑으면 선택 파일 수 × 입력 크기가 된다. 목록은 입력 순서를 지키고, 시작
   * 심볼은 호출자가 {@link uniqueStarts}로 정렬·중복 제거한다.
   */
  private fileIndex(): FileIndex {
    if (this.files !== undefined) return this.files;
    const analysisSymbols = new Map<string, StartSymbol[]>();
    for (const analysis of this.input.analyses) {
      const { platform } = analysis;
      if (platform === 'sql') continue;
      const member = analysis.member ?? '';
      const symbols = [...analysis.graph.roots.flatMap(({ symbol }) => symbol === undefined ? [] : [symbol]),
        ...analysis.graph.reached.map(({ symbol }) => symbol)];
      for (const { usr, location } of symbols) {
        if (location !== undefined) appendTo(analysisSymbols, memberKey(member, location.path), { member, platform, usr });
      }
    }
    const listedSymbols = new Map<string, StartSymbol[]>();
    for (const { member = '', path, platform, usrs } of this.input.context.fileSymbols ?? []) {
      for (const usr of usrs) appendTo(listedSymbols, memberKey(member, path), { member, platform, usr });
    }
    const factSymbols = new Map<string, StartSymbol[]>();
    for (const [member, { documents }] of this.members) {
      for (const document of documents) {
        if (document.platform === 'sql' || document.platform === 'openapi') continue;
        for (const fact of document.facts) {
          const usr = fact.symbol?.usr;
          const path = fact.location?.path;
          if (usr !== undefined && path !== undefined) appendTo(factSymbols, memberKey(member, path), { member, platform: document.platform, usr });
        }
      }
    }
    const uses = new Map<string, UseRecord[]>();
    for (const use of this.uses) {
      const path = use.fact.location?.path;
      if (path !== undefined) appendTo(uses, memberKey(use.member, path), use);
    }
    this.files = { analysisSymbols, listedSymbols, factSymbols, uses };
    return this.files;
  }

  /**
   * 시작 심볼들에서 역방향 순회로 route 핸들러를 찾고 그 route의 클라이언트 hop을 만든다.
   * 핸들러·표시된 비HTTP 진입점 어느 쪽에도 닿지 못한 시작점은 `non-http-entry`로 남긴다. 시작 심볼의 member 안에서만 찾는다.
   */
  private reverseRoutes(selector: TraceSelector, starts: readonly StartSymbol[]): Pick<TraceChain, 'routes' | 'handlers' | 'entryPoints'> {
    const handlers = new Map<string, MutableHandler>();
    const routes = new Map<string, TraceRouteKey>();
    const entryPoints = new Map<string, MutableEntryPoint>();
    for (const start of starts) {
      const reach = new Map<string, TraceReach>([[start.usr, selfReach(start.usr)]]);
      let found = false;
      for (const { analysis, rootIndex, rows } of this.rootedRows(selector, start.member, 'reverse', start.platform, start.usr)) {
        found = this.addEntryPoint(entryPoints, start, analysis.graph.roots[rootIndex]!.symbol!, selfReach(start.usr)) || found;
        for (const row of rows) {
          const via = reachOf(start.usr, analysis, row);
          keepNearest(reach, row.symbol.usr, via);
          found = this.addEntryPoint(entryPoints, start, row.symbol, via) || found;
        }
      }
      for (const [usr, via] of [...reach.entries()].sort(([left], [right]) => compareStrings(left, right))) {
        const handlerKey = memberSymbolKey(start.member, start.platform, usr);
        for (const { scope, fact } of this.declsByHandler.get(handlerKey) ?? []) {
          found = true;
          const key = routeKey(scope.scope.scope, fact.declaration.method, fact.declaration.template);
          routes.set(JSON.stringify([key.scope, key.template, key.method]), key);
          this.addHandler(handlers, start.member, start.platform, usr, fact.endpoint.symbol?.qualifiedName, key, via);
        }
        // link 없는 자기 route의 핸들러에 닿았으면 비 http 진입점이 아니다 — route 단위로 link 공백을 밝힌다.
        for (const fact of this.unlinkedByHandler.get(handlerKey) ?? []) {
          found = true;
          this.gap({ code: 'route-decl-unlinked', selector, ...this.memberField(start.member),
            symbol: { platform: start.platform, usr },
            detail: `The handler of ${fact.declaration.method} ${fact.declaration.template} is reached from this selection, `
              + 'but no workspace link names this member as the server of that route, so the route and its callers are '
              + 'not in this chain.' });
        }
      }
      if (!found) {
        this.gap({ code: 'non-http-entry', selector, ...this.memberField(start.member), symbol: { platform: start.platform, usr: start.usr },
          detail: 'No route-decl handler was reached from this symbol; it may be reached only from non-http entry points '
            + '(scheduled jobs, queues, CLIs) or the reverse traversal is incomplete.' });
      }
    }
    this.chainRoutes = new Set([...routes.values()].map((key) =>
      upstreamKey(this.scopes.find((candidate) => candidate.scope.scope === key.scope)!.server, key.scope, key.method, key.template)));
    this.upstreamRows = MAX_TRACE_UPSTREAM_ROWS;
    const hops = [...routes.values()].sort(compareRouteKeys).flatMap((key) => {
      const linked = this.scopes.find((candidate) => candidate.scope.scope === key.scope)!;
      return [this.routeHop(selector, linked, key.method, key.template)!.hop];
    });
    return { routes: hops, handlers: finishHandlers(handlers),
      ...(entryPoints.size === 0 ? {} : { entryPoints: finishEntryPoints(entryPoints) }) };
  }

  /**
   * 같은 member·platform·usr의 진입점 관찰을 합치고 시작점별 가장 강한 도달 근거를 보존한다. 체인이 끝날 때
   * {@link finishEntryPoints}가 한 번 정렬한다 — 관찰마다 목록을 다시 만들어 정렬하면 시작점 수에 대해 이차다.
   */
  private addEntryPoint(target: Map<string, MutableEntryPoint>, start: StartSymbol, symbol: TraversalSymbol,
    via: TraceReach): boolean {
    const entries = symbol.entries?.filter((entry) => entry !== 'route-handler') ?? [];
    if (entries.length === 0) return false;
    const key = memberSymbolKey(start.member, start.platform, symbol.usr);
    const observed = {
      ...(symbol.qualifiedName === undefined ? {} : { qualifiedName: symbol.qualifiedName }),
      ...(symbol.location === undefined ? {} : { location: symbol.location }),
    };
    const observedKey = canonicalJsonKey(observed);
    const current = target.get(key);
    if (current === undefined) {
      target.set(key, { platform: start.platform, usr: symbol.usr, member: this.memberField(start.member), metadata: observed,
        metadataKey: observedKey, entries: new Set(entries), reachedFrom: new Map([[via.from, via]]) });
      return true;
    }
    // 다른 분석이 같은 id의 부가 정보를 달리 신고해도 입력 순서에 기대지 않는다. freshness 공백은 별도로 유지한다.
    if (compareStrings(observedKey, current.metadataKey) < 0) {
      current.metadata = observed;
      current.metadataKey = observedKey;
    }
    for (const entry of entries) current.entries.add(entry);
    keepNearest(current.reachedFrom, via.from, via);
    return true;
  }

  /**
   * 한 scope에서 route 키 하나의 선언 측 증거와 클라이언트 hop을 만든다.
   * 선언 측 사실이 없으면 undefined다. 테스트 소스 사실은 기본으로 뺀다.
   */
  private routeHop(selector: TraceSelector, linked: TraceLinkedScope, method: RouteMethod, template: string,
    upstream: UpstreamContext = { level: 1, ancestors: this.chainRoutes }):
    { hop: TraceRouteHop; declFacts: RouteDeclarationFact[] } | undefined {
    const { scope } = linked;
    const key = routeKey(scope.scope, method, template);
    const index = this.routeIndex(linked);
    const { decls: declAll, contracts: contractAll } = index.facts.get(routeFactsKey(method, template)) ?? { decls: [], contracts: [] };
    if (declAll.length === 0 && contractAll.length === 0) return undefined;
    const declFacts = declAll.filter(({ testSource }) => !testSource);
    let testSources = declAll.length - declFacts.length;
    const declIds = new Set(declFacts.map(({ declaration }) => declaration.id));
    const contractIds = new Set(contractAll.map(({ declaration }) => declaration.id));
    // 이 route의 선언·계약을 matched·ambiguous 대상으로 가리키는 호출만 원래 순서로 본다. 나머지 호출은 아래 판정에서
    // matched도 ambiguous도 아니라 건너뛰므로 결과가 같다.
    const targeted = new Set<number>();
    for (const id of declIds) for (const callIndex of index.callsByTarget.decl.get(id) ?? []) targeted.add(callIndex);
    for (const id of contractIds) for (const callIndex of index.callsByTarget.contract.get(id) ?? []) targeted.add(callIndex);
    const calls: TraceCallHop[] = [];
    for (const call of [...targeted].sort((left, right) => left - right).map((callIndex) => scope.calls[callIndex]!)) {
      const matched = (['decl', 'contract'] as const).flatMap((side) => {
        const outcome = call[side];
        return outcome?.status === 'matched' &&
          outcome.targets.some(({ id }) => (side === 'decl' ? declIds : contractIds).has(id))
          ? [{ side, quality: outcome.quality }] : [];
      })[0];
      const ambiguous = (['decl', 'contract'] as const).some((side) => {
        const outcome = call[side];
        return outcome?.status === 'ambiguous' &&
          outcome.targets.some(({ id }) => (side === 'decl' ? declIds : contractIds).has(id));
      });
      if (matched === undefined) {
        if (ambiguous && !call.testSource) {
          this.gap({ code: 'ambiguous-route-call', selector, route: key, evidence: this.endpoint(linked.client, call.endpoint),
            detail: 'This attributed call is ambiguous between this route and another declaration; it is not followed.' });
        }
        continue;
      }
      if (call.testSource) {
        testSources += 1;
        continue;
      }
      calls.push({
        call: this.endpoint(linked.client, call.endpoint), side: matched.side, quality: matched.quality,
        ...this.callImpact(selector, key, linked.client, call.endpoint, upstream),
      });
    }
    this.routeScopeGaps(selector, key, linked, testSources);
    return {
      hop: {
        ...key,
        declarations: declFacts.map(({ endpoint }) => this.endpoint(linked.server, endpoint)).sort(compareEndpoints),
        contracts: contractAll.map(({ endpoint }) => this.endpoint(linked.contract, endpoint)).sort(compareEndpoints),
        calls: calls.sort((left, right) => compareEndpoints(left.call, right.call) || compareStrings(left.side, right.side)),
      },
      declFacts,
    };
  }

  /**
   * scope 하나의 route hop 색인이다. 그 scope의 첫 route hop 때 선언 측 사실과 호출을 한 번씩만 훑어 만든다 — route
   * 선택·역방향으로 닿은 route·따라간 upstream route마다 scope 전체를 다시 훑지 않게 한다.
   */
  private routeIndex(linked: TraceLinkedScope): ScopeRouteIndex {
    const cached = this.routeIndexes.get(linked);
    if (cached !== undefined) return cached;
    const facts = new Map<string, RouteKeyFacts>();
    const entry = ({ declaration }: RouteDeclarationFact): RouteKeyFacts => {
      const key = routeFactsKey(declaration.method, declaration.template);
      let found = facts.get(key);
      if (found === undefined) {
        found = { decls: [], contracts: [] };
        facts.set(key, found);
      }
      return found;
    };
    for (const fact of linked.scope.decls) entry(fact).decls.push(fact);
    for (const fact of linked.scope.contracts) entry(fact).contracts.push(fact);
    const callsByTarget = { decl: new Map<number, number[]>(), contract: new Map<number, number[]>() };
    linked.scope.calls.forEach((call, callIndex) => {
      for (const side of ['decl', 'contract'] as const) {
        const outcome = call[side];
        if (outcome?.status !== 'matched' && outcome?.status !== 'ambiguous') continue;
        for (const { id } of outcome.targets) appendTo(callsByTarget[side], id, callIndex);
      }
    });
    const index = { facts, callsByTarget };
    this.routeIndexes.set(linked, index);
    return index;
  }

  /** route hop 하나에 딸린 scope 수준 공백(테스트 소스, 호출 측 미스캔, 미귀속·동적 호출)이다. */
  private routeScopeGaps(selector: TraceSelector, key: TraceRouteKey, { scope }: TraceLinkedScope, testSources: number): void {
    if (testSources > 0) {
      this.gap({ code: 'test-source-omitted', selector, route: key,
        detail: `${testSources} test-source route fact(s) matching this route are excluded from the chain.` });
    }
    if (scope.clientDocuments === 0) {
      this.gap({ code: 'http-clients-unscanned', selector, route: key,
        detail: 'No client-role http document can reach this scope, so callers of this route were not scanned.' });
    }
    if (scope.unboundCalls > 0) {
      this.gap({ code: 'unattributed-calls-omitted', selector, route: key,
        detail: `${scope.unboundCalls} route call(s) could not be attributed to a declaration side and may call this `
          + 'scope; their paths and hosts are not reported.' });
    }
    if (scope.dynamicCalls > 0) {
      this.gap({ code: 'dynamic-route-calls', selector, route: key,
        detail: `${scope.dynamicCalls} attributed route call(s) in this scope have a non-literal template and were not matched.` });
    }
  }

  /**
   * 호출을 감싼 심볼의 클라이언트 역방향 영향이다. client member의 분석만 쓴다. 호출 member가 library provider면
   * consumer 앱마다 이어 간 영향(`consumers`)을 더한다.
   */
  private callImpact(selector: TraceSelector, route: TraceRouteKey, member: string, endpoint: BridgeEndpoint,
    upstream: UpstreamContext): Pick<TraceCallHop, 'affected' | 'consumers'> {
    const usr = endpoint.symbol?.usr;
    // 따라간 upstream 단계의 호출 hop만 행 상한을 쓴다(선택한 route의 호출 hop은 v1처럼 모두 싣는다). 이 hop의 행을 upstream
    // route를 따라가기 전에 빼야 그 아래 단계를 따라갈지 판정할 때 이 hop까지 실은 행이 반영된다.
    const spend = (rows: number): void => {
      if (upstream.level > 1) this.upstreamRows -= rows;
    };
    if (usr === undefined) {
      spend(1);
      this.gap({ code: 'call-without-symbol', selector, route, evidence: this.endpoint(member, endpoint),
        detail: 'The route call carries no symbol.usr, so affected client code cannot be followed.' });
      return { affected: [] };
    }
    const affected = affectedRows(this.rootedRows(selector, member, 'reverse', endpoint.platform, usr));
    this.reserve(1 + affected.length);
    spend(1 + affected.length);
    const routes = this.upstreamRoutes(selector, member, endpoint.platform,
      [{ usr, depth: 0 }, ...affected.map((row) => ({ usr: row.usr, depth: row.depth }))], upstream);
    const hop = { affected, ...(routes.length === 0 ? {} : { upstreamRoutes: routes }) };
    const libraries = this.librariesByProvider.get(member);
    if (libraries === undefined) return hop;
    const provided = [usr, ...affected.map((row) => row.usr)];
    return { ...hop, consumers: libraries.map((library) =>
      this.libraryHop(selector, route, library, endpoint.platform, usr, provided, upstream)) };
  }

  /**
   * member 자신의 route 중 핸들러 usr가 `reached`(역방향으로 닿은 심볼과 depth, 시작 심볼은 0)에 든 것을 모은다.
   *
   * 같은 member·platform 안의 정확한 usr 일치만 쓴다(link가 server로 잇는 선언과 link 없는 자기 선언 모두). 이름·경로로
   * 추측하지 않는다. 찾은 route마다 깊이·순환·상한 규칙으로 호출자를 따라가거나, 따라가지 않은 이유를 gap으로 남긴다.
   */
  private upstreamRoutes(selector: TraceSelector, member: string, platform: BridgePlatform,
    reached: ReadonlyArray<{ usr: string; depth: number }>, upstream: UpstreamContext): TraceUpstreamRoute[] {
    const depths = new Map<string, number>();
    for (const { usr, depth } of reached) depths.set(usr, Math.min(depth, depths.get(usr) ?? depth));
    const found = new Map<string, MutableUpstream>();
    for (const [usr, depth] of depths) {
      const key = memberSymbolKey(member, platform, usr);
      for (const { scope, fact } of this.declsByHandler.get(key) ?? []) {
        addUpstream(found, { platform, usr, depth, fact, declaration: this.endpoint(member, fact.endpoint), scope: scope.scope.scope });
      }
      for (const fact of this.unlinkedByHandler.get(key) ?? []) {
        addUpstream(found, { platform, usr, depth, fact, declaration: this.endpoint(member, fact.endpoint) });
      }
    }
    return valuesSortedByKey(found).map((entry) =>
      this.followUpstream(selector, member, finishUpstream(entry, this.memberField(member)), upstream));
  }

  /**
   * upstream route 하나의 호출자를 scope(link)마다 따라가거나, 따라가지 않은 이유를 밝힌다.
   *
   * - link가 이 route를 server로 잇지 않으면 호출자를 알 수 없다(`route-decl-unlinked`).
   * - 조상(선택한 route, 이미 따라간 upstream route — 다른 scope의 같은 route 포함은 체인 route 규칙 그대로)에 있으면 순환이다.
   *   그 호출자는 체인 앞쪽에 이미 있으므로 따라가지 않고, 깊이를 늘렸을 때만 `upstream-route-cycle` 알림을 남긴다(기본
   *   깊이 1의 출력 바이트를 v1과 같게 둔다).
   * - 이 route의 단계가 `upstreamDepth`에 닿았거나 체인의 upstream 행 상한을 다 썼으면 `upstream-route-callers-not-followed`다.
   * - 그 밖에는 그 scope의 route hop을 한 단계 아래에서 만들어 `callers`에 싣는다(조상에 이 route를 더한다).
   */
  private followUpstream(selector: TraceSelector, member: string, upstream: TraceUpstreamRoute,
    context: UpstreamContext): TraceUpstreamRoute {
    const { method, template, handler } = upstream;
    const symbol = { platform: handler.platform, usr: handler.usr };
    if (upstream.scopes.length === 0) {
      this.gap({ code: 'route-decl-unlinked', selector, ...this.memberField(member), symbol,
        detail: `The handler of ${method} ${template} is reached upstream of a traced route call, but no workspace link names `
          + 'this member as the server of that route, so its callers were not followed.' });
      return upstream;
    }
    const callers: TraceUpstreamCallers[] = [];
    for (const scope of upstream.scopes) {
      const key = upstreamKey(member, scope, method, template);
      const route = routeKey(scope, method, template);
      if (context.ancestors.has(key)) {
        if (this.upstreamDepth > 1) {
          this.gap({ code: 'upstream-route-cycle', selector, route, ...this.memberField(member), symbol,
            detail: 'This upstream route is already in the chain (selected or followed at a shallower hop), so its callers '
              + 'are not followed again.' });
        }
        continue;
      }
      if (context.level >= this.upstreamDepth || this.upstreamRows <= 0) {
        this.gap({ code: 'upstream-route-callers-not-followed', selector, route, ...this.memberField(member), symbol,
          detail: this.notFollowedDetail(context.level) });
        continue;
      }
      const linked = this.scopes.find((candidate) => candidate.scope.scope === scope)!;
      const hop = this.routeHop(selector, linked, method, template,
        { level: context.level + 1, ancestors: new Set([...context.ancestors, key]) });
      callers.push({ scope, calls: hop?.hop.calls ?? [] });
    }
    return callers.length === 0 ? upstream : { ...upstream, callers };
  }

  /**
   * `upstream-route-callers-not-followed`의 문구다. 기본 깊이 1은 v1 문구 그대로 두고, 깊이를 늘렸으면 깊이·상한 중 무엇에
   * 멈췄는지 밝힌다.
   */
  private notFollowedDetail(level: number): string {
    if (this.upstreamDepth === 1) {
      return 'This route of the calling member is reached upstream of a traced route call; trace follows one upstream '
        + 'hop, so the callers of this route were not followed (select this route to continue the chain).';
    }
    if (level >= this.upstreamDepth) {
      return `This route of the calling member is reached ${level} upstream hop(s) above the traced route; trace follows `
        + `${this.upstreamDepth} upstream hops (upstreamDepth), so its callers were not followed (raise upstreamDepth or `
        + 'select this route to continue the chain).';
    }
    return `The upstream caller row cap (${MAX_TRACE_UPSTREAM_ROWS} per chain) was reached, so the callers of this route `
      + 'were not followed (select this route to continue the chain).';
  }

  /**
   * library provider의 SDK 심볼에서 consumer 앱의 역방향 분석으로 이어 간다.
   *
   * id는 library 선언대로만 옮긴다(`shared`: 같은 문자열, `symbol-map`: 표에 있는 것만). consumer 분석이 그 id를 root로
   * 받아 심볼로 찾은 경우만 잇는다. root로 받지 않은 id는 앱이 그 SDK 심볼을 부르는지 모르는 곳이라
   * `library-continuation-unrooted` gap이다. 생산자가 앱 그래프에서 찾지 못한 id(root-not-found)는 생산자가 밝힌
   * "그 노드 없음"이라 개수만 싣는다.
   */
  private libraryHop(selector: TraceSelector, route: TraceRouteKey, library: TraceLibrary, platform: BridgePlatform,
    callUsr: string, provided: readonly string[], upstream: UpstreamContext): TraceLibraryHop {
    const translate = libraryTranslation(library);
    const entries: Array<{ provider: string; consumer: string }> = [];
    const unrooted: string[] = [];
    let notInConsumerGraph = 0;
    let notPublic = 0;
    for (const provider of [...new Set(provided)].sort(compareStrings)) {
      const consumer = translate(provider);
      if (consumer === undefined) {
        notPublic += 1;
        continue;
      }
      const key = JSON.stringify([library.consumer, 'reverse', platform, consumer]);
      if (this.roots.has(key)) entries.push({ provider, consumer });
      else if (this.missingRoots.has(key)) notInConsumerGraph += 1;
      else unrooted.push(consumer);
    }
    if (unrooted.length > 0) {
      this.gap({ code: 'library-continuation-unrooted', selector, route, library: library.name, member: library.consumer,
        symbol: { platform, usr: callUsr },
        detail: `${unrooted.length} library symbol id(s) affected by this call are not roots of any reverse ${platform} `
          + `analysis of the consumer, so app code that may call them was not followed (e.g. ${examples(unrooted)}).` });
    }
    const hits = entries.flatMap(({ consumer }) => this.rootedRows(selector, library.consumer, 'reverse', platform, consumer));
    const declaresApi = library.ids === 'symbol-map' || library.publicSymbols !== undefined;
    const affected = affectedRows(hits);
    this.reserve(affected.length + entries.length);
    // consumer root는 SDK 심볼 id(앱 코드가 아니다)라 도달 행만 본다.
    const routes = this.upstreamRoutes(selector, library.consumer, platform,
      affected.map((row) => ({ usr: row.usr, depth: row.depth })), upstream);
    return { library: library.name, member: library.consumer, ids: library.ids, entries, notInConsumerGraph,
      ...(declaresApi ? { notPublic } : {}), affected, ...(routes.length === 0 ? {} : { upstreamRoutes: routes }) };
  }

  /**
   * surface member가 선언한 route의 공백이다. 핸들러·정방향 도달·DB hop은 게시되지 않으므로 체인은 route 선언에서
   * 멈춘다. 게시자가 핸들러 usr를 공개했으면 `symbol`에 싣는다(그 조직이 자기 trace로 이어 갈 수 있게).
   */
  private surfaceGap(selector: TraceSelector, route: TraceRouteKey, member: string, surface: ImportedHttpSurface,
    fact: RouteDeclarationFact): void {
    const usr = fact.endpoint.symbol?.usr;
    this.gap({ code: 'server-surface-opaque', selector, route, member,
      ...(usr === undefined ? {} : { symbol: { platform: fact.endpoint.platform, usr } }),
      detail: `The server side of this route comes from the imported http surface ${surface.surface.name} at revision `
        + `${surface.surface.revision}; its handlers, forward reach and database hops are not published, so the chain `
        + 'stops at the route declaration.' });
  }

  /** 핸들러에서 정방향으로 닿은 relation-use를 모은다. 핸들러 자신의 사실도 포함한다. */
  private forwardUses(selector: TraceSelector, member: string, platform: BridgePlatform, handler: string,
    uses: Map<string, MutableUse>): void {
    const reach = new Map<string, TraceReach>([[handler, selfReach(handler)]]);
    for (const { analysis, rootIndex, rows } of this.rootedRows(selector, member, 'forward', platform, handler)) {
      for (const row of rows) keepNearest(reach, row.symbol.usr, reachOf(handler, analysis, row));
      this.completenessGap(selector, member, platform, handler, analysis, rootIndex, rows);
    }
    for (const [usr, via] of reach) {
      for (const use of this.usesBySymbol.get(memberSymbolKey(member, platform, usr)) ?? []) {
        // dynamic 사용의 원문 식은 관계 이름이 아니므로 hop으로 싣지 않고 gap 증거로만 남긴다.
        if (use.outcome !== 'dynamic') addUse(uses, use, via);
        this.useOutcomeGap(selector, use);
      }
    }
  }

  /**
   * 핸들러에서 시작한 정방향 도달이 끊겼을 수 있는지 밝힌다.
   *
   * 핸들러 자신이나 핸들러에서 닿은 정점에 생산자가 잇지 못한 호출이 있으면 그 너머의 relation-use가 빠졌을 수
   * 있다(`reach-possibly-incomplete`). 분석이 잇지 못한 호출을 아예 신고하지 않으면 0인지 모르므로 거친 변형
   * (`reach-completeness-unknown`)을 남긴다 — 어느 쪽이든 완전성을 주장하지 않는다.
   */
  private completenessGap(selector: TraceSelector, member: string, platform: BridgePlatform, handler: string,
    analysis: TraceAnalysis, rootIndex: number, rows: readonly TraversalReached[]): void {
    const { graph } = analysis;
    if (!graph.unresolvedCallsReported) {
      this.gap({ code: 'reach-completeness-unknown', selector, analysis: analysis.id,
        detail: 'This forward analysis does not report unresolved call sites, so relation uses behind unlinked calls '
          + '(dynamic dispatch, callbacks, unresolved imports) may be missing without any signal.' });
      return;
    }
    const cut = [{ usr: handler, count: graph.roots[rootIndex]!.unresolvedCalls ?? 0 },
      ...rows.map((row) => ({ usr: row.symbol.usr, count: row.unresolvedCalls ?? 0 }))].filter(({ count }) => count > 0);
    if (cut.length === 0) return;
    const total = cut.reduce((sum, { count }) => sum + count, 0);
    this.gap({ code: 'reach-possibly-incomplete', selector, analysis: analysis.id, ...this.memberField(member),
      symbol: { platform, usr: handler },
      detail: `${total} outgoing call site(s) in ${cut.length} symbol(s) reachable from this handler could not be linked `
        + `by the producer, so relation uses behind them may be missing (e.g. ${examples(cut.map(({ usr }) => usr))}).` });
  }

  /** 조인하지 못한 relation-use를 gap으로 남긴다. */
  private useOutcomeGap(selector: TraceSelector, use: UseRecord): void {
    const gap = {
      resolved: undefined,
      missing: ['relation-use-without-decl', 'The relation use has no matching relation-decl, so no schema vertex can be followed.'],
      ambiguous: ['relation-use-ambiguous', 'The unqualified relation use matches several declarations; no schema vertex is guessed.'],
      'column-missing': ['column-use-without-decl',
        'The column use has no matching column declaration, so no column vertex can be followed.'],
      'column-ambiguous': ['column-use-without-decl',
        'The column name may be raw or percent-escaped, so it was not matched to a column declaration.'],
      dynamic: ['dynamic-relation-use', 'The relation use has a non-literal name and was not joined.'],
    }[use.outcome];
    if (gap !== undefined) this.gap({ code: gap[0]!, selector, evidence: use.endpoint, detail: gap[1]! });
  }

  /** relation-decl VertexId별 schemagraph 의존자다. 카탈로그는 member마다 따로라 (member, VertexId)로 묶는다. */
  private database(selector: TraceSelector, groups: readonly DeclGroup[]): TraceDatabaseHop[] {
    const vertices = new Map<string, { member: string; vertex: string }>();
    for (const { member, decls } of groups) {
      for (const decl of decls) {
        const usr = decl.symbol?.usr;
        if (usr === undefined) {
          this.gap({ code: 'relation-decl-without-symbol', selector, evidence: decl,
            detail: 'The relation declaration carries no symbol.usr (schemagraph VertexId), so database dependents cannot be followed.' });
        } else {
          vertices.set(memberKey(member, usr), { member, vertex: usr });
        }
      }
    }
    return [...vertices.values()]
      .sort((left, right) => compareStrings(left.member, right.member) || compareStrings(left.vertex, right.vertex))
      .map(({ member, vertex }) => {
        const dependents = affectedRows(this.rootedRows(selector, member, 'db-dependents', 'sql', vertex));
        this.reserve(1 + dependents.length);
        return { vertex, ...this.memberField(member), dependents };
      });
  }

  /**
   * member·역할·플랫폼·root id로 분석을 찾아 그 root에서 닿은 정점을 돌려준다.
   * 분석이 없으면 `analysis-missing`, 잘렸거나 root 귀속이 부분적이면 해당 gap을 남긴다.
   */
  private rootedRows(selector: TraceSelector, member: string, role: TraceAnalysisRole, platform: BridgePlatform | 'sql',
    id: string): Array<{ analysis: TraceAnalysis; root: string; rootIndex: number; rows: TraversalReached[] }> {
    const key = JSON.stringify([member, role, platform, id]);
    const hits = this.roots.get(key) ?? [];
    if (hits.length === 0) this.unrootedGap(selector, member, role, platform, id, this.missingRoots.get(key) ?? []);
    return hits.map(({ analysis, rootIndex }) => {
      const { graph } = analysis;
      const reasons = traversalTruncationReasons(graph);
      if (reasons !== undefined) {
        this.gap({ code: 'analysis-truncated', selector, analysis: analysis.id,
          detail: `The producer truncated this traversal${reasons.length === 0 ? '' : ` (${reasons.join(', ')})`}; `
            + 'reached symbols may be missing.' });
      }
      // 잘린 목록은 가장 작은 인덱스 64개를 싣는다. 마지막 인덱스보다 큰 root만 빠졌을 수 있다 — 어느 잘린 목록에서든
      // 빠졌는지는 마지막 인덱스의 최솟값과 한 번 비교하는 것과 같다.
      if (graph.rootsTruncated && rootIndex > this.cappedRootIndex.get(analysis)!) {
        this.gap({ code: 'analysis-truncated', selector, analysis: analysis.id,
          detail: 'Root attribution was capped at 64 roots per symbol; some symbols reached from this root may be missing.' });
      }
      if (graph.rootProvenance === 'witness') {
        this.gap({ code: 'roots-provenance-partial', selector, analysis: analysis.id,
          detail: 'This multi-root analysis records only one witness root per symbol; symbols also reached from this root '
            + 'through another root may be missing. Emit language-traversal v1 to preserve every root.' });
      }
      return { analysis, root: id, rootIndex, rows: this.rowsByRoot.get(analysis)!.get(rootIndex) ?? [] };
    });
  }

  /**
   * hop이 따라갈 root를 가진 분석이 없을 때의 공백이다. 분석이 그 id를 root로 받았지만 생산자가 그래프에서 찾지 못했다고
   * 신고했으면(root-not-found, `symbol` 없는 root) 분석마다 `analysis-root-not-found`, 아무 분석도 받지 않았으면
   * `analysis-missing`이다.
   */
  private unrootedGap(selector: TraceSelector, member: string, role: TraceAnalysisRole, platform: BridgePlatform | 'sql',
    id: string, reporters: readonly string[]): void {
    const symbol = { platform, usr: id };
    if (reporters.length === 0) {
      this.gap({ code: 'analysis-missing', selector, ...this.memberField(member), symbol,
        detail: `No ${role} analysis is rooted at this ${platform} id${this.workspace ? ' in this member' : ''}, `
          + 'so this hop cannot be followed.' });
      return;
    }
    for (const analysis of reporters) {
      this.gap({ code: 'analysis-root-not-found', selector, analysis, ...this.memberField(member), symbol,
        detail: `This ${role} analysis was given this id as a root, but the producer reported it as not found in its graph `
          + '(root-not-found), so this hop cannot be followed; regenerate the analysis or its graph at the traced revision.' });
    }
  }

  /**
   * 분석 revision이 기준과 다르면 stale gap을 남긴다. 기준은 단일 project면 context revision(없으면 분석끼리),
   * workspace면 member revision이다 — 저장소가 다르면 revision도 다르므로 member 사이에서는 비교하지 않는다.
   */
  private addRevisionGaps(): void {
    const { context, analyses } = this.input;
    if (context.workspace === undefined) {
      this.revisionGroupGaps({ member: '', analyses, ...(context.revision === undefined ? {} : { expected: context.revision }) });
      return;
    }
    for (const { name, revision, catalog, surface } of context.workspace.members) {
      if (surface !== undefined || revision === undefined) continue;
      const graphSha = catalog?.graphSha;
      this.revisionGroupGaps({ member: name, expected: revision, analyses: analyses.filter((analysis) => analysis.member === name),
        ...(graphSha === undefined ? {} : { graphSha }) });
    }
  }

  /**
   * revision 비교 단위(단일 project 전체 또는 member 하나)의 stale·unknown gap이다.
   * member 카탈로그가 `graphSha`를 선언하면 그 member의 sql 분석은 소스 revision 대신 graphRevision을 그 값과 비교한다.
   */
  private revisionGroupGaps(group: RevisionGroup): void {
    const { member, expected, graphSha, analyses } = group;
    const bySource = analyses.filter((analysis) => graphSha === undefined || analysis.platform !== 'sql');
    const revisions = new Set(bySource.flatMap(({ revision }) => revision === undefined ? [] : [revision]));
    const subject = this.workspace ? 'The workspace member' : 'The trace context';
    for (const { id, revision, revisionAttested } of bySource) {
      if (revisionAttested === true && (expected === undefined || revision === expected)) {
        // 옛 형식 artifact는 revision을 싣지 않는다. context의 증언(CLI가 sha256을 대조한 파일)은 생산자 신고가 아니므로
        // 보수적으로 unknown으로 남긴다. 증언이 기준과 다르면 아래에서 stale이다.
        this.gap({ code: 'analysis-revision-unknown', analysis: id, ...this.memberField(member),
          detail: 'This analysis carries no revision of its own; its revision is only attested by the trace context '
            + '(precomputed artifact whose sha256 the CLI verified), so its freshness is not producer-reported.' });
      } else if (expected !== undefined && revision === undefined) {
        this.gap({ code: 'analysis-revision-unknown', analysis: id, ...this.memberField(member),
          detail: `${subject} declares a revision but this analysis carries none, so its freshness is unverified.` });
      } else if (expected === undefined && revision === undefined && revisions.size > 0) {
        this.gap({ code: 'analysis-revision-unknown', analysis: id,
          detail: 'Other analyses carry a revision but this one has none, so they cannot be checked against each other.' });
      } else if (revision !== undefined && (expected === undefined ? revisions.size > 1 : revision !== expected)) {
        this.gap({ code: 'stale-analysis', analysis: id, ...this.memberField(member),
          detail: (this.workspace ? 'This analysis revision differs from its workspace member revision.'
            : 'This analysis revision differs from the trace context revision or from other analyses.')
            + (revisionAttested === true ? ' The revision is attested by the trace context (precomputed artifact).' : '') });
      }
    }
    if (graphSha !== undefined) this.catalogGaps(member, graphSha, analyses.filter(({ platform }) => platform === 'sql'));
    for (const platform of new Set(analyses.map(({ platform: value }) => value))) {
      const same = analyses.filter((analysis) => analysis.platform === platform && analysis.graph.graphRevision !== undefined);
      if (new Set(same.map(({ graph }) => graph.graphRevision)).size <= 1) continue;
      for (const { id } of same) {
        this.gap({ code: 'stale-analysis', analysis: id, ...this.memberField(member),
          detail: 'Analyses of this platform were computed from different graph revisions.' });
      }
    }
  }

  /** member 카탈로그 `graphSha`와 sql 분석 graphRevision을 대조한다. */
  private catalogGaps(member: string, graphSha: string, analyses: readonly TraceAnalysis[]): void {
    for (const { id, graph } of analyses) {
      if (graph.graphRevision === undefined) {
        this.gap({ code: 'analysis-revision-unknown', analysis: id, member,
          detail: 'The member catalog declares a graphSha but this sql analysis carries no graphRevision, so it may '
            + 'describe another catalog.' });
      } else if (graph.graphRevision !== graphSha) {
        this.gap({ code: 'stale-analysis', analysis: id, member,
          detail: 'This sql analysis graphRevision differs from the member catalog graphSha.' });
      }
    }
  }

  /** 입력에 없는 측(http 선언·persistence 문서), usr 없는 사용, link에 속하지 않은 http 문서를 전역 gap으로 남긴다. */
  private addCoverageGaps(): void {
    const selection = this.input.context.selection;
    if (!('symbols' in selection)) {
      for (const member of this.persistenceMembers()) {
        const hasCaller = member.documents.some(({ target, platform }) => target === 'persistence' && platform !== 'sql');
        const hasSql = member.documents.some(({ platform, target }) => platform === 'sql' && target === 'persistence');
        if (hasCaller && hasSql) continue;
        this.gap({ code: 'persistence-unscanned', ...this.memberField(member.key),
          detail: `The ${this.workspace ? 'member' : 'context'} lacks a persistence caller document or a sql declaration `
            + 'document, so database hops are incomplete.' });
      }
    }
    if (!('routes' in selection) && this.scopes.every(({ scope }) => !scope.declScanned)) {
      this.gap({ code: 'http-server-unscanned',
        detail: 'No server-role http document scanned route declarations, so handlers cannot be matched to routes.' });
    }
    if ('routes' in selection) this.unsymbolizedUseGaps();
    this.unlinkedDocumentGaps();
    for (const { link, server, detail } of this.prepared.linkServiceIssues) {
      this.gap({ code: 'link-service-ambiguous', link, member: server, detail });
    }
    for (const library of this.input.context.workspace?.libraries ?? []) this.libraryAlignmentGap(library);
  }

  /**
   * library의 id가 두 저장소 사이에서 하나라도 맞는지 본다. provider가 아는 SDK id(분석의 root·도달 정점과 route-call
   * usr)를 선언대로 옮긴 것 중 consumer 역방향 분석이 심볼로 찾은 root가 하나도 없으면 `library-ids-unmatched`다 —
   * `shared` 선언이 틀렸거나(생산자마다 id 체계가 다름) consumer 분석을 SDK id로 root하지 않은 것이라, 어느 쪽이든
   * 앱 영향은 조용히 빈다.
   */
  private libraryAlignmentGap(library: TraceLibrary): void {
    const translate = libraryTranslation(library);
    const known = new Set<string>();
    for (const analysis of this.input.analyses) {
      if (analysis.member !== library.provider) continue;
      for (const { symbol } of analysis.graph.roots) if (symbol !== undefined) known.add(JSON.stringify([analysis.platform, symbol.usr]));
      for (const { symbol } of analysis.graph.reached) known.add(JSON.stringify([analysis.platform, symbol.usr]));
    }
    for (const document of this.members.get(library.provider)!.documents) {
      for (const fact of document.facts) {
        if (fact.kind === 'route-call' && fact.symbol?.usr !== undefined) known.add(JSON.stringify([document.platform, fact.symbol.usr]));
      }
    }
    const aligned = [...known].some((entry) => {
      const [platform, provider] = JSON.parse(entry) as [string, string];
      const consumer = translate(provider);
      return consumer !== undefined && this.roots.has(JSON.stringify([library.consumer, 'reverse', platform, consumer]));
    });
    if (aligned) return;
    this.gap({ code: 'library-ids-unmatched', library: library.name, member: library.consumer,
      detail: `No library symbol id known to the provider${library.ids === 'symbol-map' ? ' (through the symbolMap)'
        : library.publicSymbols === undefined ? '' : ' (among its publicSymbols)'} is a `
        + 'resolved root of a reverse analysis of the consumer (roots the producer reported as not found count as '
        + 'unresolved), so no app code can be followed from library calls. Either the ids do not line up across the two '
        + 'repositories (use ids "symbol-map"), the consumer analyses were not rooted at the library symbols, or the app '
        + 'does not reference the library at all.' });
  }

  /** route 선택에서 usr 없는 relation-use를 member·플랫폼별 개수로 남긴다. */
  private unsymbolizedUseGaps(): void {
    const counts = new Map<string, { member: string; platform: string; count: number }>();
    for (const use of this.uses) {
      if (use.usr !== undefined) continue;
      const key = memberKey(use.member, use.platform);
      const entry = counts.get(key) ?? { member: use.member, platform: use.platform, count: 0 };
      counts.set(key, { ...entry, count: entry.count + 1 });
    }
    for (const { member, platform, count } of counts.values()) {
      this.gap({ code: 'relation-use-without-symbol', ...this.memberField(member),
        detail: `${count} ${platform} relation use(s) carry no symbol.usr and cannot be attributed to any handler.` });
    }
  }

  /**
   * persistence 공백을 볼 member다. 단일 project면 그 하나, workspace면 persistence 문서가 있거나 link의 server인
   * member다 — DB를 쓰지 않는 클라이언트 member에 거짓 공백을 만들지 않기 위해서다.
   */
  private persistenceMembers(): TraceMemberInput[] {
    if (!this.workspace) return [...this.members.values()];
    const servers = new Set(this.input.context.workspace!.links.map(({ server }) => server));
    // surface member의 DB hop은 게시되지 않는다 — route마다 `server-surface-opaque`가 밝히므로 persistence 공백을 더하지 않는다.
    return [...this.members.values()].filter((member) => member.surface === undefined && (servers.has(member.key) ||
      member.documents.some(({ target }) => target === 'persistence')));
  }

  /** workspace에서 어떤 link에도 그 역할로 들지 않은 http 문서를 member·측별 개수로 밝힌다. */
  private unlinkedDocumentGaps(): void {
    for (const { member, side, count } of this.prepared.unlinkedDocuments) {
      this.gap({ code: 'http-member-unlinked', member,
        detail: side === 'client'
          ? `${count} client-role http document(s) of this member are not the client side of any workspace link, so their `
            + 'calls are not matched to any server.'
          : `${count} server-role http document(s) of this member are not joined by any workspace link (as server `
            + 'declarations or listed contract documents), so their routes are not matched to callers or handler chains.' });
    }
  }

  /** member의 persistence 문서 relation-use를 조인 해석과 함께 색인한다. 매칭 규칙은 조인 해석기를 재사용한다. */
  private indexRelations(member: TraceMemberInput): void {
    const matches = createPersistenceMatches(member.joined);
    const byKey = new Map(matches.map((match) => [relationDeclKey(match.key.relation, match.key.column), match]));
    for (const match of matches) {
      if (match.key.column === undefined) {
        this.relationDecls.set(memberKey(member.key, relationDeclKey(match.key.relation)),
          match.decls.map((decl) => this.endpoint(member.key, decl)));
      }
    }
    for (const unused of member.joined.relationDeclsWithoutUses) {
      this.relationDecls.set(memberKey(member.key, relationDeclKey(unused.channel)),
        unused.decls.map((decl) => this.endpoint(member.key, decl)));
    }
    for (const document of member.documents) {
      if (document.target !== 'persistence' || document.platform === 'sql') continue;
      for (const fact of document.facts) {
        if (fact.kind === 'relation-use' && fact.channel !== null) this.indexUse(member, document, fact, byKey);
      }
    }
  }

  /** relation-use 사실 하나를 색인한다. dynamic 원문 식은 관계 이름이 아니므로 해석하지 않는다(조인과 같다). */
  private indexUse(member: TraceMemberInput, document: BridgeFactsDocument, fact: BridgeFact,
    byKey: ReadonlyMap<string, PersistenceMatch>): void {
    const endpoint = this.endpoint(member.key, { platform: document.platform,
      ...(fact.location === undefined ? {} : { location: fact.location }),
      ...(fact.symbol === undefined ? {} : { symbol: fact.symbol }) });
    const resolution = fact.dynamic ? undefined : member.resolver.resolveUse(fact.channel!);
    const ambiguousColumn = fact.method !== undefined && isAmbiguousColumnName(document.platform, fact.method);
    const match = resolution?.status === 'resolved' && !ambiguousColumn ? byKey.get(member.resolver.useKey(fact.channel!, fact.method)) : undefined;
    const outcome = resolution === undefined ? 'dynamic'
      : resolution.status !== 'resolved' ? resolution.status : match !== undefined ? 'resolved'
        : ambiguousColumn ? 'column-ambiguous' : 'column-missing';
    const record: UseRecord = { member: member.key, platform: document.platform, fact, endpoint,
      ...(fact.symbol?.usr === undefined ? {} : { usr: fact.symbol.usr }),
      ...(match === undefined ? {} : { match }),
      decls: (match?.decls ?? []).map((decl) => this.endpoint(member.key, decl)), outcome,
      ...(resolution?.status === 'ambiguous' ? { candidates: resolution.candidates } : {}) };
    this.uses.push(record);
    if (record.usr !== undefined) appendTo(this.usesBySymbol, memberSymbolKey(record.member, record.platform, record.usr), record);
  }

  /** route-decl 핸들러 (server member, usr)별 선언 사실 색인이다. 테스트 소스 decl은 역방향 체인에서 뺀다. */
  private indexHandlers(): void {
    for (const linked of this.scopes) {
      if (this.surfaces.has(linked.server)) continue;
      for (const fact of linked.scope.decls) {
        const usr = fact.endpoint.symbol?.usr;
        if (usr === undefined || fact.testSource) continue;
        appendTo(this.declsByHandler, memberSymbolKey(linked.server, fact.endpoint.platform, usr), { scope: linked, fact });
      }
    }
  }

  /** 분석의 (member, 역할, 플랫폼, root id) 색인과 root별 도달 정점 목록을 만든다. */
  private indexAnalyses(): void {
    for (const analysis of [...this.input.analyses].sort((left, right) => compareStrings(left.id, right.id))) {
      const byRoot = new Map<number, TraversalReached[]>();
      let capped = Infinity;
      for (const row of analysis.graph.reached) {
        const { roots } = row;
        for (const index of roots) appendTo(byRoot, index, row);
        if (roots.length === MAX_ROOTS_PER_REACHED) capped = Math.min(capped, roots[roots.length - 1]!);
      }
      this.rowsByRoot.set(analysis, byRoot);
      this.cappedRootIndex.set(analysis, capped);
      analysis.graph.roots.forEach(({ id, symbol }, rootIndex) => {
        const key = JSON.stringify([analysis.member ?? '', analysis.role, analysis.platform, id]);
        // 심볼이 아닌 root(파일 선택, 생산자가 해석하지 못한 요청)는 생산자 id 조인 대상이 아니다. library 연속만 "생산자가
        // 그 노드를 찾지 못했다"는 신고로 따로 기억한다.
        if (symbol === undefined) {
          appendTo(this.missingRoots, key, analysis.id);
          return;
        }
        appendTo(this.roots, key, { analysis, rootIndex });
      });
    }
  }

  /**
   * 핸들러 hop을 합친다. route 키와 도달 근거는 중복 없이 모으고, qualifiedName은 처음 알려진 값을 지킨다. 체인이 끝날
   * 때 {@link finishHandlers}가 한 번 정렬한다 — 합칠 때마다 목록을 다시 만들어 정렬하면 시작점 수에 대해 이차다.
   */
  private addHandler(handlers: Map<string, MutableHandler>, member: string, platform: BridgePlatform, usr: string,
    qualifiedName: string | undefined, route: TraceRouteKey, reach: TraceReach | undefined): void {
    const key = memberSymbolKey(member, platform, usr);
    let entry = handlers.get(key);
    if (entry === undefined) {
      entry = { platform, usr, member: this.memberField(member), qualifiedName, routes: new Map(), reachedFrom: new Map() };
      handlers.set(key, entry);
    }
    entry.qualifiedName ??= qualifiedName;
    entry.routes.set(JSON.stringify(route), route);
    if (reach !== undefined) keepNearest(entry.reachedFrom, reach.from, reach);
  }

  /** 조인 끝점을 출력 끝점으로 바꾼다. workspace면 member를 붙인다. */
  private endpoint(member: string, endpoint: BridgeEndpoint | PairEndpoint): TraceEndpoint {
    return { ...toPairEndpoint(endpoint), ...this.memberField(member) };
  }

  /** workspace면 `{member}`, 단일 project면 빈 객체다 — 단일 project 출력 바이트를 그대로 둔다. */
  private memberField(member: string): { member?: string } {
    return this.workspace ? { member } : {};
  }

  /** gap을 신원(직렬화)으로 중복 없이 담는다. 알림 등급 코드는 `notices`에 담는다. */
  private gap(gap: TraceGap): void {
    const cleaned = Object.fromEntries(Object.entries(gap).filter(([, value]) => value !== undefined)) as unknown as TraceGap;
    const key = canonicalJsonKey(cleaned);
    const target = TRACE_NOTICE_CODES.has(gap.code) ? this.notices : this.gaps;
    if (!target.has(key)) this.bump(1);
    target.set(key, cleaned);
  }

  /** 체인이 싣는 항목 수를 세고 상한을 넘으면 실패한다. 조립 중에 미리 센 영향 행은 여기서 다시 세므로 되돌린다. */
  private count(chain: TraceChain): TraceChain {
    this.pendingItems = 0;
    this.witnessGaps(chain);
    this.candidateGaps(chain);
    const affected = (rows: readonly { affected: readonly unknown[] }[]) => rows.reduce((sum, row) => sum + row.affected.length, 0);
    // 따라간 upstream 호출 hop도 선택한 route의 호출 hop과 같은 식으로 센다(깊이 1이면 이전과 같은 수).
    const callItems = (call: TraceCallHop): number => 1 + call.affected.length +
      affected(call.consumers ?? []) + (call.consumers ?? []).reduce((count, hop) => count + hop.entries.length, 0) +
      upstreamRows(call).reduce((count, upstream) => count + 1 + upstream.declarations.length + (upstream.callers?.length ?? 0), 0);
    this.bump(chain.routes.reduce((sum, route) => sum + 1 + route.declarations.length + route.contracts.length +
      allCallHops(route.calls).reduce((total, call) => total + callItems(call), 0), 0) +
      chain.handlers.length + chain.relationUses.length +
      (chain.entryPoints ?? []).reduce((sum, entry) => sum + 1 + entry.reachedFrom.length, 0) +
      chain.database.reduce((sum, hop) => sum + 1 + hop.dependents.length, 0));
    return chain;
  }

  /** 목격 경로가 부분적인 정점마다 gap을 남긴다. 경로를 지어내지 않았다는 표시다. */
  private witnessGaps(chain: TraceChain): void {
    const partial = (analysis: string | undefined, member: string | undefined, platform: string, usr: string) => this.gap({
      code: 'witness-partial', selector: chain.selector, ...(analysis === undefined ? {} : { analysis }),
      ...optionalMember(member), symbol: { platform, usr },
      detail: 'The producer witness for this root entry leads back to the root itself (a cycle); the depth is authoritative '
        + 'but the path from the other root is unknown and not reconstructed.' });
    const affected = [...chain.routes.flatMap(({ calls }) => allCallHops(calls).flatMap(consumerAndClientRows)),
      ...chain.database.flatMap(({ dependents }) => dependents)];
    for (const row of affected) if (row.witnessPartial) partial(row.analysis, row.member, row.platform, row.usr);
    for (const handler of [...chain.handlers, ...(chain.entryPoints ?? [])]) {
      for (const reach of handler.reachedFrom) {
        if (reach.witnessPartial) partial(reach.analysis, handler.member, handler.platform, handler.usr);
      }
    }
    for (const use of chain.relationUses) {
      // 도달 근거의 경로 끝은 그 사용을 감싼 심볼의 생산자 id다. 사실의 symbol 필드에 기대지 않는다.
      for (const reach of use.reachedFrom) {
        if (reach.witnessPartial) partial(reach.analysis, use.use.member, use.use.platform, reach.path[reach.path.length - 1]!);
      }
    }
  }

  /**
   * 가능성만 있는 구현 간선(`candidate`)으로만 뒷받침되는 hop마다 gap을 남긴다. hop은 그대로 싣고 등급을 표시한다.
   * relation-use·핸들러 도달은 hop마다, 클라이언트·DB 영향 목록은 시작 심볼과 분석별로 개수와 예시를 묶는다.
   * `bound`는 품질로만 보이고 gap을 만들지 않는다.
   */
  private candidateGaps(chain: TraceChain): void {
    const { selector } = chain;
    for (const entry of chain.entryPoints ?? []) {
      for (const reach of entry.reachedFrom) {
        if (reach.evidence === 'candidate') {
          this.gap({ code: 'candidate-dispatch', selector, ...optionalAnalysis(reach.analysis), ...optionalMember(entry.member),
            symbol: { platform: entry.platform, usr: entry.usr },
            detail: 'This entry point is reached only through possible-implementation dispatch edges (candidate evidence); '
              + 'it may not actually be affected.' });
        }
      }
    }
    for (const use of chain.relationUses) {
      for (const reach of use.reachedFrom) {
        if (reach.evidence !== 'candidate') continue;
        this.gap({ code: 'candidate-dispatch', selector, ...optionalAnalysis(reach.analysis), ...optionalMember(use.use.member),
          symbol: { platform: use.use.platform, usr: reach.from }, evidence: use.use,
          detail: 'This relation use is reached from the handler only through possible-implementation dispatch edges '
            + '(candidate evidence); the handler may not actually reach it.' });
      }
    }
    for (const handler of chain.handlers) {
      for (const reach of handler.reachedFrom) {
        if (reach.evidence !== 'candidate') continue;
        this.gap({ code: 'candidate-dispatch', selector, ...optionalAnalysis(reach.analysis), ...optionalMember(handler.member),
          symbol: { platform: handler.platform, usr: handler.usr },
          detail: `This handler is reached from ${reach.from} only through possible-implementation dispatch edges `
            + '(candidate evidence); the route may not actually be affected.' });
      }
    }
    for (const route of chain.routes) {
      for (const { key, call } of routedCallHops(routeKey(route.scope, route.method, route.template), route.calls)) {
        const usr = call.call.symbol?.usr;
        if (usr === undefined) continue;
        this.candidateListGaps(call.affected, (analysis, detail) => this.gap({ code: 'candidate-dispatch', selector,
          route: key, analysis, ...optionalMember(call.call.member), symbol: { platform: call.call.platform, usr },
          evidence: call.call, detail }), 'client');
        for (const hop of call.consumers ?? []) {
          this.candidateListGaps(hop.affected, (analysis, detail) => this.gap({ code: 'candidate-dispatch', selector,
            route: key, analysis, library: hop.library, member: hop.member, symbol: { platform: call.call.platform, usr },
            evidence: call.call, detail }), 'client');
        }
      }
    }
    for (const hop of chain.database) {
      this.candidateListGaps(hop.dependents, (analysis, detail) => this.gap({ code: 'candidate-dispatch', selector,
        analysis, ...optionalMember(hop.member), symbol: { platform: 'sql', usr: hop.vertex }, detail }), 'database');
    }
  }

  /** 영향 목록의 candidate 정점을 분석별로 묶어 개수와 예시를 싣는다. */
  private candidateListGaps(rows: readonly TraceAffected[], emit: (analysis: string, detail: string) => void,
    noun: 'client' | 'database'): void {
    const byAnalysis = new Map<string, string[]>();
    for (const row of rows) if (row.evidence === 'candidate') appendTo(byAnalysis, row.analysis, row.usr);
    for (const [analysis, usrs] of [...byAnalysis.entries()].sort(([left], [right]) => compareStrings(left, right))) {
      emit(analysis, `${usrs.length} ${noun} symbol(s) are reached from this root only through possible-implementation `
        + `dispatch edges (candidate evidence) and may not actually be affected (e.g. ${examples(usrs)}).`);
    }
  }

  private bump(items: number): void {
    this.outputItems += items;
    this.checkOutputItems();
  }

  /**
   * 체인을 조립하는 중에 방금 만든 영향 행 수를 미리 센다. 상한 검사를 체인이 끝난 뒤({@link count})까지 미루면 상한을
   * 넘는 입력이 출력 크기만큼(GB 단위) 메모리를 쓰거나 힙 부족으로 죽은 뒤에야 실패한다. 미리 센 수는 최종 수의
   * 하한이라 실패 여부·문구는 그대로이고, 처음 상한을 넘긴 hop에서 시점만 당겨진다.
   */
  private reserve(items: number): void {
    this.pendingItems += items;
    this.checkOutputItems();
  }

  /** 센 항목과 조립 중에 미리 센 항목의 합이 상한을 넘으면 부분 결과 없이 실패한다. */
  private checkOutputItems(): void {
    if (this.outputItems + this.pendingItems > this.maxOutputItems) {
      throw new TraceInputError(`Trace output exceeds ${this.maxOutputItems} items; narrow the selection and retry. `
        + 'No partial trace is emitted.');
    }
  }
}

/** revision 비교 단위다. */
interface RevisionGroup {
  readonly member: string;
  readonly expected?: string;
  readonly graphSha?: string;
  readonly analyses: readonly TraceAnalysis[];
}

/** 조립 중인 relation-use hop이다. */
interface MutableUse {
  readonly record: UseRecord;
  readonly reach: Map<string, TraceReach>;
}

/** relation-use hop을 사실 신원으로 합치고 핸들러별 가장 가까운 도달만 남긴다. */
function addUse(uses: Map<string, MutableUse>, record: UseRecord, reach: TraceReach | undefined): void {
  const key = canonicalJsonKey([record.endpoint, record.fact.channel, record.fact.method ?? null]);
  const entry = uses.get(key) ?? { record, reach: new Map<string, TraceReach>() };
  if (reach !== undefined) keepNearest(entry.reach, reach.from, reach);
  uses.set(key, entry);
}

/** 조립 중인 upstream route다. 핸들러·route 키별로 선언 끝점과 link scope를 모은다. */
interface MutableUpstream {
  readonly method: RouteMethod;
  readonly template: string;
  readonly platform: BridgePlatform;
  readonly usr: string;
  readonly depth: number;
  qualifiedName: string | undefined;
  readonly declarations: Map<string, TraceEndpoint>;
  readonly scopes: Set<string>;
}

/** upstream route 후보 하나(선언 사실 하나)를 핸들러·route 키로 합친다. `scope`가 없으면 link 없는 선언이다. */
function addUpstream(found: Map<string, MutableUpstream>, item: {
  platform: BridgePlatform; usr: string; depth: number; fact: RouteDeclarationFact; declaration: TraceEndpoint; scope?: string;
}): void {
  const { method, template } = item.fact.declaration;
  const key = JSON.stringify([template, method, item.platform, item.usr]);
  const entry = found.get(key) ?? { method, template, platform: item.platform, usr: item.usr, depth: item.depth,
    qualifiedName: undefined, declarations: new Map<string, TraceEndpoint>(), scopes: new Set<string>() };
  entry.qualifiedName ??= item.fact.endpoint.symbol?.qualifiedName;
  entry.declarations.set(canonicalJsonKey(item.declaration), item.declaration);
  if (item.scope !== undefined) entry.scopes.add(item.scope);
  found.set(key, entry);
}

/** 조립한 upstream route를 결정적 순서로 확정한다. */
function finishUpstream(entry: MutableUpstream, member: { member?: string }): TraceUpstreamRoute {
  return {
    method: entry.method, template: entry.template, ...member,
    handler: { platform: entry.platform, usr: entry.usr, ...(entry.qualifiedName === undefined ? {} : { qualifiedName: entry.qualifiedName }) },
    depth: entry.depth,
    declarations: [...entry.declarations.values()].sort(compareEndpoints),
    scopes: [...entry.scopes].sort(compareStrings),
  };
}

/** 호출 hop과 그 consumer hop의 upstream route 전부다. */
function upstreamRows(call: TraceCallHop): TraceUpstreamRoute[] {
  return [...(call.upstreamRoutes ?? []), ...(call.consumers ?? []).flatMap(({ upstreamRoutes }) => upstreamRoutes ?? [])];
}

/**
 * upstream 따라가기의 문맥이다. `level`은 지금 만드는 호출 hop이 선택한 route에서 몇 번째 단계인지(선택한 route의 호출이 1),
 * `ancestors`는 이 경로에서 이미 지나온 route의 {@link upstreamKey}다(순환 판정).
 */
interface UpstreamContext {
  readonly level: number;
  readonly ancestors: ReadonlySet<string>;
}

/** upstream 조상 키다. route를 선언한 member와 route 키(scope, method, template)로 정한다. */
function upstreamKey(member: string, scope: string, method: RouteMethod, template: string): string {
  return JSON.stringify([member, scope, method, template]);
}

/** 호출 hop 목록과, 그 hop들의 upstream route가 따라간 호출 hop 전부다(깊이 우선, 출력 순서). */
function allCallHops(calls: readonly TraceCallHop[]): TraceCallHop[] {
  return calls.flatMap((call) => [call, ...allCallHops(upstreamRows(call)
    .flatMap(({ callers }) => (callers ?? []).flatMap(({ calls: nested }) => nested)))]);
}

/** 호출 hop마다 그 hop이 match된 route 키를 붙인다. 따라간 호출 hop은 upstream route의 그 scope 키다. */
function routedCallHops(key: TraceRouteKey, calls: readonly TraceCallHop[]): Array<{ key: TraceRouteKey; call: TraceCallHop }> {
  return calls.flatMap((call) => [{ key, call }, ...upstreamRows(call).flatMap((upstream) =>
    (upstream.callers ?? []).flatMap(({ scope, calls: nested }) =>
      routedCallHops(routeKey(scope, upstream.method, upstream.template), nested)))]);
}

/**
 * 순회 문서가 도달을 잘랐다고 볼 사유다. 잘리지 않았으면 undefined, 잘렸으면 사유 목록(모르면 빈 목록)이다.
 *
 * `root-not-found`는 요청 root 하나를 생산자가 찾지 못했다는 신고이지 찾은 root의 순회를 자른 것이 아니다 —
 * LANGUAGE-TRAVERSAL 계약상 그 요청은 `symbol` 없는 root로 남고 trace는 `symbol` 있는 root만 잇는다. 그래서 사유가
 * `root-not-found`뿐이고 문서에 실제로 `symbol` 없는 root가 있으면 찾은 root의 hop은 잘리지 않은 것으로 본다(못 찾은 root를
 * 따라가야 하는 hop은 `analysis-root-not-found`). 다른 사유(depth·output 등)가 함께 있으면 그 사유만 싣는다. 사유 없이
 * 잘렸거나, `symbol` 없는 root 없이 root-not-found만 신고한 문서는 계약 밖이라 보수적으로 잘린 것으로 본다.
 */
function traversalTruncationReasons(graph: TraceAnalysis['graph']): readonly string[] | undefined {
  if (!graph.truncated) return undefined;
  const reasons = graph.truncationReasons.filter((reason) => reason !== 'root-not-found');
  const rootOnly = reasons.length === 0 && graph.truncationReasons.length > 0 &&
    graph.roots.some(({ symbol }) => symbol === undefined);
  return rootOnly ? undefined : reasons.length === 0 ? graph.truncationReasons : reasons;
}

/** 조립한 relation-use hop의 선언 끝점을 member별로 돌려준다(DB hop 입력). */
function declGroups(uses: ReadonlyMap<string, MutableUse>): DeclGroup[] {
  return [...uses.values()].map(({ record }) => ({ member: record.member, decls: record.decls }));
}

/** 조립한 relation-use hop을 결정적 순서로 확정한다. */
function finishUses(uses: ReadonlyMap<string, MutableUse>): TraceRelationUseHop[] {
  return valuesSortedByKey(uses).map(({ record, reach }) => {
    const match = record.match;
    return {
      use: record.endpoint,
      relation: record.fact.channel!,
      ...(record.fact.method === undefined ? {} : { column: record.fact.method }),
      ...(match === undefined ? {} : {
        resolved: { relation: match.key.relation, ...(match.key.column === undefined ? {} : { column: match.key.column }) },
      }),
      decls: record.decls,
      reachedFrom: [...reach.values()].sort((left, right) => compareStrings(left.from, right.from)),
    };
  });
}

/** 조립 중인 핸들러 hop이다. route 키(직렬화)와 시작점별 도달 근거를 모은다. */
interface MutableHandler {
  readonly platform: BridgePlatform;
  readonly usr: string;
  /** workspace면 `{member}`, 단일 project면 빈 객체다. */
  readonly member: { member?: string };
  qualifiedName: string | undefined;
  readonly routes: Map<string, TraceRouteKey>;
  readonly reachedFrom: Map<string, TraceReach>;
}

/** 조립한 핸들러 hop을 (member, 플랫폼, usr) 순으로 확정한다. route는 route 키 순, 도달 근거는 시작점 순이다. */
function finishHandlers(handlers: ReadonlyMap<string, MutableHandler>): TraceHandlerHop[] {
  return valuesSortedByKey(handlers).map(({ platform, usr, member, qualifiedName, routes, reachedFrom }) => ({
    platform, usr, ...member,
    ...(qualifiedName === undefined ? {} : { qualifiedName }),
    routes: [...routes.values()].sort(compareRouteKeys),
    reachedFrom: [...reachedFrom.values()].sort((left, right) => compareStrings(left.from, right.from)),
  }));
}

/** 조립 중인 비HTTP 진입점 hop이다. 부가 정보는 지금까지 관찰한 것 중 정렬 JSON이 가장 작은 것이다. */
interface MutableEntryPoint {
  readonly platform: BridgePlatform;
  readonly usr: string;
  /** workspace면 `{member}`, 단일 project면 빈 객체다. */
  readonly member: { member?: string };
  metadata: Readonly<{ qualifiedName?: string; location?: TraversalLocation }>;
  /** `metadata`의 {@link canonicalJsonKey}다. 관찰마다 다시 계산하지 않으려고 둔다. */
  metadataKey: string;
  readonly entries: Set<TraversalEntryKind>;
  readonly reachedFrom: Map<string, TraceReach>;
}

/** 조립한 진입점 hop을 (member, 플랫폼, usr) 순으로 확정한다. 표식은 이름 순, 도달 근거는 시작점 순이다. */
function finishEntryPoints(entryPoints: ReadonlyMap<string, MutableEntryPoint>): TraceEntryPointHop[] {
  return valuesSortedByKey(entryPoints).map(({ platform, usr, member, metadata, entries, reachedFrom }) => ({
    platform, usr, ...member, ...metadata,
    entries: [...entries].sort(compareStrings),
    reachedFrom: [...reachedFrom.values()].sort((left, right) => compareStrings(left.from, right.from)),
  }));
}

/** 같은 정점에 여러 도달이 있으면 (depth, analysis) 최솟값 하나만 남긴다. */
function keepNearest(target: Map<string, TraceReach>, key: string, reach: TraceReach): void {
  const current = target.get(key);
  if (current === undefined || compareNearness(reach, current) < 0) target.set(key, reach);
}

/**
 * 도달 근거의 우선순위다. 더 강한 근거 등급(direct, bound, candidate, unassessed 순)이 먼저다 — 한 분석이라도
 * 더 강한 근거로 닿으면 그 hop은 약한 근거에만 기대지 않기 때문이다. 그다음 시작점 자신의 경로(`witnessRoot`
 * 없음)가 다른 root의 목격보다 앞서고, depth, 분석 id 순이다.
 */
function compareNearness(left: NearnessKey, right: NearnessKey): number {
  const indirect = (reach: NearnessKey) => Number(reach.witnessRoot !== undefined || reach.witnessPartial === true);
  return evidenceRank[left.evidence] - evidenceRank[right.evidence] || indirect(left) - indirect(right) ||
    left.depth - right.depth || compareStrings(left.analysis ?? '', right.analysis ?? '');
}

/** 근거 등급의 강한 순서다. `unassessed`는 분류되지 않았으므로 알려진 등급 뒤에 둔다. */
const evidenceRank: Readonly<Record<TraceEvidence, number>> = { direct: 0, bound: 1, candidate: 2, unassessed: 3 };

/** 도달 근거 비교에 쓰는 필드다. */
type NearnessKey = Pick<TraceReach, 'depth' | 'analysis' | 'witnessRoot' | 'witnessPartial' | 'evidence'>;

/** 체인 시작점 자신의 도달 근거다. 간선이 없으므로 depth 0, `direct`다. */
function selfReach(usr: string): TraceReach {
  return { from: usr, depth: 0, path: [usr], evidence: 'direct' };
}

/** gap 문구에 싣는 예시 id 목록이다. 상한을 넘으면 나머지 수를 덧붙인다. */
function examples(usrs: readonly string[]): string {
  const shown = usrs.slice(0, MAX_GAP_EXAMPLES).join(', ');
  return usrs.length > MAX_GAP_EXAMPLES ? `${shown}, and ${usrs.length - MAX_GAP_EXAMPLES} more` : shown;
}

/** 분석 id가 있을 때만 gap 필드로 싣는다. */
function optionalAnalysis(analysis: string | undefined): { analysis?: string } {
  return analysis === undefined ? {} : { analysis };
}

/** member가 있을 때만(workspace) gap 필드로 싣는다. */
function optionalMember(member: string | undefined): { member?: string } {
  return member === undefined ? {} : { member };
}

/**
 * 생산자 via 목격으로 도달 근거를 만든다.
 *
 * 목격 경로의 첫 원소가 이 hop의 시작 root와 다르면 `witnessRoot`를 싣는다. 그때 depth·path는
 * 그 root 기준이며, 시작 root에서의 거리는 depth보다 짧지 않다는 것만 알 수 있다(경로를 지어내지 않는다).
 */
function reachOf(from: string, analysis: TraceAnalysis, row: TraversalReached): TraceReach {
  const { path, partial } = traversalWitness(analysis.graph, row.symbol.usr);
  return { from, analysis: analysis.id, depth: row.depth, path, evidence: reachedEvidence(analysis.graph, row),
    ...(partial ? { witnessPartial: true as const } : path[0] === from ? {} : { witnessRoot: path[0]! }) };
}

/** 적중한 분석들의 도달 정점을 (플랫폼, usr)별 가장 가까운 것 하나로 줄인다. 한 호출의 적중은 한 member 안이다. */
function affectedRows(hits: ReadonlyArray<{ analysis: TraceAnalysis; root: string; rows: readonly TraversalReached[] }>):
  TraceAffected[] {
  const best = new Map<string, TraceAffected>();
  for (const { analysis, root, rows } of hits) {
    for (const row of rows) {
      const { path, evidence, witnessRoot, witnessPartial } = reachOf(root, analysis, row);
      const candidate: TraceAffected = {
        platform: analysis.platform, usr: row.symbol.usr, ...optionalMember(analysis.member),
        ...(row.symbol.qualifiedName === undefined ? {} : { qualifiedName: row.symbol.qualifiedName }),
        ...(row.symbol.kind === undefined ? {} : { kind: row.symbol.kind }),
        ...(row.symbol.location === undefined ? {} : { location: row.symbol.location }),
        ...(row.relationships === undefined ? {} : { relationships: row.relationships }),
        analysis: analysis.id, depth: row.depth, path, evidence, ...(witnessRoot === undefined ? {} : { witnessRoot }),
        ...(witnessPartial === undefined ? {} : { witnessPartial }),
      };
      const current = best.get(row.symbol.usr);
      if (current === undefined || compareNearness(candidate, current) < 0) best.set(row.symbol.usr, candidate);
    }
  }
  return [...best.values()].sort((left, right) => left.depth - right.depth || compareStrings(left.usr, right.usr));
}

/**
 * library 선언의 id 옮김이다. provider id를 consumer id로 바꾸고, 선언한 공개 API 밖이면 undefined다.
 * `shared`는 같은 문자열(publicSymbols가 있으면 그 목록 안만), `symbol-map`은 표에 있는 것만이다.
 */
function libraryTranslation(library: TraceLibrary): (provider: string) => string | undefined {
  if (library.ids === 'symbol-map') {
    const map = new Map((library.symbolMap ?? []).map(({ provider, consumer }) => [provider, consumer]));
    return (provider) => map.get(provider);
  }
  if (library.publicSymbols === undefined) return (provider) => provider;
  const exported = new Set(library.publicSymbols);
  return (provider) => (exported.has(provider) ? provider : undefined);
}

/** 호출 하나의 클라이언트 영향과 library consumer 영향 행 전부다. */
function consumerAndClientRows(call: TraceCallHop): TraceAffected[] {
  return [...call.affected, ...(call.consumers ?? []).flatMap(({ affected }) => affected)];
}

/**
 * 키의 목록 끝에 값을 더한다(추가 순서 유지). 목록을 매번 복사하면 같은 키에 n개를 더할 때 O(n²)이라, root 하나에
 * 정점이 몰리는 큰 다중 root 분석의 색인만으로 수 분이 걸린다. 색인을 다 만든 뒤에만 목록을 읽으므로 제자리에 더한다.
 */
function appendTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** 시작 심볼의 체인 키다. */
function startKey(start: StartSymbol): string {
  return memberSymbolKey(start.member, start.platform, start.usr);
}

/** scope route 색인의 (method, template) 키다. */
function routeFactsKey(method: RouteMethod, template: string): string {
  return JSON.stringify([method, template]);
}

/** 시작 심볼 중복을 제거하고 정렬한다. */
function uniqueStarts(starts: readonly StartSymbol[]): StartSymbol[] {
  const unique = new Map(starts.map((start) => [memberSymbolKey(start.member, start.platform, start.usr), start]));
  return valuesSortedByKey(unique);
}

function routeKey(scope: string, method: RouteMethod, template: string): TraceRouteKey {
  return { scope, method, template };
}

function compareRouteKeys(left: TraceRouteKey, right: TraceRouteKey): number {
  return compareStrings(left.scope, right.scope) || compareStrings(left.template, right.template) ||
    compareStrings(left.method, right.method);
}

/**
 * 체인 키 `[member, platform, id]`의 직렬화다. 생산자별·member별 id 네임스페이스를 섞지 않는다.
 * 단일 project의 member는 `''`라 접두사가 같고, 그래서 정렬 순서가 옛 `[platform, id]` 키와 같다.
 */
function memberSymbolKey(member: string, platform: string, usr: string): string {
  return JSON.stringify([member, platform, usr]);
}

/** member 안 이름 키의 직렬화다. */
function memberKey(member: string, key: string): string {
  return JSON.stringify([member, key]);
}

/** workspace 입력 요약이다. 경로는 싣지 않고 member·link·library 신원과 귀속 선언만 되싣는다. */
function summarizeWorkspace(context: TraceContext, prepared: PreparedTrace): TraceWorkspaceSummary {
  const { members, links, libraries } = context.workspace!;
  const imported = new Map(prepared.members.flatMap(({ key, surface }) => surface === undefined ? [] : [[key, surface] as const]));
  return {
    members: members.map(({ name, project, revision, catalog, surface }) => {
      const loaded = imported.get(name);
      if (surface !== undefined && loaded !== undefined) {
        return { name, surface: { name: loaded.surface.name, revision: loaded.surface.revision, sha256: surface.sha256,
          privacy: loaded.surface.privacy } };
      }
      return { name, ...(project === undefined ? {} : { project }), ...(revision === undefined ? {} : { revision }),
        ...(catalog === undefined ? {} : { catalog }) };
    }),
    ...(libraries.length === 0 ? {} : { libraries: libraries.map(({ name, consumer, provider, ids, symbolMap, publicSymbols }) => ({
      name, consumer, provider, ids, ...(symbolMap === undefined ? {} : { symbolMapEntries: symbolMap.length }),
      ...(publicSymbols === undefined ? {} : { publicSymbols: publicSymbols.length }) })) }),
    links: links.map(({ name, client, server, match, contract }) => ({ name, client, server, match,
      ...(contract === undefined ? {} : { contract: { member: contract.member,
        ...(contract.authoritative === undefined ? {} : { authoritative: contract.authoritative }) } }) })),
  };
}

function summarizeAnalysis(analysis: TraceAnalysis): TraceAnalysisSummary {
  const { id, platform, role, graph, member, revision, revisionAttested, precomputed } = analysis;
  return {
    id, platform, role, ...optionalMember(member), source: graph.source, direction: graph.direction,
    ...(graph.tool === undefined ? {} : { tool: graph.tool }),
    ...(revision === undefined ? {} : { revision }),
    ...(revisionAttested === true ? { revisionSource: 'attested' as const } : {}),
    ...(precomputed === undefined ? {} : { precomputed }),
    ...(graph.graphRevision === undefined ? {} : { graphRevision: graph.graphRevision }),
    ...(graph.dispatch === undefined ? {} : { dispatch: graph.dispatch }),
    truncated: graph.truncated, rootsTruncated: graph.rootsTruncated, rootProvenance: graph.rootProvenance,
    evidenceReported: graph.evidenceReported, unresolvedCallsReported: graph.unresolvedCallsReported,
    roots: graph.roots.length, reached: graph.reached.length,
  };
}

/** 신원 키 순으로 gap을 정렬한다. */
function sortedGaps(gaps: ReadonlyMap<string, TraceGap>): TraceGap[] {
  return valuesSortedByKey(gaps);
}

function summarize(chains: readonly TraceChain[], gaps: number, notices: number): TraceReport['summary'] {
  const sum = (pick: (chain: TraceChain) => number) => chains.reduce((total, chain) => total + pick(chain), 0);
  const entryPoints = sum((chain) => chain.entryPoints?.length ?? 0);
  return {
    chains: chains.length,
    routes: sum(({ routes }) => routes.length),
    handlers: sum(({ handlers }) => handlers.length),
    relationUses: sum(({ relationUses }) => relationUses.length),
    databaseVertices: sum(({ database }) => database.length),
    databaseDependents: sum(({ database }) => database.reduce((total, hop) => total + hop.dependents.length, 0)),
    calls: sum(({ routes }) => routes.reduce((total, route) => total + allCallHops(route.calls).length, 0)),
    clientSymbols: sum(({ routes }) => routes.reduce((total, route) =>
      total + allCallHops(route.calls).reduce((count, call) => count + consumerAndClientRows(call).length, 0), 0)),
    upstreamRoutes: sum(({ routes }) => routes.reduce((total, route) =>
      total + allCallHops(route.calls).reduce((count, call) => count + upstreamRows(call).length, 0), 0)),
    ...(entryPoints === 0 ? {} : { entryPoints }),
    gaps,
    notices,
    evidence: countEvidence(chains),
  };
}

/** 보고서의 모든 도달 근거를 등급별로 센다. 시작점 자신(depth 0)의 relation-use 도달도 `direct`로 센다. */
function countEvidence(chains: readonly TraceChain[]): TraceEvidenceCounts {
  const counts: Record<TraceEvidence, number> = { direct: 0, bound: 0, candidate: 0, unassessed: 0 };
  for (const chain of chains) {
    const reaches: ReadonlyArray<{ evidence: TraceEvidence }> = [
      ...chain.relationUses.flatMap(({ reachedFrom }) => reachedFrom),
      ...chain.handlers.flatMap(({ reachedFrom }) => reachedFrom),
      ...(chain.entryPoints ?? []).flatMap(({ reachedFrom }) => reachedFrom),
      ...chain.routes.flatMap(({ calls }) => allCallHops(calls).flatMap(consumerAndClientRows)),
      ...chain.database.flatMap(({ dependents }) => dependents),
    ];
    for (const { evidence } of reaches) counts[evidence] += 1;
  }
  return counts;
}
