# Changelog

## [3.0.0](https://github.com/ATGardner/OMFGv2/compare/v2.3.0...v3.0.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* serve packaged output over HTTP, on its own volume ([#600](https://github.com/ATGardner/OMFGv2/issues/600))

### Features

* serve packaged output over HTTP, on its own volume ([#600](https://github.com/ATGardner/OMFGv2/issues/600)) ([5e09f72](https://github.com/ATGardner/OMFGv2/commit/5e09f72e58c818fc97194ed2839e0af7ae4e0543))


### Bug Fixes

* **deps:** move runtime to Node 26 to match @types/node ([#642](https://github.com/ATGardner/OMFGv2/issues/642)) ([66981a8](https://github.com/ATGardner/OMFGv2/commit/66981a8662de0e9f9348d80f8c4bd162b37e8176))
* **deps:** replace deprecated prom-client with @prometheus-io/client ([#707](https://github.com/ATGardner/OMFGv2/issues/707)) ([ab51b9d](https://github.com/ATGardner/OMFGv2/commit/ab51b9deefa8ec53609a672e1e4e9c2f2a2a02d6))
* **deps:** update dependency @tmcw/togeojson to v7.1.3 ([#648](https://github.com/ATGardner/OMFGv2/issues/648)) ([eab3f91](https://github.com/ATGardner/OMFGv2/commit/eab3f914dd3b12e6e9efd959aa4b258f712a3a4a))
* **deps:** update dependency @tmcw/togeojson to v7.1.4 ([#694](https://github.com/ATGardner/OMFGv2/issues/694)) ([27b5db2](https://github.com/ATGardner/OMFGv2/commit/27b5db2a29af018a15ca77cf3e713b5b3bd4f6f0))
* **deps:** update dependency @xmldom/xmldom to v0.9.12 ([#605](https://github.com/ATGardner/OMFGv2/issues/605)) ([5631b5d](https://github.com/ATGardner/OMFGv2/commit/5631b5d25fa5c98dcef1da45aec1722415d8115c))
* **deps:** update dependency express to v5.3.0 ([#649](https://github.com/ATGardner/OMFGv2/issues/649)) ([281598b](https://github.com/ATGardner/OMFGv2/commit/281598bcc28503c7d274e0aa4ded43447429e203))
* **deps:** update dependency express-rate-limit to v8.7.0 ([#609](https://github.com/ATGardner/OMFGv2/issues/609)) ([4e71933](https://github.com/ATGardner/OMFGv2/commit/4e71933511f980ec01eb79c40bda11c541161f6f))
* **deps:** update dependency express-rate-limit to v8.7.1 ([#645](https://github.com/ATGardner/OMFGv2/issues/645)) ([a831649](https://github.com/ATGardner/OMFGv2/commit/a8316491cde7d5d5cb29a2e2ecccdb95125103c9))
* **deps:** update dependency express-rate-limit to v8.7.2 ([#669](https://github.com/ATGardner/OMFGv2/issues/669)) ([d962afd](https://github.com/ATGardner/OMFGv2/commit/d962afd4070fafebb8399c8d4c6dd9f36a787042))
* **deps:** update dependency express-rate-limit to v8.7.3 ([#672](https://github.com/ATGardner/OMFGv2/issues/672)) ([e9dfd5a](https://github.com/ATGardner/OMFGv2/commit/e9dfd5ae4bb9d693072842b6b20eb69763a4cae9))
* **deps:** update dependency express-rate-limit to v8.7.4 ([#679](https://github.com/ATGardner/OMFGv2/issues/679)) ([d06d0ad](https://github.com/ATGardner/OMFGv2/commit/d06d0adf79736ab49b32d55aa59d1a217387dcbf))
* **deps:** update dependency express-rate-limit to v8.7.5 ([#698](https://github.com/ATGardner/OMFGv2/issues/698)) ([54d54f2](https://github.com/ATGardner/OMFGv2/commit/54d54f25e38d6d8c3df4687943678810f1bc011f))
* **deps:** update dependency express-rate-limit to v8.7.6 ([#723](https://github.com/ATGardner/OMFGv2/issues/723)) ([d95b062](https://github.com/ATGardner/OMFGv2/commit/d95b0620b24dda341b7fc68e725b37ccdd59144a))
* **deps:** update dependency jszip to v3.10.2 ([#621](https://github.com/ATGardner/OMFGv2/issues/621)) ([3eb13ab](https://github.com/ATGardner/OMFGv2/commit/3eb13abb3509f59f52976e227a8619be699d0dd5))
* **deps:** update dependency moment to v2.31.0 ([#625](https://github.com/ATGardner/OMFGv2/issues/625)) ([1e00554](https://github.com/ATGardner/OMFGv2/commit/1e00554c2cded679aca434c19cc1e703a1c579ff))
* **deps:** update dependency osm2geojson-lite to v2.1.3 ([#677](https://github.com/ATGardner/OMFGv2/issues/677)) ([50ef94d](https://github.com/ATGardner/OMFGv2/commit/50ef94d12779f4e807597400d9166cf70f1d1ff2))
* **deps:** update dependency osm2geojson-lite to v2.4.0 ([#681](https://github.com/ATGardner/OMFGv2/issues/681)) ([160c1ee](https://github.com/ATGardner/OMFGv2/commit/160c1ee2469e56ee21fd6766d1847ff43e74cd15))
* **deps:** update dependency osm2geojson-lite to v2.7.11 ([#688](https://github.com/ATGardner/OMFGv2/issues/688)) ([959353c](https://github.com/ATGardner/OMFGv2/commit/959353cbdd5d09147ee12e0df7c26fdeb08c9578))
* **deps:** update dependency osm2geojson-lite to v2.7.2 ([#683](https://github.com/ATGardner/OMFGv2/issues/683)) ([6b7a881](https://github.com/ATGardner/OMFGv2/commit/6b7a8818fed9229555497c11b0794984070bca10))
* **deps:** update dependency osm2geojson-lite to v2.7.6 ([#685](https://github.com/ATGardner/OMFGv2/issues/685)) ([9f5ae48](https://github.com/ATGardner/OMFGv2/commit/9f5ae48f8df6eeb1b0e4f697f8657bfc5c10ac6a))
* **deps:** update dependency osm2geojson-lite to v2.8.0 ([#690](https://github.com/ATGardner/OMFGv2/issues/690)) ([0bcb8ae](https://github.com/ATGardner/OMFGv2/commit/0bcb8aebc7ddcd37224d68634a0c0ddeb27603da))
* **deps:** update dependency osm2geojson-lite to v2.8.2 ([#692](https://github.com/ATGardner/OMFGv2/issues/692)) ([962ca6b](https://github.com/ATGardner/OMFGv2/commit/962ca6b84628ded5a66f07f99a179d6b9a2503f6))
* **deps:** update dependency osm2geojson-lite to v2.8.4 ([#693](https://github.com/ATGardner/OMFGv2/issues/693)) ([6e2a176](https://github.com/ATGardner/OMFGv2/commit/6e2a176f5579fc2d976b49a30c7d267fc5ea4f4e))
* **deps:** update dependency osm2geojson-lite to v3 ([#697](https://github.com/ATGardner/OMFGv2/issues/697)) ([3d6c29b](https://github.com/ATGardner/OMFGv2/commit/3d6c29b2736c3aeb61835ccfbc0bf1fddedc9fd9))
* **deps:** update dependency p-queue to v10 ([#656](https://github.com/ATGardner/OMFGv2/issues/656)) ([af6ec75](https://github.com/ATGardner/OMFGv2/commit/af6ec7586f8bc0366a67d8208fc238640239a283))
* **deps:** update dependency p-queue to v9.3.4 ([#652](https://github.com/ATGardner/OMFGv2/issues/652)) ([7b95c37](https://github.com/ATGardner/OMFGv2/commit/7b95c3767e78e827627fb2154b063e03501431a4))
* **deps:** update dependency p-queue to v9.3.5 ([#653](https://github.com/ATGardner/OMFGv2/issues/653)) ([280a3f2](https://github.com/ATGardner/OMFGv2/commit/280a3f2a3281796fe17bf76cf3b04433da1ced99))
* **deps:** update dependency png-js to v3 ([#686](https://github.com/ATGardner/OMFGv2/issues/686)) ([1af316a](https://github.com/ATGardner/OMFGv2/commit/1af316a84e6576c0008c32995bcfd268f6429598))
* **deps:** update dependency yargs to v18.2.0 ([#633](https://github.com/ATGardner/OMFGv2/issues/633)) ([1c22d24](https://github.com/ATGardner/OMFGv2/commit/1c22d246486a1cd15aa8944946900d0d406d52f3))
* **deps:** update dependency yargs to v18.2.1 ([#716](https://github.com/ATGardner/OMFGv2/issues/716)) ([5ef68eb](https://github.com/ATGardner/OMFGv2/commit/5ef68ebdd33ae4fd11caca331dab50d369bbf7f7))
* hide geodesy's Number.prototype methods from for…in ([#710](https://github.com/ATGardner/OMFGv2/issues/710)) ([9d01c34](https://github.com/ATGardner/OMFGv2/commit/9d01c3443a6d4a81c00183893ddebaeb9265d86e))
* replace osmtogeojson with osm2geojson-lite ([#620](https://github.com/ATGardner/OMFGv2/issues/620)) ([a0c08ba](https://github.com/ATGardner/OMFGv2/commit/a0c08bafc12a649d585e10f826d26880879d1ae7))

## [2.3.0](https://github.com/ATGardner/OMFGv2/compare/v2.2.0...v2.3.0) (2026-08-18)


### Features

* add /healthz and /readyz probes, and drop the pm2 leftovers ([#595](https://github.com/ATGardner/OMFGv2/issues/595)) ([826c3f8](https://github.com/ATGardner/OMFGv2/commit/826c3f8f6da0ab5d1823e4290e20872099712bb9))
* fetch relations from the OSM API instead of Overpass ([#598](https://github.com/ATGardner/OMFGv2/issues/598)) ([ca21b55](https://github.com/ATGardner/OMFGv2/commit/ca21b5584f04a3e415cc0c68d092719dcecdd891))

## [2.2.0](https://github.com/ATGardner/OMFGv2/compare/v2.1.0...v2.2.0) (2026-08-17)


### Features

* **chart:** add a Grafana dashboard for the exported metrics ([#593](https://github.com/ATGardner/OMFGv2/issues/593)) ([b34bc97](https://github.com/ATGardner/OMFGv2/commit/b34bc974265fb2c9170fd392989ab1e81eff5a5a))

## [2.1.0](https://github.com/ATGardner/OMFGv2/compare/v2.0.1...v2.1.0) (2026-08-17)


### Features

* **chart:** add a Helm chart with a persistent tile cache ([#580](https://github.com/ATGardner/OMFGv2/issues/580)) ([8fd86ad](https://github.com/ATGardner/OMFGv2/commit/8fd86ad1a4e45c41aa548cec68c1160d614b9d02))
* **metrics:** export prometheus metrics on a separate port ([#583](https://github.com/ATGardner/OMFGv2/issues/583)) ([2eb076a](https://github.com/ATGardner/OMFGv2/commit/2eb076a053cac1086e00ac62a5c8c70225233f1f))


### Bug Fixes

* **deps:** pin dependencies ([#591](https://github.com/ATGardner/OMFGv2/issues/591)) ([cdf8963](https://github.com/ATGardner/OMFGv2/commit/cdf896308523a0adf0c52f3c61fdd2c9032602c4))
