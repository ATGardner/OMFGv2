import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import type {Histogram} from '@prometheus-io/client';
import express from 'express';
import {
  initSourceMetrics,
  metricsMiddleware,
  observeTileDownload,
  registry,
  trackTileCache,
  trackTileQueue,
} from '../src/metrics.ts';

/*
 * The registry is module-level and shared by every test in this file, so
 * nothing here asserts an absolute count — each test reads the series it cares
 * about before and after and compares the delta.
 */
async function histogramCount(
  name: string,
  labels: Record<string, string>,
): Promise<number> {
  /*
   * The registry types every metric it hands back as the base `Metric`, whose
   * values carry no `metricName` — only a histogram's do, and `_count` is the
   * series these tests are after.
   */
  const metric = registry.getSingleMetric(name) as
    Histogram<string> | undefined;
  assert.ok(metric, `${name} is not registered`);
  const {values} = await metric.get();
  const match = values.find(
    (value) =>
      value.metricName === `${name}_count` &&
      Object.entries(labels).every(
        ([key, expected]) => String(value.labels[key]) === expected,
      ),
  );
  return match?.value ?? 0;
}

/*
 * A real listening server rather than a hand-rolled req/res pair, because the
 * label under test — `req.route.path` — is something only Express's own router
 * fills in, and a fake would assert the fake.
 */
async function request(path: string): Promise<void> {
  const app = express();
  app.use(metricsMiddleware);
  app.get('/queue/:id', (req, res) => {
    res.send('ok');
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, resolve);
  });
  try {
    const {port} = server.address() as {port: number};
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    await response.text();
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}

const HTTP = 'omfg_http_request_duration_seconds';
const TILE = 'omfg_tile_download_duration_seconds';

describe('metrics', () => {
  /*
   * `/queue/:id` carries a job id, so labelling by the requested path would
   * mint a series per download and blow up the registry's cardinality over a
   * long-lived process.
   */
  it('labels requests by route pattern, not by path', async () => {
    const labels = {route: '/queue/:id', status: '200'};
    const before = await histogramCount(HTTP, labels);
    await request('/queue/abc');
    await request('/queue/def');
    assert.equal(await histogramCount(HTTP, labels), before + 2);
  });

  /*
   * A path with no route has no pattern to label with, and a crawler must not
   * be able to mint a series per URL it tries.
   */
  it('collapses unmatched paths into one series', async () => {
    const labels = {route: 'unmatched', status: '404'};
    const before = await histogramCount(HTTP, labels);
    await request('/nope');
    await request('/also-nope');
    assert.equal(await histogramCount(HTTP, labels), before + 2);
  });

  /*
   * A 304 resolves with no data. Counting it as a plain success would hide the
   * revalidation traffic that re-running the same route is almost entirely
   * made of.
   */
  it('separates a 304 revalidation from a downloaded tile', async () => {
    const source = '304';
    await observeTileDownload(source, () =>
      Promise.resolve({data: Buffer.from('tile')}),
    );
    await observeTileDownload(source, () => Promise.resolve({}));
    assert.equal(await histogramCount(TILE, {source, outcome: 'success'}), 1);
    assert.equal(
      await histogramCount(TILE, {source, outcome: 'not_modified'}),
      1,
    );
    assert.match(
      await registry.metrics(),
      /omfg_tile_download_bytes_total\{source="304"} 4/,
    );
  });

  it('records a failed download and rethrows it', async () => {
    const source = 'broken';
    await assert.rejects(
      observeTileDownload(source, () => Promise.reject(new Error('boom'))),
      /boom/,
    );
    assert.equal(await histogramCount(TILE, {source, outcome: 'error'}), 1);
  });

  // Moving the map would otherwise look like a tile server that fails
  it('does not blame the source for a tile that the browser gave up', async () => {
    const source = 'given up';
    for (const signal of [AbortSignal.abort(), AbortSignal.timeout(0)]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(
        observeTileDownload(source, () =>
          fetch('http://127.0.0.1:9', {signal}).then(() => ({})),
        ),
      );
    }

    assert.equal(await histogramCount(TILE, {source, outcome: 'aborted'}), 1);
    assert.equal(await histogramCount(TILE, {source, outcome: 'error'}), 1);
  });

  it('has every series of a source before it is used', async () => {
    initSourceMetrics('new');
    const scrape = await registry.metrics();
    for (const series of [
      'omfg_tile_download_duration_seconds_count{source="new",outcome="error"}',
      'omfg_tile_download_bytes_total{source="new"}',
      'omfg_tile_download_retries_total{source="new"}',
      'omfg_tile_cache_requests_total{source="new",result="stale"}',
    ]) {
      assert.ok(scrape.includes(`${series} 0\n`), series);
    }
  });

  it('forgets a cache that is gone', async () => {
    let caches = [{source: 'A', bytes: 5, tiles: 2}];
    trackTileCache(() => Promise.resolve(caches), Infinity);
    const scrape = await registry.metrics();
    assert.match(scrape, /omfg_tile_cache_size_bytes\{source="A"} 5/);
    assert.match(scrape, /omfg_tile_cache_tiles\{source="A"} 2/);
    assert.match(scrape, /omfg_tile_cache_limit_bytes \+Inf/);
    caches = [];
    assert.doesNotMatch(await registry.metrics(), /source="A"/);
  });

  it('reports the free space of the folders that exist', async () => {
    const cwd = process.cwd();
    const dir = await mkdtemp(join(tmpdir(), 'omfg-metrics-'));
    process.chdir(dir);
    try {
      await mkdir('cache');
      const scrape = await registry.metrics();
      assert.match(scrape, /omfg_disk_free_bytes\{directory="cache"} [1-9]/);
      assert.doesNotMatch(scrape, /directory="output"/);
    } finally {
      process.chdir(cwd);
      await rm(dir, {recursive: true, force: true});
    }
  });

  /*
   * The gauge samples the queue at scrape time, so a depth that changed after
   * registration still has to be the one reported.
   */
  it('samples the tile queue at scrape time', async () => {
    const queue = {size: 0, pending: 0};
    trackTileQueue(queue);
    queue.size = 7;
    queue.pending = 3;
    const scrape = await registry.metrics();
    assert.match(scrape, /omfg_tile_queue_depth\{state="waiting"} 7/);
    assert.match(scrape, /omfg_tile_queue_depth\{state="running"} 3/);
  });
});
