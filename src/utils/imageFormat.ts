/*
 * Told by the first bytes of a tile rather than by its address, which can have
 * no extension, or the wrong one.
 */
export function getImageFormat(tile: Uint8Array): string | undefined {
  const start = Buffer.from(tile.subarray(0, 12)).toString('latin1');
  if (start.startsWith('\x89PNG')) {
    return 'png';
  }

  if (start.startsWith('\xff\xd8\xff')) {
    return 'jpg';
  }

  return /^RIFF.{4}WEBP$/s.test(start) ? 'webp' : undefined;
}
