/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

/**
 * Integration test against a real WhaleLife Linux image:
 *   - build dist/ with the local toolchain;
 *   - copy dist/ into <temp>/plugins/pond-letter (the data volume mounted at /app);
 *   - start the WhaleLife image, log in, and verify the plugin page/API/settings work.
 *
 * Environment:
 *   WHALELIFE_IMAGE   image to run (default: docker.lan/whalelife:latest)
 *   WHALELIFE_TEST_PASSWORD  web password for the temporary instance (default: random)
 */
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const image = process.env.WHALELIFE_IMAGE || "docker.lan/whalelife:latest";
const password = process.env.WHALELIFE_TEST_PASSWORD || randomBytes(12).toString("hex");
const container = `wl-pond-test-${process.pid}-${Date.now().toString(36)}`;

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: root,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    ...options,
  });
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitFor(check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(500);
  }
  throw new Error(`等待超时：${lastError?.message ?? "服务未就绪"}`);
}

function dockerLogs() {
  const result = run("docker", ["logs", container], { capture: true });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
}

async function main() {
  // Always build the bundled dist that WhaleLife loads (plugins normally ship dist/main.js).
  const built = run(process.execPath, [join(root, "scripts", "build.mjs")], { capture: true });
  if (built.status !== 0) {
    process.stderr.write(built.stdout ?? "");
    process.stderr.write(built.stderr ?? "");
    throw new Error("插件构建失败");
  }

  const dataDir = await mkdtemp(join(tmpdir(), "wl-pond-letter-"));
  const pluginDir = join(dataDir, "plugins", "pond-letter");
  await mkdir(pluginDir, { recursive: true });
  await cp(join(root, "dist"), pluginDir, { recursive: true });

  const port = await freePort();
  const volume = `${dataDir.replaceAll("\\", "/")}:/app`;
  const started = run("docker", [
    "run", "-d", "--name", container,
    "-p", `127.0.0.1:${port}:9270`,
    "-e", "WHALELIFE_WEB_HOST=0.0.0.0",
    "-e", "WHALELIFE_WEB_PORT=9270",
    "-e", `WHALELIFE_WEB_PASSWORD=${password}`,
    "-v", volume,
    "--security-opt", "no-new-privileges:true",
    image,
  ], { capture: true });
  if (started.status !== 0) {
    throw new Error(`启动 WhaleLife 容器失败：${(started.stderr || started.stdout || "").trim()}`);
  }

  const base = `http://127.0.0.1:${port}`;
  let cookie = "";
  try {
    await waitFor(async () => {
      const state = run("docker", ["inspect", "-f", "{{.State.Running}}", container], { capture: true });
      if ((state.stdout ?? "").trim() !== "true") {
        throw new Error(`容器提前退出：\n${dockerLogs().slice(-2000)}`);
      }
      const login = await fetch(base + "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!login.ok) return false;
      const setCookie = login.headers.get("set-cookie");
      if (!setCookie) return false;
      cookie = setCookie.split(";")[0];
      return true;
    });

    const headers = { Cookie: cookie };
    const page = await fetch(base + "/plugins/pond-letter/inbox", { headers });
    if (page.status !== 200) throw new Error(`插件页面返回 HTTP ${page.status}`);
    const html = await page.text();
    if (!html.includes("鱼塘来信")) throw new Error("插件页面内容异常");

    const script = await fetch(base + "/plugins/pond-letter/app.js", { headers });
    if (script.status !== 200) throw new Error(`插件脚本返回 HTTP ${script.status}`);

    const stateRes = await fetch(base + "/plugins/pond-letter/api/state", { headers });
    const stateBody = await stateRes.json();
    if (!stateRes.ok || !stateBody?.ok) throw new Error(`state 接口失败：${JSON.stringify(stateBody).slice(0, 300)}`);
    const code = stateBody.state?.identity?.code;
    if (typeof code !== "string" || !/^wl-[a-z0-9]{10}$/.test(code)) {
      throw new Error(`鱼码未生成：${code}`);
    }

    // Exercise persistence through the mounted data volume (fake mailbox settings; no network call).
    const saveRes = await fetch(base + "/plugins/pond-letter/api/settings", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "pond-letter-test@qq.com",
        displayName: "测试鱼",
        authCode: "fake-auth-code-for-container-test",
      }),
    });
    const saveBody = await saveRes.json();
    if (!saveRes.ok || !saveBody?.ok) throw new Error(`保存设置失败：${JSON.stringify(saveBody).slice(0, 300)}`);
    if (saveBody.state?.configured !== true) throw new Error("设置保存后 configured 应为 true");
    if (!String(saveBody.state?.identity?.friendCard || "").startsWith("WLF1.")) {
      throw new Error("设置 QQ 邮箱后未生成好友卡");
    }
    const persisted = JSON.parse(await readFile(join(pluginDir, "data", "settings.json"), "utf8"));
    if (persisted.email !== "pond-letter-test@qq.com") throw new Error("settings.json 未写入插件 data 目录");
    const identity = JSON.parse(await readFile(join(pluginDir, "data", "identity.json"), "utf8"));
    if (typeof identity.privateKey !== "string" || !identity.privateKey) throw new Error("identity.json 未生成");

    const logs = dockerLogs();
    if (!logs.includes("鱼塘来信已加载") || !logs.includes('"id":"pond-letter"')) {
      throw new Error(`宿主日志中未看到插件加载成功：\n${logs.slice(-2000)}`);
    }
    const errors = logs.split(/\r?\n/).filter((line) => line.includes("[ERROR]"));
    if (errors.length) throw new Error(`容器日志出现 ERROR：\n${errors.slice(-10).join("\n")}`);

    console.log(JSON.stringify({
      ok: true,
      image,
      container,
      hostPort: port,
      pluginId: "pond-letter",
      fishCode: saveBody.state.identity.code,
      checks: ["plugin page", "plugin script", "state API", "settings persistence", "WL host logs"],
    }, null, 2));
  } finally {
    run("docker", ["rm", "-f", container], { capture: true });
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error?.message ?? String(error));
  process.exit(1);
});
