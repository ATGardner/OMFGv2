import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {parseHttpRequest} from '../arguments.ts';
import {BadRequestError} from '../src/errors.ts';

const valid = {relationId: 282071, sourceName: 'OpenStreetMap'};

describe('parseHttpRequest', () => {
  it('accepts a relation and gives the job its own folder', async () => {
    const request = await parseHttpRequest({
      ...valid,
      outputFile: 'my map 1.0',
    });
    assert.equal(request.relationId, 282071);
    assert.equal(request.outputFile, 'my map 1.0');
    assert.equal(request.ownFolder, true);
  });

  // Aliases are in here because yargs resolves them after a naive key check.
  const rejected: Record<string, unknown> = {
    'an absolute output path': {...valid, outputFile: '/tmp/x'},
    'a relative output path': {...valid, outputFile: '../x'},
    'an aliased output path': {...valid, of: '../x'},
    'a Windows output path': {...valid, outputFile: '..\\x'},
    'a parent directory as output': {...valid, outputFile: '..'},
    'an empty output name': {...valid, outputFile: ''},
    'a list of output names': {...valid, outputFile: ['a', '../x']},
    'server input files': {inputFiles: ['a.gpx'], sourceName: 'OpenStreetMap'},
    'aliased input files': {i: ['a.gpx'], sourceName: 'OpenStreetMap'},
    'a tile folder': {...valid, sourceType: 'FS', sourceName: '/etc'},
    'a tile database': {...valid, st: 'MB', sf: '/etc/passwd'},
    'a config file to load': {...valid, extends: './package.json'},
    'no route': {sourceName: 'OpenStreetMap'},
    'a relation id that is not a number': {...valid, relationId: 'abc'},
    'two relation ids': {...valid, relationId: [1, 2]},
    'zoom levels the wrong way round': {...valid, minZoom: 12, maxZoom: 5},
    'a zoom level that is not a number': {...valid, minZoom: 'abc'},
    'a zoom level that is not whole': {...valid, maxZoom: 12.5},
    'an unknown output type': {...valid, outputType: 'PDF'},
    'a missing body': null,
    'a body that is not an object': [valid],
  };
  for (const [name, body] of Object.entries(rejected)) {
    it(`refuses ${name}`, async () => {
      await assert.rejects(parseHttpRequest(body), BadRequestError);
    });
  }
});
