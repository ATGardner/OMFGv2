import assert from 'node:assert/strict';
import {statSync} from 'node:fs';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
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

const FILE = 'cache/tiles.sqlite';
const DAY = 24 * 60 * 60 * 1000;
const cwd = process.cwd();
const data = new Uint8Array(10_000).fill(1);
let dir = '';

function add(name: string, count: number, y = 0): void {
  const cache = Cache.open();
  for (let x = 0; x < count; x += 1) {
    cache.addTile(name, new Tile(x, y, 10), data, new Date(), 'etag');
  }

  cache.close();
}

function has(name: string, x: number, y = 0): boolean {
  const cache = Cache.open();
  const found = cache.getTile(name, new Tile(x, y, 10));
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
    const cache = Cache.open();
    assert.ok(cache.useTile('A', new Tile(3, 0, 10)));
    // Looking does not count
    assert.ok(cache.getTile('A', new Tile(4, 0, 10)));
    cache.close();
    mock.timers.tick(20 * DAY);
    await cleanCache({unusedMs: 30 * DAY, maxBytes: Infinity});
    assert.deepEqual(
      [2, 3, 4, 499].map((x) => has('A', x)),
      [false, true, false, false],
    );
    // The space went back to the disk
    assert.ok(statSync(FILE).size < 100_000);
  });

  it('keeps all sources together below the limit, oldest tiles first', async () => {
    add('A', 300);
    mock.timers.tick(DAY);
    add('B', 300);
    mock.timers.tick(DAY);
    add('A', 300, 1);
    const maxBytes = 5_500_000;
    await cleanCache({unusedMs: Infinity, maxBytes});
    assert.ok(statSync(FILE).size <= maxBytes);
    assert.deepEqual(
      [has('A', 299), has('B', 0), has('B', 299), has('A', 0, 1)],
      [false, false, true, true],
    );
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

  it('deletes the caches of older versions, and no other files', async () => {
    for (const [name, columns] of [
      ['OpenTopoMap', 'x, y, z, data, last_check, etag'],
      ['other.db', 'x, y, z, image'],
    ]) {
      const db = new DatabaseSync(`cache/${name}`);
      db.exec(`CREATE TABLE tiles (${columns});`);
      db.close();
    }

    await writeFile('cache/notes.txt', 'not a database at all');
    await writeFile('cache/empty', '');
    await mkdir('cache/lost+found');
    add('A', 1);
    await cleanCache({unusedMs: Infinity, maxBytes: Infinity});
    assert.deepEqual((await readdir('cache')).sort(), [
      'empty',
      'lost+found',
      'notes.txt',
      'other.db',
      'tiles.sqlite',
    ]);
    assert.ok(has('A', 0));
  });
});
