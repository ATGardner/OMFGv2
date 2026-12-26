/*
 * A browser opens 6 connections to one server. The form needs some of them too,
 * and would otherwise have to wait for a tile server that does not answer.
 */
const MAX_LOADING = 4;

/**
 * Loads images a few at a time, first come first served.
 */
export function createTileQueue(maxLoading = MAX_LOADING) {
  const waiting = new Map();
  const loading = new Set();

  function next() {
    for (const [image, url] of waiting) {
      if (loading.size >= maxLoading) {
        return;
      }

      waiting.delete(image);
      loading.add(image);
      image.src = url;
    }
  }

  // Does nothing for an image that has loaded already
  function remove(image) {
    waiting.delete(image);
    if (loading.delete(image)) {
      next();
    }
  }

  return {
    add(image, url) {
      for (const event of ['load', 'error']) {
        image.addEventListener(event, () => remove(image));
      }

      waiting.set(image, url);
      next();
    },

    /**
     * For an image that is not needed any more.
     */
    cancel(image) {
      if (loading.has(image)) {
        image.removeAttribute('src');
      }

      remove(image);
    },
  };
}
