import {statSync} from 'node:fs';
import type {CacheUsage} from '../metrics.ts';
import {getLogger} from '../utils/logging.ts';
import Cache, {CACHE_FILE, CACHE_FOLDER} from './cache.ts';

const logger = getLogger('measureCache');

/*
 * Kept, so that a cache that nobody has written to is not read again on every
 * scrape.
 */
let known: {modified: number; usage: CacheUsage[]} | undefined = undefined;

function measure(): CacheUsage[] {
  const path = `${CACHE_FOLDER}/${CACHE_FILE}`;
  const modified = statSync(path, {throwIfNoEntry: false})?.mtimeMs;
  if (modified === undefined) {
    // Opening it would create it
    return [];
  }

  // An open one can have tiles that are not in its file yet
  if (known?.modified === modified && !Cache.isOpen) {
    return known.usage;
  }

  const cache = Cache.open();
  try {
    known = {modified, usage: cache.usage};
    return known.usage;
  } finally {
    cache.close();
  }
}

// How much each source has in the cache
export function measureCache(): CacheUsage[] {
  try {
    return measure();
  } catch (error) {
    // Or it would take all the other metrics with it
    logger.warn('Could not measure the tile cache', error);
    return [];
  }
}
