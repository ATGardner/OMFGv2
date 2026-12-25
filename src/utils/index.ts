import crypto from 'crypto';
import {createWriteStream, existsSync, mkdirSync} from 'fs';
import {unlink} from 'fs/promises';
import {dirname, format, parse} from 'path';
import {PassThrough} from 'stream';
import {pipeline} from 'stream/promises';
import {setTimeout as setTimeoutAsync} from 'timers/promises';
import LatLon from 'geodesy/latlon-ellipsoidal-vincenty.js';
import type {Feature, FeatureCollection, Geometry, Position} from 'geojson';
import PQueue from 'p-queue';
import {ZipFile} from 'yazl';
import {
  observeTileBytes,
  observeTileDownload,
  observeTileRetry,
  trackTileQueue,
} from '../metrics.ts';
import {userAgent} from '../userAgent.ts';
import DownloadError from './DownloadError.ts';
import {getLogger} from './logging.ts';
import Tile from './Tile.ts';

/*
 * The geodesy package assigns `toRadians` and `toDegrees` straight onto
 * Number.prototype, which leaves them enumerable — so a `for…in` over any
 * number walks them.
 * @prometheus-io/client's Summary.observe(value) does exactly that (it
 * validates the bare value as if it were a labels object), and the default
 * event-loop-utilization metric calls it on a 100ms timer, throwing
 * `Added label "toRadians" is not included in initial labelset` at whatever
 * happens to be running. Keep the methods, just hide them from enumeration.
 */
for (const name of ['toRadians', 'toDegrees'] as const) {
  if (Object.hasOwn(Number.prototype, name)) {
    Object.defineProperty(Number.prototype, name, {enumerable: false});
  }
}

const logger = getLogger('utils/index.ts');
const queue = new PQueue({concurrency: 10});

/*
 * The queue is the app's only throttle on a tile server, so its depth is the
 * one number that says whether a slow job is us waiting on them or them
 * waiting on us. Registered here rather than in metrics.ts so the queue stays
 * private to this module.
 */
trackTileQueue(queue);

/*
 * Spelled out rather than `GeoJSON<Geometry | null>`, whose union includes a
 * bare `null` — that alone stops the `switch` below from discriminating on
 * `.type`. The nullable geometry is what the route sources actually produce:
 * `@tmcw/togeojson`'s `kml` is typed `FeatureCollection<Geometry | null>`,
 * since a KML Placemark need not have one.
 */
export type GeoJsonInput =
  Geometry | Feature<Geometry | null> | FeatureCollection<Geometry | null>;

/*
 * The line with points added, so that no two in a row are more than `maxGap`
 * metres apart.
 */
function* fillGaps(line: Position[], maxGap: number): Generator<Position> {
  for (const [i, [lon, lat]] of line.entries()) {
    if (i > 0) {
      const [prevLon, prevLat] = line[i - 1];
      const distance = new LatLon(prevLat, prevLon).distanceTo(
        new LatLon(lat, lon),
      );
      const steps = Math.ceil(distance / maxGap);
      // The short way round, for a line that crosses the 180th meridian
      const lonDiff = ((lon - prevLon + 540) % 360) - 180;
      for (let step = 1; step < steps; step += 1) {
        const part = step / steps;
        yield [
          ((prevLon + lonDiff * part + 540) % 360) - 180,
          prevLat + (lat - prevLat) * part,
        ];
      }
    }

    yield line[i];
  }
}

/*
 * Every point of the shapes. With a `maxGap`, in metres, lines also get points
 * in between where theirs are further apart than that. Separate lines and
 * standalone points are never joined to each other.
 */
export function* extractCoordinates(
  json: GeoJsonInput,
  maxGap = Infinity,
): Generator<Position> {
  switch (json.type) {
    case 'Point':
      yield json.coordinates;
      return;
    case 'MultiPoint':
      yield* json.coordinates;
      return;
    case 'LineString':
      yield* fillGaps(json.coordinates, maxGap);
      return;
    case 'MultiLineString':
    case 'Polygon':
      for (const c of json.coordinates) {
        yield* fillGaps(c, maxGap);
      }

      return;
    case 'MultiPolygon':
      for (const outer of json.coordinates) {
        for (const inner of outer) {
          yield* fillGaps(inner, maxGap);
        }
      }

      return;
    case 'GeometryCollection':
      for (const geometry of json.geometries) {
        yield* extractCoordinates(geometry, maxGap);
      }

      return;
    case 'Feature':
      /*
       * A Feature is allowed a null geometry, and `@tmcw/togeojson` emits one
       * for a KML Placemark with no Point/LineString. Recursing into it used
       * to read `.type` off null.
       */
      if (json.geometry) {
        yield* extractCoordinates(json.geometry, maxGap);
      }

      return;
    case 'FeatureCollection':
      for (const feature of json.features) {
        yield* extractCoordinates(feature, maxGap);
      }
    // No default
  }
}

export function generateId(...parts: (string | number)[]): string {
  const data = parts.join();
  return crypto.createHash('md5').update(data).digest('hex');
}

function long2tile(lon: number, zoom: number): number {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, zoom));
}

function lat2tile(lat: number, zoom: number): number {
  return Math.floor(
    ((1 -
      Math.log(
        Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180),
      ) /
        Math.PI) /
      2) *
      Math.pow(2, zoom),
  );
}

export function coordinates2Tile([lon, lat]: Position, zoom: number): Tile {
  const x = long2tile(lon, zoom);
  const y = lat2tile(lat, zoom);
  return new Tile(x, y, zoom);
}

export function* coordinates2Tiles(
  [lon, lat]: Position,
  zoom: number,
  buffer = 1000,
): Generator<Tile> {
  const center = new LatLon(lat, lon);
  const nw = center.destinationPoint(buffer, 315);
  const nwX = long2tile(nw.lon, zoom);
  const nwY = lat2tile(nw.lat, zoom);
  const se = center.destinationPoint(buffer, 135);
  const seX = long2tile(se.lon, zoom);
  const seY = lat2tile(se.lat, zoom);
  for (let x = nwX; x <= seX; x += 1) {
    for (let y = nwY; y <= seY; y += 1) {
      yield new Tile(x, y, zoom);
    }
  }
}

let counter = -1;

export function buildTileUrl(addressTemplate: string, tile: Tile): string {
  return addressTemplate
    .replace(/{x}/, `${tile.x}`)
    .replace(/{y}/, `${tile.y}`)
    .replace(/{zoom}|{z}/, `${tile.zoom}`)
    .replace(/\[(.*)]/, (_match, subDomains: string) => {
      counter = (counter + 1) % subDomains.length;
      return subDomains[counter];
    });
}

export interface DownloadResult {
  data?: Buffer;
  lastCheck: string | null;
  etag: string | null;
}

async function downloadTile(
  address: string,
  label: string,
  etag?: string,
): Promise<DownloadResult> {
  /*
   * The tile servers are somebody else's bandwidth, and the
   * OSM usage policy in particular asks for an agent it can identify and
   * contact. Sent on every tile, not just the first: a server that rate limits
   * anonymous traffic does it per request.
   */
  const headers: Record<string, string> = {'User-Agent': userAgent};
  if (etag) {
    headers['If-None-Match'] = etag;
  }

  const response = await fetch(address, {headers});
  const newEtag = response.headers.get('etag');
  const lastCheck = response.headers.get('date');
  if (response.status === 304) {
    logger.verbose(`etag matched, skipped getting data: ${label}`);
    return {lastCheck, etag: newEtag};
  }

  if (!response.ok) {
    throw new DownloadError(response.status, response.statusText);
  }

  /*
   * `response.buffer()` was node-fetch's; the global fetch this now uses is
   * spec-shaped, so the bytes come back as an ArrayBuffer. sqlite3 binds a
   * Buffer as a blob, hence the wrap rather than a bare Uint8Array.
   */
  const data = Buffer.from(await response.arrayBuffer());
  observeTileBytes(data.byteLength);
  return {data, lastCheck, etag: newEtag};
}

/*
 * A connection-level failure from the global fetch arrives as a bare
 * `TypeError: fetch failed` with the useful error hanging off `cause` — the
 * codes the retry below keys on are one level down from where node-fetch put
 * them.
 */
function getErrorCode(error: unknown): string | number | undefined {
  if (error instanceof DownloadError) {
    return error.code;
  }

  if (error instanceof Error) {
    const {code} = error as {code?: string | number};
    if (code !== undefined) {
      return code;
    }

    return getErrorCode(error.cause);
  }

  return undefined;
}

/*
 * `label` is what the tile is called in the log. The address stays out of it,
 * because it can have an API key in it.
 */
export async function addDownload(
  address: string,
  label: string,
  etag?: string,
  retry = 0,
): Promise<DownloadResult> {
  try {
    /*
     * Timed inside the queue task, not around it: a tile can sit behind nine
     * others for a while, and a histogram that included that wait would say
     * more about our concurrency limit than about the tile server.
     */
    return await queue.add(() =>
      observeTileDownload(() => downloadTile(address, label, etag)),
    );
  } catch (error) {
    const code = getErrorCode(error);
    const shouldRetry =
      !etag &&
      (code === 'ECONNRESET' ||
        code === 'ECONNREFUSED' ||
        code === 'ETIMEDOUT' ||
        code === 503);
    if (shouldRetry && retry < 15) {
      observeTileRetry();
      const timeout = 1000 * Math.min(2 ** retry, 60);
      await setTimeoutAsync(timeout);
      logger.warn(
        `Retrying ${label}, after waiting ${timeout}ms, ${retry} attempt`,
      );
      return addDownload(address, label, etag, retry + 1);
    }

    logger.error(`Failed downloading ${label}, code: ${code}`, error);
    throw error;
  }
}

/*
 * Answers "did this file already exist", creating its directory on the way if
 * it did not. The packagers read the result as "is this a brand new file", and
 * skip their `hasTile` lookups entirely when it is.
 */
export function ensurePath(fileName: string): boolean {
  const path = dirname(fileName);
  if (existsSync(path)) {
    return existsSync(fileName);
  }

  mkdirSync(path, {recursive: true});
  return false;
}

/*
 * Streamed from disk to disk, because a map can be larger than the memory of
 * the server, and several can be zipped at once. The compression runs outside
 * the main thread, so the API keeps answering in the meantime.
 */
export async function zip(
  fileName: string,
  copyright: string,
  type: string,
): Promise<string> {
  const {dir, base, name} = parse(fileName);
  const zipFileName = format({dir, name: `${name} - ${type}`, ext: '.zip'});
  const archive = new ZipFile();
  const output = new PassThrough();
  // A file that cannot be read is reported here, and not on the stream.
  archive.on('error', (error: Error) => output.destroy(error));
  archive.outputStream.pipe(output);
  archive.addFile(fileName, base, {compressionLevel: 9});
  archive.addBuffer(Buffer.from(copyright), 'copyright.txt');
  archive.end({
    forceZip64Format: false,
    // As bytes, because a string may only have characters from code page 437.
    comment: Buffer.from(copyright) as unknown as string,
  });
  await pipeline(output, createWriteStream(zipFileName));
  await unlink(fileName);
  return zipFileName;
}
