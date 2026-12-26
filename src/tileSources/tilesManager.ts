import {setTimeout} from 'timers/promises';
import {
  observeCacheRequest,
  observeTileDownload,
  observeTileRetry,
  trackTileQueue,
} from '../metrics.ts';
import type {SourceDescriptor, TileSource} from '../types.ts';
import {downloadTile, getErrorCode} from '../utils/index.ts';
import {getLogger} from '../utils/logging.ts';
import type Tile from '../utils/Tile.ts';
import JPEGSource from './jpegSource.ts';
import WMTSSource, {type Download} from './wmtsSource.ts';

const logger = getLogger('tilesManager');

const MAX_DOWNLOADS = 10;
const MAX_RETRIES = 15;
const MAX_BUSY_MS = 50;

/*
 * Milliseconds per download, for a source that has not been used yet.
 */
const DEFAULT_DOWNLOAD_MS = 250;
// How much one download counts in the average
const DOWNLOAD_WEIGHT = 0.1;
// Enough to tell how much of a map is in the cache without reading all of it
const MAX_SAMPLES = 1000;

/*
 * Something that waits for its turn. Answers whether it uses up one of the
 * downloads, in which case it calls `#release` when it is done with it.
 */
type Turn = () => boolean;

/*
 * The tiles that one job is waiting for, first come first served.
 */
class Line {
  #turns: (Turn | undefined)[] = [];

  #next = 0;

  // Retries, which have waited long enough already
  readonly #urgent: Turn[] = [];

  get length(): number {
    return this.#urgent.length + this.#turns.length - this.#next;
  }

  add(turn: Turn): void {
    this.#turns.push(turn);
  }

  addUrgent(turn: Turn): void {
    this.#urgent.push(turn);
  }

  take(): Turn {
    const urgent = this.#urgent.shift();
    if (urgent) {
      return urgent;
    }

    // Not `shift`, which is slow on a line of 100,000.
    const turn = this.#turns[this.#next]!;
    this.#turns[this.#next] = undefined;
    this.#next += 1;
    if (this.#next === this.#turns.length) {
      this.#turns = [];
      this.#next = 0;
    }

    return turn;
  }
}

/*
 * What one job sees of a shared source.
 */
export interface JobSource extends TileSource {
  init(): void;

  getTileData(tile: Tile): Promise<Uint8Array | undefined>;

  estimate(tiles: Tile[]): number;

  close(): void;
}

interface OpenSource {
  source: WMTSSource;
  users: number;
  // By tile, so that a second job can wait for a download that is under way
  downloads: Map<string, Promise<Uint8Array | undefined>>;
}

/*
 * Gets the tiles of every job from the tile servers. There is one for the whole
 * server, because this is what the jobs share: the cache of each source, which
 * takes a single writer, and the limit on downloads.
 */
export default class TilesManager {
  readonly #open = new Map<string, OpenSource>();

  // Only those with something in them, and the one whose turn it is first
  readonly #lines = new Set<Line>();

  // For the tiles that a browser asks for, whatever the source
  readonly #previewLine = new Line();

  // By source, a moving average in milliseconds
  readonly #downloadTimes = new Map<string, number>();

  #downloading = 0;

  #paused = false;

  readonly #freshMs?: number;

  // `freshMs` is how long a cached tile is used without asking its source
  constructor(freshMs?: number) {
    this.#freshMs = freshMs;
    trackTileQueue(this);
  }

  // Tiles that wait for their turn
  get size(): number {
    let size = 0;
    for (const line of this.#lines) {
      size += line.length;
    }

    return size;
  }

  // Tiles that are being downloaded
  get pending(): number {
    return this.#downloading;
  }

  /*
   * A source for one job, with a line of its own.
   */
  getSource(descriptor: SourceDescriptor): JobSource {
    const {Name, attribution, compress} = descriptor;
    const line = new Line();
    let shared: OpenSource | null = null;
    return {
      id: `${compress ? 'JPEG' : 'WMTS'}_${Name}`,
      attribution,
      init: () => {
        shared = this.#acquire(descriptor);
      },
      getTileData: (tile) => this.#getTileData(shared!, line, tile),
      estimate: (tiles) => this.#estimate(descriptor, tiles),
      close: () => {
        this.#giveBack(Name, shared!);
      },
    };
  }

  /*
   * A tile for the map in the browser. It takes turns with the jobs, and is
   * given up when `signal` is aborted, also before its turn comes.
   */
  async getPreviewTile(
    descriptor: SourceDescriptor,
    tile: Tile,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    const shared = this.#acquire(descriptor);
    try {
      return await this.#getTileData(shared, this.#previewLine, tile, signal);
    } finally {
      this.#giveBack(descriptor.Name, shared);
    }
  }

  /*
   * Assumes that the source goes on answering as fast as it did lately, and
   * that every job that is running now takes its turns until this one is done.
   */
  #estimate(descriptor: SourceDescriptor, tiles: Tile[]): number {
    const shared = this.#acquire(descriptor);
    try {
      const step = Math.max(tiles.length / MAX_SAMPLES, 1);
      let samples = 0;
      let missing = 0;
      for (let i = 0; i < tiles.length; i += step) {
        samples += 1;
        if (!shared.source.hasFresh(tiles[Math.floor(i)])) {
          missing += 1;
        }
      }

      const own = samples && (tiles.length * missing) / samples;
      let downloads = own;
      for (const line of this.#lines) {
        downloads += Math.min(line.length, own);
      }

      const time =
        this.#downloadTimes.get(descriptor.Name) ?? DEFAULT_DOWNLOAD_MS;
      return Math.round((downloads * time) / MAX_DOWNLOADS);
    } finally {
      this.#giveBack(descriptor.Name, shared);
    }
  }

  #observeDownload(name: string, duration: number): void {
    const average = this.#downloadTimes.get(name) ?? duration;
    this.#downloadTimes.set(
      name,
      average + (duration - average) * DOWNLOAD_WEIGHT,
    );
  }

  #acquire(descriptor: SourceDescriptor): OpenSource {
    let shared = this.#open.get(descriptor.Name);
    if (!shared) {
      const source = descriptor.compress
        ? new JPEGSource(descriptor, this.#freshMs)
        : new WMTSSource(descriptor, this.#freshMs);
      shared = {source, users: 0, downloads: new Map()};
      this.#open.set(descriptor.Name, shared);
    }

    shared.users += 1;
    return shared;
  }

  #giveBack(name: string, shared: OpenSource): void {
    shared.users -= 1;
    if (shared.users === 0) {
      this.#open.delete(name);
      shared.source.close();
    }
  }

  /*
   * A tile that has to wait is looked up again when its turn comes, because
   * another job may have downloaded it by then. A `signal` marks a preview: it
   * is not retried, so no job may rely on its download.
   */
  #getTileData(
    shared: OpenSource,
    line: Line,
    tile: Tile,
    signal?: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    const {source, downloads} = shared;
    const key = tile.toString();
    const {promise, resolve, reject} = Promise.withResolvers<
      Uint8Array | undefined
    >();
    const findTile = (): boolean => {
      const found = source.findFresh(tile) ?? downloads.get(key);
      if (found) {
        // Also for a download that is under way, which this tile adds nothing to
        observeCacheRequest(source.Name, 'hit');
        resolve(found);
      }

      return Boolean(found);
    };

    if (findTile()) {
      return promise;
    }

    line.add(() => {
      try {
        signal?.throwIfAborted();
        if (findTile()) {
          return false;
        }
      } catch (error) {
        reject(error);
        return false;
      }

      const download = source
        .getTileData(tile, (...args) =>
          this.#download(source.Name, line, signal, ...args),
        )
        .finally(() => {
          if (downloads.get(key) === download) {
            downloads.delete(key);
          }

          this.#release();
        });
      if (!signal) {
        downloads.set(key, download);
      }

      resolve(download);
      return true;
    });
    this.#join(line);
    return promise;
  }

  /*
   * Gives its place up while it waits to try again, so that a tile server that
   * is refusing us does not hold up the others.
   */
  async #download(
    name: string,
    line: Line,
    signal: AbortSignal | undefined,
    ...[address, label, etag]: Parameters<Download>
  ): ReturnType<Download> {
    for (let retry = 0; ; retry += 1) {
      try {
        const start = performance.now();
        // eslint-disable-next-line no-await-in-loop
        const result = await observeTileDownload(name, () =>
          downloadTile(address, label, etag, signal),
        );
        this.#observeDownload(name, performance.now() - start);
        return result;
      } catch (error) {
        // Nobody is waiting for it any more, which is not worth logging.
        signal?.throwIfAborted();
        const code = getErrorCode(error);
        const canRetry =
          !signal &&
          !etag &&
          (code === 'ECONNRESET' ||
            code === 'ECONNREFUSED' ||
            code === 'ETIMEDOUT' ||
            code === 503);
        if (!canRetry || retry === MAX_RETRIES) {
          logger.error(`Failed downloading ${label}, code: ${code}`, error);
          throw error;
        }

        const timeout = 1000 * Math.min(2 ** retry, 60);
        logger.warn(
          `Retrying ${label} in ${timeout}ms, code: ${code}, attempt ${retry + 1}`,
        );
        observeTileRetry(name);
        // eslint-disable-next-line no-await-in-loop
        await this.#waitForRetry(line, timeout);
      }
    }
  }

  async #waitForRetry(line: Line, timeout: number): Promise<void> {
    this.#release();
    await setTimeout(timeout);
    await new Promise<void>((resolve) => {
      line.addUrgent(() => {
        resolve();
        return true;
      });
      this.#join(line);
    });
  }

  #join(line: Line): void {
    this.#lines.add(line);
    this.#next();
  }

  #release(): void {
    this.#downloading -= 1;
    this.#next();
  }

  /*
   * One tile from each line in turn, so that a small job is not stuck behind
   * all the tiles of a big one. Pauses when it finds many tiles that another
   * job has downloaded in the meantime, because the server has to keep
   * answering.
   */
  #next(): void {
    if (this.#paused) {
      return;
    }

    const start = performance.now();
    while (this.#downloading < MAX_DOWNLOADS && this.#lines.size > 0) {
      if (performance.now() - start > MAX_BUSY_MS) {
        this.#paused = true;
        setImmediate(() => {
          this.#paused = false;
          this.#next();
        });
        return;
      }

      const [line] = this.#lines;
      this.#lines.delete(line);
      const turn = line.take();
      if (line.length > 0) {
        this.#lines.add(line);
      }

      if (turn()) {
        this.#downloading += 1;
      }
    }
  }
}
