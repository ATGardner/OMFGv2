import assert from 'node:assert/strict';
import type {Server} from 'node:http';
import {after, before, describe, it} from 'node:test';
import express from 'express';
import {errorHandler} from '../src/errorHandler.ts';
import {createPreviewRouter} from '../src/preview.ts';
import type Tile from '../src/utils/Tile.ts';

const png = Buffer.from('\x89PNG\r\n\x1a\n....', 'latin1');
let server: Server;
let answer: (source: string, tile: Tile) => Promise<Uint8Array | undefined>;

async function get(path: string): Promise<Response> {
  const {port} = server.address() as {port: number};
  return await fetch(`http://127.0.0.1:${port}/tiles/${path}`);
}

describe('Map tiles', () => {
  before(async () => {
    const app = express();
    const manager = {
      getPreviewTile: (source: string, tile: Tile) => answer(source, tile),
    };
    app.use(createPreviewRouter(manager, 50));
    app.use(errorHandler);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
  });

  after(() => {
    server.close();
  });

  it('sends the tile of a source', async () => {
    let asked = '';
    answer = (source, tile) => {
      asked = `${source} ${tile.toString()}`;
      return Promise.resolve(png);
    };
    const response = await get(`${encodeURIComponent('A map, en')}/3/7/2`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal(asked, 'A map, en 7-2-3');
  });

  it('refuses a tile that is not on the map', async () => {
    for (const path of ['3/8/0', '3/0/-1', '3/x/0', 'NaN/0/0']) {
      assert.equal((await get(`A/${path}`)).status, 400, path);
    }
  });

  it('fails if there is no image, or none in time', async () => {
    const answers: (typeof answer)[] = [
      () => Promise.resolve(undefined),
      () => Promise.resolve(Buffer.from('<svg onload="alert(1)"/>')),
      () => Promise.reject(new Error('404')),
      () => new Promise(() => {}),
    ];
    for (const next of answers) {
      answer = next;
      assert.equal((await get('A/1/0/0')).status, 502);
    }
  });
});
