/** 문서 하나가 담을 수 있는 사실 수와 직렬화 길이다. */
export interface FactLimits {
  readonly facts: number;
  /** 직렬화한 문서의 UTF-16 길이다. */
  readonly characters: number;
}

/** 모은 사실이 문서 상한을 넘었다. 입력 원문은 싣지 않는다. */
export class FactBudgetError extends Error {}

/**
 * 사실을 모으는 동안 수와 직렬화 길이를 누적해, 상한을 넘으면 정렬·직렬화하기 전에 멈춘다.
 *
 * 긴 모듈 이름 하나를 여러 번 부르는 작은 입력도 사실마다 그 이름을 되풀이해 문서가 수백 배로 커진다. 길이는 들여쓰기 없는
 * JSON으로 재므로 실제 문서보다 짧다 — 상한 안의 문서를 거부하지 않으며, 마지막 판정은 완성된 문서로 한다.
 */
export class FactBudget {
  readonly #limits: FactLimits;
  #facts = 0;
  #characters = 0;

  constructor(limits: FactLimits = { facts: Infinity, characters: Infinity }) {
    this.#limits = limits;
  }

  /** 문서에 실을 사실 하나를 더한다. 상한을 넘으면 FactBudgetError를 던진다. */
  charge(fact: object): void {
    this.#facts += 1;
    this.#characters += JSON.stringify(fact).length;
    if (this.#facts > this.#limits.facts || this.#characters > this.#limits.characters) throw new FactBudgetError();
  }
}
