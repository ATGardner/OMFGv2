import {gpx, kml, tcx} from '@tmcw/togeojson';

const END_OF_DIRECTORY = 0x06054b50;
const DEFLATED = 8;

/**
 * The first .kml file in a KMZ, which is a zip.
 *
 * @param {ArrayBuffer} buffer
 * @returns {Promise<string>}
 */
async function readKmlFromKmz(buffer) {
  const view = new DataView(buffer);
  // The end record comes last, and only a comment can follow it.
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== END_OF_DIRECTORY) {
    end -= 1;
  }

  if (end < 0) {
    throw new Error('it is not a KMZ file');
  }

  let entry = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    const nameLength = view.getUint16(entry + 28, true);
    const name = new TextDecoder().decode(
      new Uint8Array(buffer, entry + 46, nameLength),
    );
    if (/\.kml$/i.test(name)) {
      const size = view.getUint32(entry + 20, true);
      const header = view.getUint32(entry + 42, true);
      const start =
        header +
        30 +
        view.getUint16(header + 26, true) +
        view.getUint16(header + 28, true);
      const content = new Blob([new Uint8Array(buffer, start, size)]);
      return view.getUint16(entry + 10, true) === DEFLATED
        ? await new Response(
            content
              .stream()
              .pipeThrough(new DecompressionStream('deflate-raw')),
          ).text()
        : await content.text();
    }

    entry +=
      46 +
      nameLength +
      view.getUint16(entry + 30, true) +
      view.getUint16(entry + 32, true);
  }

  throw new Error('there is no .kml file inside');
}

function parseXml(text) {
  const xml = new DOMParser().parseFromString(text, 'text/xml');
  if (xml.getElementsByTagName('parsererror').length > 0) {
    throw new Error('it is damaged');
  }

  return xml;
}

function parseGeoJson(text) {
  const json = JSON.parse(text);
  if (!json?.type) {
    throw new Error('it is not GeoJSON');
  }

  return json;
}

/**
 * The shapes in a trail file, as GeoJSON. Only for showing them: the server
 * reads the file again, and decides if it can be used.
 *
 * @param {File} file
 */
export async function readTrail(file) {
  const extension = file.name.split('.').at(-1).toLowerCase();
  switch (extension) {
    case 'gpx':
      return gpx(parseXml(await file.text()));
    case 'kml':
      return kml(parseXml(await file.text()));
    case 'kmz':
      return kml(parseXml(await readKmlFromKmz(await file.arrayBuffer())));
    case 'tcx':
      return tcx(parseXml(await file.text()));
    case 'geojson':
    case 'json':
      return parseGeoJson(await file.text());
    default:
      throw new Error('use a GPX, KML, KMZ, TCX or GeoJSON file');
  }
}
