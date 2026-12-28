import {DatabaseSync, type StatementSync} from 'node:sqlite';
import type {CacheUsage} from '../metrics.ts';
import {ensurePath} from '../utils/index.ts';
import {getLogger} from '../utils/logging.ts';
import type Tile from '../utils/Tile.ts';
import WriteBatch from '../utils/WriteBatch.ts';

const logger = getLogger('cache');

export const CACHE_FOLDER = 'cache';
export const CACHE_FILE = 'tiles.sqlite';
const CACHE_PATH = `${CACHE_FOLDER}/${CACHE_FILE}`;

/*
 * How far behind `last_used` may be. Without it, every tile that is read from
 * the cache would also be a write.
 */
export const USED_PRECISION_MS = 60 * 60 * 1000;

export interface CachedTile {
  data: Uint8Array;
  lastCheck: Date;
  etag: string;
}

/*
 * The column holds the response's `Date` header verbatim in the normal path,
 * and epoch milliseconds when a Date is handed in. The conversion lives here
 * because node:sqlite refuses a Date outright, and this is the one column that
 * takes one.
 */
function toStoredDate(lastCheck: Date | string | null): string | number | null {
  return lastCheck instanceof Date ? lastCheck.getTime() : lastCheck;
}

/*
 * SQLite takes one writer at a time, so everything in this process shares one
 * connection.
 */
let shared: Cache | undefined = undefined;

/*
 * The tiles of all the sources, in one file. A `source` here is the name of one,
 * with `-jpeg` for its converted tiles.
 */
export default class Cache {
  readonly #db: DatabaseSync;

  readonly #batch: WriteBatch;

  #users = 1;

  // Until the next write, because one scrape asks for it twice
  #usage?: CacheUsage[];

  /*
   * Prepared in `init()` rather than the constructor, because the tables have
   * to exist first. Every caller calls `init()` before its first lookup.
   */
  #insertStatement!: StatementSync;

  #updateLastCheckStatement!: StatementSync;

  #selectStatement!: StatementSync;

  #updateLastUsedStatement!: StatementSync;

  #deleteStatement!: StatementSync;

  #usageStatement!: StatementSync;

  // In memory without a path, which the tests use.
  constructor(path = ':memory:') {
    this.#db = new DatabaseSync(path);
    this.#batch = new WriteBatch(this.#db);
  }

  /*
   * The cache of this process, which stays open until everyone who opened it
   * has closed it.
   */
  static open(): Cache {
    if (shared) {
      shared.#users += 1;
      return shared;
    }

    ensurePath(CACHE_PATH);
    const cache = new Cache(CACHE_PATH);
    try {
      cache.init();
    } catch (error) {
      cache.#db.close();
      throw error;
    }

    shared = cache;
    return cache;
  }

  // Whether someone is using the cache
  static get isOpen(): boolean {
    return shared !== undefined;
  }

  init(): void {
    if (this.#db.prepare('PRAGMA table_info(tiles);').all().length === 0) {
      /*
       * Lets `deleteOldest` give space back to the disk. It only works on a
       * database without tables.
       */
      this.#db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
      this.#db.exec(
        'CREATE TABLE tiles (source text NOT NULL, x integer NOT NULL, y integer NOT NULL, z integer NOT NULL, data blob, size integer NOT NULL, last_check DATETIME, etag text, last_used integer NOT NULL, PRIMARY KEY (source, z, x, y));',
      );
    }

    this.#db.exec('CREATE INDEX IF NOT EXISTS LAST_USED on tiles (last_used);');
    // Holds all that `usage` needs, so that it does not read the tiles
    this.#db.exec(
      'CREATE INDEX IF NOT EXISTS SOURCE_SIZE on tiles (source, size);',
    );
    this.#insertStatement = this.#db.prepare(
      'INSERT or REPLACE INTO tiles (source, x, y, z, data, size, last_check, etag, last_used) VALUES ($source, $x, $y, $z, $data, $size, $last_check, $etag, $last_used);',
    );
    this.#updateLastCheckStatement = this.#db.prepare(
      'UPDATE tiles SET last_check = $last_check WHERE source = $source AND x = $x AND y = $y AND z = $z;',
    );
    this.#selectStatement = this.#db.prepare(
      'SELECT data, last_check, etag, last_used FROM tiles WHERE source = $source AND x = $x AND y = $y AND z = $z;',
    );
    this.#updateLastUsedStatement = this.#db.prepare(
      'UPDATE tiles SET last_used = $last_used WHERE source = $source AND x = $x AND y = $y AND z = $z;',
    );
    this.#usageStatement = this.#db.prepare(
      'SELECT source, count(*) AS tiles, sum(size) AS bytes FROM tiles GROUP BY source;',
    );
    this.#deleteStatement = this.#db.prepare(
      'DELETE FROM tiles WHERE rowid IN (SELECT rowid FROM tiles WHERE last_used < $before ORDER BY last_used LIMIT $count) RETURNING source;',
    );
  }

  addTile(
    source: string,
    tile: Tile,
    data: Uint8Array | undefined,
    lastCheck: Date | string | null,
    etag?: string | null,
  ): void {
    this.#write(() => {
      this.#insertStatement.run({
        $source: source,
        $x: tile.x,
        $y: tile.y,
        $z: tile.zoom,
        // `?? null` throughout: null binds, undefined is rejected
        $data: data ?? null,
        $size: data?.length ?? 0,
        $last_check: toStoredDate(lastCheck),
        $etag: etag ?? null,
        $last_used: Date.now(),
      });
    });
  }

  updateLastCheck(
    source: string,
    tile: Tile,
    lastCheck: Date | string | null,
  ): void {
    this.#write(() => {
      this.#updateLastCheckStatement.run({
        $last_check: toStoredDate(lastCheck),
        $source: source,
        $x: tile.x,
        $y: tile.y,
        $z: tile.zoom,
      });
    });
  }

  // Without counting as a use of the tile, unlike `useTile`
  getTile(source: string, tile: Tile): CachedTile | undefined {
    return this.#find(source, tile)?.cached;
  }

  useTile(source: string, tile: Tile): CachedTile | undefined {
    const {cached, lastUsed} = this.#find(source, tile) ?? {};
    const now = Date.now();
    if (lastUsed !== undefined && now - lastUsed > USED_PRECISION_MS) {
      try {
        this.#write(() => {
          this.#updateLastUsedStatement.run({
            $last_used: now,
            $source: source,
            $x: tile.x,
            $y: tile.y,
            $z: tile.zoom,
          });
        });
      } catch (error) {
        // On a full disk, for example, where the tile itself is still good
        logger.warn(`Could not update when ${tile.toString()} was used`, error);
      }
    }

    return cached;
  }

  /*
   * How much space the tiles take, including what SQLite adds to them.
   */
  get size(): number {
    const read = (name: string): number =>
      this.#db.prepare(`PRAGMA ${name};`).get()![name] as number;
    return (read('page_count') - read('freelist_count')) * read('page_size');
  }

  /*
   * What each source has in the cache. `size` is divided between them by the
   * size of their images, so that together they add up to it.
   */
  get usage(): CacheUsage[] {
    this.#usage ??= this.#measure();
    return this.#usage;
  }

  #measure(): CacheUsage[] {
    const rows = this.#usageStatement.all() as unknown as CacheUsage[];
    const images = rows.reduce((sum, {bytes}) => sum + bytes, 0);
    const scale = images > 0 ? this.size / images : 0;
    return rows.map(({source, bytes, tiles}) => ({
      source,
      bytes: Math.round(bytes * scale),
      tiles,
    }));
  }

  /*
   * Deletes up to `count` of the tiles that were last used before a time, the
   * oldest first, and returns how many there were of each source.
   */
  deleteOldest(count: number, before = Infinity): Map<string, number> {
    const deleted = new Map<string, number>();
    this.#write(() => {
      const rows = this.#deleteStatement.all({$before: before, $count: count});
      for (const {source} of rows as {source: string}[]) {
        deleted.set(source, (deleted.get(source) ?? 0) + 1);
      }
    });
    this.#batch.flush();
    if (deleted.size > 0) {
      this.#db.exec('PRAGMA incremental_vacuum;');
    }

    return deleted;
  }

  #write(statement: () => void): void {
    this.#usage = undefined;
    this.#batch.write(statement);
  }

  #find(
    source: string,
    tile: Tile,
  ): {cached: CachedTile; lastUsed: number} | undefined {
    /*
     * Reads run on the same connection as the open batch, so they see its
     * uncommitted writes — a tile stored earlier in this job is found even
     * though its transaction has not been committed yet.
     */
    const row = this.#selectStatement.get({
      $source: source,
      $x: tile.x,
      $y: tile.y,
      $z: tile.zoom,
    });
    if (!row) {
      return undefined;
    }

    return {
      cached: {
        data: row.data as Uint8Array,
        lastCheck: new Date(row.last_check as string | number),
        etag: row.etag as string,
      },
      lastUsed: row.last_used as number,
    };
  }

  close(): void {
    // Also when others go on, so that a finished job has its tiles on the disk
    this.#batch.flush();
    this.#users -= 1;
    if (this.#users > 0) {
      return;
    }

    if (shared === this) {
      shared = undefined;
    }

    this.#db.close();
  }
}
