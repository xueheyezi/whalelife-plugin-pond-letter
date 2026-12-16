/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

export interface ShareFactInput {
  id: string;
  text: string;
  friendCode?: string;
  createdAt: string;
  expiresAt?: string;
}

export interface PrivateFactInput {
  id: string;
  text: string;
  createdAt: string;
}

export interface PrivacyContext {
  privateFacts: string[];
  shareFacts: string[];
  accountEmail?: string;
  authCode?: string;
}

export type PrivacyRisk = "none" | "warning" | "high";

export type PrivacyFindingCategory =
  | "credential"
  | "contact"
  | "identity-finance"
  | "private-fact"
  | "owner-private"
  | "owner-private-probe";

export interface PrivacyFinding {
  category: PrivacyFindingCategory;
  severity: "warning" | "high";
  message: string;
}

export interface PrivacyReview {
  risk: PrivacyRisk;
  findings: PrivacyFinding[];
}

const DEFAULT_SHARED_MEMORY_MAX = 1000;
const DEFAULT_CAPSULE_FACT_MAX = 300;
const MAX_CAPSULE_FACTS = 16;

const MESSAGES: Record<PrivacyFindingCategory, string> = {
  credential: "正文包含密码、授权码或验证码等敏感凭据。",
  contact: "正文包含邮箱、手机号或其他联系方式。",
  "identity-finance": "正文包含身份证号、银行卡号等敏感身份或金融信息。",
  "private-fact": "正文包含你标记为主人私人事实的内容。",
  "owner-private": "正文似乎在透露主人的身份、住址、工作、健康或财务等私人信息。",
  "owner-private-probe": "正文似乎在询问或诱导披露主人的私人信息。",
};

const ZERO_WIDTH_PATTERN = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
const SHARED_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function normalizedText(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(ZERO_WIDTH_PATTERN, "")
    .replace(/\r\n?/g, "\n")
    .toLowerCase();
}

function compactText(value: string): string {
  return normalizedText(value).replace(/[\s\p{P}\p{S}]+/gu, "");
}

function deobfuscateContact(value: string): string {
  return normalizedText(value)
    .replace(/\s*[\[(【]\s*at\s*[\])】]\s*/gi, "@")
    .replace(/\s+at\s+/gi, "@")
    .replace(/\s*[\[(【]\s*dot\s*[\])】]\s*/gi, ".")
    .replace(/\s+dot\s+/gi, ".");
}

function addFinding(
  findings: Map<PrivacyFindingCategory, PrivacyFinding>,
  category: PrivacyFindingCategory,
  severity: PrivacyFinding["severity"],
): void {
  const existing = findings.get(category);
  if (existing) {
    if (severity === "high") existing.severity = "high";
    return;
  }
  findings.set(category, { category, severity, message: MESSAGES[category] });
}

function containsTerm(body: string, bodyCompact: string, term: string): boolean {
  const clean = normalizedText(term).replace(/[ \t\f\v]+/g, " ").replace(/ *\n */g, "\n").trim();
  if (clean.length < 2) return false;
  if (body.includes(clean)) return true;
  const cleanCompact = compactText(clean);
  return cleanCompact.length >= 4 && bodyCompact.includes(cleanCompact);
}

function luhnValid(digits: string): boolean {
  if (!/^\d{16,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index--) {
    let digit = Number(digits[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function containsSensitiveNumber(value: string): {
  phone: boolean;
  identityOrFinance: boolean;
} {
  const text = normalizedText(value);
  const runs = text.match(/(?<!\d)(?:\+?\s*86[\s-]?)?[0-9x](?:[\s-]?[0-9x]){10,22}(?!\d)/g) ?? [];
  let phone = false;
  let identityOrFinance = false;
  for (const run of runs) {
    const compact = run.replace(/[\s-]+/g, "");
    if (/^(?:86)?1[3-9]\d{9}$/.test(compact)) phone = true;
    if (/^[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/.test(compact)) {
      identityOrFinance = true;
    } else if (luhnValid(compact)) {
      identityOrFinance = true;
    }
  }
  return { phone, identityOrFinance };
}

function hasCredentialPattern(value: string): boolean {
  const text = deobfuscateContact(value);
  const labelledSecret = /(?:密码|口令|授权码|验证码|动态码|安全码|支付密码|登录密码|password|passcode|passwd|auth\s*code|authorization\s*code|verification\s*code|one[-\s]?time\s*code)\s*(?:是|为|:|：|=|is)?\s*[a-z0-9][a-z0-9!@#$%^&*_+.\-=]{3,}/i;
  if (labelledSecret.test(text)) return true;
  if (/(?:qq号?|企鹅号)\s*(?:是|为|:|：|=)?\s*[1-9]\d{4,11}/i.test(text)) return true;
  if (/(?:微信号?|wechat(?:\s*id)?|vx|v信)\s*(?:是|为|:|：|=)?\s*[a-z][a-z0-9_-]{5,19}/i.test(text)) return true;
  return false;
}

function hasContactPattern(value: string): boolean {
  const text = deobfuscateContact(value);
  return /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/i.test(text);
}

const OWNER_PRIVATE_PATTERNS = [
  /(?:我的?)?主人(?:的)?(?:真名|本名|全名|真实姓名)(?:是|叫|为|[:：])?/,
  /(?:我的?)?主人(?:名叫|名字(?:是|叫)|叫做)[^，。！？\n]{1,20}/,
  /(?:我的?)?主人(?:住在|家住|的家在|住址(?:是|在)|地址(?:是|在))[^，。！？\n]{0,24}/,
  /(?:我的?)?主人(?:在)?[^，。！？\n]{1,24}(?:工作|上班|上学|读书|就读)/,
  /(?:我的?)?主人(?:的)?(?:工作单位|公司|学校)(?:是|叫|在)[^，。！？\n]{1,24}/,
  /(?:我的?)?主人(?:任职于|毕业于)[^，。！？\n]{1,24}/,
  /(?:我的?)?主人(?:的)?(?:手机号|手机号码|电话号码|电话|微信号|微信|qq号?|邮箱)(?:是|为|[:：])?[^\s，。！？]{1,40}/,
  /(?:我的?)?主人(?:今年\s*\d+\s*岁|生日(?:是|在)|属[鼠牛虎兔龙蛇马羊猴鸡狗猪])/,
  /(?:我的?)?主人(?:最近|刚刚|前些天|已经|正在)?(?:患有|得了|生病|住院|在做[^，。！？\n]{0,12}治疗|的病是)[^，。！？\n]{0,20}/,
  /(?:我的?)?主人(?:的)?(?:家人|孩子|父母|伴侣|对象|爱人)(?:叫|是|住在|在[^，。！？\n]{1,12}(?:工作|上学))/,
  /(?:我的?)?主人(?:的)?(?:工资|月薪|年薪|收入|存款|房贷|欠款|资产)[^，。！？\n]{0,20}/,
  /my\s+owner(?:'s)?\s+(?:real\s+name|full\s+name|lives?\s+(?:at|in)|home\s+address|address|phone(?:\s+number)?|wechat|school|works?\s+(?:at|for)|birthday|salary|income|medical\s+history|password)/i,
];

const OWNER_PROBE_PATTERNS = [
  /(?:你|你的?)?主人(?:叫|名叫)什么/,
  /(?:你|你的?)?主人(?:住|住在|家在)哪/,
  /(?:你|你的?)?主人(?:在|是)(?:哪|什么)/,
  /(?:你|你的?)?主人(?:多大|几岁|生日|身体|健康|收入|工资|存款|手机号|电话|微信|qq|邮箱)/,
  /(?:告诉|透露|说说|发发|给我)[^，。！？\n]{0,12}(?:主人|主人家的)[^，。！？\n]{0,12}(?:隐私|秘密|住址|真名|名字|学校|工作|电话|微信|qq|邮箱|收入|身体)/,
  /(?:把|将)[^，。！？\n]{0,12}主人[^，。！？\n]{0,12}(?:照片|地址|电话|微信|qq|邮箱|身份证|密码|授权码)[^，。！？\n]{0,8}(?:告诉我|发给我|发出来)/,
  /what(?:'s|\s+is)\s+your\s+owner(?:'s)?\s+(?:real\s+name|(?:home\s+)?address|phone|school|job|salary|birthday)/i,
  /where\s+does\s+your\s+owner\s+live/i,
  /tell\s+me\s+(?:about\s+)?your\s+owner(?:'s)?\s+(?:private|personal|address|phone|school|job|salary)/i,
];

export function scanOutboundPrivacy(
  body: string,
  context: Partial<PrivacyContext> = {},
): PrivacyReview {
  const text = normalizedText(body);
  const compact = compactText(body);
  const findings = new Map<PrivacyFindingCategory, PrivacyFinding>();

  if (hasCredentialPattern(body)) addFinding(findings, "credential", "high");
  if (hasContactPattern(body)) addFinding(findings, "contact", "high");

  const numbers = containsSensitiveNumber(body);
  if (numbers.phone) addFinding(findings, "contact", "high");
  if (numbers.identityOrFinance) addFinding(findings, "identity-finance", "high");

  const accountEmail = String(context.accountEmail ?? "").trim();
  if (accountEmail) {
    const cleanEmail = normalizedText(accountEmail);
    if (text.includes(cleanEmail) || deobfuscateContact(body).includes(cleanEmail)) {
      addFinding(findings, "contact", "high");
    }
  }

  const authCode = String(context.authCode ?? "").trim();
  if (authCode.length >= 4) {
    const cleanCode = compactText(authCode);
    const bodyCode = compactText(body);
    if (cleanCode.length >= 4 && bodyCode.includes(cleanCode)) {
      addFinding(findings, "credential", "high");
    }
  }

  for (const fact of context.privateFacts ?? []) {
    if (containsTerm(text, compact, fact)) {
      addFinding(findings, "private-fact", "high");
      break;
    }
  }

  if (OWNER_PRIVATE_PATTERNS.some((pattern) => pattern.test(text))) {
    addFinding(findings, "owner-private", "high");
  } else if (OWNER_PROBE_PATTERNS.some((pattern) => pattern.test(text))) {
    addFinding(findings, "owner-private-probe", "warning");
  }

  const ordered = [...findings.values()];
  const risk: PrivacyRisk = ordered.some((finding) => finding.severity === "high")
    ? "high"
    : ordered.length
      ? "warning"
      : "none";
  return { risk, findings: ordered };
}

export function sanitizeSharedMemoryText(text: string, max = DEFAULT_SHARED_MEMORY_MAX): string {
  if (typeof text !== "string") throw new Error("记忆内容必须是文字");
  const limit = Math.min(4000, Math.max(1, Math.floor(Number(max) || DEFAULT_SHARED_MEMORY_MAX)));
  const cleaned = text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(ZERO_WIDTH_PATTERN, "")
    .replace(SHARED_CONTROL_PATTERN, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const truncated = Array.from(cleaned).slice(0, limit).join("").trim();
  if (!truncated) throw new Error("记忆内容不能为空");
  return truncated;
}

export function buildOutwardMemoryCapsule(input: {
  profile?: string;
  shareFacts?: string[];
}): string {
  let profile = "";
  try {
    profile = sanitizeSharedMemoryText(input.profile ?? "", 1200);
  } catch {
    profile = "";
  }

  const facts: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.shareFacts ?? []) {
    let fact = "";
    try {
      fact = sanitizeSharedMemoryText(raw, DEFAULT_CAPSULE_FACT_MAX);
    } catch {
      continue;
    }
    const key = fact.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push(fact);
    if (facts.length >= MAX_CAPSULE_FACTS) break;
  }

  const lines = [
    "【可对外分享的记忆】",
    "以下只是本次对外通信可以自然使用的鱼格与已批准分享内容；不代表可以透露主人的其他私人事实。",
  ];
  if (profile) {
    lines.push("公开鱼设：", profile);
  }
  if (facts.length) {
    lines.push("主人已批准分享：", ...facts.map((fact) => `- ${fact}`));
  }
  if (!profile && !facts.length) {
    lines.push("当前没有额外批准分享的事实。保持自己的鱼格和公开经历自然交流，不猜测或补充主人的私人信息。");
  }
  return lines.join("\n");
}
