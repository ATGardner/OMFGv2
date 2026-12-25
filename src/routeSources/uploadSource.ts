import type {RouteSource} from '../types.ts';
import {generateId} from '../utils/index.ts';
import type {Route} from './parseRoute.ts';

export interface UploadedRoute {
  // Of the first file, without its extension and safe to name a file after
  name: string;
  geoJson: Route;
}

export default class UploadSource implements RouteSource {
  readonly #geoJson: Route;

  readonly routeAttribution?: string;

  constructor({geoJson}: UploadedRoute, routeAttribution?: string) {
    this.#geoJson = geoJson;
    this.routeAttribution = routeAttribution;
  }

  /*
   * By content, so that two different routes both called `track.gpx` are two
   * different jobs.
   */
  get id(): string {
    return `upload_${generateId(JSON.stringify(this.#geoJson))}`;
  }

  getGeoJson(): Promise<Route> {
    return Promise.resolve(this.#geoJson);
  }
}
