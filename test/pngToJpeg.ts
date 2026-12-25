import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {crc32, deflateSync} from 'node:zlib';
import {decode} from 'jpeg-js';
import pngToJpeg from '../src/tileSources/pngToJpeg.ts';

const SIZE = 16;

function chunk(type: string, data: Uint8Array): Buffer {
  const content = Buffer.concat([Buffer.from(type), data]);
  const chunkData = Buffer.alloc(content.length + 8);
  chunkData.writeUInt32BE(data.length);
  content.copy(chunkData, 4);
  chunkData.writeUInt32BE(crc32(content), content.length + 4);
  return chunkData;
}

// A square of 8-bit RGB pixels
function createPng(pixels: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', new Uint8Array()),
  ]);
}

describe('pngToJpeg', () => {
  it('keeps the size and the colours', async () => {
    const row = [0, ...Array<number[]>(SIZE).fill([200, 100, 50]).flat()];
    const rows = Array<number[]>(SIZE).fill(row).flat();
    const jpeg = await pngToJpeg(createPng(deflateSync(Uint8Array.from(rows))));
    const {width, height, data} = decode(jpeg);
    assert.deepEqual([width, height], [SIZE, SIZE]);
    for (const [i, expected] of [200, 100, 50].entries()) {
      assert.ok(Math.abs(data[i] - expected) < 10, `${data[i]}`);
    }
  });

  it('refuses a file with broken pixels', async () => {
    await assert.rejects(
      pngToJpeg(createPng(Buffer.from('not compressed'))),
      /incorrect header check/,
    );
  });

  it('refuses a file that is not a PNG', async () => {
    await assert.rejects(pngToJpeg(Buffer.from('<html></html>')));
  });
});
