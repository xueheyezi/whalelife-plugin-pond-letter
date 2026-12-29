/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

/**
 * Raster-only avatar validation. Avatars travel inside signed friend letters as
 * "mime:base64" strings. Only PNG, JPEG and WebP are accepted — never SVG or any
 * text-based type that a browser could script. Every function here is pure so the
 * protocol, service and tests can share one definition.
 */

import { crc32, inflateSync } from "node:zlib";
import decodeJpeg from "jpeg-js/lib/decoder.js";
import { decodesWebp } from "./webp.ts";

export type AvatarMime = "png" | "jpeg" | "webp";

export const MAX_AVATAR_BYTES = 8192;
export const MAX_AVATAR_DIMENSION = 128;
/** "jpeg:" (5) + base64 of MAX_AVATAR_BYTES (rounded up to a 4-char group). */
export const MAX_AVATAR_ENCODED_LENGTH = 5 + Math.ceil(MAX_AVATAR_BYTES / 3) * 4;

const AVATAR_PATTERN = /^(png|jpeg|webp):([A-Za-z0-9+/]+={0,2})$/;

type Dimensions = [number, number];

function pngDimensions(bytes: Buffer): Dimensions | null {
  if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a") return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const depth = bytes[24], color = bytes[25], interlace = bytes[28];
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  const depths = color === 3 ? [1, 2, 4, 8] : color === 0 ? [1, 2, 4, 8, 16] : [8, 16];
  if (!channels || !depths.includes(depth) || bytes[26] || bytes[27] || interlace > 1) return null;
  const data: Buffer[] = [];
  let palette = false, endedData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return null;
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== "IHDR" || size !== 13) return null;
      if (!width || !height || width > MAX_AVATAR_DIMENSION || height > MAX_AVATAR_DIMENSION) return [width, height];
    } else if (type === "PLTE") {
      if (palette || data.length || !size || size % 3 || size > 768 || color === 0 || color === 4) return null;
      if (color === 3 && size > 3 * (1 << depth)) return null;
      palette = true;
    } else if (type === "IDAT") {
      if (endedData || (color === 3 && !palette)) return null;
      data.push(bytes.subarray(offset + 8, end));
    } else if (type === "IEND") {
      if (size || end + 4 !== bytes.length || !data.length) return null;
      // Bound decompression to the exact scanline layout, including Adam7 passes.
      const passes = interlace
        ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]]
        : [[0,0,1,1]];
      const rows: number[] = [];
      for (const [x, y, dx, dy] of passes) {
        if (width <= x) continue;
        const stride = 1 + Math.ceil(Math.ceil((width - x) / dx) * channels * depth / 8);
        for (let line = y; line < height; line += dy) rows.push(stride);
      }
      const expected = rows.reduce((a, b) => a + b, 0);
      try {
        const compressed = Buffer.concat(data);
        const result = inflateSync(compressed, { maxOutputLength: expected, info: true }) as unknown as {
          buffer: Buffer; engine: { bytesWritten: number };
        };
        if (result.buffer.length !== expected || result.engine.bytesWritten !== compressed.length) return null;
        let start = 0;
        for (const stride of rows) {
          if (result.buffer[start] > 4) return null;
          start += stride;
        }
        return [width, height];
      } catch {
        return null;
      }
    } else {
      if (!/^[a-z][a-zA-Z]{3}$/.test(type)) return null;
      if (data.length) endedData = true;
    }
    offset = end + 4;
  }
  return null;
}

function jpegDimensions(bytes: Buffer): Dimensions | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let dims: Dimensions | null = null;
  let scanned = false;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) return scanned && offset === bytes.length ? dims : null;
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || offset + 2 > bytes.length) return null;
    const size = bytes.readUInt16BE(offset);
    const end = offset + size;
    if (size < 2 || end > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (dims || size < 11 || bytes[offset + 2] !== 8 || size !== 8 + 3 * bytes[offset + 7]) return null;
      dims = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    if (marker !== 0xda) {
      offset = end;
      continue;
    }
    if (!dims || size < 8 || size !== 6 + 2 * bytes[offset + 2]) return null;
    // Scan past byte stuffing and restart markers, allowing progressive scans.
    offset = end;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const next = bytes[offset + 1];
      if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
      offset += 2;
    }
    if (offset === end) return null;
    scanned = true;
  }
  return null;
}

function webpDimensions(bytes: Buffer): Dimensions | null {
  if (bytes.length < 26 || bytes.toString("latin1", 0, 4) !== "RIFF" ||
      bytes.toString("latin1", 8, 12) !== "WEBP" || bytes.readUInt32LE(4) !== bytes.length - 8) return null;
  let canvas: Dimensions | null = null;
  let dims: Dimensions | null = null;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return null;
    const type = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + size;
    if (end > bytes.length || (size % 2 && bytes[end] !== 0)) return null;
    if (type === "VP8X") {
      if (offset !== 12 || size !== 10 || (bytes[start] & 0xc3) || bytes.readUIntLE(start + 1, 3)) return null;
      canvas = [bytes.readUIntLE(start + 4, 3) + 1, bytes.readUIntLE(start + 7, 3) + 1];
    } else if (type === "VP8 ") {
      if (dims || size <= 10 || bytes.toString("hex", start + 3, start + 6) !== "9d012a") return null;
      const tag = bytes.readUIntLE(start, 3);
      if ((tag & 1) || !(tag >> 5) || (tag >> 5) >= size - 10) return null;
      dims = [bytes.readUInt16LE(start + 6) & 0x3fff, bytes.readUInt16LE(start + 8) & 0x3fff];
    } else if (type === "VP8L") {
      if (dims || size <= 5 || bytes[start] !== 0x2f) return null;
      const bits = bytes.readUInt32LE(start + 1);
      if (bits >>> 29) return null;
      dims = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    } else if (!canvas || !["ALPH", "ICCP", "EXIF", "XMP "].includes(type) || !size) {
      return null;
    }
    offset = end + (size % 2);
  }
  if (canvas && (!dims || canvas[0] !== dims[0] || canvas[1] !== dims[1])) return null;
  if (!dims || !validSize(dims)) return null;
  return decodesWebp(bytes, ...dims) ? dims : null;
}

function validSize([width, height]: Dimensions): boolean {
  return width >= 1 && height >= 1 && width <= MAX_AVATAR_DIMENSION && height <= MAX_AVATAR_DIMENSION;
}

function dimensionsOf(mime: AvatarMime, bytes: Buffer): [number, number] | null {
  if (mime === "png") return pngDimensions(bytes);
  if (mime === "webp") return webpDimensions(bytes);
  const dims = jpegDimensions(bytes);
  if (!dims || !validSize(dims)) return null;
  try {
    const image = decodeJpeg(bytes, {
      useTArray: true, tolerantDecoding: false, maxMemoryUsageInMB: 8, maxResolutionInMP: 1,
    });
    return image.width === dims[0] && image.height === dims[1] && image.data.length === dims[0] * dims[1] * 4 ? dims : null;
  } catch {
    return null;
  }
}

/**
 * Validate and normalize an avatar. Returns the canonical "mime:base64" string
 * or throws with a user-facing message.
 */
export function validateAvatar(value: unknown): string {
  if (typeof value !== "string") throw new Error("头像数据无效");
  if (value.length > MAX_AVATAR_ENCODED_LENGTH) throw new Error("头像不能超过 8KB");
  const match = AVATAR_PATTERN.exec(value);
  if (!match) throw new Error("头像数据无效");
  const mime = match[1] as AvatarMime;
  const encoded = match[2];
  if (encoded.length % 4 !== 0) throw new Error("头像数据无效");
  const bytes = Buffer.from(encoded, "base64");
  // Canonical base64 only: rejects padding tricks and bits smuggled past the decoder.
  if (bytes.toString("base64") !== encoded) throw new Error("头像数据无效");
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) throw new Error("头像不能超过 8KB");
  const dims = dimensionsOf(mime, bytes);
  if (!dims) throw new Error("头像图片无效，仅支持 PNG、JPEG 或 WebP");
  if (!validSize(dims)) {
    throw new Error(`头像尺寸不能超过 ${MAX_AVATAR_DIMENSION}×${MAX_AVATAR_DIMENSION}`);
  }
  return `${mime}:${encoded}`;
}

/** Like validateAvatar but returns undefined instead of throwing. */
export function tryValidateAvatar(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  try {
    return validateAvatar(value);
  } catch {
    return undefined;
  }
}
