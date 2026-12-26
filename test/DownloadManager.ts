import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import DownloadManager, {type DownloadRequest} from '../src/DownloadManager.ts';

const gpx = '<gpx version="1.1"><wpt lat="32.10" lon="34.98"/></gpx>';
const cwd = process.cwd();
const downloadManager = new DownloadManager();
let dir = '';

const options: DownloadRequest = {
  inputFiles: ['a/route.gpx'],
  sourceType: 'FS',
  sourceName: 'tiles',
  minZoom: 10,
  maxZoom: 10,
  outputType: 'MBTiles',
};

async function run(request: Partial<DownloadRequest>): Promise<unknown> {
  const id = downloadManager.startDownload({...options, ...request});
  return await downloadManager.awaitDownload(id);
}

describe('Output location', () => {
  // The app writes relative to its cwd, so the tests give it one of their own.
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-manager-'));
    process.chdir(dir);
    await Promise.all(['a', 'b'].map((folder) => mkdir(folder)));
    await writeFile('a/route.gpx', gpx);
    await writeFile('b/route.gpx', gpx);
    // The only tile that the route needs at zoom 10
    await mkdir('tiles/10/611', {recursive: true});
    await writeFile('tiles/10/611/415.png', 'tile');
  });

  after(async () => {
    process.chdir(cwd);
    await rm(dir, {recursive: true, force: true});
  });

  it('keeps jobs that share a file name apart', async () => {
    const name = 'route - tiles - 10-10 - Orux.zip';
    const [first, second] = await Promise.all([
      run({inputFiles: ['a/route.gpx'], ownFolder: true}),
      run({inputFiles: ['b/route.gpx'], ownFolder: true}),
    ]);
    assert.notEqual(first, second);
    for (const file of [first, second] as string[]) {
      assert.match(file, /^output\/[0-9a-f]{32}\//);
      assert.ok(file.endsWith(`/${name}`));
      assert.ok(existsSync(file));
    }
  });

  it('writes where the CLI asked, or straight into output/', async () => {
    const inputFiles = ['a/route.gpx'];
    assert.equal(
      await run({inputFiles, outputFile: 'elsewhere/map'}),
      'elsewhere/map - Orux.zip',
    );
    assert.equal(
      await run({inputFiles}),
      'output/route - tiles - 10-10 - Orux.zip',
    );
  });

  it('runs jobs up to a limit, then keeps some waiting', async () => {
    const manager = new DownloadManager({maxRunning: 2, maxWaiting: 2});
    const start = (name: string) =>
      manager.startDownload({...options, outputFile: `limit/${name}`});
    const ids = ['1', '2', '3', '4'].map(start);
    const getPositions = () =>
      ids.map((id) => manager.getJobStatus(id).position);
    assert.deepEqual(getPositions(), [undefined, undefined, 1, 2]);
    assert.throws(() => start('5'), {status: 429});
    // Not a fifth job, but the same as one of the others
    assert.equal(start('1'), ids[0]);
    assert.equal(start('4'), ids[3]);

    await Promise.all(ids.map((id) => manager.awaitDownload(id)));
    assert.deepEqual(getPositions(), Array(4).fill(undefined));
    assert.ok(ids.every((id) => manager.getJobStatus(id).status === 'Done'));
    await manager.awaitDownload(start('5'));
  });

  it('goes on with the next job when one fails', async () => {
    const manager = new DownloadManager({maxRunning: 1});
    const bad = manager.startDownload({...options, inputFiles: ['no.gpx']});
    const good = manager.startDownload({...options, outputFile: 'next/map'});
    await assert.rejects(manager.awaitDownload(bad), /ENOENT/);
    assert.equal(await manager.awaitDownload(good), 'next/map - Orux.zip');
  });

  it('counts the tiles of a job, and says if it would wait', async () => {
    const manager = new DownloadManager({maxRunning: 1, maxTiles: 5});
    assert.deepEqual(await manager.estimateDownload(options), {
      tiles: 1,
      milliseconds: null,
    });
    await assert.rejects(manager.estimateDownload({...options, maxZoom: 14}), {
      status: 400,
    });

    const id = manager.startDownload({...options, outputFile: 'count/map'});
    const {position} = await manager.estimateDownload(options);
    await manager.awaitDownload(id);
    assert.equal(position, 1);
  });
});
