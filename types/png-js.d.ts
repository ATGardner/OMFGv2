/*
 * No types ship with png-js, and it has no @types package. Only the decoding half is
 * declared here — `src/tileSources/pngToJpeg.ts` is the single caller, and it
 * needs the dimensions and the pixels.
 */
declare module 'png-js' {
  class PNG {
    constructor(data: Uint8Array);

    readonly width: number;

    readonly height: number;

    /*
     * The pixels are RGBA, four bytes per pixel, which is the layout jpeg-js
     * encodes from. A file whose header is malformed is refused by the
     * constructor, and one whose pixels are by this.
     */
    decode(): Promise<Uint8Array>;
  }

  export default PNG;
}
