/**
 * What the address of the page says about the map, such as
 * `?map=12/31.76904/35.21633&zooms=10-15&source=OpenTopoMap`.
 *
 * @typedef {object} View
 * @property {number} zoom the level that the map is shown at
 * @property {number} lat
 * @property {number} lng
 * @property {{minZoom: number, maxZoom: number}} zooms the levels to download
 * @property {string} source
 */

/**
 * @param {View} view
 * @returns {string}
 */
export function formatView({zoom, lat, lng, zooms, source}) {
  // 5 decimals are about a metre.
  const place = [zoom, lat.toFixed(5), lng.toFixed(5)].join('/');
  const levels = `${zooms.minZoom}-${zooms.maxZoom}`;
  return `?map=${place}&zooms=${levels}&source=${encodeURIComponent(source)}`;
}

/**
 * Leaves out what is missing or makes no sense, because an address can be cut
 * short or edited by hand.
 *
 * @param {string} search
 * @returns {Partial<View>}
 */
export function parseView(search) {
  const params = new URLSearchParams(search);
  const view = {};
  const place = /^(\d{1,2})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(
    params.get('map') ?? '',
  );
  if (place) {
    const [zoom, lat, lng] = place.slice(1).map(Number);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      Object.assign(view, {zoom, lat, lng});
    }
  }

  const levels = /^(\d{1,2})-(\d{1,2})$/.exec(params.get('zooms') ?? '');
  if (levels) {
    const [minZoom, maxZoom] = levels.slice(1).map(Number);
    if (minZoom <= maxZoom) {
      view.zooms = {minZoom, maxZoom};
    }
  }

  const source = params.get('source');
  if (source) {
    view.source = source;
  }

  return view;
}
