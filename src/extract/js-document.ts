/**
 * extract-js의 문서 조립 레이어다.
 *
 * 파일별 스캔 결과를 모아 상대 경로 import를 스캔 집합 안에서 해석하고,
 * 바인딩이 확정된 식별자의 멤버 호출을 method-invoke 사실로 바꾼다.
 * 파일시스템을 읽지 않는 순수 조립이다 — 경로 해석·읽기는 cli/가 담당한다.
 */

import { compareStrings } from '../compare.ts';
import type { BridgeFact, BridgeFactsDocument, BridgeLocation } from '../exchange/parse.ts';
import { FactBudget } from './fact-budget.ts';
import type { FactLimits } from './fact-budget.ts';
import type { BoundName, ScannedImport } from './js-scan.ts';
import { isScannedApiImport, overwritesMethod, scanJsSource } from './js-scan.ts';
import type { JsFileScan } from './js-scan.ts';
import { jsTokenizerFor } from './lexer.ts';

/** 스캔 대상이 되는 JS/TS 확장자다. */
export const JS_SOURCE_EXTENSIONS = [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts',
] as const;

/** 조립 입력 — 프로젝트 상대 경로와 UTF-8 텍스트다. */
export interface JsSourceFile {
  readonly path: string;
  readonly text: string;
}

/** 발견 단계가 읽지 않고 지나친 입력의 수다. */
export interface SkippedJsSources {
  /** 프로젝트 루트보다 깊은 곳의 빌드 산출물 이름·점 디렉터리다. */
  readonly directories: number;
  /** 디렉터리나 JS/TS 파일을 가리키거나 대상을 확인하지 못한 심볼릭 링크다. */
  readonly links: number;
}

/**
 * 읽지 않고 지나친 입력을 생산자 한계로 만든다. 그 안의 호출을 못 봤으므로 이 한계가 있으면 소비자는 "호출 없음"을
 * 확정하지 않는다.
 */
export function skippedSourceLimitations({ directories, links }: SkippedJsSources): string[] {
  if (directories === 0 && links === 0) return [];
  return [`skipped-js-sources: ${directories} nested build-output or hidden directories and ${links} symbolic links were `
    + 'not scanned; calls inside them are not observed. Pass a directory explicitly to scan it'];
}

/**
 * 스캔한 JS/TS 파일들을 bridge-facts v1 문서로 조립한다.
 *
 * 사실이 하나도 없으면 계약상 target은 null이다 — 관찰했으나 없음과 관찰
 * 자체가 불가를 구분해 빈 사실이 "청정"으로 읽히지 않게 한다.
 * 완성된 문서가 `limits`를 넘으면 정렬하기 전에 FactBudgetError를 던진다.
 */
export function createJsFactsDocument(
  files: readonly JsSourceFile[],
  toolVersion: string,
  generatedAt: string,
  project: string,
  skipped: SkippedJsSources = { directories: 0, links: 0 },
  limits?: FactLimits,
): BridgeFactsDocument {
  const scans = new Map<string, JsFileScan>();
  for (const file of files) scans.set(file.path, scanJsSource(file.text, jsTokenizerFor(file.path)));

  const document = {
    format: 'bridge-facts' as const,
    version: 1 as const,
    tool: { name: 'isthmus', version: toolVersion },
    generatedAt,
    platform: 'js' as const,
    project,
  };
  const facts = new FactCollector(document, limits);
  const overwrittenBy = new OverwriteIndex(scans);
  let unattributedRelativeCalls = 0;
  let unattributedPackageCalls = 0;
  let escapedModuleReferences = 0;
  let untracedBindings = 0;

  for (const file of files) {
    const scan = scans.get(file.path)!;
    // 이 파일의 선언 바인딩은 블록 범위라 스캐너가 호출 위치마다 해석해 두었다(memberCalls[].binding). 여기서는
    // 그 위치의 이름을 어떤 선언도 차지하지 않은 import 이름만 해석한다.
    const importBindings = new Map<string, BoundName>();
    // 모듈 바인딩으로 해석되는 이름이다(이 파일의 선언 또는 해석된 import). 이름별 이탈 계수에 쓴다.
    const moduleNames = new Set<string>(scan.bindings.keys());
    // 모듈 바인딩으로 해석되지 않은 import 이름이다. 스캔이 이름으로 읽는 API가 아니면 값의 출처를 모른다.
    const untracedImports = new Set<string>();
    const importCalls = countImportCalls(scan);
    const overwrites = new ModuleOverwrites();
    // 이 파일이 import와 다른 이름(`const L = NativeModules.C`)으로 바꾼 메서드도 import한 같은 모듈의 것이다.
    overwrites.addFile(overwrittenBy.of(file.path));
    for (const entry of scan.imports) {
      const resolved = resolveImport(scans, file.path, entry);
      if (resolved !== undefined) {
        const { bound } = resolved;
        for (const path of resolved.files) overwrites.addFile(overwrittenBy.of(path));
        const replaced = scan.overwrittenImportMethods.get(entry.localName);
        if (replaced !== undefined && 'name' in bound) {
          // 바꾼 자리도 스캔이 따라가지 않는 값이다 — 바꾼 메서드를 부르지 않는 파일에서도 드러나게 센다.
          escapedModuleReferences += replaced.size;
        }
        importBindings.set(entry.localName, bound);
        moduleNames.add(entry.localName);
        continue;
      }
      if (!isScannedApiImport(entry)) untracedImports.add(entry.localName);
      if (entry.specifier.startsWith('.')) {
        unattributedRelativeCalls += importCalls.get(entry.localName) ?? 0;
      } else {
        unattributedPackageCalls += importCalls.get(entry.localName) ?? 0;
      }
    }
    for (const entry of scan.overwrittenNamespaceMethods) {
      const bound = resolveImport(scans, file.path, entry)?.bound;
      if (bound !== undefined && 'name' in bound) escapedModuleReferences++;
    }
    untracedBindings += untracedImports.size + scan.counts.untracedBindings;
    escapedModuleReferences += scan.counts.escapedModuleReferences;
    // 이름별 이탈은 그 이름이 이 파일·다른 파일의 모듈 바인딩으로 해석될 때만 모듈 참조다.
    for (const [ident, count] of scan.identifierEscapes) {
      if (moduleNames.has(ident)) escapedModuleReferences += count;
    }
    for (const fact of scan.facts) {
      if (fact.kind === 'method-invoke' && !fact.dynamic && overwrites.has(fact.channel, fact.method!)) {
        escapedModuleReferences++;
        continue;
      }
      facts.add(toFact(file.path, fact));
    }
    for (const call of scan.memberCalls) {
      // 베이스가 import인지 정하지 못한 호출은 import가 모듈로 해석되면 귀속하지 않고 범위 밖 참조로 센다.
      if (call.uncertain === true) {
        if (importBindings.has(call.ident)) escapedModuleReferences++;
        continue;
      }
      const bound = call.binding ?? importBindings.get(call.ident);
      if (bound === undefined) continue;
      const name = 'name' in bound ? bound.name : bound.dynamicExpression;
      if ('name' in bound && !call.dynamicMethod && overwrites.has(bound.name, call.method)) {
        escapedModuleReferences++;
        continue;
      }
      facts.add({
        kind: 'method-invoke',
        channel: name,
        method: call.method,
        dynamic: !('name' in bound) || call.dynamicMethod,
        location: locationOf(file.path, call.token),
      });
    }
  }

  const limitations = buildLimitations(files.length, scans, {
    unattributedRelativeCalls,
    unattributedPackageCalls,
    escapedModuleReferences,
    untracedBindings,
  });
  limitations.push(...skippedSourceLimitations(skipped));
  const sorted = facts.finish(limitations);

  return {
    ...document,
    target: sorted.length === 0 ? null : 'react-native',
    facts: sorted,
    limitations,
  };
}

/**
 * 파일의 멤버 호출을 import 이름별로 한 번만 센다(미귀속 한계 계수용). import마다 호출 전체를 훑으면 둘의 곱만큼 든다.
 * 로컬 선언이 묶은 호출은 import 호출이 아니다.
 */
function countImportCalls(scan: JsFileScan): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { ident, binding } of scan.memberCalls) {
    if (binding === undefined) counts.set(ident, (counts.get(ident) ?? 0) + 1);
  }
  return counts;
}

/**
 * 한 파일에서 보이는, 모듈 객체를 제자리에서 바꾼 메서드다.
 *
 * 같은 파일의 별칭은 모두 같은 객체를 가리키므로 로컬 이름이 아니라 네이티브 모듈 이름으로 합친다. 이 파일이 import를 거쳐
 * 바꾼 것과, import 사슬에 있는 파일(export한 파일·배럴)이 바꾼 것을 본다. 사슬 밖의 파일이 바꾼 것은 넣지 않는다 — 테스트가
 * 심은 대역 하나가 앱 전체의 호출을 지우기 때문이다.
 */
class ModuleOverwrites {
  /** 이 파일과 사슬에 있는 파일의 표다. 여러 import가 같은 파일을 지나도 한 번만 본다. */
  readonly #tables = new Set<OverwrittenMethods>();

  /** 이 파일이나 import 사슬에 있는 파일이 바꾼 메서드 표를 더한다. */
  addFile(overwritten: OverwrittenMethods): void {
    if (overwritten.size > 0) this.#tables.add(overwritten);
  }

  /** 그 모듈의 그 메서드가 네이티브 구현이 아닐 수 있는지 본다. */
  has(module: string, method: string): boolean {
    for (const overwritten of this.#tables) if (overwritesMethod(overwritten, module, method)) return true;
    return false;
  }
}

/** 네이티브 모듈 이름 → 제자리에서 바꾼 메서드 이름이다. */
type OverwrittenMethods = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * 파일마다 그 파일이 바꾼 메서드를 네이티브 모듈 이름으로 모은 표다. 스스로 선언한 바인딩을 거친 것과 import한 이름을 거친
 * 것을 합친다. import한 이름은 해석한 모듈로 바꾸므로 어느 경로·별칭으로 가져왔는지와 무관하다.
 */
class OverwriteIndex {
  readonly #tables = new Map<string, OverwrittenMethods>();
  readonly #scans: ReadonlyMap<string, JsFileScan>;

  constructor(scans: ReadonlyMap<string, JsFileScan>) {
    this.#scans = scans;
  }

  /** 스캔한 파일 하나의 표다. */
  of(path: string): OverwrittenMethods {
    const known = this.#tables.get(path);
    if (known !== undefined) return known;
    const scan = this.#scans.get(path)!;
    const table = new Map<string, Set<string>>();
    const add = (module: string, methods: ReadonlySet<string>): void => {
      const merged = table.get(module) ?? new Set<string>();
      for (const method of methods) merged.add(method);
      table.set(module, merged);
    };
    for (const [module, methods] of scan.overwrittenMethods) add(module, methods);
    if (scan.overwrittenImportMethods.size > 0) {
      for (const entry of scan.imports) {
        const methods = scan.overwrittenImportMethods.get(entry.localName);
        const bound = methods === undefined ? undefined : resolveImport(this.#scans, path, entry)?.bound;
        if (methods !== undefined && bound !== undefined && 'name' in bound) add(bound.name, methods);
      }
    }
    for (const entry of scan.overwrittenNamespaceMethods) {
      const bound = resolveImport(this.#scans, path, entry)?.bound;
      if (bound !== undefined && 'name' in bound) add(bound.name, new Set([entry.method]));
    }
    this.#tables.set(path, table);
    return table;
  }
}

/**
 * `import X from 'spec'`을 스캔 집합 안에서 해석한다. `files`는 지나온 파일(배럴과 export한 파일)의 경로다.
 *
 * 상대 specifier만 해석한다 — 패키지 specifier는 스캔 집합(node_modules는
 * 제외됨) 밖이라 귀속 근거가 없다. 배럴 재수출은 순환을 피하기 위해 홉 상한
 * 안에서 따라간다.
 */
function resolveImport(
  scans: ReadonlyMap<string, JsFileScan>,
  fromPath: string,
  entry: Pick<ScannedImport, 'specifier' | 'exportedName'>,
): { readonly bound: BoundName; readonly files: readonly string[] } | undefined {
  const files: string[] = [];
  let specifier = entry.specifier;
  let exportedName: string | 'default' = entry.exportedName;
  let currentDir = dirnameOf(fromPath);
  for (let hop = 0; hop < 4; hop++) {
    if (!specifier.startsWith('.')) return undefined;
    const target = resolveSpecifier(scans, currentDir, specifier);
    if (target === undefined) return undefined;
    const scan = scans.get(target)!;
    files.push(target);
    const bound = exportedName === 'default'
      ? scan.exports.defaultName
      : scan.exports.named.get(exportedName);
    if (bound !== undefined) return { bound, files };
    const reexport = exportedName === 'default'
      ? scan.exports.reexported.get('default')
      : scan.exports.reexported.get(exportedName);
    if (reexport === undefined) return undefined;
    specifier = reexport.specifier;
    exportedName = reexport.exportedName;
    currentDir = dirnameOf(target);
  }
  return undefined;
}

/** specifier를 디렉터리 기준으로 정규화해 스캔 집합에 있는 파일을 찾는다. */
function resolveSpecifier(
  scans: ReadonlyMap<string, JsFileScan>,
  dir: string,
  specifier: string,
): string | undefined {
  const base = normalizePath(dir === '' ? specifier : `${dir}/${specifier}`);
  const candidates = [
    base,
    ...JS_SOURCE_EXTENSIONS.map((ext) => `${base}.${ext}`),
    ...JS_SOURCE_EXTENSIONS.map((ext) => `${base}/index.${ext}`),
  ];
  return candidates.find((candidate) => scans.has(candidate));
}

/** `.`·`..` 세그먼트를 접은 POSIX 상대 경로다. 스캔 집합 밖 탈출은 해석 불가다. */
function normalizePath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return '';
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join('/');
}

/** 프로젝트 상대 경로의 디렉터리 부분이다. */
function dirnameOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** 스캔 사실을 계약 필드 모양으로 바꾼다. */
function toFact(path: string, fact: {
  kind: BridgeFact['kind'];
  channel: string;
  method?: string;
  mechanism?: BridgeFact['mechanism'];
  optional?: BridgeFact['optional'];
  dynamic: boolean;
  token: { line: number; column: number };
}): LocatedFact {
  return {
    kind: fact.kind,
    channel: fact.channel,
    ...(fact.method === undefined ? {} : { method: fact.method }),
    ...(fact.mechanism === undefined ? {} : { mechanism: fact.mechanism }),
    ...(fact.optional === undefined ? {} : { optional: fact.optional }),
    dynamic: fact.dynamic,
    location: locationOf(path, fact.token),
  };
}

/** 토큰 위치를 계약 위치로 바꾼다. */
function locationOf(
  path: string,
  token: { line: number; column: number },
): BridgeLocation {
  return { path, line: token.line, column: token.column };
}

/** 이 추출기가 만드는 위치 있는 사실이다. */
type LocatedFact = BridgeFact & { readonly location: BridgeLocation };

/** 같은 위치·같은 키의 중복 사실을 한 번만 남기고, 남긴 사실만 문서 상한에 더한다. */
class FactCollector {
  readonly #facts = new Map<string, BridgeFact>();
  readonly #budget: FactBudget;

  constructor(header: object, limits?: FactLimits) {
    this.#budget = new FactBudget(header, 'react-native', limits);
  }

  /** 사실 하나를 더한다. */
  add(fact: LocatedFact): void {
    const key = JSON.stringify([
      fact.kind,
      fact.channel,
      fact.method ?? null,
      fact.location.path,
      fact.location.line,
      fact.location.column,
      fact.dynamic,
    ]);
    if (this.#facts.has(key)) return;
    this.#budget.charge(fact);
    this.#facts.set(key, fact);
  }

  /**
   * 한계 문장까지 더한 문서 길이를 판정하고, 모은 사실을 결정적으로 정렬한다.
   *
   * 경로·채널은 UTF-16 코드 단위로 비교한다 — 로캘 정렬은 실행 환경마다 대소문자·
   * 비ASCII 경로 순서가 달라 같은 소스에서 다른 문서를 낸다.
   */
  finish(limitations: readonly string[]): BridgeFact[] {
    this.#budget.finish(limitations);
    return [...this.#facts.values()].sort((left, right) => {
      const leftLocation = left.location!;
      const rightLocation = right.location!;
      return compareStrings(leftLocation.path, rightLocation.path) ||
        leftLocation.line - rightLocation.line ||
        leftLocation.column - rightLocation.column ||
        compareStrings(left.channel ?? '', right.channel ?? '');
    });
  }
}

/** 집계 계수를 생산자 limitation 문자열로 바꾼다. 계수가 0인 한계는 싣지 않는다. */
function buildLimitations(
  fileCount: number,
  scans: ReadonlyMap<string, JsFileScan>,
  extra: {
    unattributedRelativeCalls: number;
    unattributedPackageCalls: number;
    escapedModuleReferences: number;
    untracedBindings: number;
  },
): string[] {
  let dynamicModuleNames = 0;
  let dynamicComponentNames = 0;
  let dynamicMethodNames = 0;
  let untracedApiAccesses = 0;
  for (const scan of scans.values()) {
    dynamicModuleNames += scan.counts.dynamicModuleNames;
    dynamicComponentNames += scan.counts.dynamicComponentNames;
    dynamicMethodNames += scan.counts.dynamicMethodNames;
    untracedApiAccesses += scan.counts.untracedApiAccesses;
  }
  const limitations: string[] = [];
  // 측정한 이탈 수가 0이어도 출처 모를 값이 있으면 그 값이 모듈을 담는지 알 수 없다 — 0을 "없음"으로
  // 내지 않고 하한임을 밝혀 싣는다.
  if (extra.escapedModuleReferences > 0 || extra.untracedBindings > 0) {
    limitations.push(
      `js-binding-scope: ${extra.escapedModuleReferences} native module references leave the bindings `
      + 'the scan follows (passed to a function, returned, stored in instance state or another value, '
      + 'reassigned, redeclared, overwritten in place or destructured, used outside the block a declaration is scoped to or where the scan '
      + 'cannot tell which declaration or parameter applies, a member read without a call, or used inside a template '
      + 'interpolation), so member calls through '
      + 'them are not attributed to a module name'
      + (extra.untracedBindings === 0 ? '' : `; this is a lower bound because ${extra.untracedBindings} `
        + 'entries the scan does not trace may also hold native modules (imports that do not resolve to a '
        + 'native module binding, require()/import() calls, unparsed import words, template interpolations '
        + 'that mention a bridge API)'),
    );
  }
  if (dynamicModuleNames > 0) {
    limitations.push(
      `dynamic-module-names: ${dynamicModuleNames} module references use a `
      + 'non-literal name',
    );
  }
  if (dynamicComponentNames > 0) {
    limitations.push(
      `dynamic-component-names: ${dynamicComponentNames} component requires `
      + 'use a non-literal name',
    );
  }
  if (dynamicMethodNames > 0) {
    limitations.push(
      `dynamic-method-names: ${dynamicMethodNames} bridge method calls use a `
      + 'non-literal method name',
    );
  }
  if (extra.unattributedRelativeCalls > 0) {
    limitations.push(
      `unattributed-js-relative-calls: ${extra.unattributedRelativeCalls} `
      + 'member calls on imports that did not resolve inside the scanned '
      + 'file set could not be attributed to a module name',
    );
  }
  if (extra.unattributedPackageCalls > 0) {
    limitations.push(
      `unattributed-js-package-calls: ${extra.unattributedPackageCalls} member `
      + 'calls on package imports could not be attributed to a module name',
    );
  }
  if (untracedApiAccesses > 0) {
    limitations.push(
      `unattributed-js-native-modules: ${untracedApiAccesses} accesses to NativeModules or another bridge API go `
      + 'through a binding imported from another module (a barrel re-export or a stand-in) or through an object '
      + 'the scan does not trace to the module that exports it (react-native or Expo), so they are not read as '
      + 'bridge APIs',
    );
  }
  if (fileCount === 0) {
    limitations.push('empty-js-scan: no JS/TS source files were scanned');
  }
  return limitations;
}
