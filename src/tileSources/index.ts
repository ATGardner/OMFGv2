import {BadRequestError} from '../errors.ts';
import type {SourceDescriptor, TileSource} from '../types.ts';
import FSSource from './fsSource.ts';
import JPEGSource from './jpegSource.ts';
import MBSource from './mbSource.ts';
import {loadSources} from './sources.ts';
import WMTSSource from './wmtsSource.ts';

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

export function getTileSource(
  sourceType: string,
  source: string,
): TileSource | undefined {
  switch (sourceType) {
    case 'MB':
      return new MBSource(source);
    case 'FS':
      return new FSSource(source);
    case 'WMTS': {
      const sourceDescriptor = findSource(sources, source);
      return sourceDescriptor.compress
        ? new JPEGSource(sourceDescriptor)
        : new WMTSSource(sourceDescriptor);
    }

    default:
      return undefined;
  }
}
