import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {after, before, describe, it} from 'node:test';
import {DOMParser} from '@xmldom/xmldom';
import {
  describeDuration,
  describePosition,
  describeSize,
  describeTimeLeft,
  pollDelay,
} from '../public/progress.js';
import {createTileQueue} from '../public/tileQueue.js';
import {readTrail} from '../public/trail.js';
import {formatView, parseView} from '../public/view.js';
import {coverRanges, limitRange} from '../public/zooms.js';
import {parseRoute} from '../src/routeSources/parseRoute.ts';

const MINUTE = 60_000;

describe('Web form', () => {
  it('should poll rarely at first and more often towards the end', () => {
    assert.equal(pollDelay(60 * MINUTE), 30_000);
    assert.equal(pollDelay(MINUTE), 15_000);
    assert.equal(pollDelay(20_000), 5000);
    assert.equal(pollDelay(1000), 2000);
  });

  it('should poll often when there is no time to go by', () => {
    assert.equal(pollDelay(null), 2000);
    assert.equal(pollDelay(0), 2000);
  });

  it('should describe the place in line', () => {
    assert.equal(describePosition(1), 'It is next in line.');
    assert.equal(describePosition(4), 'It is number 4 in line.');
  });

  it('should describe the size of a file', () => {
    assert.equal(describeSize(1_234), '1.2 kB');
    assert.equal(describeSize(4_250_000), '4.3 MB');
    assert.equal(describeSize(312_400_000), '312 MB');
    assert.equal(describeSize(1_500_000_000), '1.5 GB');
  });

  it('should describe the time left', () => {
    assert.equal(describeTimeLeft(125 * MINUTE), 'About 2 h 5 min left.');
    assert.equal(describeTimeLeft(4.6 * MINUTE), 'About 5 min left.');
    assert.equal(describeTimeLeft(20_000), 'Less than a minute left.');
    assert.equal(describeTimeLeft(0), 'Packing the files.');
    assert.match(describeTimeLeft(null), /Working out/);
  });
});

describe('Web form zoom levels', () => {
  it('should cover every source', () => {
    assert.deepEqual(
      coverRanges([
        {minZoom: 7, maxZoom: 16},
        {minZoom: 1, maxZoom: 15},
      ]),
      {minZoom: 1, maxZoom: 16},
    );
  });

  it('should stay within the selected source', () => {
    const limits = {minZoom: 7, maxZoom: 15};
    const limit = (minZoom: number, maxZoom: number) =>
      Object.values(limitRange({minZoom, maxZoom}, limits));
    assert.deepEqual(limit(10, 14), [10, 14]);
    assert.deepEqual(limit(0, 20), [7, 15]);
    assert.deepEqual(limit(16, 18), [15, 15]);
  });

  it('should describe the time before a job', () => {
    assert.equal(describeDuration(1000), 'Less than a minute');
    assert.equal(describeDuration(12 * MINUTE), 'About 12 min');
  });
});

describe('Web form trail files', () => {
  const globals = globalThis as {DOMParser?: unknown};

  // The browser has its own, which the page uses.
  before(() => {
    globals.DOMParser = DOMParser;
  });

  after(() => {
    delete globals.DOMParser;
  });

  for (const extension of ['gpx', 'kml', 'kmz']) {
    it(`should read a ${extension} file like the server does`, async () => {
      const name = `simple.${extension}`;
      const data = new Uint8Array(readFileSync(`test/inputs/${name}`));
      assert.deepEqual(
        await readTrail(new File([data], name)),
        await parseRoute(name, data),
      );
    });
  }

  it('should refuse other files', async () => {
    const files = {'a.fit': '', 'a.json': 'null', 'a.kmz': 'no zip'};
    for (const [name, content] of Object.entries(files)) {
      await assert.rejects(readTrail(new File([content], name)), Error);
    }
  });
});

describe('Web form tile queue', () => {
  class FakeImage extends EventTarget {
    src?: string;

    removeAttribute(): void {
      delete this.src;
    }
  }

  it('should load a few at a time, and skip those not needed', () => {
    const queue = createTileQueue(2);
    const images = Array.from({length: 5}, () => new FakeImage());
    images.forEach((image, i) => queue.add(image, `${i}`));
    const getSources = () => images.map(({src}) => src);
    assert.deepEqual(getSources().slice(0, 3), ['0', '1', undefined]);

    queue.cancel(images[2]);
    images[0].dispatchEvent(new Event('load'));
    assert.deepEqual(getSources(), ['0', '1', undefined, '3', undefined]);

    queue.cancel(images[1]);
    assert.deepEqual(getSources(), ['0', undefined, undefined, '3', '4']);
  });
});

describe('Web form address', () => {
  const view = {
    zoom: 12,
    lat: 31.76904,
    lng: -35.21633,
    zooms: {minZoom: 9, maxZoom: 14},
    source: 'Israel Hiking Map, en & more',
  };

  it('should bring back the same view', () => {
    const search = formatView(view);
    assert.match(search, /^\?map=12\/31\.76904\/-35\.21633&zooms=9-14&source=/);
    assert.deepEqual(parseView(search), view);
  });

  it('should leave out what makes no sense, and keep the rest', () => {
    assert.deepEqual(parseView(''), {});
    assert.deepEqual(parseView('?map=12/95/35&zooms=14-9&source='), {});
    assert.deepEqual(parseView('?map=12/31.7&zooms=x&source=A'), {source: 'A'});
    assert.deepEqual(parseView('?map=3/0/0&zooms=10-'), {
      zoom: 3,
      lat: 0,
      lng: 0,
    });
  });
});
