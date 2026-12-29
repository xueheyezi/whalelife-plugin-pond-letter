/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WEB_ASSETS } from "../src/web-assets.ts";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const dist = join(root, "dist");

const copies = [
  ["plugin.yaml", "plugin.yaml"],
  ["README.md", "README.md"],
  ["LICENSE", "LICENSE"],
  ["LICENSE-ADDITIONAL", "LICENSE-ADDITIONAL"],
  ["NOTICE.md", "NOTICE.md"],
  ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
  ...Object.keys(WEB_ASSETS).map((name) => [`web/${name}`, `web/${name}`]),
];

async function main() {
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const sourceManifest = await readFile(join(root, "plugin.yaml"), "utf8");
  const sourceId = /^id:\s*(\S+)\s*$/m.exec(sourceManifest)?.[1];
  const sourceVersion = /^version:\s*(\S+)\s*$/m.exec(sourceManifest)?.[1];
  if (sourceId !== "pond-letter") {
    throw new Error(`plugin.yaml 的 ID 不是 pond-letter：${sourceId ?? "(空)"}`);
  }
  if (!sourceVersion || packageJson.version !== sourceVersion) {
    throw new Error(`package.json 版本 ${packageJson.version ?? "(空)"} 与 plugin.yaml 版本 ${sourceVersion ?? "(空)"} 不一致`);
  }

  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  const webpBinary = "@dusrel/image-webp/codec/webp_dec.wasm";
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["index.ts"],
    outfile: join(dist, "main.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    legalComments: "none",
    define: {
      WEBP_DECODER_BASE64: JSON.stringify((await readFile(join(root, "node_modules", webpBinary))).toString("base64")),
    },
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

  const inputs = Object.values(result.metafile.outputs).flatMap(output =>
    Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([path]) => path));
  const packages = [...new Set(inputs.map((path) => {
    const match = /node_modules\/(@[^/]+\/[^/]+|[^/]+)/.exec(path);
    return match ? match[1] : "";
  }).filter(Boolean))].sort();
  const codecs = inputs.filter(path => /^node_modules\/(jpeg-js|@dusrel\/image-webp)\//.test(path))
    .map(path => path.slice("node_modules/".length));
  codecs.push(webpBinary);
  if (!codecs.includes("jpeg-js/lib/decoder.js") || !codecs.includes("@dusrel/image-webp/codec/webp_dec.js") ||
      codecs.some(path => /encoder|webp_enc/.test(path))) throw new Error("头像解码器构建清单异常");
  await writeFile(join(dist, "BUILD.json"), JSON.stringify({ packages, codecs }, null, 2) + "\n", "utf8");
  await import("./generate-notices.mjs");

  const manifest = await readFile(join(dist, "plugin.yaml"), "utf8");
  if (!new RegExp(`^id:\\s*${sourceId}\\s*$`, "m").test(manifest)
      || !new RegExp(`^version:\\s*${sourceVersion.replaceAll(".", "\\.")}\\s*$`, "m").test(manifest)) {
    throw new Error("dist/plugin.yaml 的 ID 或版本与源码清单不一致");
  }
  console.log(`Built ${dist}`);
  console.log(`Bundled packages (${packages.length}): ${packages.join(", ")}`);
}

await main();
