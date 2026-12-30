/**
 * extract-js의 무의존 JS/TS 토크나이저다.
 *
 * 목적은 정적 브리지 호출 탐지이므로 완전한 문법이 아니라 브리지 API 인식에
 * 필요한 토큰 종류만 구분한다. 주석·공백은 건너뛰고, 문자열 리터럴은 해석된
 * 값을, 보간이 있는 템플릿은 값 없는 template 토큰으로 남긴다.
 */

/** 토큰의 어휘 종류다. */
export type JsTokenKind =
  | 'identifier'
  | 'keyword'
  | 'string'
  | 'template'
  | 'number'
  | 'punct'
  | 'other';

/** 소스 텍스트의 한 어휘다. line·column은 1부터 센다. */
export interface JsToken {
  readonly kind: JsTokenKind;
  /** 소스에 있던 원문이다. 유니코드 이스케이프를 쓴 식별자(`\u004d`)만 해석한 이름이다. */
  readonly text: string;
  /**
   * 리터럴로 확정된 문자열 값이다. string과 보간 없는 template에만 있다 —
   * `dynamic: false` 사실의 이름 후보로만 쓸 수 있다.
   */
  readonly value?: string;
  /** 소스 시작점부터의 문자 오프셋이다. */
  readonly offset: number;
  /** 원문 끝(배타적) 오프셋이다. `text`가 원문과 길이가 다른 이스케이프 식별자에만 있다(tokenEnd). */
  readonly end?: number;
  readonly line: number;
  readonly column: number;
}

const keywords = new Set([
  'await', 'async', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'finally',
  'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'of',
  'return', 'static', 'switch', 'throw', 'try', 'typeof', 'var', 'void',
  'while', 'yield', 'from', 'as', 'get', 'set',
]);

/**
 * 한 토큰으로 묶는 복합 구두점이다 — 긴 것부터 앞에 둬야 `===`가 `=`+`==`로
 * 쪼개지지 않는다. 비교 연산이 `=`로 보이면 스캐너가 대입으로 오인해 살아 있는
 * 바인딩을 지우므로 비교·대입·증감 연산자 전부를 포함한다.
 */
const multiCharPuncts = [
  '>>>=',
  '===', '!==', '>>>', '**=', '<<=', '>>=', '&&=', '||=', '??=',
  '=>', '?.', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
  '...',
];

/**
 * 정규식 리터럴이 시작될 수 있는 위치인지 추정한다.
 *
 * JS 문법상 나눗셈과 정규식은 앞 토큰으로만 구분된다 — 식별자·숫자·문자열·
 * `)`·`]`·`}` 뒤의 `/`는 나눗셈이다. 잘못 판정하면 `/` 이후가 문자열로 삼켜져
 * 위치가 어긋나므로 보수적으로 나눗셈 쪽으로 본다. 이름으로 쓰인 문맥 키워드(`get / 2`)도 피연산자다.
 * `of`도 이름일 수 있지만, for 머리의 구분자(`loopOf`)면 뒤에 식이 시작된다(`for (x of /re/…)`).
 */
function isRegexPosition(previous: JsToken | undefined, loopOf: boolean): boolean {
  if (previous === undefined) return true;
  if (previous.kind === 'keyword' && nameLikeKeywords.has(previous.text)) return false;
  if (previous.kind === 'keyword' && previous.text === 'of') return loopOf;
  if (previous.kind === 'identifier' || previous.kind === 'number' ||
    previous.kind === 'string' || previous.kind === 'template') {
    return false;
  }
  if (previous.kind === 'punct' &&
    (previous.text === ')' || previous.text === ']' || previous.text === '}' ||
      // `count++ / total`의 `/`는 나눗셈이다 — 증감 뒤를 정규식 위치로 보면
      // 뒤 텍스트가 통째로 삼켜진다.
      previous.text === '++' || previous.text === '--')) {
    return false;
  }
  return true;
}

/** 토큰 원문의 끝(배타적) 오프셋이다. */
export function tokenEnd(token: JsToken): number {
  return token.end ?? token.offset + token.text.length;
}

/** 닫히지 않는 JSX 후보를 하나씩 빼고 처음부터 다시 읽는 횟수 상한이다. 넘으면 그 뒤로는 JSX를 구분하지 않고 읽는다. */
const JSX_RETRY_LIMIT = 8;

/**
 * 파일 경로에 맞는 토크나이저다. `.ts`·`.mts`·`.cts`에는 JSX가 올 수 없으므로 `<T>`를 태그로 보지 않는다. 뒤쪽 문자열이나 주석의
 * `</T>`와 짝지으면 그 사이 코드가 글자로 사라진다.
 */
export function jsTokenizerFor(path: string): (source: string) => JsToken[] {
  return /\.[mc]?ts$/.test(path) ? (source) => tokenizeOnce(source, undefined) : tokenizeJsSource;
}

/**
 * 소스를 토큰 열로 바꾼다. 해석 불가 구간도 위치를 보존한 채 other로 남긴다.
 *
 * JSX의 글자는 코드가 아니므로 토큰으로 내지 않는다. 그 안의 따옴표·백틱·`//`·`/*`가 뒤 코드를 삼키지 않는다. 태그가 끝까지 짝이 맞지
 * 않으면(깨진 코드, 태그처럼 보인 타입) 그 `<`를 태그로 보지 않고 다시 읽는다. 다시 읽는 횟수가 상한에 닿으면 실패한 요소부터
 * JSX를 구분하지 않는다. 그 앞에서 이미 짝이 맞은 요소의 글자는 여전히 코드가 아니다.
 */
export function tokenizeJsSource(source: string): JsToken[] {
  const closers = new ClosingTags(source);
  const rejected = new Set<number>();
  let limit = Infinity;
  for (;;) {
    const jsx = new JsxScan(source, closers, rejected, limit);
    const tokens = tokenizeOnce(source, jsx);
    if (jsx.failedAt === undefined) return tokens;
    if (rejected.size < JSX_RETRY_LIMIT) rejected.add(jsx.failedAt);
    else limit = jsx.outermostStart(jsx.failedAt);
  }
}

/** JSX 문맥 하나로 소스를 끝까지 읽는다. 문맥이 실패하면(`jsx.failedAt`) 거기서 멈춘다. `jsx`가 없으면 JSX가 없는 소스로 읽는다. */
function tokenizeOnce(source: string, jsx: JsxScan | undefined): JsToken[] {
  const tokens: JsToken[] = [];
  // 템플릿 보간 안 정규식 후보의 실패 경로를 원문 전체에서 함께 기억한다(템플릿이 많은 긴 한 줄도 선형이다).
  const regexMemo = new RegexFailureMemo(source.length);
  let index = 0;
  let line = 1;
  let columnOffset = 0;
  let byteColumn = 1;
  // 토큰마다 조건부 스프레드로 임시 객체를 만들면 추출 시간의 큰 몫을 차지한다 —
  // 키 집합과 순서가 같은 고정 리터럴 두 개로 만든다.
  const push = (kind: JsTokenKind, start: number, startLine: number,
    startColumn: number, value?: string): void => {
    const text = source.slice(start, index);
    tokens.push(value === undefined
      ? { kind, text, offset: start, line: startLine, column: startColumn }
      : { kind, text, value, offset: start, line: startLine, column: startColumn });
  };
  const advance = (end: number): void => {
    while (index < end) {
      if (breaksLine(source, index)) line++;
      index++;
    }
  };
  // for 머리의 `of` 구분자는 정규식 판정에 쓰고, 스캐너도 같은 결과를 읽는다(loopSeparators).
  const loops = new LoopSeparatorScan();
  separatorTables.set(tokens, loops.found);
  while (index < source.length) {
    // 어휘 분기가 index를 한 번에 옮겨도, 위치 계산은 원문을 한 번만 훑는다.
    while (columnOffset < index) {
      const point = source.codePointAt(columnOffset)!;
      byteColumn = breaksLine(source, columnOffset) ? 1 : byteColumn + (point > 0xffff ? 4 : point >= 0x800 ? 3 : point >= 0x80 ? 2 : 1);
      columnOffset += point > 0xffff ? 2 : 1;
    }
    const start = index;
    const startLine = line;
    const startColumn = byteColumn;
    const char = source[index]!;
    const step = jsx?.next(tokens, index, loops.found.has(tokens.length - 1));
    if (step !== undefined) {
      advance(step.end);
      if (step.kind !== undefined) {
        push(step.kind, start, startLine, startColumn, step.value);
        if (step.kind === 'punct') loops.note(tokens, tokens.length - 1);
        jsx!.note(tokens, start);
        if (jsx!.failedAt !== undefined) return tokens;
      }
      continue;
    }
    if (jsx?.failedAt !== undefined) return tokens;
    if (isWhitespace(char)) {
      advance(index + 1);
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      while (index < source.length && !isLineTerminator(source[index])) index++;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      advance(close === -1 ? source.length : close + 2);
      continue;
    }
    if (char === '/' && !isJsxEnd(tokens.at(-1)) && jsx?.closesTag(tokens, index) !== true &&
      isRegexPosition(tokens.at(-1), loops.found.has(tokens.length - 1))) {
      // 정규식 본문을 훑는다. 문자 클래스 안의 `/`는 종료가 아니다.
      let cursor = index + 1;
      let inClass = false;
      while (cursor < source.length) {
        const c = source[cursor]!;
        if (c === '\\') cursor += 2;
        else if (c === '[') { inClass = true; cursor++; }
        else if (c === ']') { inClass = false; cursor++; }
        else if (c === '/' && !inClass) { cursor++; break; }
        else if (isLineTerminator(c)) break;
        else cursor++;
      }
      advance(cursor);
      push('other', start, startLine, startColumn);
      continue;
    }
    // 리터럴 읽기가 끝 위치를 잘못 주더라도 한 글자는 전진해 같은 위치를 다시 읽지 않는다.
    if (char === '\'' || char === '"') {
      const value = readQuoted(source, index, char);
      advance(Math.max(value.end, start + 1));
      if (value.closed) push('string', start, startLine, startColumn, value.text);
      else push('other', start, startLine, startColumn);
      continue;
    }
    if (char === '`') {
      const template = readTemplate(source, index, regexMemo);
      advance(Math.max(template.end, start + 1));
      push('template', start, startLine, startColumn, template.value);
      continue;
    }
    // 비공개 이름(`#default`, `#C`)은 `#`까지 이름 하나다. 예약어나 바깥 바인딩과 철자가 같아도 관계없다.
    const hidden = char === '#' ? readIdentifier(source, index + 1) : undefined;
    if (hidden?.valid === true) {
      index = hidden.end;
      tokens.push({ kind: 'identifier', text: `#${hidden.name}`, offset: start, ...(hidden.escaped ? { end: index } : {}), line: startLine, column: startColumn });
      continue;
    }
    const word = readIdentifier(source, index);
    if (word !== undefined) {
      index = word.end;
      if (!word.escaped) {
        // 멤버 접근 뒤의 낱말(`range.from`·`module.default`)은 예약어와 같아도 속성 이름이다.
        const property = ['.', '?.'].includes(tokens.at(-1)?.text ?? '');
        push(!property && keywords.has(word.name) ? 'keyword' : 'identifier', start, startLine, startColumn);
        loops.note(tokens, tokens.length - 1);
      } else if (word.valid) {
        // 이스케이프로 쓴 예약어는 키워드로 동작하지 않는다 — 이름으로만 읽는다.
        tokens.push({ kind: 'identifier', text: word.name, offset: start, end: index, line: startLine, column: startColumn });
      } else {
        // 해석하지 못하는 이스케이프가 든 이름은 통째로 보류한다 — 앞뒤 조각을 다른 이름으로 읽지 않는다.
        push('other', start, startLine, startColumn);
      }
      continue;
    }
    if (char >= '0' && char <= '9') {
      numericLiteral.lastIndex = index;
      index += numericLiteral.exec(source)![0].length;
      push('number', start, startLine, startColumn);
      continue;
    }
    // `.5`·`.25e-3`는 숫자 하나다. 점을 따로 두면 멤버 접근으로 읽힌다.
    if (char === '.' && isDigit(source[index + 1])) {
      leadingDotDecimal.lastIndex = index;
      index += leadingDotDecimal.exec(source)![0].length;
      push('number', start, startLine, startColumn);
      continue;
    }
    // `flag?.5:1`의 `?.`은 선택 접근이 아니라 삼항의 `?`와 숫자다.
    const multi = multiCharPuncts.find((punct) => source.startsWith(punct, index) && !(punct === '?.' && isDigit(source[index + 2])));
    if (multi !== undefined) {
      advance(index + multi.length);
      push('punct', start, startLine, startColumn);
      loops.note(tokens, tokens.length - 1);
      continue;
    }
    if (isPunct(char)) {
      if (char === '<') jsx?.noteAngle(index);
      index++;
      push('punct', start, startLine, startColumn);
      loops.note(tokens, tokens.length - 1);
      continue;
    }
    index++;
    push('other', start, startLine, startColumn);
  }
  jsx?.finish();
  return tokens;
}

/**
 * 이름마다 마지막 닫는 태그의 위치다. 닫히지 않는 `<T>`를 태그로 읽지 않는 데 쓴다. 태그 후보가 처음 나올 때 한 번만 모은다. 공백과
 * 주석은 태그를 읽을 때와 같은 규칙으로 지난다.
 */
class ClosingTags {
  readonly #source: string;
  #last: Map<string, number> | undefined;

  /** @param source 닫는 태그를 찾을 원문이다. */
  constructor(source: string) {
    this.#source = source;
  }

  /** 위치 `at` 뒤에 `name`의 닫는 태그가 있는지 본다. */
  follows(name: string, at: number): boolean {
    this.#last ??= this.#collect();
    return (this.#last.get(name) ?? -1) > at;
  }

  #collect(): Map<string, number> {
    const source = this.#source;
    const trivia = new TagTrivia(source);
    const last = new Map<string, number>();
    for (let start = source.indexOf('<'); start !== -1; start = source.indexOf('<', start + 1)) {
      const slash = trivia.end(start + 1);
      if (source[slash] !== '/') continue;
      const from = trivia.end(slash + 1);
      const name = readAt(tagName, source, from) ?? '';
      if (source[trivia.end(from + name.length)] === '>') last.set(name, start);
    }
    return last;
  }
}

/** 태그 이름이다(`Card`, `A.B`, `svg:path`, `my-element`). */
const tagName = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}.:-]*/uy;

/** 속성 이름이다(`onPress`, `aria-label`, `xlink:href`). */
const attributeName = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}:-]*/uy;

/** 여는 태그의 이름 뒤에 올 수 있는 글자다(`>`, `/>`, 타입 인수, `{...rest}`, 속성 이름). */
const afterTagName = /[>/<{$_\p{ID_Start}]/uy;

/** 제네릭 화살표의 매개변수 목록과 반환 타입(`<T>(x: T): T => …`)을 앞에서 읽는 글자 수 상한이다. */
const GENERIC_ARROW_LIMIT = 512;

/** 태그가 시작되는지 앞을 볼 때 타입 인수(`<List<Item> …`)를 읽는 글자 수 상한이다. */
const TAG_TYPE_LIMIT = 512;

/** JSX 요소를 끝내는 `>` 토큰이다. */
const jsxEnds = new WeakSet<JsToken>();

/** JSX 요소를 여는 `<` 토큰마다 그 요소를 끝내는 토큰의 위치다. */
const jsxElements = new WeakMap<JsToken, number>();

/** JSX 자식과 속성에서 식을 담는 `{` 토큰이다. */
const jsxContainers = new WeakSet<JsToken>();

/** JSX 속성 이름 토큰이다. */
const jsxAttributeNames = new WeakSet<JsToken>();

/** 토큰이 JSX 속성 이름인지 본다. `<Preview camera={…} />`의 `camera`는 같은 이름의 변수를 읽지도 바꾸지도 않는다. */
export function isJsxAttributeName(token: JsToken): boolean {
  return jsxAttributeNames.has(token);
}

/** 토큰이 JSX 요소를 끝내는 `>`인지 본다. 뒤의 `/`는 나눗셈이다. */
function isJsxEnd(token: JsToken | undefined): boolean {
  return token !== undefined && jsxEnds.has(token);
}

/** 토큰이 여는 JSX 요소의 마지막 토큰 위치다. JSX 요소를 열지 않으면 undefined다. */
export function jsxElementEnd(token: JsToken): number | undefined {
  return jsxElements.get(token);
}

/** 토큰이 JSX 자식이나 속성의 식을 담는 `{`인지 본다. 블록도 객체 리터럴도 아니다. */
export function isJsxContainer(token: JsToken): boolean {
  return jsxContainers.has(token);
}

/** 고정 위치 정규식 `pattern`이 `at`에서 읽은 글자다. 맞지 않으면 undefined다. */
function readAt(pattern: RegExp, source: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(source)?.[0];
}

/** `at`에서 시작하는 주석의 끝(배타적)이다. 주석이 아니거나 닫히지 않은 `/*`면 undefined다. */
function commentEnd(source: string, at: number): number | undefined {
  if (source[at] !== '/') return undefined;
  if (source[at + 1] === '/') {
    let end = at + 2;
    while (end < source.length && !isLineTerminator(source[end])) end++;
    return end;
  }
  const close = source[at + 1] === '*' ? source.indexOf('*/', at + 2) : -1;
  return close === -1 ? undefined : close + 2;
}

/** 공백만 지난 위치다. */
function skipWhitespace(source: string, at: number): number {
  while (at < source.length && isWhitespace(source[at]!)) at++;
  return at;
}

/**
 * 태그 안의 공백과 주석을 지난다. `<//`나 `</*`가 되풀이되는 글자에서는 여러 `<`가 같은 주석 안을 가리킨다. `<`마다 주석 끝까지 다시
 * 읽으면 이차 시간이 들므로, 마지막으로 읽은 줄 주석과 블록 주석의 구간, 주석 끝마다 이어지는 공백과 주석이 끝나는 위치를 기억한다.
 */
class TagTrivia {
  readonly #source: string;
  /** 마지막으로 읽은 줄 주석과 블록 주석이다. `from`부터 `until`까지에서 시작하는 같은 종류의 주석은 같은 곳(`end`)에서 끝난다. */
  readonly #comments = { line: { from: 0, until: -1, end: undefined as number | undefined }, block: { from: 0, until: -1, end: undefined as number | undefined } };
  /** 주석이 끝난 위치마다 이어지는 공백과 주석까지 지난 위치다. */
  readonly #rests = new Map<number, number>();

  /** @param source 읽을 원문이다. */
  constructor(source: string) {
    this.#source = source;
  }

  /** 위치 `at`부터 공백과 주석을 지난 위치다. */
  end(at: number): number {
    const from = skipWhitespace(this.#source, at);
    const end = this.#commentEnd(from);
    return end === undefined ? from : this.#rest(end);
  }

  /** `at`에서 시작하는 주석의 끝이다. */
  #commentEnd(at: number): number | undefined {
    const source = this.#source;
    if (source[at] !== '/' || !['/', '*'].includes(source[at + 1] ?? '')) return undefined;
    const line = source[at + 1] === '/';
    const known = line ? this.#comments.line : this.#comments.block;
    if (at < known.from || at > known.until) {
      known.end = commentEnd(source, at);
      known.from = at;
      // 줄 주석은 줄 끝 앞 두 글자, 블록 주석은 닫는 `*/` 앞 두 글자까지다. 닫히지 않은 블록 주석은 뒤의 어느 `/*`도 닫히지 않는다.
      known.until = known.end === undefined ? source.length : known.end - (line ? 2 : 4);
    }
    return known.end;
  }

  /** 주석이 끝난 위치 `from`부터 이어지는 공백과 주석까지 지난 위치다. 지나온 주석 끝마다 결과를 남긴다. */
  #rest(from: number): number {
    const passed: number[] = [];
    let at = from;
    let end = this.#rests.get(at);
    while (end === undefined) {
      passed.push(at);
      const next = skipWhitespace(this.#source, at);
      const comment = commentEnd(this.#source, next);
      if (comment === undefined) end = next;
      else end = this.#rests.get(at = comment);
    }
    for (const boundary of passed) this.#rests.set(boundary, end);
    return end;
  }
}

/**
 * JSX 문맥 하나다. `tag`는 `<`부터 `>`까지, `children`은 여는 태그 뒤부터 닫는 태그까지, `code`는 `{…}` 안의 식이다. `start`는 그 태그나
 * 요소의 `<` 오프셋, `at`은 그 토큰 위치다. `nameEnd`는 태그 이름의 끝, `bodyStart`는 그 뒤 공백과 주석을 지난 위치다. `floor`는 이어진
 * `children`들을 감싼 다른 문맥의 스택 위치(없으면 -1)다.
 */
type JsxFrame =
  | { readonly kind: 'tag'; readonly name: string; readonly closing: boolean; readonly start: number; readonly at: number; angles: number; readonly nameEnd: number; readonly bodyStart: number }
  | { readonly kind: 'children'; readonly name: string; readonly start: number; readonly at: number; readonly floor: number }
  | { readonly kind: 'code'; depth: number };

/** JSX 문맥이 직접 읽은 한 단위다. `kind`가 없으면 토큰 없이 지나는 글자다. */
interface JsxStep { readonly end: number; readonly kind?: JsTokenKind; readonly value?: string }

/** 토큰화가 지금 JSX의 태그·글자·식 중 어디에 있는지 따라간다. 명시적 스택을 써서 깊은 중첩에서도 재귀하지 않는다. */
class JsxScan {
  /** 태그로 읽을 수 없었던 `<`의 오프셋이다. */
  failedAt: number | undefined;
  readonly #source: string;
  readonly #closers: ClosingTags;
  readonly #rejected: ReadonlySet<number>;
  readonly #limit: number;
  readonly #trivia: TagTrivia;
  readonly #frames: JsxFrame[] = [];
  /** 열린 요소의 스택 위치를 이름마다 안쪽 순으로 쌓은 것이다. 짝이 없는 닫는 태그가 스택을 훑지 않게 한다. */
  readonly #open = new Map<string, number[]>();
  /** JSX로 읽지 않은 여는 태그 모양의 이름이다. */
  readonly #plainTags = new Set<string>();

  /**
   * @param closers 원문의 닫는 태그다. @param rejected 태그로 보지 않을 `<`의 오프셋이다. @param limit 이 오프셋부터는 어떤 `<`도
   * 태그로 보지 않는다.
   */
  constructor(source: string, closers: ClosingTags, rejected: ReadonlySet<number>, limit: number) {
    this.#source = source;
    this.#closers = closers;
    this.#rejected = rejected;
    this.#limit = limit;
    this.#trivia = new TagTrivia(source);
  }

  /** 실패했을 때 열려 있던 가장 바깥 요소의 오프셋이다. 그 앞의 코드는 이 실패와 관계없이 읽혔다. */
  outermostStart(failedAt: number): number {
    const outer = this.#frames[0];
    return outer === undefined || outer.kind === 'code' ? failedAt : Math.min(outer.start, failedAt);
  }

  /** 일반 코드로 읽은 `<`(오프셋 `at`)가 여는 태그 모양이면 그 이름을 남긴다. 뒤의 닫는 태그를 알아보는 데 쓴다. */
  noteAngle(at: number): void {
    const name = readAt(tagName, this.#source, at + 1) ?? '';
    const after = skipWhitespace(this.#source, at + 1 + name.length);
    if (name === '' ? this.#source[at + 1] === '>' : readAt(afterTagName, this.#source, after) !== undefined) this.#plainTags.add(name);
  }

  /**
   * 일반 코드에서 위치 `at`의 `/`가 앞 토큰 `<`에 붙어 닫는 태그(`</Text>`, `</>`)를 여는지 본다. 짝이 맞지 않거나 `if (…)` 뒤라 JSX로
   * 읽지 못한 요소의 것이다. 값 뒤의 `<`이고 그런 여는 태그가 앞에 없으면 `n</a+/.source.length`처럼 비교 뒤의 정규식이다.
   */
  closesTag(tokens: readonly JsToken[], at: number): boolean {
    const previous = tokens.at(-1);
    if (previous?.text !== '<' || tokenEnd(previous) !== at) return false;
    // 피연산자 자리의 `<`는 비교가 아니다.
    if (isRegexPosition(tokens.at(-2), false)) return true;
    const name = readAt(tagName, this.#source, at + 1) ?? '';
    return this.#plainTags.has(name) && this.#source[this.#trivia.end(at + 1 + name.length)] === '>';
  }

  /** 위치 `at`의 `<`를 태그로 읽어 볼 수 있는지다. 앞선 읽기에서 실패한 자리면 아니다. */
  #mayOpen(at: number): boolean {
    return at < this.#limit && !this.#rejected.has(at);
  }

  /** 위치 `at`에서 JSX 규칙으로 읽을 단위를 돌려준다. 일반 코드로 읽을 자리면 undefined다. `loopOf`는 앞 토큰이 for 머리의 `of`인지다. */
  next(tokens: readonly JsToken[], at: number, loopOf: boolean): JsxStep | undefined {
    const frame = this.#frames.at(-1);
    const char = this.#source[at]!;
    if (frame?.kind === 'children') {
      if (char === '{') return { end: at + 1, kind: 'punct' };
      if (char === '<' && this.#mayOpen(at) && this.#opensChild(at)) return { end: at + 1, kind: 'punct' };
      let end = at + 1;
      while (end < this.#source.length && this.#source[end] !== '{' && this.#source[end] !== '<') end++;
      return { end };
    }
    if (frame?.kind === 'tag') return this.#nextInTag(frame, tokens, at);
    if (char === '{' || char === '}') return frame === undefined ? undefined : { end: at + 1, kind: 'punct' };
    if (char !== '<' || !this.#mayOpen(at) || !isRegexPosition(tokens.at(-1), loopOf) || !this.#opensElement(at)) return undefined;
    return { end: at + 1, kind: 'punct' };
  }

  /** `next`가 낸 토큰(원문 위치 `start`)을 문맥에 반영한다. */
  note(tokens: readonly JsToken[], start: number): void {
    const at = tokens.length - 1;
    const token = tokens[at]!;
    const frame = this.#frames.at(-1);
    if (frame?.kind === 'code' && token.text !== '<') {
      if (token.text === '{') frame.depth++;
      else if (--frame.depth === 0) this.#frames.pop();
    } else if (token.kind === 'identifier') {
      if (frame?.kind === 'tag' && start >= frame.nameEnd) jsxAttributeNames.add(token);
    } else if (token.text === '{') {
      jsxContainers.add(token);
      this.#frames.push({ kind: 'code', depth: 1 });
    } else if (token.text === '<') {
      if (frame?.kind === 'tag' && (frame.angles > 0 || tokens[at - 1]!.text !== '=')) frame.angles++;
      else this.#openTag(start, at);
    } else if (token.text === '>' && frame?.kind === 'tag') {
      if (frame.angles > 0) frame.angles--;
      else this.#closeTag(frame, tokens, at);
    }
  }

  /** 소스 끝까지 닫히지 않은 요소가 있으면 가장 바깥 것을 실패로 남긴다. */
  finish(): void {
    const outer = this.#frames[0];
    if (outer !== undefined && outer.kind !== 'code') this.failedAt = outer.start;
  }

  /** 태그 안에서 읽을 단위다. 태그에 올 수 없는 글자를 만나면 실패로 남긴다. */
  #nextInTag(frame: JsxFrame & { kind: 'tag' }, tokens: readonly JsToken[], at: number): JsxStep | undefined {
    const source = this.#source;
    const char = source[at]!;
    if (char === '<' || char === '>' || char === '{') {
      const opens = char !== '<' || frame.angles > 0 || frame.bodyStart === at ||
        (tokens.at(-1)?.text === '=' && this.#mayOpen(at) && this.#opensChild(at));
      return opens ? { end: at + 1, kind: 'punct' } : this.#fail(frame);
    }
    if (isWhitespace(char) || (char === '/' && ['/', '*'].includes(source[at + 1] ?? '')) || frame.angles > 0) return undefined;
    if (char === '/') return { end: at + 1, kind: 'other' };
    if (char === '"' || char === "'") {
      // 속성 문자열에는 이스케이프가 없고 줄이 바뀔 수 있다.
      const close = source.indexOf(char, at + 1);
      return close === -1 ? this.#fail(frame) : { end: close + 1, kind: 'string', value: source.slice(at + 1, close) };
    }
    if (['.', ':', '-', '='].includes(char)) return { end: at + 1, kind: 'punct' };
    if (isDigit(char)) return undefined;
    // 속성 이름은 예약어와 같아도(`in`, `for`, `class`) 이름이다.
    const word = readIdentifier(source, at);
    return word === undefined || word.escaped ? this.#fail(frame) : { end: word.end, kind: 'identifier' };
  }

  /** 태그를 읽지 못했다고 남긴다. 다시 읽을 때 그 `<`는 태그가 아니다. */
  #fail(frame: { readonly start: number }): undefined {
    this.failedAt = frame.start;
    return undefined;
  }

  /** `<`(오프셋 `start`, 토큰 위치 `at`)가 연 태그를 쌓는다. */
  #openTag(start: number, at: number): void {
    const from = this.#trivia.end(start + 1);
    const closing = this.#source[from] === '/';
    const nameFrom = closing ? this.#trivia.end(from + 1) : from;
    const name = readAt(tagName, this.#source, nameFrom) ?? '';
    const nameEnd = nameFrom + name.length;
    this.#frames.push({ kind: 'tag', name, closing, start, at, angles: 0, nameEnd, bodyStart: this.#trivia.end(nameEnd) });
  }

  /** 태그를 닫는 `>`(토큰 위치 `at`)를 반영한다. */
  #closeTag(tag: JsxFrame & { kind: 'tag' }, tokens: readonly JsToken[], at: number): void {
    this.#frames.pop();
    let element: { readonly at: number } = tag;
    if (tag.closing) {
      const parent = this.#frames.at(-1);
      const open = this.#open.get(tag.name)?.at(-1);
      // 짝이 없는 닫는 태그는 지나친다. 짝이 있으면 그 안에서 닫히지 않은 요소도 함께 닫는다.
      if (parent?.kind !== 'children' || open === undefined || open <= parent.floor) return;
      element = this.#frames[open] as JsxFrame & { kind: 'children' };
      for (let index = this.#frames.length - 1; index >= open; index--) this.#open.get((this.#frames[index] as { name: string }).name)!.pop();
      this.#frames.length = open;
    } else if (tokens[at - 1]!.text !== '/') {
      if (this.#closers.follows(tag.name, tokens[at]!.offset)) {
        const parent = this.#frames.at(-1);
        const index = this.#frames.push({ kind: 'children', name: tag.name, start: tag.start, at: tag.at,
          floor: parent?.kind === 'children' ? parent.floor : this.#frames.length - 1 }) - 1;
        const same = this.#open.get(tag.name);
        if (same === undefined) this.#open.set(tag.name, [index]);
        else same.push(index);
        return;
      }
      // 다른 요소 안의 닫히지 않는 태그(`<br>`)는 혼자 끝난 요소로 본다.
      if (this.#frames.at(-1)?.kind !== 'children') {
        this.failedAt = tag.start;
        return;
      }
    }
    jsxElements.set(tokens[element.at]!, at);
    jsxEnds.add(tokens[at]!);
  }

  /** 글자나 속성 값 자리의 `<`가 태그를 여는지 본다. 그 자리에는 비교가 없다. */
  #opensChild(at: number): boolean {
    const from = this.#trivia.end(at + 1);
    return ['/', '>'].includes(this.#source[from] ?? '') || readAt(tagName, this.#source, from) !== undefined;
  }

  /**
   * 피연산자 자리의 `<`가 JSX 요소를 여는지 앞을 조금만 보고 정한다. 타입 단언(`<T>x`)과 제네릭 화살표(`<T,>(x) => …`, `<T extends A>(…)`)는
   * 닫는 태그도 속성도 `/>`도 없다.
   */
  #opensElement(start: number): boolean {
    const source = this.#source;
    let at = this.#trivia.end(start + 1);
    const name = readAt(tagName, source, at) ?? '';
    // `<const T = 'a'>(…)`는 상수 타입 매개변수, `<T: Bound>(…)`는 Flow의 타입 매개변수다.
    if (name === 'const' || name.endsWith(':') || (name === '' && source[at] !== '>')) return false;
    at = this.#trivia.end(at + name.length);
    if (name !== '' && source[at] === '<') {
      const limit = Math.min(source.length, at + TAG_TYPE_LIMIT);
      let depth = 0;
      for (; at < limit; at++) {
        if (source[at] === '<') depth++;
        else if (source[at] === '>' && source[at - 1] !== '=' && --depth === 0) break;
      }
      if (at >= limit) return false;
      at = this.#trivia.end(at + 1);
    }
    for (let first = true; ; first = false) {
      const char = source[at];
      if (char === '>') return this.#closers.follows(name, at) && !(first && name !== '' && this.#startsGenericArrow(at + 1));
      if (char === '/') return source[this.#trivia.end(at + 1)] === '>';
      if (char === '{') return source.startsWith('...', this.#trivia.end(at + 1));
      const attribute = readAt(attributeName, source, at);
      if (attribute === undefined) return false;
      at = this.#trivia.end(at + attribute.length);
      if (source[at] === '=') return ['{', '"', "'", '<'].includes(source[this.#trivia.end(at + 1)] ?? '');
      if (first && attribute === 'extends' && !['>', '/'].includes(source[at] ?? '')) return false;
    }
  }

  /**
   * `<T>` 뒤(위치 `from`)가 화살표 함수나 함수 타입의 매개변수 목록(`(x: T) => x`, `(x: T): T => x`)인지 본다. 뒤쪽 문자열이나 주석에
   * `</T>`가 있어도 요소가 아니다. JSX 글자에는 `>`를 그대로 쓸 수 없으므로 `=>`로 가른다.
   */
  #startsGenericArrow(from: number): boolean {
    const source = this.#source;
    let at = this.#trivia.end(from);
    if (source[at] !== '(') return false;
    const limit = Math.min(source.length, at + GENERIC_ARROW_LIMIT);
    let depth = 0;
    for (; at < limit; at++) {
      if (source[at] === '(') depth++;
      else if (source[at] === ')' && --depth === 0) break;
    }
    if (at >= limit) return false;
    at = this.#trivia.end(at + 1);
    if (source[at] !== ':') return source.startsWith('=>', at);
    const arrow = source.slice(at, limit).search(/=>|<\/|;/);
    return arrow !== -1 && source.startsWith('=>', at + arrow);
  }
}

/**
 * 숫자로 시작하는 리터럴이다. `1e-3`의 부호는 지수의 것이고 `0x1e-3`은 뺄셈이다. 소수부나 지수, `n` 뒤의 점은 멤버 접근이다
 * (`3..valueOf()`, `1e3.x`, `1n.x`). 바로 붙은 글자는 잘못된 수의 일부로 함께 읽는다.
 */
const numericLiteral = /(?:0[xXbBoO][A-Za-z0-9_]*|[0-9][0-9_]*(?:n|(?:\.[0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?))[A-Za-z0-9_]*/y;

/** 점으로 시작하는 소수 리터럴이다(지수와 숫자 구분자 `_` 포함). */
const leadingDotDecimal = /\.[0-9][0-9_]*(?:[eE][+-]?[0-9][0-9_]*)?/y;

/** 값의 이름으로 쓰일 수 있고, 키워드로 쓰여도 뒤에 정규식이 오지 않는 낱말이다. */
const nameLikeKeywords = new Set(['async', 'from', 'as', 'get', 'set', 'static', 'let']);

/** for 머리에서 `of` 앞의 토큰이 반복 대상(이름·멤버·패턴·괄호·non-null `!`)을 끝내는지 본다. */
function endsLoopTarget(token: JsToken | undefined): boolean {
  if (token === undefined) return false;
  if (token.kind === 'keyword') return token.text === 'of' || (token.text !== 'let' && nameLikeKeywords.has(token.text));
  return token.kind === 'identifier' || (token.kind === 'punct' && [')', ']', '}', '!'].includes(token.text));
}

/** 뒤에 항상 타입이 이어지는 낱말이다. 이 낱말 바로 뒤의 `of`는 타입 이름이다. */
const typePrefixes = new Set(['keyof', 'typeof', 'readonly', 'unique', 'extends', 'new']);

/** 타입 인수를 받지 않는 타입 이름이다. 뒤의 `<`는 값의 비교다(`Platform.Version as number < 31`). */
export const plainTypeNames = new Set([
  'number', 'string', 'boolean', 'any', 'unknown', 'never', 'void', 'bigint', 'symbol', 'object', 'undefined', 'null', 'true', 'false',
  'this', 'const',
]);

/** 완결된 타입 뒤에서만 다음 타입을 잇는 낱말이다. 타입이 시작될 자리에서는 타입 이름이다(`x as as of xs`). */
const typeInfixes = new Set(['as', 'satisfies', 'is']);

/** 타입을 끝낼 수 있는 구두점이다. */
const typeEnds = new Set([')', ']', '}', '>', '>>', '>>>']);

/** for 머리의 단언 타입(그 앞 토큰 위치 `opener`)이 위치 `at`의 토큰에서 끝날 수 있는지 본다. */
function endsLoopType(tokens: readonly JsToken[], opener: number, at: number): boolean {
  const { kind, text } = tokens[at]!;
  if (at === opener) return false;
  if (kind === 'punct') return typeEnds.has(text);
  const before = tokens[at - 1]!;
  // 점 뒤의 낱말은 한정 이름의 속성이다(`typeof item.is`).
  if (['.', '?.'].includes(before.text)) return true;
  // `typeof` 뒤의 낱말은 값의 이름이다(`x as typeof keyof of xs`).
  if (before.text === 'typeof' && !['.', '?.'].includes(tokens[at - 2]?.text ?? '')) return true;
  if (typeInfixes.has(text)) return at === opener + 1 || typePrefixes.has(before.text) || (before.kind === 'punct' && !typeEnds.has(before.text));
  return !typePrefixes.has(text);
}

/** 반복 대상의 단언 타입 안에도 올 수 없는 연산자다. `<…>` 안에서도 타입이 아니다. 최상위에 있으면 그 머리는 `for (초기식; 조건; 갱신)`이다. */
const loopOperators = new Set([
  ';', '=', '+', '*', '/', '%', '**', '&&', '||', '??', '==', '===', '!=', '!==', '<=', '>=', '++', '--', '^', '~',
  '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=',
]);

/** 타입에는 올 수 있지만 반복 대상에는 올 수 없는 연산자다. */
const loopValueOperators = new Set(['-', '&', '|', '?', '=>']);

/** 연 괄호 하나의 상태다. */
interface LoopGroup {
  /** for 머리의 여는 괄호인지다. */
  readonly loop: boolean;
  /** 구분자를 지났거나 for-of 머리가 아니라고 정했는지다. */
  settled: boolean;
  /** 최상위 단언(`as T`)이나 주석의 타입 안이면 그 타입을 연 토큰의 위치다. 아니면 -1이다. */
  type: number;
  /** 그 타입이나 값의 타입 인수(`box<A, B>()`)에서 열린 `<` 수다. */
  angles: number;
  /** 아직 `?`를 만나지 않은 조건 타입의 `extends` 수다. */
  conditions: number;
}

/**
 * 토큰을 차례로 받아 for 머리마다 `of` 구분자 하나를 찾는다. 반복 대상에는 단언(`x as Box<string>`)이 붙을 수 있고, 대입·연산자가
 * 나온 머리의 `of`는 이름이다(`for (let i = +!of / 2; …)`). 토큰마다 한 번만 보므로 선형이다.
 */
class LoopSeparatorScan {
  readonly found = new Set<number>();
  readonly #groups: LoopGroup[] = [];

  /** 위치 `at`의 토큰을 반영한다. */
  note(tokens: readonly JsToken[], at: number): void {
    const { kind, text } = tokens[at]!;
    const before = tokens[at - 1];
    if (kind === 'punct' && (text === ')' || text === ']' || text === '}')) {
      this.#groups.pop();
      return;
    }
    const group = this.#groups.at(-1);
    if (group?.loop === true && !group.settled) this.#noteHeader(group, tokens, at);
    if (kind === 'punct' && (text === '(' || text === '[' || text === '{')) {
      const head = before?.text === 'await' ? tokens[at - 2] : before;
      this.#groups.push({ loop: text === '(' && head?.kind === 'keyword' && head.text === 'for', settled: false, type: -1, angles: 0, conditions: 0 });
    }
  }

  /** for 머리 최상위의 토큰 하나를 반영한다. */
  #noteHeader(group: LoopGroup, tokens: readonly JsToken[], at: number): void {
    const { kind, text } = tokens[at]!;
    const before = tokens[at - 1]!;
    const typed = group.type !== -1;
    if (kind === 'punct') {
      if (text === '<' || text === '<<') {
        if (comparesAfter(tokens, at - 1, group.type, group.angles > 0)) group.settled = true;
        group.angles += text.length;
      } else if (/^>+$/.test(text)) {
        // 짝이 없는 `>`는 비교다. 반복 대상에는 올 수 없다.
        group.angles -= text.length;
        if (group.angles < 0) group.settled = true;
      } else if (text === '?' && (typed ? endsLoopType(tokens, group.type, at - 1) : group.angles > 0)) {
        // `extends`가 없는 `?`는 조건 타입이 아니라 값의 삼항이다(`3 < 1 ? 0 : 3 > of`).
        if (--group.conditions < 0) group.settled = true;
      } else if (loopOperators.has(text) || (group.angles === 0 && (text === ',' || (!typed && loopValueOperators.has(text)))) ||
        (text === '!' && !endsLoopTarget(before))) group.settled = true;
      else if (text === ':' && !typed && group.angles === 0) group.type = at;
      return;
    }
    if (text === 'extends' && before.text !== '.') group.conditions++;
    if (group.angles === 0 && kind === 'keyword' && (text === 'in' || text === 'instanceof')) group.settled = true;
    if (group.settled || group.angles > 0 || !(typed ? endsLoopType(tokens, group.type, at - 1) : endsLoopTarget(before))) return;
    if (kind === 'keyword' && text === 'of') {
      group.settled = true;
      this.found.add(at);
    } else if (text === 'as' || text === 'satisfies') {
      group.type = at;
      group.conditions = 0;
    }
  }
}

/**
 * 위치 `at`의 값이나 타입(그 타입을 연 위치 `opener`, 값이면 -1) 뒤의 `<`가 타입 인수가 아니라 비교인지 본다. 괄호·인덱스·호출로
 * 끝난 값은 타입 인수를 받을 수 있고(`(box)<string>()`), 끝난 타입과 타입 인수 안(`inside`)의 괄호는 받지 못한다.
 */
function comparesAfter(tokens: readonly JsToken[], at: number, opener: number, inside: boolean): boolean {
  const { kind, text } = tokens[at]!;
  if (kind === 'punct') return typeEnds.has(text) && (opener !== -1 || inside || text.startsWith('>'));
  if (kind === 'template') return opener !== -1 || inside;
  if (kind !== 'identifier' && kind !== 'keyword') return true;
  // 타입 인수를 받지 않는 타입 뒤다(`n as number < 3`). 한정 이름과 `typeof` 뒤의 이름은 값이라 받을 수 있다.
  return opener !== -1 && at !== opener && plainTypeNames.has(text) && !['.', 'typeof'].includes(tokens[at - 1]!.text);
}

/** 토큰 열마다 찾은 for-of 구분자 위치다. */
const separatorTables = new WeakMap<readonly JsToken[], ReadonlySet<number>>();

/** 토큰 열의 for-of 구분자 위치다. 어휘 분석이 이미 찾았으면 그 결과를 쓴다. */
export function loopSeparators(tokens: readonly JsToken[]): ReadonlySet<number> {
  let found = separatorTables.get(tokens);
  if (found === undefined) {
    const scan = new LoopSeparatorScan();
    for (let at = 0; at < tokens.length; at++) scan.note(tokens, at);
    found = scan.found;
    separatorTables.set(tokens, found);
  }
  return found;
}

/** ASCII 숫자 한 글자인지 본다. */
function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

/**
 * 위치 `start`의 식별자를 코드 포인트 단위로 읽는다. 식별자가 아니면 undefined다.
 *
 * ECMAScript의 ID_Start·ID_Continue와 `$`·`_`·ZWNJ·ZWJ, 유니코드 이스케이프를 받는다. ASCII만 이름으로 읽으면
 * `가NativeModules`나 `Camera한글`이 다른 이름의 조각으로 갈라져 없는 접근을 만든다. `valid`는 이스케이프가 모두 이름에
 * 올 수 있는 글자로 해석됐는지다.
 */
function readIdentifier(source: string, start: number):
  { readonly end: number; readonly name: string; readonly escaped: boolean; readonly valid: boolean } | undefined {
  let cursor = start;
  let pieces = '';
  let copied = start;
  let escaped = false;
  let valid = true;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (isIdentifierPart(char)) {
      if (cursor === start && char >= '0' && char <= '9') return undefined;
      cursor++;
      continue;
    }
    if (char === '\\') {
      if (source[cursor + 1] !== 'u') break;
      const cooked = cookEscape(source, cursor);
      // 해석하지 못한 이스케이프(`\u{`·`\u00`)는 cookEscape가 `u` 한 글자로 돌려주고 두 글자만 지난다.
      const recognized = cooked.end > cursor + 2;
      valid &&= recognized && (cursor === start ? identifierStart : identifierPart).test(cooked.text);
      pieces += source.slice(copied, cursor) + cooked.text;
      escaped = true;
      cursor = cooked.end;
      copied = cursor;
      continue;
    }
    if (char.charCodeAt(0) < 0x80) break;
    const point = String.fromCodePoint(source.codePointAt(cursor)!);
    if (!(cursor === start ? identifierStart : identifierPart).test(point)) break;
    cursor += point.length;
  }
  return cursor === start ? undefined
    : { end: cursor, name: escaped ? pieces + source.slice(copied, cursor) : source.slice(start, cursor), escaped, valid };
}

/** 식별자를 시작할 수 있는 코드 포인트 하나다. */
const identifierStart = /^[$_\p{ID_Start}]$/u;

/** 식별자를 이을 수 있는 코드 포인트 하나다. */
const identifierPart = /^[$_\u200c\u200d\p{ID_Continue}]$/u;

/** ECMAScript 공백과 줄 끝 글자다(BOM 포함). */
function isWhitespace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\v' || char === '\f' ||
    (char.charCodeAt(0) >= 0x80 && /\s/u.test(char));
}

/** 그 글자 뒤에서 새 줄이 시작되는지 본다. CRLF는 `\n`에서 한 번만 센다. */
function breaksLine(source: string, index: number): boolean {
  return isLineTerminator(source[index]) && !(source[index] === '\r' && source[index + 1] === '\n');
}

/** ASCII 식별자 후속 문자다. */
function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/** 단일 문자로 읽는 구두점이다. */
function isPunct(char: string): boolean {
  return /[()[\]{}<>:;,.=!&|?+\-*%^~@#]/.test(char);
}

/** 따옴표 문자열을 읽어 해석된 값과 끝 위치를 돌려준다. */
function readQuoted(
  source: string,
  start: number,
  quote: string,
): { readonly end: number; readonly closed: boolean; readonly text: string } {
  let cursor = start + 1;
  let text = '';
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === '\\') {
      const escaped = cookEscape(source, cursor);
      text += escaped.text;
      // 이스케이프 해석이 커서를 되돌리거나 세우면 같은 위치를 끝없이 다시 읽는다.
      cursor = Math.max(escaped.end, cursor + 1);
      continue;
    }
    if (char === quote) return { end: cursor + 1, closed: true, text };
    // U+2028·U+2029는 문자열 리터럴 안에 그대로 올 수 있다(ES2019).
    if (char === '\n' || char === '\r') return { end: cursor, closed: false, text };
    text += char;
    cursor++;
  }
  return { end: cursor, closed: false, text };
}

/**
 * 백틱 템플릿을 읽는다.
 *
 * 보간 `${...}`이 있으면 이름을 정적으로 확정할 수 없으므로 value를 두지
 * 않는다. 중첩 템플릿·중괄호 깊이를 세어 종료 백틱을 정확히 찾는다.
 */
function readTemplate(
  source: string,
  start: number,
  regexMemo: RegexFailureMemo,
): { readonly end: number; readonly value?: string } {
  let cursor = start + 1;
  let interpolated = false;
  let text = '';
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === '\\') {
      const escaped = cookEscape(source, cursor);
      text += escaped.text;
      cursor = Math.max(escaped.end, cursor + 1);
      continue;
    }
    if (char === '`') {
      return { end: cursor + 1, ...(interpolated ? {} : { value: text }) };
    }
    if (char === '$' && source[cursor + 1] === '{') {
      interpolated = true;
      cursor = skipInterpolation(source, cursor + 2, regexMemo);
      continue;
    }
    text += char;
    cursor++;
  }
  return { end: cursor, ...(interpolated ? {} : { value: text }) };
}

/**
 * 보간 본문에서 바로 앞 코드가 끝난 모양이다 — 다음 `/`가 정규식 리터럴의 시작인지 가른다. `value`는 값이 끝난
 * 자리(이름·숫자·리터럴·닫는 괄호·증감·`>`·`<` 뒤, valueEndingCharacter)라 `/`가 나눗셈이고, `operator`는 값이 시작될
 * 자리(보간 시작·그 밖의 연산자·여는 괄호·식 앞 예약어 뒤)라 정규식이며, `dot`은 속성·private 이름이 올 자리(`.`·`#` 뒤)라
 * 그 뒤 예약어도 이름이다.
 */
type InterpolationPrevious = 'value' | 'operator' | 'dot';

/**
 * 뒤에 식이 오는 예약어다 — 이 낱말 뒤의 `/`는 정규식 리터럴이다(`typeof /x/`, `return /x/.test(s)`). 변수 이름이 될 수 없는
 * 예약어만 넣는다. 토크나이저의 keywords와 달리 문맥 키워드(`get`·`set`·`of`·`as`·`from`·`async`·`static`)와, async 함수·생성기
 * 밖에서는 이름인 `await`·`yield`는 넣지 않는다 — 보간 안에서는 대개 값 이름이라(`size.get / 2`, `var await;` 뒤 `` `${await / 2}` ``)
 * 그 뒤 `/`를 정규식으로 읽으면 나눗셈이 보간 끝을 삼킬 수 있다. 이 판정은 감싼 함수의 종류를 모른다.
 */
const expressionKeywords = new Set([
  'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'return', 'throw', 'typeof', 'void',
]);

/**
 * 닫히지 않은 정규식 후보가 지나간 (위치, 문자 클래스 안 여부)를 원문 하나에 대해 기억한다. 같은 위치·상태에서 훑으면
 * 결과가 같으므로 나중 후보가 그 자리에 닿으면 바로 닫히지 않는다고 판정한다 — 판정은 바꾸지 않고, 닫히지 않는 후보가
 * 많은 긴 한 줄(압축된 코드)에서 후보마다 줄 끝까지 다시 훑는 이차 시간만 없앤다. 자리마다 상태별로 많아야 한 번 표시한다.
 */
class RegexFailureMemo {
  /** 표시할 원문의 길이다. */
  private readonly length: number;
  /** 위치마다 1(클래스 밖)·2(클래스 안) 비트다. 첫 실패 때 만든다. */
  private marks: Uint8Array | undefined;

  /** @param length 표시할 원문의 길이다. */
  constructor(length: number) {
    this.length = length;
  }

  /** 그 위치·상태에서 시작한 훑기가 닫히지 않는다고 알려져 있는지 본다. */
  failsFrom(position: number, inClass: boolean): boolean {
    return this.marks !== undefined && (this.marks[position]! & (inClass ? 2 : 1)) !== 0;
  }

  /** 닫히지 않은 훑기가 그 위치를 그 상태로 지나갔다고 표시한다. */
  markFailed(position: number, inClass: boolean): void {
    this.marks ??= new Uint8Array(this.length);
    this.marks[position]! |= inClass ? 2 : 1;
  }
}

/** ECMAScript의 줄 끝 글자다. 줄 주석·정규식 리터럴이 넘지 못한다. */
function isLineTerminator(char: string | undefined): boolean {
  return char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';
}

/**
 * `start`의 `/`에서 정규식 리터럴을 읽어 같은 줄에서 닫히면 플래그 뒤 위치를, 닫히지 않으면 undefined를 돌려준다. 문자
 * 클래스 안의 `/`와 이스케이프한 글자는 끝이 아니다. 닫히지 않으면 같은 경로를 다시 따라가며 memo에 표시한다.
 */
function readRegexLiteral(source: string, start: number, memo: RegexFailureMemo): number | undefined {
  const walk = (mark: boolean): number | undefined => {
    let cursor = start + 1;
    let inClass = false;
    while (cursor < source.length && !memo.failsFrom(cursor, inClass)) {
      if (mark) memo.markFailed(cursor, inClass);
      const char = source[cursor]!;
      if (isLineTerminator(char) || (char === '\\' && (cursor + 1 >= source.length || isLineTerminator(source[cursor + 1])))) {
        return undefined;
      }
      if (char === '\\') {
        cursor += 2;
        continue;
      }
      if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '/' && !inClass) {
        cursor++;
        while (cursor < source.length && isIdentifierPart(source[cursor]!)) cursor++;
        return cursor;
      }
      cursor++;
    }
    return undefined;
  };
  const end = walk(false);
  if (end === undefined) walk(true);
  return end;
}

/**
 * 보간 본문에서 중괄호·따옴표·백틱·주석이 아닌 코드 한 단위를 읽고 다음 위치를 돌려준다 — 공백 하나, 낱말·숫자 하나,
 * 정규식 리터럴 하나, `++`·`--` 하나, 그 밖의 글자 하나다. frame.previous를 그 단위 뒤의 모양으로 바꾼다.
 *
 * 정규식 리터럴을 통째로 건너뛰는 것이 목적이다 — 그 안의 따옴표·백틱·중괄호·`//`(`` `${s.replace(/"/g, '')}` ``,
 * `/\//g`, `/{/`)를 문자열·템플릿·깊이·주석으로 읽으면 보간 끝을 놓쳐 템플릿이 파일 뒤쪽까지 이어졌고, 그 뒤 코드의
 * 사실과 계수가 조용히 사라졌다. 정규식인지는 토크나이저(isRegexPosition)처럼 앞 코드로 가르되 앞이 `operator` 자리
 * (InterpolationPrevious)이고 바로 뒤가 `>`가 아닐 때(`/>`는 JSX 자기 닫음 태그다)만 정규식 후보로 본다. 같은 줄에서
 * 닫히지 않는 후보는 나눗셈으로 보고(전과 같은 읽기다) 그 뒤를 값 뒤로 둔다 — 깨진 코드의 `/`가 줄 끝까지, 또는 다음 줄의
 * `/`까지 삼키지 않게 한다. 판정은 앞 코드와 그 위치부터 줄 끝까지의 글자로만 정해지므로(memo는 판정을 바꾸지 않는다) 같은
 * 템플릿 원문을 읽는 skipInterpolation과 templateInterpolationCode가 같은 경계를 찾는다.
 */
function readInterpolationCode(
  source: string,
  start: number,
  frame: { previous: InterpolationPrevious },
  memo: RegexFailureMemo,
): number {
  const char = source[start]!;
  if (char === ' ' || char === '\n' || char === '\t' || char === '\r' ||
    (char.charCodeAt(0) >= 0x80 && /\s/u.test(char))) {
    return start + 1;
  }
  if (isWordCharacter(char)) {
    let end = start + 1;
    while (end < source.length && isWordCharacter(source[end]!)) end++;
    // 속성·private 이름(`x.return`, `this.#new`)은 예약어여도 값이다.
    const word = source.slice(start, end);
    frame.previous = frame.previous !== 'dot' && expressionKeywords.has(word) ? 'operator' : 'value';
    return end;
  }
  // `/>`는 JSX 자기 닫음 태그의 끝이다 — 예약어 이름 속성(`<Fade in />`) 뒤에서도 정규식으로 읽지 않는다.
  if (char === '/' && frame.previous === 'operator' && source[start + 1] !== '>') {
    const end = readRegexLiteral(source, start, memo);
    if (end !== undefined) {
      frame.previous = 'value';
      return end;
    }
    // 닫히지 않는 후보(깨진 코드)는 나눗셈이되 그 뒤를 값 뒤로 둔다 — 다음 `/`가 정규식으로 이어져 삼키지 않는다.
    frame.previous = 'value';
    return start + 1;
  }
  if ((char === '+' || char === '-') && source[start + 1] === char) {
    // `count++ / total`의 `/`는 나눗셈이다(토크나이저와 같다).
    frame.previous = 'value';
    return start + 2;
  }
  frame.previous = valueEndingCharacter(source, start, frame.previous) ? 'value'
    : char === '.' || char === '#' ? 'dot' : 'operator';
  return start + 1;
}

/**
 * 보간 본문에서 낱말(이름·예약어·숫자)을 이루는 글자다 — ASCII 이름 글자와 공백이 아닌 비ASCII 글자다. 비ASCII 글자에서
 * 낱말을 끊으면 `Δin`·`éreturn`의 뒤 조각을 예약어로 읽는다.
 */
function isWordCharacter(char: string): boolean {
  return isIdentifierPart(char) || (char.charCodeAt(0) >= 0x80 && !/\s/u.test(char));
}

/**
 * 보간 본문에서 `start`의 글자 뒤의 `/`를 나눗셈으로 볼 글자인지다 — 닫는 `)`·`]`, 값 뒤의 TS non-null 단언 `!`(`count! /
 * total` — `a != b`의 `!`도 값 뒤지만 바로 뒤 `=`가 다시 연산자 자리로 돌린다), 모든 `<`(JSX 닫는 태그 `</a>`와 비교 `a <
 * b` — 비교 대상으로 정규식을 두는 코드는 없다), `=` 바로 뒤가 아닌 `>`(타입 인수 `f<T> / 2`·`x as Array<T> / 2`, 비교·시프트 —
 * `=>`의 `>`는 연산자 자리다)다. 잘못 보더라도 나눗셈 쪽이라 정규식으로 삼키지 않는다(TS 타입 단언 `<RegExp>/x/`와 `>` 뒤
 * JSX 글자의 `/`는 전처럼 나눗셈이다).
 */
function valueEndingCharacter(source: string, start: number, previous: InterpolationPrevious): boolean {
  const char = source[start]!;
  if (char === ')' || char === ']' || char === '<') return true;
  if (char === '>') return source[start - 1] !== '=';
  return char === '!' && previous === 'value';
}

/**
 * 보간 건너뛰기가 지금 읽는 문맥이다. 보간 본문은 중괄호 깊이와 바로 앞 코드의 모양(정규식 판정)을, 그 안의 문자열
 * 계열 리터럴(따옴표·중첩 템플릿)은 닫는 따옴표를 기억한다.
 */
type InterpolationFrame =
  | { readonly kind: 'interpolation'; depth: number; previous: InterpolationPrevious }
  | { readonly kind: 'quoted'; readonly quote: string };

/**
 * `${` 뒤의 보간 본문을 중괄호 균형으로 건너뛰어 닫는 `}` 다음을 돌려준다.
 *
 * 보간 안의 문자열과 중첩 템플릿, 그 안의 보간은 명시적 스택으로 따라간다 —
 * 중첩마다 재귀하면 수천 단계로 중첩된 템플릿 파일 하나가 호출 스택을 넘긴다.
 * 정규식 리터럴은 readInterpolationCode가 통째로 건너뛴다. 닫히지 않으면 소스 끝을 돌려준다.
 */
function skipInterpolation(source: string, start: number, memo: RegexFailureMemo): number {
  const frames: InterpolationFrame[] = [{ kind: 'interpolation', depth: 1, previous: 'operator' }];
  let cursor = start;
  while (cursor < source.length && frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const char = source[cursor]!;
    if (frame.kind === 'quoted') {
      // 문자열 계열 리터럴은 통째로 건너뛴다 — 줄바꿈에서도 멈추지 않는다.
      if (char === '\\') {
        cursor += 2;
      } else if (frame.quote === '`' && char === '$' && source[cursor + 1] === '{') {
        frames.push({ kind: 'interpolation', depth: 1, previous: 'operator' });
        cursor += 2;
      } else {
        if (char === frame.quote) frames.pop();
        cursor++;
      }
      continue;
    }
    if (char === '{') {
      frame.depth++;
      frame.previous = 'operator';
    }
    else if (char === '}') {
      frame.depth--;
      if (frame.depth === 0) frames.pop();
      else frame.previous = 'value';
    }
    else if (char === '\'' || char === '"' || char === '`') {
      // 리터럴이 닫힌 뒤는 값 뒤다.
      frame.previous = 'value';
      frames.push({ kind: 'quoted', quote: char });
    }
    // 보간 안의 주석도 중괄호 깊이에 섞이면 안 된다.
    else if (char === '/' && source[cursor + 1] === '/') {
      while (cursor < source.length && !isLineTerminator(source[cursor])) cursor++;
      continue;
    }
    else if (char === '/' && source[cursor + 1] === '*') {
      const close = source.indexOf('*/', cursor + 2);
      cursor = close === -1 ? source.length : close + 2;
      continue;
    }
    else {
      cursor = readInterpolationCode(source, cursor, frame, memo);
      continue;
    }
    cursor++;
  }
  return cursor;
}

/**
 * 보간 코드 추출이 지금 읽는 문맥이다. 템플릿 글자 부분, 보간 본문(중괄호 깊이, 바로 앞 코드의 모양, 그 보간의 코드 조각
 * 번호), 보간 안의 따옴표 문자열을 구분한다.
 */
type CodeFrame =
  | { readonly kind: 'template' }
  | { readonly kind: 'interpolation'; depth: number; previous: InterpolationPrevious; readonly segment: number }
  | { readonly kind: 'quoted'; readonly quote: string; readonly segment: number };

/**
 * 보간이 있는 템플릿 토큰 원문(여는 백틱부터)에서 보간 본문의 코드를 조각마다 돌려준다 — 중첩 템플릿 안의 보간도 따로
 * 한 조각이다. 템플릿 글자 부분은 어느 조각에도 넣지 않고, 보간 안의 중첩 템플릿 자리는 빈 템플릿(``` `` ```)으로 둔다 —
 * 조각을 다시 토큰화하면 그 자리가 템플릿 토큰이라 태그 호출(`` tag`…` ``)의 대상을 가를 수 있다. 원문의 글자는 많아야
 * 한 조각에 들어가고 중첩 템플릿마다 두 글자만 더하므로 깊게 중첩된 템플릿도 길이에 선형이다.
 *
 * 경계는 토크나이저(readTemplate·skipInterpolation)와 같은 규칙으로 찾는다 — 보간 안의 따옴표 문자열·주석·정규식
 * 리터럴은 중괄호 깊이에 섞지 않고 조각에 그대로 둔다(조각을 다시 토큰화하면 문자열·주석·정규식으로 읽힌다). 닫히지 않은
 * 보간은 원문 끝까지다.
 */
export function templateInterpolationCode(text: string): string[] {
  const segments: string[][] = [];
  const frames: CodeFrame[] = [{ kind: 'template' }];
  const regexMemo = new RegexFailureMemo(text.length);
  let cursor = text.startsWith('`') ? 1 : 0;
  while (cursor < text.length && frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const char = text[cursor]!;
    if (frame.kind === 'template') {
      if (char === '\\') {
        cursor += 2;
      } else if (char === '`') {
        frames.pop();
        cursor++;
      } else if (char === '$' && text[cursor + 1] === '{') {
        frames.push({ kind: 'interpolation', depth: 1, previous: 'operator', segment: segments.push([]) - 1 });
        cursor += 2;
      } else {
        cursor++;
      }
      continue;
    }
    const segment = segments[frame.segment]!;
    if (frame.kind === 'quoted') {
      // 따옴표 문자열은 줄바꿈에서도 닫지 않는다(skipInterpolation과 같다).
      if (char === '\\') {
        segment.push(text.slice(cursor, cursor + 2));
        cursor += 2;
        continue;
      }
      if (char === frame.quote) frames.pop();
      segment.push(char);
      cursor++;
      continue;
    }
    if (char === '{') {
      frame.depth++;
      frame.previous = 'operator';
    } else if (char === '}') {
      frame.depth--;
      if (frame.depth === 0) {
        frames.pop();
        cursor++;
        continue;
      }
      frame.previous = 'value';
    } else if (char === '\'' || char === '"') {
      frame.previous = 'value';
      frames.push({ kind: 'quoted', quote: char, segment: frame.segment });
    } else if (char === '`') {
      // 중첩 템플릿은 글자 부분을 버리고 빈 템플릿 자리만 남긴다 — 그 안의 보간은 새 조각이 된다.
      segment.push('``');
      frame.previous = 'value';
      frames.push({ kind: 'template' });
      cursor++;
      continue;
    } else if (char === '/' && (text[cursor + 1] === '/' || text[cursor + 1] === '*')) {
      let end: number;
      if (text[cursor + 1] === '/') {
        end = cursor;
        while (end < text.length && !isLineTerminator(text[end])) end++;
      } else {
        const close = text.indexOf('*/', cursor + 2);
        end = close === -1 ? text.length : close + 2;
      }
      segment.push(text.slice(cursor, end));
      cursor = end;
      continue;
    } else {
      // 낱말·정규식 리터럴·그 밖의 코드 글자는 skipInterpolation과 같은 단위로 읽는다.
      const end = readInterpolationCode(text, cursor, frame, regexMemo);
      segment.push(text.slice(cursor, end));
      cursor = end;
      continue;
    }
    segment.push(char);
    cursor++;
  }
  return segments.map((parts) => parts.join(''));
}

/** 이스케이프 시퀀스 하나를 해석한다. 알 수 없는 형태는 원문 그대로 둔다. */
function cookEscape(
  source: string,
  start: number,
): { readonly end: number; readonly text: string } {
  const char = source[start + 1];
  if (char === undefined) return { end: start + 1, text: '' };
  // 줄 이음(`\` 뒤 줄 끝)은 값에 글자를 남기지 않는다.
  if (isLineTerminator(char)) return { end: start + (char === '\r' && source[start + 2] === '\n' ? 3 : 2), text: '' };
  const simple: Record<string, string> = {
    n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0',
  };
  const mapped = simple[char];
  if (mapped !== undefined) return { end: start + 2, text: mapped };
  if (char === 'x') {
    const digits = source.slice(start + 2, start + 4);
    if (/^[0-9A-Fa-f]{2}$/.test(digits)) {
      return { end: start + 4, text: String.fromCharCode(parseInt(digits, 16)) };
    }
  }
  if (char === 'u') {
    // 닫는 `}`가 없는 `\u{`는 알 수 없는 이스케이프다 — 없음(-1)으로 끝 위치를
    // 계산하면 커서가 소스 앞쪽으로 돌아가 같은 리터럴을 끝없이 다시 읽는다.
    const isBraced = source[start + 2] === '{';
    const close = isBraced ? bracedEscapeClose(source, start + 3) : start + 6;
    const digits = close === -1 ? '' : source.slice(isBraced ? start + 3 : start + 2, close);
    if (/^[0-9A-Fa-f]+$/.test(digits)) {
      const code = parseInt(digits, 16);
      if (code <= 0x10FFFF) {
        return {
          end: isBraced ? close + 1 : close,
          text: String.fromCodePoint(code),
        };
      }
    }
  }
  // 알려지지 않은 이스케이프는 문자 그대로다(ES에서 '\'는 사라진다).
  return { end: start + 2, text: char };
}

/**
 * `\u{` 뒤 `from`부터 16진수 구간을 읽고, 바로 다음 글자가 `}`면 그 위치를, 아니면 -1을 돌려준다.
 *
 * 첫 `}`를 소스 끝까지 찾지 않는다 — 닫히지 않은 `\u{`마다 나머지 소스를 훑으면 토큰화가 입력 크기의
 * 이차가 된다. `}`는 16진수가 아니므로 "첫 `}`까지가 모두 16진수"라는 판정과 결과가 같다.
 */
function bracedEscapeClose(source: string, from: number): number {
  let cursor = from;
  while (cursor < source.length && isHexDigit(source[cursor]!)) cursor++;
  return source[cursor] === '}' ? cursor : -1;
}

/** 16진수 숫자 한 글자다. */
function isHexDigit(char: string): boolean {
  return /[0-9A-Fa-f]/.test(char);
}
