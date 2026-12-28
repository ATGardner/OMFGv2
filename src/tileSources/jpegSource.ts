import type Tile from '../utils/Tile.ts';
import pngToJpeg from './pngToJpeg.ts';
import WMTSSource, {type Download} from './wmtsSource.ts';

export default class JPEGSource extends WMTSSource {
  protected override get finalName(): string {
    return `${this.Name}-jpeg`;
  }

  updateJpegCache(
    tile: Tile,
    data: Uint8Array | undefined,
    lastCheck: string,
  ): void {
    if (data) {
      this.cache.addTile(this.finalName, tile, data, lastCheck);
    } else {
      this.cache.updateLastCheck(this.finalName, tile, lastCheck);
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

    return this.cache.getTile(this.finalName, tile)?.data;
  }
}
