import {
  GridLayer,
  canvas,
  circleMarker,
  control,
  map as createMap,
  geoJSON,
  latLngBounds,
} from 'leaflet';
import {createAttribution} from './attribution.js';
import {createTileQueue} from './tileQueue.js';

// Until there is a trail to go to
const START = {center: [31.5, 35], zoom: 8};
const TRAIL_COLOR = '#d6006c';
const PADDING = 32;

const queue = createTileQueue();

const SourceLayer = GridLayer.extend({
  initialize(name, options) {
    GridLayer.prototype.initialize.call(this, options);
    this.path = `tiles/${encodeURIComponent(name)}`;
    this.on('tileunload', ({tile}) => queue.cancel(tile));
  },

  createTile({x, y, z}, done) {
    const image = new Image();
    image.alt = '';
    image.addEventListener('load', () => done(null, image));
    image.addEventListener('error', () => done(new Error('No tile'), image));
    queue.add(image, `${this.path}/${z}/${x}/${y}`);
    return image;
  },
});

/**
 * The map behind the form.
 *
 * @param {HTMLElement} element
 * @param {HTMLElement} panel covers a part of the map on a wide screen
 * @param {{zoom?: number, lat?: number, lng?: number}} view where to start
 */
export function createTrailMap(element, panel, {zoom, lat, lng} = {}) {
  // A canvas, because a recorded track can have tens of thousands of points
  const map = createMap(element, {
    ...(zoom === undefined ? START : {center: [lat, lng], zoom}),
    renderer: canvas({padding: 0.5}),
    zoomControl: false,
  });
  control.zoom({position: 'topright'}).addTo(map);
  control.scale({position: 'bottomright', imperial: false}).addTo(map);
  map.attributionControl.setPrefix(false);

  let tiles = null;
  let trail = null;

  // The room that the panel leaves free
  function getPadding() {
    const mapBox = element.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    const isBeside =
      panelBox.bottom > mapBox.top && panelBox.top < mapBox.bottom;
    const covered = isBeside ? panelBox.right - mapBox.left : 0;
    return {
      paddingTopLeft: [covered + PADDING, PADDING],
      paddingBottomRight: [PADDING, PADDING],
    };
  }

  new ResizeObserver(() => map.invalidateSize()).observe(element);

  return {
    /**
     * @param {{name: string, minZoom: number, maxZoom: number, attribution?: string}} source
     */
    showSource({name, minZoom, maxZoom, attribution = ''}) {
      const previous = tiles;
      tiles = new SourceLayer(name, {
        minZoom,
        maxZoom,
        // Leaflet takes HTML, so the text has to be escaped on its way there.
        attribution: createAttribution(attribution).outerHTML,
      }).addTo(map);
      // Only now, or the map would have no zoom limits for a moment
      previous?.remove();
    },

    /**
     * Replaces the trail with the shapes of these GeoJSON objects.
     *
     * @param {object[]} shapes
     * @param {boolean} goThere
     */
    showTrail(shapes, goThere) {
      trail?.remove();
      trail = null;
      if (shapes.length === 0) {
        return;
      }

      // A white edge keeps the line apart from the trails printed on the map.
      const styles = [
        {color: '#fff', weight: 8, opacity: 0.9, fillOpacity: 0},
        {color: TRAIL_COLOR, weight: 4, opacity: 1, fillOpacity: 0.1},
      ];
      const layers = styles.map((style) =>
        geoJSON(shapes, {
          style,
          interactive: false,
          pointToLayer: (_feature, position) =>
            circleMarker(position, {radius: 5}),
        }),
      );
      const bounds = latLngBounds([]);
      for (const layer of layers) {
        bounds.extend(layer.getBounds());
      }

      if (!bounds.isValid()) {
        return;
      }

      trail = {
        remove: () => layers.forEach((layer) => layer.remove()),
      };
      layers.forEach((layer) => layer.addTo(map));
      if (goThere) {
        // A single point would otherwise be shown as close as possible.
        map.fitBounds(bounds, {...getPadding(), maxZoom: 15});
      }
    },

    getView() {
      // Back to within 180 degrees, for a map that was dragged around the world
      const {lat, lng} = map.getCenter().wrap();
      return {zoom: map.getZoom(), lat, lng};
    },

    // Also called after zooming
    onMove(listener) {
      map.on('moveend', listener);
    },
  };
}
