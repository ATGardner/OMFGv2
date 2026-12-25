import {rmSync} from 'fs';
import {basename, extname, join} from 'path';
import DownloadJob from './DownloadJob.ts';
import JobStore from './JobStore.ts';
import {observeJob, observeJobRejected} from './metrics.ts';
import {getPackager} from './packagers/index.ts';
import {getRouteSource} from './routeSources/index.ts';
import {getTileSource} from './tileSources/index.ts';
import type {TileCounts} from './types.ts';
import {generateId} from './utils/index.ts';
import {getLogger} from './utils/logging.ts';

const logger = getLogger('downloadManager');

const outputDir = 'output';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export interface DownloadRequest {
  inputFiles?: string[];
  routeAttribution?: string;
  relationId?: number;
  sourceType: string;
  sourceName?: string;
  sourceFile?: string;
  minZoom: number;
  maxZoom: number;
  outputType: string;
  outputFile?: string;

  /*
   * Writes to `output/<job id>/`, so that two jobs whose files share a name
   * cannot overwrite each other, and `outputFile` is then only a name. Set for
   * the API. The CLI leaves it out and writes exactly where it was told to.
   */
  ownFolder?: boolean;
}

export interface JobStatus {
  code: number;
  status?: string;
  result?: unknown;
  tiles?: TileCounts;
}

function jobFolder(id: string): string {
  return join(outputDir, id);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function generateOutputName(
  [firstInput]: string[],
  sourceName: string,
  minZoom: number,
  maxZoom: number,
): string {
  const ext = extname(firstInput);
  const fileName = basename(firstInput, ext);
  return `${fileName} - ${sourceName} - ${minZoom}-${maxZoom}`;
}

/*
 * A job that brings the whole process down, by running out of memory for
 * example, would otherwise do it again on every restart.
 */
const MAX_ATTEMPTS = 3;

interface RunningJob {
  id: string;
  job: DownloadJob;
  finished: Promise<string | string[]>;
}

export interface DownloadManagerOptions {
  store?: JobStore;
  // How long a finished job and its files are kept
  ttlMs?: number;
}

export default class DownloadManager {
  readonly #store: JobStore;

  readonly #ttlMs: number;

  #running: RunningJob | null = null;

  constructor({
    store = new JobStore(),
    ttlMs = DEFAULT_TTL_MS,
  }: DownloadManagerOptions = {}) {
    this.#store = store;
    this.#ttlMs = ttlMs;
  }

  /*
   * Resolves with the packaged file names, which is what the CLI prints.
   */
  async awaitDownload(id: string): Promise<string | string[]> {
    if (this.#running?.id === id) {
      return await this.#running.finished;
    }

    const {files, error} = this.#store.get(id) ?? {};
    if (!files) {
      throw new Error(error ?? `Job ${id} not found`);
    }

    return files;
  }

  /*
   * `result` is an estimate of the milliseconds left while the job runs, its
   * file names once it is done, and the reason if it failed. `tiles` says how
   * complete a finished map is.
   */
  getJobStatus(id: string): JobStatus {
    const stored = this.#store.get(id);
    if (!stored) {
      return {
        code: 404,
        status: 'Not Found',
      };
    }

    const {status, files, tiles, error} = stored;
    const estimate =
      this.#running?.id === id ? this.#running.job.estimate : null;
    const result = files ?? error ?? estimate;
    logger.info(`code: 200, status: ${status}, result: ${String(result)}`);
    return {code: 200, status, result, ...(tiles && {tiles})};
  }

  /*
   * Called once at startup. Picks up the job that the previous process did not
   * live to finish, from the beginning: the packagers commit separately, so
   * the files they left can disagree about which tiles they hold. The tiles
   * themselves are mostly in the cache by now.
   */
  resume(): void {
    this.#prune();
    const interrupted = this.#store.interrupted();
    if (!interrupted) {
      return;
    }

    const {id, request, attempts} = interrupted;
    if (attempts >= MAX_ATTEMPTS) {
      logger.error(`Job ${id} was interrupted ${attempts} times, giving up`);
      this.#store.fail(id, `Interrupted ${attempts} times`);
      return;
    }

    logger.info(`Restarting interrupted job ${id}`);
    try {
      this.#launch(request, attempts + 1, id);
    } catch (error) {
      // The request was fine once, but this version may no longer accept it.
      logger.error(`Could not restart job ${id}`, error);
      this.#store.fail(id, describe(error));
    }
  }

  /*
   * A restart that was asked for says nothing about the job, so it does not
   * count towards MAX_ATTEMPTS.
   */
  beginShutdown(): void {
    this.#store.forgiveAttempt();
  }

  startDownload(request: DownloadRequest): string {
    if (this.#running) {
      /*
       * Counted separately from the 500 this becomes, because it is not a
       * fault: it is the one-job-at-a-time limit turning someone away, and
       * the only way to tell that the limit is costing anyone anything.
       */
      observeJobRejected();
      throw new Error('Download queue is full');
    }

    this.#prune();
    return this.#launch(request, 1);
  }

  /*
   * Runs only at startup and ahead of a new job, which is when space is about
   * to be needed, and when no job is running that could lose a file to it.
   */
  #prune(): void {
    for (const id of this.#store.finishedBefore(Date.now() - this.#ttlMs)) {
      try {
        rmSync(jobFolder(id), {recursive: true, force: true});
        this.#store.delete(id);
        logger.info(`Deleted expired job ${id}`);
      } catch (error) {
        // Still in the table, so the next round tries again.
        logger.warn(`Could not delete expired job ${id}`, error);
      }
    }
  }

  async #run(id: string, job: DownloadJob): Promise<string | string[]> {
    try {
      const {files, tiles} = await observeJob(() => job.start());
      this.#store.finish(id, files, tiles);
      return files;
    } catch (error) {
      this.#store.fail(id, describe(error));
      throw error;
    } finally {
      this.#running = null;
    }
  }

  #launch(request: DownloadRequest, attempts: number, jobId?: string): string {
    const {
      inputFiles,
      routeAttribution,
      relationId,
      sourceType,
      sourceName,
      sourceFile,
      minZoom,
      maxZoom,
      outputType,
      outputFile,
      ownFolder = false,
    } = request;
    const routeSource = inputFiles
      ? getRouteSource('localFile', {inputFiles, routeAttribution})
      : getRouteSource('osmRelation', relationId!);
    const tileSource = getTileSource(
      sourceType,
      sourceName ?? sourceFile ?? '',
    );
    if (!tileSource) {
      throw new Error(`Unknown source type "${sourceType}"`);
    }

    /*
     * Defaulted here rather than in the destructuring pattern, where it read
     * `inputFiles` — the parameter it sits beside — and so threw on the OSM
     * relation path, which has none.
     */
    const name =
      outputFile ??
      generateOutputName(
        inputFiles ?? [`relation-${relationId}`],
        sourceName ?? sourceType,
        minZoom,
        maxZoom,
      );
    /*
     * Worked out before the packager exists, because opening it creates the
     * file, and the id is part of where that file goes.
     */
    const id =
      jobId ??
      generateId(
        routeSource.id,
        tileSource.id,
        outputType,
        name,
        minZoom,
        maxZoom,
      );
    if (ownFolder) {
      // Whatever an earlier run of this job left there
      rmSync(jobFolder(id), {recursive: true, force: true});
    }

    const defaultFolder = ownFolder ? jobFolder(id) : outputDir;
    const packager = getPackager(
      outputType,
      ownFolder || !outputFile ? join(defaultFolder, name) : outputFile,
    );
    const job = new DownloadJob(
      routeSource,
      tileSource,
      packager,
      minZoom,
      maxZoom,
    );
    this.#store.start(id, request, attempts);
    const finished = this.#run(id, job);
    this.#running = {id, job, finished};
    /*
     * Nobody awaits a job started over HTTP, so without this a failure would be
     * an unhandled rejection. Its client reads the reason from the store.
     */
    finished.catch((error: unknown) => {
      logger.error(`Job ${id} failed`, error);
    });
    return id;
  }
}
