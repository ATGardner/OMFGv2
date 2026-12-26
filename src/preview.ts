import {Router} from 'express';
import type DownloadManager from './DownloadManager.ts';
import {BadRequestError} from './errors.ts';
import {getImageFormat} from './utils/imageFormat.ts';
import Tile from './utils/Tile.ts';

/*
 * A browser only opens a few connections to one server, so a tile server that
 * does not answer must not keep the form's own requests waiting for long.
 */
const TIMEOUT_MS = 10_000;

function parseTile(z: string, x: string, y: string): Tile {
  const [zoom, column, row] = [z, x, y].map((value) =>
    /^\d{1,7}$/.test(value) ? Number(value) : NaN,
  );
  const size = 2 ** zoom;
  if (!(column < size && row < size)) {
    throw new BadRequestError(`There is no tile ${z}/${x}/${y}`);
  }

  return new Tile(column, row, zoom);
}

async function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return await new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), {
      once: true,
    });
  });
}

/*
 * The tiles of the map in the web form. They go through this server because a
 * source's address can have an API key in it, and because the tiles that are
 * looked at here are then in the cache for the job.
 */
export function createPreviewRouter(
  manager: Pick<DownloadManager, 'getPreviewTile'>,
  timeout = TIMEOUT_MS,
): Router {
  const router = Router();
  router.get('/tiles/:source/:z/:x/:y', async ({params}, res) => {
    const {source, z, x, y} = params;
    const tile = parseTile(z, x, y);
    const closed = new AbortController();
    res.on('close', () => closed.abort());
    const signal = AbortSignal.any([
      closed.signal,
      AbortSignal.timeout(timeout),
    ]);
    try {
      const data = await Promise.race([
        manager.getPreviewTile(source, tile, signal),
        rejectOnAbort(signal),
      ]);
      const format = data && getImageFormat(data);
      if (!format) {
        throw new Error('Not an image');
      }

      res
        .type(format)
        .set('Cache-Control', 'private, max-age=86400')
        .send(Buffer.from(data));
    } catch (error) {
      if (error instanceof BadRequestError) {
        throw error;
      }

      // The reason is in the log already, and nobody reads the body of an image.
      res.status(502).end();
    }
  });
  return router;
}
