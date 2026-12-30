import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isolatedGitEnvironment } from './git-isolation.mjs';
import { globToRegExp, parseSpecCard, requiredTier } from './graph-harness.mjs';

const hubRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const harness = join(hubRoot, 'scripts', 'graph-harness.mjs');
const tier1 = 'Tier: 1\nClass: src/app.ts#scope\nInvariant: names stay bound\nNon-Goals: recursion\nOut: fix\n';
const tier2 = `${tier1.replace('Tier: 1', 'Tier: 2')}Spec: docs/specs/demo.md\n`;

/** 판정기를 별도 프로세스로 실행한다. 0이 아닌 종료 코드도 결과로 돌려준다. */
const runHarness = (args, options) => new Promise((resolveRun) => {
  execFile(process.execPath, [harness, ...args], { encoding: 'utf8', ...options }, (error, stdout, stderr) =>
    resolveRun({ status: error === null ? 0 : error.code, stdout, stderr }));
});

/** 임시 저장소 하나를 만든다. `main`이 기준이고 `change`가 PR 브랜치다. */
function fixture(t, config = { version: 1, repo: 'demo' }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'graph-harness-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, env: isolatedGitEnvironment(), encoding: 'utf8' });
  const write = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (subject, files) => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '-A');
    git('commit', '-q', '-m', subject);
  };
  const run = async (body, { args = [], environment = {} } = {}) => {
    const bodyFile = join(root, 'body.md');
    const out = join(root, 'evidence.json');
    rmSync(out, { force: true });
    writeFileSync(bodyFile, body);
    const { GITHUB_EVENT_PATH: _event, GITHUB_STEP_SUMMARY: _summary, GITHUB_RUN_ID: _run, ...inherited } = process.env;
    const result = await runHarness(['--repo', repo, '--base', 'main', '--head', 'change',
      '--pr-body-file', bodyFile, '--out', out, ...args], { env: { ...inherited, ...environment } });
    const evidence = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
    return { ...result, evidence, check: (id) => evidence.checks.find((row) => row.id === id) };
  };
  git('init', '-q', '-b', 'main');
  commit('chore: start', { '.github/harness.json': JSON.stringify(config), 'src/app.ts': 'one\n', 'README.md': 'readme\n' });
  return { root, repo, git, write, commit, run, branch: () => git('switch', '-q', '-c', 'change') };
}

// 사례마다 독립된 임시 저장소를 쓰므로 함께 실행한다.
describe('graph-harness', { concurrency: 6 }, () => {
  test('경로가 최저 Tier를 정하고 낮춰 선언하면 실패한다', async (t) => {
    const { git, commit, run, branch } = fixture(t);
    branch();
    commit('docs: wording', { 'README.md': 'better\n' });
    assert.equal((await run('Tier: 0\nSummary: wording only\n')).status, 0);
    assert.equal((await run('Tier: 0\nwording only\n')).status, 0, 'the next line is a summary too');
    assert.equal((await run('Tier: 0\n')).status, 1, 'Tier 0 still needs one line');

    commit('feat: code', { 'src/app.ts': 'two\n' });
    const downgraded = await run('Tier: 0\nSummary: small\n');
    assert.equal(downgraded.status, 1);
    assert.match(downgraded.check('spec-card').reason, /Tier 0 is below the path-required Tier 1/u);
    assert.equal(downgraded.evidence.minTier, 1);
    assert.equal((await run(tier1)).status, 0);

    commit('feat: contract', { 'docs/GRAPH-EXCHANGE.md': 'contract\n' });
    assert.equal((await run(tier1)).evidence.minTier, 2);
    assert.equal((await run(tier1)).status, 1);
    assert.match((await run(tier2)).check('spec-card').reason, /demo\.md is not in the PR head/u);
    commit('docs: spec', { 'docs/specs/demo.md': 'line\n'.repeat(81) });
    assert.match((await run(tier2)).check('spec-card').reason, /81 lines/u);
    commit('docs: shorter spec', { 'docs/specs/demo.md': 'line\n'.repeat(80) });
    assert.equal((await run(tier2)).status, 0);

    // 벡터를 옮겨 지우는 변경도 옛 경로로 판정한다.
    git('switch', '-q', 'main');
    commit('chore: vector', { 'conformance/demo.json': '{}\n' });
    git('switch', '-q', '-C', 'change');
    git('mv', 'conformance/demo.json', 'README-vector.md');
    git('commit', '-q', '-m', 'docs: move');
    assert.equal((await run('Tier: 0\nSummary: move\n')).evidence.minTier, 2);
  });

  test('설정 파일 변경은 설정과 무관하게 Tier 2다', () => {
    const tiers = { 2: [], 1: [], 0: ['**'] };
    assert.equal(requiredTier(['.github/harness.json'], tiers), 2);
    assert.equal(requiredTier(['src/app.ts'], tiers), 0);
    assert.equal(requiredTier([], tiers), 0);
    assert.equal(globToRegExp('**/*.md').test('.github/a.md'), true);
    assert.equal(globToRegExp('src/*.ts').test('src/a/b.ts'), false);
    assert.equal(globToRegExp('conformance/**').test('xconformance/a'), false);
  });

  test('스펙 카드의 빈 항목·자리 표시·주석은 채운 것으로 보지 않는다', async (t) => {
    const { commit, run, branch } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    for (const label of ['Class', 'Invariant', 'Non-Goals', 'Out']) {
      const missing = await run(tier1.replace(new RegExp(`^${label}:.*$`, 'mu'), `${label}:`));
      assert.equal(missing.status, 1, label);
      assert.match(missing.check('spec-card').reason, new RegExp(`missing ${label}`, 'u'));
    }
    assert.equal((await run(tier1.replace('Out: fix', 'Out: fix | limitation'))).status, 1);
    assert.equal((await run('')).status, 1);
    assert.equal((await run(`<!-- ${tier1} -->`)).status, 1);
    assert.equal((await run(tier1.replace('names stay bound', '<invariant>'))).status, 1);
    const template = readFileSync(join(hubRoot, '.github', 'pull_request_template.md'), 'utf8');
    assert.equal((await run(template)).status, 1, 'an untouched template does not pass');
    // GitHub 본문은 CRLF이고 굵은 글씨·줄 끝 설명이 섞일 수 있다.
    assert.equal((await run(tier1.replace('Tier: 1', '**Tier:** 1   # 0 | 1 | 2').replaceAll('\n', '\r\n'))).status, 0);
  });

  test('본문의 명령과 로그 명령은 데이터로만 남는다', async (t) => {
    const { root, commit, run, branch } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    const marker = join(root, 'executed');
    const result = await run(`${tier1}Class: $(touch ${marker})\n\`touch ${marker}\`\n::error::injected\n`);
    assert.equal(result.status, 0);
    assert.equal(existsSync(marker), false);
    assert.doesNotMatch(result.stdout, /injected/u);
  });

  test('리뷰 라운드는 2회까지 통과하고 3회는 실패한다', async (t) => {
    const { commit, run, branch } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    assert.equal((await run(`${tier1}Review-Round: 2\n`)).status, 0);
    const third = await run(`${tier1}Review-Round: 3\n`);
    assert.equal(third.status, 1);
    assert.equal(third.check('review-round').status, 'fail');
    assert.equal(third.evidence.loop.reviewRound, 3);
    assert.equal((await run(`Review-Round: 1\n${tier1}Review-Round: 3\n`)).status, 1, 'the largest round counts');
    assert.equal((await run(`${tier1}Review-Round: final\n`)).status, 1);
    assert.equal(parseSpecCard(tier1).reviewRound, null);
  });

  test('30일 안의 fix 3건은 Tier 2를 요구하고 2건은 요구하지 않는다', async (t) => {
    const { commit, run, branch, git } = fixture(t);
    commit('fix: one', { 'src/app.ts': 'a\n' });
    commit('fix(scope): two', { 'src/app.ts': 'b\n', 'src/app.test.ts': 'b\n' });
    commit('fixture: not a fix', { 'src/app.ts': 'c\n' });
    branch();
    commit('fix: PR commits are not counted', { 'src/app.ts': 'd\n', 'docs/specs/demo.md': 'root cause\n' });
    const two = await run(tier1);
    assert.equal(two.status, 0);
    assert.equal(two.evidence.loop.hotspot30dMax, 2);

    git('switch', '-q', 'main');
    commit('fix(scope)!: three', { 'src/other.ts': 'x\n', 'src/app.ts': 'e\n' });
    git('switch', '-q', '-C', 'change');
    commit('fix: fourth', { 'src/app.ts': 'f\n', 'docs/specs/demo.md': 'root cause\n' });
    const three = await run(tier1);
    assert.equal(three.status, 1);
    assert.equal(three.check('hotspot-30d').status, 'fail');
    assert.equal(three.evidence.minTier, 2);
    assert.deepEqual(three.evidence.loop.hotspots, [{ file: 'src/app.ts', fixes: 3 }]);
    assert.equal((await run(tier2)).status, 0);
  });

  test('30일이 지난 fix는 세지 않는다', async (t) => {
    const { git, write, run, branch } = fixture(t);
    const old = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString();
    for (const text of ['a', 'b', 'c']) {
      write('src/app.ts', text);
      git('add', '-A');
      execFileSync('git', ['-C', git('rev-parse', '--show-toplevel').trim(), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `fix: ${text}`], { env: { ...isolatedGitEnvironment(), GIT_COMMITTER_DATE: old } });
    }
    branch();
    write('src/app.ts', 'd');
    git('commit', '-qam', 'fix: d');
    assert.equal((await run(tier1)).evidence.loop.hotspot30dMax, 0);
  });

  test('제품 순증만 세고 +40은 조용히, +41은 경고로 남긴다', async (t) => {
    const { commit, run, branch } = fixture(t);
    branch();
    const lines = (count) => 'x\n'.repeat(count);
    commit('feat: forty', { 'src/new.ts': lines(40), 'src/new.test.ts': lines(500), 'docs/a.md': lines(500), 'fixtures/a.ts': lines(500) });
    const forty = await run(tier1);
    assert.equal(forty.evidence.loop.netProdLoc, 40);
    assert.equal(forty.check('loc-valve').status, 'pass');
    commit('feat: one more', { 'src/new.ts': lines(41) });
    const more = await run(tier1);
    assert.equal(more.status, 0, 'the valve is an advisory');
    assert.equal(more.check('loc-valve').status, 'warn');
    assert.match(more.stdout, /::warning title=graph-harness loc-valve::net production LoC \+41/u);
    commit('docs: spec', { 'docs/specs/demo.md': 'root cause\n' });
    assert.equal((await run(tier2)).check('loc-valve').status, 'pass');
  });

  test('증거 문서는 정해진 필드를 담고 specSha256은 스펙이 같을 때만 같다', async (t) => {
    const { root, repo, git, commit, run, branch, write } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n', 'docs/specs/demo.md': 'root cause\n' });
    const summaryFile = join(root, 'summary.md');
    const actionSha = 'a'.repeat(40);
    const first = await run(tier2, { environment: { GITHUB_RUN_ID: '42', GITHUB_STEP_SUMMARY: summaryFile, GRAPH_HARNESS_ACTION_REF: actionSha } });
    const { evidence } = first;
    assert.deepEqual(Object.keys(evidence), ['format', 'version', 'repo', 'baseSha', 'headSha', 'testedSha', 'runId', 'tier', 'minTier',
      'specSha256', 'actionSha', 'loop', 'checks', 'verdict']);
    assert.deepEqual([evidence.format, evidence.version, evidence.repo, evidence.runId, evidence.tier, evidence.verdict],
      ['graph-harness-evidence', 1, 'demo', '42', 2, 'PASS']);
    assert.deepEqual([evidence.baseSha, evidence.headSha, evidence.testedSha, evidence.actionSha],
      [...['main', 'change', 'HEAD'].map((ref) => git('rev-parse', ref).trim()), actionSha]);
    assert.deepEqual(Object.keys(evidence.loop), ['reviewRound', 'hotspot30dMax', 'hotspots', 'netProdLoc']);
    assert.match(readFileSync(summaryFile, 'utf8'), /Graph harness: PASS[\s\S]*\| spec-card \| pass \|/u);
    assert.equal(git('status', '--porcelain'), '', 'the harness writes nothing into the repository');

    const hash = evidence.specSha256;
    assert.match(hash, /^[0-9a-f]{64}$/u);
    assert.equal((await run(`${tier2}\nReview-Round: 2\nrun: https://example.invalid/1\n`.replaceAll('\n', '\r\n'))).evidence.specSha256, hash);
    assert.notEqual((await run(tier2.replace('names stay bound', 'other'))).evidence.specSha256, hash);
    write('docs/specs/demo.md', 'another cause\n');
    git('commit', '-qam', 'docs: spec');
    assert.notEqual((await run(tier2)).evidence.specSha256, hash);
    assert.equal((await run(tier2, { args: ['--out', join(repo, 'evidence.json')] })).status, 2, 'evidence never lands in the repository');
  });

  test('정본과 같은 사본만 통과하고 손댄 사본과 빠진 필수 suite는 실패한다', async (t) => {
    const { repo, commit, run, branch, write } = fixture(t, { version: 1, repo: 'tsograph', conformanceRepo: 'tsograph' });
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    assert.equal((await run(tier1)).check('conformance').status, 'fail', 'a producer without a record fails');
    cpSync(join(hubRoot, 'conformance'), join(repo, 'conformance'), { recursive: true });
    assert.equal((await run(tier1)).check('conformance').status, 'pass');

    const sums = readFileSync(join(repo, 'conformance', 'SHA256SUMS'), 'utf8');
    write('conformance/SHA256SUMS', sums.replace(/^.*sql-relations\.json\n/mu, ''));
    assert.match((await run(tier1)).check('conformance').reason, /sql-relations\.json: not-vendored/u);
    write('conformance/SHA256SUMS', sums);
    write('conformance/sql-relations.json', '{}\n');
    const tampered = await run(tier1);
    assert.equal(tampered.status, 1);
    assert.match(tampered.check('conformance').reason, /sql-relations\.json: modified/u);
  });

  test('isthmus는 자기 정본을, 선언 측은 건너뜀을 기록한다', async (t) => {
    const hub = fixture(t, { version: 1, repo: 'isthmus', conformanceRepo: 'isthmus' });
    cpSync(join(hubRoot, 'conformance'), join(hub.repo, 'conformance'), { recursive: true });
    hub.branch();
    assert.equal((await hub.run('Tier: 0\nSummary: none\n')).check('conformance').status, 'pass');
    hub.write('conformance/unlisted.json', '{}\n');
    assert.match((await hub.run('Tier: 0\nSummary: none\n')).check('conformance').reason, /unlisted\.json/u);

    const declarations = fixture(t, { version: 1, repo: 'schemagraph', conformanceRepo: null });
    declarations.branch();
    assert.deepEqual((await declarations.run('Tier: 0\nSummary: none\n')).check('conformance'),
      { id: 'conformance', status: 'skipped', reason: 'decl-side producer' });
  });

  test('isthmus 저장소 링크는 고정된 허브의 공유 스펙으로 읽는다', async (t) => {
    const { commit, run, branch } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    const shared = (name) => tier2.replace('docs/specs/demo.md', `https://github.com/ictechgy/isthmus/blob/${'a'.repeat(40)}/docs/specs/${name}.md`);
    assert.equal((await run(shared('lean-harness'))).status, 0);
    assert.equal((await run(shared('absent'))).status, 1);
  });

  test('PR 이벤트에서 본문과 commit을 읽는다', async (t) => {
    const { root, repo, git, commit, branch } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    const run = async (event) => {
      const path = join(root, 'event.json');
      writeFileSync(path, JSON.stringify(event));
      const environment = { ...process.env, GITHUB_EVENT_PATH: path, RUNNER_TEMP: root, GITHUB_STEP_SUMMARY: '' };
      return (await runHarness([], { cwd: repo, env: environment })).status;
    };
    const pull = (body) => ({ pull_request: { body, base: { sha: git('rev-parse', 'main').trim() }, head: { sha: git('rev-parse', 'change').trim() } } });
    assert.equal(await run(pull(tier1)), 0);
    assert.equal(JSON.parse(readFileSync(join(root, 'evidence.json'), 'utf8')).verdict, 'PASS');
    assert.equal(await run(pull(null)), 1);
    assert.equal(await run({ after: 'push event' }), 2);
  });

  test('판정할 수 없는 입력은 2로 끝나고 증거를 남기지 않는다', async (t) => {
    const { root, repo, git, commit, run, branch, write } = fixture(t);
    branch();
    commit('feat: code', { 'src/app.ts': 'two\n' });
    assert.equal((await run(tier1, { args: ['--unknown'] })).status, 2);
    assert.equal((await run(tier1, { args: ['--base', 'absent'] })).status, 2);
    git('switch', '-q', 'main');
    assert.equal((await run(tier1)).status, 2, 'the checkout must contain the head');
    git('switch', '-q', 'change');
    for (const config of ['{', '[]', '{"version":2}', '{"tiers":{"3":[]}}', '{"conformanceRepo":"other"}']) {
      write('.github/harness.json', config);
      const result = await run(tier1);
      assert.equal(result.status, 2, config);
      assert.equal(result.evidence, null);
    }
    git('checkout', '-q', '--', '.');
    execFileSync('git', ['clone', '-q', '--depth=1', '--branch=change', `file://${repo}`, join(root, 'shallow')], { env: { ...isolatedGitEnvironment(), GIT_ALLOW_PROTOCOL: 'file' } });
    assert.match((await run(tier1, { args: ['--repo', join(root, 'shallow'), '--base', 'HEAD', '--head', 'HEAD'] })).stderr, /fetch-depth: 0/u);
  });
});
