import {BadRequestError} from '../errors.ts';
import type {SourceDescriptor, TileSource} from '../types.ts';
import FSSource from './fsSource.ts';
import MBSource from './mbSource.ts';
import {loadSources} from './sources.ts';
import type TilesManager from './tilesManager.ts';

// Loaded at startup, so that a list with a mistake in it stops the server.
const sources = loadSources();

export function findSource(
  descriptors: SourceDescriptor[],
  name: string,
): SourceDescriptor {
  const descriptor = descriptors.find(({Name}) => Name === name);
  if (!descriptor) {
    throw new BadRequestError(`Could not find WMTS source "${name}"`);
  }

  if (descriptor.disabled) {
    throw new BadRequestError(`WMTS source "${name}" is disabled`);
  }

  return descriptor;
}

/*
 * The part of the list that a client may see. The addresses are left out,
 * because they can have an API key in them.
 */
export interface SourceSummary {
  name: string;
  minZoom: number;
  maxZoom: number;
  attribution: string;
}

export function listSources(descriptors = sources): SourceSummary[] {
  return descriptors
    .filter(({disabled}) => !disabled)
    .map(({Name, minZoom, maxZoom, attribution}) => ({
      name: Name,
      minZoom,
      maxZoom,
      attribution,
    }));
}

/*
 * The source that a map in the browser gets its tiles from.
 */
export function getPreviewSource(name: string, zoom: number): SourceDescriptor {
  const descriptor = findSource(sources, name);
  checkZoom(descriptor, zoom, zoom);
  return descriptor;
}

/*
 * Without this, the levels that the source does not have would only show up as
 * tiles missing from the map.
 */
export function checkZoom(
  {Name, minZoom, maxZoom}: SourceDescriptor,
  requestedMin: number,
  requestedMax: number,
): void {
  if (requestedMin < minZoom || requestedMax > maxZoom) {
    throw new BadRequestError(
      `WMTS source "${Name}" only has zoom levels ${minZoom} to ${maxZoom}`,
    );
  }
}

export function getTileSource(
  sourceType: string,
  source: string,
  minZoom: number,
  maxZoom: number,
  tilesManager: TilesManager,
): TileSource | undefined {
  switch (sourceType) {
    case 'MB':
      return new MBSource(source);
    case 'FS':
      return new FSSource(source);
    case 'WMTS': {
      const sourceDescriptor = findSource(sources, source);
      checkZoom(sourceDescriptor, minZoom, maxZoom);
      return tilesManager.getSource(sourceDescriptor);
    }

    default:
      return undefined;
  }
}
