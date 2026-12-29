/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { readFileSync } from "node:fs";
import createDecoder from "@dusrel/image-webp/codec/webp_dec.js";

// The release is a single module. Only source checkouts read the pinned npm asset.
declare const WEBP_DECODER_BASE64: string;
const codec = await createDecoder({
  wasmBinary: typeof WEBP_DECODER_BASE64 === "string"
    ? Buffer.from(WEBP_DECODER_BASE64, "base64")
    : readFileSync(new URL(import.meta.resolve("@dusrel/image-webp/codec/webp_dec.wasm"))),
});

/** Decode the full stream, including VP8 token partitions, after bounding its dimensions. */
export function decodesWebp(bytes: Uint8Array, width: number, height: number): boolean {
  // One aligned allocation for the two output dimensions followed by the input.
  const ptr = codec._malloc(8 + bytes.length);
  if (!ptr) return false;
  let pixels = 0;
  try {
    codec.HEAPU8.set(bytes, ptr + 8);
    pixels = codec._dusrel_webp_decode(ptr + 8, bytes.length, ptr, ptr + 4);
    return pixels !== 0 && codec.HEAPU32[ptr >>> 2] === width && codec.HEAPU32[(ptr + 4) >>> 2] === height;
  } catch {
    return false;
  } finally {
    if (pixels) codec._free(pixels);
    codec._free(ptr);
  }
}
