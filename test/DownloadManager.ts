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

async function run(request: Partial<DownloadRequest>): Promise<unknown> {
  const id = downloadManager.startDownload({
    sourceType: 'FS',
    sourceName: 'tiles',
    minZoom: 10,
    maxZoom: 10,
    outputType: 'MBTiles',
    ...request,
  });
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
    // One after the other, since the manager runs a single job at a time.
    const first = await run({inputFiles: ['a/route.gpx'], ownFolder: true});
    const second = await run({inputFiles: ['b/route.gpx'], ownFolder: true});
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
});
