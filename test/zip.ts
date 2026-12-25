import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import JSZip from 'jszip';
import {zip} from '../src/utils/index.ts';

const copyright = 'Tiles Source: © somebody';
let dir = '';

describe('zip', () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'omfg-zip-'));
  });

  after(async () => {
    await rm(dir, {recursive: true, force: true});
  });

  it('replaces the file with an archive of it and the copyright', async () => {
    const fileName = join(dir, 'map.mbtiles');
    // Larger than the chunks it is read in
    const data = randomBytes(1_000_000);
    await writeFile(fileName, data);

    const zipFileName = await zip(fileName, copyright, 'Orux');
    assert.equal(zipFileName, join(dir, 'map - Orux.zip'));
    assert.ok(!existsSync(fileName));
    const archive = await JSZip.loadAsync(await readFile(zipFileName));
    assert.deepEqual(
      await archive.file('map.mbtiles')?.async('nodebuffer'),
      data,
    );
    assert.equal(
      await archive.file('copyright.txt')?.async('string'),
      copyright,
    );
    const {comment} = archive as unknown as {comment: string};
    assert.equal(comment, copyright);
  });

  it('fails when the file is not there', async () => {
    await assert.rejects(zip(join(dir, 'no.mbtiles'), copyright, 'Orux'), {
      code: 'ENOENT',
    });
  });
});
