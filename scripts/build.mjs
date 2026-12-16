/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const dist = join(root, "dist");

const copies = [
  ["plugin.yaml", "plugin.yaml"],
  ["README.md", "README.md"],
  ["LICENSE", "LICENSE"],
  ["LICENSE-ADDITIONAL", "LICENSE-ADDITIONAL"],
  ["NOTICE.md", "NOTICE.md"],
  ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
  ["web/index.html", "web/index.html"],
  ["web/app.js", "web/app.js"],
  ["web/style.css", "web/style.css"],
];

async function main() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  const result = await build({
    absWorkingDir: root,
    entryPoints: ["index.ts"],
    outfile: join(dist, "main.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    legalComments: "none",
    banner: {
      js: '/*! Copyright (c) 2026 Pond Letter contributors. SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see LICENSE-ADDITIONAL. */\nimport { createRequire as __pondCreateRequire } from "node:module"; const require = __pondCreateRequire(import.meta.url);',
    },
    metafile: true,
    logLevel: "warning",
  });

  await writeFile(
    join(dist, "index.ts"),
    '/*! Copyright (c) 2026 Pond Letter contributors.\n * SPDX-License-Identifier: AGPL-3.0-only\n * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.\n */\n\nexport { apply } from "./main.js";\n',
    "utf8",
  );
  for (const [from, to] of copies) {
    await cp(join(root, from), join(dist, to));
  }

  const inputs = Object.keys(result.metafile?.inputs ?? {}).filter((path) => path.includes("node_modules/"));
  const packages = [...new Set(inputs.map((path) => {
    const match = /node_modules\/(@[^/]+\/[^/]+|[^/]+)/.exec(path);
    return match ? match[1] : "";
  }).filter(Boolean))].sort();
  await writeFile(join(dist, "BUILD.json"), JSON.stringify({ packages }, null, 2) + "\n", "utf8");

  const manifest = await readFile(join(dist, "plugin.yaml"), "utf8");
  if (!/^id:\s*pond-letter\s*$/m.test(manifest) || !/^version:\s*0\.1\.2\s*$/m.test(manifest)) {
    throw new Error("dist/plugin.yaml 的 ID 或版本与构建脚本不一致");
  }
  console.log(`Built ${dist}`);
  console.log(`Bundled packages (${packages.length}): ${packages.join(", ")}`);
}

await main();
