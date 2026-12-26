import {rmSync} from 'fs';
import {DatabaseSync, type StatementSync} from 'node:sqlite';
import {resolve} from 'path';
import {ensurePath} from '../utils/index.ts';
import {getLogger} from '../utils/logging.ts';
import type Tile from '../utils/Tile.ts';
import WriteBatch from '../utils/WriteBatch.ts';

const logger = getLogger('cache');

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
 * and epoch milliseconds when a Date is handed in — which is exactly what the
 * `sqlite3` package wrote for a Date binding, so caches written before the
 * move to node:sqlite still read back through `new Date`. The conversion lives
 * here because node:sqlite refuses a Date outright, and this is the one column
 * that takes one.
 */
function toStoredDate(lastCheck: Date | string | null): string | number | null {
  return lastCheck instanceof Date ? lastCheck.getTime() : lastCheck;
}

/*
 * By path. SQLite takes one writer at a time, so everything in this process
 * that needs the same file has to share its connection.
 */
const openCaches = new Map<string, Cache>();

export default class Cache {
  readonly #db: DatabaseSync;

  readonly #batch: WriteBatch;

  readonly #path?: string;

  #users = 1;

  /*
   * Prepared in `init()` rather than the constructor, because the tables have
   * to exist first. Every caller calls `init()` before its first lookup.
   */
  #insertStatement!: StatementSync;

  #updateLastCheckStatement!: StatementSync;

  #selectStatement!: StatementSync;

  #updateLastUsedStatement!: StatementSync;

  #oldestStatement!: StatementSync;

  #deleteStatement!: StatementSync;

  #countStatement!: StatementSync;

  // An unnamed cache is in memory, which the tests use.
  constructor(path?: string) {
    this.#path = path;
    this.#db = new DatabaseSync(path ?? ':memory:');
    this.#batch = new WriteBatch(this.#db);
  }

  /*
   * The cache in this file of `cache/`, which stays open until everyone who
   * opened it has closed it.
   */
  static open(fileName: string): Cache {
    const path = resolve('cache', fileName);
    const shared = openCaches.get(path);
    if (shared) {
      shared.#users += 1;
      return shared;
    }

    ensurePath(path);
    const cache = new Cache(path);
    try {
      cache.init();
    } catch (error) {
      cache.#db.close();
      throw error;
    }

    openCaches.set(path, cache);
    return cache;
  }

  // Whether someone is using the cache in this file of `cache/`
  static isOpen(fileName: string): boolean {
    return openCaches.has(resolve('cache', fileName));
  }

  init(): void {
    const columns = this.#db.prepare('PRAGMA table_info(tiles);').all();
    if (columns.length === 0) {
      /*
       * Lets `deleteOldest` give space back to the disk. It only works on a
       * database without tables. An older one keeps the size of its file, and
       * reuses the space for new tiles.
       */
      this.#db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
      this.#db.exec(
        'CREATE TABLE tiles (x integer, y integer, z integer, data blob, last_check DATETIME, etag text, PRIMARY KEY (x, y, z));',
      );
    }

    if (!columns.some(({name}) => name === 'last_used')) {
      /*
       * Nobody knows when the tiles of an older cache were last used, so they
       * all count as used now. As a default, that takes no rewriting of the
       * tiles, and an older version of the app can still add its own.
       */
      this.#db.exec(
        `ALTER TABLE tiles ADD COLUMN last_used integer NOT NULL DEFAULT ${Date.now()};`,
      );
    }

    this.#db.exec('CREATE INDEX IF NOT EXISTS IND on tiles (x, y, z);');
    this.#db.exec('CREATE INDEX IF NOT EXISTS LAST_USED on tiles (last_used);');
    this.#insertStatement = this.#db.prepare(
      'INSERT or REPLACE INTO tiles (x, y, z, data, last_check, etag, last_used) VALUES ($x, $y, $z, $data, $last_check, $etag, $last_used);',
    );
    this.#updateLastCheckStatement = this.#db.prepare(
      'UPDATE tiles SET last_check = $last_check where x = $x AND y = $y AND z = $z;',
    );
    this.#selectStatement = this.#db.prepare(
      'SELECT data, last_check, etag, last_used FROM tiles WHERE x = $x AND y = $y AND z = $z;',
    );
    this.#updateLastUsedStatement = this.#db.prepare(
      'UPDATE tiles SET last_used = $last_used WHERE x = $x AND y = $y AND z = $z;',
    );
    this.#oldestStatement = this.#db.prepare(
      'SELECT min(last_used) AS oldest FROM tiles;',
    );
    this.#countStatement = this.#db.prepare(
      'SELECT count(*) AS count FROM tiles;',
    );
    this.#deleteStatement = this.#db.prepare(
      'DELETE FROM tiles WHERE rowid IN (SELECT rowid FROM tiles WHERE last_used < $before ORDER BY last_used LIMIT $count);',
    );
  }

  addTile(
    tile: Tile,
    data: Uint8Array | undefined,
    lastCheck: Date | string | null,
    etag?: string | null,
  ): void {
    this.#batch.write(() => {
      this.#insertStatement.run({
        $x: tile.x,
        $y: tile.y,
        $z: tile.zoom,
        // `?? null` throughout: null binds, undefined is rejected
        $data: data ?? null,
        $last_check: toStoredDate(lastCheck),
        $etag: etag ?? null,
        $last_used: Date.now(),
      });
    });
  }

  updateLastCheck(tile: Tile, lastCheck: Date | string | null): void {
    this.#batch.write(() => {
      this.#updateLastCheckStatement.run({
        $last_check: toStoredDate(lastCheck),
        $x: tile.x,
        $y: tile.y,
        $z: tile.zoom,
      });
    });
  }

  // Without counting as a use of the tile, unlike `useTile`
  getTile(tile: Tile): CachedTile | undefined {
    return this.#find(tile)?.cached;
  }

  useTile(tile: Tile): CachedTile | undefined {
    const {cached, lastUsed} = this.#find(tile) ?? {};
    const now = Date.now();
    if (lastUsed !== undefined && now - lastUsed > USED_PRECISION_MS) {
      try {
        this.#batch.write(() => {
          this.#updateLastUsedStatement.run({
            $last_used: now,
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
   * How much space the tiles take. The file can be larger, see `init`.
   */
  get size(): number {
    const read = (name: string): number =>
      this.#db.prepare(`PRAGMA ${name};`).get()![name] as number;
    return (read('page_count') - read('freelist_count')) * read('page_size');
  }

  // Reads a whole index, which takes milliseconds for a full cache
  get count(): number {
    return this.#countStatement.get()!.count as number;
  }

  // When the tile that was not used for the longest time was last used
  get oldest(): number | undefined {
    return (this.#oldestStatement.get()!.oldest as number | null) ?? undefined;
  }

  /*
   * Deletes up to `count` of the tiles that were last used before a time, the
   * oldest first, and returns how many there were.
   */
  deleteOldest(count: number, before = Infinity): number {
    let deleted = 0;
    this.#batch.write(() => {
      deleted = Number(
        this.#deleteStatement.run({
          $before: before,
          $count: count,
        }).changes,
      );
    });
    this.#batch.flush();
    if (deleted > 0) {
      this.#db.exec('PRAGMA incremental_vacuum;');
    }

    return deleted;
  }

  #find(tile: Tile): {cached: CachedTile; lastUsed: number} | undefined {
    /*
     * Reads run on the same connection as the open batch, so they see its
     * uncommitted writes — a tile stored earlier in this job is found even
     * though its transaction has not been committed yet.
     */
    const row = this.#selectStatement.get({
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

  // `removeEmpty` also deletes the file, if there is nothing left in it.
  close(removeEmpty = false): void {
    this.#users -= 1;
    if (this.#users > 0) {
      return;
    }

    if (this.#path) {
      openCaches.delete(this.#path);
    }

    this.#batch.flush();
    const isEmpty = removeEmpty && this.oldest === undefined;
    this.#db.close();
    if (this.#path && isEmpty) {
      rmSync(this.#path, {force: true});
    }
  }
}
