import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {after, describe, it} from 'node:test';
import {transports} from 'winston';
import {loadSources, parseSources} from '../src/tileSources/sources.ts';
import TilesManager from '../src/tileSources/tilesManager.ts';
import {getLogger} from '../src/utils/logging.ts';
import Tile from '../src/utils/Tile.ts';

const captured = new PassThrough();
const transport = new transports.Stream({stream: captured});
getLogger().add(transport);

const dir = mkdtempSync(join(tmpdir(), 'omfg-sources-'));

after(() => {
  getLogger().remove(transport);
  rmSync(dir, {recursive: true, force: true});
});

async function readLog(): Promise<string> {
  await new Promise((resolve) => setImmediate(resolve));
  return String(captured.read() ?? '');
}

const source = {
  Name: 'Test',
  Address: 'https://[ab].example.com/{z}/{x}/{y}.png',
  minZoom: 0,
  maxZoom: 15,
  attribution: 'Somebody',
};
const withKey = {
  ...source,
  Address: 'https://example.com/services;key=${TEST_KEY}/{z}/{x}/{y}.png',
};

describe('parseSources', () => {
  it('returns the entries of the list', () => {
    assert.deepEqual(parseSources(JSON.stringify([source])), [source]);
  });

  it('fills in environment variables', () => {
    const [{Address, disabled}] = parseSources(JSON.stringify([withKey]), {
      TEST_KEY: 'secret\n',
    });
    assert.equal(
      Address,
      'https://example.com/services;key=secret/{z}/{x}/{y}.png',
    );
    assert.equal(disabled, undefined);
  });

  it('disables only the source whose variable is missing, and says so', async () => {
    const other = {...source, Name: 'Other'};
    const result = parseSources(JSON.stringify([withKey, other]));
    assert.deepEqual(
      result.map(({disabled}) => disabled),
      [true, undefined],
    );
    assert.match(await readLog(), /\\"Test\\" is disabled.*TEST_KEY/);
  });

  it('does not ask for the key of a source that is disabled anyway', async () => {
    parseSources(JSON.stringify([{...withKey, disabled: true}]));
    assert.equal(await readLog(), '');
  });

  const mistakes: Record<string, [unknown, RegExp]> = {
    'a list that is not an array': [{}, /must be an array/],
    'an empty list': [[], /must be an array/],
    'an entry that is not an object': [[null], /source 1: Name/],
    'a name with a slash': [[{...source, Name: '../a'}], /source 1: Name/],
    'a missing address': [[{...source, Address: undefined}], /Address must/],
    'an address of another protocol': [
      [{...source, Address: 'file:///{z}/{x}/{y}'}],
      /Address must start/,
    ],
    'an address without a zoom': [
      [{...source, Address: 'https://example.com/{x}/{y}'}],
      /Address must contain/,
    ],
    'an address that is not a URL': [
      [{...source, Address: 'https://exa mple.com/{z}/{x}/{y}'}],
      /not a valid URL/,
    ],
    'a missing attribution': [
      [{...source, attribution: undefined}],
      /attribution/,
    ],
    'a zoom that is not a number': [[{...source, maxZoom: '15'}], /minZoom/],
    'zooms in the wrong order': [[{...source, minZoom: 16}], /minZoom/],
    'a name that is there twice': [[source, source], /"Test".*twice/],
  };
  for (const [name, [list, message]] of Object.entries(mistakes)) {
    it(`refuses ${name}`, () => {
      assert.throws(() => parseSources(JSON.stringify(list)), message);
    });
  }
});

describe('loadSources', () => {
  it('loads the built-in list, without needing any key', () => {
    const list = loadSources({});
    assert.ok(list.length > 0);
    assert.ok(list.every(({disabled}) => !disabled));
  });

  it('replaces the built-in list with SOURCES_FILE', () => {
    const file = join(dir, 'sources.json');
    writeFileSync(file, JSON.stringify([source]));
    assert.deepEqual(loadSources({SOURCES_FILE: file}), [source]);
  });

  it('says what is wrong with SOURCES_FILE', () => {
    assert.throws(
      () => loadSources({SOURCES_FILE: join(dir, 'missing.json')}),
      /Could not load the tile sources: ENOENT/,
    );
  });
});

describe('A failed download', () => {
  it('keeps the address out of the log', async () => {
    const server = createServer((req, res) => {
      res.writeHead(403).end();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, resolve);
    });
    const {port} = server.address() as {port: number};
    const cwd = process.cwd();
    // Where the cache goes
    process.chdir(dir);
    const tileSource = new TilesManager().getSource({
      ...source,
      Name: 'Test',
      Address: `http://127.0.0.1:${port}/key=secret/{z}/{x}/{y}`,
    });
    try {
      tileSource.init();
      await assert.rejects(tileSource.getTileData(new Tile(2, 3, 1)));
    } finally {
      tileSource.close();
      process.chdir(cwd);
      server.close();
    }

    const log = await readLog();
    assert.match(log, /Failed downloading Test 2-3-1, code: 403/);
    assert.doesNotMatch(log, /secret/);
  });
});
