import {basename, extname} from 'path';
import {BadRequestError} from './errors.ts';
import {type Route, parseRoute} from './routeSources/parseRoute.ts';
import type {UploadedRoute} from './routeSources/uploadSource.ts';

const MAX_FILES = 10;

/*
 * File systems allow 255 bytes, and the output's name adds the tile source,
 * the zoom levels and an extension to this one.
 */
const MAX_NAME_BYTES = 100;

function toSafeName(fileName: string): string {
  const name = basename(fileName, extname(fileName))
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\\u0000-\u001f\u007f]/g, '_')
    .replace(/^[.\s]+/, '');
  // Streaming mode leaves out a character that the cut would split.
  const bytes = new TextEncoder().encode(name).subarray(0, MAX_NAME_BYTES);
  return new TextDecoder().decode(bytes, {stream: true}).trim() || 'route';
}

/*
 * Only the shapes are used, and this gets stored for as long as the job runs,
 * so times, heart rates and descriptions are dropped.
 */
function mergeShapes(routes: Route[]): Route {
  return {
    type: 'FeatureCollection',
    features: routes
      .flatMap(({features}) => features)
      .map(({geometry}) => ({type: 'Feature', properties: {}, geometry})),
  };
}

export interface Upload {
  // The options, all of them still strings
  fields: Record<string, unknown>;
  route: UploadedRoute;
}

async function readForm(
  body: Uint8Array<ArrayBuffer>,
  contentType: string,
): Promise<FormData> {
  try {
    const headers = {'Content-Type': contentType};
    return await new Response(body, {headers}).formData();
  } catch {
    throw new BadRequestError('The request is not valid multipart/form-data');
  }
}

/*
 * Reads a multipart request that is already in memory, which is what limits
 * its size. Node's own parser is enough for that.
 */
export async function parseUpload(
  body: Uint8Array<ArrayBuffer>,
  contentType: string,
): Promise<Upload> {
  const form = await readForm(body, contentType);
  const files: File[] = [];
  const fields: Record<string, unknown> = {};
  for (const [name, value] of form) {
    if (typeof value === 'string') {
      fields[name] = value;
    } else {
      files.push(value);
    }
  }

  if (files.length === 0) {
    throw new BadRequestError('The upload has no route file');
  }

  if (files.length > MAX_FILES) {
    throw new BadRequestError(`Upload at most ${MAX_FILES} files`);
  }

  const routes = await Promise.all(
    files.map(async (file) =>
      parseRoute(file.name, new Uint8Array(await file.arrayBuffer())),
    ),
  );
  return {
    fields,
    route: {name: toSafeName(files[0].name), geoJson: mergeShapes(routes)},
  };
}
