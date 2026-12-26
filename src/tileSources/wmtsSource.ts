import moment from 'moment';
import type {SourceDescriptor} from '../types.ts';
import {buildTileUrl, type downloadTile} from '../utils/index.ts';
import type Tile from '../utils/Tile.ts';
import Cache, {type CachedTile} from './cache.ts';

/*
 * A tile checked within the last day is served from the cache untouched.
 */
export function getFresh(cached?: CachedTile): Uint8Array | undefined {
  return cached && moment().subtract(1, 'day').isBefore(cached.lastCheck)
    ? cached.data
    : undefined;
}

export type Download = (
  ...args: [address: string, label: string, etag?: string]
) => ReturnType<typeof downloadTile>;

/*
 * One tile server and its cache. Shared by all the jobs that use it, which
 * reach it through `TilesManager`.
 */
export default class WMTSSource {
  /*
   * Copied field by field rather than `Object.assign(this, sourceDescriptor)`,
   * which spreads whatever sources.json happens to hold onto an object no type
   * can describe. These are the ones anything reads.
   */
  readonly Name: string;

  readonly Address: string;

  readonly quality?: number;

  protected readonly cache: Cache;

  constructor(sourceDescriptor: SourceDescriptor) {
    this.Name = sourceDescriptor.Name;
    this.Address = sourceDescriptor.Address;
    this.quality = sourceDescriptor.quality;
    this.cache = new Cache(this.Name);
    this.cache.init();
  }

  /*
   * The tile from the cache, if it was checked within the last day.
   */
  findFresh(tile: Tile): Uint8Array | undefined {
    return getFresh(this.cache.getTile(tile));
  }

  updateCache(
    tile: Tile,
    data: Uint8Array | undefined,
    lastCheck: string | null,
    etag: string | null,
  ): void {
    if (data) {
      this.cache.addTile(tile, data, lastCheck, etag);
    } else {
      this.cache.updateLastCheck(tile, lastCheck);
    }
  }

  async getTileData(
    tile: Tile,
    download: Download,
  ): Promise<Uint8Array | undefined> {
    const cached = this.cache.getTile(tile);
    const fresh = getFresh(cached);
    if (fresh) {
      return fresh;
    }

    const {data: cachedData, etag} = cached ?? {};

    try {
      const address = buildTileUrl(this.Address, tile);
      const {
        data,
        lastCheck: newLastCheck,
        etag: newEtag,
      } = await download(address, `${this.Name} ${tile.toString()}`, etag);
      this.updateCache(tile, data, newLastCheck, newEtag);
      return data ?? cachedData;
    } catch (error) {
      if (cachedData) {
        return cachedData;
      }

      throw error;
    }
  }

  close(): void {
    this.cache.close();
  }
}
