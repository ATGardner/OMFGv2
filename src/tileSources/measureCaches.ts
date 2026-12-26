import {statSync} from 'node:fs';
import type {CacheUsage} from '../metrics.ts';
import {getLogger} from '../utils/logging.ts';
import Cache from './cache.ts';
import {listCaches} from './cleanCache.ts';

const logger = getLogger('measureCaches');

interface Measured {
  modified: number;
  // Missing for a file that is not a cache
  usage?: CacheUsage;
}

/*
 * By name, so that a cache that nobody has written to is not opened again on
 * every scrape.
 */
const measured = new Map<string, Measured>();

let current: Promise<CacheUsage[]> | null = null;

/*
 * Nothing in here waits, so a file cannot be deleted half way, which would make
 * `Cache.open` create it again.
 */
function measure(name: string): CacheUsage | undefined {
  const modified = statSync(`cache/${name}`, {throwIfNoEntry: false})?.mtimeMs;
  if (modified === undefined) {
    measured.delete(name);
    return undefined;
  }

  const known = measured.get(name);
  // An open one can have tiles that are not in its file yet
  if (known?.modified === modified && !Cache.isOpen(name)) {
    return known.usage;
  }

  let usage: CacheUsage | undefined = undefined;
  try {
    const cache = Cache.open(name);
    try {
      usage = {source: name, bytes: cache.size, tiles: cache.count};
    } finally {
      cache.close();
    }
  } catch (error) {
    logger.warn(`Could not measure the cache "${name}"`, error);
  }

  measured.set(name, {modified, usage});
  return usage;
}

async function measureAll(): Promise<CacheUsage[]> {
  try {
    const names = await listCaches();
    return names.map(measure).filter((usage) => usage !== undefined);
  } catch (error) {
    // Or one missing folder would take all the other metrics with it
    logger.warn('Could not measure the tile cache', error);
    return [];
  }
}

/*
 * How much each cache holds. Whoever asks while this is being measured gets the
 * same answer, because one scrape asks once for each metric.
 */
export function measureCaches(): Promise<CacheUsage[]> {
  current ??= measureAll().finally(() => {
    current = null;
  });
  return current;
}
