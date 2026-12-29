/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
declare module "jpeg-js/lib/decoder.js" {
  const decode: typeof import("jpeg-js").decode;
  export default decode;
}

declare module "@dusrel/image-webp/codec/webp_dec.js" {
  export default function createDecoder(options: { wasmBinary: Uint8Array }): Promise<{
    HEAPU8: Uint8Array;
    HEAPU32: Uint32Array;
    _malloc(size: number): number;
    _free(ptr: number): void;
    _dusrel_webp_decode(data: number, length: number, width: number, height: number): number;
  }>;
}
