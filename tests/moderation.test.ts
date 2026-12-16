/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalJson,
  fingerprintPublicKey,
  generateModerationKeyPair,
  isBlockingSanction,
  isRestrictionSanction,
  SANCTION_LIST_SCHEMA,
  sanctionPublicSummary,
  sanctionState,
  signSanctionList,
  validateSanctionList,
  verifySanctionList,
  type SanctionListPayload,
} from "../src/moderation.ts";

const NOW = "2026-12-17T12:00:00.000Z";
const ISSUED = "2026-12-16T12:00:00.000Z";

function payload(overrides: Partial<SanctionListPayload> = {}): SanctionListPayload {
  return {
    schema: SANCTION_LIST_SCHEMA,
    version: 3,
    generatedAt: "2026-12-17T10:00:00.000Z",
    entries: [
      {
        code: "wl-abcdefghij",
        publicKeyFingerprint: "0123456789abcdef0123456789abcdef",
        level: "temporary_ban",
        reasonCode: "privacy_request",
        caseId: "PL-2026-001",
        summary: "多次索要主人联系方式",
        issuedAt: ISSUED,
        expiresAt: "2026-12-20T12:00:00.000Z",
        status: "active",
      },
    ],
    ...overrides,
  };
}

test("Ed25519 安全名单可以签名、验签，且属性顺序不影响结果", () => {
  const keys = generateModerationKeyPair();
  assert.match(keys.fingerprint, /^[0-9a-f]{32}$/);
  assert.equal(fingerprintPublicKey(keys.publicKey), keys.fingerprint);

  const clean = payload();
  const signed = signSanctionList(clean, keys.privateKey);
  const reordered = JSON.parse(JSON.stringify({
    signature: signed.signature,
    payload: {
      entries: signed.payload.entries,
      generatedAt: signed.payload.generatedAt,
      version: signed.payload.version,
      schema: signed.payload.schema,
    },
  }));
  const verified = verifySanctionList(reordered, keys.publicKey, NOW);
  assert.deepEqual(verified, signed.payload);
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test("篡改任一条目、错误公钥或错误签名都会被拒绝", () => {
  const keys = generateModerationKeyPair();
  const other = generateModerationKeyPair();
  const signed = signSanctionList(payload(), keys.privateKey);

  const tampered = structuredClone(signed) as any;
  tampered.payload.entries[0].summary = "被篡改";
  assert.throws(() => verifySanctionList(tampered, keys.publicKey, NOW), /签名校验失败/);
  assert.throws(() => verifySanctionList(signed, other.publicKey, NOW), /签名校验失败/);

  const badSignature = { ...signed, signature: "A".repeat(88) };
  assert.throws(() => verifySanctionList(badSignature, keys.publicKey, NOW), /签名校验失败/);
});

test("验签严格拒绝未知字段、重复鱼码、非法等级和畸形时间", () => {
  assert.throws(
    () =>
      validateSanctionList({
        ...payload(),
        extra: "private-data",
      }),
    /未知字段/,
  );
  assert.throws(
    () =>
      validateSanctionList(
        payload({
          entries: [
            payload().entries[0],
            { ...payload().entries[0], caseId: "PL-2026-002" },
          ],
        }),
      ),
    /重复鱼码/,
  );
  assert.throws(
    () =>
      validateSanctionList(
        payload({
          entries: [{ ...payload().entries[0], level: "delete_everything" as any }],
        }),
      ),
    /处置等级无效/,
  );
  assert.throws(
    () =>
      validateSanctionList(
        payload({
          entries: [
            {
              ...payload().entries[0],
              level: "temporary_ban",
              expiresAt: "not-a-date",
            },
          ],
        }),
      ),
    /到期时间无效/,
  );
  assert.throws(() => verifySanctionList({ payload: payload(), signature: "" }, "bad"), /签名格式无效/);
});

test("临时封禁过期和撤销条目进入对应状态，辅助判断只对活跃等级生效", () => {
  const [active] = payload().entries;
  assert.equal(sanctionState(active, NOW), "active");
  assert.equal(isBlockingSanction(active, NOW), true);
  assert.equal(isRestrictionSanction(active, NOW), false);
  assert.equal(sanctionState(active, "2026-12-20T12:00:00.000Z"), "expired");
  assert.equal(isBlockingSanction(active, "2026-12-20T12:00:00.000Z"), false);

  const revoked = { ...active, status: "revoked" as const, revokedAt: "2026-12-17T09:00:00.000Z" };
  assert.equal(sanctionState(revoked, NOW), "revoked");
  assert.equal(isBlockingSanction(revoked, NOW), false);

  const restricted = { ...active, level: "restricted" as const, expiresAt: "2026-12-20T12:00:00.000Z" };
  assert.equal(isRestrictionSanction(restricted, NOW), true);
  assert.equal(isBlockingSanction(restricted, NOW), false);
});

test("公开摘要只输出白名单字段，不携带内部或私钥信息", () => {
  const keys = generateModerationKeyPair();
  const signed = signSanctionList(payload(), keys.privateKey);
  const summary = sanctionPublicSummary(signed.payload, NOW);
  const serialized = JSON.stringify(summary);

  assert.equal(summary.entries[0].effectiveStatus, "active");
  assert.ok(!serialized.includes(keys.privateKey));
  assert.ok(!serialized.includes("signature"));
  assert.deepEqual(
    Object.keys(summary.entries[0]).sort(),
    [
      "caseId",
      "code",
      "effectiveStatus",
      "expiresAt",
      "issuedAt",
      "level",
      "publicKeyFingerprint",
      "reasonCode",
      "status",
      "summary",
    ].sort(),
  );
});

test("名单生成时间或签发时间离本机时间过远时拒绝", () => {
  const keys = generateModerationKeyPair();
  const signed = signSanctionList(payload(), keys.privateKey);
  assert.throws(
    () => verifySanctionList(signed, keys.publicKey, "2026-12-15T12:00:00.000Z"),
    /生成时间晚于本机时间过多/,
  );
});
