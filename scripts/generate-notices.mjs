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

for (const license of ["MIT", "MIT-0", "BSD-2-Clause"]) {
  const group = groups.get(license);
  if (!group) continue;
  lines.push(`## ${license}`, "");
  for (const item of group.packages) {
    lines.push(`- \`${item.name}\` ${item.version}${item.copyright ? ` — ${item.copyright}` : ""}`);
  }
  lines.push("", "```text", group.template, "```", "");
}

await writeFile(join(root, "THIRD_PARTY_NOTICES.md"), lines.join("\n"), "utf8");
console.log("THIRD_PARTY_NOTICES.md 已更新");
