import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMessageBridgeDocument } from '../exchange/messages.ts';
import { parseBridgeFactsDocument } from '../exchange/parse.ts';
import { FactBudgetError } from '../extract/fact-budget.ts';
import { createJsFactsDocument } from '../extract/js-document.ts';
import type { SkippedJsSources } from '../extract/js-document.ts';
import { createJsEventFactsDocument } from '../extract/js-events.ts';
import { encodeSortedJson } from '../report/sorted-json.ts';
import { BoundedTextReadError } from './bounded-text-file.ts';
import { MAX_INPUT_TEXT_LENGTH, MAX_TOTAL_INPUT_TEXT_LENGTH } from './command-support.ts';
import { runCheckCommand } from './check-command.ts';
import {
  type ExtractJsFileSystem,
  runExtractJsCommand,
} from './extract-js-command.ts';

/** 가상 파일시스템 — 경로 → 파일 텍스트, 디렉터리 → 자식 이름 목록. */
function fakeFs(
  files: ReadonlyMap<string, string>,
  directories: ReadonlyMap<string, readonly string[]>,
): ExtractJsFileSystem {
  return {
    statPath: async (path) =>
      directories.has(path) ? 'directory'
        : files.has(path) ? 'file' : 'missing',
    listDirectory: async (path) => {
      const children = directories.get(path);
      if (children === undefined) throw new Error('not a directory');
      return children.map((name) => {
        const child = `${path}/${name}`;
        return {
          name,
          isFile: files.has(child),
          isDirectory: directories.has(child),
        };
      });
    },
    realPath: async (path) => path,
  };
}

const fixedNow = () => new Date('2026-01-01T00:00:00.000Z');

const readerFor = (files: ReadonlyMap<string, string>) =>
  async (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw new Error('private path');
    return text;
  };

test('디렉터리 입력을 걸어 bridge-facts 문서를 stdout에 쓴다', async () => {
  const files = new Map([
    ['/proj/src/app.ts', "const M = requireNativeModule('Cam');\nM.shoot();"],
    ['/proj/src/skip.md', "requireNativeModule('NotScanned');"],
    ['/proj/node_modules/pkg/index.js', "requireNativeModule('Dep');"],
    ['/proj/.hidden/x.ts', "requireNativeModule('Hidden');"],
  ]);
  const dirs = new Map<string, readonly string[]>([
    ['/proj', ['src', 'node_modules', '.hidden']],
    ['/proj/src', ['app.ts', 'skip.md']],
    ['/proj/node_modules', ['pkg']],
    ['/proj/node_modules/pkg', ['index.js']],
    ['/proj/.hidden', ['x.ts']],
  ]);
  const result = await runExtractJsCommand(
    ['extract-js', '/proj'], fakeFs(files, dirs), readerFor(files),
    fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 0);
  const document = parseBridgeFactsDocument(JSON.parse(result.standardOutput));
  assert.equal(document.platform, 'js');
  assert.equal(document.target, 'react-native');
  // node_modules·숨김 디렉터리·비JS 파일은 걸리지 않는다.
  assert.deepEqual(
    document.facts.map((fact) => [fact.kind, fact.channel, fact.method ?? null]),
    [
      ['module-import', 'Cam', null],
      ['method-invoke', 'Cam', 'shoot'],
    ],
  );
  assert.equal(document.facts[0]?.location?.path, 'src/app.ts');
});

test('파일 입력과 --project 루트를 함께 지원한다', async () => {
  const files = new Map([
    ['/repo/app/src/main.ts', "requireNativeComponent('Grid');"],
  ]);
  const dirs = new Map<string, readonly string[]>([['/repo', []]]);
  const result = await runExtractJsCommand(
    ['extract-js', '/repo/app/src/main.ts', '--project', '/repo'],
    fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 0);
  const document = parseBridgeFactsDocument(JSON.parse(result.standardOutput));
  assert.equal(document.facts[0]?.location?.path, 'app/src/main.ts');
});

test('잘못된 호출은 사용법과 코드 64다', async () => {
  for (const args of [
    ['extract-js'],
    ['extract-js', 'x.ts', '--unknown'],
    ['extract-js', 'x.ts', '--project'],
  ]) {
    const result = await runExtractJsCommand(
      args, fakeFs(new Map(), new Map()), async () => '', fixedNow, '1.0.0',
    );
    assert.equal(result.exitCode, 64);
    assert.ok(result.standardError.includes('extract-js'));
    assert.equal(result.standardOutput, '');
  }
});

test('없는 경로·비JS 파일·루트 탈출은 코드 2다', async () => {
  const empty = fakeFs(new Map(), new Map());
  const missing = await runExtractJsCommand(
    ['extract-js', '/none'], empty, async () => '', fixedNow, '1.0.0',
  );
  assert.equal(missing.exitCode, 2);
  assert.ok(missing.standardError.includes('exists'));

  const notJs = new Map([['/p/note.md', 'text']]);
  const notJsResult = await runExtractJsCommand(
    ['extract-js', '/p/note.md'],
    fakeFs(notJs, new Map([['/p', ['note.md']]])),
    readerFor(notJs), fixedNow, '1.0.0',
  );
  assert.equal(notJsResult.exitCode, 2);
  assert.ok(notJsResult.standardError.includes('JS/TS'));

  const files = new Map([['/outside/a.ts', "requireNativeModule('A');"]]);
  const escaped = await runExtractJsCommand(
    ['extract-js', '/outside/a.ts', '--project', '/repo'],
    fakeFs(files, new Map([['/repo', []]])),
    readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(escaped.exitCode, 2);
  assert.ok(escaped.standardError.includes('project root'));
});

test('읽기 실패는 입력 본문 없이 코드 2다', async () => {
  const files = new Map([['/p/a.ts', 'x']]);
  const result = await runExtractJsCommand(
    ['extract-js', '/p/a.ts'],
    fakeFs(files, new Map([['/p', ['a.ts']]])),
    async () => { throw new Error('denied'); },
    fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 2);
  assert.ok(result.standardError.includes('readable'));
  assert.ok(!result.standardError.includes('denied'));
});

test('소스 리더에 파일 상한과 남은 합계 중 작은 값을 넘기고, 크기 상한 거부는 크기 문구·그 밖은 읽기 실패로 답한다', async () => {
  const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'];
  const files = new Map(names.map((name) => [`/p/${name}`, '']));
  const dirs = new Map<string, readonly string[]>([['/p', names]]);
  // 앞 네 파일이 63Mi를 쓰면 다섯째 파일에는 합계 상한(64Mi)의 남은 1Mi만 넘긴다. 큰 문자열 하나를 나눠 쓴다.
  const full = ' '.repeat(MAX_INPUT_TEXT_LENGTH);
  const texts = new Map([['/p/a.ts', full], ['/p/b.ts', full], ['/p/c.ts', full],
    ['/p/d.ts', full.slice(0, MAX_INPUT_TEXT_LENGTH - 1024 * 1024)]]);
  for (const [reason, message] of [['limit', 'extract-js input set exceeds the source size limits; narrow the scanned directories.\n'],
    ['read', 'Unable to read extract-js source e.ts; check that the file exists and is readable.\n']] as const) {
    const limits: number[] = [];
    const result = await runExtractJsCommand(['extract-js', '/p'], fakeFs(files, dirs), async (path, maximumLength) => {
      limits.push(maximumLength);
      const text = texts.get(path);
      if (text === undefined) throw new BoundedTextReadError(reason);
      return text;
    }, fixedNow, '1.0.0');
    assert.deepEqual(result, { standardOutput: '', standardError: message, exitCode: 2 }, reason);
    assert.deepEqual(limits, [MAX_INPUT_TEXT_LENGTH, MAX_INPUT_TEXT_LENGTH, MAX_INPUT_TEXT_LENGTH, MAX_INPUT_TEXT_LENGTH,
      MAX_TOTAL_INPUT_TEXT_LENGTH - (4 * MAX_INPUT_TEXT_LENGTH - 1024 * 1024)], reason);
  }
});

test('realpath 실패·비디렉터리 --project·버전 부재를 코드 2로 분류한다', async () => {
  const files = new Map([['/p/a.ts', 'x']]);
  const dirs = new Map<string, readonly string[]>([['/p', ['a.ts']]]);
  const throwingFs: ExtractJsFileSystem = {
    ...fakeFs(files, dirs),
    realPath: async () => { throw new Error('no such file'); },
  };
  const unresolvable = await runExtractJsCommand(
    ['extract-js', '/p/a.ts'], throwingFs, readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(unresolvable.exitCode, 2);

  const fileProject = await runExtractJsCommand(
    ['extract-js', '/p/a.ts', '--project', '/p/a.ts'],
    fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(fileProject.exitCode, 2);
  assert.ok(fileProject.standardError.includes('--project'));

  const noVersion = await runExtractJsCommand(
    ['extract-js', '/p/a.ts'],
    fakeFs(files, dirs), readerFor(files), fixedNow, undefined,
  );
  assert.equal(noVersion.exitCode, 2);
  assert.ok(noVersion.standardError.includes('package metadata'));
});

test('여러 입력의 공통 조상 디렉터리가 프로젝트 루트다', async () => {
  const files = new Map([
    ['/repo/app/x/a.ts', "requireNativeModule('A');"],
    ['/repo/app/y/b.ts', "requireNativeModule('B');"],
  ]);
  const dirs = new Map<string, readonly string[]>([
    ['/repo/app/x', ['a.ts']],
    ['/repo/app/y', ['b.ts']],
  ]);
  const result = await runExtractJsCommand(
    ['extract-js', '/repo/app/x', '/repo/app/y'],
    fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 0);
  const document = parseBridgeFactsDocument(JSON.parse(result.standardOutput));
  assert.deepEqual(
    document.facts.map((fact) => fact.location?.path),
    ['x/a.ts', 'y/b.ts'],
  );
});

test('디렉터리 나열 실패는 코드 2로 분류된다', async () => {
  const fs: ExtractJsFileSystem = {
    statPath: async () => 'directory',
    listDirectory: async () => { throw new Error('denied'); },
    realPath: async (path) => path,
  };
  const result = await runExtractJsCommand(
    ['extract-js', '/locked'], fs, async () => '', fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 2);
  assert.ok(result.standardError.includes('list'));
});

test('파일 수 상한을 넘는 트리는 조기에 멈추고 코드 2다', async () => {
  const names = Array.from({ length: 10_001 }, (_, index) => `f${index}.ts`);
  const files = new Map(names.map((name) => [`/big/${name}`, 'x']));
  const dirs = new Map<string, readonly string[]>([['/big', names]]);
  const result = await runExtractJsCommand(
    ['extract-js', '/big'], fakeFs(files, dirs), readerFor(files),
    fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 2);
  assert.ok(result.standardError.includes('files'));
});

test('닫히지 않은 \\u{ 이스케이프 파일이 있어도 추출이 끝나고 다른 파일의 사실을 낸다', async () => {
  const files = new Map([
    ['/p/src/escape.js', 'export const ok=1;\n"\\u{41"'],
    ['/p/src/escape-template.js', 'const a=`x`;\n`\\u{41`'],
    ['/p/src/good.js', "requireNativeComponent('Grid');\nimport { DeviceEventEmitter as E } from 'react-native';\nE.addListener('ready', cb);"],
  ]);
  const dirs = new Map<string, readonly string[]>([
    ['/p', ['src']],
    ['/p/src', ['escape.js', 'escape-template.js', 'good.js']],
  ]);
  const facts = await runExtractJsCommand(
    ['extract-js', '/p'], fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(facts.exitCode, 0);
  assert.equal(facts.standardError, '');
  assert.deepEqual(
    parseBridgeFactsDocument(JSON.parse(facts.standardOutput)).facts
      .map((fact) => [fact.kind, fact.channel, fact.location?.path]),
    [['component-require', 'Grid', 'src/good.js']],
  );
  const events = await runExtractJsCommand(
    ['extract-js', '/p', '--events'], fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.equal(events.exitCode, 0);
  assert.deepEqual(
    parseMessageBridgeDocument(JSON.parse(events.standardOutput)).facts
      .map((fact) => [fact.kind, fact.channel, fact.location.path]),
    [['event-listen', 'ready', 'src/good.js']],
  );
});

test('깊게 중첩된 템플릿 파일도 호출 스택을 넘기지 않고 추출한다', async () => {
  const depth = 10_000;
  const files = new Map([
    ['/p/deep.js', '`${'.repeat(depth) + '`x`' + '}`'.repeat(depth)],
    ['/p/good.js', "requireNativeComponent('Grid');"],
  ]);
  const dirs = new Map<string, readonly string[]>([['/p', ['deep.js', 'good.js']]]);
  for (const flags of [[], ['--events']]) {
    const result = await runExtractJsCommand(
      ['extract-js', '/p', ...flags], fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
    );
    assert.equal(result.exitCode, 0, flags.join(' '));
    assert.equal(result.standardError, '');
  }
});

/** 스캔 중 예상하지 못한 결함을 흉내 낸다 — 토큰 원문을 자르는 순간 경로가 든 오류를 던진다. */
class FaultySource extends String {
  override slice(): string {
    throw new Error('scanner defect at /private/install/lexer.ts:1');
  }
}

test('문서 생성 중 분류하지 못한 예외는 스택·경로 없이 내부 오류 코드 2다', async () => {
  const files = new Map([['/p/a.ts', 'x']]);
  const dirs = new Map<string, readonly string[]>([['/p', ['a.ts']]]);
  for (const flags of [[], ['--events']]) {
    const result = await runExtractJsCommand(
      ['extract-js', '/p', ...flags], fakeFs(files, dirs),
      async () => new FaultySource('x') as unknown as string, fixedNow, '1.0.0',
    );
    assert.deepEqual(result, {
      standardOutput: '',
      standardError: 'Internal isthmus error; retry with a current version.\n',
      exitCode: 2,
    }, flags.join(' '));
  }
});

test('스캔 파일 순서는 로캘과 무관한 UTF-16 코드 단위 순서다(기본·--events)', async () => {
  const names = ['h.ts', 'ä.ts', 'chat.ts', 'aa.ts', 'a.ts', 'B.ts'];
  const source = "requireNativeModule('M');\nimport { DeviceEventEmitter as E } from 'react-native';\nE.addListener('ready', cb);";
  const files = new Map(names.map((name) => [`/p/src/${name}`, source]));
  const dirs = new Map<string, readonly string[]>([['/p', ['src']], ['/p/src', names]]);
  const expected = ['src/B.ts', 'src/a.ts', 'src/aa.ts', 'src/chat.ts', 'src/h.ts', 'src/ä.ts'];
  const facts = await runExtractJsCommand(
    ['extract-js', '/p'], fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.deepEqual(
    parseBridgeFactsDocument(JSON.parse(facts.standardOutput)).facts.map((fact) => fact.location?.path),
    expected,
  );
  const events = await runExtractJsCommand(
    ['extract-js', '/p', '--events'], fakeFs(files, dirs), readerFor(files), fixedNow, '1.0.0',
  );
  assert.deepEqual(
    parseMessageBridgeDocument(JSON.parse(events.standardOutput)).facts.map((fact) => fact.location.path),
    expected,
  );
});

test('POSIX 파일명의 백슬래시를 경로 구분자로 바꾸지 않는다', async () => {
  const files = new Map([['/p/a\\b.ts', "requireNativeModule('B');"]]);
  const dirs = new Map<string, readonly string[]>([['/p', ['a\\b.ts']]]);
  const result = await runExtractJsCommand(
    ['extract-js', '/p'], fakeFs(files, dirs), readerFor(files),
    fixedNow, '1.0.0',
  );
  assert.equal(result.exitCode, 0);
  const document = parseBridgeFactsDocument(JSON.parse(result.standardOutput));
  assert.equal(document.facts[0]?.location?.path, 'a\\b.ts');
});

/** 한 파일을 담은 디렉터리 트리를 경로 목록만으로 만든다. `links`는 가리키는 종류를 함께 준다. */
function tree(sources: Readonly<Record<string, string>>, links: Readonly<Record<string, 'file' | 'directory' | 'missing'>> = {}) {
  const files = new Map(Object.entries(sources));
  const directories = new Map<string, string[]>();
  for (const path of [...files.keys(), ...Object.keys(links)]) {
    const parts = path.split('/').slice(1);
    for (let depth = 1; depth < parts.length; depth += 1) {
      const directory = `/${parts.slice(0, depth).join('/')}`;
      const children = directories.get(directory) ?? [];
      if (!children.includes(parts[depth]!)) children.push(parts[depth]!);
      directories.set(directory, children);
    }
  }
  const base = fakeFs(files, directories);
  const fileSystem: ExtractJsFileSystem = {
    ...base,
    statPath: async (path) => links[path] ?? base.statPath(path),
    listDirectory: async (path) => (await base.listDirectory(path))
      .map((entry) => ({ ...entry, isSymbolicLink: `${path}/${entry.name}` in links })),
  };
  return { fileSystem, reader: readerFor(files) };
}

const skippedOf = (document: { readonly limitations: readonly string[] }) =>
  document.limitations.filter((message) => message.startsWith('skipped-js-sources:'));

test('루트 아래의 빌드·숨김 디렉터리와 링크를 건너뛰면 v1·--events 문서 모두 그 수를 신고한다', async () => {
  const { fileSystem, reader } = tree({
    '/proj/src/app.ts': "requireNativeModule('Cam');",
    '/proj/src/build/tool.ts': "requireNativeModule('Nested');",
    '/proj/src/.hidden/x.ts': "requireNativeModule('Hidden');",
    '/proj/dist/app.js': "requireNativeModule('Bundled');",
    '/proj/src/node_modules/dep/index.js': "requireNativeModule('Dep');",
  }, {
    '/proj/src/linked': 'directory', '/proj/src/linked.ts': 'file', '/proj/src/notes.md': 'file',
  });
  const run = (...flags: string[]) => runExtractJsCommand(
    ['extract-js', '/proj', '--project', '/proj', ...flags], fileSystem, reader, fixedNow, '1.0.0');

  const v1 = parseBridgeFactsDocument(JSON.parse((await run()).standardOutput));
  assert.deepEqual(v1.facts.map(({ channel }) => channel), ['Cam']);
  assert.equal(skippedOf(v1).length, 1);
  assert.match(skippedOf(v1)[0]!, /^skipped-js-sources: 2 nested .* and 2 symbolic links/);

  const events = parseMessageBridgeDocument(JSON.parse((await run('--events')).standardOutput));
  assert.deepEqual(skippedOf(events), skippedOf(v1));
});

test('--project를 생략하면 입력 바로 아래의 빌드·숨김 디렉터리도 신고한다', async () => {
  const { fileSystem, reader } = tree({
    '/proj/src/a/b.js': "requireNativeModule('Cam').start();",
    '/proj/src/build/a.js': "requireNativeModule('Cam').take();",
    '/proj/src/.hidden/x.js': "requireNativeModule('Cam').hide();",
    '/proj/src/node_modules/dep/index.js': "requireNativeModule('Dep');",
  });
  const run = async (...arguments_: string[]) => {
    const { standardOutput, exitCode } = await runExtractJsCommand(['extract-js', ...arguments_], fileSystem, reader, fixedNow, '1.0.0');
    assert.equal(exitCode, 0);
    return skippedOf(JSON.parse(standardOutput))[0];
  };
  // 실제 루트를 모르므로 `src`를 루트로 보고 조용히 건너뛰지 않는다.
  for (const flags of [[], ['--events'], ['--project', '/proj']]) assert.match(await run('/proj/src', ...flags) ?? '', /^skipped-js-sources: 2 nested /, flags.join(' '));
  assert.match(await run('/proj/src/a', '/proj/src') ?? '', /^skipped-js-sources: 2 nested /);
  // 루트를 밝혔거나, 건너뛴 디렉터리를 입력으로 넘겼거나, 종속성만 건너뛰었으면 신고하지 않는다.
  assert.equal(await run('/proj/src', '--project', '/proj/src'), undefined);
  assert.equal(await run('/proj/src', '/proj/src/build', '/proj/src/.hidden'), undefined);
  assert.equal(await run('/proj/src/a'), undefined);
});

test('대상을 확인하지 못한 링크는 이름과 무관하게 v1·--events 문서 모두 신고한다', async () => {
  const run = async (links: Readonly<Record<string, 'missing'>>, ...flags: string[]) => {
    const { fileSystem, reader } = tree({ '/proj/src/main.ts': "requireNativeModule('Cam');" }, links);
    const { standardOutput } = await runExtractJsCommand(['extract-js', '/proj', ...flags], fileSystem, reader, fixedNow, '1.0.0');
    return skippedOf(JSON.parse(standardOutput));
  };
  for (const flags of [[], ['--events']]) {
    assert.match((await run({ '/proj/src/shared.ts': 'missing' }, ...flags))[0]!, / and 1 symbolic links/);
    assert.match((await run({ '/proj/src/shared': 'missing' }, ...flags))[0]!, / and 1 symbolic links/);
    assert.match((await run({ '/proj/src/shared.v2': 'missing', '/proj/src/notes.md': 'missing' }, ...flags))[0]!,
      / and 2 symbolic links/);
    assert.deepEqual(await run({ '/proj/src/node_modules': 'missing' }, ...flags), []);
  }
});

test('문서 상한을 넘는 결과는 정렬·직렬화하기 전에 멈춘다', async () => {
  const name = 'M'.repeat(2048);
  const calls = `import { NativeModules } from 'react-native'; const C = NativeModules['${name}'];${' C.run();'.repeat(10_000)}`;
  const listens = `import { DeviceEventEmitter as E } from 'react-native';${" E.addListener('Sync', f);".repeat(200)}`;
  const { fileSystem, reader } = tree({ '/proj/app.ts': calls });
  const result = await runExtractJsCommand(['extract-js', '/proj'], fileSystem, reader, fixedNow, '1.0.0');
  assert.equal(result.exitCode, 2);
  assert.equal(result.standardOutput, '');
  assert.match(result.standardError, /^extract-js result exceeds /);
  const files = [{ path: 'app.ts', text: calls }];
  const build = (limits: { facts: number; characters: number }) =>
    createJsFactsDocument(files, '1', '2026-01-01T00:00:00Z', '/proj', undefined, limits);
  assert.throws(() => build({ facts: 9_999, characters: Infinity }), FactBudgetError);
  assert.throws(() => build({ facts: Infinity, characters: 20_000_000 }), FactBudgetError);
  const document = build({ facts: 10_001, characters: 30_000_000 });
  assert.equal(document.facts.filter(({ kind }) => kind === 'method-invoke').length, 10_000);
  const buildEvents = (limits: { facts: number; characters: number }) =>
    createJsEventFactsDocument([{ path: 'app.ts', text: listens }], '1', '2026-01-01T00:00:00Z', '/proj', undefined, limits);
  assert.equal(buildEvents({ facts: 200, characters: Infinity }).facts.length, 200);
  assert.throws(() => buildEvents({ facts: 199, characters: Infinity }), FactBudgetError);
  assert.throws(() => buildEvents({ facts: 200, characters: 2_000 }), FactBudgetError);
});

test('문서 상한은 target 값과 한계 문장까지 더한 직렬화 길이와 정확히 같다', () => {
  const build = (calls: number, characters: number, channel = 'M'.repeat(2048), rest = '', skipped?: SkippedJsSources) => createJsFactsDocument(
    [{ path: 'app.ts', text: `const C = NativeModules['${channel}'];${' C.run();'.repeat(calls)}${rest}` }],
    '1', '2026-01-01T00:00:00Z', '/proj', skipped, { facts: Infinity, characters });
  const limit = 16 * 1024 * 1024;
  const document = build(7_600, Infinity);
  assert.ok(encodeSortedJson(document, true).length < limit);
  assert.ok(encodeSortedJson(document).length > limit);
  assert.throws(() => build(7_600, limit), FactBudgetError);
  /** 상한이 결과 길이와 같으면 같은 문서를 내고, 한 글자라도 모자라면 문서를 내지 않는다. */
  const exact = <T extends { limitations: readonly string[] }>(create: (characters: number) => T, limitations: number) => {
    const full = create(Infinity);
    assert.equal(full.limitations.length, limitations);
    const { length } = encodeSortedJson(full);
    assert.deepEqual(create(length), full);
    assert.throws(() => create(length - 1), FactBudgetError);
  };
  const skipped = { directories: 1, links: 1 };
  for (const channel of ['M'.repeat(2048), '모듈"A']) {
    for (const calls of [0, 1, 2, 30]) {
      exact((characters) => build(calls, characters, channel), 0);
      exact((characters) => build(calls, characters, channel, ' use(C);'), 1);
      exact((characters) => build(calls, characters, channel, ' use(C);', skipped), 2);
    }
  }
  exact((characters) => createJsFactsDocument([], '1', '2026-01-01T00:00:00Z', '/proj', skipped, { facts: Infinity, characters }), 2);
  for (const [count, extra, limitations] of [[0, '', 1], [1, '', 1], [50, ' E.addListener(name, f);', 2]] as const) {
    exact((characters) => createJsEventFactsDocument(
      [{ path: 'app.ts', text: `import { DeviceEventEmitter as E } from 'react-native';${" E.addListener('Sync', f);".repeat(count)}${extra}` }],
      '1', '2026-01-01T00:00:00Z', '/proj', undefined, { facts: Infinity, characters }), limitations);
  }
});

test('루트 바로 아래의 산출물과 종속성만 건너뛰면 한계를 내지 않고, 직접 넘긴 디렉터리는 읽는다', async () => {
  const { fileSystem, reader } = tree({
    '/proj/src/app.ts': "requireNativeModule('Cam');",
    '/proj/src/build/tool.ts': "requireNativeModule('Nested');",
    '/proj/dist/app.js': "requireNativeModule('Bundled');",
    '/proj/node_modules/dep/index.js': "requireNativeModule('Dep');",
  });
  const run = async (...inputs: string[]) => parseBridgeFactsDocument(JSON.parse((await runExtractJsCommand(
    ['extract-js', ...inputs, '--project', '/proj'], fileSystem, reader, fixedNow, '1.0.0')).standardOutput));
  assert.equal(skippedOf(await run('/proj')).length, 1);
  const explicit = await run('/proj', '/proj/src/build');
  assert.deepEqual(skippedOf(explicit), []);
  assert.deepEqual(explicit.facts.map(({ channel }) => channel).sort(), ['Cam', 'Nested']);
});

test('읽지 않은 JS 소스가 있으면 수신 측 미사용 진단은 -unverified다', async () => {
  const swift = JSON.stringify({
    format: 'bridge-facts', version: 1, tool: { name: 'swift', version: '1' }, platform: 'swift',
    target: 'react-native', generatedAt: '2026-01-01T00:00:00.000Z', project: '/proj', limitations: [],
    facts: [{ kind: 'module-export', target: 'react-native', channel: 'Lonely', dynamic: false,
      location: { path: 'ios/L.swift', line: 1, column: 1 } }],
  });
  const codes = async (sources: Record<string, string>) => {
    const { fileSystem, reader } = tree(sources);
    const js = (await runExtractJsCommand(
      ['extract-js', '/proj'], fileSystem, reader, fixedNow, '1.0.0')).standardOutput;
    const result = await runCheckCommand(['check', 'js.json', 'swift.json'],
      async (path) => path === 'js.json' ? js : swift);
    assert.equal(result.standardError, '');
    return JSON.parse(result.standardOutput).issues.map((issue: { code: string }) => issue.code);
  };
  assert.deepEqual(await codes({ '/proj/src/app.ts': 'export {};' }), ['module-export-without-import']);
  assert.deepEqual(await codes({ '/proj/src/app.ts': 'export {};', '/proj/src/build/x.ts': '' }),
    ['module-export-without-import-unverified']);
});

test('디렉터리 항목 수와 깊이 상한을 넘으면 문서 없이 코드 2다', async () => {
  const endless: ExtractJsFileSystem = {
    statPath: async () => 'directory',
    listDirectory: async () => [{ name: 'd', isFile: false, isDirectory: true }],
    realPath: async (path) => path,
  };
  const wide: ExtractJsFileSystem = {
    ...endless,
    listDirectory: async () => Array.from({ length: 200_001 }, (_, index) =>
      ({ name: `${index}.png`, isFile: true, isDirectory: false })),
  };
  for (const fileSystem of [endless, wide]) {
    const result = await runExtractJsCommand(
      ['extract-js', '/proj'], fileSystem, async () => '', fixedNow, '1.0.0');
    assert.equal(result.exitCode, 2);
    assert.equal(result.standardOutput, '');
    assert.match(result.standardError, /200000 directory entries or 64 levels/);
  }
});

test('계약이 거부하는 파일 경로는 문서를 내기 전에 코드 2로 알린다', async () => {
  for (const name of ['A:photo.js', 'line\nbreak.js']) {
    const { fileSystem, reader } = tree({ [`/proj/${name}`]: "requireNativeModule('Cam');" });
    for (const flags of [[], ['--events']]) {
      const result = await runExtractJsCommand(
        ['extract-js', '/proj', ...flags], fileSystem, reader, fixedNow, '1.0.0');
      assert.equal(result.exitCode, 2, name);
      assert.equal(result.standardOutput, '');
      assert.match(result.standardError, /cannot be recorded in bridge facts/);
      assert.equal(result.standardError.includes(name), false);
    }
  }
});

test('소비자가 받을 수 없는 수의 사실은 성공으로 내지 않는다', async () => {
  const { fileSystem, reader } = tree({
    '/proj/a.js': "requireNativeModule('Cam');\n".repeat(100_001),
  });
  const result = await runExtractJsCommand(
    ['extract-js', '/proj'], fileSystem, reader, fixedNow, '1.0.0');
  assert.equal(result.exitCode, 2);
  assert.equal(result.standardOutput, '');
  assert.match(result.standardError, /facts or the document size limit/);
});

test('추출한 호출이 사라지거나 바뀌어 check --strict의 종료 코드가 뒤집히지 않는다', async () => {
  const strict = async (sources: Record<string, string>, native: readonly string[]) => {
    const { fileSystem, reader } = tree(sources);
    const js = (await runExtractJsCommand(['extract-js', '/proj'], fileSystem, reader, fixedNow, '1.0.0')).standardOutput;
    const swift = JSON.stringify({
      format: 'bridge-facts', version: 1, tool: { name: 'swift', version: '1' }, platform: 'swift',
      target: 'react-native', generatedAt: '2026-01-01T00:00:00.000Z', project: '/proj', limitations: [],
      facts: native.map((name, index) => {
        const [channel, method] = name.split('.');
        return { kind: method === undefined ? 'module-export' : 'method-handle', channel, ...(method === undefined ? {} : { method }),
          dynamic: false, location: { path: 'ios/A.swift', line: index + 1, column: 1 } };
      }),
    });
    const result = await runCheckCommand(['check', '--strict', 'js.json', 'swift.json'], async (path) => path === 'js.json' ? js : swift);
    assert.equal(result.standardError, '');
    return [result.exitCode, JSON.parse(result.standardOutput).issues.map((issue: { code: string }) => issue.code)];
  };
  // 처리기가 없는 호출은 오류로 남는다.
  const generic = "const id = <T>(x: T) => x; NativeModules.Cam.snap(); const xml = '</T>';";
  const regex = 'const b = 0</a+/.source.length; NativeModules.Cam.snap();';
  for (const [path, source] of [['a.ts', generic], ['a.js', regex], ['a.ts', regex]] as const) {
    assert.deepEqual(await strict({ [`/proj/${path}`]: source }, ['Cam']), [1, ['unhandled-invocation']], source);
    assert.deepEqual(await strict({ [`/proj/${path}`]: source }, ['Cam', 'Cam.snap']), [0, []], source);
  }
  // 정규식 본문과 대역 객체의 메서드는 네이티브 호출이 아니다.
  assert.deepEqual(await strict({ '/proj/a.js': 'const b = 0</NativeModules.Fake.open()/.source.length; NativeModules.Cam.snap();' }, ['Cam', 'Cam.snap']), [0, []]);
  assert.equal((await strict({
    '/proj/api.ts': 'const Cam = NativeModules.Cam as Spec; export default Cam && {open(){}};',
    '/proj/main.ts': "import Api from './api'; Api.open();",
  }, ['Cam']))[0], 0);
  // JSX 속성과 이름이 같은 바인딩의 호출이 처리기를 살린다.
  assert.deepEqual(await strict({
    '/proj/a.jsx': 'const { Camera: camera } = NativeModules;\nconst take = () => camera.takePhoto();\nconst App = () => <Preview camera={camera} />;',
  }, ['Camera', 'Camera.takePhoto']), [0, []]);
});
