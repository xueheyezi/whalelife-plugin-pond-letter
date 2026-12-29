/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const build = JSON.parse(await readFile(join(root, "dist/BUILD.json"), "utf8"));

function normalizeLicense(value) {
  const text = String(value || "");
  if (/MIT-0/i.test(text)) return "MIT-0";
  if (/BSD-2-Clause/i.test(text)) return "BSD-2-Clause";
  if (/BSD-3-Clause/i.test(text)) return "BSD-3-Clause";
  if (/\bMIT\b/i.test(text)) return "MIT";
  throw new Error(`尚未支持的第三方许可表达式：${text || "（缺失）"}`);
}

function licenseFile(files) {
  const candidates = files.filter((name) => /^(license|licence|copying)/i.test(name));
  return candidates.find((name) => /MIT/i.test(name)) ?? candidates[0];
}

const groups = new Map();
for (const name of build.packages) {
  const dir = join(root, "node_modules", name);
  const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  const license = normalizeLicense(manifest.license);
  const files = await readdir(dir);
  const file = licenseFile(files);
  const text = file ? await readFile(join(dir, file), "utf8") : "";
  const copyright = text
    .split(/\r?\n/)
    .filter((line) => /^\s*(portions\s+)?copyright\b/i.test(line) && !/copyright holders/i.test(line))
    .slice(0, 2)
    .map((line) => line.trim())
    .join(" ");
  if (!groups.has(license)) groups.set(license, { template: text.trim(), packages: [] });
  groups.get(license).packages.push({ name, version: manifest.version, copyright });
}

const lines = [
  "# Third-Party Notices",
  "",
  "鱼塘来信的发行包会打包以下第三方 npm 包（见 `dist/BUILD.json`）。这些组件保持各自原有许可，不属于本项目的 AGPL-3.0-only 许可范围。",
  "",
];

for (const license of ["MIT", "MIT-0", "BSD-2-Clause", "BSD-3-Clause"]) {
  const group = groups.get(license);
  if (!group) continue;
  lines.push(`## ${license}`, "");
  for (const item of group.packages) {
    lines.push(`- \`${item.name}\` ${item.version}${item.copyright ? ` — ${item.copyright}` : ""}`);
  }
  lines.push("", "```text", group.template.replace(/[ \t]+$/gm, ""), "```", "");
}

function appendLicense(title, text) {
  lines.push("## " + title, "", "```text", text.trimEnd().replace(/[ \t]+$/gm, ""), "```", "");
}

// jpeg-js's package license does not cover the decoder's file-level notice.
if (build.codecs.includes("jpeg-js/lib/decoder.js")) {
  const decoder = await readFile(join(root, "node_modules/jpeg-js/lib/decoder.js"), "utf8");
  const notice = decoder.match(/\/\*\s*(Copyright 2011 notmasteryet[\s\S]*?)\*\//)?.[1];
  if (!notice?.includes("Apache License, Version 2.0")) throw new Error("请重新核对 jpeg-js 解码器许可");
  appendLicense("jpeg-js/lib/decoder.js — Apache-2.0", notice);
  appendLicense("Apache License 2.0", await readFile(join(root, "scripts/Apache-2.0.txt"), "utf8"));
}
if (build.codecs.includes("@dusrel/image-webp/codec/webp_dec.wasm")) {
  // https://github.com/webmproject/libwebp/blob/v1.6.0/COPYING
  appendLicense("libwebp 1.6.0 — BSD-3-Clause", await readFile(join(root, "scripts/libwebp-COPYING.txt"), "utf8"));
}
const notices = lines.join("\n").replace(/\r\n/g, "\n");
const fileName = "THIRD_PARTY_NOTICES.md";
if (import.meta.main) {
  await writeFile(join(root, fileName), notices, "utf8");
  console.log("THIRD_PARTY_NOTICES.md 已更新");
} else if ((await readFile(join(root, fileName), "utf8")).replace(/\r\n/g, "\n") !== notices) {
  throw new Error("发行声明有变化，请运行 node scripts/generate-notices.mjs 后重新构建");
}
