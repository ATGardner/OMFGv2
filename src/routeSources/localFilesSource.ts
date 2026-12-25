import {readFile} from 'fs/promises';
import type {RouteSource} from '../types.ts';
import {type Route, parseRoute} from './parseRoute.ts';

export default class LocalFilesSource implements RouteSource {
  readonly #inputFiles: string[];

  readonly routeAttribution?: string;

  constructor({
    inputFiles,
    routeAttribution,
  }: {
    inputFiles: string[];
    routeAttribution?: string;
  }) {
    this.#inputFiles = inputFiles;
    this.routeAttribution = routeAttribution;
  }

  get id(): string {
    return this.#inputFiles.join();
  }

  async getGeoJson(): Promise<Route> {
    const routes = await Promise.all(
      this.#inputFiles.map(async (file) =>
        parseRoute(file, await readFile(file)),
      ),
    );
    return {
      features: routes.flatMap((r) => r.features),
      type: 'FeatureCollection',
    };
  }

  toString(): string {
    return this.#inputFiles.join();
  }
}
