import type {SourceDescriptor} from '../types.ts';
import type Tile from '../utils/Tile.ts';
import Cache from './cache.ts';
import pngToJpeg from './pngToJpeg.ts';
import WMTSSource, {type Download} from './wmtsSource.ts';

export default class JPEGSource extends WMTSSource {
  readonly #jpegCache: Cache;

  constructor(sourceDescriptor: SourceDescriptor, freshMs?: number) {
    super(sourceDescriptor, freshMs);
    this.#jpegCache = Cache.open(`${this.Name}-jpeg`);
  }

  protected override get finalCache(): Cache {
    return this.#jpegCache;
  }

  updateJpegCache(
    tile: Tile,
    data: Uint8Array | undefined,
    lastCheck: string,
  ): void {
    if (data) {
      this.#jpegCache.addTile(tile, data, lastCheck);
    } else {
      this.#jpegCache.updateLastCheck(tile, lastCheck);
    }
  }

  override async getTileData(
    tile: Tile,
    download: Download,
  ): Promise<Uint8Array | undefined> {
    const data = await super.getTileData(tile, download);
    if (data) {
      const jpegData = await pngToJpeg(data, this.quality);
      this.updateJpegCache(tile, jpegData, new Date().toISOString());
      return jpegData;
    }

    return this.#jpegCache.getTile(tile)?.data;
  }

  override close(): void {
    super.close();
    this.#jpegCache.close();
  }
}
