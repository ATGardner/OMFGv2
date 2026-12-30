import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, describe, it} from 'node:test';
import {ZipBuffer} from 'node:zlib';
import MBTilesPackager from '../src/packagers/MBTilesPackager.ts';
import Tile from '../src/utils/Tile.ts';

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const webp = new TextEncoder().encode('RIFF\n\0\0\0WEBPVP8 ');

describe('MBTilesPackager', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omfg-mbtiles-'));

  after(() => {
    rmSync(dir, {recursive: true, force: true});
  });

  async function readMetadata(
    name: string,
    tiles: [Tile, Uint8Array][],
  ): Promise<Record<string, unknown>> {
    const packager = new MBTilesPackager(join(dir, name));
    packager.init();
    for (const [tile, data] of tiles) {
      packager.addTile(tile, data);
    }

    const archive = new ZipBuffer(readFileSync(await packager.close()));
    const content = await archive.get(`${name}.mbtiles`).content();
    writeFileSync(packager.fileName, content);
    const db = new DatabaseSync(packager.fileName);
    try {
      const rows = db.prepare('SELECT name, value FROM metadata;').all();
      return Object.fromEntries(
        rows.map((row) => [row.name, row.value]),
      ) as Record<string, unknown>;
    } finally {
      db.close();
    }
  }

  async function packageTiles(
    name: string,
    images: Uint8Array[],
  ): Promise<unknown> {
    // One zoom level each, starting from 0
    const metadata = await readMetadata(
      name,
      images.map((data, zoom) => [new Tile(0, 0, zoom), data]),
    );
    return metadata.format;
  }

  it('names the format that the tiles are in', async () => {
    assert.equal(await packageTiles('png', [png]), 'png');
    assert.equal(await packageTiles('jpeg', [jpeg]), 'jpg');
    assert.equal(await packageTiles('webp', [webp]), 'webp');
  });

  it('goes by the highest zoom level when the formats are mixed', async () => {
    assert.equal(await packageTiles('mixed', [png, jpeg]), 'jpg');
  });

  it('leaves out a format it does not know', async () => {
    assert.equal(await packageTiles('unknown', [new Uint8Array(20)]), null);
  });

  it('says which area and zoom levels the map has', async () => {
    // Level 2 is only the tile south east of 0,0
    const {minzoom, maxzoom, bounds, center} = await readMetadata('extent', [
      [new Tile(0, 0, 0), png],
      [new Tile(1, 1, 1), png],
      [new Tile(2, 2, 2), png],
    ]);
    assert.equal(minzoom, '0');
    assert.equal(maxzoom, '2');
    assert.equal(bounds, '0.000000,-66.513260,90.000000,0.000000');
    assert.equal(center, '45.000000,-40.979898,0');
  });

  it('is centered on a tile when the middle of the area has none', async () => {
    // Three corners of a square, so its middle is far from all of them
    const {center} = await readMetadata('around', [
      [new Tile(0, 0, 3), png],
      [new Tile(7, 0, 3), png],
      [new Tile(5, 5, 3), png],
    ]);
    assert.equal(center, '67.500000,-55.776573,3');
  });

  it('leaves out the area when there are no tiles', async () => {
    const metadata = await readMetadata('empty', []);
    assert.ok(!('bounds' in metadata));
    assert.ok(!('minzoom' in metadata));
  });
});
