import {readdir, rm} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate} from 'node:timers/promises';
import {observeCacheDeleted} from '../metrics.ts';
import {getLogger} from '../utils/logging.ts';
import Cache, {CACHE_FILE, CACHE_FOLDER} from './cache.ts';

const logger = getLogger('cleanCache');

// Few enough that the server keeps answering in between
const BATCH_SIZE = 200;

export interface CacheLimits {
  // A tile that nobody asked for in this time is deleted, even an up to date one
  unusedMs: number;
  // The size of the whole cache
  maxBytes: number;
}

function isOldCache(path: string): boolean {
  try {
    const db = new DatabaseSync(path);
    try {
      db.prepare('SELECT x, y, z, data, last_check, etag FROM tiles;');
      return true;
    } finally {
      db.close();
    }
  } catch {
    // Not a database, or not one of ours
    return false;
  }
}

/*
 * Until version 3.1, every source had a file of its own. Nothing reads those any
 * more, but they can take gigabytes.
 */
async function removeOldCaches(): Promise<void> {
  const entries = await readdir(CACHE_FOLDER, {withFileTypes: true});
  for (const entry of entries) {
    const {name} = entry;
    const path = `${CACHE_FOLDER}/${name}`;
    if (
      entry.isFile() &&
      name !== CACHE_FILE &&
      // SQLite's own files, next to a database
      !/^\.|-(journal|wal|shm)$/.test(name) &&
      isOldCache(path)
    ) {
      // eslint-disable-next-line no-await-in-loop
      await rm(path, {force: true});
      logger.info(`Deleted "${name}", a cache of an older version`);
    }
  }
}

/*
 * Deletes the tiles that were last used before a time, the oldest first, for as
 * long as `isNeeded` says so. Returns how many there were.
 */
async function deleteTiles(
  cache: Cache,
  reason: 'size' | 'unused',
  isNeeded: () => boolean,
  before?: number,
): Promise<number> {
  let total = 0;
  while (isNeeded()) {
    const deleted = cache.deleteOldest(BATCH_SIZE, before);
    if (deleted.size === 0) {
      break;
    }

    for (const [source, count] of deleted) {
      observeCacheDeleted(source, reason, count);
      total += count;
    }

    // eslint-disable-next-line no-await-in-loop
    await setImmediate();
  }

  return total;
}

/*
 * Safe to run next to jobs, because it shares their connection.
 */
export async function cleanCache({
  unusedMs,
  maxBytes,
}: CacheLimits): Promise<void> {
  const cache = Cache.open();
  try {
    for (const {source} of cache.usage) {
      // Counts from 0, so that Prometheus sees the first deletion
      observeCacheDeleted(source, 'unused', 0);
      observeCacheDeleted(source, 'size', 0);
    }

    const before = Date.now() - unusedMs;
    const unused = await deleteTiles(cache, 'unused', () => true, before);
    if (unused > 0) {
      logger.info(`Deleted ${unused} unused tiles`);
    }

    const extra = await deleteTiles(cache, 'size', () => cache.size > maxBytes);
    if (extra > 0) {
      logger.info(`Deleted ${extra} tiles to keep the cache within its limit`);
    }
  } finally {
    cache.close();
  }

  await removeOldCaches();
}
