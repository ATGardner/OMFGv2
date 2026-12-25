import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {findSource} from '../src/tileSources/index.ts';
import type {SourceDescriptor} from '../src/types.ts';

const enabled: SourceDescriptor = {
  Name: 'enabled',
  Address: 'http://localhost/{zoom}/{x}/{y}.png',
  minZoom: 0,
  maxZoom: 15,
  attribution: '',
  type: 'TileServer',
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
