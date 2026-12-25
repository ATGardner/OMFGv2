import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';
import DownloadManager, {type DownloadRequest} from '../src/DownloadManager.ts';
import JobStore from '../src/JobStore.ts';
import type {UploadedRoute} from '../src/routeSources/uploadSource.ts';

const request: DownloadRequest = {
  inputFiles: ['route.gpx'],
  sourceType: 'FS',
  sourceName: 'tiles',
  minZoom: 10,
  maxZoom: 10,
  outputType: 'MBTiles',
  ownFolder: true,
};
const route: UploadedRoute = {
  name: 'track',
  geoJson: {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {type: 'Point', coordinates: [34.98, 32.1]},
      },
    ],
  },
};
const id = 'f1d2c3b4a59687706152433425160718';
const cwd = process.cwd();
let dir = '';
let store = new JobStore();

// What a new process does: open the same file with nothing in memory.
function restart(ttlMs?: number): DownloadManager {
  store.close();
  store = new JobStore('output/jobs.db');
  return new DownloadManager({store, ttlMs});
}

describe('Job persistence', () => {
  // The app writes relative to its cwd, so the tests give it one of their own.
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-jobs-'));
    process.chdir(dir);
    await writeFile(
      'route.gpx',
      '<gpx version="1.1"><wpt lat="32.10" lon="34.98"/></gpx>',
    );
    // The only tile that the route needs at zoom 10
    await mkdir('tiles/10/611', {recursive: true});
    await writeFile('tiles/10/611/415.png', 'tile');
  });

  after(async () => {
    process.chdir(cwd);
    await rm(dir, {recursive: true, force: true});
  });

  beforeEach(() => {
    store = new JobStore('output/jobs.db');
  });

  afterEach(async () => {
    store.close();
    await rm('output', {recursive: true, force: true});
  });

  it('remembers a finished job', async () => {
    const manager = new DownloadManager({store});
    const jobId = manager.startDownload(request);
    const files = await manager.awaitDownload(jobId);
    assert.deepEqual(restart().getJobStatus(jobId), {
      code: 200,
      status: 'Done',
      result: files,
      tiles: {total: 1, failed: 0},
    });
  });

  it('remembers why a job failed', async () => {
    const manager = new DownloadManager({store});
    const jobId = manager.startDownload({...request, inputFiles: ['no.gpx']});
    await assert.rejects(manager.awaitDownload(jobId), /ENOENT/);
    const {status, result} = restart().getJobStatus(jobId);
    assert.equal(status, 'Failed');
    assert.match(String(result), /ENOENT.*no\.gpx/);
  });

  it('opens a database from before tile counts were stored', () => {
    store.start(id, request);
    store.close();
    const db = new DatabaseSync('output/jobs.db');
    db.exec('ALTER TABLE jobs DROP COLUMN tiles;');
    db.close();

    store = new JobStore('output/jobs.db');
    store.finish(id, 'map.zip', {total: 2, failed: 1});
    assert.deepEqual(store.get(id)?.tiles, {total: 2, failed: 1});
  });

  it('starts an interrupted job over, without its partial files', async () => {
    store.start(id, request);
    await mkdir(`output/${id}`, {recursive: true});
    await writeFile(`output/${id}/partial.mbtiles`, 'not a database');

    const manager = restart();
    manager.resume();
    assert.equal(manager.getJobStatus(id).status, 'Pending');
    const file = String(await manager.awaitDownload(id));
    assert.equal(dirname(file), join('output', id));
    assert.ok(existsSync(file));
    assert.ok(!existsSync(`output/${id}/partial.mbtiles`));
    assert.equal(manager.getJobStatus(id).status, 'Done');
  });

  it('starts an interrupted upload over, then forgets the route', async () => {
    const options = {...request, inputFiles: undefined};
    store.start(id, {...options, route});
    const manager = restart();
    manager.resume();
    const file = String(await manager.awaitDownload(id));
    assert.equal(basename(file), 'track - tiles - 10-10 - Orux.zip');

    const db = new DatabaseSync('output/jobs.db');
    const row = db.prepare('SELECT request FROM jobs;').get();
    db.close();
    assert.equal(row?.request, '{}');
  });

  it('gives different uploads with one name their own jobs', async () => {
    const options = {...request, inputFiles: undefined};
    const manager = new DownloadManager({store});
    const first = manager.startDownload({...options, route});
    await manager.awaitDownload(first);
    const other = {type: 'Point' as const, coordinates: [34.99, 32.1]};
    const second = manager.startDownload({
      ...options,
      route: {
        ...route,
        geoJson: {
          type: 'FeatureCollection',
          features: [{type: 'Feature', properties: {}, geometry: other}],
        },
      },
    });
    await manager.awaitDownload(second);
    assert.notEqual(first, second);
  });

  it('gives up on a job that was interrupted three times', () => {
    store.start(id, request, 3);
    const manager = restart();
    manager.resume();
    assert.deepEqual(manager.getJobStatus(id), {
      code: 200,
      status: 'Failed',
      result: 'Interrupted 3 times',
    });
  });

  it('does not count a requested shutdown as an attempt', () => {
    store.start(id, request, 3);
    new DownloadManager({store}).beginShutdown();
    assert.equal(store.interrupted()?.attempts, 2);
  });

  it('fails a job that can no longer be started', () => {
    store.start(id, {...request, sourceType: 'WMTS', sourceName: 'gone'});
    const manager = restart();
    manager.resume();
    assert.match(String(manager.getJobStatus(id).result), /gone/);
  });

  it('deletes expired jobs and their files, and only those', async () => {
    const manager = new DownloadManager({store});
    const jobId = manager.startDownload(request);
    const file = String(await manager.awaitDownload(jobId));

    restart(60_000).resume();
    assert.ok(existsSync(file));

    // A negative age makes everything that has finished count as expired.
    const later = restart(-1000);
    later.resume();
    assert.ok(!existsSync(dirname(file)));
    assert.equal(later.getJobStatus(jobId).code, 404);
    assert.ok(existsSync('output/jobs.db'));
  });
});
