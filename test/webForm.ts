import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  describePosition,
  describeTimeLeft,
  pollDelay,
} from '../public/progress.js';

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

  it('should describe the time left', () => {
    assert.equal(describeTimeLeft(125 * MINUTE), 'About 2 h 5 min left.');
    assert.equal(describeTimeLeft(4.6 * MINUTE), 'About 5 min left.');
    assert.equal(describeTimeLeft(20_000), 'Less than a minute left.');
    assert.equal(describeTimeLeft(0), 'Packing the files.');
    assert.match(describeTimeLeft(null), /Working out/);
  });
});
