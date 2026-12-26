import {join} from 'path';
import express, {type Request} from 'express';
import {parseHttpRequest} from './arguments.ts';
import DownloadManager, {type DownloadRequest} from './src/DownloadManager.ts';
import {errorHandler} from './src/errorHandler.ts';
import {
  beginDraining,
  createHealthRouter,
  ensureDataDirs,
} from './src/health.ts';
import JobStore from './src/JobStore.ts';
import {
  initSourceMetrics,
  metricsMiddleware,
  startMetricsServer,
  stopMetricsServer,
  trackTileCache,
} from './src/metrics.ts';
import {
  createOutputRouter,
  getDownloadSizes,
  toDownloadUrls,
} from './src/output.ts';
import {createPreviewRouter} from './src/preview.ts';
import {listSources} from './src/tileSources/index.ts';
import {measureCaches} from './src/tileSources/measureCaches.ts';
import {parseUpload} from './src/upload.ts';
import {errorLogger, getLogger, requestLogger} from './src/utils/logging.ts';

const logger = getLogger('index');
const app = express();

/*
 * Before anything is opened, so a volume the pod cannot write to is already
 * failing readiness by the time the first probe arrives, rather than being
 * discovered by a tile write an hour into a download.
 */
await ensureDataDirs();

/*
 * On the output volume, beside the files it describes, so that the two are
 * kept or lost together. A database that cannot be opened is not fatal, for
 * the same reason an unwritable volume is not: see `ensureDataDirs`.
 */
function openJobStore(): JobStore {
  try {
    return new JobStore('output/jobs.db');
  } catch (error) {
    logger.error('Could not open output/jobs.db, jobs will not persist', error);
    return new JobStore();
  }
}

// Undefined, which leaves the default, unless it is a whole number from `min`.
function readLimit(name: string, min: number): number | undefined {
  const value = Number(process.env[name] || NaN);
  return Number.isInteger(value) && value >= min ? value : undefined;
}

// The default, unless it is a number from 0. Fractions are fine.
function readAmount(name: string, defaultValue: number): number {
  const value = Number(process.env[name] || NaN);
  return Number.isFinite(value) && value >= 0 ? value : defaultValue;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// 0 turns off the limit, and the same goes for CACHE_UNUSED_DAYS below
const cacheMaxBytes = (readAmount('CACHE_MAX_GB', 4) || Infinity) * 1e9;

const downloadManager = new DownloadManager({
  store: openJobStore(),
  ttlMs: (Number(process.env.OUTPUT_TTL_HOURS) || 24) * 60 * 60 * 1000,
  maxTiles: Number(process.env.MAX_TILES) || 100_000,
  maxRunning: readLimit('MAX_RUNNING_JOBS', 1),
  maxWaiting: readLimit('MAX_WAITING_JOBS', 0),
  tileFreshMs: readAmount('CACHE_FRESH_DAYS', 7) * DAY_MS,
  cacheLimits: {
    unusedMs: (readAmount('CACHE_UNUSED_DAYS', 30) || Infinity) * DAY_MS,
    maxBytes: cacheMaxBytes,
  },
});

/*
 * `app.use(json())` before, with nothing named `json` in scope — the server
 * threw on its first request. Express 5 bundles body-parser, so this is the
 * same middleware without the separate dependency.
 */
app.use(express.json());

/*
 * Ahead of both middlewares below, unlike every other route: the kubelet
 * probes these every few seconds for the life of the pod, so counting them
 * would bury the API's own throughput under probe traffic in the request
 * histogram, and logging them would cost a line every few seconds forever.
 */
app.use(createHealthRouter());

/*
 * The web form. Ahead of the metrics as well, because static files match no
 * route and would all be counted as unmatched requests.
 */
app.use(express.static(join(import.meta.dirname, 'public')));

// The libraries that the page's import map names, straight from their packages
for (const name of ['leaflet', '@tmcw/togeojson']) {
  app.use(
    `/vendor/${name}`,
    express.static(join(import.meta.dirname, 'node_modules', name, 'dist')),
  );
}

/*
 * Ahead of the log and the metrics too: one look at the map is dozens of tiles.
 * Those that have to be downloaded are in the metrics of the tile servers.
 */
app.use(createPreviewRouter(downloadManager));

app.use(requestLogger);
// Ahead of the routes, so unmatched paths and error responses are counted too.
app.use(metricsMiddleware);

const readUpload = express.raw({type: 'multipart/form-data', limit: '25mb'});

async function readDownloadRequest(req: Request): Promise<DownloadRequest> {
  const body = req.body as unknown;
  const {fields, route} = Buffer.isBuffer(body)
    ? await parseUpload(new Uint8Array(body), req.get('Content-Type')!)
    : {fields: body, route: undefined};
  return await parseHttpRequest(fields, route);
}

/*
 * Express 5 forwards a rejected handler promise to the error middleware on its
 * own, which is what the hand-rolled `next(error, req, res)` was trying to do —
 * with arguments `next` does not take.
 */
app.post('/downloadTiles', readUpload, async (req, res) => {
  const id = downloadManager.startDownload(await readDownloadRequest(req));
  res.status(202).send({id});
});

app.post('/estimate', readUpload, async (req, res) => {
  res.send(
    await downloadManager.estimateDownload(await readDownloadRequest(req)),
  );
});

app.get('/sources', (req, res) => {
  res.send(listSources());
});

app.get('/queue/:id', ({params: {id}}, res) => {
  const {code, status, result, tiles, position} =
    downloadManager.getJobStatus(id);
  /*
   * `result` is an ETA, the reason for a failure or the packager's own paths. `downloads` is the part a client can act on: the
   * URLs of the route below, which is the only way the packaged file leaves
   * this container.
   */
  res.status(code).send({
    status,
    result,
    tiles,
    position,
    downloads: toDownloadUrls(status, result),
    sizes: getDownloadSizes(status, result),
  });
});

/*
 * After the routes above rather than beside the health router, on purpose:
 * downloads belong in the request log and in the metrics histogram, and the
 * route pattern `/output/:id/:file` keeps that a single series.
 */
app.use(createOutputRouter());

app.use(errorLogger);
app.use(errorHandler);

trackTileCache(measureCaches, cacheMaxBytes);
for (const {name} of listSources()) {
  initSourceMetrics(name);
}

downloadManager.resume();

const port = process.env.PORT ?? 3000;
const server = app.listen(port, () => {
  logger.info(`OMFG listening on port ${port}!`);
});

startMetricsServer();

/*
 * One readiness period at the chart's default, which is what the flag above
 * needs to be seen: the kubelet keeps routing to this pod until its own probe
 * fails and the endpoints controller catches up, so closing the listener the
 * instant SIGTERM lands would refuse requests that were already on their way.
 */
const DRAIN_MS = 10_000;

/*
 * Nothing here calls process.exit. With both listeners closed an idle process
 * runs out of handles and ends on its own, while one still running a download
 * keeps going until its jobs finish or the grace period expires. In the second
 * case the next process restarts them. Jobs that were waiting start there too.
 */
process.once('SIGTERM', () => {
  logger.info('SIGTERM received, draining');
  beginDraining();
  downloadManager.beginShutdown();
  setTimeout(() => {
    server.close(() => {
      logger.info('API listener closed');
    });
    // Keep-alive sockets sitting idle would otherwise hold `close` open.
    server.closeIdleConnections();
    stopMetricsServer();
  }, DRAIN_MS).unref();
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', error);
});

process.on('unhandledRejection', (error) => {
  logger.error('Unhandled Rejection', error);
});
