import {setImmediate} from 'timers/promises';
import type {FeatureCollection, Geometry, Position} from 'geojson';
import {BadRequestError} from './errors.ts';
import {observeJobTiles, observeTileProcessed} from './metrics.ts';
import type {Packager, RouteSource, TileCounts, TileSource} from './types.ts';
import {coordinates2Tiles, extractCoordinates} from './utils/index.ts';
import {getLogger} from './utils/logging.ts';
import type Tile from './utils/Tile.ts';

const logger = getLogger('downloadJob');

/*
 * Metres. Tiles are collected in a square around each point, whose corners are
 * BUFFER away. Points a third of that apart give squares that overlap enough
 * to cover the line in any direction.
 */
const BUFFER = 3000;
const MAX_GAP = BUFFER / 3;

/*
 * About 100 metres. A second point that close adds next to nothing to a square
 * of BUFFER, while at zoom 20 every point costs a walk over 17,000 tiles.
 */
function* thinOut(coordinates: Iterable<Position>): Generator<Position> {
  const cells = new Set<string>();
  for (const [lon, lat] of coordinates) {
    const cell = `${Math.round(lon * 1000)},${Math.round(lat * 1000)}`;
    if (!cells.has(cell)) {
      cells.add(cell);
      yield [lon, lat];
    }
  }
}

const MAX_BUSY_MS = 50;

/*
 * To call between steps of a long loop. Pauses it now and then, because the
 * server has to keep answering in the meantime.
 */
function createPacer(): () => Promise<void> | undefined {
  let lastPause = performance.now();
  return () => {
    if (performance.now() - lastPause <= MAX_BUSY_MS) {
      return undefined;
    }

    return setImmediate().then(() => {
      lastPause = performance.now();
    });
  };
}

/*
 * Stops at the first tile over the limit, so that a route around the world is
 * refused without its millions of tiles ever being in memory.
 */
export async function collectTiles(
  json: FeatureCollection<Geometry | null>,
  minZoom: number,
  maxZoom: number,
  maxTiles = Infinity,
): Promise<Tile[]> {
  const tiles: Tile[] = [];
  const tileIds = new Set<string>();
  const pace = createPacer();
  for (const coordinate of thinOut(extractCoordinates(json, MAX_GAP))) {
    // eslint-disable-next-line no-await-in-loop
    await pace();

    for (let tile of coordinates2Tiles(coordinate, maxZoom, BUFFER)) {
      let tileId = tile.toString();
      while (!tileIds.has(tileId) && tile.zoom >= minZoom) {
        if (tiles.length >= maxTiles) {
          throw new BadRequestError(
            `The map needs more than ${maxTiles} tiles, use a shorter route or a lower maxZoom`,
          );
        }

        tileIds.add(tileId);
        tiles.push(tile);
        tile = tile.parentTile;
        tileId = tile.toString();
      }
    }
  }

  return tiles;
}

export interface JobOutcome {
  files: string | string[];
  tiles: TileCounts;
}

class Counters {
  readonly #total: number;

  #done = 0;

  #failed = 0;

  readonly #t0 = new Date().getTime();

  constructor(total: number) {
    this.#total = total;
  }

  get completed(): number {
    return this.#done + this.#failed;
  }

  get failed(): number {
    return this.#failed;
  }

  get percent(): number {
    return Math.floor((100 * this.completed) / this.#total);
  }

  /*
   * Milliseconds still to go, extrapolated from the rate so far.
   */
  get estimate(): number {
    const t1 = new Date().getTime();
    const ty = t1 - this.#t0;
    const msPerCount = ty / this.completed;
    const remaining = this.#total - this.completed;
    return msPerCount * remaining;
  }

  incrementDone(): void {
    this.#done += 1;
  }

  incrementFailed(): void {
    this.#failed += 1;
  }

  toString(): string {
    return `Done ${this.percent}% ${this.#done}/${this.#total} [${this.#failed} failed]`;
  }
}

export default class DownloadJob {
  readonly #routeSource: RouteSource;

  readonly #tileSource: TileSource;

  readonly #packager: Packager;

  readonly #minZoom: number;

  readonly #maxZoom: number;

  readonly #maxTiles: number;

  #counters?: Counters;

  constructor(
    routeSource: RouteSource,
    tileSource: TileSource,
    packager: Packager,
    minZoom: number,
    maxZoom: number,
    maxTiles = Infinity,
  ) {
    this.#routeSource = routeSource;
    this.#tileSource = tileSource;
    this.#packager = packager;
    this.#minZoom = minZoom;
    this.#maxZoom = maxZoom;
    this.#maxTiles = maxTiles;
  }

  /*
   * Milliseconds still to go, once there are finished tiles to judge it by.
   */
  get estimate(): number | null {
    return this.#counters?.completed ? this.#counters.estimate : null;
  }

  /*
   * Throws rather than packaging a map with no tiles in it. One that is only
   * missing some is still worth having, so that is reported instead.
   */
  async start(): Promise<JobOutcome> {
    const geoJson = await this.#routeSource.getGeoJson();
    const tileDefinitions = await collectTiles(
      geoJson,
      this.#minZoom,
      this.#maxZoom,
      this.#maxTiles,
    );
    const total = tileDefinitions.length;
    if (total === 0) {
      throw new Error('The route has no coordinates');
    }

    const counters = new Counters(total);
    this.#counters = counters;
    observeJobTiles(total);
    logger.verbose(`Downloading ${total} tiles`);
    await this.#tileSource.init();
    const lastError = await this.#getTiles(tileDefinitions, counters).finally(
      () => this.#closeTileSource(),
    );

    const {failed} = counters;
    if (failed === total) {
      const reason = lastError ? `: ${lastError}` : '';
      throw new Error(`None of the ${total} tiles could be fetched${reason}`);
    }

    if (failed > 0) {
      logger.warn(`${failed} of ${total} tiles are missing from the map`);
    }

    const files = await this.#packager.close(
      this.#routeSource.routeAttribution,
      this.#tileSource.attribution,
    );
    return {files, tiles: {total, failed}};
  }

  /*
   * Returns the reason for the last failure, if there was one.
   */
  async #getTiles(
    tileDefinitions: Tile[],
    counters: Counters,
  ): Promise<string> {
    let percent = 0;
    let lastError = '';
    this.#packager.init(this.#tileSource);
    const getTile = async (td: Tile): Promise<void> => {
      try {
        if (this.#packager.hasTile(td)) {
          observeTileProcessed('packaged');
          counters.incrementDone();
          return;
        }

        const data = await this.#tileSource.getTileData(td);
        if (data) {
          this.#packager.addTile(td, data);
          /*
           * `fetched` covers both a real download and a tile the source
           * served out of its own SQLite cache — from here the two are
           * one call. The split is recoverable anyway: only a download
           * observes `omfg_tile_download_duration_seconds`, so the two
           * counts side by side give the cache hit rate.
           */
          observeTileProcessed('fetched');
          counters.incrementDone();
        } else {
          observeTileProcessed('failed');
          counters.incrementFailed();
        }
      } catch (error) {
        /*
         * The reason goes in the message rather than beside it: a trailing
         * string argument is not metadata winston knows what to do with,
         * and it dropped it — so this line read `Failed getting tile
         * 5/12/9` and never said why. An Error passed here instead is
         * unpacked into a `stack` field by the logger's `errors` format.
         */
        lastError = error instanceof Error ? error.message : String(error);
        logger.error(`Failed getting tile ${td.toString()}: ${lastError}`);
        observeTileProcessed('failed');
        counters.incrementFailed();
      } finally {
        const newPercent = counters.percent;
        if (newPercent > percent) {
          percent = newPercent;
          logger.verbose(counters.toString());
        }
      }
    };

    /*
     * The pauses also let the tiles that were in the cache be packaged, so that
     * they are not all in memory together.
     */
    const pace = createPacer();
    const promises: Promise<void>[] = [];
    for (const td of tileDefinitions) {
      // eslint-disable-next-line no-await-in-loop
      await pace();
      promises.push(getTile(td));
    }

    await Promise.all(promises);
    return lastError;
  }

  /*
   * The last partial batch of cache entries may only be committed here, so
   * skipping it would silently re-download those tiles next run.
   *
   * Logged rather than thrown: the cache is an optimisation, and a job whose
   * tiles all downloaded should still produce its output.
   */
  async #closeTileSource(): Promise<void> {
    try {
      await this.#tileSource.close?.();
    } catch (error) {
      logger.warn('Failed closing the tile source cache', error);
    }
  }
}
