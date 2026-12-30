import type {StatementSync} from 'node:sqlite';
import {basename, format} from 'path';
import type {TileSource} from '../types.ts';
import {getImageFormat} from '../utils/imageFormat.ts';
import type Tile from '../utils/Tile.ts';
import DatabasePackager from './DatabasePackager.ts';

// The edge of a column, from its number at a level
function column2lon(column: number, zoom: number): number {
  return (column / 2 ** zoom) * 360 - 180;
}

// The lower edge of a row. The rows of this format are counted from the south
function row2lat(row: number, zoom: number): number {
  const y = Math.PI * ((2 * row) / 2 ** zoom - 1);
  return (Math.atan(Math.sinh(y)) * 180) / Math.PI;
}

export default class MBTilesPackager extends DatabasePackager {
  #metadataStatement!: StatementSync;

  #insertStatement!: StatementSync;

  #selectStatement!: StatementSync;

  constructor(fileName: string) {
    super(format({name: fileName, ext: '.mbtiles'}));
  }

  override init(source?: TileSource): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS tiles (tile_column integer, tile_row integer, zoom_level integer, tile_data blob, PRIMARY KEY (tile_column, tile_row, zoom_level));',
    );
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS IND on tiles (tile_column, tile_row, zoom_level);',
    );
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS metadata (name text, value text, PRIMARY KEY (name));',
    );
    this.#metadataStatement = this.db.prepare(
      'INSERT or REPLACE INTO metadata(name, value) VALUES($name, $value);',
    );
    this.#insertStatement = this.db.prepare(
      'INSERT or REPLACE INTO tiles (tile_column, tile_row, zoom_level, tile_data) VALUES ($tile_column, $tile_row, $zoom_level, $tile_data);',
    );
    this.#selectStatement = this.db.prepare(
      'SELECT COUNT(*) AS result FROM tiles WHERE tile_column = $tile_column AND tile_row = $tile_row and zoom_level = $zoom_level;',
    );
    const name = basename(this.fileName);
    this.setMetadata('name', name);
    this.setMetadata('type', 'baselayer');
    /*
     * A string, not `1`: node:sqlite binds a JS number as a double, and this
     * column's TEXT affinity then renders it `"1.0"` where the `sqlite3`
     * package — which bound integral numbers as integers — wrote `"1"`.
     */
    this.setMetadata('version', '1');
    this.setMetadata('description', name);
    this.setMetadata('attribution', source?.attribution);
    this.setMetadata('locale', 'en-US');
  }

  override hasTile({x, y, zoom}: Tile): boolean {
    if (this.newFile) {
      return false;
    }

    const $tile_row = (1 << zoom) - y - 1;
    const row = this.#selectStatement.get({
      $tile_column: x,
      $tile_row,
      $zoom_level: zoom,
    });
    return row?.result === 1;
  }

  override addTile({x, y, zoom}: Tile, $tile_data: Uint8Array): void {
    const $tile_row = (1 << zoom) - y - 1;
    this.batch.write(() => {
      this.#insertStatement.run({
        $tile_column: x,
        $tile_row,
        $zoom_level: zoom,
        $tile_data,
      });
    });
  }

  setMetadata($name: string, $value?: string): void {
    this.batch.write(() => {
      this.#metadataStatement.run({
        $name,
        // Null binds; undefined is rejected by the driver
        $value: $value ?? null,
      });
    });
  }

  /*
   * A source can mix formats, but there is room for only one here, so it is
   * that of the highest zoom level, which has the most tiles. The subquery
   * finds the tile by the index, without reading all the images.
   */
  #setFormat(): void {
    const row = this.db
      .prepare(
        'SELECT tile_data FROM tiles WHERE rowid = (SELECT rowid FROM tiles ORDER BY zoom_level DESC LIMIT 1);',
      )
      .get();
    if (row) {
      this.setMetadata('format', getImageFormat(row.tile_data as Uint8Array));
    }
  }

  /*
   * Where the map is and which levels it has. Without these, an app has to work
   * that out itself, or opens the map somewhere else. Read from the tiles, as
   * some of them may be missing or come from an earlier run.
   */
  #setExtent(): void {
    const zooms = this.db
      .prepare(
        'SELECT MIN(zoom_level) AS min, MAX(zoom_level) AS max FROM tiles;',
      )
      .get();
    // Null when there are no tiles
    if (typeof zooms?.min !== 'number' || typeof zooms.max !== 'number') {
      return;
    }

    const {min, max} = zooms;
    this.setMetadata('minzoom', String(min));
    this.setMetadata('maxzoom', String(max));

    // The highest level has the smallest area, which all the others cover too
    const {left, right, bottom, top} = this.db
      .prepare(
        `SELECT MIN(tile_column) AS left, MAX(tile_column) + 1 AS right,
                MIN(tile_row) AS bottom, MAX(tile_row) + 1 AS top
         FROM tiles WHERE zoom_level = ?;`,
      )
      .get(max) as Record<string, number>;
    this.setMetadata(
      'bounds',
      [
        column2lon(left, max),
        row2lat(bottom, max),
        column2lon(right, max),
        row2lat(top, max),
      ]
        .map((degrees) => degrees.toFixed(6))
        .join(','),
    );

    /*
     * The middle of the tile nearest to the middle of the area. The middle
     * itself can be a place without tiles, when the route goes around it.
     */
    const {column, row} = this.db
      .prepare(
        `SELECT tile_column + 0.5 AS column, tile_row + 0.5 AS row
         FROM tiles WHERE zoom_level = $zoom
         ORDER BY (tile_column + 0.5 - $x) * (tile_column + 0.5 - $x)
                + (tile_row + 0.5 - $y) * (tile_row + 0.5 - $y)
         LIMIT 1;`,
      )
      .get({
        $zoom: max,
        $x: (left + right) / 2,
        $y: (bottom + top) / 2,
      }) as Record<string, number>;
    this.setMetadata(
      'center',
      `${column2lon(column, max).toFixed(6)},${row2lat(row, max).toFixed(6)},${min}`,
    );
  }

  override close(
    routeAttribution?: string,
    tileAttribution?: string,
  ): Promise<string> {
    this.#setFormat();
    this.#setExtent();
    return this.closeDatabase('Orux', routeAttribution, tileAttribution);
  }
}
