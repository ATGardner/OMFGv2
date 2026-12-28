import {readFileSync} from 'node:fs';
import type {SourceDescriptor} from '../types.ts';
import {buildTileUrl} from '../utils/index.ts';
import {getLogger} from '../utils/logging.ts';
import Tile from '../utils/Tile.ts';

const logger = getLogger('sources');

type Environment = Record<string, string | undefined>;

function isZoom(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

/*
 * What is wrong with one entry of the list, or undefined if nothing is. The
 * address is only ever quoted as it is written in the list, so that a key
 * cannot end up in the log.
 */
function findProblem(source: Partial<SourceDescriptor>): string | undefined {
  const {Name, Address, attribution, minZoom, maxZoom} = source;
  // Also part of the address of its tiles
  if (typeof Name !== 'string' || !/^[^./\\\0][^/\\\0]*$/.test(Name)) {
    return 'Name must be a plain name, without slashes or a dot in front';
  }

  if (typeof Address !== 'string' || !/^https?:\/\//.test(Address)) {
    return 'Address must start with http:// or https://';
  }

  if (
    !/{x}/.test(Address) ||
    !/{y}/.test(Address) ||
    !/{z(oom)?}/.test(Address)
  ) {
    return 'Address must contain {x}, {y} and {z}';
  }

  if (typeof attribution !== 'string') {
    return 'attribution must be a text';
  }

  if (!isZoom(minZoom) || !isZoom(maxZoom) || minZoom > maxZoom) {
    return 'minZoom and maxZoom must be whole numbers, the lower one first';
  }

  return undefined;
}

/*
 * Replaces each ${NAME} in the address with an environment variable, which is
 * how an API key stays out of the list. A source whose key is missing is
 * disabled rather than fatal, because the others can do without it.
 */
function fillAddress(
  source: SourceDescriptor,
  env: Environment,
): SourceDescriptor {
  if (source.disabled) {
    return source;
  }

  const missing = new Set<string>();
  const Address = source.Address.replace(
    /\$\{(\w+)}/g,
    (_match, name: string) => {
      // A key that was put in a file first often ends with a new line.
      const value = env[name]?.trim();
      if (!value) {
        missing.add(name);
      }

      return value ?? '';
    },
  );
  if (missing.size > 0) {
    logger.warn(
      `Tile source "${source.Name}" is disabled, because ${[...missing].join(', ')} is not set`,
    );
    return {...source, disabled: true};
  }

  // Checked here because fetch would quote the whole address in its error.
  if (!URL.canParse(buildTileUrl(Address, new Tile(0, 0, 0)))) {
    throw new Error(`Tile source "${source.Name}": Address is not a valid URL`);
  }

  return {...source, Address};
}

export function parseSources(
  json: string,
  env: Environment = {},
): SourceDescriptor[] {
  // The built-in file starts with a byte order mark.
  const list = JSON.parse(json.replace(/^\uFEFF/, '')) as unknown;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('The list of tile sources must be an array with entries');
  }

  const names = new Set<string>();
  return list.map((entry: unknown, index) => {
    const source = (entry ?? {}) as SourceDescriptor;
    const problem = findProblem(source);
    if (problem) {
      throw new Error(`Tile source ${index + 1}: ${problem}`);
    }

    if (names.has(source.Name)) {
      throw new Error(`Tile source "${source.Name}" is in the list twice`);
    }

    names.add(source.Name);
    return fillAddress(source, env);
  });
}

/*
 * The list named by SOURCES_FILE replaces the built-in one completely.
 */
export function loadSources(
  env: Environment = process.env,
): SourceDescriptor[] {
  const file = env.SOURCES_FILE;
  try {
    return parseSources(
      readFileSync(file || new URL('sources.json', import.meta.url), 'utf8'),
      env,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not load the tile sources: ${reason}`, {
      cause: error,
    });
  }
}
