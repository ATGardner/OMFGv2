import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import Cache from '../src/tileSources/cache.ts';
import {measureCaches} from '../src/tileSources/measureCaches.ts';
import Tile from '../src/utils/Tile.ts';

const cwd = process.cwd();
const data = new Uint8Array(10_000).fill(1);
let dir = '';

function add(cache: Cache, count: number): void {
  for (let x = 0; x < count; x += 1) {
    cache.addTile(new Tile(x, 0, 10), data, new Date());
  }
}

async function getTiles(): Promise<Record<string, number>> {
  const caches = await measureCaches();
  return Object.fromEntries(caches.map(({source, tiles}) => [source, tiles]));
}

describe('measureCaches', () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-measure-'));
    process.chdir(dir);
  });

  beforeEach(async () => {
    await mkdir('cache');
  });

  afterEach(async () => {
    await rm('cache', {recursive: true, force: true});
  });

  after(async () => {
    process.chdir(cwd);
    await rm(dir, {recursive: true, force: true});
  });

  it('sees tiles that are not in the file yet', async () => {
    const cache = Cache.open('A');
    add(cache, 100);
    assert.deepEqual(await getTiles(), {A: 100});
    // The same tiles again
    add(cache, 101);
    const [{bytes, tiles}] = await measureCaches();
    assert.equal(tiles, 101);
    assert.ok(bytes > 1_010_000 && bytes < 1_500_000, `${bytes} bytes`);
    cache.close();
    assert.deepEqual(await getTiles(), {A: 101});
  });

  it('keeps up with caches that are written to and deleted', async () => {
    for (const count of [5, 50]) {
      const cache = Cache.open('B');
      add(cache, count);
      cache.close();
      // eslint-disable-next-line no-await-in-loop
      assert.deepEqual(await getTiles(), {B: count});
    }

    await rm('cache/B');
    assert.deepEqual(await getTiles(), {});
    assert.deepEqual(await readdir('cache'), []);
  });

  it('skips what is not a cache, also when there is no folder', async () => {
    await writeFile('cache/notes.txt', 'not a database at all');
    assert.deepEqual(await getTiles(), {});
    await rm('cache', {recursive: true});
    assert.deepEqual(await getTiles(), {});
  });
});
