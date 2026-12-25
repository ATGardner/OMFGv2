import {setTimeout} from 'timers/promises';
import {observeTileRetry, trackTileQueue} from '../metrics.ts';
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

  #downloading = 0;

  #paused = false;

  constructor() {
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
      close: () => {
        this.#giveBack(Name, shared!);
      },
    };
  }

  #acquire(descriptor: SourceDescriptor): OpenSource {
    let shared = this.#open.get(descriptor.Name);
    if (!shared) {
      const source = descriptor.compress
        ? new JPEGSource(descriptor)
        : new WMTSSource(descriptor);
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
   * another job may have downloaded it by then.
   */
  #getTileData(
    shared: OpenSource,
    line: Line,
    tile: Tile,
  ): Promise<Uint8Array | undefined> {
    const {source, downloads} = shared;
    const key = tile.toString();
    const {promise, resolve, reject} = Promise.withResolvers<
      Uint8Array | undefined
    >();
    const findTile = (): boolean => {
      const found = source.findFresh(tile) ?? downloads.get(key);
      if (found) {
        resolve(found);
      }

      return Boolean(found);
    };

    if (findTile()) {
      return promise;
    }

    line.add(() => {
      try {
        if (findTile()) {
          return false;
        }
      } catch (error) {
        reject(error);
        return false;
      }

      const download = source
        .getTileData(tile, (...args) => this.#download(line, ...args))
        .finally(() => {
          downloads.delete(key);
          this.#release();
        });
      downloads.set(key, download);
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
    line: Line,
    ...[address, label, etag]: Parameters<Download>
  ): ReturnType<Download> {
    for (let retry = 0; ; retry += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        return await downloadTile(address, label, etag);
      } catch (error) {
        const code = getErrorCode(error);
        const canRetry =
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
        // eslint-disable-next-line no-await-in-loop
        await this.#waitForRetry(line, timeout);
      }
    }
  }

  async #waitForRetry(line: Line, timeout: number): Promise<void> {
    observeTileRetry();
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
