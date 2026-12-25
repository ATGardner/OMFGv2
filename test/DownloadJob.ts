import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {Position} from 'geojson';
import DownloadJob from '../src/DownloadJob.ts';
import type {Packager, TileSource} from '../src/types.ts';
import {coordinates2Tile} from '../src/utils/index.ts';
import type Tile from '../src/utils/Tile.ts';

// Needs a single tile at zoom 10, and at least one more at zoom 11.
const point: Position = [34.98, 32.1];

function createJob(
  coordinates: Position[],
  getTileData: TileSource['getTileData'],
  type: 'MultiPoint' | 'LineString' = 'MultiPoint',
  {maxZoom = 11, maxTiles}: {maxZoom?: number; maxTiles?: number} = {},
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
              geometry: {type, coordinates},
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
    maxZoom,
    maxTiles,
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

  it('allows as many tiles as the limit and not one more', async () => {
    const getTotal = async (maxTiles?: number) => {
      const {job} = createJob([point], () => data, 'MultiPoint', {maxTiles});
      return (await job.start()).tiles.total;
    };
    const total = await getTotal();
    assert.equal(await getTotal(total), total);
    await assert.rejects(getTotal(total - 1), /needs more than \d+ tiles/);
  });

  it('refuses the whole world at zoom 20 without downloading', async () => {
    let downloads = 0;
    const world = [];
    for (let lat = -80; lat <= 80; lat += 1) {
      world.push([-179, lat], [0, lat], [179, lat]);
    }

    const {job} = createJob(
      world,
      () => {
        downloads += 1;
        return data;
      },
      'LineString',
      {maxZoom: 20, maxTiles: 100_000},
    );
    await assert.rejects(job.start(), /needs more than 100000 tiles/);
    assert.equal(downloads, 0);
  });

  it('covers the whole line between two distant points', async () => {
    const requested = new Set<string>();
    const start = [35, 32];
    const end = [35.4, 32.4];
    const {job} = createJob(
      [start, end],
      (tile) => {
        requested.add(tile.toString());
        return data;
      },
      'LineString',
    );
    await job.start();
    // Up to a kilometre or so to either side of the line as well
    for (let part = 0; part <= 1; part += 0.001) {
      for (const offset of [-0.01, 0, 0.01]) {
        const lon = start[0] + (end[0] - start[0]) * part + offset;
        const lat = start[1] + (end[1] - start[1]) * part - offset;
        const tile = coordinates2Tile([lon, lat], 11);
        assert.ok(requested.has(tile.toString()), `${lon}, ${lat}`);
      }
    }
  });
});
