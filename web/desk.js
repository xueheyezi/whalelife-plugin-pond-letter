/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

// Fixed SVG path data only. User-provided text is always assigned via textContent.
const paths = {
  mail: "M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 17V7A2.5 2.5 0 0 1 5 4.5Zm-2 2 8 6a1.65 1.65 0 0 0 2 0l8-6",
  open: "m3 8 8-5a2 2 0 0 1 2 0l8 5v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 1 9 6 9-6M3.5 19l6-5.5M20.5 19l-6-5.5",
  chats: "M5.5 16.4 2.6 18l.8-4.1A7.2 7.2 0 0 1 10 3c4.1 0 7.6 3 7.6 7s-3.5 7-7.6 7a8.3 8.3 0 0 1-4.5-.6ZM8 10h.1m3.8 0h.1M20 11.5a5.1 5.1 0 0 1 .7 6.1l.8 3.1-3.5-1.2a7.4 7.4 0 0 1-6.7-.5",
  friends: "M13.5 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20c0-3.6 3-5.5 7.5-5.5s7.5 2 7.5 5.5M16.5 4.4a3.8 3.8 0 0 1 0 7.2m2 3.3C21 16 22 17.6 22 20",
  pond: "M2 18.5c3.5 2.3 6.5-2.3 10 0s6.5-2.3 10 0M5 12c3 3 10 3 13-2-3-5-10-5-13-2L2 6v8l3-2Zm8-2h.1",
  draft: "M10 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-5M17 3a2.85 2.85 0 0 1 4 4L12 16l-5 1 1-5Zm-1 2 3 3",
  shield: "M12 2.5c2.1 1.5 5.1 2.6 8 3v6.1c0 5-3.9 8.5-8 10-4.1-1.5-8-5-8-10V5.5c2.9-.4 5.9-1.5 8-3Zm-3.5 9.4 2.3 2.3 4.7-4.8",
  settings: "m9.6 3 .5-1h3.8l.6 2.2 2.1.9 2-1 2.6 2.7-1 2.2.8 1.9 1 .5v2.8l-2 .8-.9 2 1 2-2.7 2.2-2.2-1-1.9.7-.5 1.1H10l-.8-2-2-.9-2 1-2.6-2.7 1-2.2-.7-1.9-1.1-.5V10l2-.8.9-2-1-2 2.7-2.1 2.2 1 1-.4ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
  sliders: "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 1",
  card: "M4.5 4.5h15A2.5 2.5 0 0 1 22 7v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17V7a2.5 2.5 0 0 1 2.5-2.5ZM10.7 10.2a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 0 1 4.2 0Zm-5.4 5.4c.9-2.3 5.7-2.3 6.6 0M15 10h4m-4 4h3",
  refresh: "M20.5 10a8.5 8.5 0 0 0-14-4.5L3 9m0-5v5h5m-4.5 5a8.5 8.5 0 0 0 14 4.5L21 15m0 5v-5h-5",
  feather: "M4 21 16 9M6 19l.6-7L15 3.6a4 4 0 1 1 5.6 5.6L16 14h-3l1 2-3 3Z",
  search: "M17.7 10.4a7.3 7.3 0 1 1-14.6 0 7.3 7.3 0 0 1 14.6 0Zm-2.1 5.2 5 5",
  star: "m12 2 3.1 6.3 7 1-5.1 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5.1-5 7-1Z",
  send: "m21.5 2.5-7.3 19-4.1-7.6-7.6-4.1Zm0 0L10 14",
  inbox: "M3 13 6 4h12l3 9v6a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19Zm0 0h5l1.6 3h4.8l1.6-3h5",
  sort: "M7 4v16l-4-4M10 6h10m-10 5h7m-7 5h4",
  check: "m4 12 5 5L20 6",
  read: "m1.7 12 5 5 10-11m-5 10 1.6 1.6 9-10",
  up: "m5 15 7-7 7 7",
  down: "m5 9 7 7 7-7",
  next: "m9 5 7 7-7 7",
  prev: "m15 5-7 7 7 7",
  back: "M20.5 12h-17m7-7-7 7 7 7",
  arrow: "M3.5 12h17m-7-7 7 7-7 7",
  plus: "M12 4v16M4 12h16",
  close: "M6 6l12 12m0-12L6 18",
  reply: "m10 5-7.5 6.5L10 18v-4c5.4 0 9.2 1.8 11.5 5-1.1-7.6-4.8-10-11.5-10Z",
  flag: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7",
  lock: "M7 10V8a5 5 0 0 1 10 0v2M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm6 4v3",
  edit: "m16 4 4 4m-3-5a2.9 2.9 0 0 1 4 4L8 20l-5 1 1-5Z",
  bell: "M12 3c-5 0-6.5 4-6.5 8L3 17h18l-2.5-6C18.5 7 17 3 12 3M10 20a2.5 2.5 0 0 0 4 0",
  font: "M3 19 8.5 5 14 19M5 14h7m4-2c5-2 5 0 5 3v4m0-4c-7-1-7 6 0 3",
  smile: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 10h.1m5.9 0h.1M8 14.5c1 3 7 3 8 0",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5m0-9v.1",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon icon-" + name);
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

// Avatars exchanged during the friend handshake are raster images only. Re-check the
// shape here as defense in depth: the page must never turn untrusted text into a URL.
const AVATAR_PATTERN = /^(png|jpeg|webp):([A-Za-z0-9+/]+={0,2})$/;
const AVATAR_MIMES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
const MAX_AVATAR_DATA_URL = 5 + 10924;
let avatars = new Map();

export function isSafeAvatar(value) {
  if (typeof value !== "string" || value.length > MAX_AVATAR_DATA_URL) return false;
  const match = AVATAR_PATTERN.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  try {
    if (atob(match[2]).length > 8192) return false;
  } catch {
    return false;
  }
  return true;
}

export function avatarDataUrl(value) {
  if (!isSafeAvatar(value)) return null;
  const sep = value.indexOf(":");
  return "data:" + AVATAR_MIMES[value.slice(0, sep)] + ";base64," + value.slice(sep + 1);
}

export function setAvatars(map) {
  avatars = new Map();
  if (!map || typeof map !== "object") return;
  for (const [code, value] of Object.entries(map)) {
    if (isSafeAvatar(value)) avatars.set(code, value);
  }
}

function fishNumber(code) {
  return Array.from(code || "").reduce((n, c) => (31 * n + c.charCodeAt(0)) >>> 0, 0) % 9;
}

export function avatar(code, custom = avatars.get(code)) {
  const span = document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  const src = custom ? avatarDataUrl(custom) : null;
  if (src) {
    span.className = "avatar has-image";
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    img.decoding = "async";
    // Bytes can pass the header checks yet fail to decode; fall back to the fish color.
    img.addEventListener("error", () => {
      span.className = "avatar fish-" + fishNumber(code);
      img.remove();
    }, { once: true });
    span.append(img);
    return span;
  }
  span.className = "avatar fish-" + fishNumber(code);
  return span;
}

export function sticker(name) {
  const span = document.createElement("span");
  span.className = "sticker " + name;
  span.setAttribute("aria-hidden", "true");
  return span;
}

export function decorate(root = document) {
  root.querySelectorAll("[data-icon]").forEach((node) => {
    if (!node.querySelector(".icon")) node.prepend(icon(node.dataset.icon));
  });
}

export function counter(node, total) {
  node.textContent = total > 99 ? "99+" : (total ? String(total) : "");
  node.hidden = !total;
}

export function promptAction(message, { title = "确认操作", accept = "确定", cancel = "取消", alternative = "", danger = false } = {}) {
  const dialog = document.getElementById("confirm-dialog");
  if (dialog.open) return Promise.resolve(false);
  dialog.querySelector("h2").textContent = title;
  dialog.querySelector("p").textContent = message;
  const confirmButton = dialog.querySelector('[value="ok"]');
  confirmButton.textContent = accept;
  confirmButton.className = "btn " + (danger ? "destructive" : "primary");
  const cancelButton = dialog.querySelector('[value="cancel"]');
  cancelButton.textContent = cancel;
  cancelButton.hidden = !cancel;
  const other = dialog.querySelector('[value="discard"]');
  other.textContent = alternative;
  other.hidden = !alternative;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "discard" ? "discard" : dialog.returnValue === "ok"), { once: true });
  });
}
