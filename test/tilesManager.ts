import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import {registry} from '../src/metrics.ts';
import Cache from '../src/tileSources/cache.ts';
import {cleanCache} from '../src/tileSources/cleanCache.ts';
import TilesManager, {type JobSource} from '../src/tileSources/tilesManager.ts';
import type {SourceDescriptor} from '../src/types.ts';
import Tile from '../src/utils/Tile.ts';

const cwd = process.cwd();
let dir = '';
let requests: string[] = [];
let busiest = 0;
let open = 0;
let answer: (path: string) => number = () => 200;
let descriptor: SourceDescriptor = {
  Name: 'Test',
  Address: '',
  minZoom: 0,
  maxZoom: 20,
  attribution: '',
};
const server = createServer((req, res) => {
  const path = req.url!;
  requests.push(path);
  open += 1;
  busiest = Math.max(busiest, open);
  setTimeout(() => {
    open -= 1;
    res.writeHead(answer(path), {etag: 'etag'}).end(path);
  }, 5);
});

function getTiles(count: number, y = 0): Tile[] {
  return Array.from({length: count}, (_value, x) => new Tile(x, y, 10));
}

function openSource(manager: TilesManager): JobSource {
  const source = manager.getSource(descriptor);
  source.init();
  return source;
}

async function getAll(source: JobSource, tiles: Tile[]): Promise<string[]> {
  const data = await Promise.all(tiles.map((tile) => source.getTileData(tile)));
  return data.map((tile) => new TextDecoder().decode(tile));
}

describe('TilesManager', () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-tiles-'));
    process.chdir(dir);
    await new Promise<void>((resolve) => {
      server.listen(0, resolve);
    });
  });

  beforeEach(() => {
    const {port} = server.address() as {port: number};
    descriptor = {
      ...descriptor,
      Address: `http://127.0.0.1:${port}/{z}/{x}/{y}`,
    };
    requests = [];
    busiest = 0;
    answer = () => 200;
  });

  afterEach(async () => {
    await rm('cache', {recursive: true, force: true});
  });

  after(async () => {
    server.close();
    process.chdir(cwd);
    await rm(dir, {recursive: true, force: true});
  });

  it('downloads a tile that several jobs need only once', async () => {
    const manager = new TilesManager();
    const sources = [openSource(manager), openSource(manager)];
    const tiles = getTiles(50);
    const results = await Promise.all(
      // The second in the opposite order, so that they meet half way
      [tiles, tiles.toReversed()].map((list, i) => getAll(sources[i], list)),
    );
    assert.equal(requests.length, tiles.length);
    assert.deepEqual(results[1].toReversed(), results[0]);
    assert.equal(results[0][7], '/10/7/0');

    for (const source of sources) {
      source.close();
    }

    // From the cache, once everything was closed
    const later = openSource(new TilesManager());
    assert.deepEqual(await getAll(later, tiles), results[0]);
    later.close();
    assert.equal(requests.length, tiles.length);
  });

  it('keeps the cache open until the last job is done with it', async () => {
    const manager = new TilesManager();
    const [first, second] = [openSource(manager), openSource(manager)];
    await getAll(first, getTiles(3));
    first.close();
    await getAll(second, getTiles(5));
    second.close();
    assert.equal(requests.length, 5);
  });

  it('takes turns between jobs, 10 downloads at a time in all', async () => {
    const manager = new TilesManager();
    const [big, small] = [openSource(manager), openSource(manager)];
    const bigTiles = getAll(big, getTiles(200));
    await getAll(small, getTiles(10, 1));
    // 10 of the big job before the small one, and then one for one
    assert.ok(requests.length < 50, `${requests.length} requests`);
    await bigTiles;
    assert.equal(requests.length, 210);
    assert.equal(busiest, 10);
    assert.deepEqual([manager.size, manager.pending], [0, 0]);
    big.close();
    small.close();
  });

  it('gives a failure to every job that waits for the tile', async () => {
    answer = () => 404;
    const manager = new TilesManager();
    const sources = [openSource(manager), openSource(manager)];
    const [tile] = getTiles(1);
    const results = await Promise.allSettled(
      sources.map((source) => source.getTileData(tile)),
    );
    assert.deepEqual(
      results.map(({status}) => status),
      ['rejected', 'rejected'],
    );
    assert.equal(requests.length, 1);

    // It is not remembered, so a later request tries again.
    answer = () => 200;
    assert.deepEqual(await getAll(sources[0], [tile]), ['/10/0/0']);
    for (const source of sources) {
      source.close();
    }
  });

  it('lets others go ahead while it waits to retry', async () => {
    const failed = new Set<string>();
    // The first 10 fail once, and would fill up all the downloads.
    answer = (path) => {
      if (path.endsWith('/0') && !failed.has(path)) {
        failed.add(path);
        return 503;
      }

      return 200;
    };
    const manager = new TilesManager();
    const [first, second] = [openSource(manager), openSource(manager)];
    let retried = false;
    const retries = getAll(first, getTiles(10)).then((tiles) => {
      retried = true;
      return tiles;
    });
    await getAll(second, getTiles(20, 1));
    assert.equal(retried, false);
    assert.equal((await retries).length, 10);
    assert.equal(requests.length, 40);
    assert.equal(manager.pending, 0);
    first.close();
    second.close();
  });

  it('gets previews, without retrying them', async () => {
    const manager = new TilesManager();
    const [tile, other] = getTiles(2);
    const {signal} = new AbortController();
    const data = await manager.getPreviewTile(descriptor, tile, signal);
    assert.equal(new TextDecoder().decode(data), '/10/0/0');
    await manager.getPreviewTile(descriptor, tile, signal);
    assert.equal(requests.length, 1);

    answer = () => 503;
    await assert.rejects(manager.getPreviewTile(descriptor, other, signal));
    assert.equal(requests.length, 2);
    assert.equal(manager.pending, 0);
  });

  it('gives up a preview that nobody waits for any more', async () => {
    const manager = new TilesManager();
    const controller = new AbortController();
    const previews = Promise.allSettled(
      getTiles(30).map((tile) =>
        manager.getPreviewTile(descriptor, tile, controller.signal),
      ),
    );
    controller.abort();
    const results = await previews;
    assert.ok(results.every(({status}) => status === 'rejected'));
    assert.ok(requests.length <= 10, `${requests.length} requests`);
    assert.deepEqual([manager.size, manager.pending], [0, 0]);
  });

  it('asks the source again only once a tile is not fresh any more', async () => {
    const tiles = getTiles(3);
    for (const [freshMs, expected] of [
      [undefined, 3],
      [60_000, 3],
      [0, 6],
    ]) {
      const source = openSource(new TilesManager(freshMs));
      // eslint-disable-next-line no-await-in-loop
      await getAll(source, tiles);
      source.close();
      assert.equal(requests.length, expected);
    }
  });

  it('counts each tile once, by how much the cache helped', async () => {
    descriptor = {...descriptor, Name: 'Counted'};
    try {
      for (const freshMs of [60_000, 60_000, 0]) {
        const manager = new TilesManager(freshMs);
        const [first, second] = [openSource(manager), openSource(manager)];
        // eslint-disable-next-line no-await-in-loop
        await Promise.all([
          getAll(first, getTiles(3)),
          // The first tile is under way by then
          getAll(second, getTiles(1)),
        ]);
        first.close();
        second.close();
      }
    } finally {
      descriptor = {...descriptor, Name: 'Test'};
    }

    const scrape = await registry.metrics();
    for (const [result, count] of [
      ['miss', 3],
      ['stale', 3],
      ['hit', 6],
    ]) {
      const series = `omfg_tile_cache_requests_total{source="Counted",result="${result}"} ${count}\n`;
      assert.ok(scrape.includes(series), series);
    }
  });

  it('can clean the cache in the middle of a job', async () => {
    const source = openSource(new TilesManager());
    const tiles = getTiles(300);
    const [results] = await Promise.all([
      getAll(source, tiles),
      cleanCache({unusedMs: Infinity, maxBytes: 0}),
    ]);
    assert.equal(results[299], '/10/299/0');
    await cleanCache({unusedMs: Infinity, maxBytes: 0});
    assert.deepEqual(await getAll(source, tiles.slice(0, 1)), ['/10/0/0']);
    source.close();
    const cache = Cache.open();
    assert.ok(cache.getTile('Test', tiles[0]));
    assert.equal(cache.getTile('Test', tiles[1]), undefined);
    cache.close();
  });

  it('estimates the time from the tiles that are missing', async () => {
    const manager = new TilesManager();
    const tiles = getTiles(1000);
    const source = manager.getSource(descriptor);
    // 250 ms each until there is something to go by, 10 at a time
    assert.equal(source.estimate(tiles), 25_000);

    source.init();
    await getAll(source, tiles.slice(0, 500));
    assert.equal(source.estimate(tiles.slice(0, 500)), 0);
    const estimate = source.estimate(tiles);
    assert.ok(estimate > 0 && estimate < 12_500, `${estimate} ms`);
    source.close();
  });
});
