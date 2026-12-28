import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import Cache from '../src/tileSources/cache.ts';
import {measureCache} from '../src/tileSources/measureCache.ts';
import Tile from '../src/utils/Tile.ts';

const cwd = process.cwd();
const data = new Uint8Array(10_000).fill(1);
let dir = '';

function add(source: string, count: number): void {
  const cache = Cache.open();
  for (let x = 0; x < count; x += 1) {
    cache.addTile(source, new Tile(x, 0, 10), data, new Date());
  }

  cache.close();
}

function getTiles(): Record<string, number> {
  return Object.fromEntries(
    measureCache().map(({source, tiles}) => [source, tiles]),
  );
}

describe('measureCache', () => {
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

  it('sees tiles that are not in the file yet', () => {
    const cache = Cache.open();
    for (const x of [0, 1]) {
      cache.addTile('A', new Tile(x, 0, 10), data, new Date());
      assert.deepEqual(getTiles(), {A: x + 1});
    }

    cache.close();
    assert.deepEqual(getTiles(), {A: 2});
  });

  it('divides the size of the cache between the sources', () => {
    add('A', 100);
    add('B', 300);
    const [a, b] = measureCache();
    assert.deepEqual([a.source, b.source], ['A', 'B']);
    assert.ok(Math.abs(b.bytes - 3 * a.bytes) < 5);
    const cache = Cache.open();
    assert.ok(Math.abs(a.bytes + b.bytes - cache.size) < 5);
    cache.close();
  });

  it('keeps up with a cache that is written to and deleted', async () => {
    for (const count of [5, 50]) {
      add('B', count);
      assert.deepEqual(getTiles(), {B: count});
    }

    await rm('cache/tiles.sqlite');
    assert.deepEqual(getTiles(), {});
    assert.deepEqual(await readdir('cache'), []);
    await rm('cache', {recursive: true});
    assert.deepEqual(getTiles(), {});
  });
});
