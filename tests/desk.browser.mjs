/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { consoleFixture, mailboxFiles, incoming, outgoing, peer } from "./console-fixture.ts";

const people = [
  peer,
  { ...peer, code: "wl-deepsea002", name: "小蓝", remark: "", email: "blue@qq.com" },
  { ...peer, code: "wl-osmanthus3", name: "桂花糖", remark: "", email: "flower@qq.com" },
  { ...peer, code: "wl-nightsky04", name: "星野", remark: "", email: "sky@qq.com" },
  { ...peer, code: "wl-orca000005", name: "团团", remark: "年糕", email: "rice@qq.com" },
  { ...peer, code: "wl-island0006", name: "南屿", remark: "", email: "island@qq.com" },
];
const texts = [
  "今天沿着海岸走了好久，捡到一枚像月亮一样的贝壳。\n\n把它放在耳边，还能听见一点潮水的声音。下次见面送给你，好不好？",
  "趁着日落去海边散步吧！听说今天会有粉色的云。", "新做的桂花糖已经装罐了，给你留了一小瓶。", "今晚有流星雨，别忘了抬头看呀。", "猜猜今天食堂的米饭是什么形状的？", "小岛上的灯塔终于修好了。",
  "我把那张照片洗出来了，海水是很漂亮的蓝。", "新发现了一处可以看海的秘密基地。", "下次一起去捡贝壳呀！",
];

async function demoFiles() {
  const files = await mailboxFiles();
  const when = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const inbox = texts.map((body, i) => {
    const f = people[i % people.length];
    return { ...incoming, id: "letter_" + i, fromName: f.name, fromEmail: f.email, fromCode: f.code,
      sentAt: when(3 + i * i * 37), receivedAt: when(2 + i * i * 37), body,
      readAt: i === 0 || i === 1 || i === 3 ? undefined : when(1),
      starred: i === 1 || i === 4,
      ...(i === 3 ? { pondName: "晚风小队", pondId: "p_1", members: [f, peer].map(({ code, name }) => ({ code, name })) } : {}),
    };
  });
  await files.config.save("state.json", {
    version: 1, friends: people, lastPollAt: when(1), letters: [
      incoming, ...inbox,
      { ...outgoing, id: "l_paper", sentAt: when(67), body: "看到了！像棉花糖一样。", pondName: undefined },
      { ...outgoing, sentAt: when(870), toCode: people[1].code, toName: people[1].name, toEmail: people[1].email },
    ],
    ponds: [{ id: "p_1", name: "晚风小队", memberCodes: [people[3].code, peer.code], createdAt: when(1300) }],
    drafts: [{ id: "d_shell", status: "pending", createdBy: "fish", toType: "friend", toId: peer.code,
      toName: peer.name, createdAt: when(10), body: "当然好呀，我也要送你一封手写的信！", subject: "" }],
  });
  return files;
}

async function desk(t, width = 1230, height = 806, files) {
  const fixture = await consoleFixture(t, files || await demoFiles());
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: process.env.CHROME_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN", colorScheme: "light" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(3200);
  await page.route("**/*", (route) => route.request().url().startsWith(fixture.base)
    ? route.continue() : route.abort());
  await page.goto(fixture.base + "inbox");
  await page.waitForFunction(() => document.querySelector("#fish-code")?.textContent?.startsWith("wl-"));
  t.after(() => assert.deepEqual(errors, []));
  const shot = async (name) => {
    if (!process.env.POND_SCREENSHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.POND_SCREENSHOTS, name + ".png"), animations: "disabled" });
  };
  return { ...fixture, page, shot };
}

test("大肥鱼信箱首页使用本机插画，收件数与待确认数正确，打开页面不自动读信", async (t) => {
  const { page, shot, service } = await desk(t);
  await shot("home");
  assert.equal(await page.locator("#mail-home img").evaluate((img) => img.naturalWidth > 600), true);
  assert.equal(await page.locator('[data-tab="mail"] .counter').innerText(), "4");
  assert.equal(await page.locator('[data-tab="drafts"] .counter').innerText(), "1");
  assert.equal((await service.unreadCount()).unread, 4);
  await page.getByRole("tab", { name: /信箱/ }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.getByRole("tab", { name: /往来/ }).getAttribute("aria-selected"), "true");
});

async function noOverflow(page, label) {
  const dimensions = await page.evaluate(() => {
    const root = document.documentElement;
    return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
  });
  assert.deepEqual(dimensions, [0, 0], label + " 出现了整页溢出");
}

test("桌面信箱左右分栏，手机信箱控件可见，图标与头像本地加载", async (t) => {
  const { page, shot } = await desk(t);
  const left = await page.locator(".mail-sidebar").boundingBox();
  const right = await page.locator("#mail-home").boundingBox();
  assert.ok(left.x + left.width <= right.x);
  assert.ok(await page.locator("#mail-list .avatar").count() > 0);
  for (const [width, height] of [[1380, 850], [1010, 618], [800, 540], [670, 600], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await noOverflow(page, String(width));
    const list = await page.locator("#mail-scroll").boundingBox();
    assert.ok(list.height >= 160, String(width));
    assert.ok((await page.locator("#mail-home").boundingBox()).height >= 88, String(width) + " 插画不可见");
    await shot("mail-" + width);
  }
});

test("按正文筛选、切换星标、按结果标记已读并撤销，搜索不会泄露进网址", async (t) => {
  const { page, service, shot } = await desk(t);
  const search = page.getByRole("searchbox", { name: "搜索信件" });
  await page.keyboard.press("/");
  assert.equal(await search.evaluate((input) => input === document.activeElement), true);
  await search.fill("windmill");
  await page.locator(".mail-preview mark").waitFor();
  assert.equal(await page.locator(".mail-item").count(), 1);
  assert.ok(!page.url().includes("windmill"));
  await shot("search");
  await page.getByRole("button", { name: "添加星标" }).click();
  await page.getByRole("button", { name: "取消星标" }).waitFor();
  assert.equal((await service.unreadCount()).unread, 4);
  await page.locator("#read-all").click();
  await page.getByRole("button", { name: "撤销" }).waitFor();
  assert.equal((await service.unreadCount()).unread, 3);
  await page.getByRole("button", { name: "撤销" }).click();
  await page.locator(".mail-row.unread").waitFor();
  assert.equal((await service.unreadCount()).unread, 4);
  await page.locator("#view-starred-btn").click();
  await search.fill("");
  assert.equal(await page.locator(".mail-item").count(), 3);
  await search.fill("不存在的关键词");
  await page.locator("#mail-empty .find").waitFor();
  await page.getByRole("button", { name: "清除筛选" }).click();
  assert.equal(await page.locator(".mail-item").count(), 3);
});

test("拆信、翻页和恢复未读都尊重当前选择，手机返回保持列表位置", async (t) => {
  const { page, service, shot } = await desk(t);
  await page.locator("#home-open").click();
  await page.locator("#detail-body").getByText("把它放在耳边", { exact: false }).waitFor();
  await page.locator('#detail-tools [aria-label="标为未读"]').waitFor();
  assert.equal((await service.unreadCount()).unread, 3);
  await shot("reading");
  await page.getByRole("button", { name: "标为未读" }).click();
  await page.getByRole("button", { name: "标为已读" }).waitFor();
  assert.equal((await service.unreadCount()).unread, 4);
  await page.getByRole("button", { name: "下一封" }).click();
  await page.locator("#detail-body").filter({ hasText: "趁着日落去海边散步吧！" }).waitFor();
  assert.equal((await service.unreadCount()).unread, 3);
  await page.locator("#view-outbox-btn").click();
  assert.ok(!await page.locator("#letter-detail").isVisible());
  await page.locator("#view-inbox-btn").click();
  await page.setViewportSize({ width: 375, height: 670 });
  await page.locator("#mail-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
  const previous = await page.locator("#mail-scroll").evaluate((node) => node.scrollTop);
  await page.locator(".mail-item").last().click();
  await page.locator("#detail-body").waitFor();
  assert.ok(!await page.locator(".mail-sidebar").isVisible());
  await noOverflow(page, "手机读信");
  await shot("reading-mobile");
  await page.locator("#detail-close-btn").click();
  await page.locator("#mail-list").waitFor();
  assert.equal(await page.locator("#mail-scroll").evaluate((node) => node.scrollTop), previous);
  assert.ok(await page.locator(".mail-item").last().evaluate((item) => document.activeElement === item));
});

test("回信可看原文并存为私人草稿，重载续写和确认寄出均保留正确收信人", async (t) => {
  const { page, shot, transport, api } = await desk(t);
  await page.locator("#home-open").click();
  await page.getByRole("button", { name: "回信", exact: true }).click();
  await page.getByRole("dialog", { name: "回信" }).waitFor();
  const body = page.locator("#compose-body");
  assert.ok(await page.locator("#compose-to").isDisabled());
  await page.getByText("查看原信", { exact: false }).click();
  assert.match(await page.locator("#compose-quote pre").innerText(), /捡到一枚/);
  await body.fill("那就说好啦！我给你留一粒小星星。");
  await shot("writing");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "继续编辑" }).click();
  assert.match(await body.inputValue(), /小星星/);
  await page.locator("#compose-save-btn").click();
  await page.locator("#compose-panel").waitFor({ state: "hidden" });
  assert.equal(transport.mailboxes.size, 0);
  await page.reload();
  await page.locator("#nav-drafts").click();
  await page.getByRole("button", { name: "续写", exact: true }).click();
  await body.waitFor();
  assert.equal(await body.inputValue(), "那就说好啦！我给你留一粒小星星。");
  assert.equal(await page.locator("#compose-to").inputValue(), "friend:" + peer.code);
  await page.locator("#compose-send-btn").click();
  await page.locator("#compose-panel").waitFor({ state: "hidden" });
  const sent = transport.mailboxes.get(peer.email);
  assert.equal(sent?.length, 1);
  assert.equal(sent[0].text, "那就说好啦！我给你留一粒小星星。");
  assert.equal((await api("state")).state.compositions.length, 0);
});

test("各页在深色和浅色、桌面与窄屏下均可操作，表单没有横向溢出", async (t) => {
  const { page, shot } = await desk(t);
  const issues = [];
  for (const [width, height, colorScheme] of [[1120, 748, "light"], [375, 720, "dark"], [320, 568, "light"], [815, 470, "dark"]]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    for (const tab of ["mail", "conversations", "friends", "ponds", "drafts", "security", "settings"]) {
      await page.locator("#nav-" + tab).click();
      await page.locator("#tab-" + tab).waitFor();
      if (width !== 320) await shot(tab + "-" + width);
      const extra = await page.evaluate(() => {
        return Array.from(document.querySelectorAll("html, .topbar, .tabs, .tab-panel.active, .tab-panel.active .card, .tab-panel.active .scroll, .tab-panel.active form, .tab-panel.active .item-card"))
          .filter((element) => element.clientWidth && element.scrollWidth - element.clientWidth > 1)
          .map((element) => (element.id || element.className) + " " + (element.scrollWidth - element.clientWidth));
      });
      if (extra.length) issues.push([width, tab, extra]);
    }
  }
  assert.deepEqual(issues, []);
});

test("从往来筛选正文再回信不离开当前鱼友，窄屏可返回，静默刷新不会吞掉新未读", async (t) => {
  const { page, shot, api } = await desk(t);
  await page.locator("#nav-conversations").click();
  await page.locator(".conversation-item").first().click();
  await page.locator(".timeline-bubble").first().waitFor();
  await shot("timeline");
  const search = page.getByRole("searchbox", { name: "查找往来正文" });
  await search.fill("贝壳");
  assert.equal(await page.locator(".timeline-bubble:visible").count(), 1);
  await page.getByRole("button", { name: "回信", exact: true }).click();
  await page.locator("#compose-body").waitFor();
  await page.locator("#compose-cancel-btn").click();
  assert.equal(await page.locator("#nav-conversations").getAttribute("aria-selected"), "true");
  await page.setViewportSize({ width: 352, height: 698 });
  await shot("timeline-mobile");
  await page.locator("#nav-friends").click();
  await api("letters-mark", { action: "unread", ids: ["letter_0"] });
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/conversation?") && r.url().includes("markRead=0")),
    page.locator("#nav-conversations").click(),
  ]);
  assert.equal((await api("state")).state.letters.inbox.find((item) => item.id === "letter_0").readAt, undefined);
  await page.getByRole("button", { name: "返回鱼友列表" }).click();
  assert.ok(await page.locator(".conversation-sidebar").isVisible());
  await noOverflow(page, "往来");
});

test("鱼友名册支持查备注、直接写信、跳转往来和返回修改备注，输入不被刷新覆盖", async (t) => {
  const { page, shot, api } = await desk(t);
  await page.locator("#nav-friends").click();
  await shot("friends");
  const search = page.getByRole("searchbox", { name: "查找鱼友" });
  await search.fill("风铃");
  assert.equal(await page.locator(".friend-card:visible").count(), 1);
  await page.locator(".friend-card:visible").getByText("写信", { exact: true }).click();
  await page.locator("#compose-body").waitFor();
  assert.equal(await page.locator("#compose-to").inputValue(), "friend:" + peer.code);
  await page.locator("#compose-cancel-btn").click();
  await page.locator(".friend-card:visible").getByText("查看往来").click();
  await page.locator("#conversation-actions").getByRole("button", { name: "编辑备注" }).click();
  const remark = page.getByRole("textbox", { name: /给 海盐 添加本地备注/ });
  await remark.fill("海边的风铃");
  await page.locator("#poll-btn").click();
  await page.getByText("没有新信", { exact: true }).waitFor();
  assert.equal(await remark.inputValue(), "海边的风铃");
  await page.getByRole("button", { name: "保存备注" }).click();
  await page.locator(".friend-card .item-title").filter({ hasText: "海边的风铃" }).waitFor();
  assert.equal((await api("state")).state.friends[0].remark, "海边的风铃");
  await page.getByRole("button", { name: "添加鱼友" }).click();
  await page.locator("#friend-card-input").waitFor();
  await shot("add-friend");
});

test("建塘时跨搜索保留已选成员，群发可取消，二次确认后才向两位鱼友投递", async (t) => {
  const { page, shot, transport } = await desk(t);
  await page.locator("#nav-ponds").click();
  const search = page.getByRole("searchbox", { name: "搜索鱼塘成员" });
  await page.locator("#pond-name").fill("海边邮局");
  for (const name of ["海盐", "桂花糖"]) {
    await search.fill(name);
    await page.locator("#pond-members label:visible").getByRole("checkbox").check();
  }
  assert.equal(await page.locator("#pond-selected").innerText(), "已选 2 / 19");
  await page.locator("#pond-save-btn").click();
  const pond = page.locator("#ponds-list .card").filter({ hasText: "海边邮局" });
  await pond.waitFor();
  await shot("ponds");
  await pond.getByRole("button", { name: "寄塘信" }).click();
  await page.locator("#compose-body").fill("今天一起去海边！");
  assert.match(await page.locator("#compose-to-hint").innerText(), /实际投递 2 位/);
  await page.locator("#compose-send-btn").click();
  await page.locator('#confirm-dialog button[value="cancel"]').click();
  assert.equal(transport.mailboxes.size, 0);
  await page.locator("#compose-send-btn").click();
  await page.getByRole("button", { name: "确认群发" }).click();
  await page.locator("#compose-panel").waitFor({ state: "hidden" });
  assert.deepEqual([...transport.mailboxes.keys()].sort(), [peer.email, people[2].email].sort());
});

const avatarPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

async function uploadAvatar(page) {
  const response = page.waitForResponse("**/api/settings");
  await page.locator("#avatar-file").setInputFiles({
    name: "fish.png", mimeType: "image/png", buffer: Buffer.from(avatarPng, "base64"),
  });
  assert.equal((await response).status(), 200);
  await page.locator("#own-avatar-preview img").waitFor();
  await page.locator("#settings-form:not([inert])").waitFor();
}

test("单独上传头像不标记设置修改，群发显式传 all，再上传保留其他未保存字段", async (t) => {
  const { page } = await desk(t);
  await page.locator("#nav-settings").click();
  await uploadAvatar(page);
  assert.equal(await page.locator("#settings-dirty").isVisible(), false);
  const sent = page.waitForResponse("**/api/avatar-update");
  await page.locator("#avatar-sync-btn").click();
  const response = await sent;
  assert.deepEqual(response.request().postDataJSON(), { all: true });
  assert.equal((await response.json()).sent, people.length);
  await page.locator("#set-name").fill("尚未保存");
  await uploadAvatar(page);
  assert.equal(await page.locator("#set-name").inputValue(), "尚未保存");
  assert.equal(await page.locator("#settings-dirty").isVisible(), true);
});

test("投递后写入操作记录失败时，页面单独提示并列出成功鱼码，不重发", async (t) => {
  const { page, files, transport } = await desk(t);
  await page.locator("#nav-settings").click();
  await uploadAvatar(page);
  const save = files.config.save;
  files.config.save = async (name, data) => {
    if (name === "state.json") throw new Error("模拟写入失败");
    await save(name, data);
  };
  const sent = page.waitForResponse("**/api/avatar-update");
  await page.locator("#avatar-sync-btn").click();
  const response = await sent;
  assert.equal(response.status(), 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.sent, people.length);
  assert.deepEqual(data.failed, []);
  const dialog = page.locator("#confirm-dialog[open]");
  await dialog.waitFor();
  const message = await dialog.innerText();
  assert.match(message, /操作记录保存失败/);
  assert.match(message, /已成功发送，请勿重复发送/);
  for (const friend of people) {
    assert.ok(message.includes(friend.code));
    assert.equal(transport.mailboxes.get(friend.email).length, 1);
  }
  await dialog.getByRole("button", { name: "知道了" }).click();
});

test("清除授权码对话框关闭后仍能查看群发成功、失败名单和勿重发提示", async (t) => {
  const { page, files, transport } = await desk(t);
  await page.locator("#nav-settings").click();
  await uploadAvatar(page);
  transport.failNextSend = new Error("模拟投递失败");
  const save = files.config.save;
  files.config.save = async (name, data) => {
    if (name === "state.json") throw new Error("模拟写入失败");
    await save(name, data);
  };
  const held = Promise.withResolvers();
  await page.route("**/api/avatar-update", async route => {
    const response = await route.fetch();
    held.resolve({ route, response });
  });
  await page.locator("#avatar-sync-btn").click();
  const { route, response } = await held.promise;
  const data = await response.json();
  assert.equal(data.sent, people.length - 1);
  assert.equal(data.failed.length, 1);
  await page.locator("#clear-auth-btn").click();
  const dialog = page.locator("#confirm-dialog[open]");
  await dialog.waitFor();
  const received = page.waitForResponse("**/api/avatar-update");
  await route.fulfill({ response });
  await (await received).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.match(await dialog.innerText(), /清除邮箱授权码/);
  await dialog.locator('[value="cancel"]').click();
  await dialog.getByText("头像发送结果").waitFor({ timeout: 3000 });
  const message = await dialog.innerText();
  assert.match(message, /已成功发送，请勿重复发送/);
  assert.match(message, /发送失败/);
  assert.ok(message.includes(data.failed[0].error));
  for (const friend of people) {
    assert.ok(message.includes(friend.code));
    assert.equal(transport.mailboxes.get(friend.email)?.length ?? 0, data.delivered.includes(friend.code) ? 1 : 0);
  }
  await dialog.getByRole("button", { name: "知道了" }).click();
});

test("浏览器回退到 PNG 时按实际格式保存头像", async (t) => {
  const { page, api } = await desk(t);
  await page.locator("#nav-settings").click();
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      original.call(this, callback, "image/png");
    };
  });
  await uploadAvatar(page);
  assert.match((await api("state")).state.settings.avatar, /^png:/);
});

test("移除头像时锁定表单，响应不覆盖最新的编辑状态", async (t) => {
  const { page } = await desk(t);
  await page.locator("#nav-settings").click();
  await uploadAvatar(page);
  const held = Promise.withResolvers();
  await page.route("**/api/settings", (route) => { held.resolve(route); });
  await page.locator("#avatar-clear-btn").click();
  const route = await held.promise;
  assert.equal(route.request().postDataJSON().avatar, null);
  assert.equal(await page.locator("#settings-form").evaluate((form) => form.inert), true);
  // Simulate an edit already queued when the lock was acquired.
  await page.locator("#set-name").evaluate((input) => {
    input.value = "新输入";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await route.continue();
  await page.locator("#avatar-clear-btn").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#set-name").inputValue(), "新输入");
  assert.equal(await page.locator("#settings-dirty").isVisible(), true);
  assert.equal(await page.locator("#settings-form").evaluate((form) => form.inert), false);
});

test("无图鱼友不使用已拒绝申请的旧头像，待处理申请单独显示自己的头像", async (t) => {
  const files = await mailboxFiles();
  const request = { ...peer, direction: "in", createdAt: peer.addedAt, avatar: "png:" + avatarPng };
  await files.config.save("state.json", {
    version: 1, friends: [peer], friendRequests: [
      { ...request, id: "old", status: "rejected" },
      { ...request, ...people[1], id: "pending", status: "pending" },
    ],
  });
  const { page } = await desk(t, 1230, 806, files);
  await page.locator("#nav-friends").click();
  assert.equal(await page.locator("#friends-list .avatar img").count(), 0);
  assert.match(await page.locator("#friends-list .avatar").first().getAttribute("class"), /fish-\d/);
  assert.equal(await page.locator("#friend-requests-in .avatar img").getAttribute("src"), "data:image/png;base64," + avatarPng);
});

test("设置按用途分区，修改跨页保留，隐藏字段错误能回到来源，清除授权可取消", async (t) => {
  const { page, shot, api, transport } = await desk(t);
  await page.locator("#nav-settings").click();
  const group = (name) => page.locator("#tab-settings").getByRole("button", { name, exact: true });
  assert.equal(await page.locator("#set-auth-code").inputValue(), "");
  await shot("settings");
  await page.locator("#set-name").fill("大肥鱼");
  await page.locator("#set-poll").fill("23");
  await group("唤醒通知").click();
  await page.locator("#set-wake-notify-mode").selectOption("after-rounds");
  await page.locator("#set-wake-after-rounds").fill("4");
  await page.locator("#settings-save-btn").click();
  await page.locator("#set-poll").waitFor();
  assert.equal(await page.locator("#set-name").inputValue(), "大肥鱼");
  await page.locator("#set-poll").fill("3");
  await group("自主寄信").click();
  await page.locator("#all-auto-on-btn").click();
  await page.locator('#confirm-dialog button[value="cancel"]').click();
  assert.equal(await page.locator("#set-global-auto").inputValue(), "false");
  await shot("rules");
  await page.locator("#settings-save-btn").click();
  await page.locator("#settings-dirty").waitFor({ state: "hidden" });
  const settings = (await api("state")).state.settings;
  assert.equal(settings.wake.ownerNotifyAfterRounds, 4);
  assert.equal(settings.displayName, "大肥鱼");
  await group("邮箱").click();
  await page.locator("#clear-auth-btn").click();
  await page.keyboard.press("Escape");
  assert.equal((await api("state")).state.settings.hasAuthCode, true);
  assert.equal(transport.mailboxes.size, 0);
});

test("处理鱼的草稿时保留正文和备注，取消拒绝不会改状态，确认后按修改结果寄出", async (t) => {
  const { page, shot, api, transport } = await desk(t);
  await page.locator("#nav-drafts").click();
  const pending = page.locator("#drafts-pending");
  await pending.getByPlaceholder("备注（可选）").fill("朝海边寄");
  await pending.getByRole("button", { name: "编辑" }).click();
  const editor = pending.locator("textarea");
  await editor.fill("收到贝壳啦，我也给你带了礼物。");
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/poll")), page.locator("#poll-btn").click()]);
  await page.locator("#poll-btn:enabled").waitFor();
  assert.equal(await editor.inputValue(), "收到贝壳啦，我也给你带了礼物。");
  await pending.getByRole("button", { name: "保存" }).click();
  await pending.getByText("收到贝壳啦，我也给你带了礼物。").waitFor();
  assert.equal(await pending.getByPlaceholder("备注（可选）").inputValue(), "朝海边寄");
  await shot("review");
  await pending.getByRole("button", { name: "拒绝" }).click();
  await page.keyboard.press("Escape");
  assert.equal((await api("state")).state.drafts[0].status, "pending");
  await pending.getByRole("button", { name: "寄出" }).click();
  await page.locator("#drafts-history").getByText("已寄出", { exact: true }).waitFor({ state: "attached" });
  assert.equal((await api("state")).state.drafts[0].decisionNote, "朝海边寄");
  assert.equal(transport.mailboxes.get(peer.email)?.length, 1);
});

test("分享需明确选择范围，私人隔离项默认收起，寄出命中后能返回修改", async (t) => {
  const { page, shot, api, transport } = await desk(t);
  await page.locator("#nav-security").click();
  const section = (name) => page.locator("#tab-security").getByRole("button", { name, exact: true });
  await section("授权分享").click();
  await page.locator("#memory-share-text").fill("喜欢收集海边的明信片");
  await page.getByRole("button", { name: "添加授权分享" }).click();
  assert.equal((await api("state")).state.ownerMemory.shareFacts.length, 0);
  await page.locator("#memory-share-friend").selectOption(peer.code);
  await page.getByRole("button", { name: "添加授权分享" }).click();
  await page.locator("#memory-share-list .item-card").waitFor();
  assert.equal((await api("state")).state.ownerMemory.shareFacts[0].friendCode, peer.code);
  await shot("security");
  await section("私人隔离").click();
  const secret = "仅在本机的蓝色贝壳";
  await page.locator("#memory-private-text").fill(secret);
  await page.getByRole("button", { name: "添加隔离项" }).click();
  await page.locator("#memory-private-list .item-card").waitFor({ state: "attached" });
  assert.ok(await page.locator("#memory-private-list").isHidden());
  await section("显示隔离项").click();
  await page.getByText(secret, { exact: true }).waitFor();
  await page.locator("#nav-mail").click();
  await page.locator("#nav-security").click();
  assert.ok(await page.locator("#memory-private-list").isHidden());
  await page.locator("#open-compose-btn").click();
  await page.locator("#compose-to").selectOption("friend:" + peer.code);
  await page.locator("#compose-body").fill("看，" + secret);
  await page.locator("#compose-send-btn").click();
  await page.getByRole("button", { name: "返回修改" }).click();
  assert.equal(transport.mailboxes.size, 0);
  assert.equal(await page.locator("#compose-body").inputValue(), "看，" + secret);
});

test("大量已读信件分批加载，详情页用斜杠搜索，手机提示不遮住回信按钮", async (t) => {
  const files = await mailboxFiles();
  const letters = Array.from({ length: 121 }, (_, i) => ({
    ...(i < 63 ? incoming : outgoing), id: "bulk_" + i, readAt: incoming.receivedAt,
    body: i === 62 ? "海浪收藏家" : "从海岸寄出的第 " + (i + 1) + " 张明信片",
    sentAt: new Date(Date.now() - 100000 * i).toISOString(),
    receivedAt: i < 63 ? new Date(Date.now() - 90000 * i).toISOString() : undefined,
  }));
  await files.config.save("state.json", { version: 1, friends: people.slice(0, 3), letters });
  const { page, shot } = await desk(t, 1340, 465, files);
  await shot("landscape");
  await page.setViewportSize({ width: 1230, height: 806 });
  await shot("caught-up");
  assert.match(await page.locator("#home-title").innerText(), /开饭/);
  assert.equal(await page.locator(".mail-item").count(), 50);
  await page.getByRole("button", { name: /加载更多/ }).click();
  assert.equal(await page.locator(".mail-item").count(), 63);
  await page.setViewportSize({ width: 375, height: 670 });
  await page.locator(".mail-item").last().click();
  await page.getByRole("button", { name: "标为未读" }).click();
  await page.locator("#toast").waitFor();
  const toast = await page.locator("#toast").boundingBox();
  const reply = await page.getByRole("button", { name: "回信", exact: true }).boundingBox();
  assert.ok(toast.y + toast.height < reply.y || toast.y > reply.y + reply.height);
  await page.keyboard.press("/");
  const search = page.locator("#mail-search");
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.fill("海浪收藏家");
  await page.locator(".mail-preview mark").waitFor();
  assert.equal(await page.locator(".mail-item").count(), 1);
});

test("未配置的新信箱可先写草稿，切到其他标签不重复搭建隐藏的长列表", async (t) => {
  const files = await mailboxFiles();
  await files.config.save("settings.json", {});
  await files.config.save("state.json", { version: 1 });
  const { page, shot, transport } = await desk(t, 980, 627, files);
  await shot("fresh");
  assert.ok(await page.locator("#poll-btn").isDisabled());
  await page.locator("#home-open").click();
  await page.locator("#set-email").waitFor();
  assert.ok(await page.locator("#clear-auth-btn").isHidden());
  await page.locator(".auth-guide summary").click();
  assert.ok(await page.locator(".auth-guide ol").isVisible());
  await page.locator("#open-compose-btn").click();
  assert.ok(await page.locator("#compose-send-btn").isDisabled());
  await page.locator("#compose-body").fill("还没配置的邮局，先写好这封信。");
  await page.keyboard.press("Control+s");
  await page.locator("#compose-status").filter({ hasText: "已存入" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#compose-panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#private-drafts .item-card").count(), 0);
  await page.locator("#nav-drafts").click();
  assert.equal(await page.locator("#private-drafts .item-card").count(), 1);
  assert.equal(transport.mailboxes.size, 0);
});

test("点击大肥鱼或按问号可打开邮局助手，从别的页面直接进入未读和星标", async (t) => {
  const { page, shot, service } = await desk(t);
  await page.locator("#nav-settings").click();
  await page.getByRole("button", { name: "打开大肥鱼邮局助手" }).click();
  const panel = page.locator("#guide-panel");
  await panel.waitFor();
  await shot("guide");
  await panel.getByRole("button", { name: /未读来信/ }).click();
  await panel.waitFor({ state: "hidden" });
  assert.equal(await page.locator("#mail-filter").inputValue(), "unread");
  assert.equal(await page.locator(".mail-item").count(), 4);
  assert.equal((await service.unreadCount()).unread, 4);
  await page.keyboard.press("Shift+/");
  await panel.getByRole("button", { name: /星标信件/ }).click();
  assert.equal(await page.locator(".mail-item").count(), 2);
  await page.setViewportSize({ width: 320, height: 494 });
  await page.getByRole("button", { name: "打开大肥鱼邮局助手" }).click();
  await shot("guide-mobile");
  await panel.getByRole("button", { name: /草稿/ }).click();
  await page.locator("#drafts-pending").waitFor();
  await noOverflow(page, "小屏快捷导航");
});

test("窄屏回复全部能核对成员，部分失败后仅给失败的鱼友重新编辑", async (t) => {
  const { page, shot, transport, api } = await desk(t, 320, 568);
  await page.locator('[data-id="letter_3"] .mail-item').click();
  const actions = page.locator("#detail-actions");
  await actions.waitFor();
  await shot("reply-all-mobile");
  assert.ok(await actions.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await actions.getByRole("button", { name: "回复全部" }).click();
  await page.locator("#compose-body").fill("傍晚在海边等你们。");
  assert.match(await page.locator("#compose-to-hint").innerText(), /实际投递 2 位/);
  await shot("writing-mobile");
  assert.match(await page.locator(".recipients .avatar").first().evaluate((node) => getComputedStyle(node).backgroundImage), /fish-friends\.webp/);
  await page.keyboard.press("Control+s");
  await page.locator("#compose-status").filter({ hasText: "已存入" }).waitFor();
  transport.failNextSend = Error("模拟投递失败");
  await page.locator("#compose-send-btn").click();
  await page.getByRole("button", { name: "确认群发" }).click();
  await page.locator("#compose-panel").waitFor({ state: "hidden" });
  assert.equal(transport.mailboxes.size, 1);
  assert.equal((await api("state")).state.compositions.length, 0);
  await page.locator("#detail-close-btn").click();
  await page.locator("#view-outbox-btn").click();
  await page.locator("#mail-filter").selectOption("failed");
  assert.equal(await page.locator(".mail-item").count(), 1);
  await page.locator(".mail-item").click();
  await page.getByRole("button", { name: "重新编辑" }).click();
  assert.equal(await page.locator("#compose-to").inputValue(), "friend:" + people[3].code);
  assert.equal(await page.locator("#compose-body").inputValue(), "傍晚在海边等你们。");
  assert.equal(transport.mailboxes.size, 1);
});

test("单独扩大鱼友的自主寄信权限必须确认，取消时选择框还原，撤回授权可直接生效", async (t) => {
  const { page, api, transport } = await desk(t);
  await page.locator("#nav-friends").click();
  const card = page.locator(".friend-card").filter({hasText:"风铃"});
  await card.locator("summary").click();
  const rule = card.getByRole("combobox");
  await rule.selectOption("true");
  await page.locator('#confirm-dialog button[value="cancel"]').click();
  assert.equal(await rule.inputValue(), "false");
  assert.equal((await api("state")).state.friends[0].autoSend, false);
  await rule.selectOption("true");
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/friend")),page.getByRole("button", { name: "允许自主寄信", exact: true }).click()]);
  await card.getByText("可自主寄出", { exact: true }).waitFor();
  assert.equal((await api("state")).state.friends[0].autoSend, true);
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/friend")),rule.selectOption("false")]);
  assert.equal((await api("state")).state.friends[0].autoSend, false);
  assert.equal(transport.mailboxes.size, 0);
});

test("多选跨加载页：混合来往、失败重试、仅撤销实际改变的来信", async (t) => {
  const files = await mailboxFiles();
  const letters = Array.from({ length: 63 }, (_, i) => ({
    ...(i % 3 === 0 ? outgoing : incoming), id: "pick_" + i, body: "明信片 " + i,
    starred: true, ...(i % 3 === 1 ? { readAt: incoming.receivedAt } : {}),
  }));
  await files.config.save("state.json", { version: 1, friends: [peer], letters });
  const { page, api, transport } = await desk(t, 320, 568, files);
  const marks = [];
  const detailRequests = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/letter?")) detailRequests.push(r.url());
    if (r.url().endsWith("/api/letters-mark")) marks.push(r.postDataJSON());
  });
  await page.locator("#view-starred-btn").click();
  await page.locator("#mail-search").fill("明信片");
  await page.locator(".mail-preview mark").first().waitFor();
  await page.locator("#multi-toggle").click();
  const checks = page.locator("#mail-list [role=checkbox]");
  assert.equal(await checks.count(), 50);
  await checks.first().focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#multi-count").textContent(), "已选 1 封");
  assert.deepEqual(detailRequests, []);
  await page.locator("#multi-all").click();
  assert.match(await page.locator("#multi-all").innerText(), /63/);
  assert.equal(await page.locator("#multi-count").textContent(), "已选 63 封");
  await noOverflow(page, "320px 多选工具栏");
  assert.ok((await page.locator("#mail-scroll").boundingBox()).height >= 80);
  for (const id of ["multi-all","multi-clear","multi-read","multi-unread","multi-star","multi-unstar","multi-exit"]) {
    const b = await page.locator("#" + id).boundingBox();
    assert.ok(b && b.width > 0 && b.x >= 0 && b.x + b.width <= 320 && b.y + b.height <= 568, id);
    assert.ok(await page.locator("#" + id).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), id + " 被遮挡");
  }
  await page.route("**/api/letters-mark", (r) => r.fulfill({status: 409, json: { error: "模拟标记失败" }}), { times: 1 });
  await page.locator("#multi-read").click();
  await page.locator("#toast").filter({ hasText: "模拟标记失败" }).waitFor();
  await page.locator("#multi-read:enabled").waitFor();
  assert.equal(await page.locator("#multi-count").textContent(), "已选 63 封");
  const ids = (list) => list.map((l) => l.id).sort();
  await page.locator("#multi-read").click();
  await page.getByRole("button", {name:"撤销"}).click();
  await page.locator("#multi-read:enabled").waitFor();
  assert.ok(marks.slice(0,2).every((call) => call.ids.every((id) => letters.find((l) => l.id === id).direction === "in")));
  assert.deepEqual([...marks[2].ids].sort(), ids(letters.filter((l) => l.direction === "in" && !l.readAt)));
  assert.deepEqual(ids((await api("state")).state.letters.inbox.filter((l) => l.readAt)), ids(letters.filter((l) => l.readAt)));
  assert.deepEqual(detailRequests, []);
  assert.equal(transport.mailboxes.size, 0);
});

test("多选仅保留同范围仍存在的选择；切换查询、筛选、文件夹后不误选，Esc 优先退出", async (t) => {
  const { page, api } = await desk(t);
  const enter = async () => { if (!await page.locator("#multi-exit").isVisible()) await page.locator("#multi-toggle").click(); };
  const count = page.locator("#multi-count");
  await page.locator("#view-starred-btn").click();
  await enter();
  await page.locator("#multi-all").click();
  await api("letters-mark", { action:"unstar", ids:["letter_1"] });
  await api("letters-mark", { action:"star", ids:["letter_2"] });
  await page.locator("#poll-btn").click();
  await count.filter({hasText:"已选 1 封"}).waitFor();
  assert.equal(await page.locator('[data-id="letter_4"] [role=checkbox]').getAttribute("aria-checked"), "true");
  assert.equal(await page.locator('[data-id="letter_2"] [role=checkbox]').getAttribute("aria-checked"), "false");
  await page.locator("#mail-filter").selectOption("pond");
  await enter();
  assert.equal(await count.textContent(), "已选 0 封");
  await page.locator("#view-inbox-btn").click();
  await enter();
  await page.locator("#multi-all").click();
  await page.locator("#mail-search").fill("贝壳");
  await page.locator(".mail-preview mark").first().waitFor();
  await enter();
  assert.equal(await count.textContent(), "已选 0 封");
  await page.locator("#mail-search").focus();
  await page.keyboard.press("Escape");
  assert.ok(!await page.locator("#multi-exit").isVisible());
  assert.equal(await page.locator("#mail-search").inputValue(), "贝壳");
  await page.locator("#view-outbox-btn").click();
  await page.locator("#mail-search").fill("");
  await enter();
  await page.locator("#multi-all").click();
  for (const id of ["multi-read","multi-unread"]) assert.ok(await page.locator("#"+id).isDisabled());
  await page.locator("#multi-star").click();
  await page.getByRole("button", {name:"撤销"}).click();
  await page.locator("#multi-star:enabled").waitFor();
  assert.ok((await api("state")).state.letters.outbox.every((l) => !l.starred));
});

test("详情和鱼友往来严格按原信与对象续写，个人/全员隔离，新建不覆盖旧稿", async (t) => {
  const { page, api, transport } = await desk(t, 320, 568);
  const group = { toType:"members", replyTo:"letter_3" };
  const direct = { toType:"friend", toId:people[3].code, replyTo:"letter_3" };
  const seed = async (target, body) => (await api("composition", { action:"save", ...target, body })).composition;
  const old = await seed(direct, "较早的海边便签");
  const latest = await seed(direct, "最新的海边便签");
  await seed({...direct, toId:peer.code}, "另一收件人");
  await seed({...direct, replyTo:"letter_1"}, "另一封原信");
  await seed(group, "全员的海边便签");
  await page.reload();
  await page.locator('[data-id="letter_3"] .mail-item').click();
  const actions = page.locator("#detail-actions");
  await actions.getByRole("button", {name:"回信",exact:true}).click();
  const picker = page.locator("#reply-drafts");
  const choices = picker.getByRole("radio");
  assert.equal(await choices.count(), 2);
  assert.match(await choices.first().getAttribute("aria-label"), /最新的海边便签/);
  assert.match(await picker.innerText(), /\d{4}-\d{2}-\d{2}/);
  await choices.last().check();
  await picker.getByRole("button", {name:"继续上次回信"}).click();
  await page.locator("#compose-body").waitFor();
  assert.equal(await page.locator("#compose-body").inputValue(), old.body);
  assert.equal(await page.locator("#compose-to").inputValue(), "friend:"+people[3].code);
  assert.equal(await page.locator("#compose-quote pre").textContent(), texts[3]);
  await page.locator("#compose-body").fill("续写到这里");
  await page.locator("#compose-save-btn").click();
  await page.locator("#compose-panel").waitFor({state:"hidden"});
  const drafts = () => api("state").then((r) => r.state.compositions);
  const saved = await drafts();
  assert.equal(saved.length,5);
  assert.equal(saved.find((d)=>d.id===old.id).revision,old.revision+1);
  assert.equal(saved.find((d)=>d.id===latest.id).body,latest.body);
  // A concurrent save cannot be overwritten by a stale resumed revision.
  await actions.getByRole("button", {name:"回信",exact:true}).click();
  await picker.waitFor();
  await picker.getByRole("button", {name:"继续上次回信"}).click();
  await page.locator("#compose-body").waitFor();
  const version = saved.find((draft) => draft.id === old.id);
  await api("composition", { ...version, action:"save", body:"另一窗口保存的回信" });
  await page.locator("#compose-body").fill("不应覆盖");
  await page.locator("#compose-save-btn").click();
  await page.locator("#compose-error").filter({hasText:"已在别处改动"}).waitFor();
  assert.equal(await page.locator("#compose-body").inputValue(),"不应覆盖");
  await page.locator("#compose-cancel-btn").click();
  await page.getByRole("button",{name:"放弃修改"}).click();
  await actions.getByRole("button", {name:"回复全部"}).click();
  await picker.waitFor();
  assert.equal(await choices.count(),1);
  assert.match(await picker.innerText(), /全员的海边便签/);
  await picker.getByRole("button",{name:"取消"}).click();
  assert.ok(await page.locator("#compose-panel").isHidden());
  await actions.getByRole("button",{name:"查看往来"}).click();
  await page.locator("#timeline-query").fill(texts[3].slice(0,6));
  const timeline = page.locator(".timeline-bubble:visible");
  await timeline.getByRole("button",{name:"回复全部"}).click();
  await picker.getByRole("button",{name:"继续上次回信"}).click();
  await page.locator("#compose-body").waitFor();
  assert.equal(await page.locator("#compose-to").inputValue(),"members");
  assert.equal(await page.locator("#compose-body").inputValue(),"全员的海边便签");
  await page.locator("#compose-send-btn").click();
  await page.getByRole("button",{name:"确认群发"}).waitFor();
  await page.locator('#confirm-dialog button[value="cancel"]').click();
  await page.locator("#compose-cancel-btn").click();
  await timeline.getByRole("button",{name:"回信", exact:true}).click();
  await picker.getByRole("button",{name:"新写一封"}).click();
  await page.locator("#compose-body").waitFor();
  assert.equal(await page.locator("#compose-body").inputValue(),"");
  await page.locator("#compose-body").fill("独立的新回信");
  await page.locator("#compose-save-btn").click();
  await page.locator("#compose-panel").waitFor({state:"hidden"});
  assert.equal((await drafts()).length,6);
  assert.equal((await drafts()).find((d)=>d.id===old.id).body,"另一窗口保存的回信");
  assert.equal(transport.mailboxes.size,0);
});

test("长信搜索跨空白定位所有正文命中，可循环、原文可复制；仅名称匹配不滚动", async (t) => {
  const files = await mailboxFiles();
  const body = "夏日明信片\n".repeat(80)+"海\n\n风 <i>不解析</i>\n"+"海岸线\n".repeat(70)+"海 风\n"+"灯塔\n".repeat(70)+"海  风";
  await files.config.save("state.json",{version:1,friends:[peer],letters:[{...incoming,body}]});
  const { page } = await desk(t,320,568,files);
  await page.emulateMedia({colorScheme:"dark"});
  const search = page.locator("#mail-search"), reader = page.locator("#detail-body");
  await search.fill("海 风");
  await page.locator(".mail-item").click();
  const active = reader.locator('mark[aria-current="true"]');
  const visibleActive = () => active.evaluate((node) => {
    const a=node.getBoundingClientRect(), b=node.closest(".letter-scroll").getBoundingClientRect();
    return a.bottom>b.top && a.top<b.bottom;
  });
  await active.waitFor();
  assert.equal(await reader.locator("mark").count(),3);
  assert.equal(await reader.textContent(),body);
  assert.equal(await reader.locator("i").count(),0);
  assert.ok(await visibleActive());
  await page.getByRole("button",{name:"上一个匹配"}).click();
  assert.equal(await page.locator("#hit-count").textContent(),"3 / 3");
  assert.ok(await visibleActive());
  await page.getByRole("button",{name:"下一个匹配"}).click();
  assert.equal(await page.locator("#hit-count").textContent(),"1 / 3");
  await noOverflow(page,"320px 命中导航");
  let copied;
  await page.exposeFunction("recordFixtureCopy",(s)=>{copied=s;});
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:(v)=>window.recordFixtureCopy(v)}}));
  await page.getByRole("button",{name:"复制正文"}).click();
  assert.equal(copied,body);
  await page.locator("#detail-close-btn").click();
  await search.fill(peer.remark);
  await page.locator(".mail-item").click();
  await reader.waitFor();
  assert.equal(await reader.locator("mark").count(),0);
  assert.ok(await page.locator("#hit-nav").isHidden());
  assert.equal(await page.locator(".letter-scroll").evaluate((el)=>el.scrollTop),0);
});

test("长信第 2 个正文命中在字号切换后保持入镜；手动远离不被拉回", async (t) => {
  const files = await mailboxFiles();
  const filler = "一行长长的模拟海边文字和贝壳。".repeat(50) + "\n\n";
  const body = filler + "海信标记一\n" + filler + "海信标记二\n" + filler + "海信标记三";
  await files.config.save("state.json", { version:1, friends:[peer], letters:[{...incoming, body}] });
  const { page } = await desk(t,390,710,files);
  await page.locator("#mail-search").fill("海信标记");
  await page.locator(".mail-item").click();
  await page.getByRole("button", {name:"下一个匹配"}).click();
  const active = page.locator('#detail-body mark[aria-current="true"]');
  const within = () => active.evaluate((hit) => {
    const a=hit.getBoundingClientRect(), b=hit.closest(".letter-scroll").getBoundingClientRect();
    return a.bottom>b.top && a.top<b.bottom;
  });
  assert.ok(await within());
  for (const value of ["1","2","0"]) {
    await page.getByRole("button", {name:"调整字号"}).click();
    assert.equal(await page.locator("#detail-body").getAttribute("data-scale"),value);
    assert.equal(await page.locator("#hit-count").textContent(),"2 / 3");
    assert.ok(await within(), "当前正文命中随字号 " + value + " 丢失");
  }
  assert.equal(await page.locator("#hit-prev svg").getAttribute("class"), "icon icon-up");
  assert.equal(await page.locator("#hit-next svg").getAttribute("class"), "icon icon-down");
  assert.equal(await page.locator("#detail-prev svg").getAttribute("class"), "icon icon-prev");
  assert.equal(await page.locator("#detail-next svg").getAttribute("class"), "icon icon-next");
  await page.locator(".letter-scroll").evaluate((node) => { node.scrollTop = 0; });
  assert.ok(!await within());
  await page.getByRole("button", {name:"调整字号"}).click();
  assert.equal(await page.locator("#hit-count").textContent(),"2 / 3");
  assert.ok(!await within(), "主动滚离后不应被拉回");
  assert.equal(await page.locator(".letter-scroll").evaluate((node)=>node.scrollTop),0);
  await noOverflow(page, "字号调整");
});

test("13 份同目标长草稿：标题和确认区固定、预览限行、整行可选，取消恢复焦点", async (t) => {
  const {page,api,transport} = await desk(t,320,568);
  const direct={toType:"friend",toId:people[3].code,replyTo:"letter_3"};
  const long="这是一份长度很大的模拟草稿。".repeat(100);
  const saves=[];
  for(let i=0;i<13;i++) saves.push((await api("composition",{action:"save",...direct,body:"草稿"+i+" "+long})).composition);
  await api("composition",{action:"save",...direct,toId:peer.code,body:"其他目标不应出现在这里"});
  await api("composition",{action:"save",toType:"members",replyTo:"letter_3",body:"全员独立稿"});
  await page.reload();
  await page.locator('[data-id="letter_3"] .mail-item').click();
  const actions=page.locator("#detail-actions"), opener=actions.getByRole("button",{name:"回信",exact:true});
  await opener.click();
  const picker=page.locator("#reply-drafts"), choices=picker.getByRole("radio");
  await picker.waitFor();
  assert.equal(await choices.count(),13);
  assert.match(await picker.innerText(),/星野/);
  assert.match(await picker.innerText(),/13\s*份/);
  assert.ok(!(await picker.innerText()).includes("其他目标"));
  assert.ok(!(await picker.innerText()).includes("全员独立稿"));
  const footer=picker.locator(".form-actions"), title=picker.locator("h2"), scroll=picker.locator("#reply-choices");
  for (const [width,height] of [[320,568],[812,390]]) {
    await page.setViewportSize({width,height});
    const before=await title.boundingBox();
    const actionsBefore=await footer.boundingBox();
    assert.ok(actionsBefore.y >= 0 && actionsBefore.y+actionsBefore.height <= height, "底部操作区必须始终可见");
    for (const radio of [choices.first(),choices.last()]) assert.ok((await radio.evaluate(node=>node.offsetWidth))>=16);
    const sizes=await scroll.evaluate(node=>({client:node.clientHeight,content:node.scrollHeight}));
    assert.ok(sizes.client>=50 && sizes.content>sizes.client,"独立列表可滚动");
    const preview=picker.locator(".reply-choice-preview").first();
    assert.ok(await preview.evaluate(node=>node.getBoundingClientRect().height<=parseFloat(getComputedStyle(node).lineHeight)*3+1));
    await scroll.evaluate(node=>{node.scrollTop=node.scrollHeight;});
    assert.equal((await title.boundingBox()).y,before.y);
    assert.equal((await footer.boundingBox()).y,actionsBefore.y);
    await noOverflow(page,"草稿选择 "+width);
  }
  await picker.locator(".reply-choice").last().locator(".reply-choice-preview").click();
  assert.ok(await choices.last().isChecked());
  await picker.getByRole("button",{name:"取消",exact:true}).click();
  await picker.waitFor({state:"hidden"});
  assert.ok(await opener.evaluate(node=>node===document.activeElement));
  await opener.click();
  await picker.locator(".reply-choice").last().locator(".reply-choice-preview").click();
  await picker.getByRole("button",{name:"继续上次回信"}).click();
  await page.locator("#compose-body").waitFor();
  assert.equal(await page.locator("#compose-body").inputValue(),saves[0].body);
  await page.locator("#compose-cancel-btn").click();
  await actions.getByRole("button",{name:"回复全部"}).click();
  await picker.waitFor();
  assert.equal(await choices.count(),1);
  assert.match(await picker.innerText(),/回复全部/);
  assert.match(await picker.innerText(),/晚风小队/);
  await picker.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(transport.mailboxes.size,0);
});

test("多选保留来信未读点和星标，252 封时小屏不换行，短横屏看得到整行", async (t) => {
  const files=await mailboxFiles();
  const letters=Array.from({length:252},(_,i)=>({
    ...incoming,id:"state_"+i,body:"模拟明信片 "+i,
    receivedAt:new Date(Date.now()-1000*i).toISOString(),
    ...(i%2?{readAt:incoming.receivedAt}:{starred:true}),
  }));
  await files.config.save("state.json",{version:1,friends:[peer],letters});
  const {page,api}=await desk(t,320,568,files);
  const oldRequests=[];
  page.on("request",request=>{ if(request.url().includes("/api/letter?") || request.url().endsWith("/api/letters-mark")) oldRequests.push(request.url()); });
  await page.locator("#multi-toggle").click();
  const unread=page.locator('[data-id="state_0"]'), read=page.locator('[data-id="state_1"]');
  assert.ok(await unread.locator(".multi-unread-dot").isVisible());
  assert.ok(await unread.locator(".multi-star-marker").isVisible());
  assert.equal(await read.locator(".multi-unread-dot,.multi-star-marker").count(),0);
  assert.match(await unread.getByRole("checkbox").getAttribute("aria-label"),/未读.*已加星标/);
  assert.match(await read.getByRole("checkbox").getAttribute("aria-label"),/已读/);
  await unread.locator(".multi-star-marker").click();
  assert.equal(await unread.getByRole("checkbox").getAttribute("aria-checked"),"true");
  assert.deepEqual(oldRequests,[]);
  assert.equal(await page.locator("#multi-count").textContent(),"已选 1 封");
  await page.locator("#multi-all").click();
  assert.equal(await page.locator("#multi-count").textContent(),"已选 252 封");
  await page.emulateMedia({colorScheme:"dark"});
  assert.equal(await unread.locator(".pick-box").evaluate(n=>getComputedStyle(n).color),"rgb(255, 255, 255)");
  const count=page.locator("#multi-count");
  const first=await count.boundingBox();
  for(const id of ["multi-all","multi-clear","multi-exit"]) {
    const b=await page.locator("#"+id).boundingBox();
    assert.ok(b.y<first.y+first.height && b.y+b.height>first.y,id+" 换行");
  }
  await noOverflow(page,"252 封选择");
  await page.setViewportSize({width:812,height:390});
  const list=await page.locator("#mail-scroll").boundingBox(), row=await unread.boundingBox();
  assert.ok(list.height>=row.height,"短横屏至少显示完整一行");
  assert.equal(await page.locator(".filter-row").evaluate(n=>n.scrollWidth-n.clientWidth),0);
  await noOverflow(page,"短横屏多选");
  await page.locator("#multi-read").click();
  await page.locator("#multi-read:disabled").waitFor();
  await page.getByRole("button",{name:"撤销"}).click();
  await page.locator("#multi-read:enabled").waitFor();
  assert.equal((await api("state")).state.letters.inbox.filter(l=>!l.readAt).length,126);
});
