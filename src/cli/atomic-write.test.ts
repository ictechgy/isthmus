import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { writeTextAtomically } from './atomic-write.ts';

test('원자 쓰기는 대상을 교체하고 임시 파일을 남기지 않는다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    const target = join(root, 'baseline.json');
    await writeTextAtomically(target, 'first');
    await writeTextAtomically(target, 'second');

    assert.equal(await readFile(target, 'utf8'), 'second');
    assert.deepEqual(await readdir(root), ['baseline.json']);
    if (process.platform !== 'win32') {
      const mode = (await stat(target)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('교체에 실패하면 임시 파일만 정리한다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    // 대상을 비우지 않은 디렉터리로 만들어 rename이 실패하게 한다.
    const target = join(root, 'baseline.json');
    await mkdir(target);
    await writeFile(join(target, 'occupant'), 'x', { encoding: 'utf8' });

    await assert.rejects(
      () => writeTextAtomically(target, 'contents'),
    );
    assert.deepEqual(await readdir(root), ['baseline.json']);
    assert.deepEqual(await readdir(target), ['occupant']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('미리 놓인 임시 파일이 있으면 배타 생성이 실패하고 그 파일을 건드리지 않는다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    const target = join(root, 'baseline.json');
    const temporary = join(root, 'predicted.tmp');
    await writeFile(temporary, 'attacker', { encoding: 'utf8' });

    await assert.rejects(() =>
      writeTextAtomically(target, 'contents', () => temporary)
    );
    assert.equal(await readFile(temporary, 'utf8'), 'attacker');
    assert.deepEqual(await readdir(root), ['predicted.tmp']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('임시 이름에 심링크가 놓여 있으면 대상 파일을 덮어쓰지 않는다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    const victim = join(root, 'victim');
    await writeFile(victim, 'original', { encoding: 'utf8' });
    const target = join(root, 'baseline.json');
    const temporary = join(root, 'predicted.tmp');
    await symlink(victim, temporary);

    await assert.rejects(() =>
      writeTextAtomically(target, 'contents', () => temporary)
    );
    assert.equal(await readFile(victim, 'utf8'), 'original');
    // 배타 생성이 거부된 심링크는 우리 것이 아니므로 그대로 둔다.
    assert.equal(
      (await readdir(root)).includes('predicted.tmp'),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('대상이 심링크면 링크와 가리키던 파일을 모두 그대로 두고 거부한다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    const shared = join(root, 'shared.json');
    await writeFile(shared, 'original', { encoding: 'utf8' });
    const target = join(root, 'baseline.json');
    await symlink(shared, target);

    await assert.rejects(() => writeTextAtomically(target, 'contents'), /symbolic link/);
    assert.equal((await lstat(target)).isSymbolicLink(), true);
    assert.equal(await readFile(shared, 'utf8'), 'original');
    assert.deepEqual((await readdir(root)).sort(), ['baseline.json', 'shared.json']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('이미 있는 파일의 권한은 교체 뒤에도 유지한다', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'isthmus-atomic-write-'));
  try {
    const target = join(root, 'baseline.json');
    await writeFile(target, 'first', { encoding: 'utf8' });
    for (const mode of [0o664, 0o644, 0o600]) {
      await chmod(target, mode);
      await writeTextAtomically(target, `mode ${mode}`);
      assert.equal((await stat(target)).mode & 0o777, mode);
      assert.equal(await readFile(target, 'utf8'), `mode ${mode}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
