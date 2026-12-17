import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as vm from "node:vm";
import { PondService } from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { fakeContext, MemoryFiles, MemoryTransport } from "./helpers.ts";

test("服务端往来时间线与前端侧栏统一按本地观察时间排序", async () => {
  const files = new MemoryFiles();
  const friendCode = "wl-friend0001";
  const rawLetters = [
    {
      id: "l_in_late_sent",
      direction: "in",
      fromEmail: "friend@qq.com",
      fromName: "鱼友",
      fromCode: friendCode,
      toEmail: "self@qq.com",
      toName: "我",
      toCode: "wl-self000001",
      subject: "",
      body: "发送时间晚于观察时间，但收到时间较早。",
      sentAt: "2026-01-01T10:10:00.000Z",
      receivedAt: "2026-01-01T10:01:00.000Z",
      status: "received",
    },
    {
      id: "l_in",
      direction: "in",
      fromEmail: "friend@qq.com",
      fromName: "鱼友",
      fromCode: friendCode,
      toEmail: "self@qq.com",
      toName: "我",
      toCode: "wl-self000001",
      subject: "",
      body: "最新收到的信。",
      sentAt: "2026-01-01T10:00:00.000Z",
      receivedAt: "2026-01-01T10:05:00.000Z",
      status: "received",
    },
    {
      id: "l_out_tie",
      direction: "out",
      fromEmail: "self@qq.com",
      fromName: "我",
      fromCode: "wl-self000001",
      toEmail: "friend@qq.com",
      toName: "鱼友",
      toCode: friendCode,
      subject: "",
      body: "与较早来信同一观察时间的去信。",
      sentAt: "2026-01-01T09:50:00.000Z",
      receivedAt: "2026-01-01T10:30:00.000Z",
      status: "sent",
    },
    {
      id: "l_in_early",
      direction: "in",
      fromEmail: "friend@qq.com",
      fromName: "鱼友",
      fromCode: friendCode,
      toEmail: "self@qq.com",
      toName: "我",
      toCode: "wl-self000001",
      subject: "",
      body: "较早收到的信。",
      sentAt: "2026-01-01T09:10:00.000Z",
      receivedAt: "2026-01-01T09:50:00.000Z",
      status: "received",
    },
    {
      id: "l_out",
      direction: "out",
      fromEmail: "self@qq.com",
      fromName: "我",
      fromCode: "wl-self000001",
      toEmail: "friend@qq.com",
      toName: "鱼友",
      toCode: friendCode,
      subject: "",
      body: "观察时间在中间的已寄出信件。",
      sentAt: "2026-01-01T10:03:00.000Z",
      receivedAt: "2026-01-01T10:20:00.000Z",
      status: "sent",
    },
  ];
  await files.config.save("state.json", {
    version: 1,
    friends: [{
      code: friendCode,
      email: "friend@qq.com",
      name: "鱼友",
      publicKey: "test-public-key",
      addedAt: "2026-01-01T09:00:00.000Z",
      autoSend: null,
    }],
    letters: rawLetters,
  });
  const ctx = fakeContext(files);
  const store = new PondStore(ctx);
  await store.load();
  const service = new PondService(ctx, store, new MemoryTransport());

  const source = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
  const instrumented = source.replace(
    /\ninit\(\);\s*$/,
    `\nglobalThis.__pondTimelineTest = {
      observedLetterTime,
      compareConversationDescending,
      orderedConversationLetters,
      buildConversationEntries,
      setState(value) { state = value; },
    };\n`,
  );
  assert.notEqual(instrumented, source, "测试入口应成功替换页面初始化调用");
  const sandbox: Record<string, any> = { console, setTimeout, clearTimeout };
  sandbox.globalThis = sandbox;
  vm.runInContext(instrumented, vm.createContext(sandbox));
  const frontend = sandbox.__pondTimelineTest;

  const state = store.getState();
  const summarize = (letter: (typeof rawLetters)[number]) => ({
    ...letter,
    preview: letter.body.slice(0, 80),
  });
  frontend.setState({
    friends: state.friends,
    letters: {
      inbox: rawLetters.filter((letter) => letter.direction === "in").map(summarize),
      outbox: rawLetters.filter((letter) => letter.direction === "out").map(summarize),
    },
  });

  const expectedOrder = [
    "l_in_early",
    "l_out_tie",
    "l_in_late_sent",
    "l_out",
    "l_in",
  ];
  const serverConversation = await service.readConversation(friendCode, { markRead: false });
  assert.deepEqual(serverConversation.letters.map((letter) => letter.id), expectedOrder);
  assert.deepEqual(
    Array.from(
      frontend.orderedConversationLetters(state.letters),
      (letter: any) => letter.id,
    ),
    expectedOrder,
    "前端时间线应使用与服务端一致的本地观察时间排序",
  );
  const entries = frontend.buildConversationEntries();
  const entry = entries.find((item: any) => item.code === friendCode);
  assert.ok(entry);
  assert.equal(entry.latest.id, "l_in", "侧栏最新来信应按观察时间计算");
  assert.equal(entry.latest.id, serverConversation.letters.at(-1)!.id);
  assert.equal(
    frontend.observedLetterTime(rawLetters.find((letter) => letter.id === "l_in_late_sent")),
    "2026-01-01T10:01:00.000Z",
    "收件应优先使用 receivedAt",
  );
  assert.equal(
    frontend.observedLetterTime(rawLetters.find((letter) => letter.id === "l_out")),
    "2026-01-01T10:03:00.000Z",
    "发件应优先使用 sentAt",
  );
});
