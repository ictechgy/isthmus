import type { RouteParamConstraint, RoutePathAnchor } from '../exchange/parse.ts';
import type { HttpMethod, RouteMethod, RouteSegment } from '../exchange/route-template.ts';
import { formatRouteTemplate } from '../exchange/route-template.ts';

/**
 * http 도메인의 세그먼트 매처다.
 *
 * 선언 측(route-decl·route-contract) 템플릿을 세그먼트 trie에 넣고 호출 템플릿을 세그먼트
 * 단위로 맞춘다. trie는 후보를 빨리 좁히는 용도이고, 최종 판정(경로 제약·구체성·품질·증명
 * 가능성)은 후보마다 `evaluateSegments`가 다시 계산한다 — 제약은 decl마다 달라 trie 노드에
 * 둘 수 없기 때문이다. 규칙의 정본은 GRAPH-EXCHANGE의 "조인 규칙 (http)" 절이다.
 */

/** 매칭에 쓰는 선언 측 사실 하나다. 조인이 정적 사실만 넘긴다. */
export interface RouteDeclaration {
  /** 호출자가 원래 사실을 되찾는 번호다. */
  readonly id: number;
  readonly template: string;
  readonly segments: readonly RouteSegment[];
  readonly method: RouteMethod;
  readonly anchor: RoutePathAnchor;
  readonly trailingSlash?: 'strict' | 'optional';
  readonly caseInsensitive: boolean;
  readonly catchAllPrefix: boolean;
  /** 세그먼트 인덱스별 제약 종류다. */
  readonly constraints: ReadonlyMap<number, RouteParamConstraint['kind']>;
  /**
   * `dispatch: "registration-order"` 문서의 decl이면 있다. 없으면 구체성 decl(또는 contract)이다.
   * 순서 규칙의 정본은 GRAPH-EXCHANGE의 "디스패치 모델" 절이다.
   */
  readonly registration?: RouteRegistration;
  /**
   * 같은 group에서 먼저 등록한 decl이 경로와 method를 모두 받아 어떤 요청도 받지 못하는 registration-order decl이다
   * (`route-decl-shadowed`). root·suffix 어느 후보에서도 match 대상에서 뺀다.
   */
  readonly unreachable?: true;
  /**
   * params·headers 등 조건으로 같은 키를 나눈 decl이다. registration-order에서 조건이 맞지 않는 요청은 다음 등록으로
   * 넘어가므로 순서를 걸을 때 멈추지 않는다. 구체성 판정에는 쓰지 않는다(같은 템플릿이면 모두 match 대상이다).
   */
  readonly narrowed?: true;
}

/**
 * registration-order decl의 등록 순서다.
 *
 * `group`은 조인 층이 문서까지 구분해 만든 키라서 다른 문서의 같은 group 문자열과 섞이지 않는다. 생산자가 순서를
 * 증명하지 못해 `order`를 싣지 않은 decl은 `group`·`index`가 모두 없고, 어느 decl과도 순서를 비교하지 않는다.
 */
export interface RouteRegistration {
  readonly group?: string;
  readonly index?: number;
}

/** 매칭할 호출 하나다. method가 없으면 동사가 동적인 호출이다. */
export interface RouteProbe {
  readonly segments: readonly RouteSegment[];
  readonly method?: HttpMethod;
  readonly anchor: RoutePathAnchor;
}

/**
 * 매칭 품질이다. `check --pairs`와 query에만 싣는다. info 심각도는 새로 만들지 않는다.
 *
 * `declared-base`·`declared-wrapper`는 workspace 매니페스트가 있어야 생기므로 이 버전은 내지
 * 않는다. `prefix-candidate`는 query의 dynamic 호출 후보에만 쓴다.
 */
export type RouteMatchQuality =
  | 'exact' | 'suffix' | 'any-method' | 'head-as-get' | 'options-any' | 'catch-all'
  | 'param-to-literal' | 'param-to-literal-constrained' | 'prefix-candidate';

/** 한 선언이 호출 경로와 맞은 방식이다. */
export interface RouteCandidate {
  readonly declaration: RouteDeclaration;
  /** 왼쪽 세그먼트부터의 구체성 순위다. 클수록 구체적이다. */
  readonly ranks: readonly number[];
  /** 호출 파라미터가 decl 리터럴(또는 부분 세그먼트)에 기대어 맞았다. */
  readonly paramToLiteral: boolean;
  /**
   * 호출 쪽 값이 정해지지 않은 세그먼트(`{}`·부분 세그먼트)가 decl 리터럴이나 부분 세그먼트에 기대어 맞았다 — 그
   * 값이 특정 문자열일 때만 이 decl에 닿는 조건부 후보다. `paramToLiteral`과 달리 호출 리터럴이 decl 부분 세그먼트에
   * 맞은 경우(값이 확정됨)는 포함하지 않는다. 등록 순서 판정이 "반드시 닿는 decl"을 고를 때 쓴다.
   */
  readonly conditional: boolean;
  /**
   * 증명할 수 없는 후보다(정규식 제약, 호출 부분 세그먼트↔decl 리터럴, 빈 끝 세그먼트↔`{**}`).
   * 구체성 비교에서 빼고 error 근거로 쓰지 않는다.
   */
  readonly unprovable: boolean;
  /** 정규식 제약 때문에 증명하지 못했다. 품질이 `param-to-literal-constrained`다. */
  readonly regexConstrained: boolean;
  readonly catchAll: boolean;
  /** suffix 후보(앵커 한쪽이 base)다. 품질은 항상 `suffix`이고 error 근거가 아니다. */
  readonly suffix: boolean;
}

/** 한 호출이 선언 측 한쪽(decl 또는 contract)에서 얻은 결과다. */
export type RouteSideOutcome =
  | {
    readonly status: 'matched';
    readonly quality: RouteMatchQuality;
    readonly targets: readonly RouteDeclaration[];
  }
  | {
    readonly status: 'ambiguous';
    readonly targets: readonly RouteDeclaration[];
    /** suffix 후보가 호출당 상한을 넘었다. */
    readonly capped: boolean;
  }
  | {
    readonly status: 'method-mismatch';
    readonly candidates: readonly RouteDeclaration[];
    /** 모든 경로 후보가 증명 가능하고 suffix가 아니다 — error 근거가 될 수 있다. */
    readonly provable: boolean;
  }
  | {
    readonly status: 'near-miss';
    readonly reason: 'trailing-slash' | 'case';
    readonly candidates: readonly RouteDeclaration[];
  }
  | { readonly status: 'missing' };

/** suffix 후보의 호출당 상한이다. 넘으면 모호함으로 본다. */
export const MAX_ROUTE_SUFFIX_CANDIDATES = 64;

/**
 * 한 조인에서 suffix 후보 계산이 비교할 수 있는 (호출, 선언, 오프셋) 조합의 상한이다.
 * 넘으면 부분 결과 대신 실패한다 — 상한 없는 Cartesian 곱을 피한다. 길이로 맞을 수 없는 오프셋은
 * 비교하지 않으므로 세지 않는다(`declarationOffsets`·`callOffsets`). 다만 맞을 오프셋이 하나도 없는
 * (호출, 선언) 방문은 [INFEASIBLE_VISITS_PER_COMPARISON]번마다 하나로 센다.
 */
export const MAX_ROUTE_SUFFIX_COMPARISONS = 5_000_000;

/**
 * 맞을 오프셋이 없는 (호출, 선언) 방문 몇 번을 비교 한 번으로 셀지다.
 *
 * 그런 방문은 길이 확인만 하므로 비교보다 훨씬 싸지만 공짜는 아니다. 세지 않으면 짧은 선언과 긴 호출을 대량으로 넣은
 * 문서가 예산 밖에서 호출×선언만큼 돈다. 비율로 세면 현실 규모의 예산 여유는 거의 그대로 두면서 최악의 방문 수를
 * 예산 × 이 값으로 묶는다.
 */
const INFEASIBLE_VISITS_PER_COMPARISON = 64;

/** 여러 색인과 조인이 함께 쓰는 suffix 비교 예산이다. */
export interface SuffixBudget {
  remaining: number;
  /** 맞을 오프셋이 없어 비교하지 않은 방문의 누적 수다. 색인이 바뀌어도 단위에 못 미친 나머지를 잃지 않게 예산에 둔다. */
  infeasibleVisits?: number;
}

/**
 * 한 조인에서 root↔root 정확 매칭이 쓸 수 있는 작업 단위(trie 노드 방문과 후보 평가)의 상한이다.
 *
 * 호출의 파라미터 세그먼트(`{}`)는 trie의 모든 리터럴 자식으로 퍼진다. 그래서 `/{}/{}` 같은 동적 호출 m개와
 * `/svc{i}/{}` 같은 선언 n개는 호출×선언만큼 방문·평가하고, 상한이 없으면 문서 입력 상한보다 훨씬 작은 입력에서도
 * 힙을 다 써 문서에 없는 종료 코드로 끝난다. 넘으면 부분 결과 대신 실패한다. 리터럴이 앞선 현실 규모의 호출은
 * 호출당 수십 단위만 쓴다.
 */
export const MAX_ROUTE_EXACT_STEPS = 10_000_000;

/** 정확 매칭 예산을 넘었음을 나타낸다. 조인 층이 입력 오류로 바꾼다. */
export class RouteExactBudgetError extends Error {
  /** 입력 내용을 담지 않는 고정 문구만 보존한다. */
  constructor() {
    super('RouteExactBudgetError');
    this.name = 'RouteExactBudgetError';
  }
}

/** suffix 비교 예산을 넘었음을 나타낸다. 조인 층이 입력 오류로 바꾼다. */
export class RouteSuffixBudgetError extends Error {
  /** 입력 내용을 담지 않는 고정 문구만 보존한다. */
  constructor() {
    super('RouteSuffixBudgetError');
    this.name = 'RouteSuffixBudgetError';
  }
}

/**
 * 한 선언 측 집합(한 scope의 decl들 또는 contract들)의 매칭 색인이다.
 *
 * root 선언은 정확·접은(case) trie에, base 선언은 목록에 둔다. 끝 슬래시가 `optional`인
 * 선언은 슬래시를 토글한 변형도 trie에 넣는다.
 */
export class RouteIndex {
  readonly #exact = createNode();
  readonly #folded = createNode();
  readonly #rootByLastLiteral = new Map<string, RouteDeclaration[]>();
  /** 끝 슬래시를 토글한 변형의 마지막 리터럴로 묶은 `optional` root 선언이다. 원형 색인과 키가 달라 겹치지 않는다. */
  readonly #rootByVariantLiteral = new Map<string, RouteDeclaration[]>();
  /** 빈 끝 세그먼트를 떼면 마지막이 리터럴이 아닌(`/{}/` 등) `optional` root 선언이다. */
  readonly #rootVariantOther: RouteDeclaration[] = [];
  readonly #rootOther: RouteDeclaration[] = [];
  /**
   * 대소문자 무시 root 선언이다. 마지막 리터럴 색인은 대소문자를 구분하므로 suffix 후보
   * 계산에서 이 선언은 항상 후보 풀에 넣는다.
   */
  readonly #rootCaseInsensitive: RouteDeclaration[] = [];
  /**
   * 마지막 세그먼트가 리터럴이 아닌 base 호출의 suffix 후보 풀(모든 root 선언)이다. 색인은 생성 뒤 바뀌지 않으므로
   * 호출마다 펼치지 않고 한 번 만든다.
   */
  readonly #rootSuffixPool: readonly RouteDeclaration[];
  /**
   * 리터럴 세그먼트가 있는 base 선언이다. 리터럴이 없는 base 선언은 suffix 후보가 될 수 없어 호출마다 방문하지 않도록
   * 생성할 때 한 번 거른다. 순서는 입력 순서다.
   */
  readonly #baseSuffixPool: RouteDeclaration[] = [];
  readonly #budget: SuffixBudget;
  /** root↔root 정확 매칭 예산이다. 같은 조인의 모든 색인이 공유한다. */
  readonly #exactBudget: { remaining: number };
  /**
   * 선언을 색인한다. suffix 예산과 정확 매칭 예산은 같은 조인의 모든 색인이 공유한다.
   * 정확 매칭 예산을 생략하면 이 색인만 쓰는 [MAX_ROUTE_EXACT_STEPS] 예산을 만든다.
   */
  constructor(
    declarations: readonly RouteDeclaration[],
    budget: SuffixBudget,
    exactBudget: { remaining: number } = { remaining: MAX_ROUTE_EXACT_STEPS },
  ) {
    this.#budget = budget;
    this.#exactBudget = exactBudget;
    for (const declaration of declarations) {
      if (declaration.anchor === 'base') {
        if (hasLiteral(declaration.segments)) this.#baseSuffixPool.push(declaration);
        continue;
      }
      for (const segments of trailingVariants(declaration)) {
        insert(this.#exact, segments, declaration, false);
        insert(this.#folded, segments, declaration, true);
      }
      const last = declaration.segments.at(-1)!;
      if (declaration.caseInsensitive) {
        this.#rootCaseInsensitive.push(declaration);
      } else if (last.kind === 'literal') {
        append(this.#rootByLastLiteral, last.value, declaration);
        const variant = trailingVariants(declaration)[1]?.at(-1);
        if (variant?.kind === 'literal') append(this.#rootByVariantLiteral, variant.value, declaration);
        else if (variant !== undefined) this.#rootVariantOther.push(declaration);
      } else {
        this.#rootOther.push(declaration);
      }
    }
    this.#rootSuffixPool = [...allValues(this.#rootByLastLiteral), ...this.#rootOther, ...this.#rootCaseInsensitive];
  }

  /**
   * 호출 하나를 이 선언 측과 맞춘다.
   *
   * root 호출은 root 선언과 정확 매칭하고, 경로 후보가 없을 때만 base 선언의 suffix 후보를
   * 찾는다. base 호출은 root 선언의 suffix 후보만 찾는다(base↔base는 잇지 않는다). 비교할 선언이 하나도
   * 없는 base 조회도 예산을 하나 쓴다 — 같은 호출을 여러 색인에 되풀이해 묻는 비용도 공유 상한에 들게 한다(root 조회는
   * trie 방문이 이미 센다).
   */
  match(probe: RouteProbe): RouteSideOutcome {
    if (probe.anchor === 'base') {
      const { remaining, infeasibleVisits } = this.#budget;
      const suffix = this.#suffixOfRootCandidates(probe);
      if (this.#budget.remaining === remaining && this.#budget.infeasibleVisits === infeasibleVisits) this.#spend();
      return decideSuffix(probe, suffix);
    }
    const candidates = this.#rootCandidates(probe.segments);
    if (candidates.length > 0) return decideExact(probe, candidates);
    const suffix = this.#baseSuffixCandidates(probe);
    if (suffix.candidates.size > 0 || suffix.capped) return decideSuffix(probe, suffix);
    return this.#nearMiss(probe) ?? { status: 'missing' };
  }

  /**
   * root 선언 중 호출 경로와 맞는 후보를 찾는다. 대소문자 무시 선언은 접어서 맞춘다.
   *
   * 대소문자 무시 선언이 없으면 접은 trie는 후보를 하나도 내지 않으므로 걷지 않는다. 방문과 평가는 정확 매칭 예산을 쓴다.
   */
  #rootCandidates(segments: readonly RouteSegment[]): RouteCandidate[] {
    const found = new Map<RouteDeclaration, RouteCandidate>();
    const step = () => this.#spendExact();
    for (const [declaration, declSegments] of walk(this.#exact, segments, step)) {
      step();
      const candidate = evaluateSegments(declaration, declSegments, segments, false);
      if (candidate !== undefined) keepBetter(found, candidate);
    }
    if (this.#rootCaseInsensitive.length === 0) return [...found.values()];
    for (const [declaration, declSegments] of walk(this.#folded, foldSegments(segments), step)) {
      if (!declaration.caseInsensitive) continue;
      step();
      const candidate = evaluateSegments(declaration, declSegments, segments, true);
      if (candidate !== undefined) keepBetter(found, candidate);
    }
    return [...found.values()];
  }

  /**
   * 후보가 전혀 없을 때만 끝 슬래시·대소문자만 다른 선언을 찾는다.
   *
   * 차이가 그것뿐이면 "선언 없음"으로 단정하지 않고 불일치 warning으로 내린다. 프레임워크의
   * 끝 슬래시·대소문자 기본값은 버전마다 다르다.
   */
  #nearMiss(probe: RouteProbe): RouteSideOutcome | undefined {
    const toggled = toggleTrailingSlash(probe.segments);
    if (toggled !== undefined) {
      // 증명 불가 후보도 근거로 남긴다. near-miss는 미매치 error를 대신하는 warning이라, 거르면
      // 증명하지 못한 근거 위에서 error로 올라간다(거짓 error 방향).
      const slash = preferCompatible(probe, this.#rootCandidates(toggled).map(({ declaration }) => declaration));
      if (slash.length > 0) return { status: 'near-miss', reason: 'trailing-slash', candidates: slash };
    }
    const cased = new Set<RouteDeclaration>();
    const step = () => this.#spendExact();
    for (const [declaration, declSegments] of walk(this.#folded, foldSegments(probe.segments), step)) {
      step();
      if (evaluateSegments(declaration, declSegments, probe.segments, true) !== undefined) cased.add(declaration);
    }
    const candidates = preferCompatible(probe, [...cased]);
    return candidates.length > 0 ? { status: 'near-miss', reason: 'case', candidates } : undefined;
  }

  /**
   * base 호출 ↔ root 선언: 호출 템플릿이 선언 템플릿의 세그먼트 경계 suffix인 후보다.
   * 호출에 비어 있지 않은 리터럴 세그먼트가 하나 이상 있어야 한다.
   */
  #suffixOfRootCandidates(probe: RouteProbe): SuffixCollection {
    const collection: SuffixCollection = { candidates: new Map(), capped: false };
    if (!hasLiteral(probe.segments)) return collection;
    const last = probe.segments.at(-1)!;
    // 풀을 호출마다 이어 붙이지 않고 순서대로 걷는다. 순서는 리터럴 버킷(원형, 끝 슬래시 변형) → 그 밖의 root 선언 →
    // 대소문자 무시 선언이다. `/{}/`처럼 원형이 빈 리터럴로 끝나는 선언은 빈 리터럴 버킷에 이미 있으므로 겹치지 않게 한다.
    const pools = last.kind === 'literal'
      ? [this.#rootByLastLiteral.get(last.value) ?? [], this.#rootByVariantLiteral.get(last.value) ?? [], this.#rootOther,
        last.value === '' ? [] : this.#rootVariantOther, this.#rootCaseInsensitive]
      : [this.#rootSuffixPool];
    for (const pool of pools) {
      for (const declaration of pool) {
        const candidate = this.#suffixOfRoot(declaration, probe.segments);
        // 가려진 decl은 어느 base에서도 요청을 받지 않으므로 상한 자리를 쓰지 않는다. 비교 예산은 이미 썼다.
        if (candidate !== undefined && declaration.unreachable !== true) addSuffix(collection, { ...candidate, suffix: true });
        if (collection.capped) return collection;
      }
    }
    return collection;
  }

  /** root 선언 하나에서 호출과 맞는 가장 긴 꼬리다. 끝 슬래시가 `optional`이면 원형 다음에 토글한 변형을 본다. */
  #suffixOfRoot(declaration: RouteDeclaration, call: readonly RouteSegment[]): RouteCandidate | undefined {
    let feasible = false;
    for (const segments of trailingVariants(declaration)) {
      const [from, to] = declarationOffsets(segments, call.length);
      for (let offset = from; offset <= to; offset++) {
        feasible = true;
        this.#spend();
        const candidate = evaluateSegments(declaration, segments.slice(offset), call, declaration.caseInsensitive, offset);
        if (candidate !== undefined) return candidate;
      }
    }
    if (!feasible) this.#visitInfeasible();
    return undefined;
  }

  /**
   * root 호출 ↔ base 선언: 선언 템플릿이 호출 템플릿의 세그먼트 경계 suffix인 후보다.
   * 선언에 비어 있지 않은 리터럴 세그먼트가 하나 이상 있어야 한다.
   */
  #baseSuffixCandidates(probe: RouteProbe): SuffixCollection {
    const collection: SuffixCollection = { candidates: new Map(), capped: false };
    for (const declaration of this.#baseSuffixPool) {
      const candidate = this.#baseSuffixOf(declaration, probe.segments);
      if (candidate !== undefined) addSuffix(collection, candidate);
      if (collection.capped) break;
    }
    return collection;
  }

  /** base 선언 하나가 호출의 꼬리와 맞는 결과다. 끝 슬래시가 `optional`이면 원형 다음에 토글한 변형을 본다. */
  #baseSuffixOf(declaration: RouteDeclaration, call: readonly RouteSegment[]): RouteCandidate | undefined {
    let feasible = false;
    for (const segments of trailingVariants(declaration)) {
      const [from, to] = callOffsets(segments, call.length);
      for (let offset = from; offset <= to; offset++) {
        feasible = true;
        this.#spend();
        const candidate = evaluateSegments(declaration, segments, call.slice(offset), declaration.caseInsensitive);
        if (candidate !== undefined) {
          // 호출 세그먼트에 맞춰 비교하도록, 알 수 없는 base가 차지한 앞자리를 가장 낮은 순위로 채운다.
          const ranks = [...Array.from({ length: offset }, () => RANK_UNKNOWN_BASE), ...candidate.ranks];
          return { ...candidate, ranks, suffix: true };
        }
      }
    }
    if (!feasible) this.#visitInfeasible();
    return undefined;
  }

  /** 맞을 오프셋이 없는 방문을 센다. [INFEASIBLE_VISITS_PER_COMPARISON]번마다 공유 예산을 하나 쓴다. */
  #visitInfeasible(): void {
    this.#budget.infeasibleVisits = (this.#budget.infeasibleVisits ?? 0) + 1;
    if (this.#budget.infeasibleVisits % INFEASIBLE_VISITS_PER_COMPARISON === 0) this.#spend();
  }

  /** 공유 정확 매칭 예산을 하나 쓴다. 다 쓰면 실패한다. */
  #spendExact(): void {
    this.#exactBudget.remaining -= 1;
    if (this.#exactBudget.remaining < 0) throw new RouteExactBudgetError();
  }

  /** 공유 비교 예산을 하나 쓴다. 다 쓰면 실패한다. */
  #spend(): void {
    this.#budget.remaining -= 1;
    if (this.#budget.remaining < 0) throw new RouteSuffixBudgetError();
  }
}

/** method가 맞는 선언이 있으면 그것만, 없으면 전부를 증거로 남긴다. */
function preferCompatible(probe: RouteProbe, declarations: readonly RouteDeclaration[]): RouteDeclaration[] {
  const compatible = declarations.filter(({ method }) => methodQuality(probe.method, method) !== undefined);
  return compatible.length > 0 ? compatible : [...declarations];
}

/** suffix 후보 수집 결과다. */
interface SuffixCollection {
  /** 선언 id별 후보다. 끝 슬래시 변형 때문에 한 선언이 두 버킷에서 나와도 상한 자리는 하나만 쓴다. */
  readonly candidates: Map<number, RouteCandidate>;
  capped: boolean;
}

/** suffix 비교의 오프셋 범위다(양 끝 포함). `from > to`면 비교할 오프셋이 없다. */
type OffsetRange = readonly [from: number, to: number];

/** 비교할 오프셋이 없는 범위다. */
const NO_OFFSETS: OffsetRange = [0, -1];

/**
 * base 호출 ↔ root 선언에서 맞을 수 있는 선언 오프셋이다.
 *
 * `evaluateSegments`는 `{**}`가 아닌 선언 세그먼트를 호출 세그먼트 하나씩과 맞추고 남는 호출 세그먼트가 없어야 하므로,
 * `{**}`로 끝나지 않는 선언 꼬리는 길이가 호출과 같을 때만 맞는다. `{**}`(파서가 마지막 세그먼트로만 받는다)는 남은
 * 호출 세그먼트를 1개 이상 흡수하므로 꼬리 길이가 호출 이하일 때만 맞는다. 범위 밖 오프셋은 반드시 맞지 않으므로
 * 비교하지 않고 예산도 쓰지 않는다. 오름차순으로 걸으므로 첫 일치가 가장 긴 꼬리라는 의미는 그대로다.
 */
function declarationOffsets(declaration: readonly RouteSegment[], callLength: number): OffsetRange {
  const sameLength = declaration.length - callLength;
  if (endsWithCatchAll(declaration)) return [Math.max(0, sameLength), declaration.length - 1];
  return sameLength < 0 ? NO_OFFSETS : [sameLength, sameLength];
}

/**
 * root 호출 ↔ base 선언에서 맞을 수 있는 호출 오프셋이다. 근거는 `declarationOffsets`와 같고 자르는 쪽이 호출이다:
 * `{**}` 선언은 남은 호출이 선언 길이 이상인 오프셋, 그 밖의 선언은 남은 호출이 선언 길이와 같은 오프셋 하나다.
 */
function callOffsets(declaration: readonly RouteSegment[], callLength: number): OffsetRange {
  const sameLength = callLength - declaration.length;
  if (sameLength < 0) return NO_OFFSETS;
  return endsWithCatchAll(declaration) ? [0, sameLength] : [sameLength, sameLength];
}

/** 마지막 세그먼트가 `{**}`인지 확인한다. */
function endsWithCatchAll(segments: readonly RouteSegment[]): boolean {
  return segments.at(-1)?.kind === 'catch-all';
}

/** 후보를 추가하고 서로 다른 선언이 상한을 넘으면 표시한다. */
function addSuffix(collection: SuffixCollection, candidate: RouteCandidate): void {
  if (collection.candidates.has(candidate.declaration.id)) return;
  if (collection.candidates.size >= MAX_ROUTE_SUFFIX_CANDIDATES) {
    collection.capped = true;
    return;
  }
  collection.candidates.set(candidate.declaration.id, candidate);
}

/** 같은 선언이 두 경로(정확·접은)로 찾아지면 하나만 남긴다. */
function keepBetter(found: Map<RouteDeclaration, RouteCandidate>, candidate: RouteCandidate): void {
  if (!found.has(candidate.declaration)) found.set(candidate.declaration, candidate);
}

/**
 * root↔root 후보에서 match·모호·method 불일치를 가린다.
 *
 * 먼저 method가 맞는 후보만 남긴다(프레임워크마다 경로 우선·method 우선이 달라, method를
 * 먼저 거르는 쪽이 거짓 error가 적다). 증명 가능한 후보 중 호출 파라미터를 decl 리터럴에
 * 기대지 않은 후보가 있으면 그것들만, 없으면 param-to-literal 후보로 구체성 최상위를 고른다.
 * 최상위가 서로 다른 템플릿으로 동률이면 모호하다. 같은 템플릿(narrowed·제약만 다름)은
 * 모두 match 대상이다. 증명 불가 후보만 남으면 후보로 잇되 모호함으로 보지 않는다.
 */
function decideExact(probe: RouteProbe, candidates: readonly RouteCandidate[]): RouteSideOutcome {
  const compatible = candidates.filter(({ declaration }) => methodQuality(probe.method, declaration.method) !== undefined);
  if (compatible.length === 0) {
    return {
      status: 'method-mismatch',
      candidates: uniqueDeclarations(candidates.map(({ declaration }) => declaration)),
      provable: candidates.every(({ unprovable }) => !unprovable),
    };
  }
  if (compatible.some(({ declaration }) => declaration.registration !== undefined)) {
    // 가려진 decl은 어떤 요청도 받지 못하므로 match 대상에서 뺀다. 가린 앞 decl이 이 호출에 대해 증명 불가 후보일
    // 때도(부분 세그먼트 골격 등) 순서 걷기가 뒤 decl까지 닿으므로 여기서 먼저 거른다.
    const reachable = compatible.filter(({ declaration }) => declaration.unreachable !== true);
    return decideAcrossUnits(probe, reachable.length > 0 ? reachable : compatible);
  }
  return decideSpecificity(probe, compatible);
}

/**
 * method가 맞는 후보 중 구체성을 비교할 후보다.
 *
 * 반드시 닿는 후보가 있으면 그것들만 비교한다. 거르는 기준은 품질 표시인 `paramToLiteral`이 아니라 `conditional`이다 —
 * 호출 리터럴이 decl 부분 세그먼트에 맞은 후보(`/files/a.json` ↔ `/files/{}.json`)는 값이 확정돼 있어 `{}`보다
 * 구체적인 후보로 겨뤄야 한다. 없으면 호출 파라미터에 기대지 않는 정규식 제약 후보(호출 `{}` ↔ decl `{re}`)가 decl
 * 리터럴에 기대는 조건부 후보보다 앞선다. 그 비교는 증명되지 않으므로 `proven`이 거짓이다. 그것도 없으면 증명 가능한
 * 조건부 후보, 마지막으로 증명 불가 후보 전부다.
 */
function specificityTier(compatible: readonly RouteCandidate[]): { tier: readonly RouteCandidate[]; proven: boolean } {
  const definite = compatible.filter(isDefinite);
  if (definite.length > 0) return { tier: definite, proven: true };
  const constrainedParams = compatible.filter(isConstrainedDirect);
  if (constrainedParams.length > 0) return { tier: constrainedParams, proven: false };
  const provable = compatible.filter(({ unprovable }) => !unprovable);
  return provable.length > 0 ? { tier: provable, proven: true } : { tier: compatible, proven: false };
}

/**
 * 최상위 템플릿의 match 대상이다. narrowed·경로 제약만 다른 같은 템플릿의 decl은 순위가 낮아도 모두 대상이다(평가하지
 * 않은 정규식 제약 decl 포함). catch-all 접두사 decl은 같은 템플릿의 명시적 decl이 이기면 대상이 아니다.
 */
function templateTargets(
  tier: readonly RouteCandidate[],
  best: readonly RouteCandidate[],
  compatible: readonly RouteCandidate[],
): RouteDeclaration[] {
  const templates = new Set(best.map(({ declaration }) => declaration.template));
  const explicit = new Set(best.filter(({ declaration }) => !declaration.catchAllPrefix)
    .map(({ declaration }) => declaration.template));
  const eligible = new Set([...tier, ...compatible.filter(isConstrainedDirect)]);
  return uniqueDeclarations(compatible.filter((candidate) => eligible.has(candidate) &&
    templates.has(candidate.declaration.template) &&
    !(candidate.declaration.catchAllPrefix && explicit.has(candidate.declaration.template)))
    .map(({ declaration }) => declaration));
}

/**
 * 이긴 후보와 템플릿이 다르지만 값에 따라 요청을 먼저 받을 수 있는 정규식 제약 후보다. `minimumOrder`가 1이면 더 구체적인
 * 후보만, 0이면 순위가 같은 후보도 고른다.
 */
function constrainedRivals(compatible: readonly RouteCandidate[], best: readonly RouteCandidate[], minimumOrder: 0 | 1): RouteCandidate[] {
  const templates = new Set(best.map(({ declaration }) => declaration.template));
  return compatible.filter((candidate) => isConstrainedDirect(candidate) &&
    !templates.has(candidate.declaration.template) && compareRanks(candidate.ranks, best[0]!.ranks) >= minimumOrder);
}

/**
 * method가 맞는 구체성 후보에서 match·모호를 가린다(`decideExact`의 구체성 규칙).
 *
 * 정규식 제약 decl은 비교에서 빠지지만, 이긴 decl보다 구체적이면 값에 따라 요청을 먼저 받을 수 있다(`/orders/{re}`와
 * `/orders/{**}`). 그런 decl은 함께 match 대상에 넣고 품질을 증명되지 않은 결합으로 낮춘다 — 등록 순서 규칙이 앞선
 * 정규식 후보를 다루는 방식과 같다.
 */
function decideSpecificity(probe: RouteProbe, compatible: readonly RouteCandidate[]): RouteSideOutcome {
  const { tier, proven } = specificityTier(compatible);
  if (!proven) {
    return {
      status: 'matched',
      quality: unprovenQuality(tier),
      targets: uniqueDeclarations(tier.map(({ declaration }) => declaration)),
    };
  }
  const best = topRanked(tier);
  const templates = new Set(best.map(({ declaration }) => declaration.template));
  const preceding = constrainedRivals(compatible, best, 1);
  if (templates.size > 1) {
    return { status: 'ambiguous', targets: uniqueDeclarations([...preceding, ...best].map(({ declaration }) => declaration)), capped: false };
  }
  const targets = templateTargets(tier, best, compatible);
  if (preceding.length === 0) return { status: 'matched', quality: candidateQuality(probe, best[0]!), targets };
  return {
    status: 'matched',
    quality: unprovenQuality(preceding),
    targets: uniqueDeclarations([...preceding.map(({ declaration }) => declaration), ...targets]),
  };
}

/**
 * 디스패치 단위다. 구체성 decl(과 contract)은 모두 한 단위, registration-order decl은 (문서, group)마다 한 단위,
 * 순서 없는 registration-order decl은 decl마다 한 단위다. 단위가 다르면 누가 먼저인지 비교할 근거가 없다.
 */
function dispatchUnit(declaration: RouteDeclaration): string {
  const registration = declaration.registration;
  if (registration === undefined) return 'specificity';
  return registration.group === undefined ? `unordered\u0000${declaration.id}` : `group\u0000${registration.group}`;
}

/** 호출 경로에 반드시 닿는 후보다: 증명 가능하고 조건부(호출 값이 특정 리터럴일 때만)가 아니다. */
function isDefinite(candidate: RouteCandidate): boolean {
  return !candidate.unprovable && !candidate.conditional;
}

/** 정규식 제약만 증명하지 못한 후보다: 호출 쪽 미정 값이 decl 리터럴·부분 세그먼트에 기대지 않는다. */
function isConstrainedDirect(candidate: RouteCandidate): boolean {
  return candidate.regexConstrained && !candidate.conditional;
}

/**
 * 단위의 근거 강도다. 3: 반드시 닿는 후보, 2: 정규식 제약만 증명하지 못한 후보, 1: 증명 가능한 조건부 후보만,
 * 0: 그 밖의 증명 불가 후보만.
 */
function unitStrength(candidates: readonly RouteCandidate[]): number {
  if (candidates.some(isDefinite)) return 3;
  if (candidates.some(isConstrainedDirect)) return 2;
  return candidates.some(({ unprovable }) => !unprovable) ? 1 : 0;
}

/**
 * registration-order decl이 섞인 root 후보(모두 method가 맞음)에서 결과를 정한다.
 *
 * 1) 후보를 디스패치 단위로 나누고, 근거 강도(반드시 닿음 > 정규식 제약 > 조건부 > 증명 불가)가 가장 높은 단위만 남긴다 — 한
 *    단위 안에서 조건부 후보보다 반드시 닿는 후보를 고르는 구체성 규칙과 같은 방향이다.
 * 2) 남은 단위가 하나면 그 단위의 규칙(구체성 또는 등록 순서)으로 정한다.
 * 3) 둘 이상이면 서로 순서를 비교할 근거가 없으므로 모호함이다. 모두 증명 불가 후보뿐이면 구체성 규칙처럼 모호함으로
 *    보지 않고 전부 match 대상으로 둔다.
 * 어느 경우에도 method 불일치·미매치는 만들지 않는다(여기 오는 후보는 모두 method가 맞는다).
 */
function decideAcrossUnits(probe: RouteProbe, compatible: readonly RouteCandidate[]): RouteSideOutcome {
  const units = new Map<string, RouteCandidate[]>();
  for (const candidate of compatible) {
    append(units, dispatchUnit(candidate.declaration), candidate);
  }
  let strength = 0;
  for (const candidates of units.values()) strength = Math.max(strength, unitStrength(candidates));
  const kept = [...units.entries()].filter(([, candidates]) => unitStrength(candidates) === strength);
  if (kept.length === 1) {
    const [key, candidates] = kept[0]!;
    return key === 'specificity' ? decideSpecificity(probe, candidates) : decideRegistration(probe, candidates);
  }
  const targets = kept.flatMap(([key, unitCandidates]) => {
    const outcome = key === 'specificity' ? decideSpecificity(probe, unitCandidates) : decideRegistration(probe, unitCandidates);
    return outcome.status === 'matched' || outcome.status === 'ambiguous' ? outcome.targets : [];
  });
  if (strength === 0 || strength === 2) {
    const quality = unprovenQuality(kept.flatMap(([, unitCandidates]) => unitCandidates));
    return { status: 'matched', quality, targets: uniqueDeclarations(targets) };
  }
  return { status: 'ambiguous', targets: uniqueDeclarations(targets), capped: false };
}

/** 증명된 결합이 아닌 match의 품질이다. 정규식 제약 후보가 있으면 `param-to-literal-constrained`다. */
function unprovenQuality(candidates: readonly RouteCandidate[]): RouteMatchQuality {
  return candidates.some(({ regexConstrained }) => regexConstrained) ? 'param-to-literal-constrained' : 'param-to-literal';
}

/**
 * registration-order 단위 하나(모두 method가 맞는 후보)에서 결과를 정한다.
 *
 * - 순서 없는 decl 단위(후보 하나)는 그 decl이 match다.
 * - index 오름차순으로 걸으며 **반드시 닿는** narrowed 아닌 후보가 처음 나오는 index에서 멈춘다. 그 index의
 *   후보(같은 등록)가 match다. 그 앞 index의 증명 불가 후보(평가하지 않은 정규식 제약 등)와 narrowed 후보(조건이 맞지
 *   않는 요청은 다음 등록으로 넘어감)는 호출을 먼저 받았을 수 있어 함께 match 대상으로 둔다. 앞의 증명 불가 후보가
 *   있으면 품질을 증명되지 않은 결합으로 낮춘다. 앞 index의 조건부 후보(호출 파라미터가 decl 리터럴과 같을 때만
 *   닿음)는 구체성 규칙과 같이 건너뛴다.
 * - 멈출 후보가 없으면: 반드시 닿는(narrowed) 후보나 정규식 제약만 증명하지 못한 후보가 있으면 지나온 후보 전부가 match
 *   대상이고, 없으면 모든 후보가
 *   match 대상이다. 이때 조건부 후보의 템플릿이 둘 이상이면 호출 값에 따라 받는 decl이 달라지므로 모호함이다(구체성
 *   규칙의 param-to-literal 동률과 같다).
 */
function decideRegistration(probe: RouteProbe, candidates: readonly RouteCandidate[]): RouteSideOutcome {
  const ordered = [...candidates].sort((left, right) =>
    (left.declaration.registration?.index ?? 0) - (right.declaration.registration?.index ?? 0));
  const passed: RouteCandidate[] = [];
  for (const candidate of ordered) {
    if (isDefinite(candidate) && candidate.declaration.narrowed !== true) {
      const index = candidate.declaration.registration?.index;
      const level = ordered.filter((other) => other.declaration.registration?.index === index && !other.conditional);
      const earlier = passed.filter((other) => other.declaration.registration?.index !== index);
      return {
        status: 'matched',
        quality: registrationQuality(probe, earlier, candidate),
        targets: uniqueDeclarations([...earlier, ...level].map(({ declaration }) => declaration)),
      };
    }
    if (candidate.unprovable || isDefinite(candidate)) passed.push(candidate);
  }
  const firstDefinite = passed.find(isDefinite);
  if (firstDefinite !== undefined) {
    return {
      status: 'matched',
      quality: registrationQuality(probe, passed, firstDefinite),
      targets: uniqueDeclarations(passed.map(({ declaration }) => declaration)),
    };
  }
  if (passed.some(isConstrainedDirect)) {
    return { status: 'matched', quality: unprovenQuality(passed), targets: uniqueDeclarations(passed.map(({ declaration }) => declaration)) };
  }
  const declarations = uniqueDeclarations(candidates.map(({ declaration }) => declaration));
  const conditionalTemplates = new Set(candidates.filter(({ unprovable }) => !unprovable)
    .map(({ declaration }) => declaration.template));
  if (conditionalTemplates.size > 1) return { status: 'ambiguous', targets: declarations, capped: false };
  return { status: 'matched', quality: unprovenQuality(candidates), targets: declarations };
}

/** 등록 순서 match의 품질이다. 대상 중 증명 불가 후보가 먼저 있으면 증명되지 않은 결합이다. */
function registrationQuality(probe: RouteProbe, earlier: readonly RouteCandidate[], winner: RouteCandidate): RouteMatchQuality {
  const unproven = earlier.filter(({ unprovable }) => unprovable);
  return unproven.length > 0 ? unprovenQuality(unproven) : candidateQuality(probe, winner);
}

/**
 * suffix 후보에서 결과를 정한다.
 *
 * 한 색인은 한 scope·한 선언 측(decl 또는 contract)이라 후보는 같은 디스패치 모델(구체성)을
 * 따른다. 그래서 root↔root와 같은 규칙으로 구체성 최상위를 고른다: method가 맞는 후보 중
 * 증명 가능한 후보, 그중 호출 파라미터를 decl 리터럴에 기대지 않은 후보를 먼저 보고, 순위는
 * 호출 세그먼트에 맞춰 비교한다. 최상위가 한 템플릿일 때만 `suffix` match이고 동률이면 모호하다.
 * 이긴 decl보다 구체적인 정규식 제약 decl은 root↔root와 같이 함께 대상에 넣는다.
 * 증명 불가 후보만 남으면 템플릿이 하나일 때만 match다. 상한을 넘으면 모호하다. suffix 위의
 * method 불일치는 error 근거가 아니다.
 */
function decideSuffix(probe: RouteProbe, collection: SuffixCollection): RouteSideOutcome {
  // 등록 순서는 같은 요청을 두고 다투는 decl 사이에서만 뜻이 있고, suffix 후보는 알 수 없는 base 때문에 서로 다른
  // 요청일 수 있어 순서로 고르지 않는다. 대신 어떤 요청도 받지 못하는(가려진) decl은 어느 base에서도 호출을 받지
  // 않으므로 수집할 때 빠져 있고, 나머지는 문서화된 구체성 규칙으로 정한다(suffix는 error 근거가 아니다).
  const candidates = [...collection.candidates.values()];
  const compatible = candidates.filter(({ declaration }) =>
    methodQuality(probe.method, declaration.method) !== undefined);
  if (collection.capped) {
    return { status: 'ambiguous', targets: uniqueDeclarations(compatible.map(({ declaration }) => declaration)), capped: true };
  }
  if (candidates.length === 0) return { status: 'missing' };
  if (compatible.length === 0) {
    return {
      status: 'method-mismatch',
      candidates: uniqueDeclarations(candidates.map(({ declaration }) => declaration)),
      provable: false,
    };
  }
  const { tier, proven } = specificityTier(compatible);
  const best = proven ? topRanked(tier) : tier;
  const templates = new Set(best.map(({ declaration }) => declaration.template));
  const competing = proven ? constrainedRivals(compatible, best, 0) : [];
  const targets = uniqueDeclarations([...competing.map(({ declaration }) => declaration), ...templateTargets(tier, best, compatible)]);
  // 순위가 같은 정규식 decl은 base가 달라 서로 다른 요청일 수 있다 — 정규식이 없는 동률과 같이 모호하다.
  const tied = competing.some(({ ranks }) => compareRanks(ranks, best[0]!.ranks) === 0);
  if (templates.size > 1 || tied) return { status: 'ambiguous', targets, capped: false };
  return { status: 'matched', quality: 'suffix', targets };
}

/** 구체성 순위가 가장 높은 후보들을 고른다. */
function topRanked(candidates: readonly RouteCandidate[]): RouteCandidate[] {
  let best: RouteCandidate[] = [];
  for (const candidate of candidates) {
    const order = best.length === 0 ? 1 : compareRanks(candidate.ranks, best[0]!.ranks);
    if (order > 0) best = [candidate];
    else if (order === 0) best.push(candidate);
  }
  return best;
}

/**
 * 구체성 순위를 왼쪽 세그먼트부터 비교한다(양수면 왼쪽이 더 구체적).
 *
 * 공통 부분이 모두 같고 길이만 다르면 짧은 쪽이 이긴다. 길이가 다른 경우는 catch-all 접두사
 * decl(원본 `{**}`의 순위를 물려받아 끝에 가상의 catch-all 순위를 가짐)과 같은 경로의 명시적
 * decl뿐이며, 계약은 명시적 decl이 항상 match라고 정한다.
 */
export function compareRanks(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return right.length - left.length;
}

/** 경로·method 결과를 품질 하나로 줄인다. 주의가 더 필요한 품질이 앞선다. */
function candidateQuality(probe: RouteProbe, candidate: RouteCandidate): RouteMatchQuality {
  if (candidate.paramToLiteral) return 'param-to-literal';
  if (candidate.catchAll) return 'catch-all';
  return methodQuality(probe.method, candidate.declaration.method) ?? 'exact';
}

/**
 * 호출 method와 선언 method의 호환성이다. 맞지 않으면 undefined다.
 *
 * 예외는 decl `ANY`, 호출 HEAD ↔ decl GET, 호출 OPTIONS ↔ 같은 경로의 모든 decl이다. 동사가
 * 동적인 호출은 경로만으로 잇는다.
 */
export function methodQuality(call: HttpMethod | undefined, declaration: RouteMethod): RouteMatchQuality | undefined {
  if (call === undefined || call === declaration) return 'exact';
  if (declaration === 'ANY') return 'any-method';
  if (call === 'HEAD' && declaration === 'GET') return 'head-as-get';
  if (call === 'OPTIONS') return 'options-any';
  return undefined;
}

/** 입력 순서를 보존하며 같은 선언을 한 번만 남긴다. */
function uniqueDeclarations(declarations: readonly RouteDeclaration[]): RouteDeclaration[] {
  return [...new Set(declarations)];
}

/** 구체성 순위: 리터럴 > 부분 세그먼트 > 닫힌 제약의 `{}` > `{}` > `{**}`. */
const RANK_LITERAL = 4;
const RANK_PARTIAL = 3;
const RANK_CONSTRAINED = 2;
const RANK_PARAM = 1;
const RANK_CATCH_ALL = 0;
/** root 호출↔base 선언 suffix에서 알 수 없는 base가 차지한 호출 세그먼트의 순위다. */
const RANK_UNKNOWN_BASE = -1;

/** 한 세그먼트 쌍의 매칭 결과다. */
interface SegmentResult {
  readonly rank: number;
  readonly paramToLiteral: boolean;
  /** 호출 쪽 미정 값(`{}`·부분 세그먼트)이 decl 리터럴·부분 세그먼트에 기댔다. */
  readonly conditional?: boolean;
  readonly unprovable: boolean;
}

/**
 * 선언 세그먼트와 호출 세그먼트를 처음부터 맞춘다. 맞지 않으면 undefined다.
 *
 * `{**}`는 마지막 세그먼트로 호출의 남은 세그먼트 1개 이상을 흡수한다. 남은 것이 빈 끝
 * 세그먼트 하나뿐이면(`/files/` ↔ `/files/{**}`) 프레임워크마다 달라 증명 불가 후보로 둔다.
 * catch-all 접두사 decl은 원본 `{**}`와 같은 순위가 되도록 끝에 catch-all 순위를 덧붙인다.
 * `offset`은 `declSegments`가 선언 템플릿의 몇 번째 세그먼트부터인지다(suffix 후보). 경로
 * 제약의 세그먼트 인덱스를 원래 템플릿 기준으로 되돌리는 데 쓴다.
 */
export function evaluateSegments(
  declaration: RouteDeclaration,
  declSegments: readonly RouteSegment[],
  callSegments: readonly RouteSegment[],
  fold: boolean,
  offset = 0,
): RouteCandidate | undefined {
  const ranks: number[] = [];
  let paramToLiteral = false;
  let conditional = false;
  let unprovable = false;
  let regexConstrained = false;
  let catchAll = declaration.catchAllPrefix;
  let callIndex = 0;
  for (const [index, declSegment] of declSegments.entries()) {
    if (declSegment.kind === 'catch-all') {
      const remaining = callSegments.slice(callIndex);
      if (remaining.length === 0) return undefined;
      const onlyEmpty = remaining.length === 1 && remaining[0]!.kind === 'literal' && remaining[0]!.value === '';
      unprovable ||= onlyEmpty;
      regexConstrained ||= declaration.constraints.get(index + offset) === 'regex';
      ranks.push(RANK_CATCH_ALL);
      catchAll = true;
      callIndex = callSegments.length;
      break;
    }
    const callSegment = callSegments[callIndex];
    if (callSegment === undefined) return undefined;
    const constraint = declaration.constraints.get(index + offset);
    const result = matchSegment(declSegment, callSegment, constraint, fold);
    if (result === undefined) return undefined;
    // 정규식은 평가하지 않으므로 호출이 리터럴·`{}`·부분 세그먼트 중 무엇이든 증명 불가다.
    regexConstrained ||= constraint === 'regex' && declSegment.kind !== 'literal';
    ranks.push(result.rank);
    paramToLiteral ||= result.paramToLiteral;
    conditional ||= result.conditional === true;
    unprovable ||= result.unprovable;
    callIndex += 1;
  }
  if (callIndex !== callSegments.length) return undefined;
  if (declaration.catchAllPrefix) ranks.push(RANK_CATCH_ALL);
  return {
    declaration, ranks, paramToLiteral, conditional, unprovable: unprovable || regexConstrained,
    regexConstrained, catchAll, suffix: false,
  };
}

/**
 * 세그먼트 한 쌍을 맞춘다.
 *
 * 호출 리터럴은 decl 쪽 구체성 순위로 잰다. 호출 `{}`(마스킹 포함)는 decl `{}`와 정확
 * 매칭이고 decl 리터럴·부분 세그먼트와는 param-to-literal이다. 호출 부분 세그먼트는 같은
 * 골격·decl `{}`와 맞고, decl 리터럴이나 다른 골격과는 증명할 수 없는 후보다.
 */
function matchSegment(
  declSegment: Exclude<RouteSegment, { kind: 'catch-all' }>,
  callSegment: RouteSegment,
  constraint: RouteParamConstraint['kind'] | undefined,
  fold: boolean,
): SegmentResult | undefined {
  const same = (left: string, right: string): boolean =>
    fold ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (callSegment.kind === 'literal') {
    const value = callSegment.value;
    if (declSegment.kind === 'literal') return same(declSegment.value, value) ? plain(RANK_LITERAL) : undefined;
    if (declSegment.kind === 'param') return value === '' ? undefined : constrained(value, constraint, RANK_PARAM);
    if (!fitsPartial(value, declSegment.prefix, declSegment.suffix, same)) return undefined;
    const middle = value.slice(declSegment.prefix.length, value.length - declSegment.suffix.length);
    const result = constrained(middle, constraint, RANK_PARTIAL);
    return result === undefined ? undefined : { ...result, paramToLiteral: true };
  }
  if (callSegment.kind === 'param') {
    if (declSegment.kind === 'literal') {
      return declSegment.value === '' ? undefined : { ...plain(RANK_LITERAL), paramToLiteral: true, conditional: true };
    }
    if (declSegment.kind === 'param') return plain(isClosedKind(constraint) ? RANK_CONSTRAINED : RANK_PARAM);
    return { ...plain(RANK_PARTIAL), paramToLiteral: true, conditional: true };
  }
  if (callSegment.kind === 'partial') {
    if (declSegment.kind === 'param') return plain(isClosedKind(constraint) ? RANK_CONSTRAINED : RANK_PARAM);
    if (declSegment.kind === 'partial' && same(declSegment.prefix, callSegment.prefix) &&
      same(declSegment.suffix, callSegment.suffix)) {
      return plain(RANK_PARTIAL);
    }
    const compatible = declSegment.kind === 'literal'
      ? fitsPartial(declSegment.value, callSegment.prefix, callSegment.suffix, same)
      : skeletonsOverlap(declSegment, callSegment, fold);
    if (!compatible) return undefined;
    return {
      rank: declSegment.kind === 'literal' ? RANK_LITERAL : RANK_PARTIAL,
      paramToLiteral: true, conditional: true, unprovable: true,
    };
  }
  return undefined;
}

/** 증명 가능한 결과다. */
function plain(rank: number): SegmentResult {
  return { rank, paramToLiteral: false, unprovable: false };
}

/**
 * 파라미터 자리에 온 리터럴 값에 경로 제약을 적용한다.
 *
 * 닫힌 종류는 값이 명백히 어길 때만 후보에서 뺀다(퍼센트 인코딩이 있으면 해석하지 않고
 * 남긴다). 정규식은 평가하지 않는다 — 호출자가 증명 불가 후보로 표시한다.
 */
function constrained(value: string, constraint: RouteParamConstraint['kind'] | undefined, baseRank: number): SegmentResult | undefined {
  if (!isClosedKind(constraint)) return plain(baseRank);
  if (!value.includes('%') && clearlyViolates(value, constraint)) return undefined;
  return plain(baseRank === RANK_PARAM ? RANK_CONSTRAINED : baseRank);
}

/** 닫힌 제약 종류(int·uuid·slug)인지 확인한다. `path`는 제약으로 치지 않는다. */
function isClosedKind(constraint: RouteParamConstraint['kind'] | undefined): constraint is 'int' | 'uuid' | 'slug' {
  return constraint === 'int' || constraint === 'uuid' || constraint === 'slug';
}

/**
 * 리터럴 값이 닫힌 제약을 명백히 어기는지 판정한다. 프레임워크마다 정의가 조금씩 다르므로
 * 가장 넓은 정의로도 어길 때만 참이다(부호 있는 정수, 하이픈 유무의 UUID, ASCII slug).
 */
export function clearlyViolates(value: string, constraint: 'int' | 'uuid' | 'slug'): boolean {
  if (constraint === 'int') return !/^[+-]?[0-9]+$/u.test(value);
  if (constraint === 'uuid') {
    return !/^(?:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|[0-9A-Fa-f]{32})$/u.test(value);
  }
  return !/^[-A-Za-z0-9_]+$/u.test(value);
}

/** 값이 `prefix` + (비어 있지 않은 가운데) + `suffix` 모양인지 확인한다. */
function fitsPartial(value: string, prefix: string, suffix: string, same: (left: string, right: string) => boolean): boolean {
  return value.length > prefix.length + suffix.length &&
    same(value.slice(0, prefix.length), prefix) &&
    same(value.slice(value.length - suffix.length), suffix);
}

/** 서로 다른 두 부분 세그먼트 골격이 같은 값을 받을 수 있는지 보수적으로 판정한다. */
function skeletonsOverlap(
  left: { readonly prefix: string; readonly suffix: string },
  right: { readonly prefix: string; readonly suffix: string },
  fold: boolean,
): boolean {
  const normalize = (value: string): string => (fold ? value.toLowerCase() : value);
  const [leftPrefix, rightPrefix] = [normalize(left.prefix), normalize(right.prefix)];
  const [leftSuffix, rightSuffix] = [normalize(left.suffix), normalize(right.suffix)];
  return (leftPrefix.startsWith(rightPrefix) || rightPrefix.startsWith(leftPrefix)) &&
    (leftSuffix.endsWith(rightSuffix) || rightSuffix.endsWith(leftSuffix));
}

/** 비어 있지 않은 리터럴 세그먼트가 하나 이상 있는지 확인한다. */
function hasLiteral(segments: readonly RouteSegment[]): boolean {
  return segments.some((segment) => segment.kind === 'literal' && segment.value !== '');
}

/** 끝 슬래시를 토글한 세그먼트다. 루트(`/`)처럼 토글할 수 없으면 undefined다. */
function toggleTrailingSlash(segments: readonly RouteSegment[]): RouteSegment[] | undefined {
  const last = segments.at(-1)!;
  if (last.kind === 'literal' && last.value === '') {
    return segments.length > 1 ? segments.slice(0, -1) : undefined;
  }
  if (last.kind === 'catch-all') return undefined;
  return [...segments, { kind: 'literal', value: '' }];
}

/** 끝 슬래시가 optional인 선언은 토글한 변형도 같은 선언으로 색인한다. */
function trailingVariants(declaration: RouteDeclaration): Array<readonly RouteSegment[]> {
  if (declaration.trailingSlash !== 'optional') return [declaration.segments];
  const toggled = toggleTrailingSlash(declaration.segments);
  return toggled === undefined ? [declaration.segments] : [declaration.segments, toggled];
}

/** 리터럴과 부분 세그먼트 골격을 소문자로 접는다. */
function foldSegments(segments: readonly RouteSegment[]): RouteSegment[] {
  return segments.map((segment) => {
    if (segment.kind === 'literal') return { kind: 'literal', value: segment.value.toLowerCase() };
    if (segment.kind === 'partial') {
      return { kind: 'partial', prefix: segment.prefix.toLowerCase(), suffix: segment.suffix.toLowerCase() };
    }
    return segment;
  });
}

/** Map의 목록에 값 하나를 더한다. 목록을 복사하지 않아 같은 키가 많아도 선형이다. */
function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const group = map.get(key);
  if (group === undefined) map.set(key, [value]);
  else group.push(value);
}

/** Map 값 목록을 하나로 편다. */
function allValues<T>(map: ReadonlyMap<string, readonly T[]>): T[] {
  return [...map.values()].flat();
}

/** 세그먼트 trie 노드다. */
interface TrieNode {
  readonly literal: Map<string, TrieNode>;
  param: TrieNode | undefined;
  readonly partial: Map<string, { readonly prefix: string; readonly suffix: string; readonly node: TrieNode }>;
  /** 이 노드에서 `{**}`로 끝나는 선언과 그 세그먼트다. */
  readonly catchAll: Array<readonly [RouteDeclaration, readonly RouteSegment[]]>;
  /** 이 노드에서 끝나는 선언과 그 세그먼트다. */
  readonly terminal: Array<readonly [RouteDeclaration, readonly RouteSegment[]]>;
}

/** 빈 trie 노드를 만든다. */
function createNode(): TrieNode {
  return { literal: new Map(), param: undefined, partial: new Map(), catchAll: [], terminal: [] };
}

/** 선언 세그먼트를 trie에 넣는다. 접은 trie는 리터럴과 골격을 소문자로 둔다. */
function insert(root: TrieNode, segments: readonly RouteSegment[], declaration: RouteDeclaration, fold: boolean): void {
  let node = root;
  const keyed = fold ? foldSegments(segments) : segments;
  for (const segment of keyed) {
    if (segment.kind === 'catch-all') {
      node.catchAll.push([declaration, segments]);
      return;
    }
    node = childFor(node, segment);
  }
  node.terminal.push([declaration, segments]);
}

/** 세그먼트 종류에 맞는 자식 노드를 찾거나 만든다. */
function childFor(node: TrieNode, segment: Exclude<RouteSegment, { kind: 'catch-all' }>): TrieNode {
  if (segment.kind === 'literal') {
    const child = node.literal.get(segment.value) ?? createNode();
    node.literal.set(segment.value, child);
    return child;
  }
  if (segment.kind === 'param') {
    node.param ??= createNode();
    return node.param;
  }
  const key = formatRouteTemplate([segment]);
  const entry = node.partial.get(key) ?? { prefix: segment.prefix, suffix: segment.suffix, node: createNode() };
  node.partial.set(key, entry);
  return entry.node;
}

/**
 * 호출 세그먼트로 trie를 걸어 경로가 맞을 수 있는 선언을 모은다(과대 근사).
 *
 * 호출 파라미터는 모든 리터럴 자식으로 퍼진다. 최종 판정은 `evaluateSegments`가 한다. 노드를 방문할 때마다
 * `step`을 불러 호출자가 작업량을 세고 예산을 넘으면 걷기를 멈추게 한다.
 */
function walk(
  root: TrieNode,
  segments: readonly RouteSegment[],
  step: () => void,
): Array<readonly [RouteDeclaration, readonly RouteSegment[]]> {
  const found: Array<readonly [RouteDeclaration, readonly RouteSegment[]]> = [];
  const visit = (node: TrieNode, index: number): void => {
    step();
    // 한 노드의 선언 수에는 상한이 없으므로 인자로 펼치지 않는다(호출 스택 한도).
    if (index < segments.length) for (const entry of node.catchAll) found.push(entry);
    if (index === segments.length) {
      for (const entry of node.terminal) found.push(entry);
      return;
    }
    const segment = segments[index]!;
    if (segment.kind === 'literal') {
      const child = node.literal.get(segment.value);
      if (child !== undefined) visit(child, index + 1);
    } else {
      for (const child of node.literal.values()) visit(child, index + 1);
    }
    if (node.param !== undefined) visit(node.param, index + 1);
    for (const { node: child } of node.partial.values()) visit(child, index + 1);
  };
  visit(root, 0);
  return found;
}
