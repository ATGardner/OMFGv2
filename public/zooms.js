/**
 * @typedef {{minZoom: number, maxZoom: number}} ZoomRange
 */

/**
 * The range that covers all of the given ones.
 *
 * @param {ZoomRange[]} ranges at least one
 * @returns {ZoomRange}
 */
export function coverRanges(ranges) {
  return {
    minZoom: Math.min(...ranges.map(({minZoom}) => minZoom)),
    maxZoom: Math.max(...ranges.map(({maxZoom}) => maxZoom)),
  };
}

/**
 * The part of `wanted` that `limits` allows. When there is none, the nearest
 * level that it does allow.
 *
 * @param {ZoomRange} wanted
 * @param {ZoomRange} limits
 * @returns {ZoomRange}
 */
export function limitRange(wanted, limits) {
  const limit = (zoom) =>
    Math.min(Math.max(zoom, limits.minZoom), limits.maxZoom);
  return {minZoom: limit(wanted.minZoom), maxZoom: limit(wanted.maxZoom)};
}
