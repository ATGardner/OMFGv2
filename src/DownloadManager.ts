import {rmSync} from 'fs';
import {basename, extname, join} from 'path';
import DownloadJob, {collectTiles} from './DownloadJob.ts';
import {QueueFullError} from './errors.ts';
import JobStore from './JobStore.ts';
import {observeJob, observeJobRejected, observeJobsWaiting} from './metrics.ts';
import {getPackager} from './packagers/index.ts';
import {getRouteSource} from './routeSources/index.ts';
import UploadSource, {type UploadedRoute} from './routeSources/uploadSource.ts';
import {type CacheLimits, cleanCache} from './tileSources/cleanCache.ts';
import {getPreviewSource, getTileSource} from './tileSources/index.ts';
import TilesManager from './tileSources/tilesManager.ts';
import type {RouteSource, TileCounts} from './types.ts';
import {generateId} from './utils/index.ts';
import {getLogger} from './utils/logging.ts';
import type Tile from './utils/Tile.ts';

const logger = getLogger('downloadManager');

const outputDir = 'output';
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TTL_MS = DAY_MS;

export interface DownloadRequest {
  route?: UploadedRoute;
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
  position?: number;
}

export interface Estimate {
  tiles: number;
  // To download the tiles, without the time in line or the packaging
  milliseconds: number | null;
  // The place in line that the job would get, if it cannot start at once
  position?: number;
}

function jobFolder(id: string): string {
  return join(outputDir, id);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createRouteSource({
  route,
  inputFiles,
  routeAttribution,
  relationId,
}: DownloadRequest): RouteSource {
  if (route) {
    return new UploadSource(route, routeAttribution);
  }

  return inputFiles
    ? getRouteSource('localFile', {inputFiles, routeAttribution})
    : getRouteSource('osmRelation', relationId!);
}

function getRouteName({
  route,
  inputFiles,
  relationId,
}: DownloadRequest): string {
  if (route) {
    return route.name;
  }

  return inputFiles
    ? basename(inputFiles[0], extname(inputFiles[0]))
    : `relation-${relationId}`;
}

/*
 * A job that brings the whole process down, by running out of memory for
 * example, would otherwise do it again on every restart.
 */
const MAX_ATTEMPTS = 3;

const DEFAULT_MAX_RUNNING = 3;
const DEFAULT_MAX_WAITING = 10;

/*
 * A job that has not ended yet. It is waiting for as long as it has no `job`.
 */
interface ActiveJob {
  job?: DownloadJob;
  finished: PromiseWithResolvers<string | string[]>;
}

export interface DownloadManagerOptions {
  store?: JobStore;
  // How long a finished job and its files are kept
  ttlMs?: number;
  // How many tiles one job may need
  maxTiles?: number;
  // How many jobs run at the same time
  maxRunning?: number;
  // How many more can wait for one of those to end
  maxWaiting?: number;
  // How long a cached tile is used without asking its source again
  tileFreshMs?: number;
  // What to delete from the tile cache. Nothing, unless it is given
  cacheLimits?: CacheLimits;
}

export default class DownloadManager {
  readonly #store: JobStore;

  readonly #ttlMs: number;

  readonly #maxTiles?: number;

  readonly #maxRunning: number;

  readonly #maxWaiting: number;

  readonly #tilesManager: TilesManager;

  readonly #cacheLimits?: CacheLimits;

  #cleaning = false;

  // By id, in the order they were added, which is the order they start in
  readonly #active = new Map<string, ActiveJob>();

  #stopping = false;

  constructor({
    store = new JobStore(),
    ttlMs = DEFAULT_TTL_MS,
    maxTiles,
    maxRunning = DEFAULT_MAX_RUNNING,
    maxWaiting = DEFAULT_MAX_WAITING,
    tileFreshMs,
    cacheLimits,
  }: DownloadManagerOptions = {}) {
    this.#store = store;
    this.#ttlMs = ttlMs;
    this.#maxTiles = maxTiles;
    this.#maxRunning = maxRunning;
    this.#maxWaiting = maxWaiting;
    this.#tilesManager = new TilesManager(tileFreshMs);
    this.#cacheLimits = cacheLimits;
  }

  /*
   * Resolves with the packaged file names, which is what the CLI prints.
   */
  async awaitDownload(id: string): Promise<string | string[]> {
    const active = this.#active.get(id);
    if (active) {
      return await active.finished.promise;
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
   * complete a finished map is. `position` is the place in line of a job that
   * is waiting, where 1 is the next to start.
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
    const estimate = this.#active.get(id)?.job?.estimate ?? null;
    const result = files ?? error ?? estimate;
    const position = this.#getWaiting().indexOf(id) + 1;
    logger.info(
      `code: 200, status: ${status}, result: ${String(result)}${position ? `, position: ${position}` : ''}`,
    );
    return {
      code: 200,
      status,
      result,
      ...(tiles && {tiles}),
      ...(position > 0 && {position}),
    };
  }

  /*
   * Called once at startup. Picks up the jobs that the previous process did
   * not live to finish. Those that were running start from the beginning: the
   * packagers commit separately, so the files they left can disagree about
   * which tiles they hold. The tiles themselves are mostly in the cache by now.
   */
  resume(): void {
    this.#prune();
    this.#cleanCache();
    // Does not keep the process running by itself
    setInterval(() => this.#cleanCache(), DAY_MS).unref();
    for (const {id, attempts} of this.#store.unfinished()) {
      if (attempts >= MAX_ATTEMPTS) {
        logger.error(`Job ${id} was interrupted ${attempts} times, giving up`);
        this.#store.fail(id, `Interrupted ${attempts} times`);
      } else {
        logger.info(`Picking up unfinished job ${id}`);
        this.#activate(id);
      }
    }

    this.#startWaiting();
  }

  /*
   * No job starts from here on. Those that are waiting do so in the next
   * process. A restart that was asked for says nothing about the jobs that are
   * running, so it does not count towards MAX_ATTEMPTS.
   */
  beginShutdown(): void {
    this.#stopping = true;
    for (const [id, {job}] of this.#active) {
      if (job) {
        this.#store.forgiveAttempt(id);
      }
    }
  }

  /*
   * A request for the same map as a job that has not ended yet gets that job.
   */
  startDownload(request: DownloadRequest): string {
    // Also refuses a source that cannot be used, while the client is listening.
    const {id} = this.#plan(request);
    if (this.#active.has(id)) {
      return id;
    }

    if (this.#active.size >= this.#maxRunning + this.#maxWaiting) {
      /*
       * Counted because it is the only way to tell that the limits are costing
       * anyone anything.
       */
      observeJobRejected();
      throw new QueueFullError('Too many jobs are waiting, try again later');
    }

    this.#prune();
    this.#store.add(id, request);
    this.#activate(id);
    this.#startWaiting();
    return id;
  }

  /*
   * What `startDownload` would do with this request, without doing it.
   */
  async estimateDownload(request: DownloadRequest): Promise<Estimate> {
    const {id, routeSource, tileSource} = this.#plan(request);
    const tiles = await collectTiles(
      await routeSource.getGeoJson(),
      request.minZoom,
      request.maxZoom,
      this.#maxTiles,
    );
    const mustWait =
      !this.#active.has(id) && this.#active.size >= this.#maxRunning;
    return {
      tiles: tiles.length,
      milliseconds: tileSource.estimate?.(tiles) ?? null,
      ...(mustWait && {position: this.#getWaiting().length + 1}),
    };
  }

  /*
   * A tile for the map in the browser, from the same cache as the jobs.
   */
  async getPreviewTile(
    sourceName: string,
    tile: Tile,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    return await this.#tilesManager.getPreviewTile(
      getPreviewSource(sourceName, tile.zoom),
      tile,
      signal,
    );
  }

  /*
   * Runs only at startup and ahead of a new job, which is when space is about
   * to be needed. Leaves the jobs that are running or waiting alone, because
   * they have not finished.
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

  /*
   * At startup, once a day, and after every job, which is when the cache may
   * have grown past its limit. Does not hold up the caller.
   */
  #cleanCache(): void {
    if (this.#cacheLimits && !this.#stopping && !this.#cleaning) {
      this.#cleaning = true;
      cleanCache(this.#cacheLimits)
        .catch((error: unknown) => {
          logger.error('Could not clean the tile cache', error);
        })
        .finally(() => {
          this.#cleaning = false;
        });
    }
  }

  #getWaiting(): string[] {
    return [...this.#active].filter(([, {job}]) => !job).map(([id]) => id);
  }

  #activate(id: string): void {
    const finished = Promise.withResolvers<string | string[]>();
    /*
     * Nobody awaits a job started over HTTP, so without this a failure would be
     * an unhandled rejection. Its client reads the reason from the store.
     */
    finished.promise.catch((error: unknown) => {
      logger.error(`Job ${id} failed`, error);
    });
    this.#active.set(id, {finished});
  }

  #startWaiting(): void {
    const waiting = this.#getWaiting();
    const free = this.#maxRunning - (this.#active.size - waiting.length);
    const starting = this.#stopping ? [] : waiting.slice(0, Math.max(free, 0));
    observeJobsWaiting(waiting.length - starting.length);
    for (const id of starting) {
      this.#run(id, this.#active.get(id)!).catch((error: unknown) => {
        logger.error(`Could not record how job ${id} ended`, error);
      });
    }
  }

  // Never rejects because of the job, which reports through `finished`.
  async #run(id: string, active: ActiveJob): Promise<void> {
    const {resolve, reject} = active.finished;
    try {
      const job = this.#createJob(id, this.#store.start(id));
      active.job = job;
      const {files, tiles} = await observeJob(() => job.start());
      this.#store.finish(id, files, tiles);
      resolve(files);
    } catch (error) {
      reject(error);
      this.#store.fail(id, describe(error));
    } finally {
      this.#active.delete(id);
      this.#startWaiting();
      this.#cleanCache();
    }
  }

  /*
   * What the request comes down to. Opens and writes nothing.
   */
  #plan(request: DownloadRequest) {
    const {
      sourceType,
      sourceName,
      sourceFile,
      minZoom,
      maxZoom,
      outputType,
      outputFile,
    } = request;
    const routeSource = createRouteSource(request);
    const tileSource = getTileSource(
      sourceType,
      sourceName ?? sourceFile ?? '',
      minZoom,
      maxZoom,
      this.#tilesManager,
    );
    if (!tileSource) {
      throw new Error(`Unknown source type "${sourceType}"`);
    }

    const name =
      outputFile ??
      `${getRouteName(request)} - ${sourceName ?? sourceType} - ${minZoom}-${maxZoom}`;
    const id = generateId(
      routeSource.id,
      tileSource.id,
      outputType,
      name,
      minZoom,
      maxZoom,
    );
    return {id, name, routeSource, tileSource};
  }

  #createJob(id: string, request: DownloadRequest): DownloadJob {
    const {outputType, outputFile, minZoom, maxZoom, ownFolder} = request;
    const {name, routeSource, tileSource} = this.#plan(request);
    if (ownFolder) {
      // Whatever an earlier run of this job left there
      rmSync(jobFolder(id), {recursive: true, force: true});
    }

    const defaultFolder = ownFolder ? jobFolder(id) : outputDir;
    const packager = getPackager(
      outputType,
      ownFolder || !outputFile ? join(defaultFolder, name) : outputFile,
    );
    return new DownloadJob(
      routeSource,
      tileSource,
      packager,
      minZoom,
      maxZoom,
      this.#maxTiles,
    );
  }
}
