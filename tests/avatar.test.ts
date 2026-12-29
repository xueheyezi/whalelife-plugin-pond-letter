/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
// @ts-expect-error nodemailer does not ship type declarations
import nodemailer from "nodemailer";
import { parseRawMail } from "../src/mail.ts";
import { MAX_AVATAR_BYTES, MAX_AVATAR_DIMENSION, validateAvatar } from "../src/avatar.ts";
import { generateIdentity, signText } from "../src/identity.ts";
import {
  AVATAR_HEADER,
  AVATAR_SIG_HEADER,
  META_HEADER,
  avatarSignPayload,
  buildMailHeaders,
  parseLetter,
  verifyParsedAvatar,
  verifyParsedLetter,
  type LetterMeta,
} from "../src/protocol.ts";
import { PondService } from "../src/service.ts";
import { PondStore } from "../src/store.ts";
import { fakeContext, fakeSessions, MemoryFiles, MemoryTransport } from "./helpers.ts";

function chunk(type: string, data: Buffer): Buffer {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function pngOf(width: number, height: number, padding = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    ...(padding ? [chunk("tEXt", Buffer.concat([Buffer.from("Note\0"), Buffer.alloc(padding, 65)]))] : []),
    chunk("IDAT", deflateSync(Buffer.alloc((width * 4 + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PNG_1X1 = pngOf(1, 1).toString("base64");
// Complete 2x2 images encoded from a solid red frame.
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAGBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAIAAgMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsATX9//9k=",
  "base64",
);
const WEBP = Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=", "base64");
const LOSSLESS_WEBP = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ9Y/+ByKi/wEA", "base64");

function avatarOf(mime: "png" | "jpeg" | "webp", bytes: Buffer = pngOf(1, 1)): string {
  return mime + ":" + bytes.toString("base64");
}

function makeMeta(overrides: Partial<LetterMeta>): LetterMeta {
  const identity = generateIdentity();
  return {
    v: 1,
    kind: "friend-request",
    letterId: "letter-0001",
    fromCode: identity.code,
    fromName: "小鱼",
    fromEmail: "fish-a@qq.com",
    toEmail: "fish-b@qq.com",
    sentAt: "2026-12-16T00:00:00.000Z",
    publicKey: identity.publicKey,
    ...overrides,
  };
}

test("头像只接受 PNG / JPEG / WebP 位图，并按声明格式核对尺寸", () => {
  assert.equal(validateAvatar(avatarOf("png")), avatarOf("png"));
  assert.equal(validateAvatar(avatarOf("jpeg", JPEG)), avatarOf("jpeg", JPEG));
  assert.equal(validateAvatar(avatarOf("webp", WEBP)), avatarOf("webp", WEBP));
  assert.equal(validateAvatar(avatarOf("webp", LOSSLESS_WEBP)), avatarOf("webp", LOSSLESS_WEBP));
  // types are declared, not guessed: swapping the mime must fail
  assert.throws(() => validateAvatar(avatarOf("png", JPEG)), /无效/);
  assert.throws(() => validateAvatar(avatarOf("jpeg", WEBP)), /无效/);
  // oversized dimensions
  assert.throws(() => validateAvatar(avatarOf("png", pngOf(MAX_AVATAR_DIMENSION + 1, 1))), /尺寸/);
  // oversized payload
  const fat = Buffer.alloc(MAX_AVATAR_BYTES + 1, 1);
  fat.set(pngOf(1, 1).subarray(0, 24));
  assert.throws(() => validateAvatar(avatarOf("png", fat)), /8KB|无效/);
});

test("拒绝截断、尾部附加数据和破损的图片结构", () => {
  for (const [mime, bytes] of [["png", pngOf(1, 1)], ["jpeg", JPEG], ["webp", WEBP], ["webp", LOSSLESS_WEBP]] as const) {
    for (let end = 0; end < bytes.length; end++) {
      assert.throws(() => validateAvatar(avatarOf(mime, bytes.subarray(0, end))), /无效/);
    }
    assert.throws(() => validateAvatar(avatarOf(mime, Buffer.concat([bytes, Buffer.from("extra")]))), /无效/);
  }
  const badCrc = pngOf(1, 1);
  badCrc[44] ^= 1;
  const badScan = Buffer.from(JPEG);
  badScan.writeUInt16BE(65535, badScan.indexOf(Buffer.from("ffda", "hex")) + 2);
  const badChunk = Buffer.from(WEBP);
  badChunk.writeUInt32LE(512, 16);
  assert.throws(() => validateAvatar(avatarOf("png", badCrc)), /无效/);
  assert.throws(() => validateAvatar(avatarOf("jpeg", badScan)), /无效/);
  assert.throws(() => validateAvatar(avatarOf("webp", badChunk)), /无效/);
});

test("脚本类与伪造载荷一律拒绝", () => {
  const evil = [
    "svg:" + Buffer.from("<svg onload=alert(1)>").toString("base64"),
    "gif:" + Buffer.from("GIF89a").toString("base64"),
    "html:" + Buffer.from("<script>alert(1)</script>").toString("base64"),
    "data:image/png;base64," + PNG_1X1,
    "png:data:image/png;base64," + PNG_1X1,
    "png:" + Buffer.from("<script>alert(1)</script>").toString("base64"),
    "png:" + Buffer.from("not an image").toString("base64"),
    "png:",
    "png:AAAA",
    "",
    null,
    undefined,
    123,
    { mime: "png" },
    ["png:" + PNG_1X1],
    "png:" + PNG_1X1.slice(0, -1) + "!",
    "png:" + PNG_1X1 + "\n<script>",
  ];
  for (const value of evil) {
    assert.throws(() => validateAvatar(value), String(value));
  }
});

test("头像签名独立于信件签名：换图或换人都会验不过", () => {
  const identity = generateIdentity();
  const avatar = avatarOf("png");
  const meta = makeMeta({ publicKey: identity.publicKey, fromCode: identity.code });
  const built = buildMailHeaders(meta, "好友申请", "你好", identity.privateKey, avatar);
  const base = {
    headers: built.headers,
    subject: built.subject,
    text: "你好",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  };
  const parsed = parseLetter(base);
  assert.equal(parsed.avatar, avatar);
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);
  assert.equal(verifyParsedAvatar(parsed, identity.publicKey), true);
  // swap the image but keep the old signature
  const swapped = parseLetter({
    ...base,
    headers: { ...built.headers, [AVATAR_HEADER]: avatarOf("png", pngOf(2, 2)) },
  });
  assert.equal(verifyParsedLetter(swapped, identity.publicKey), true);
  assert.equal(verifyParsedAvatar(swapped, identity.publicKey), false);
  // a different sender key cannot approve the avatar
  assert.equal(verifyParsedAvatar(parsed, generateIdentity().publicKey), false);
  // missing signature
  const unsigned = parseLetter({ ...base, headers: { ...built.headers, [AVATAR_SIG_HEADER]: "" } });
  assert.equal(unsigned.avatarSignature, undefined);
  assert.equal(verifyParsedAvatar(unsigned, identity.publicKey), false);
});

test("头像签名绑定信件编号与收件人：换信重放或换收件对象都会验不过", () => {
  const identity = generateIdentity();
  const avatar = avatarOf("png");
  const first = makeMeta({ publicKey: identity.publicKey, fromCode: identity.code, letterId: "letter-aaaa" });
  const second = makeMeta({ publicKey: identity.publicKey, fromCode: identity.code, letterId: "letter-bbbb" });
  const built = buildMailHeaders(first, "好友申请", "你好", identity.privateKey, avatar);
  // Same avatar + same signature replayed on another letter id: letter itself is invalid, avatar signature too.
  const replayed = parseLetter({
    headers: { ...buildMailHeaders(second, "好友申请", "你好", identity.privateKey).headers, [AVATAR_HEADER]: built.headers[AVATAR_HEADER], [AVATAR_SIG_HEADER]: built.headers[AVATAR_SIG_HEADER] },
    subject: built.subject,
    text: "你好",
    fromEmail: second.fromEmail,
    toEmail: second.toEmail,
  });
  assert.equal(verifyParsedAvatar(replayed, identity.publicKey), false);
  // Avatar signed for a friend-accept cannot be reused on a friend-request with the same id.
  const accept = makeMeta({ kind: "friend-accept", publicKey: identity.publicKey, fromCode: identity.code, letterId: "letter-cccc" });
  const acceptBuilt = buildMailHeaders(accept, "好友确认", "你好", identity.privateKey, avatar);
  const crossKind = parseLetter({
    headers: { ...buildMailHeaders({ ...accept, kind: "friend-request" }, "好友确认", "你好", identity.privateKey).headers, [AVATAR_HEADER]: acceptBuilt.headers[AVATAR_HEADER], [AVATAR_SIG_HEADER]: acceptBuilt.headers[AVATAR_SIG_HEADER] },
    subject: acceptBuilt.subject,
    text: "你好",
    fromEmail: accept.fromEmail,
    toEmail: accept.toEmail,
  });
  assert.equal(verifyParsedAvatar(crossKind, identity.publicKey), false);
  // A friend-accept addressed to someone else cannot be replayed to me.
  const toOther = { ...first, toCode: "wl-other00001", toEmail: "other@qq.com" };
  const otherBuilt = buildMailHeaders(toOther, "好友申请", "你好", identity.privateKey, avatar);
  const redirected = parseLetter({
    headers: { ...built.headers, [AVATAR_HEADER]: otherBuilt.headers[AVATAR_HEADER], [AVATAR_SIG_HEADER]: otherBuilt.headers[AVATAR_SIG_HEADER] },
    subject: built.subject,
    text: "你好",
    fromEmail: first.fromEmail,
    toEmail: first.toEmail,
  });
  assert.equal(verifyParsedAvatar(redirected, identity.publicKey), false);
});

test("头像不进普通信件，坏头像不影响握手信本身", () => {
  const identity = generateIdentity();
  const avatar = avatarOf("png");
  const letter = makeMeta({ kind: "letter", letterId: "letter-0002", publicKey: undefined });
  const built = buildMailHeaders(letter, "主题", "正文", identity.privateKey, avatar);
  assert.equal(built.headers[AVATAR_HEADER], undefined);
  assert.equal(built.headers[AVATAR_SIG_HEADER], undefined);
  const parsedLetter = parseLetter({
    headers: built.headers,
    subject: built.subject,
    text: "正文",
    fromEmail: letter.fromEmail,
    toEmail: letter.toEmail,
  });
  assert.equal(parsedLetter.avatar, undefined);
  // garbage avatar header on a friend request: letter still parses, avatar dropped
  const request = makeMeta({ publicKey: identity.publicKey });
  const req = buildMailHeaders(request, "好友申请", "你好", identity.privateKey, avatar);
  const broken = parseLetter({
    headers: { ...req.headers, [AVATAR_HEADER]: "svg:" + Buffer.from("<svg/>").toString("base64") },
    subject: req.subject,
    text: "你好",
    fromEmail: request.fromEmail,
    toEmail: request.toEmail,
  });
  assert.equal(broken.avatar, undefined);
  assert.equal(verifyParsedLetter(broken, identity.publicKey), true);
});

test("8KB 头像折行并经过 MIME 编码和解析后仍可验签", async () => {
  const identity = generateIdentity();
  const meta = makeMeta({ publicKey: identity.publicKey, fromCode: identity.code });
  const image = pngOf(1, 1, MAX_AVATAR_BYTES - pngOf(1, 1, 1).length + 1);
  assert.equal(image.length, MAX_AVATAR_BYTES);
  const avatar = avatarOf("png", image);
  const built = buildMailHeaders(meta, "好友申请", "你好", identity.privateKey, avatar);
  const lines = built.headers[AVATAR_HEADER].split("\r\n ");
  assert.ok(lines.length > 100 && lines.every((line) => line.length <= 76));
  assert.equal(lines.join(""), avatar);
  assert.ok(built.headers[META_HEADER].length < 1000);
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  const { message } = await stream.sendMail({
    from: meta.fromEmail, to: meta.toEmail, text: "你好", subject: built.subject, headers: built.headers,
  });
  const rawHeaders = message.toString("latin1").split("\r\n\r\n")[0];
  assert.ok(rawHeaders.split("\r\n").every((line: string) => line.length <= 998));
  const parsed = parseLetter(await parseRawMail(message));
  assert.equal(parsed.avatar, avatar);
  assert.ok(verifyParsedAvatar(parsed, identity.publicKey));
  assert.ok(verifyParsedLetter(parsed, identity.publicKey));
});

function svc(email: string, transport: MemoryTransport, files = new MemoryFiles()) {
  const ctx = fakeContext(files, fakeSessions());
  const store = new PondStore(ctx);
  const service = new PondService(ctx, store, transport, {});
  return { service, files, store, ctx };
}

test("好友握手时双向交换头像，好友卡里没有头像", async () => {
  const transport = new MemoryTransport();
  const alice = svc("fish-a@qq.com", transport);
  const bob = svc("fish-b@qq.com", transport);
  await alice.service.init();
  await bob.service.init();
  await alice.service.updateSettings({ email: "fish-a@qq.com", displayName: "甲", authCode: "x" });
  await bob.service.updateSettings({ email: "fish-b@qq.com", displayName: "乙", authCode: "x" });
  const aliceAvatar = avatarOf("png");
  const bobAvatar = avatarOf("webp", WEBP);
  await alice.service.updateSettings({ avatar: aliceAvatar });
  await bob.service.updateSettings({ avatar: bobAvatar });
  const bobState = await bob.service.publicState();
  assert.equal(bobState.settings.avatar, bobAvatar);
  // friend card does not embed the avatar
  const payload = JSON.parse(Buffer.from(bobState.identity.friendCard.split(".")[1], "base64url").toString());
  assert.equal(payload.code, bobState.identity.code);
  assert.equal("avatar" in payload, false);
  await alice.service.sendFriendRequest(bobState.identity.friendCard, "认识一下");
  await bob.service.pollNow();
  const requests = (await bob.service.publicState()).friendRequests;
  assert.equal(requests[0].avatar, aliceAvatar);
  await bob.service.acceptFriendRequest(requests[0].id);
  // bob learns alice's avatar, alice learns bob's
  const bobFriends = (await bob.service.publicState()).friends;
  assert.equal(bobFriends[0].avatar, aliceAvatar);
  await alice.service.pollNow();
  const aliceFriends = (await alice.service.publicState()).friends;
  assert.equal(aliceFriends[0].avatar, bobAvatar);
});

test("被篡改的头像不会写进好友记录", async () => {
  const transport = new MemoryTransport();
  const alice = svc("fish-a@qq.com", transport);
  const bob = svc("fish-b@qq.com", transport);
  await alice.service.init();
  await bob.service.init();
  await alice.service.updateSettings({ email: "fish-a@qq.com", displayName: "甲", authCode: "x" });
  await bob.service.updateSettings({ email: "fish-b@qq.com", displayName: "乙", authCode: "x" });
  await alice.service.updateSettings({ avatar: avatarOf("png") });
  const bobState = await bob.service.publicState();
  await alice.service.sendFriendRequest(bobState.identity.friendCard, "认识一下");
  // tamper with the avatar header while in transit
  const queued = transport.mailboxes.get("fish-b@qq.com") ?? [];
  assert.equal(queued.length, 1);
  const tampered = JSON.parse(JSON.stringify(queued[0]));
  tampered.headers[AVATAR_HEADER] = avatarOf("png", pngOf(2, 2));
  queued[0] = tampered;
  await bob.service.pollNow();
  const request = (await bob.service.publicState()).friendRequests[0];
  assert.equal(request.avatar, undefined);
  await bob.service.acceptFriendRequest(request.id);
  assert.equal((await bob.service.publicState()).friends[0].avatar, undefined);
});

test("状态文件里的头像会在加载时重新校验", async () => {
  const files = new MemoryFiles();
  const good = avatarOf("png");
  await files.config.save("state.json", {
    version: 1,
    friends: [
      { email: "a@qq.com", code: "wl-aaaaaaaaaa", name: "好", publicKey: "k", addedAt: "", autoSend: null, avatar: good },
      { email: "b@qq.com", code: "wl-bbbbbbbbbb", name: "坏", publicKey: "k", addedAt: "", autoSend: null, avatar: "svg:PHN2Zz4=" },
    ],
    friendRequests: [],
    outgoingRequests: [],
  });
  const ctx = fakeContext(files, fakeSessions());
  const store = new PondStore(ctx);
  await store.load();
  const state = store.getState();
  assert.equal(state.friends[0].avatar, good);
  assert.equal("avatar" in state.friends[1], false);
});

test("本机头像值坏了也不卡住握手信：降级为不带头像", () => {
  const identity = generateIdentity();
  const meta = makeMeta({ publicKey: identity.publicKey, fromCode: identity.code });
  for (const bad of ["svg:PHN2Zz4=", "png:AAAA", "data:image/png;base64," + PNG_1X1, 123 as unknown as string, ""]) {
    const built = buildMailHeaders(meta, "好友申请", "你好", identity.privateKey, bad);
    assert.equal(built.headers[AVATAR_HEADER], undefined, String(bad));
    assert.equal(built.headers[AVATAR_SIG_HEADER], undefined, String(bad));
    const parsed = parseLetter({
      headers: built.headers,
      subject: built.subject,
      text: "你好",
      fromEmail: meta.fromEmail,
      toEmail: meta.toEmail,
    });
    assert.equal(verifyParsedLetter(parsed, identity.publicKey), true, String(bad));
  }
  // still carries a valid avatar when it is fine
  const ok = buildMailHeaders(meta, "好友申请", "你好", identity.privateKey, avatarOf("png"));
  assert.equal(ok.headers[AVATAR_SIG_HEADER] !== undefined, true);
});


async function friendPair() {
  const transport = new MemoryTransport();
  const alice = svc("fish-a@qq.com", transport);
  const bob = svc("fish-b@qq.com", transport);
  await alice.service.init();
  await bob.service.init();
  await alice.service.updateSettings({ email: "fish-a@qq.com", displayName: "甲", authCode: "x" });
  await bob.service.updateSettings({ email: "fish-b@qq.com", displayName: "乙", authCode: "x" });
  await alice.service.updateSettings({ avatar: avatarOf("png") });
  const bobState = await bob.service.publicState();
  await alice.service.sendFriendRequest(bobState.identity.friendCard, "认识一下");
  await bob.service.pollNow();
  const request = (await bob.service.publicState()).friendRequests[0];
  await bob.service.acceptFriendRequest(request.id);
  await alice.service.pollNow();
  return { transport, alice, bob };
}

test("头像更新信只允许 avatar-update 这类携带，且绑定类型与编号", () => {
  const identity = generateIdentity();
  const meta = makeMeta({ kind: "avatar-update", publicKey: identity.publicKey, fromCode: identity.code, letterId: "letter-uuuu" });
  const built = buildMailHeaders(meta, "头像更新", "我换了新头像。", identity.privateKey, avatarOf("webp", WEBP));
  const parsed = parseLetter({
    headers: built.headers,
    subject: built.subject,
    text: "我换了新头像。",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  });
  assert.equal(parsed.meta.kind, "avatar-update");
  assert.equal(parsed.avatar, avatarOf("webp", WEBP));
  assert.equal(verifyParsedLetter(parsed, identity.publicKey), true);
  assert.equal(verifyParsedAvatar(parsed, identity.publicKey), true);
  // an avatar signed for friend-accept cannot be replayed onto an avatar-update with the same letter id
  const accept = makeMeta({ kind: "friend-accept", publicKey: identity.publicKey, fromCode: identity.code, letterId: "letter-uuuu" });
  const acceptBuilt = buildMailHeaders(accept, "好友确认", "你好", identity.privateKey, avatarOf("png"));
  const cross = parseLetter({
    headers: { ...built.headers, [AVATAR_HEADER]: acceptBuilt.headers[AVATAR_HEADER], [AVATAR_SIG_HEADER]: acceptBuilt.headers[AVATAR_SIG_HEADER] },
    subject: built.subject,
    text: "我换了新头像。",
    fromEmail: meta.fromEmail,
    toEmail: meta.toEmail,
  });
  assert.equal(verifyParsedAvatar(cross, identity.publicKey), false);
});

test("已成鱼友后可单独发头像更新信，对方更新记录且不产生信件", async () => {
  const { alice, bob } = await friendPair();
  const bobBefore = await bob.service.publicState();
  assert.equal(bobBefore.friends[0].avatar, avatarOf("png"));
  const inboxBefore = bobBefore.letters.inbox.length;
  const fresh = avatarOf("webp", WEBP);
  await alice.service.updateSettings({ avatar: fresh });
  const result = await alice.service.sendAvatarUpdate({ all: true });
  assert.equal(result.sent, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(result.auditWarning, undefined);
  await bob.service.pollNow();
  const bobAfter = await bob.service.publicState();
  assert.equal(bobAfter.friends[0].avatar, fresh);
  assert.equal(bobAfter.letters.inbox.length, inboxBefore);
  // 可以反向：乙换头像后也能发给甲
  await bob.service.updateSettings({ avatar: avatarOf("png", pngOf(2, 2)) });
  assert.equal((await bob.service.sendAvatarUpdate({ all: true })).sent, 1);
  await alice.service.pollNow();
  assert.equal((await alice.service.publicState()).friends[0].avatar, avatarOf("png", pngOf(2, 2)));
});

test("陌生人发来的头像更新信被忽略", async () => {
  const { transport, bob } = await friendPair();
  const bobState = await bob.service.publicState();
  const stranger = generateIdentity();
  const meta: LetterMeta = {
    v: 1,
    kind: "avatar-update",
    letterId: "letter-stranger",
    fromCode: stranger.code,
    fromName: "陌生人",
    fromEmail: "fish-c@qq.com",
    toEmail: "fish-b@qq.com",
    toCode: bobState.identity.code,
    sentAt: new Date().toISOString(),
    publicKey: stranger.publicKey,
  };
  const built = buildMailHeaders(meta, "头像更新", "我换了新头像。", stranger.privateKey, avatarOf("webp", WEBP));
  await transport.send(
    { email: "fish-c@qq.com", authCode: "x" } as never,
    { fromEmail: meta.fromEmail, fromName: "陌生人", toEmail: meta.toEmail, toName: "乙", subject: built.subject, text: "我换了新头像。", headers: built.headers },
  );
  await bob.service.pollNow();
  const after = await bob.service.publicState();
  assert.equal(after.friends.length, 1);
  assert.equal(after.friends[0].avatar, avatarOf("png"));
});

const badPrecision = Buffer.from(JPEG);
badPrecision[badPrecision.indexOf(Buffer.from("ffc0", "hex")) + 4] = 0;
const shortVp8l = Buffer.from(LOSSLESS_WEBP.subarray(0, 26));
shortVp8l.writeUInt32LE(18, 4);
shortVp8l.writeUInt32LE(6, 16);
const shortVp8 = Buffer.from(WEBP.subarray(0, 64));
shortVp8.writeUInt32LE(shortVp8.length - 8, 4);
shortVp8.writeUInt32LE(shortVp8.length - 20, 16);

for (const [format, broken] of [
  ["PNG", avatarOf("png", pngOf(1, 1).subarray(0, 33))],
  ["JPEG", avatarOf("jpeg", badPrecision)],
  ["WebP VP8L", avatarOf("webp", shortVp8l)],
  ["WebP VP8", avatarOf("webp", shortVp8)],
] as const) {
  test(`已签名的损坏 ${format} 不能覆盖头像或推进时间，也不阻断握手`, async () => {
    const { transport, alice, bob } = await friendPair();
    const identity = alice.store.getIdentity()!;
    const before = bob.store.getState().friends[0];
    await assert.rejects(alice.service.updateSettings({ avatar: broken }), /无效/);
    assert.equal(alice.store.getSettings().avatar, avatarOf("png"));
    for (const kind of ["friend-request", "avatar-update"] as const) {
      const meta = makeMeta({
        kind, fromCode: identity.code, publicKey: identity.publicKey,
        toCode: bob.store.getIdentity()!.code, sentAt: new Date(Date.now() + 1000).toISOString(),
      });
      const built = buildMailHeaders(meta, "头像", "你好", identity.privateKey);
      built.headers[AVATAR_HEADER] = broken;
      built.headers[AVATAR_SIG_HEADER] = signText(identity.privateKey, avatarSignPayload(meta, broken));
      const mail = { ...built, fromEmail: meta.fromEmail, toEmail: meta.toEmail, fromName: "甲", toName: "乙", text: "你好" };
      const parsed = parseLetter(mail);
      assert.ok(verifyParsedLetter(parsed, identity.publicKey));
      assert.equal(parsed.avatar, undefined);
      if (kind === "avatar-update") await transport.send({ email: meta.fromEmail, authCode: "x" }, mail);
    }
    await bob.service.pollNow();
    const after = bob.store.getState().friends[0];
    assert.equal(after.avatar, before.avatar);
    assert.equal(after.avatarSentAt, before.avatarSentAt);
    assert.ok(bob.store.getState().processedLetterIds.includes("avatar-update:" + identity.code + ":letter-0001"));
  });
}

test("首封申请带有效签名的截断 VP8 时仍可接受申请和完成双向握手", async () => {
  const transport = new MemoryTransport();
  const alice = svc("fish-a@qq.com", transport);
  const bob = svc("fish-b@qq.com", transport);
  await alice.service.init();
  await bob.service.init();
  await alice.service.updateSettings({ email: "fish-a@qq.com", displayName: "甲", authCode: "x" });
  await bob.service.updateSettings({ email: "fish-b@qq.com", displayName: "乙", authCode: "x", avatar: avatarOf("png") });
  await alice.service.sendFriendRequest((await bob.service.publicState()).identity.friendCard);
  const request = transport.mailboxes.get("fish-b@qq.com")![0];
  const { meta } = parseLetter(request);
  const broken = avatarOf("webp", shortVp8);
  request.headers[AVATAR_HEADER] = broken;
  request.headers[AVATAR_SIG_HEADER] = signText(alice.store.getIdentity()!.privateKey, avatarSignPayload(meta, broken));
  await bob.service.pollNow();
  const pending = (await bob.service.publicState()).friendRequests[0];
  assert.equal(pending.avatar, undefined);
  await bob.service.acceptFriendRequest(pending.id);
  await alice.service.pollNow();
  assert.equal(bob.store.getState().friends.length, 1);
  assert.equal(bob.store.getState().friends[0].avatar, undefined);
  assert.equal(alice.store.getState().friends[0].avatar, avatarOf("png"));
});

test("被篡改的头像更新信不覆盖旧头像，重复重放也不回退新头像", async () => {
  const { transport, alice, bob } = await friendPair();
  const fresh = avatarOf("webp", WEBP);
  await alice.service.updateSettings({ avatar: fresh });
  await alice.service.sendAvatarUpdate({ all: true });
  const box = transport.mailboxes.get("fish-b@qq.com") ?? [];
  const last = box[box.length - 1];
  const tampered = JSON.parse(JSON.stringify(last));
  tampered.headers[AVATAR_HEADER] = avatarOf("png", pngOf(3, 3));
  box[box.length - 1] = tampered;
  await bob.service.pollNow();
  assert.equal((await bob.service.publicState()).friends[0].avatar, avatarOf("png"));

  // 再发一次正常的，然后重放那封旧的（换 messageId 绕过已处理邮件去重）
  await alice.service.sendAvatarUpdate({ all: true });
  await bob.service.pollNow();
  assert.equal((await bob.service.publicState()).friends[0].avatar, fresh);
  const good = box[box.length - 1];
  const newer = avatarOf("png", pngOf(2, 2));
  await alice.service.updateSettings({ avatar: newer });
  await alice.service.sendAvatarUpdate({ all: true });
  await bob.service.pollNow();
  assert.equal(bob.store.getState().friends[0].avatar, newer);
  const uid = (box.at(-1)?.uid ?? 0) + 1;
  box.push({ ...good, messageId: "<replay@pond.test>", uid });
  await bob.service.pollNow();
  assert.equal(bob.store.getState().mailCursor?.lastUid, uid);
  assert.ok(bob.store.getState().processedMessageIds.includes("<replay@pond.test>"));
  assert.equal(bob.store.getState().friends[0].avatar, newer);
});

test("乱序更新、重启和签名信件编号淘汰后都不回退头像", async () => {
  const { transport, alice, bob } = await friendPair();
  const box = transport.mailboxes.get("fish-b@qq.com")!;
  await alice.service.updateSettings({ avatar: avatarOf("webp", WEBP) });
  await alice.service.sendAvatarUpdate({ all: true });
  const old = box.pop()!;
  // B repeats the handshake pixels. It must still advance the timestamp.
  await alice.service.updateSettings({ avatar: avatarOf("png") });
  await alice.service.sendAvatarUpdate({ all: true });
  await bob.service.pollNow();
  const newest = bob.store.getState().friends[0].avatarSentAt;
  assert.ok(newest);
  const uid = box.at(-1)!.uid! + 1;
  box.push({ ...old, uid, messageId: "<late@pond.test>" });
  await bob.service.pollNow();
  assert.equal(bob.store.getState().friends[0].avatar, avatarOf("png"));
  await bob.store.mutateState((state) => {
    state.processedLetterIds = Array.from({ length: 5000 }, (_, i) => "other-" + i);
  });
  bob.service.dispose();
  const ctx = fakeContext(bob.files, fakeSessions());
  const store = new PondStore(ctx);
  const restarted = new PondService(ctx, store, transport, {});
  await restarted.init();
  assert.equal(store.getState().friends[0].avatarSentAt, newest);
  box.push({ ...old, uid: uid + 1, messageId: "<evicted@pond.test>" });
  await restarted.pollNow();
  assert.equal(store.getState().mailCursor?.lastUid, uid + 1);
  assert.ok(store.getState().processedLetterIds.at(-1)?.startsWith("avatar-update:"));
  assert.equal(store.getState().friends[0].avatar, avatarOf("png"));
  restarted.dispose();
});

test("没有头像或鱼友不存在时不发信并报错", async () => {
  const { alice } = await friendPair();
  await assert.rejects(() => alice.service.sendAvatarUpdate("wl-nosuchfish1"), /鱼友不存在/);
  await alice.service.updateSettings({ avatar: null });
  await assert.rejects(() => alice.service.sendAvatarUpdate({ all: true }), /还没有头像/);
});

test("头像更新发到一半时再次触发会被拒绝，不会重复发信", async () => {
  const { alice, transport } = await friendPair();
  const before = (transport.mailboxes.get("fish-b@qq.com") ?? []).length;
  transport.sendDelayMs = 30;
  const first = alice.service.sendAvatarUpdate({ all: true });
  await assert.rejects(() => alice.service.sendAvatarUpdate({ all: true }), /正在发送/);
  const result = await first;
  assert.equal(result.sent, 1);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.delivered, [alice.store.getState().friends[0].code]);
  transport.sendDelayMs = 0;
  const after = (transport.mailboxes.get("fish-b@qq.com") ?? []).length;
  assert.equal(after - before, 1);
});

async function twoRecipients() {
  const { transport, alice } = await friendPair();
  // second friend so there is a recipient after the failing one
  const carol = svc("fish-c@qq.com", transport);
  await carol.service.init();
  await carol.service.updateSettings({ email: "fish-c@qq.com", displayName: "丙", authCode: "x" });
  const carolState = await carol.service.publicState();
  await alice.service.sendFriendRequest(carolState.identity.friendCard, "认识一下");
  await carol.service.pollNow();
  const req = (await carol.service.publicState()).friendRequests[0];
  await carol.service.acceptFriendRequest(req.id);
  await alice.service.pollNow();
  const friends = (await alice.service.publicState()).friends;
  assert.equal(friends.length, 2);
  return { transport, alice, friends };
}

test("群发切换邮箱后中止并报告所有未投递的鱼码", async () => {
  const { transport, alice, friends } = await twoRecipients();
  const send = transport.send.bind(transport);
  const senders: string[] = [];
  transport.send = async (credentials, mail) => {
    senders.push(credentials.email);
    if (senders.length === 1) {
      await alice.service.updateSettings({ email: "changed@qq.com", authCode: "new" });
    }
    return send(credentials, mail);
  };
  const result = await alice.service.sendAvatarUpdate({ all: true });
  assert.deepEqual(senders, ["fish-a@qq.com"]);
  assert.equal(result.sent, 1);
  assert.deepEqual(result.failed.map((item) => item.code), [friends[1].code]);
  assert.match(result.failed[0].error, /邮箱.*未发送/);
});

async function crossedRequests(count = 1, aliceAvatar?: string) {
  const transport = new MemoryTransport();
  const [alice, ...peers] = await Promise.all(["a", "b", "c"].slice(0, count + 1).map(async (name) => {
    const email = "fish-" + name + "@qq.com";
    const owner = svc(email, transport);
    await owner.service.init();
    await owner.service.updateSettings({ email, authCode: "x", displayName: name });
    return owner;
  }));
  const card = (await alice.service.publicState()).identity.friendCard;
  if (aliceAvatar) await alice.service.updateSettings({ avatar: aliceAvatar });
  for (const peer of peers) {
    await alice.service.sendFriendRequest((await peer.service.publicState()).identity.friendCard);
    await peer.service.sendFriendRequest(card);
  }
  return { transport, alice, peers };
}

for (const action of ["切换邮箱", "拉黑", "移除"] as const) {
  test(`自动确认第一封发出期间${action}，不再向第二位鱼友投递`, async () => {
    const { transport, alice, peers } = await crossedRequests(2);
    const code = peers[1].store.getIdentity()!.code;
    const send = transport.send.bind(transport);
    const recipients: string[] = [];
    transport.send = async (credentials, mail) => {
      recipients.push(mail.toEmail);
      if (recipients.length === 1) {
        const avatar = avatarOf("png");
        if (action === "切换邮箱") {
          await alice.service.updateSettings({ email: "changed@qq.com", authCode: "new", avatar });
        } else {
          await alice.service.updateSettings({ avatar });
          if (action === "拉黑") await alice.service.blockFriend(code);
          else await alice.service.removeFriend(code);
        }
      }
      return send(credentials, mail);
    };
    await alice.service.pollNow();
    assert.deepEqual(recipients, ["fish-b@qq.com"]);
    assert.equal(transport.mailboxes.get("fish-b@qq.com")!.length, 2);
    assert.equal(transport.mailboxes.get("fish-c@qq.com")!.length, 1);
    if (action === "拉黑") assert.ok(alice.store.getState().blocked.includes("fish-c@qq.com"));
    if (action === "切换邮箱") assert.equal(alice.store.getSettings().email, "changed@qq.com");
  });
}

test("互相申请后，双方均能从匹配的确认信取得刚上传的头像", async () => {
  const { alice, peers: [bob] } = await crossedRequests();
  await alice.service.updateSettings({ avatar: avatarOf("png") });
  await bob.service.updateSettings({ avatar: avatarOf("webp", WEBP) });
  await alice.service.pollNow();
  await bob.service.pollNow();
  await alice.service.pollNow();
  assert.equal(alice.store.getState().friends[0].avatar, avatarOf("webp", WEBP));
  assert.equal(bob.store.getState().friends[0].avatar, avatarOf("png"));
  for (const owner of [alice, bob]) {
    assert.equal(owner.store.getState().friends[0].pendingAcceptFor, undefined);
    assert.equal(owner.store.getState().outgoingRequests.length, 0);
  }
});

async function checkDelayedOriginal(corruptAvatar: boolean) {
  const originalAvatar = avatarOf("jpeg", JPEG);
  const confirmedAvatar = avatarOf("png");
  const { transport, alice, peers: [bob] } = await crossedRequests(1, originalAvatar);
  const toBob = transport.mailboxes.get("fish-b@qq.com")!;
  const toAlice = transport.mailboxes.get("fish-a@qq.com")!;
  const request = toBob.shift()!;
  const original = parseLetter(request);
  assert.equal(original.avatar, originalAvatar);
  assert.ok(verifyParsedAvatar(original, alice.store.getIdentity()!.publicKey));
  await alice.service.updateSettings({ avatar: confirmedAvatar });
  await bob.service.updateSettings({ avatar: avatarOf("webp", WEBP) });
  await alice.service.pollNow();
  const confirmation = toBob.at(-1)!;
  if (corruptAvatar) confirmation.headers[AVATAR_HEADER] = "png:broken";
  const parsedConfirmation = parseLetter(confirmation);
  assert.ok(verifyParsedLetter(parsedConfirmation, alice.store.getIdentity()!.publicKey));
  assert.equal(verifyParsedAvatar(parsedConfirmation, alice.store.getIdentity()!.publicKey), !corruptAvatar);
  await bob.service.pollNow();
  const before = bob.store.getState().friends[0];
  assert.equal(before.pendingRequestId, original.meta.letterId);
  assert.equal(before.avatar, corruptAvatar ? undefined : confirmedAvatar);
  assert.equal(before.avatarSentAt, corruptAvatar ? undefined : parsedConfirmation.meta.sentAt);
  const identity = alice.store.getIdentity()!;
  const meta = makeMeta({
    kind: "friend-request", fromCode: identity.code, fromEmail: "fish-a@qq.com",
    toCode: bob.store.getIdentity()!.code, toEmail: "fish-b@qq.com", publicKey: identity.publicKey,
    letterId: "unrelated-request", sentAt: new Date(Date.now() + 1000).toISOString(),
  });
  const built = buildMailHeaders(meta, "好友申请", "你好", identity.privateKey, avatarOf("webp", WEBP));
  await transport.send({ email: meta.fromEmail, authCode: "x" }, {
    ...built, fromEmail: meta.fromEmail, toEmail: meta.toEmail, fromName: "甲", toName: "乙", text: "你好",
  });
  await bob.service.pollNow();
  assert.equal(toAlice.length, 1);
  assert.deepEqual(bob.store.getState().friends[0], before);
  toBob.push({ ...request, uid: toBob.at(-1)!.uid! + 1 });
  await bob.service.pollNow();
  assert.equal(toAlice.length, 2);
  assert.equal(parseLetter(toAlice.at(-1)!).meta.replyTo, original.meta.letterId);
  await alice.service.pollNow();
  assert.equal(alice.store.getState().friends[0].avatar, avatarOf("webp", WEBP));
  assert.equal(bob.store.getState().friends[0].avatar, corruptAvatar ? originalAvatar : confirmedAvatar);
  assert.equal(bob.store.getState().friends[0].avatarSentAt,
    corruptAvatar ? original.meta.sentAt : parsedConfirmation.meta.sentAt);
  for (const owner of [alice, bob]) {
    const friend = owner.store.getState().friends[0];
    assert.equal(friend.pendingAcceptFor, undefined);
    assert.equal(friend.pendingRequestId, undefined);
  }
  await bob.store.mutateState(state => { state.processedLetterIds = []; });
  toBob.push({ ...request, messageId: "<replay@pond.test>", uid: toBob.at(-1)!.uid! + 1 });
  await bob.service.pollNow();
  assert.equal(toAlice.length, 2);
}

test("确认信头像损坏时从本轮迟到的原申请恢复头像且只补发一次", async () => {
  await checkDelayedOriginal(true);
});
test("确认信头像有效时，较老原申请和较新无关申请都不覆盖它", async () => {
  await checkDelayedOriginal(false);
});

for (const retiredBy of ["remove", "block"] as const) {
  test(`旧关系的未到原申请不能消耗新一轮申请（${retiredBy} 后重启）`, async () => {
    const oldAvatar = avatarOf("png");
    const aliceAvatar = avatarOf("jpeg", JPEG);
    const bobAvatar = avatarOf("webp", WEBP);
    const { transport, alice, peers: [firstBob] } = await crossedRequests(1, oldAvatar);
    const toBob = transport.mailboxes.get("fish-b@qq.com")!;
    const toAlice = transport.mailboxes.get("fish-a@qq.com")!;
    const oldRequest = toBob.shift()!;
    const oldId = parseLetter(oldRequest).meta.letterId;
    await alice.service.pollNow();
    await firstBob.service.pollNow();
    const bobFriend = firstBob.store.getState().friends[0];
    assert.equal(bobFriend.pendingRequestId, oldId);
    assert.equal(bobFriend.avatar, oldAvatar);
    await alice.service.removeFriend(firstBob.store.getIdentity()!.code);
    if (retiredBy === "remove") await firstBob.service.removeFriend(bobFriend.code);
    else {
      await firstBob.service.blockFriend(bobFriend.code);
      await firstBob.service.unblock(bobFriend.code);
    }
    firstBob.service.dispose();
    const bob = svc("fish-b@qq.com", transport, firstBob.files);
    await bob.service.init();
    assert.equal(bob.store.getState().friends.length, 0);
    await alice.service.updateSettings({ avatar: aliceAvatar });
    await bob.service.updateSettings({ avatar: bobAvatar });
    await alice.service.sendFriendRequest((await bob.service.publicState()).identity.friendCard);
    const currentRequest = toBob.pop()!;
    const currentId = parseLetter(currentRequest).meta.letterId;
    await bob.service.sendFriendRequest((await alice.service.publicState()).identity.friendCard);
    const bobRequestId = parseLetter(toAlice.at(-1)!).meta.letterId;
    const replyOffset = toAlice.length;
    await alice.service.pollNow();
    const confirmation = toBob.pop()!;
    assert.equal(parseLetter(confirmation).meta.replyTo, bobRequestId);

    // Assign arrival UIDs, not send UIDs: old original, current confirmation, current original.
    const firstUid = toBob.at(-1)!.uid! + 1;
    toBob.push({ ...oldRequest, uid: firstUid });
    if (retiredBy === "block") {
      await bob.service.pollNow();
      assert.equal(bob.store.getState().friends.length, 0);
      assert.deepEqual(bob.store.getState().outgoingRequests.map(item => item.letterId), [bobRequestId]);
      assert.equal(toAlice.length, replyOffset);
    }
    toBob.push({ ...confirmation, uid: firstUid + 1 }, { ...currentRequest, uid: firstUid + 2 });
    await bob.service.pollNow();
    assert.deepEqual(toAlice.slice(replyOffset).map(mail => parseLetter(mail).meta.replyTo), [currentId]);
    await alice.service.pollNow();
    for (const [owner, avatar] of [[alice, bobAvatar], [bob, aliceAvatar]] as const) {
      const state = owner.store.getState();
      assert.equal(state.friends.length, 1);
      assert.equal(state.friends[0].avatar, avatar);
      assert.equal(state.friends[0].pendingRequestId, undefined);
      assert.equal(state.friends[0].pendingAcceptFor, undefined);
      assert.equal(state.outgoingRequests.length, 0);
    }
    toBob.push({ ...oldRequest, uid: firstUid + 3, messageId: "<old-again@pond.test>" },
      { ...currentRequest, uid: firstUid + 4, messageId: "<current-again@pond.test>" });
    await bob.service.pollNow();
    assert.equal(toAlice.length, replyOffset + 1);
    assert.equal(bob.store.getState().friends[0].avatar, aliceAvatar);
  });
}

test("无关确认信不能抢占互相申请，延迟到达的匹配确认也不能回退新头像", async () => {
  const { transport, alice, peers: [bob] } = await crossedRequests();
  const identity = bob.store.getIdentity()!;
  await alice.service.pollNow();
  const pending = alice.store.getState().friends[0].pendingAcceptFor;
  assert.ok(pending);
  const meta = makeMeta({
    kind: "friend-accept", fromCode: identity.code, fromEmail: "fish-b@qq.com",
    toCode: alice.store.getIdentity()!.code, toEmail: "fish-a@qq.com", publicKey: identity.publicKey,
    replyTo: "unrelated-letter", sentAt: new Date().toISOString(),
  });
  const built = buildMailHeaders(meta, "好友确认", "你好", identity.privateKey, avatarOf("jpeg", JPEG));
  await transport.send({ email: meta.fromEmail, authCode: "x" }, {
    ...built, fromEmail: meta.fromEmail, toEmail: meta.toEmail, fromName: "乙", toName: "甲", text: "你好",
  });
  await alice.service.pollNow();
  assert.equal(alice.store.getState().friends[0].avatar, undefined);
  assert.equal(alice.store.getState().friends[0].pendingAcceptFor, pending);
  await bob.service.updateSettings({ avatar: avatarOf("png") });
  await bob.service.pollNow();
  const box = transport.mailboxes.get("fish-a@qq.com")!;
  const delayed = box.pop()!;
  const newest = avatarOf("webp", WEBP);
  await bob.service.updateSettings({ avatar: newest });
  await bob.service.sendAvatarUpdate({ all: true });
  await alice.service.pollNow();
  box.push({ ...delayed, uid: box.at(-1)!.uid! + 1 });
  await alice.service.pollNow();
  assert.equal(alice.store.getState().friends[0].avatar, newest);
  assert.equal(alice.store.getState().friends[0].pendingAcceptFor, undefined);
});

test("部分投递成功后操作记录保存失败，仍按鱼码区分已投递和失败", async () => {
  const { alice, transport, friends } = await twoRecipients();
  transport.failNextSend = new Error("临时发送失败");
  const save = alice.files.config.save;
  alice.files.config.save = async (name, data) => {
    if (name === "state.json") throw new Error("模拟写入失败");
    await save(name, data);
  };
  const result = await alice.service.sendAvatarUpdate({ all: true });
  assert.equal(result.sent, 1);
  assert.deepEqual(result.delivered, [friends[1].code]);
  assert.deepEqual(result.failed.map((item) => item.code), [friends[0].code]);
  assert.match(result.auditWarning!, /操作记录保存失败/);
});

test("登录失败或限频时中止后续鱼友，不再逐封撞邮箱", async () => {
  const { transport, alice } = await twoRecipients();

  const carolBefore = (transport.mailboxes.get("fish-c@qq.com") ?? []).length;
  transport.failNextSend = new Error("535 Login fail. login frequency limited");
  const result = await alice.service.sendAvatarUpdate({ all: true });
  assert.equal(result.sent, 0);
  assert.equal(result.failed.length, 2);
  assert.match(result.failed[0].error, /535/);
  assert.match(result.failed[1].error, /中止/);
  assert.equal((transport.mailboxes.get("fish-c@qq.com") ?? []).length, carolBefore);
  // 一次失败不该把状态锁死：下一轮还能正常发
  transport.failNextSend = null;
  const retry = await alice.service.sendAvatarUpdate({ all: true });
  assert.equal(retry.sent, 2);
  assert.deepEqual(retry.failed, []);
});

test("被拉黑或封禁的鱼友不收头像更新，指名发也不发", async () => {
  const { transport, alice, bob } = await friendPair();
  const bobState = await bob.service.publicState();
  const bobCode = bobState.identity.code;
  await alice.service.blockFriend(bobCode);
  const before = (transport.mailboxes.get("fish-b@qq.com") ?? []).length;
  await assert.rejects(() => alice.service.sendAvatarUpdate(bobCode), /鱼友不存在|拉黑|封禁/);
  assert.equal((transport.mailboxes.get("fish-b@qq.com") ?? []).length, before);
  assert.equal((await alice.service.publicState()).friends.length, 0);
});

test("网页接口必须明确指定单个鱼码或群发，空白及歧义请求零投递", async () => {
  const { transport, alice: { service, ctx }, friends } = await twoRecipients();
  const sends = test.mock.method(transport, "send");
  const routes = new Map<string, (req: any, res: any) => Promise<void>>();
  ctx.web = {
    page: (path: string, handler: any) => { routes.set("GET " + path, handler); return () => {}; },
    api: (path: string, handler: any) => { routes.set("POST " + path, handler); return () => {}; },
  };
  const { registerWeb } = await import("../src/web.ts");
  await registerWeb(ctx, service);
  const handler = routes.get("POST /plugins/pond-letter/api/avatar-update");
  assert.ok(handler);
  const makeRes = () => {
    const out: any[] = [];
    const res = {
      statusCode: 0, headers: {} as Record<string, string>, writableEnded: false,
      setHeader(k: string, v: string) { this.headers[k] = v; },
      end(body: string) { this.writableEnded = true; out.push(JSON.parse(body)); },
    };
    return { res, out };
  };
  const req = (body: unknown) => ({
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); },
  });
  for (const body of [{}, { code: "" }, { code: "   " }, { code: 123 }, { code: null },
    { all: false }, { all: "true" }, { code: "", all: true }, { code: friends[0].code, all: true }]) {
    const { res, out } = makeRes();
    await handler(req(body), res);
    assert.equal(res.statusCode, 400);
    assert.match(out[0].error, /鱼码/);
  }
  await assert.rejects(service.sendAvatarUpdate(" "), /鱼码/);
  assert.equal(sends.mock.callCount(), 0);
  const single = makeRes();
  await handler(req({ code: " " + friends[0].code + " " }), single.res);
  assert.equal(single.out[0].sent, 1);
  const all = makeRes();
  await handler(req({ all: true }), all.res);
  assert.equal(all.out[0].sent, 2);
  assert.equal(sends.mock.callCount(), 3);
  service.dispose();
});
