import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {Position} from 'geojson';
import DownloadJob from '../src/DownloadJob.ts';
import type {Packager, TileSource} from '../src/types.ts';
import type Tile from '../src/utils/Tile.ts';

// Needs a single tile at zoom 10, and at least one more at zoom 11.
const point: Position = [34.98, 32.1];

function createJob(
  coordinates: Position[],
  getTileData: TileSource['getTileData'],
) {
  const calls: string[] = [];
  const packager: Packager = {
    fileName: 'map',
    init: () => null,
    hasTile: () => false,
    addTile: () => null,
    close: () => {
      calls.push('packager');
      return Promise.resolve('map.zip');
    },
  };
  const job = new DownloadJob(
    {
      id: 'route',
      getGeoJson: () =>
        Promise.resolve({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: {type: 'MultiPoint', coordinates},
            },
          ],
        }),
    },
    {
      id: 'tiles',
      init: () => Promise.resolve(),
      getTileData,
      close: () => {
        calls.push('source');
      },
    },
    packager,
    10,
    11,
  );
  return {job, calls};
}

const data = new Uint8Array([1]);
const onlyZoom10 = ({zoom}: Tile) =>
  zoom === 10 ? data : Promise.reject(new Error('Not Found'));

describe('DownloadJob', () => {
  it('counts no failures when every tile arrives', async () => {
    const {files, tiles} = await createJob([point], () => data).job.start();
    assert.equal(files, 'map.zip');
    assert.equal(tiles.failed, 0);
    assert.ok(tiles.total > 1);
  });

  it('packages a partial map and says how much is missing', async () => {
    const {files, tiles} = await createJob([point], onlyZoom10).job.start();
    assert.equal(files, 'map.zip');
    assert.equal(tiles.failed, tiles.total - 1);
  });

  it('fails without packaging when every tile fails', async () => {
    const {job, calls} = createJob([point], () =>
      Promise.reject(new Error('Forbidden')),
    );
    await assert.rejects(job.start(), /None of the \d+ tiles .*: Forbidden/);
    // The cache is still closed, or whatever it holds would be lost.
    assert.deepEqual(calls, ['source']);
  });

  it('fails when the route has no coordinates', async () => {
    const {job, calls} = createJob([], () => data);
    await assert.rejects(job.start(), /no coordinates/);
    assert.deepEqual(calls, []);
  });
});
