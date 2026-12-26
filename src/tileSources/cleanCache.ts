import {readdir} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {observeCacheDeleted} from '../metrics.ts';
import {getLogger} from '../utils/logging.ts';
import Cache, {USED_PRECISION_MS} from './cache.ts';

const logger = getLogger('cleanCache');

// Few enough that the server keeps answering in between
const BATCH_SIZE = 200;

export interface CacheLimits {
  // A tile that nobody asked for in this time is deleted, even an up to date one
  unusedMs: number;
  // The size of all the caches together
  maxBytes: number;
}

/*
 * Every cache in the folder, so that a source that is no longer in the list is
 * there too.
 */
export async function listCaches(): Promise<string[]> {
  const entries = await readdir('cache', {withFileTypes: true});
  return (
    entries
      .filter((entry) => entry.isFile())
      .map(({name}) => name)
      // SQLite's own files, next to a database that is open
      .filter((name) => !/^\.|-(journal|wal|shm)$/.test(name))
  );
}

async function openAll(): Promise<Map<string, Cache>> {
  const caches = new Map<string, Cache>();
  for (const name of await listCaches()) {
    try {
      caches.set(name, Cache.open(name));
    } catch (error) {
      logger.warn(`Could not open the cache "${name}"`, error);
    }
  }

  return caches;
}

async function deleteUnused(cache: Cache, before: number): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = cache.deleteOldest(BATCH_SIZE, before);
    total += deleted;
    if (deleted < BATCH_SIZE) {
      return total;
    }

    // eslint-disable-next-line no-await-in-loop
    await setImmediate();
  }
}

function getSize(caches: Cache[]): number {
  return caches.reduce((sum, {size}) => sum + size, 0);
}

/*
 * Least recently used first, across all the caches, as precisely as the times are
 * kept.
 */
async function shrink(
  opened: Map<string, Cache>,
  maxBytes: number,
): Promise<number> {
  const caches = [...opened.values()];
  let total = 0;
  while (getSize(caches) > maxBytes) {
    const [[name, oldest] = [], [, next] = []] = [...opened]
      .filter(([, cache]) => cache.oldest !== undefined)
      .sort(([, a], [, b]) => a.oldest! - b.oldest!);
    if (!name || !oldest) {
      break;
    }

    const deleted = oldest.deleteOldest(
      BATCH_SIZE,
      next && next.oldest! + USED_PRECISION_MS,
    );
    observeCacheDeleted(name, 'size', deleted);
    total += deleted;
    // eslint-disable-next-line no-await-in-loop
    await setImmediate();
  }

  return total;
}

/*
 * Safe to run next to jobs, because it shares their connections.
 */
export async function cleanCache({
  unusedMs,
  maxBytes,
}: CacheLimits): Promise<void> {
  const opened = await openAll();
  try {
    const before = Date.now() - unusedMs;
    for (const [name, cache] of opened) {
      // eslint-disable-next-line no-await-in-loop
      const unused = await deleteUnused(cache, before);
      observeCacheDeleted(name, 'unused', unused);
      // Counts from 0, so that Prometheus sees the first deletion
      observeCacheDeleted(name, 'size', 0);
      if (unused > 0) {
        logger.info(`Deleted ${unused} unused tiles of "${name}"`);
      }
    }

    const extra = await shrink(opened, maxBytes);
    if (extra > 0) {
      logger.info(`Deleted ${extra} tiles to keep the cache within its limit`);
    }
  } finally {
    for (const cache of opened.values()) {
      // Or the file of a source that was dropped from the list would stay
      cache.close(true);
    }
  }
}
