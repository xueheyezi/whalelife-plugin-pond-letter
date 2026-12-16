/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  fingerprintPublicKey,
  generateModerationKeyPair,
  signSanctionList,
  verifySanctionList,
} from "../src/moderation.ts";

function usage(): never {
  console.error(
    [
      "用法：",
      "  node scripts/sanction-tool.ts keygen <私钥文件>",
      "  node scripts/sanction-tool.ts sign <私钥文件> <名单载荷 JSON> <输出文件>",
      "  node scripts/sanction-tool.ts verify <维护者公钥> <签名名单 JSON> [ISO 时间]",
    ].join("\n"),
  );
  process.exit(2);
}

async function keygen(target: string): Promise<void> {
  const key = generateModerationKeyPair();
  const path = resolve(target);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ version: 1, createdAt: new Date().toISOString(), ...key }, null, 2) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
  console.log(JSON.stringify({ publicKey: key.publicKey, fingerprint: key.fingerprint }, null, 2));
  console.log(`私钥已写入：${path}`);
}

async function loadPrivateKey(path: string): Promise<string> {
  const parsed = JSON.parse(await readFile(resolve(path), "utf8")) as { privateKey?: unknown };
  if (typeof parsed.privateKey !== "string" || !parsed.privateKey) throw new Error("私钥文件中缺少 privateKey");
  return parsed.privateKey;
}

async function sign(privateKeyPath: string, payloadPath: string, outputPath: string): Promise<void> {
  const privateKey = await loadPrivateKey(privateKeyPath);
  const payload = JSON.parse(await readFile(resolve(payloadPath), "utf8")) as unknown;
  const signed = signSanctionList(payload, privateKey);
  const target = resolve(outputPath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(signed, null, 2) + "\n", "utf8");
  console.log(`已签名 ${signed.payload.entries.length} 条处置记录，版本 ${signed.payload.version}：${target}`);
}

async function verify(publicKeyOrFile: string, signedPath: string, now?: string): Promise<void> {
  let publicKey = publicKeyOrFile;
  if (/[\\/]/.test(publicKeyOrFile)) {
    const parsed = JSON.parse(await readFile(resolve(publicKeyOrFile), "utf8")) as { publicKey?: unknown };
    if (typeof parsed.publicKey !== "string") throw new Error("密钥文件中缺少 publicKey");
    publicKey = parsed.publicKey;
  }
  const text = await readFile(resolve(signedPath), "utf8");
  const payload = verifySanctionList(text, publicKey, now);
  console.log(
    JSON.stringify(
      {
        valid: true,
        version: payload.version,
        generatedAt: payload.generatedAt,
        entries: payload.entries.length,
        fingerprint: fingerprintPublicKey(publicKey),
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "keygen" && args.length === 1) return keygen(args[0]);
  if (command === "sign" && args.length === 3) return sign(args[0], args[1], args[2]);
  if (command === "verify" && (args.length === 2 || args.length === 3)) return verify(args[0], args[1], args[2]);
  usage();
}

await main();
