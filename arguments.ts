import parser from 'yargs/yargs';
import type {DownloadRequest} from './src/DownloadManager.ts';
import {BadRequestError} from './src/errors.ts';
import type {UploadedRoute} from './src/routeSources/uploadSource.ts';

export const sourceTypes = ['MB', 'FS', 'WMTS'] as const;
export const outputTypes = ['MBTiles', 'BCNav', 'Both'] as const;

/*
 * `yargs/yargs.js` before, which yargs 18's `exports` map does not name — only
 * `.` and `./yargs` are exported, so the old specifier could not resolve at
 * all under a `"type": "module"` package.
 */
export function getParser(processArgs: string[] = [], needsRoute = true) {
  return parser(processArgs)
    .usage('Usage: $0 [options]')
    .example(
      'node $0 -i "input1.gpx" "input2.kml" -s OpenStreetMap',
      'Download tiles 10-15 along the coordinates from both input files, from OpenStreetMap default tile server',
    )
    .options({
      inputFiles: {
        alias: 'i',
        conflicts: 'r',
        describe: 'An array of input gpx/kml/kmz/tcx/geojson files',
        normalize: true,
        type: 'array' as const,
      },
      routeAttribution: {
        alias: 'ra',
        describe: 'The source of the input files',
        type: 'string' as const,
      },
      relationId: {
        alias: 'r',
        conflicts: 'i',
        describe: 'An OSM relation Id',
        type: 'number' as const,
      },
      sourceType: {
        alias: 'st',
        choices: sourceTypes,
        describe: 'Source type',
        default: 'WMTS' as const,
      },
      sourceFile: {
        alias: 'sf',
        describe: 'Source file',
        type: 'string' as const,
      },
      sourceName: {
        alias: 'sn',
        describe: 'Source tile server name',
        type: 'string' as const,
      },
      minZoom: {
        alias: 'min',
        default: 10,
        describe: 'Minimum required zoom',
        type: 'number' as const,
      },
      maxZoom: {
        alias: 'max',
        default: 15,
        describe: 'Maximum required zoom',
        type: 'number' as const,
      },
      outputFile: {
        alias: 'of',
        describe: 'Output file name',
        normalize: true,
        type: 'string' as const,
      },
      outputType: {
        alias: 'ot',
        choices: outputTypes,
        default: 'Both' as const,
      },
    })
    .help('h')
    .alias('h', 'help')
    .check(({inputFiles, relationId, minZoom, maxZoom}) => {
      if (needsRoute && inputFiles === undefined && relationId === undefined) {
        throw new Error('Either relationId or a route file is required');
      }

      if (
        relationId !== undefined &&
        !(Number.isInteger(relationId) && relationId > 0)
      ) {
        throw new Error('relationId must be a positive whole number');
      }

      if (!Number.isInteger(minZoom) || !Number.isInteger(maxZoom)) {
        throw new Error('minZoom and maxZoom must be whole numbers');
      }

      if (minZoom < 0) {
        throw new Error('minZoom must be >= 0');
      }

      if (minZoom > maxZoom) {
        throw new Error('minZoom must be <= maxZoom');
      }

      if (maxZoom > 20) {
        throw new Error('maxZoom must be <= 20');
      }

      return true;
    })
    .epilog('copyright 2017');
}

/*
 * `.argv` widens to `T | Promise<T>` because a parser with async middleware
 * resolves late; this one has none, but both callers await it anyway so the
 * type stays honest.
 */
export type ParsedArguments = Awaited<ReturnType<typeof getParser>['argv']>;

/*
 * An `array` option is typed `(string | number)[]` by yargs — it cannot know a
 * bare `1` on the command line was meant as a filename — so the narrowing to
 * the shape `DownloadManager` accepts happens here, in one place, rather than
 * being assumed at the call sites.
 */
export function toDownloadRequest(argv: ParsedArguments): DownloadRequest {
  return {
    inputFiles: argv.inputFiles?.map(String),
    routeAttribution: argv.routeAttribution,
    relationId: argv.relationId,
    sourceType: argv.sourceType,
    sourceName: argv.sourceName,
    sourceFile: argv.sourceFile,
    minZoom: argv.minZoom,
    maxZoom: argv.maxZoom,
    outputType: argv.outputType,
    outputFile: argv.outputFile,
  };
}

/*
 * A name rather than a path. Both separators are refused whatever the platform,
 * and a leading dot covers `.` and `..` as well as the dotfiles that the
 * download route would refuse to serve.
 */
function isPlainName(name: unknown): boolean {
  return typeof name === 'string' && /^[^./\\\0][^/\\\0]*$/.test(name);
}

/*
 * The HTTP counterpart of `toDownloadRequest`. The same options are safe from
 * the command line, where they run as whoever typed them, but a client of the
 * API must not get to choose which of the server's files are read or written.
 *
 * Checked after parsing, so that an alias (`of`, `output-file`) cannot slip an
 * option past. `extends` is the exception: yargs acts on it while parsing, by
 * loading the file or module it names.
 */
export async function parseHttpRequest(
  body: unknown,
  route?: UploadedRoute,
): Promise<DownloadRequest> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('The request body must be a JSON object');
  }

  if (Object.hasOwn(body, 'extends')) {
    throw new BadRequestError('extends is not supported over HTTP');
  }

  const argv = await getParser([], !route)
    .config(body as Record<string, unknown>)
    .exitProcess(false)
    // Instead of printing the CLI's usage to the server's log
    .fail((message, error) => {
      throw new BadRequestError(message || error.message);
    }).argv;
  const request = toDownloadRequest(argv);
  if (request.inputFiles) {
    throw new BadRequestError(
      'inputFiles is not supported over HTTP, upload the files or use relationId',
    );
  }

  if (route && request.relationId !== undefined) {
    throw new BadRequestError('Use either relationId or an upload, not both');
  }

  // The other source types read their tiles from a path on this machine.
  if (request.sourceType !== 'WMTS' || request.sourceFile) {
    throw new BadRequestError('Only WMTS sources are supported over HTTP');
  }

  if (
    typeof request.outputFile !== 'undefined' &&
    !isPlainName(request.outputFile)
  ) {
    throw new BadRequestError('outputFile must be a plain file name');
  }

  return {...request, route, ownFolder: true};
}
