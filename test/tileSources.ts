import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {checkZoom, findSource, listSources} from '../src/tileSources/index.ts';
import type {SourceDescriptor} from '../src/types.ts';

const enabled: SourceDescriptor = {
  Name: 'enabled',
  Address: 'http://localhost/{zoom}/{x}/{y}.png',
  minZoom: 0,
  maxZoom: 15,
  attribution: '',
};
const sources = [enabled, {...enabled, Name: 'off', disabled: true}];

describe('findSource', () => {
  it('returns the source with that name', () => {
    assert.equal(findSource(sources, 'enabled'), enabled);
  });

  it('refuses a disabled source as a bad request', () => {
    assert.throws(() => findSource(sources, 'off'), {
      status: 400,
      message: 'WMTS source "off" is disabled',
    });
  });

  it('refuses an unknown source as a bad request', () => {
    assert.throws(() => findSource(sources, 'nope'), {
      status: 400,
      message: 'Could not find WMTS source "nope"',
    });
  });
});

describe('listSources', () => {
  it('leaves out disabled sources, and the addresses', () => {
    assert.deepEqual(listSources(sources), [
      {name: 'enabled', minZoom: 0, maxZoom: 15, attribution: ''},
    ]);
  });
});

describe('checkZoom', () => {
  const source = {...enabled, minZoom: 5};

  it('accepts the levels that the source has', () => {
    assert.doesNotThrow(() => {
      checkZoom(source, 5, 15);
    });
  });

  it('refuses levels outside them as a bad request', () => {
    for (const [min, max] of [
      [4, 15],
      [5, 16],
    ]) {
      assert.throws(
        () => {
          checkZoom(source, min, max);
        },
        {
          status: 400,
          message: 'WMTS source "enabled" only has zoom levels 5 to 15',
        },
      );
    }
  });
});
