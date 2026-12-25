import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';
import {ZipEntry, createZipArchiveSync} from 'node:zlib';
import {BadRequestError} from '../src/errors.ts';
import {type Upload, parseUpload} from '../src/upload.ts';

const line = {
  type: 'LineString',
  coordinates: [
    [35, 32],
    [35.1, 32.1],
  ],
};
const geoJson = JSON.stringify(line);
const tcx =
  '<TrainingCenterDatabase><Activities><Activity><Lap><Track>' +
  '<Trackpoint><Position><LatitudeDegrees>32</LatitudeDegrees><LongitudeDegrees>35</LongitudeDegrees></Position></Trackpoint>' +
  '<Trackpoint><Position><LatitudeDegrees>32.1</LatitudeDegrees><LongitudeDegrees>35.1</LongitudeDegrees></Position></Trackpoint>' +
  '</Track></Lap></Activity></Activities></TrainingCenterDatabase>';

async function upload(
  files: Record<string, string | Uint8Array<ArrayBuffer>>,
  fields: Record<string, string> = {},
): Promise<Upload> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.append(name, value);
  }

  for (const [name, content] of Object.entries(files)) {
    form.append('files', new File([content], name));
  }

  const request = new Response(form);
  return parseUpload(
    new Uint8Array(await request.arrayBuffer()),
    request.headers.get('Content-Type')!,
  );
}

describe('parseUpload', () => {
  for (const ext of ['gpx', 'kml', 'kmz']) {
    it(`reads a ${ext} file`, async () => {
      const file = new Uint8Array(readFileSync(`test/inputs/simple.${ext}`));
      const {route} = await upload({[`My Track.${ext.toUpperCase()}`]: file});
      assert.equal(route.name, 'My Track');
      assert.ok(route.geoJson.features.length > 0);
    });
  }

  it('reads TCX and GeoJSON files, and merges several', async () => {
    const {route} = await upload({'a.tcx': tcx, 'b.geojson': geoJson});
    assert.equal(route.name, 'a');
    assert.deepEqual(
      route.geoJson.features.map(({geometry}) => geometry),
      [line, line],
    );
  });

  it('keeps the shapes and nothing else', async () => {
    const feature = {
      type: 'Feature',
      properties: {name: 'home', time: '2026-01-01'},
      geometry: line,
    };
    const {route} = await upload({'a.json': JSON.stringify(feature)});
    assert.deepEqual(route.geoJson.features, [{...feature, properties: {}}]);
  });

  it('passes the other fields on', async () => {
    const {fields} = await upload({'a.json': geoJson}, {maxZoom: '12'});
    assert.deepEqual(fields, {maxZoom: '12'});
  });

  it('makes the file name safe', async () => {
    const names = {
      '../../etc/x.geojson': 'x',
      '..\\x.geojson': '_x',
      '.geojson.geojson': 'geojson',
      'v1.2.geojson': 'v1.2',
      [`${'ש'.repeat(200)}.geojson`]: 'ש'.repeat(50),
    };
    const uploads = await Promise.all(
      Object.keys(names).map((name) => upload({[name]: geoJson})),
    );
    assert.deepEqual(
      uploads.map(({route}) => route.name),
      Object.values(names),
    );
  });

  const rejected: Record<string, Record<string, string>> = {
    'no files': {},
    'too many files': Object.fromEntries(
      Array.from({length: 11}, (_, i) => [`${i}.json`, geoJson]),
    ),
    'an unknown type': {'a.fit': 'x'},
    'a broken XML file': {'a.gpx': '<gpx><trk'},
    'a file that is not a zip': {'a.kmz': 'x'},
    'a broken GeoJSON file': {'a.json': '{'},
    'JSON that is not GeoJSON': {'a.json': 'null'},
    'an empty route': {'a.gpx': '<gpx version="1.1"/>'},
    'coordinates that are not numbers': {
      'a.json': '{"type":"Point","coordinates":["a","b"]}',
    },
    'a point at the pole': {'a.json': '{"type":"Point","coordinates":[0,90]}'},
  };
  for (const [name, files] of Object.entries(rejected)) {
    it(`refuses ${name}`, async () => {
      await assert.rejects(upload(files), BadRequestError);
    });
  }

  it('refuses a request that is not multipart', async () => {
    await assert.rejects(
      parseUpload(new Uint8Array([1, 2, 3]), 'multipart/form-data'),
      BadRequestError,
    );
  });

  it('refuses a KMZ that unzips to far more than its size', async () => {
    const size = 101 * 1024 * 1024;
    const entry = await ZipEntry.create('doc.kml', new Uint8Array(size));
    const data = Buffer.concat([...createZipArchiveSync([entry])]);
    assert.ok(data.length < 1024 * 1024);
    await assert.rejects(
      upload({'a.kmz': new Uint8Array(data)}),
      /too large once unzipped/,
    );

    // The same, but it claims to unzip to a single byte
    const declared = Buffer.alloc(4);
    declared.writeUInt32LE(size);
    for (
      let at = data.indexOf(declared);
      at >= 0;
      at = data.indexOf(declared)
    ) {
      data.writeUInt32LE(1, at);
    }

    await assert.rejects(
      upload({'a.kmz': new Uint8Array(data)}),
      BadRequestError,
    );
  });

  it('refuses a KMZ without a KML file in it', async () => {
    const entry = await ZipEntry.create('doc.txt', new Uint8Array(1));
    const data = Buffer.concat([...createZipArchiveSync([entry])]);
    await assert.rejects(
      upload({'a.kmz': new Uint8Array(data)}),
      /no \.kml file inside/,
    );
  });
});
