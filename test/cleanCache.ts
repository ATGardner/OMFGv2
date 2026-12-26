import assert from 'node:assert/strict';
import {existsSync, statSync} from 'node:fs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  it,
  mock,
} from 'node:test';
import {registry} from '../src/metrics.ts';
import Cache from '../src/tileSources/cache.ts';
import {cleanCache} from '../src/tileSources/cleanCache.ts';
import Tile from '../src/utils/Tile.ts';

const DAY = 24 * 60 * 60 * 1000;
const cwd = process.cwd();
const data = new Uint8Array(10_000).fill(1);
let dir = '';

function add(name: string, count: number, y = 0): void {
  const cache = Cache.open(name);
  for (let x = 0; x < count; x += 1) {
    cache.addTile(new Tile(x, y, 10), data, new Date(), 'etag');
  }

  cache.close();
}

function has(name: string, x: number, y = 0): boolean {
  const cache = Cache.open(name);
  const found = cache.getTile(new Tile(x, y, 10));
  cache.close();
  return Boolean(found);
}

describe('cleanCache', () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-clean-'));
    process.chdir(dir);
  });

  beforeEach(async () => {
    await mkdir('cache');
    mock.timers.enable({apis: ['Date'], now: Date.UTC(2026, 0, 1)});
  });

  afterEach(async () => {
    mock.timers.reset();
    await rm('cache', {recursive: true, force: true});
  });

  after(async () => {
    process.chdir(cwd);
    await rm(dir, {recursive: true, force: true});
  });

  it('deletes only the tiles that nobody used', async () => {
    add('A', 500);
    mock.timers.tick(20 * DAY);
    const cache = Cache.open('A');
    assert.ok(cache.useTile(new Tile(3, 0, 10)));
    // Looking does not count
    assert.ok(cache.getTile(new Tile(4, 0, 10)));
    cache.close();
    mock.timers.tick(20 * DAY);
    await cleanCache({unusedMs: 30 * DAY, maxBytes: Infinity});
    assert.deepEqual(
      [2, 3, 4, 499].map((x) => has('A', x)),
      [false, true, false, false],
    );
    // The space went back to the disk
    assert.ok(statSync('cache/A').size < 100_000);
  });

  it('removes a cache that has nothing left', async () => {
    add('A', 3);
    mock.timers.tick(2 * DAY);
    await cleanCache({unusedMs: DAY, maxBytes: Infinity});
    assert.equal(existsSync('cache/A'), false);
  });

  it('keeps all caches together below the limit, oldest tiles first', async () => {
    add('A', 300);
    mock.timers.tick(DAY);
    add('B', 300);
    mock.timers.tick(DAY);
    add('A', 300, 1);
    const maxBytes = 5_500_000;
    await cleanCache({unusedMs: Infinity, maxBytes});
    assert.ok(statSync('cache/A').size + statSync('cache/B').size <= maxBytes);
    assert.deepEqual(
      [has('A', 299), has('B', 0), has('B', 299), has('A', 0, 1)],
      [false, false, true, true],
    );
  });

  it('counts the tiles of an older cache as used now', async () => {
    const db = new DatabaseSync('cache/Old');
    db.exec(
      'CREATE TABLE tiles (x integer, y integer, z integer, data blob, last_check DATETIME, etag text, PRIMARY KEY (x, y, z));',
    );
    db.exec("INSERT INTO tiles VALUES (1, 0, 10, x'01', 0, 'etag');");
    db.close();
    const limits = {unusedMs: 30 * DAY, maxBytes: Infinity};
    await cleanCache(limits);
    mock.timers.tick(29 * DAY);
    await cleanCache(limits);
    assert.ok(has('Old', 1));
    mock.timers.tick(2 * DAY);
    await cleanCache(limits);
    assert.equal(has('Old', 1), false);
  });

  it('counts what it deletes, by reason', async () => {
    add('Unused', 3);
    mock.timers.tick(2 * DAY);
    add('Big', 300);
    await cleanCache({unusedMs: DAY, maxBytes: 0});
    const scrape = await registry.metrics();
    for (const [labels, count] of [
      ['source="Unused",reason="unused"', 3],
      ['source="Unused",reason="size"', 0],
      ['source="Big",reason="unused"', 0],
      ['source="Big",reason="size"', 300],
    ]) {
      const series = `omfg_tile_cache_deleted_tiles_total{${labels}} ${count}\n`;
      assert.ok(scrape.includes(series), series);
    }
  });

  it('leaves other files alone', async () => {
    await writeFile('cache/notes.txt', 'not a database at all');
    await mkdir('cache/lost+found');
    add('A', 1);
    await cleanCache({unusedMs: Infinity, maxBytes: 0});
    assert.ok(existsSync('cache/notes.txt'));
    assert.equal(existsSync('cache/A'), false);
  });
});
