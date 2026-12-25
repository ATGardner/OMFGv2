import {extname} from 'path';
import {gpx, kml, tcx} from '@tmcw/togeojson';
import {DOMParser} from '@xmldom/xmldom';
import type {FeatureCollection, Geometry} from 'geojson';
import JSZip from 'jszip';
import {BadRequestError} from '../errors.ts';
import {type GeoJsonInput, extractCoordinates} from '../utils/index.ts';

export type Route = FeatureCollection<Geometry | null>;

/*
 * A zip can hold a thousand times its own size, so a limit on the upload does
 * not limit this.
 */
const MAX_UNZIPPED_BYTES = 100 * 1024 * 1024;

/*
 * Where the square world map of every tile server ends. Closer to the poles
 * there are no tiles, and at a pole itself their number is infinite.
 */
const MAX_LATITUDE = 85.05;

/*
 * The content type is explicit because xmldom 0.9 wants it — the one-argument
 * call logs a deprecation warning and guesses.
 */
function parseXml(text: string) {
  return new DOMParser().parseFromString(text, 'text/xml');
}

async function readKmlFromKmz(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data);
  const [entry] = zip.file(/\.kml$/i);
  if (!entry) {
    throw new Error('there is no .kml file inside');
  }

  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = entry.nodeStream();
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_UNZIPPED_BYTES) {
        stream.pause();
        reject(new Error('it is too large once unzipped'));
        return;
      }

      chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(new TextDecoder().decode(Buffer.concat(chunks)));
    });
  });
}

function toFeatureCollection(json: GeoJsonInput): Route {
  switch (json.type) {
    case 'FeatureCollection':
      return json;
    case 'Feature':
      return {type: 'FeatureCollection', features: [json]};
    default:
      return {
        type: 'FeatureCollection',
        features: [{type: 'Feature', properties: {}, geometry: json}],
      };
  }
}

async function parse(ext: string, data: Uint8Array): Promise<Route> {
  const text = () => new TextDecoder().decode(data);
  switch (ext) {
    case '.gpx':
      return gpx(parseXml(text()));
    case '.kml':
      return kml(parseXml(text()));
    case '.kmz':
      return kml(parseXml(await readKmlFromKmz(data)));
    case '.tcx':
      return tcx(parseXml(text()));
    case '.geojson':
    case '.json':
      return toFeatureCollection(JSON.parse(text()) as GeoJsonInput);
    default:
      throw new Error('use a GPX, KML, KMZ, TCX or GeoJSON file');
  }
}

/*
 * Walks every coordinate, because a GeoJSON file can hold anything at all and
 * a job should not find that out halfway.
 */
function checkCoordinates(route: Route): void {
  let count = 0;
  for (const [lon, lat] of extractCoordinates(route)) {
    count += 1;
    if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= MAX_LATITUDE)) {
      throw new Error(`it has an invalid location: ${lat}, ${lon}`);
    }
  }

  if (count === 0) {
    throw new Error('it has no coordinates');
  }
}

/*
 * The shapes in a route file. Its name is only used for the extension.
 */
export async function parseRoute(
  fileName: string,
  data: Uint8Array,
): Promise<Route> {
  try {
    const route = await parse(extname(fileName).toLowerCase(), data);
    checkCoordinates(route);
    return route;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BadRequestError(`Could not read "${fileName}": ${reason}`);
  }
}
