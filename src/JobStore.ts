import {DatabaseSync} from 'node:sqlite';
import type {DownloadRequest} from './DownloadManager.ts';
import type {TileCounts} from './types.ts';
import {ensurePath} from './utils/index.ts';

export interface StoredJob {
  status: 'Pending' | 'Done' | 'Failed';
  // What the packager returned, once the job is Done
  files?: string | string[];
  tiles?: TileCounts;
  // Why the job is Failed
  error?: string;
}

export interface UnfinishedJob {
  id: string;
  // How many times it was started, which is 0 for one that is still waiting
  attempts: number;
}

/*
 * What has to outlive the process: which jobs there are, what was asked for,
 * and how each one ended. Progress is not in here, because a job that is
 * interrupted starts over. The request, which can include an uploaded route, is
 * dropped once the job has ended.
 *
 * In memory unless given a file, which is what the CLI and the tests want.
 */
export default class JobStore {
  readonly #db: DatabaseSync;

  constructor(fileName?: string) {
    if (fileName) {
      ensurePath(fileName);
    }

    this.#db = new DatabaseSync(fileName ?? ':memory:');
    this.#db.exec(
      `CREATE TABLE IF NOT EXISTS jobs (
         id text PRIMARY KEY,
         request text NOT NULL,
         status text NOT NULL,
         attempts integer NOT NULL,
         files text,
         error text,
         finished_at integer
       );`,
    );
    // Added later, so a database from before it needs it too.
    const columns = this.#db.prepare('PRAGMA table_info(jobs);').all();
    if (!columns.some(({name}) => name === 'tiles')) {
      this.#db.exec('ALTER TABLE jobs ADD COLUMN tiles text;');
    }
  }

  get(id: string): StoredJob | undefined {
    const row = this.#db
      .prepare('SELECT status, files, tiles, error FROM jobs WHERE id = $id;')
      .get({$id: id});
    return (
      row && {
        status: row.status as StoredJob['status'],
        ...(row.files !== null && {
          files: JSON.parse(row.files as string) as string | string[],
        }),
        ...(row.tiles !== null && {
          tiles: JSON.parse(row.tiles as string) as TileCounts,
        }),
        ...(row.error !== null && {error: row.error as string}),
      }
    );
  }

  /*
   * Replaces the previous run of the same job, if there was one.
   */
  add(id: string, request: DownloadRequest, attempts = 0): void {
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO jobs (id, request, status, attempts)
         VALUES ($id, $request, 'Pending', $attempts);`,
      )
      .run({$id: id, $request: JSON.stringify(request), $attempts: attempts});
  }

  /*
   * Counts the attempt, and returns what was asked for.
   */
  start(id: string): DownloadRequest {
    const row = this.#db
      .prepare(
        'UPDATE jobs SET attempts = attempts + 1 WHERE id = $id RETURNING request;',
      )
      .get({$id: id});
    if (!row) {
      throw new Error(`Job ${id} is not in the database`);
    }

    return JSON.parse(row.request as string) as DownloadRequest;
  }

  finish(id: string, files: string | string[], tiles: TileCounts): void {
    this.#db
      .prepare(
        `UPDATE jobs SET status = 'Done', request = '{}', files = $files, tiles = $tiles, finished_at = $now
         WHERE id = $id;`,
      )
      .run({
        $id: id,
        $files: JSON.stringify(files),
        $tiles: JSON.stringify(tiles),
        $now: Date.now(),
      });
  }

  fail(id: string, error: string): void {
    this.#db
      .prepare(
        `UPDATE jobs SET status = 'Failed', request = '{}', error = $error, finished_at = $now
         WHERE id = $id;`,
      )
      .run({$id: id, $error: error, $now: Date.now()});
  }

  /*
   * The jobs a previous process left unfinished, in the order they were added.
   * That is also the order they start in, so those that were running are first.
   */
  unfinished(): UnfinishedJob[] {
    return this.#db
      .prepare(
        "SELECT id, attempts FROM jobs WHERE status = 'Pending' ORDER BY rowid;",
      )
      .all()
      .map(({id, attempts}) => ({
        id: id as string,
        attempts: attempts as number,
      }));
  }

  /*
   * Takes back the attempt of a running job.
   */
  forgiveAttempt(id: string): void {
    this.#db
      .prepare('UPDATE jobs SET attempts = attempts - 1 WHERE id = $id;')
      .run({$id: id});
  }

  finishedBefore(time: number): string[] {
    return this.#db
      .prepare('SELECT id FROM jobs WHERE finished_at < $time;')
      .all({$time: time})
      .map(({id}) => id as string);
  }

  delete(id: string): void {
    this.#db.prepare('DELETE FROM jobs WHERE id = $id;').run({$id: id});
  }

  close(): void {
    this.#db.close();
  }
}
