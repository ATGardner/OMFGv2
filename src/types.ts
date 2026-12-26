import type {FeatureCollection, Geometry} from 'geojson';
import type Tile from './utils/Tile.ts';

/*
 * The three roles a download is assembled from. They lived only as an implicit
 * contract before — `DownloadJob` calls these methods on whatever the three
 * `get*` factories hand back, and nothing said so. Written down here, adding a
 * source or a packager is checked against the job that will drive it.
 */

export interface RouteSource {
  readonly id: string;

  /*
   * Optional because a local file has no canonical attribution unless the
   * caller passes `--routeAttribution`; an OSM relation always has one.
   */
  readonly routeAttribution?: string;

  /*
   * Nullable geometry: `@tmcw/togeojson` maps a KML Placemark with no shape to
   * a feature with `geometry: null`, and `extractCoordinates` skips those.
   */
  getGeoJson(): Promise<FeatureCollection<Geometry | null>>;
}

export interface TileSource {
  readonly id: string;

  /*
   * Comes from the list of sources and so only exists on the WMTS sources.
   * `MBTilesPackager` writes it into its metadata table.
   */
  readonly attribution?: string;

  init(): void | Promise<void>;

  getTileData(
    tile: Tile,
  ): Uint8Array | undefined | Promise<Uint8Array | undefined>;

  /*
   * Roughly how many milliseconds a new job would take to get these tiles.
   * Only the sources that download have something to go by.
   */
  estimate?(tiles: Tile[]): number;

  close?(): void | Promise<void>;
}

export interface Packager {
  /*
   * One name per file written — an array only for `MultiPackager`, which
   * fronts several.
   */
  readonly fileName: string | string[];

  /*
   * Synchronous, all three: node:sqlite has no asynchronous API, so a promise
   * here would only wrap an already-finished write.
   */
  init(source: TileSource): void;

  hasTile(tile: Tile): boolean;

  addTile(tile: Tile, data: Uint8Array): void;

  /*
   * The exception, because `zip` really is asynchronous. Resolves to the file
   * written, or to one name per packager for `MultiPackager`.
   */
  close(
    routeAttribution?: string,
    tileAttribution?: string,
  ): Promise<string | string[]>;
}

/*
 * How complete a finished map is.
 */
export interface TileCounts {
  total: number;
  failed: number;
}

/*
 * One entry of src/tileSources/sources.json, or of the file that replaces it.
 * `compress` selects `JPEGSource` over a plain `WMTSSource`; `quality` is the
 * JPEG quality that source is re-encoded at, defaulting to 50 when the entry
 * omits it. A `disabled` source stays in the file but cannot be used.
 */
export interface SourceDescriptor {
  Name: string;
  Address: string;
  minZoom: number;
  maxZoom: number;
  attribution: string;
  compress?: boolean;
  quality?: number;
  disabled?: boolean;
}
