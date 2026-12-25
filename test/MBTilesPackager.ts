import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, describe, it} from 'node:test';
import JSZip from 'jszip';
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

  async function packageTiles(
    name: string,
    tiles: Uint8Array[],
  ): Promise<unknown> {
    const packager = new MBTilesPackager(join(dir, name));
    packager.init();
    // One zoom level each, starting from 0
    for (const [zoom, data] of tiles.entries()) {
      packager.addTile(new Tile(0, 0, zoom), data);
    }

    const archive = await JSZip.loadAsync(readFileSync(await packager.close()));
    const content = await archive.file(`${name}.mbtiles`)!.async('nodebuffer');
    writeFileSync(packager.fileName, content);
    const db = new DatabaseSync(packager.fileName);
    try {
      return db
        .prepare("SELECT value FROM metadata WHERE name = 'format';")
        .get()?.value;
    } finally {
      db.close();
    }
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
});
