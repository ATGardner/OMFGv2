import {observeCacheRequest} from '../metrics.ts';
import type {SourceDescriptor} from '../types.ts';
import {buildTileUrl, type downloadTile} from '../utils/index.ts';
import type Tile from '../utils/Tile.ts';
import Cache, {type CachedTile} from './cache.ts';

export const DEFAULT_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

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

  readonly #freshMs: number;

  constructor(sourceDescriptor: SourceDescriptor, freshMs = DEFAULT_FRESH_MS) {
    this.Name = sourceDescriptor.Name;
    this.Address = sourceDescriptor.Address;
    this.quality = sourceDescriptor.quality;
    this.#freshMs = freshMs;
    this.cache = Cache.open(this.Name);
  }

  // The cache of the tiles as the jobs get them
  protected get finalCache(): Cache {
    return this.cache;
  }

  /*
   * The tile from the cache, unless it is time to ask the source again.
   */
  findFresh(tile: Tile): Uint8Array | undefined {
    return this.#getFresh(this.finalCache.useTile(tile));
  }

  // Only looks, which does not count as a use of the tile
  hasFresh(tile: Tile): boolean {
    return Boolean(this.#getFresh(this.finalCache.getTile(tile)));
  }

  #getFresh(cached?: CachedTile): Uint8Array | undefined {
    return cached && Date.now() - cached.lastCheck.getTime() < this.#freshMs
      ? cached.data
      : undefined;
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
    const cached = this.cache.useTile(tile);
    const fresh = this.#getFresh(cached);
    if (fresh) {
      observeCacheRequest(this.Name, 'hit');
      return fresh;
    }

    observeCacheRequest(this.Name, cached ? 'stale' : 'miss');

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
