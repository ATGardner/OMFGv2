# OMFG

Downloads the map tiles around a hiking or cycling route and packs them into one file, so that the map works on your phone without a connection.

The route comes from a file (GPX, KML, KMZ, TCX or GeoJSON) or from an [OpenStreetMap relation](https://wiki.openstreetmap.org/wiki/Relation:route). The map covers about 3 km around it, at every zoom level you ask for, and is written for one or both of:

- **MBTiles**, for OruxMaps and other apps that read `.mbtiles`
- **BCNav**, for BackCountry Navigator

You can run it from the command line or as a server with a web form and an HTTP API.

## Before you download

The tiles belong to the providers listed under [Tile sources](#tile-sources), and each has its own terms. Before you add another, check that it allows downloading for offline use. `tile.openstreetmap.org`, for example, [does not](https://operations.osmfoundation.org/policies/tiles/).

## Install

You need [Node.js](https://nodejs.org/) 26.8 or a later 26. There is no build step.

```sh
git clone https://github.com/ATGardner/OMFGv2.git
cd OMFGv2
npm ci --omit=dev
```

## Command line

For a route file:

```sh
node cli.ts -i track.gpx --sourceName "Israel Hiking Map, en" --maxZoom 14
```

For an OpenStreetMap relation:

```sh
node cli.ts -r 282071 --sourceName "Israel Hiking Map, en"
```

It prints the names of the files it wrote, which are in `output/` unless you set `--outputFile`.

| Option | Default | |
| --- | --- | --- |
| `--inputFiles`, `-i` | | One or more route files, merged into one map |
| `--relationId`, `-r` | | An OpenStreetMap relation, instead of files |
| `--routeAttribution`, `--ra` | | Who to credit for the route files |
| `--sourceType`, `--st` | `WMTS` | Where tiles come from: `WMTS`, `MB` or `FS`. See [Tile sources](#tile-sources) |
| `--sourceName`, `--sn` | | Name of the tile source, for `WMTS` |
| `--sourceFile`, `--sf` | | Path of the tile source, for `MB` and `FS` |
| `--minZoom`, `--min` | `10` | 0 to 20 |
| `--maxZoom`, `--max` | `15` | 0 to 20. Each level needs about four times as many tiles as the one before |
| `--outputType`, `--ot` | `Both` | `MBTiles`, `BCNav` or `Both` |
| `--outputFile`, `--of` | | Path of the output, without an extension |
| `--config` | | A JSON file with any of these options |

Downloaded tiles are cached in `cache/`, so running the same route again is quick. After a week, a tile's source is asked whether it changed. The command line never deletes tiles, but [the server does](#tile-cache).

## Web form

`npm start` also serves a form at <http://localhost:3000/>. Choose the trail files, and the browser shows them on the map right away, before anything is uploaded. Then choose a map, the zoom levels and the format. Before the job starts, the page shows how many tiles it needs and roughly how long that takes. After that it shows the time left, and then the download links. The job's id is in the address, so you can close the page and come back to it later. So are the place and zoom level that the map shows, the source and the zoom levels to download, but not the trail, which stays in your browser until you create the map.

The page gets the tiles of its map from this server, so API keys stay hidden, and the tiles you look at end up in the cache too.

The form has no login, so keep the server on a network you trust.

## HTTP API

```sh
npm start
```

The server listens on port 3000. It runs up to 3 jobs at once, and up to 10 more wait for one of those to end. They share the 10 downloads that the server makes at a time, and a tile that several jobs need is downloaded once.

### Start a job

`POST /downloadTiles` takes the options above, either as JSON:

```sh
curl http://localhost:3000/downloadTiles \
  -H 'Content-Type: application/json' \
  -d '{"relationId": 282071, "sourceName": "Israel Hiking Map, en"}'
```

or as a form with one or more route files:

```sh
curl http://localhost:3000/downloadTiles \
  -F file=@track.gpx \
  -F sourceName="Israel Hiking Map, en" \
  -F maxZoom=14
```

The answer is `202` with the job's id: `{"id": "e54a2184..."}`. Otherwise:

| Status | Reason |
| --- | --- |
| `400` | An option or a file is wrong, and the answer says which |
| `413` | The upload is larger than 25 MB |
| `429` | Too many jobs are waiting |

A request for the same map as a job that is still running or waiting gets the id of that job.

Some things differ from the command line:

- `inputFiles`, `sourceFile`, and the `MB` and `FS` source types are refused, because they name files on the server.
- `outputFile` is a plain name and not a path.
- An upload can have up to 10 files.
- A job that needs more than `MAX_TILES` tiles fails before it downloads any.

### Estimate a job

`POST /estimate` takes the same request as `/downloadTiles`, but starts nothing. It answers with:

| Field | |
| --- | --- |
| `tiles` | How many tiles the map has |
| `milliseconds` | Roughly how long it takes to download those that are not in the cache, going by how fast the source answered lately |
| `position` | The place in line that the job would get, if it cannot start at once |

### List the tile sources

`GET /sources` answers with the `name`, `minZoom`, `maxZoom` and `attribution` of every source that can be used.

### Get one tile

`GET /tiles/:source/:z/:x/:y` answers with the image, from the cache if it is there. It is what the map in the web form uses, and answers `502` if the source does not send a tile within 10 seconds.

### Follow a job

`GET /queue/:id` answers with:

| Field | |
| --- | --- |
| `status` | `Pending`, `Done` or `Failed` |
| `result` | While pending, the estimated milliseconds left. Then the names of the files, or why the job failed |
| `position` | While the job is waiting, its place in line. 1 is the next to start |
| `tiles` | Once done, `total` and `failed`. A map with some tiles missing still counts as done |
| `downloads` | Once done, the paths to download the files from |
| `sizes` | Once done, the size of each of those files in bytes, in the same order |

### Download the map

`GET /output/:id/:file`, with a path from `downloads`. Files are deleted after 24 hours, unless `OUTPUT_TTL_HOURS` says otherwise.

If the server stops in the middle of a job, it starts that job again the next time it runs. Jobs that were waiting keep their place in line.

### Health and metrics

- `GET /healthz` answers as long as the server is running.
- `GET /readyz` fails while the server is shutting down, or if it can't write to `cache/` or `output/`.
- Prometheus metrics are on a port of their own, at `http://localhost:9091/metrics`. They cover jobs, tile downloads by source, the tile cache, free disk space and the API. The Helm chart has a [Grafana dashboard](charts/omfgv2/dashboards/omfgv2.json) for them.

There is no authentication, so don't expose the API to the internet as it is.

## Environment variables

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3000` | Port of the API |
| `MAX_TILES` | `100000` | How many tiles one API job may need |
| `MAX_RUNNING_JOBS` | `3` | How many API jobs run at the same time |
| `MAX_WAITING_JOBS` | `10` | How many more can wait. `0` refuses a job that cannot start at once |
| `CACHE_FRESH_DAYS` | `7` | How long a cached tile is used before its source is asked whether it changed |
| `CACHE_UNUSED_DAYS` | `30` | A tile that nobody asked for in this time is deleted. `0` keeps them |
| `CACHE_MAX_GB` | `4` | Size limit of the [tile cache](#tile-cache). `0` means no limit |
| `OUTPUT_TTL_HOURS` | `24` | How long a finished job and its files are kept |
| `LOG_LEVEL` | `verbose` | `error`, `warn`, `info` or `verbose` |
| `SOURCES_FILE` | | A JSON file with [your own tile sources](#use-your-own-list) |
| `METRICS_ENABLED` | `true` | `false` turns the metrics port off |
| `METRICS_PORT` | `9091` | Port of the metrics |

### Tile cache

The server cleans `cache/` when it starts, once a day, and after every job:

1. It deletes the tiles that nobody asked for in `CACHE_UNUSED_DAYS`, even if they are up to date.
2. If the tiles of all the sources together still take more than `CACHE_MAX_GB`, it deletes those that were not used for the longest time.

The cache can go over its limit until a job ends, so leave some room on the disk. After that, the space goes back to the disk.

All the tiles are in one file, `cache/tiles.sqlite`. Only one process can write to it at a time, so don't run the command line in the same folder as the server, or twice at once.

Up to version 3.1, each source had a file of its own. Those tiles are not used any more, and the server deletes the files when it first cleans the cache. If you only use the command line, delete them yourself.

## Tile sources

For the default `WMTS` source type, `sourceName` is one of:

| Name | Zoom levels |
| --- | --- |
| `OpenTopoMap` | 1-15 |
| `Israel Hiking Map, he` | 7-16 |
| `Israel Hiking Map, en` | 7-16 |
| `USGS Topo` (United States) | 0-16 |

They are defined in [`sources.json`](src/tileSources/sources.json), with the attribution that goes into the map. A job that asks for zoom levels outside the source's range is refused.

The terms of the providers, as of December 2026:

- [Israel Hiking Map](https://github.com/IsraelHikingMap/Map#tile-access): CC BY-NC-SA 3.0, so not for commercial use. The map has not been updated since April 2024.
- [OpenTopoMap](https://opentopomap.org/about): CC BY-SA. Do not strain the server with mass downloads.
- [USGS](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map): public domain.

On the command line you can also use tiles you already have, through `sourceFile`: an `.mbtiles` file with `MB`, or a folder of `{zoom}/{x}/{y}.png` files with `FS`.

### Use your own list

Set `SOURCES_FILE` to a JSON file with the same structure. It replaces the built-in list completely.

An `Address` can hold `${NAME}`, which is replaced with the environment variable of that name, so an API key does not have to be in the file. If the variable is not set, that source is disabled and the others still work. A source with `"disabled": true` cannot be used either.

For example, the New Zealand topographic maps need a [LINZ](https://data.linz.govt.nz/) API key, here in `LINZ_API_KEY`:

```json
[
  {
    "Name": "NZ Topo50",
    "Address": "https://tiles-[abcd].data-cdn.linz.govt.nz/services;key=${LINZ_API_KEY}/tiles/v4/layer=52343/EPSG:3857/{z}/{x}/{y}.png",
    "minZoom": 0,
    "maxZoom": 20,
    "attribution": "Sourced from LINZ. CC BY 4.0"
  },
  {
    "Name": "NZ Topo250",
    "Address": "https://tiles-[abcd].data-cdn.linz.govt.nz/services;key=${LINZ_API_KEY}/tiles/v4/layer=52324/EPSG:3857/{z}/{x}/{y}.png",
    "minZoom": 0,
    "maxZoom": 20,
    "attribution": "Sourced from LINZ. CC BY 4.0"
  }
]
```

## Docker

```sh
docker run -p 3000:3000 \
  -v omfg-cache:/service/cache \
  -v omfg-output:/service/output \
  ghcr.io/atgardner/omfgv2:latest
```

The volumes keep the tile cache, and the finished maps and job list, when the container is replaced. The image runs as user and group 10001, which must be able to write to both.

## Kubernetes

```sh
helm install omfg oci://ghcr.io/atgardner/charts/omfgv2 \
  --set persistence.cache.enabled=true \
  --set persistence.output.enabled=true
```

To choose the [tile sources](#use-your-own-list), put the list in the chart's `sources` value, as YAML. API keys go in a secret of their own:

```sh
kubectl create secret generic omfg-tile-keys --from-literal=LINZ_API_KEY=<your key>
```

```yaml
sourcesSecret: omfg-tile-keys
sources:
  - Name: NZ Topo50
    Address: https://tiles-[abcd].data-cdn.linz.govt.nz/services;key=${LINZ_API_KEY}/tiles/v4/layer=52343/EPSG:3857/{z}/{x}/{y}.png
    minZoom: 0
    maxZoom: 20
    attribution: Sourced from LINZ. CC BY 4.0
```

Without `persistence`, the cache and the maps are lost with the pod. The other settings, such as an Ingress or HTTPRoute, metrics and the Grafana dashboard, are described in [`values.yaml`](charts/omfgv2/values.yaml). An ingress controller may have an upload limit below the app's 25 MB.

## Development

```sh
npm ci
npm test
npm run typecheck
npm run lint
```

`npm run lint` also fixes what it can. Pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/), because release-please writes the [changelog](CHANGELOG.md) and picks the next version from them. Its release pull request is merged automatically every Tuesday, and merging it by hand releases sooner.
