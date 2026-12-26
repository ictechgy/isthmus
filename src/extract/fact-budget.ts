import { encodeSortedJson } from '../report/sorted-json.ts';

/** 문서 하나가 담을 수 있는 사실 수와 직렬화 길이다. */
export interface FactLimits {
  readonly facts: number;
  /** 직렬화한 문서의 UTF-16 길이다. */
  readonly characters: number;
}

/** 모은 사실이 문서 상한을 넘었다. 입력 원문은 싣지 않는다. */
export class FactBudgetError extends Error {}

/** 문서의 `facts` 항목이 들여쓰기 두 칸 JSON에서 놓이는 깊이의 칸 수다. */
const FACT_INDENT = 4;

/**
 * 사실을 모으는 동안 수와 직렬화 길이를 누적해, 상한을 넘으면 정렬·직렬화하기 전에 멈춘다.
 *
 * 긴 모듈 이름 하나를 여러 번 부르는 작은 입력도 사실마다 그 이름을 되풀이해 문서가 수백 배로 커진다. 길이는 실제 문서와
 * 같은 들여쓰기 두 칸 JSON으로 잰다. 들여쓰기·구분자와 머리 필드까지 더하고, 수집이 끝나야 아는 한계 문장만 뺀다. 그래서
 * 상한 안의 문서를 거부하지 않으며, 마지막 판정은 완성된 문서로 한다.
 */
export class FactBudget {
  readonly #limits: FactLimits;
  #facts = 0;
  #characters: number;

  /** `header`는 문서에서 `target`·`facts`·`limitations`를 뺀 필드다. */
  constructor(header: object, limits: FactLimits = { facts: Infinity, characters: Infinity }) {
    this.#limits = limits;
    this.#characters = encodeSortedJson({ ...header, target: null, facts: [], limitations: [] }).length;
  }

  /** 문서에 실을 사실 하나를 더한다. 상한을 넘으면 FactBudgetError를 던진다. */
  charge(fact: object): void {
    const text = JSON.stringify(fact, null, 2);
    let lines = 1;
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines++;
    // 첫 사실은 앞뒤 줄바꿈과 닫는 `]`의 들여쓰기(`\n`, `\n  `)를, 그다음 사실은 앞의 `,\n`을 더한다.
    this.#characters += text.length + lines * FACT_INDENT + (this.#facts === 0 ? 4 : 2);
    this.#facts += 1;
    if (this.#facts > this.#limits.facts || this.#characters > this.#limits.characters) throw new FactBudgetError();
  }
}
