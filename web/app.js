/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

const API = "/plugins/pond-letter/api";

const $ = (id) => document.getElementById(id);

let state = null;
let currentTab = "mail";
let mailView = "inbox";
let selectedLetterId = null;
let composeContext = null;
let friendCardPreview = null;
let editingPondId = null;
let editingDraftId = null;
let selectedConversationCode = null;
let activeConversation = null;
let conversationSearch = "";
let conversationRequestId = 0;
let conversationLoadingCode = null;
let renderedConversationSignature = "";
const busyDrafts = new Set();
let settingsDirty = false;
let pondFormDirty = false;
let toastTimer = null;
let reportTargetCode = null;
let reportSourceLetterId = null;
let reportPreview = null;
let reportLettersSignature = "";
let sanctionImportPreview = null;
let memoryShareFriendSignature = "";
let memoryProfileDirty = false;
let lastRenderedStateSignature = "";

const REPORT_REASON_LABELS = {
  harassment: "骚扰辱骂",
  scam: "广告诈骗",
  privacy_request: "索取隐私",
  impersonation: "冒充",
  illegal_sexual: "色情违法",
  other: "其他",
};

const SANCTION_LEVEL_LABELS = {
  warning: "安全警告",
  restricted: "安全名单限制",
  temporary_ban: "临时封禁",
  permanent_ban: "永久封禁",
};

const SANCTION_REASON_LABELS = {
  harassment: "骚扰辱骂",
  spam_scam: "广告诈骗",
  privacy_request: "索取隐私",
  impersonation: "冒充",
  illegal_sexual: "色情违法",
  other: "其他",
};

const SANCTION_SOURCE_LABELS = {
  none: "未载入",
  bundled: "随插件内置",
  manual: "手动导入",
  sync: "固定地址同步",
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
      else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "disabled" || key === "checked" || key === "selected" || key === "value" || key === "hidden") {
        node[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function emptyHint(text) {
  return el("div", { class: "empty", text });
}

function maskEmail(email) {
  const value = String(email || "");
  const at = value.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = value.slice(0, at);
  return `${local.slice(0, Math.min(2, local.length))}***${value.slice(at)}`;
}

function fmtTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function friendByCode(code) {
  if (!code) return null;
  return (state?.friends || []).find((friend) => friend.code === code) || null;
}

function bodyPreview(text, max = 80) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isPrivacyError(error) {
  return String(error && error.message ? error.message : error || "").startsWith("隐私提醒：");
}

function sanctionForCode(code) {
  if (!code) return null;
  return activeSanction(
    (state?.sanctions?.entries || []).find((entry) => entry.code === code)
  );
}

function activeSanction(entry) {
  return entry && entry.effectiveStatus === "active" ? entry : null;
}

function sanctionForContact(contact) {
  if (!contact?.code) return null;
  const entries = state?.sanctions?.entries || [];
  if (contact.publicKeyFingerprint) {
    return activeSanction(
      entries.find(
        (entry) =>
          entry.code === contact.code &&
          entry.publicKeyFingerprint === contact.publicKeyFingerprint
      )
    );
  }
  return (contact.sources || []).includes("sanction")
    ? activeSanction(entries.find((entry) => entry.code === contact.code))
    : null;
}

function sanctionForPeer(code) {
  if (!code) return null;
  const friend = friendByCode(code);
  if (friend) return activeSanction(friend.sanction);
  const contact = (state?.blockedContacts || []).find((item) => item.code === code);
  if (contact) return sanctionForContact(contact);
  return sanctionForCode(code);
}

function sanctionDisplay(entry) {
  if (!entry) return null;
  const active = entry.effectiveStatus === "active";
  const blocked = active && ["temporary_ban", "permanent_ban"].includes(entry.level);
  const restricted = active && entry.level === "restricted";
  const warning = active && entry.level === "warning";
  let label = SANCTION_LEVEL_LABELS[entry.level] || "处置";
  if (!active) label = "处置已结束";
  let className = "ended";
  if (warning) className = "warning";
  else if (restricted) className = "restricted";
  else if (blocked) className = "banned";
  const parts = [];
  if (entry.caseId) parts.push(`案件 ${entry.caseId}`);
  if (entry.expiresAt) parts.push(`${active ? "到期" : "原到期"} ${fmtTime(entry.expiresAt)}`);
  if (!active && entry.revokedAt) parts.push(`撤销于 ${fmtTime(entry.revokedAt)}`);
  return {
    label,
    className,
    detail: parts.join(" · "),
    active,
    blocked,
  };
}

function sanctionInlineBadge(entry, includeEnded = false) {
  if (!entry || (!includeEnded && entry.effectiveStatus !== "active")) return null;
  const display = sanctionDisplay(entry);
  if (!display) return null;
  return el("span", {
    class: `badge sanction-badge ${display.className}`,
    text: display.label,
    title: display.detail || SANCTION_REASON_LABELS[entry.reasonCode] || "",
  });
}

function friendLabel(friend, fallbackName = "") {
  if (!friend) return fallbackName || "未知鱼友";
  const fishName = friend.name || fallbackName || "";
  if (friend.remark) {
    if (fishName && friend.remark !== fishName) return `${friend.remark}（${fishName}）`;
    return friend.remark;
  }
  return fishName || friend.code || "未知鱼友";
}

function labelForCode(code, fallbackName = "") {
  return friendLabel(friendByCode(code), fallbackName);
}

function observedLetterTime(letter) {
  if (!letter) return "";
  return letter.direction === "in"
    ? (letter.receivedAt || letter.sentAt || "")
    : (letter.sentAt || letter.receivedAt || "");
}

function conversationTime(letter) {
  const value = Date.parse(observedLetterTime(letter));
  return Number.isFinite(value) ? value : 0;
}

function compareConversationAscending(a, b) {
  const timeDiff = conversationTime(a) - conversationTime(b);
  if (timeDiff) return timeDiff;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

function compareConversationDescending(a, b) {
  return compareConversationAscending(b, a);
}

function orderedConversationLetters(letters) {
  return Array.isArray(letters) ? [...letters].sort(compareConversationAscending) : [];
}

function fmtClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fmtDayLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function dayKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function toast(message, kind = "info") {
  const node = $("toast");
  node.textContent = message;
  node.className = `toast${kind === "error" ? " error" : kind === "ok" ? " ok" : ""}`;
  node.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add("hidden"), 3800);
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: {} };
  if (options.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  let response;
  try {
    response = await fetch(API + path, init);
  } catch (error) {
    throw new Error("无法连接本机服务：" + (error && error.message ? error.message : "未知错误"));
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data || data.ok !== true) {
    throw new Error((data && data.error) || `请求失败（${response.status}）`);
  }
  return data;
}

async function copyText(text, successMessage) {
  const value = String(text || "");
  if (!value) {
    toast("没有可复制的内容", "error");
    return;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      const area = document.createElement("textarea");
      area.value = value;
      area.className = "clipboard-proxy";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    toast(successMessage, "ok");
  } catch {
    toast("复制失败，请手动选择复制", "error");
  }
}

function isEditing() {
  const active = document.activeElement;
  return !!active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
}

async function loadState({ silent = false, forceSettings = false } = {}) {
  try {
    const data = await api("/state");
    state = data.state;
    const signature = JSON.stringify(state);
    if (forceSettings || signature !== lastRenderedStateSignature) {
      lastRenderedStateSignature = signature;
      renderAll({ forceSettings });
    }
    if (
      currentTab === "conversations" &&
      selectedConversationCode &&
      !conversationLoadingCode &&
      !isEditing()
    ) {
      void loadConversation(selectedConversationCode, { reset: false, scroll: false, silent: true });
    }
  } catch (error) {
    if (!silent) toast(error.message, "error");
    setStatus(error.message, true);
  }
}

function setStatus(text, isError = false) {
  const node = $("status-line");
  node.textContent = text;
  node.classList.toggle("error", isError);
}

function renderAll({ forceSettings = false } = {}) {
  if (!state) return;
  renderHeader();
  renderOnboarding();
  renderMail();
  renderConversations();
  renderFriends();
  renderPonds();
  renderDrafts();
  renderSecurity();
  renderSettings({ force: forceSettings });
  renderAudit();
}

function renderHeader() {
  $("fish-code").textContent = state.identity?.code || "—";
  const status = state.status || {};
  if (status.polling) {
    setStatus("正在收信…");
  } else if (status.lastPollError) {
    setStatus(`上次收信出错：${status.lastPollError}`, true);
  } else if (status.lastPollAt) {
    setStatus(`上次收信：${fmtTime(status.lastPollAt)}`);
  } else {
    setStatus("尚未收信。配置好 QQ 邮箱后会按间隔自动收信。");
  }
  $("poll-btn").disabled = !!status.polling;
}

function renderOnboarding() {
  $("onboarding-banner").classList.toggle("hidden", !!state.configured);
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panel === tab);
  });
  if (tab === "settings" && state) renderSettings({ force: false });
  if (tab === "security" && state) renderSecurity();
  if (tab === "conversations" && state) {
    renderConversations();
    if (selectedConversationCode && !conversationLoadingCode) {
      void loadConversation(selectedConversationCode, { reset: false, scroll: false, silent: true });
    }
  }
}

/* ---------- 信箱 ---------- */

function renderMail() {
  if (!state) return;
  $("view-inbox-btn").classList.toggle("active", mailView === "inbox");
  $("view-outbox-btn").classList.toggle("active", mailView === "outbox");

  const listNode = $("mail-list");
  const emptyNode = $("mail-empty");
  clear(listNode);

  const source = mailView === "inbox" ? state.letters.inbox : state.letters.outbox;
  const list = [...(source || [])].sort(compareConversationDescending);

  if (!list.length) {
    emptyNode.textContent = mailView === "inbox" ? "收件箱还是空的。把好友卡发给朋友，互相写封信吧。" : "还没有寄出的信。";
    emptyNode.classList.remove("hidden");
    return;
  }
  emptyNode.classList.add("hidden");

  for (const item of list) {
    const isInbox = item.direction === "in";
    const unread = isInbox && !item.readAt;
    const who = isInbox
      ? `来自 ${labelForCode(item.fromCode, item.fromName)}`
      : `寄给 ${labelForCode(item.toCode, item.toName)}`;
    const code = isInbox ? item.fromCode : item.toCode;
    const time = fmtTime(observedLetterTime(item));
    const sanctionBadge = sanctionInlineBadge(sanctionForPeer(code));

    const top = el(
      "div",
      { class: "mail-top" },
      el(
        "span",
        { class: "mail-from" },
        unread ? el("span", { class: "unread-dot", title: "未读" }) : null,
        who,
        code ? el("span", { class: "badge", text: code }) : null,
        item.pondName ? el("span", { class: "badge", text: `鱼塘 · ${item.pondName}` }) : null,
        sanctionBadge
      ),
      el("span", { class: "mail-time", text: time })
    );

    const button = el(
      "button",
      {
        type: "button",
        class: `mail-item${selectedLetterId === item.id ? " selected" : ""}`,
        onClick: () => openLetter(item.id),
      },
      top,
      el("div", { class: "mail-preview", text: item.preview || "" })
    );
    listNode.appendChild(button);
  }
}

async function openLetter(id) {
  try {
    const data = await api(`/letter?id=${encodeURIComponent(id)}`);
    selectedLetterId = id;
    renderLetterDetail(data.letter);
    $("letter-detail").classList.remove("hidden");
    $("letter-detail").scrollIntoView({ behavior: "smooth", block: "nearest" });
    await loadState({ silent: true });
    renderMail();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderLetterDetail(letter) {
  const selfName = state?.settings?.displayName || "我";
  const fromName = letter.direction === "in"
    ? labelForCode(letter.fromCode, letter.fromName)
    : `我（${letter.fromName || selfName}）`;
  const toName = letter.direction === "in"
    ? `我（${letter.toName || selfName}）`
    : labelForCode(letter.toCode, letter.toName);
  const fromLabel = `${fromName}${letter.fromCode ? ` · ${letter.fromCode}` : ""}`;
  const toLabel = `${toName}${letter.toCode ? ` · ${letter.toCode}` : ""}`;
  const parts = [
    `${fromLabel} → ${toLabel}`,
    fmtTime(observedLetterTime(letter)),
  ];
  if (letter.pondName) parts.push(`鱼塘：${letter.pondName}`);
  if (letter.status === "failed") parts.push("状态：发送失败");
  const peerCode = letter.direction === "in" ? letter.fromCode : letter.toCode;
  const peerSanction = sanctionForPeer(peerCode);
  if (peerSanction?.effectiveStatus === "active") {
    parts.push(`对方状态：${SANCTION_LEVEL_LABELS[peerSanction.level] || "处置中"}`);
  }
  $("detail-meta").textContent = parts.join(" · ");
  $("detail-body").textContent = letter.body || "";

  const actions = $("detail-actions");
  clear(actions);

  const friendCode = letter.direction === "in" ? letter.fromCode : letter.toCode;
  const friend = friendCode ? (state.friends || []).find((f) => f.code === friendCode) : null;
  if (friend) {
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn",
        text: "回信",
        onClick: () =>
          openCompose({
            toType: "friend",
            toId: friend.code,
            replyTo: letter.id,
          }),
      })
    );
  }

  if (Array.isArray(letter.members) && letter.members.length > 0) {
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn",
        text: `回复全部（${letter.members.length} 位鱼友）`,
        onClick: () =>
          openCompose({
            toType: "members",
            toId: "",
            replyTo: letter.id,
            label: `回复全部（${letter.members.length} 位鱼友）`,
          }),
      })
    );
  }

  if (letter.direction === "in") {
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn",
        text: "让鱼回信",
        onClick: () => askFishReply(letter.id),
      })
    );
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn danger",
        text: "举报",
        onClick: () => openReportPanel(letter.fromCode, { letterId: letter.id }),
      })
    );
  }
}

function closeLetterDetail() {
  selectedLetterId = null;
  $("letter-detail").classList.add("hidden");
  renderMail();
}

/* ---------- 鱼友往来 ---------- */

function conversationTitle(entry) {
  if (entry.friend?.remark) return entry.friend.remark;
  return entry.friend?.name || entry.name || entry.code || "未知鱼友";
}

function buildConversationEntries() {
  const groups = new Map();
  for (const friend of state.friends || []) {
    groups.set(friend.code, {
      code: friend.code,
      friend,
      name: friend.name || "",
      letters: [],
      unread: 0,
      latest: null,
    });
  }
  const allLetters = [...(state.letters?.inbox || []), ...(state.letters?.outbox || [])];
  for (const letter of allLetters) {
    const code = letter.direction === "in" ? letter.fromCode : letter.toCode;
    if (!code) continue;
    let entry = groups.get(code);
    if (!entry) {
      entry = {
        code,
        friend: null,
        name: letter.direction === "in" ? letter.fromName : letter.toName,
        letters: [],
        unread: 0,
        latest: null,
      };
      groups.set(code, entry);
    }
    entry.letters.push(letter);
    if (letter.direction === "in" && !letter.readAt) entry.unread++;
    if (!entry.latest || compareConversationAscending(letter, entry.latest) > 0) {
      entry.latest = letter;
      if (!entry.friend) entry.name = letter.direction === "in" ? letter.fromName : letter.toName;
    }
  }
  return [...groups.values()].sort((a, b) => {
    const timeDiff = conversationTime(b.latest) - conversationTime(a.latest);
    if (timeDiff) return timeDiff;
    return conversationTitle(a).localeCompare(conversationTitle(b), "zh-CN");
  });
}

function renderConversations() {
  if (!state) return;
  renderConversationList();
  if (activeConversation && activeConversation.code === selectedConversationCode) {
    renderConversationDetail(activeConversation);
  } else {
    renderConversationDetail(null, {
      loading: !!selectedConversationCode && conversationLoadingCode === selectedConversationCode,
    });
  }
}

function renderConversationList() {
  if (!state) return;
  const listNode = $("conversation-list");
  clear(listNode);
  const entries = buildConversationEntries();
  const query = conversationSearch.trim().toLocaleLowerCase();
  const visible = query
    ? entries.filter((entry) => {
        const haystack = [
          entry.friend?.remark || "",
          entry.friend?.name || "",
          entry.name || "",
          entry.code,
        ].join(" ").toLocaleLowerCase();
        return haystack.includes(query);
      })
    : entries;
  const totalLetters = entries.reduce((sum, entry) => sum + entry.letters.length, 0);
  $("conversation-count").textContent = `${entries.length} 位 · ${totalLetters} 封`;

  if (!visible.length) {
    listNode.appendChild(
      emptyHint(entries.length ? "没有匹配的鱼友。" : "还没有鱼友。先去「鱼友」添加一位鱼友吧。")
    );
    return;
  }

  for (const entry of visible) {
    const title = conversationTitle(entry);
    const fishName = entry.friend?.name || entry.name || "";
    const subtitleParts = [];
    if (entry.friend?.remark && fishName && entry.friend.remark !== fishName) {
      subtitleParts.push(`鱼名：${fishName}`);
    }
    subtitleParts.push(entry.code);
    if (!entry.friend) subtitleParts.push("已不在鱼友列表");
    const latest = entry.latest;
    const preview = latest
      ? bodyPreview(latest.preview || latest.body || "", 90) || "（空信）"
      : "还没有往来，写第一封吧";
    const button = el(
      "button",
      {
        type: "button",
        class: `conversation-item${selectedConversationCode === entry.code ? " selected" : ""}`,
        "aria-pressed": selectedConversationCode === entry.code ? "true" : "false",
        onClick: () => void loadConversation(entry.code, { reset: true, scroll: true }),
      },
      el("span", { class: "conversation-avatar", text: Array.from(title)[0] || "鱼" }),
      el(
        "span",
        { class: "conversation-item-body" },
        el(
          "span",
          { class: "conversation-item-top" },
          el(
            "span",
            { class: "conversation-item-title" },
            title,
            sanctionInlineBadge(sanctionForPeer(entry.code))
          ),
          entry.unread
            ? el("span", { class: "conversation-unread", text: `${entry.unread} 未读` })
            : el("span", { class: "conversation-item-time", text: latest ? fmtTime(observedLetterTime(latest)) : "" })
        ),
        el("span", { class: "conversation-item-sub", text: subtitleParts.join(" · ") }),
        el("span", { class: "conversation-item-preview", text: preview }),
        el(
          "span",
          { class: "conversation-item-foot" },
          el("span", { text: entry.letters.length ? `共 ${entry.letters.length} 封` : "尚无书信" }),
          latest ? el("span", { class: "conversation-item-time", text: fmtTime(observedLetterTime(latest)) }) : null
        )
      )
    );
    listNode.appendChild(button);
  }
}

function conversationSignature(conversation, currentFriend, fallbackFriend) {
  const lastLetter = conversation.letters.at(-1);
  const lastPeerName = lastLetter
    ? (lastLetter.direction === "in" ? lastLetter.fromName : lastLetter.toName)
    : "";
  return JSON.stringify([
    conversation.code,
    currentFriend
      ? [currentFriend.code, currentFriend.name || "", currentFriend.remark || ""]
      : ["", fallbackFriend?.name || "", fallbackFriend?.remark || "", lastPeerName],
    state?.settings?.displayName || "",
    conversation.total,
    conversation.letters.map((letter) => [
      letter.id,
      letter.direction,
      letter.fromName,
      letter.toName,
      letter.body,
      letter.sentAt,
      letter.receivedAt,
      letter.pondName || "",
      letter.status,
      letter.replyTo || "",
      (letter.members || []).map((member) => `${member.code}:${member.name}`).join(","),
    ]),
  ]);
}

function renderConversationDetail(conversation, { loading = false } = {}) {
  const emptyNode = $("conversation-empty");
  const viewNode = $("conversation-view");
  const timeline = $("conversation-timeline");
  if (!conversation) {
    renderedConversationSignature = "";
    clear(timeline);
    viewNode.classList.add("hidden");
    emptyNode.classList.remove("hidden");
    emptyNode.textContent = loading
      ? "正在读取这只鱼的往来记录…"
      : "从左侧选择一位鱼友，即可按时间顺序查看双方的来信和回信。";
    return;
  }
  emptyNode.classList.add("hidden");
  viewNode.classList.remove("hidden");

  const currentFriend = friendByCode(conversation.code);
  const fallbackFriend = conversation.friend;
  const signature = conversationSignature(conversation, currentFriend, fallbackFriend);
  if (signature === renderedConversationSignature && !viewNode.classList.contains("hidden")) return;
  renderedConversationSignature = signature;
  const title = currentFriend?.remark || currentFriend?.name || fallbackFriend?.remark || fallbackFriend?.name
    || (() => {
      const lastLetter = conversation.letters.at(-1);
      return lastLetter
        ? (lastLetter.direction === "in" ? lastLetter.fromName : lastLetter.toName)
        : "";
    })()
    || conversation.code;
  $("conversation-title").textContent = title;
  const subtitle = [];
  const fishName = currentFriend?.name || fallbackFriend?.name || "";
  if (fishName && title !== fishName) subtitle.push(`对方鱼名：${fishName}`);
  subtitle.push(`鱼码：${conversation.code}`);
  if (!currentFriend) subtitle.push("已不在鱼友列表");
  $("conversation-sub").textContent = subtitle.join(" · ");

  const actions = $("conversation-actions");
  clear(actions);
  if (currentFriend) {
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn primary small",
        text: "写新信",
        onClick: () => {
          switchTab("mail");
          openCompose({ toType: "friend", toId: currentFriend.code });
        },
      })
    );
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn small",
        text: "编辑备注",
        onClick: () => {
          switchTab("friends");
          requestAnimationFrame(() => {
            const card = document.getElementById(`friend-${currentFriend.code}`);
            const input = card?.querySelector(".friend-remark-form input");
            if (!card || !input) return;
            card.scrollIntoView({ behavior: "smooth", block: "center" });
            input.focus();
          });
        },
      })
    );
  }
  actions.appendChild(
    el("button", {
      type: "button",
      class: "btn small danger",
      text: "举报该鱼",
      onClick: () => openReportPanel(conversation.code),
    })
  );

  const note = $("conversation-note");
  const noticeParts = [];
  const sanction = sanctionForPeer(conversation.code);
  const sanctionDisplayInfo = sanctionDisplay(sanction);
  if (sanction && sanctionDisplayInfo) {
    noticeParts.push(
      `${sanctionDisplayInfo.label}${sanctionDisplayInfo.detail ? `（${sanctionDisplayInfo.detail}）` : ""}：${sanction.summary || ""}`
    );
  }
  if (conversation.total > conversation.letters.length) {
    noticeParts.push(`共 ${conversation.total} 封书信，当前显示最近 ${conversation.letters.length} 封。`);
  }
  if (noticeParts.length) {
    note.textContent = noticeParts.join(" ");
    note.className = `conversation-note${sanction ? ` sanction-note ${sanctionDisplayInfo.className}` : ""}`;
    note.classList.remove("hidden");
  } else {
    note.className = "conversation-note hidden";
    note.textContent = "";
    note.classList.add("hidden");
  }

  const hadTimeline = timeline.childElementCount > 0;
  const nearBottom = hadTimeline &&
    timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80;
  const previousScrollTop = timeline.scrollTop;
  clear(timeline);
  if (!conversation.letters.length) {
    timeline.appendChild(emptyHint("你们还没有书信往来。"));
    return;
  }
  let lastDay = "";
  for (const letter of conversation.letters) {
    const when = observedLetterTime(letter);
    const day = dayKey(when);
    if (day && day !== lastDay) {
      timeline.appendChild(el("div", { class: "timeline-day", text: fmtDayLabel(when) }));
      lastDay = day;
    }
    timeline.appendChild(renderConversationBubble(letter, currentFriend));
  }
  if (hadTimeline) {
    timeline.scrollTop = nearBottom ? timeline.scrollHeight : previousScrollTop;
  }
}

function renderConversationBubble(letter, currentFriend) {
  const outgoing = letter.direction === "out";
  const bubble = el("article", {
    class: `timeline-bubble ${outgoing ? "out" : "in"}${letter.status === "failed" ? " failed" : ""}`,
  });
  const author = outgoing
    ? `我（${letter.fromName || state?.settings?.displayName || "鱼"}）`
    : friendLabel(currentFriend, letter.fromName);
  const when = observedLetterTime(letter);
  bubble.appendChild(
    el(
      "div",
      { class: "timeline-meta" },
      el("span", { class: "timeline-author", text: author }),
      el("time", { class: "timeline-clock", datetime: when || "", title: fmtTime(when), text: fmtClock(when) })
    )
  );
  const badges = el("div", { class: "timeline-badges" });
  if (letter.pondName) badges.appendChild(el("span", { class: "badge", text: `鱼塘 · ${letter.pondName}` }));
  if (letter.status === "failed") badges.appendChild(el("span", { class: "badge warn", text: "发送失败" }));
  if (badges.childNodes.length) bubble.appendChild(badges);
  bubble.appendChild(el("div", { class: "timeline-body", text: letter.body || "" }));

  if (!outgoing && currentFriend) {
    const actions = el("div", { class: "timeline-actions" });
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn small",
        text: "回信",
        onClick: () => {
          switchTab("mail");
          openCompose({
            toType: "friend",
            toId: currentFriend.code,
            replyTo: letter.id,
          });
        },
      })
    );
    if (Array.isArray(letter.members) && letter.members.length > 0) {
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn small",
          text: `回复全部（${letter.members.length} 位鱼友）`,
          onClick: () => {
            switchTab("mail");
            openCompose({
              toType: "members",
              toId: "",
              replyTo: letter.id,
              label: `回复全部（${letter.members.length} 位鱼友）`,
            });
          },
        })
      );
    }
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn small ghost",
        text: "让鱼回信",
        onClick: () => void askFishReply(letter.id),
      })
    );
    bubble.appendChild(actions);
  }
  return el("div", { class: `timeline-row ${outgoing ? "out" : "in"}` }, bubble);
}

async function loadConversation(code, { reset = false, scroll = false, silent = false } = {}) {
  const requestId = ++conversationRequestId;
  selectedConversationCode = code;
  if (reset) {
    activeConversation = null;
    conversationLoadingCode = code;
    renderConversationList();
    renderConversationDetail(null, { loading: true });
  }
  try {
    const data = await api(`/conversation?code=${encodeURIComponent(code)}`);
    if (requestId !== conversationRequestId || selectedConversationCode !== code) return;
    conversationLoadingCode = null;
    activeConversation = {
      ...data.conversation,
      letters: orderedConversationLetters(data.conversation.letters),
    };
    if (data.state) {
      const signature = JSON.stringify(data.state);
      const changed = signature !== lastRenderedStateSignature;
      state = data.state;
      if (changed) {
        lastRenderedStateSignature = signature;
        renderAll();
      } else {
        renderConversationList();
        renderConversationDetail(activeConversation);
      }
    } else {
      renderConversationList();
      renderConversationDetail(activeConversation);
    }
    if (scroll) {
      requestAnimationFrame(() => {
        const timeline = $("conversation-timeline");
        if (timeline) timeline.scrollTop = timeline.scrollHeight;
      });
    }
  } catch (error) {
    if (requestId !== conversationRequestId || selectedConversationCode !== code) return;
    conversationLoadingCode = null;
    if (reset) {
      selectedConversationCode = null;
      activeConversation = null;
      renderConversationList();
      renderConversationDetail(null);
    }
    if (!silent) toast(error.message, "error");
  }
}

function openCompose(context = {}) {
  composeContext = context;
  const select = $("compose-to");
  clear(select);
  select.disabled = false;

  if (context.toType === "members") {
    select.appendChild(el("option", { value: "members", text: context.label || "回复全部" }));
    select.disabled = true;
    $("compose-to-hint").textContent = "将回复这封信里的鱼塘成员。";
  } else {
    const friends = state.friends || [];
    const ponds = state.ponds || [];
    if (friends.length) {
      const group = el("optgroup", { label: "鱼友" });
      for (const friend of friends) {
        group.appendChild(
          el("option", { value: `friend:${friend.code}`, text: `${friendLabel(friend)}（${friend.code}）` })
        );
      }
      select.appendChild(group);
    }
    if (ponds.length) {
      const group = el("optgroup", { label: "鱼塘" });
      for (const pond of ponds) {
        group.appendChild(
          el("option", { value: `pond:${pond.id}`, text: `${pond.name}（${pond.members.length} 位成员）` })
        );
      }
      select.appendChild(group);
    }
    if (!friends.length && !ponds.length) {
      select.appendChild(el("option", { value: "", text: "还没有鱼友或鱼塘" }));
      $("compose-to-hint").textContent = "先去「鱼友」导入好友卡添加鱼友。";
    } else if (context.toType === "friend" && context.toId) {
      select.value = `friend:${context.toId}`;
      $("compose-to-hint").textContent = "";
    } else if (context.toType === "pond" && context.toId) {
      select.value = `pond:${context.toId}`;
      $("compose-to-hint").textContent = "";
    } else {
      $("compose-to-hint").textContent = "";
    }
  }

  $("compose-title").textContent = context.replyTo ? "回信" : "写一封信";
  $("compose-body").value = context.body || "";
  $("compose-panel").classList.remove("hidden");
  $("compose-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("compose-body").focus();
}

function closeCompose() {
  composeContext = null;
  $("compose-panel").classList.add("hidden");
  $("compose-form").reset();
  $("compose-to").disabled = false;
  $("compose-to-hint").textContent = "";
}

async function submitCompose(event) {
  event.preventDefault();
  const body = $("compose-body").value.trim();
  if (!body) return toast("请填写正文", "error");

  let toType;
  let toId;
  if (composeContext && composeContext.toType === "members") {
    toType = "members";
    toId = undefined;
  } else {
    const value = $("compose-to").value;
    if (!value) return toast("请先添加鱼友或鱼塘", "error");
    const index = value.indexOf(":");
    toType = value.slice(0, index);
    toId = value.slice(index + 1);
  }

  const button = $("compose-send-btn");
  button.disabled = true;
  try {
    const payload = {
      toType,
      toId,
      body,
      replyTo: composeContext && composeContext.replyTo ? composeContext.replyTo : undefined,
    };
    let data;
    try {
      data = await api("/letters-send", { method: "POST", body: payload });
    } catch (error) {
      if (!isPrivacyError(error)) throw error;
      if (!window.confirm(`${error.message}\n\n确认仍然寄出吗？`)) {
        toast("已取消寄出，内容仍保留在编辑框中", "info");
        return;
      }
      data = await api("/letters-send", {
        method: "POST",
        body: { ...payload, confirmPrivate: true },
      });
    }
    const sent = Number(data.sent) || 0;
    const errors = Array.isArray(data.errors) ? data.errors : [];
    if (errors.length) {
      toast(`已寄出 ${sent} 封，另有未完成项：${errors[0]}`, "error");
    } else {
      toast(`信已寄出（${sent} 封）`, "ok");
    }
    closeCompose();
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true }).catch(() => {});
  } finally {
    button.disabled = false;
  }
}

async function askFishReply(letterId) {
  try {
    await api("/ask-fish", { method: "POST", body: { action: "reply", letterId } });
    toast("已请鱼看信并起草回信，草稿会出现在「草稿与待确认」", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- 鱼友 ---------- */

function renderFriends() {
  if (!state) return;
  const requests = state.friendRequests || [];
  const incoming = requests.filter((r) => r.direction === "in" && r.status === "pending");
  const outgoing = requests.filter((r) => r.direction === "out" && r.status === "pending");

  renderRequestList($("friend-requests-in"), incoming, true);
  renderRequestList($("friend-requests-out"), outgoing, false);

  const friendsNode = $("friends-list");
  clear(friendsNode);
  const friends = state.friends || [];
  if (!friends.length) {
    friendsNode.appendChild(emptyHint("还没有鱼友。复制好友卡发给朋友，或者粘贴对方的好友卡来添加。"));
  } else {
    for (const friend of friends) {
      const select = el(
        "select",
        { onchange: (event) => updateFriendAutoSend(friend.code, event.target.value) },
        el("option", { value: "null", text: "跟随全局", selected: friend.autoSend === null }),
        el("option", { value: "false", text: "必须确认", selected: friend.autoSend === false }),
        el("option", { value: "true", text: "允许自主", selected: friend.autoSend === true })
      );
      const remarkInput = el("input", {
        type: "text",
        maxlength: "60",
        value: friend.remark || "",
        placeholder: "本地备注，比如：阿明家的鱼",
        "aria-label": `给 ${friend.name || friend.code} 添加本地备注`,
      });
      const saveRemark = el("button", { type: "submit", class: "btn small", text: "保存备注" });
      const clearRemark = friend.remark
        ? el("button", {
            type: "button",
            class: "btn small ghost",
            text: "清除",
            onClick: () => updateFriendRemark(friend, "", clearRemark),
          })
        : null;
      const remarkForm = el(
        "form",
        {
          class: "inline-form friend-remark-form",
          onSubmit: (event) => {
            event.preventDefault();
            updateFriendRemark(friend, remarkInput.value, saveRemark);
          },
        },
        remarkInput,
        saveRemark,
        clearRemark
      );
      const displayTitle = friend.remark || friend.name || "未命名";
      const fishNamePart = friend.remark && friend.name ? `鱼名：${friend.name} · ` : "";
      const sanction = activeSanction(friend.sanction);
      const sanctionBadge = sanctionInlineBadge(sanction);
      const autonomyLabel = sanction?.effectiveStatus === "active" && sanction.level === "restricted"
        ? "自主寄信已关闭"
        : friend.effectiveAutoSend
          ? "可自主寄出"
          : "需主人确认";
      friendsNode.appendChild(
        el(
          "div",
          {
            class: `item-card${sanction?.effectiveStatus === "active" ? ` has-sanction sanction-surface-${sanctionDisplay(sanction).className}` : ""}`,
            id: `friend-${friend.code}`,
          },
          el(
            "div",
            { class: "item-head" },
            el(
              "div",
              {},
              el(
                "div",
                { class: "item-title" },
                displayTitle,
                " ",
                el("span", {
                  class: `badge${friend.effectiveAutoSend && !sanction ? " ok" : ""}`,
                  text: autonomyLabel,
                }),
                sanctionBadge
              ),
              el("div", {
                class: "item-sub",
                text: `${fishNamePart}${friend.code} · ${friend.emailMasked} · ${fmtTime(friend.addedAt)}`,
              }),
              sanction && sanction.effectiveStatus === "active"
                ? el("div", {
                    class: "item-sub sanction-detail",
                    text: [sanctionDisplay(sanction).detail, sanction.summary].filter(Boolean).join(" · "),
                  })
                : null
            ),
            el(
              "div",
              { class: "item-actions" },
              select,
              el("button", {
                type: "button",
                class: "btn small",
                text: "举报",
                onClick: () => openReportPanel(friend.code),
              }),
              el("button", {
                type: "button",
                class: "btn small danger",
                text: "拉黑",
                onClick: () => blockFriend(friend),
              }),
              el("button", {
                type: "button",
                class: "btn small",
                text: "移除",
                onClick: () => removeFriend(friend),
              })
            )
          ),
          remarkForm
        )
      );
    }
  }

  const blockedNode = $("blocked-list");
  clear(blockedNode);
  const blockedContacts = Array.isArray(state.blockedContacts) ? state.blockedContacts : [];
  if (!blockedContacts.length) {
    blockedNode.appendChild(emptyHint("黑名单为空。"));
  } else {
    for (const contact of blockedContacts) {
      const sanction = sanctionForContact(contact);
      const sanctionBadge = sanctionInlineBadge(sanction);
      const activeBan = sanction?.effectiveStatus === "active" &&
        ["temporary_ban", "permanent_ban"].includes(sanction.level);
      const displayTitle = contact.remark || contact.name || (contact.code ? labelForCode(contact.code, contact.name || "") : "已拉黑对象");
      const sourceText = (contact.sources || [])
        .map((source) => (source === "sanction" ? "安全名单封禁" : "本机拉黑"))
        .join("、");
      const meta = [
        contact.remark && contact.name ? `鱼名：${contact.name}` : "",
        contact.code || "",
        maskEmail(contact.email),
        contact.blockedAt ? `拉黑于 ${fmtTime(contact.blockedAt)}` : "",
      ].filter(Boolean);
      blockedNode.appendChild(
        el(
          "div",
          { class: "item-card" },
          el(
            "div",
            { class: "item-head" },
            el(
              "div",
              {},
              el("div", { class: "item-title" }, displayTitle, " ", sanctionBadge),
              el("div", { class: "item-sub", text: meta.join(" · ") }),
              el("div", { class: "item-sub", text: `来源：${sourceText || "本机拉黑"}` })
            ),
            el("button", {
              type: "button",
              class: "btn small",
              text: activeBan ? "封禁生效中" : "解除拉黑",
              disabled: activeBan,
              title: activeBan ? "封禁结束或撤销后才能解除本地拉黑" : "",
              onClick: () => unblockContact(contact),
            })
          )
        )
      );
    }
  }
}

function renderRequestList(container, requests, incoming) {
  clear(container);
  if (!requests.length) {
    container.appendChild(emptyHint(incoming ? "没有待处理的好友申请。" : "没有等待确认的申请。"));
    return;
  }
  for (const request of requests) {
    const sanction = activeSanction(request.sanction);
    const sanctionBadge = sanctionInlineBadge(sanction);
    const actions = el("div", { class: "item-actions" });
    if (incoming) {
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn small primary",
          text: "接受",
          onClick: () => decideFriendRequest(request.id, "accept"),
        })
      );
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn small danger",
          text: "拒绝",
          onClick: () => decideFriendRequest(request.id, "reject"),
        })
      );
    } else {
      actions.appendChild(el("span", { class: "badge", text: "等待对方确认" }));
    }
    container.appendChild(
      el(
        "div",
        { class: "item-card" },
        el(
          "div",
          { class: "item-head" },
          el(
            "div",
            {},
            el(
              "div",
              { class: "item-title" },
              `${request.name || "未命名"}（${request.code}）`,
              " ",
              sanctionBadge
            ),
            el("div", { class: "item-sub", text: `${maskEmail(request.email)} · ${fmtTime(request.createdAt)}` }),
            sanction?.effectiveStatus === "active"
              ? el("div", {
                  class: "item-sub sanction-detail",
                  text: [sanctionDisplay(sanction).detail, sanction.summary].filter(Boolean).join(" · "),
                })
              : null
          ),
          actions
        ),
        request.note ? el("div", { class: "item-sub", text: `附言：${request.note}` }) : null
      )
    );
  }
}

function renderFriendPreview() {
  const box = $("friend-preview");
  const requestBox = $("friend-request-box");
  clear(box);
  if (!friendCardPreview) {
    box.classList.add("hidden");
    requestBox.classList.add("hidden");
    return;
  }
  const friend = friendCardPreview;
  let statusText = "可以发送好友申请";
  if (friend.alreadyFriend) statusText = "已经是鱼友";
  else if (friend.pendingDirection === "in") statusText = "对方已发来申请，请在下面处理";
  else if (friend.pendingDirection === "out") statusText = "已发送过申请，等待对方确认";
  box.appendChild(el("p", { class: "item-title", text: `${friend.name}（${friend.code}）` }));
  box.appendChild(el("p", { class: "item-sub", text: `邮箱：${friend.emailMasked}` }));
  box.appendChild(el("p", { class: "item-sub", text: `状态：${statusText}` }));
  const sanction = activeSanction(friend.sanction);
  if (sanction) {
    box.appendChild(
      el(
        "p",
        { class: "item-sub sanction-detail" },
        sanctionInlineBadge(sanction),
        ` ${sanctionDisplay(sanction).label}${sanction.summary ? ` · ${sanction.summary}` : ""}`
      )
    );
  }
  box.classList.remove("hidden");
  requestBox.classList.toggle("hidden", !!friend.alreadyFriend || !!friend.pendingDirection);
}

async function previewFriendCard() {
  const card = $("friend-card-input").value.trim();
  if (!card) return toast("请先粘贴好友卡", "error");
  const button = $("preview-card-btn");
  button.disabled = true;
  try {
    const data = await api("/friend-card-preview", { method: "POST", body: { card } });
    friendCardPreview = data.friend;
    renderFriendPreview();
  } catch (error) {
    friendCardPreview = null;
    renderFriendPreview();
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function sendFriendRequest() {
  const card = $("friend-card-input").value.trim();
  if (!card) return toast("请先粘贴好友卡", "error");
  const button = $("send-friend-request-btn");
  button.disabled = true;
  try {
    const note = $("friend-request-note").value.trim();
    await api("/friends-request", { method: "POST", body: { card, note: note || undefined } });
    toast("好友申请已寄出，等待对方确认", "ok");
    $("friend-card-input").value = "";
    $("friend-request-note").value = "";
    friendCardPreview = null;
    renderFriendPreview();
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function decideFriendRequest(id, action) {
  try {
    await api("/friend-request", { method: "POST", body: { id, action } });
    toast(action === "accept" ? "已接受好友申请" : "已拒绝好友申请", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function updateFriendAutoSend(code, value) {
  const parsed = value === "null" ? null : value === "true";
  try {
    await api("/friend", { method: "POST", body: { code, action: "auto-send", value: parsed } });
    toast("已更新该鱼友的寄信方式", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true });
  }
}

async function updateFriendRemark(friend, remark, button) {
  if (button) button.disabled = true;
  try {
    await api("/friend", {
      method: "POST",
      body: { code: friend.code, action: "remark", remark: String(remark || "") },
    });
    toast(String(remark || "").trim() ? "本地备注已保存" : "本地备注已清除", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true }).catch(() => {});
  } finally {
    if (button) button.disabled = false;
  }
}

async function removeFriend(friend) {
  if (!window.confirm(`确定移除鱼友「${friendLabel(friend, friend.name)}」吗？`)) return;
  try {
    await api("/friend", { method: "POST", body: { code: friend.code, action: "remove" } });
    toast("已移除鱼友", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function blockFriend(friend) {
  const label = friendLabel(friend, friend.name);
  if (
    !window.confirm(
      `确定拉黑「${label}」吗？这会移除鱼友关系、退出相关鱼塘、阻止待寄草稿，之后来自该鱼的来信会被忽略；历史书信保留。`
    )
  ) return;
  try {
    await api("/friend", { method: "POST", body: { code: friend.code, action: "block" } });
    toast("已拉黑该鱼友并清理待寄草稿", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function unblockContact(contact) {
  try {
    await api("/unblock", {
      method: "POST",
      body: contact.code ? { code: contact.code } : { email: contact.email },
    });
    toast("已解除拉黑", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- 鱼塘 ---------- */

function populatePondMembers(selectedCodes = null) {
  const container = $("pond-members");
  const previous = selectedCodes || [...container.querySelectorAll("input[type=checkbox]:checked")].map((input) => input.value);
  clear(container);
  const friends = state ? state.friends || [] : [];
  if (!friends.length) {
    container.appendChild(el("span", { class: "hint", text: "还没有鱼友，先去「鱼友」添加。" }));
    return;
  }
  for (const friend of friends) {
    const checkbox = el("input", {
      type: "checkbox",
      value: friend.code,
      checked: previous.includes(friend.code),
      onchange: () => {
        pondFormDirty = true;
      },
    });
    container.appendChild(
      el("label", {}, checkbox, el("span", { text: `${friendLabel(friend)}（${friend.code}）` }))
    );
  }
}

function resetPondForm() {
  editingPondId = null;
  pondFormDirty = false;
  $("pond-form").reset();
  $("pond-form-title").textContent = "新建鱼塘";
  $("pond-cancel-btn").classList.add("hidden");
  populatePondMembers([]);
}

function startEditPond(pond) {
  editingPondId = pond.id;
  pondFormDirty = false;
  $("pond-form-title").textContent = "编辑鱼塘";
  $("pond-cancel-btn").classList.remove("hidden");
  $("pond-name").value = pond.name;
  populatePondMembers(pond.memberCodes || []);
  $("pond-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function submitPond(event) {
  event.preventDefault();
  const name = $("pond-name").value.trim();
  const memberCodes = [...$("pond-members").querySelectorAll("input[type=checkbox]:checked")].map((input) => input.value);
  if (!name) return toast("请填写鱼塘名称", "error");
  if (!memberCodes.length) return toast("至少选择一位鱼友", "error");
  try {
    await api("/ponds", {
      method: "POST",
      body: { id: editingPondId || undefined, name, memberCodes },
    });
    toast(editingPondId ? "鱼塘已更新" : "鱼塘已创建", "ok");
    resetPondForm();
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderPonds() {
  if (!state) return;
  if (!pondFormDirty) populatePondMembers(editingPondId ? (state.ponds || []).find((p) => p.id === editingPondId)?.memberCodes || [] : null);

  const listNode = $("ponds-list");
  clear(listNode);
  const ponds = state.ponds || [];
  if (!ponds.length) {
    listNode.appendChild(emptyHint("还没有鱼塘。选几位鱼友，建一个一起通信的小塘吧。"));
    return;
  }
  for (const pond of ponds) {
    const memberNames = (pond.members || [])
      .map((member) => `${labelForCode(member.code, member.name)}（${member.code}）`)
      .join("、");
    listNode.appendChild(
      el(
        "div",
        { class: "card" },
        el(
          "div",
          { class: "card-head" },
          el(
            "div",
            {},
            el("h2", { text: pond.name }),
            el("div", { class: "meta-line", text: `${pond.members.length} 位成员 · 创建于 ${fmtTime(pond.createdAt)}` })
          ),
          el(
            "div",
            { class: "item-actions" },
            el("button", { type: "button", class: "btn small", text: "编辑", onClick: () => startEditPond(pond) }),
            el("button", {
              type: "button",
              class: "btn small danger",
              text: "删除",
              onClick: () => deletePond(pond),
            })
          )
        ),
        el("div", { class: "item-sub", text: `成员：${memberNames || "（无）"}` })
      )
    );
  }
}

async function deletePond(pond) {
  if (!window.confirm(`确定删除鱼塘「${pond.name}」吗？`)) return;
  try {
    await api("/ponds-delete", { method: "POST", body: { id: pond.id } });
    if (editingPondId === pond.id) resetPondForm();
    toast("鱼塘已删除", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- 草稿与待确认 ---------- */

function renderDrafts() {
  if (!state) return;
  const drafts = state.drafts || [];
  const pending = drafts.filter((draft) => draft.status === "pending");
  const history = drafts.filter((draft) => draft.status !== "pending");

  const pendingNode = $("drafts-pending");
  clear(pendingNode);
  if (!pending.length) {
    pendingNode.appendChild(emptyHint("没有等待确认的草稿。"));
  } else {
    for (const draft of pending) {
      pendingNode.appendChild(renderDraftCard(draft));
    }
  }

  const historyNode = $("drafts-history");
  clear(historyNode);
  if (!history.length) {
    historyNode.appendChild(emptyHint("还没有已处理的草稿。"));
  } else {
    for (const draft of [...history].sort((a, b) => new Date(b.decidedAt || b.sendingAt || b.sentAt || b.createdAt) - new Date(a.decidedAt || a.sendingAt || a.sentAt || a.createdAt))) {
      const busy = busyDrafts.has(draft.id);
      const recipientLabel = draft.toType === "friend"
        ? labelForCode(draft.toId, draft.toName)
        : draft.toName;
      historyNode.appendChild(
        el(
          "div",
          { class: "item-card" },
          el(
            "div",
            { class: "item-head" },
            el(
              "div",
              {},
              el("div", { class: "item-title", text: `寄给 ${recipientLabel}` }),
              el(
                "div",
                { class: "item-sub", text: `${draft.createdBy === "fish" ? "鱼起草" : "主人起草"} · ${fmtTime(draft.decidedAt || draft.sentAt || draft.createdAt)}` }
              )
            ),
            el("span", {
              class: `badge${draft.status === "sent" ? " ok" : " warn"}`,
              text:
                draft.status === "sent"
                  ? "已寄出"
                  : draft.status === "sending"
                    ? "寄出中或结果待核对"
                    : "已拒绝",
            })
          ),
          draft.status !== "sending"
            ? el("div", { class: "item-sub", text: bodyPreview(draft.body || "", 120) || "（空信）" })
            : null,
          draft.status === "sending"
            ? el("div", {
                class: "item-sub",
                text: "请先到 QQ 邮箱发件箱核对结果。插件不会自动重发；确认后选择下面的恢复操作。",
              })
            : null,
          draft.decisionNote ? el("div", { class: "item-sub", text: `备注：${draft.decisionNote}` }) : null,
          draft.error ? el("div", { class: "item-sub", text: `错误：${draft.error}` }) : null,
          draft.status === "sending"
            ? el(
                "div",
                { class: "item-actions" },
                el("button", {
                  type: "button",
                  class: "btn small primary",
                  text: busy ? "处理中…" : "已核对：标记为已寄出",
                  disabled: busy,
                  onClick: () => recoverDraft(draft.id, "sent"),
                }),
                el("button", {
                  type: "button",
                  class: "btn small",
                  text: "已核对：未寄出，返回待确认",
                  disabled: busy,
                  onClick: () => recoverDraft(draft.id, "pending"),
                })
              )
            : null
        )
      );
    }
  }
}

function renderDraftCard(draft) {
  if (editingDraftId === draft.id) {
    const bodyInput = el("textarea", { rows: "7", maxlength: "4000" });
    bodyInput.value = draft.body || "";
    return el(
      "div",
      { class: "item-card" },
      el("div", { class: "item-title", text: "编辑草稿" }),
      el("label", { class: "field" }, el("span", { text: "正文" }), bodyInput),
      el(
        "div",
        { class: "item-actions" },
        el("button", {
          type: "button",
          class: "btn small primary",
          text: "保存",
          onClick: () => saveDraftEdit(draft.id, bodyInput.value.trim()),
        }),
        el("button", {
          type: "button",
          class: "btn small",
          text: "取消",
          onClick: () => {
            editingDraftId = null;
            renderDrafts();
          },
        })
      )
    );
  }

  const noteInput = el("input", { type: "text", maxlength: "120", placeholder: "备注（可选）" });
  const busy = busyDrafts.has(draft.id);
  const recipientLabel = draft.toType === "friend"
    ? labelForCode(draft.toId, draft.toName)
    : draft.toName;
  return el(
    "div",
    { class: "item-card" },
    el(
      "div",
      { class: "item-head" },
      el(
        "div",
        {},
        el("div", { class: "item-title", text: `寄给 ${recipientLabel}` }),
        el(
          "div",
          { class: "item-sub", text: `${draft.createdBy === "fish" ? "鱼起草" : "主人起草"} · ${fmtTime(draft.createdAt)}` }
        )
      ),
      el("span", { class: "badge", text: busy ? "正在寄出" : "等待确认" })
    ),
    draft.privacy?.findings?.length
      ? el(
          "div",
          { class: "privacy-warning" },
          el("strong", { text: "隐私提醒" }),
          el("div", {
            class: "item-sub",
            text: draft.privacy.findings.map((finding) => finding.message).join(" "),
          })
        )
      : null,
    draft.decisionNote ? el("div", { class: "item-sub", text: `说明：${draft.decisionNote}` }) : null,
    draft.error ? el("div", { class: "item-sub", text: `上次寄出失败：${draft.error}` }) : null,
    el("pre", { class: "draft-body", text: draft.body || "" }),
    el(
      "div",
      { class: "item-actions" },
      noteInput,
      el("button", {
        type: "button",
        class: "btn small",
        text: "编辑",
        disabled: busy,
        onClick: () => {
          editingDraftId = draft.id;
          renderDrafts();
        },
      }),
      el("button", {
        type: "button",
        class: "btn small primary",
        text: busy ? "寄出中…" : "寄出",
        disabled: busy,
        onClick: () => decideDraft(draft.id, "approve", noteInput.value.trim()),
      }),
      el("button", {
        type: "button",
        class: "btn small danger",
        text: "拒绝",
        disabled: busy,
        onClick: () => decideDraft(draft.id, "reject", noteInput.value.trim()),
      })
    )
  );
}

async function saveDraftEdit(id, body) {
  if (!body) return toast("正文不能为空", "error");
  try {
    await api("/draft", { method: "POST", body: { id, body } });
    editingDraftId = null;
    toast("草稿已保存", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function decideDraft(id, action, note) {
  if (busyDrafts.has(id)) return;
  busyDrafts.add(id);
  renderDrafts();
  try {
    const payload = note ? { id, action, note } : { id, action };
    let data;
    try {
      data = await api("/draft-decide", { method: "POST", body: payload });
    } catch (error) {
      if (action !== "approve" || !isPrivacyError(error)) throw error;
      if (!window.confirm(`${error.message}\n\n确认仍然寄出这封草稿吗？`)) {
        toast("已取消寄出，草稿保持待确认", "info");
        return;
      }
      data = await api("/draft-decide", {
        method: "POST",
        body: { ...payload, confirmPrivate: true },
      });
    }
    if (action === "approve") {
      const sent = Number(data.result?.sent) || 0;
      const errors = Array.isArray(data.result?.errors) ? data.result.errors : [];
      toast(errors.length ? `已寄出 ${sent} 封，另有未完成项：${errors[0]}` : `信已寄出（${sent} 封）`, errors.length ? "error" : "ok");
    } else {
      toast("草稿已拒绝", "ok");
    }
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true }).catch(() => {});
  } finally {
    busyDrafts.delete(id);
    renderDrafts();
  }
}

async function recoverDraft(id, outcome) {
  if (busyDrafts.has(id)) return;
  const prompt =
    outcome === "sent"
      ? "请确认你已在 QQ 邮箱发件箱找到这封信；寄给鱼塘多位成员时请逐项核对发件记录。标记为“已寄出”不会再次发送。继续吗？"
      : "请确认这封信没有出现在 QQ 邮箱发件箱；寄给鱼塘多位成员时请确认没有部分投递。返回“待确认”后仍不会自动发送，需要你再次确认。继续吗？";
  if (!window.confirm(prompt)) return;
  busyDrafts.add(id);
  renderDrafts();
  try {
    await api("/draft-recover", { method: "POST", body: { id, outcome } });
    toast(outcome === "sent" ? "已标记为已寄出" : "已恢复到待确认", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true }).catch(() => {});
  } finally {
    busyDrafts.delete(id);
    renderDrafts();
  }
}

/* ---------- 安全、举报与记忆 ---------- */

function targetDisplayName(code) {
  const friend = friendByCode(code);
  if (friend) {
    return friend.remark && friend.name && friend.remark !== friend.name
      ? `${friend.remark}（${friend.name}）`
      : friend.remark || friend.name || code;
  }
  const contact = (state?.blockedContacts || []).find((item) => item.code === code);
  if (contact) return contact.remark || contact.name || code;
  const letter = (state?.letters?.inbox || []).find((item) => item.fromCode === code);
  return letter?.fromName || code;
}

function clearReportPreview() {
  reportPreview = null;
  const box = $("report-preview-box");
  if (!box) return;
  box.classList.add("hidden");
  $("report-preview-text").textContent = "";
  $("report-preview-meta").textContent = "";
}

function closeReportPanel() {
  reportTargetCode = null;
  reportSourceLetterId = null;
  reportLettersSignature = "";
  reportPreview = null;
  $("report-form").reset();
  $("report-panel").classList.add("hidden");
  clearReportPreview();
}

function openReportPanel(code, { letterId } = {}) {
  if (!code || !state) return;
  reportTargetCode = code;
  reportSourceLetterId = letterId || null;
  reportLettersSignature = "";
  clearReportPreview();
  $("report-form").reset();
  switchTab("security");
  requestAnimationFrame(() => {
    $("report-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function updateReportLettersHint() {
  const container = $("report-letters");
  if (!container) return;
  const count = container.querySelectorAll('input[type="checkbox"]:checked').length;
  const isOther = $("report-reason").value === "other";
  $("report-letters-hint").textContent =
    `已选 ${count} 封（最多 20 封）${isOther ? "；原因选“其他”时可只填写说明" : ""}。`;
}

function renderReportPanel() {
  const panel = $("report-panel");
  if (!panel) return;
  if (!reportTargetCode) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  const sanction = sanctionForPeer(reportTargetCode);
  const sanctionDisplayInfo = sanctionDisplay(sanction);
  const targetParts = [`举报对象：${targetDisplayName(reportTargetCode)} · ${reportTargetCode}`];
  if (sanction?.effectiveStatus === "active") {
    targetParts.push(sanctionDisplayInfo.label);
  }
  $("report-target").textContent = targetParts.join(" · ");

  const letters = [...(state.letters?.inbox || [])]
    .filter((letter) => letter.fromCode === reportTargetCode)
    .sort(compareConversationDescending);
  const signature = [reportTargetCode, reportSourceLetterId || "", ...letters.map((letter) => letter.id)].join("|");
  if (signature !== reportLettersSignature) {
    reportLettersSignature = signature;
    const container = $("report-letters");
    clear(container);
    if (!letters.length) {
      container.appendChild(
        el("span", {
          class: "hint",
          text: "没有找到该鱼发来的信件；选择“其他”并填写说明也可以举报。",
        })
      );
    } else {
      const sourceAvailable = letters.some((letter) => letter.id === reportSourceLetterId);
      const preselected = new Set(
        sourceAvailable ? [reportSourceLetterId] : letters.slice(0, 3).map((letter) => letter.id)
      );
      for (const letter of letters) {
        const checkbox = el("input", {
          type: "checkbox",
          name: "report-letter",
          value: letter.id,
          checked: preselected.has(letter.id),
        });
        container.appendChild(
          el(
            "label",
            { class: "report-letter-option" },
            checkbox,
            el(
              "span",
              { class: "report-letter-text" },
              el("strong", { text: fmtTime(observedLetterTime(letter)) }),
              el("span", {
                class: "report-letter-preview",
                text: bodyPreview(letter.preview || letter.body || "", 160) || "（空信）",
              })
            )
          )
        );
      }
    }
  }
  updateReportLettersHint();
  renderReportPreview();
}

function renderReportPreview() {
  const box = $("report-preview-box");
  if (!box) return;
  if (!reportPreview) {
    box.classList.add("hidden");
    return;
  }
  const bundle = reportPreview.bundle;
  $("report-preview-meta").textContent = [
    `案件 ${bundle.caseRef}`,
    bundle.reason.label,
    `${bundle.letters.length} 封证据`,
    `收件 ${reportPreview.recipient}`,
  ].join(" · ");
  $("report-preview-text").textContent = reportPreview.text;
  box.classList.remove("hidden");
}

async function submitReportPreview(event) {
  event.preventDefault();
  if (!reportTargetCode) return;
  const reason = $("report-reason").value;
  const letterIds = [...$("report-letters").querySelectorAll('input[type="checkbox"]:checked')]
    .map((input) => input.value);
  const note = $("report-note").value.trim();
  const contact = $("report-contact").value.trim();
  if (!letterIds.length && !(reason === "other" && note)) {
    return toast("请至少选择一封来信；或选择“其他”并填写说明", "error");
  }
  const button = $("report-preview-btn");
  button.disabled = true;
  try {
    const payload = {
      code: reportTargetCode,
      reason,
      note: note || undefined,
      contact: contact || undefined,
    };
    if (letterIds.length || reason === "other") payload.letterIds = letterIds;
    const data = await api("/report-preview", { method: "POST", body: payload });
    reportPreview = {
      bundle: data.bundle,
      text: data.text,
      recipient: data.recipient,
    };
    renderReportPreview();
    toast("举报包已生成，请核对预览后再发送", "ok");
    requestAnimationFrame(() => {
      $("report-preview-box").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function copyReportBundle() {
  if (!reportPreview) return toast("请先生成举报包预览", "error");
  void copyText(reportPreview.text, "举报包已复制");
}

function exportReportBundle() {
  if (!reportPreview) return toast("请先生成举报包预览", "error");
  const caseRef = String(reportPreview.bundle.caseRef || "pond-report").replace(/[^A-Za-z0-9_-]/g, "");
  const blob = new Blob([reportPreview.text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `pond-report-${caseRef}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("举报包已导出", "ok");
}

async function sendReportBundle() {
  if (!reportPreview) return toast("请先生成举报包预览", "error");
  const recipient = reportPreview.recipient || state.reportRecipient || "1306091445@qq.com";
  const sender = state.settings?.email ? maskEmail(state.settings.email) : "你配置的 QQ 邮箱";
  if (
    !window.confirm(
      `确认把这份已预览的举报包发送到 ${recipient} 吗？\n\n邮件会从 ${sender} 发出，维护者会看到你的发件地址。`
    )
  ) return;
  const button = $("report-send-btn");
  button.disabled = true;
  button.textContent = "发送中…";
  try {
    const data = await api("/report-send", {
      method: "POST",
      body: { bundleText: reportPreview.text },
    });
    if (data.state) state = data.state;
    toast(`举报邮件已发送，案件编号 ${data.caseRef}`, "ok");
    closeReportPanel();
    renderAll();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "发送到维护者";
  }
}

function renderMemorySection() {
  const memory = state.ownerMemory || {};
  const profileInput = $("memory-profile");
  if (profileInput && !memoryProfileDirty && document.activeElement !== profileInput) {
    profileInput.value = memory.outwardProfile || "";
  }

  const select = $("memory-share-friend");
  const friends = state.friends || [];
  const friendSignature = friends.map((friend) => `${friend.code}:${friend.name}:${friend.remark || ""}`).join("|");
  if (select && friendSignature !== memoryShareFriendSignature) {
    memoryShareFriendSignature = friendSignature;
    const previous = select.value;
    clear(select);
    select.appendChild(el("option", { value: "", text: "所有鱼友" }));
    for (const friend of friends) {
      select.appendChild(
        el("option", { value: friend.code, text: `${friendLabel(friend)}（${friend.code}）` })
      );
    }
    select.value = friends.some((friend) => friend.code === previous) ? previous : "";
  }

  const shareNode = $("memory-share-list");
  clear(shareNode);
  const shareFacts = memory.shareFacts || [];
  if (!shareFacts.length) {
    shareNode.appendChild(emptyHint("还没有授权分享的事实。"));
  } else {
    for (const fact of shareFacts) {
      const expired = !!fact.expiresAt && Date.parse(fact.expiresAt) <= Date.now();
      const audience = fact.friendCode ? `仅 ${labelForCode(fact.friendCode)}` : "所有鱼友";
      const expiry = fact.expiresAt ? `到期 ${fmtTime(fact.expiresAt)}` : "长期有效";
      shareNode.appendChild(
        el(
          "div",
          { class: "item-card" },
          el(
            "div",
            { class: "item-head" },
            el(
              "div",
              {},
              el("div", { class: "item-title", text: fact.text }),
              el(
                "div",
                { class: "item-sub" },
                `${audience} · ${expiry}`,
                expired ? el("span", { class: "badge warn", text: "已过期" }) : null
              )
            ),
            el("button", {
              type: "button",
              class: "btn small ghost",
              text: "移除",
              onClick: () => removeShareFact(fact.id),
            })
          )
        )
      );
    }
  }

  const privateNode = $("memory-private-list");
  clear(privateNode);
  const privateFacts = memory.privateFacts || [];
  if (!privateFacts.length) {
    privateNode.appendChild(emptyHint("还没有私人事实隔离项。"));
  } else {
    for (const fact of privateFacts) {
      privateNode.appendChild(
        el(
          "div",
          { class: "item-card" },
          el(
            "div",
            { class: "item-head" },
            el("div", { class: "item-title", text: fact.text }),
            el("button", {
              type: "button",
              class: "btn small ghost",
              text: "移除",
              onClick: () => removePrivateFact(fact.id),
            })
          )
        )
      );
    }
  }
}

async function saveMemoryProfile(event) {
  event.preventDefault();
  const value = $("memory-profile").value.trim();
  const button = $("memory-profile-save-btn");
  button.disabled = true;
  try {
    const data = await api("/memory-profile", { method: "POST", body: { value } });
    state = data.state;
    memoryProfileDirty = false;
    renderAll();
    toast(value ? "公开鱼设已保存" : "公开鱼设已清除", "ok");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function submitShareFact(event) {
  event.preventDefault();
  const text = $("memory-share-text").value.trim();
  if (!text) return toast("请填写要授权分享的事实", "error");
  const friendCode = $("memory-share-friend").value;
  const rawExpires = $("memory-share-expires").value;
  let expiresAt;
  if (rawExpires) {
    const timestamp = Date.parse(rawExpires);
    if (!Number.isFinite(timestamp)) return toast("到期时间无效", "error");
    expiresAt = new Date(timestamp).toISOString();
  }
  try {
    const data = await api("/memory-share", {
      method: "POST",
      body: { action: "add", text, friendCode: friendCode || undefined, expiresAt },
    });
    state = data.state;
    $("memory-share-text").value = "";
    $("memory-share-expires").value = "";
    renderAll();
    toast("已添加授权分享", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function submitPrivateFact(event) {
  event.preventDefault();
  const input = $("memory-private-text");
  const text = input.value.trim();
  if (!text) return toast("请填写要隔离的私人事实", "error");
  try {
    const data = await api("/memory-private", {
      method: "POST",
      body: { action: "add", text },
    });
    state = data.state;
    input.value = "";
    renderAll();
    toast("已添加私人事实隔离项", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function removeShareFact(id) {
  try {
    const data = await api("/memory-share", {
      method: "POST",
      body: { action: "remove", id },
    });
    state = data.state;
    renderAll();
    toast("已移除授权分享", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function removePrivateFact(id) {
  try {
    const data = await api("/memory-private", {
      method: "POST",
      body: { action: "remove", id },
    });
    state = data.state;
    renderAll();
    toast("已移除私人事实隔离项", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderSanctionImportPreview() {
  const box = $("sanction-import-preview");
  const button = $("sanction-import-btn");
  clear(box);
  if (!sanctionImportPreview) {
    box.classList.add("hidden");
    button.disabled = true;
    return;
  }
  const preview = sanctionImportPreview.preview;
  const counts = preview.counts || {};
  box.appendChild(
    el("p", {
      class: "item-title",
      text: `签名有效 · 版本 ${preview.version} · 生成于 ${fmtTime(preview.generatedAt)}`,
    })
  );
  box.appendChild(
    el("p", {
      class: "item-sub",
      text: `警告 ${counts.warning || 0} · 限制 ${counts.restricted || 0} · 临时封禁 ${counts.temporaryBan || 0} · 永久封禁 ${counts.permanentBan || 0} · 已结束 ${counts.ended || 0}`,
    })
  );
  const list = el("div", { class: "list sanction-preview-list" });
  if (!preview.entries?.length) {
    list.appendChild(emptyHint("该版本名单没有处置记录。"));
  } else {
    for (const entry of preview.entries) {
      list.appendChild(
        el(
          "div",
          { class: "sanction-preview-row" },
          el("span", { class: "item-title" }, entry.code, " ", sanctionInlineBadge(entry, true)),
          el("span", {
            class: "item-sub",
            text: [entry.summary, `案件 ${entry.caseId}`].filter(Boolean).join(" · "),
          })
        )
      );
    }
  }
  box.appendChild(list);
  box.classList.remove("hidden");
  button.disabled = false;
}

function renderSanctionEntries(entries) {
  const node = $("sanction-entries");
  clear(node);
  $("sanction-entry-count").textContent = `${entries.length} 条`;
  if (!entries.length) {
    node.appendChild(emptyHint("当前名单没有处置记录。"));
    return;
  }
  const sorted = [...entries].sort((a, b) => {
    const activeDiff = (a.effectiveStatus === "active" ? 0 : 1) - (b.effectiveStatus === "active" ? 0 : 1);
    return activeDiff || (Date.parse(b.issuedAt) || 0) - (Date.parse(a.issuedAt) || 0);
  });
  const relationLabels = { friend: "当前鱼友", blocked: "已拉黑", none: "无本地关系" };
  for (const entry of sorted) {
    const display = sanctionDisplay(entry);
    const friend = friendByCode(entry.code);
    const title = friend ? friendLabel(friend) : entry.code;
    node.appendChild(
      el(
        "div",
        {
          class: `item-card${entry.effectiveStatus === "active" ? ` has-sanction sanction-surface-${display.className}` : ""}`,
        },
        el(
          "div",
          { class: "item-head" },
          el(
            "div",
            {},
            el("div", { class: "item-title" }, title, friend ? ` · ${entry.code}` : "", " ", sanctionInlineBadge(entry, true)),
            el("div", {
              class: "item-sub",
              text: [
                `原因：${SANCTION_REASON_LABELS[entry.reasonCode] || entry.reasonCode}`,
                `案件 ${entry.caseId}`,
                relationLabels[entry.localRelation] || entry.localRelation,
              ].join(" · "),
            }),
            display.detail ? el("div", { class: "item-sub", text: display.detail }) : null
          )
        ),
        entry.summary ? el("div", { class: "item-sub", text: entry.summary }) : null
      )
    );
  }
}

function renderSanctions() {
  const sanctions = state.sanctions || {};
  const sourceLabel = SANCTION_SOURCE_LABELS[sanctions.source] || "未载入";
  const parts = [`版本 ${sanctions.version || 0}`, `来源：${sourceLabel}`];
  if (sanctions.updatedAt) parts.push(`更新于 ${fmtTime(sanctions.updatedAt)}`);
  if (sanctions.lastSyncAt) parts.push(`上次同步 ${fmtTime(sanctions.lastSyncAt)}`);
  $("sanction-status-line").textContent = parts.join(" · ");
  $("sanction-auto-sync").checked = !!sanctions.autoSync;
  const syncError = $("sanction-sync-error");
  syncError.classList.toggle("error", !!sanctions.lastSyncError);
  syncError.textContent = sanctions.lastSyncError
    ? `上次同步失败：${sanctions.lastSyncError}`
    : "同步失败时会继续使用最近一次有效名单。";
  renderSanctionEntries(Array.isArray(sanctions.entries) ? sanctions.entries : []);
  renderSanctionImportPreview();
}

async function previewSanctionImport() {
  const raw = $("sanction-import-text").value.trim();
  if (!raw) return toast("请粘贴签名名单 JSON，或先选择文件", "error");
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return toast("名单内容不是有效的 JSON", "error");
  }
  const button = $("sanction-preview-btn");
  button.disabled = true;
  try {
    const data = await api("/sanctions-preview", { method: "POST", body: { payload } });
    sanctionImportPreview = { payload, preview: data.preview };
    renderSanctionImportPreview();
    toast("签名与格式校验通过，请核对后导入", "ok");
  } catch (error) {
    sanctionImportPreview = null;
    renderSanctionImportPreview();
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function confirmSanctionImport() {
  if (!sanctionImportPreview) return toast("请先校验并预览名单", "error");
  const version = sanctionImportPreview.preview.version;
  if (
    !window.confirm(
      `确认导入签名名单版本 ${version} 吗？生效的限制会关闭自主寄信，生效的封禁会自动拉黑并移出鱼塘。`
    )
  ) return;
  const button = $("sanction-import-btn");
  button.disabled = true;
  try {
    const data = await api("/sanctions-import", {
      method: "POST",
      body: { payload: sanctionImportPreview.payload },
    });
    state = data.state;
    sanctionImportPreview = null;
    $("sanction-import-text").value = "";
    $("sanction-file").value = "";
    renderAll();
    toast(`已导入安全名单版本 ${version}`, "ok");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = !sanctionImportPreview;
  }
}

async function syncSanctionsNow() {
  const button = $("sanction-sync-btn");
  button.disabled = true;
  button.textContent = "同步中…";
  try {
    const data = await api("/sanctions-sync", { method: "POST", body: {} });
    if (data.state) state = data.state;
    renderAll();
    toast(
      data.updated ? `已同步到安全名单版本 ${data.version}` : `已是最新版本 ${data.version}`,
      "ok"
    );
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true }).catch(() => {});
  } finally {
    button.disabled = false;
    button.textContent = "立即同步";
  }
}

async function changeSanctionAutoSync(event) {
  const checkbox = event.target;
  const value = checkbox.checked;
  checkbox.disabled = true;
  try {
    const data = await api("/sanctions-auto-sync", { method: "POST", body: { value } });
    state = data.state;
    renderAll();
    toast(value ? "已开启安全名单自动同步" : "已关闭安全名单自动同步", "ok");
  } catch (error) {
    toast(error.message, "error");
    checkbox.checked = !value;
    await loadState({ silent: true }).catch(() => {});
  } finally {
    checkbox.disabled = false;
  }
}

async function loadSanctionFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 600 * 1024) {
    event.target.value = "";
    return toast("文件过大，名单文件不能超过 600 KB", "error");
  }
  try {
    const text = await file.text();
    $("sanction-import-text").value = text;
    sanctionImportPreview = null;
    renderSanctionImportPreview();
    toast("文件已载入，请点击“校验并预览”", "info");
  } catch {
    toast("读取文件失败", "error");
  }
}

function renderSecurity() {
  if (!state) return;
  const recipient = state.reportRecipient || "1306091445@qq.com";
  $("report-recipient").textContent = recipient;
  $("sanction-appeal-recipient").textContent = recipient;
  renderReportPanel();
  renderMemorySection();
  renderSanctions();
}

/* ---------- 设置 ---------- */

function syncOwnerNotifyFields() {
  const afterRounds = $("set-wake-notify-mode").value === "after-rounds";
  $("set-wake-after-rounds").disabled = !afterRounds;
  $("set-wake-after-rounds-field").classList.toggle("hidden", !afterRounds);
  $("set-wake-after-rounds-hint").classList.toggle("hidden", !afterRounds);
}

function renderSettings({ force = false } = {}) {
  if (!state) return;
  const settings = state.settings;
  const authStatus = $("auth-status");
  authStatus.textContent = settings.hasAuthCode ? "已保存" : "未设置";
  authStatus.classList.toggle("missing", !settings.hasAuthCode);
  $("set-auth-code").placeholder = settings.hasAuthCode ? "已保存，留空不修改" : "填写 QQ 邮箱授权码";

  const sessionSelect = $("set-wake-session");
  const personaSelect = $("set-wake-persona");
  const currentSession = sessionSelect.value;
  const currentPersona = personaSelect.value;
  clear(sessionSelect);
  clear(personaSelect);
  sessionSelect.appendChild(el("option", { value: "", text: "当前会话" }));
  for (const session of state.sessions || []) {
    sessionSelect.appendChild(el("option", { value: session.id, text: session.name || session.id }));
  }
  personaSelect.appendChild(el("option", { value: "", text: "跟随当前人格" }));
  for (const persona of state.personas || []) {
    personaSelect.appendChild(el("option", { value: persona.id, text: persona.name || persona.id }));
  }

  if (settingsDirty && !force) {
    if (currentSession) sessionSelect.value = currentSession;
    if (currentPersona) personaSelect.value = currentPersona;
    return;
  }

  $("set-email").value = settings.email || "";
  $("set-name").value = settings.displayName || "";
  $("set-auth-code").value = "";
  $("set-poll").value = String(settings.pollIntervalMinutes ?? 2);
  $("set-global-auto").value = settings.globalAutoSend ? "true" : "false";
  $("set-autonomous-delay").value = String(settings.autonomousReplyDelaySeconds ?? 30);
  $("set-auto-daily-limit").value = String(settings.autoReplyDailyLimit ?? 10);
  $("set-auto-cooldown").value = String(settings.autoReplyCooldownMinutes ?? 60);
  $("set-auto-consecutive-limit").value = String(settings.autoReplyConsecutiveLimit ?? 6);

  const wake = settings.wake || {};
  $("set-wake-enabled").checked = !!wake.enabled;
  $("set-wake-quiet-start").value = wake.quietStart || "23:00";
  $("set-wake-quiet-end").value = wake.quietEnd || "07:00";
  $("set-wake-min-interval").value = String(wake.minIntervalMinutes ?? 30);
  $("set-wake-daily-limit").value = String(wake.dailyLimit ?? 6);
  $("set-wake-notify-mode").value = wake.ownerNotifyMode || "important";
  $("set-wake-after-rounds").value = String(wake.ownerNotifyAfterRounds ?? 3);
  syncOwnerNotifyFields();
  sessionSelect.value = (state.sessions || []).some((session) => session.id === wake.sessionId) ? wake.sessionId : "";
  personaSelect.value = (state.personas || []).some((persona) => persona.id === wake.personaId) ? wake.personaId : "";

  settingsDirty = false;
}

function settingsPayload() {
  const email = $("set-email").value.trim();
  const displayName = $("set-name").value.trim();
  if (!email) throw new Error("请填写 QQ 邮箱地址");
  if (!displayName) throw new Error("请填写鱼的显示名");
  const autonomousReplyDelaySeconds = Number($("set-autonomous-delay").value);
  if (
    !Number.isFinite(autonomousReplyDelaySeconds) ||
    autonomousReplyDelaySeconds < 0 ||
    autonomousReplyDelaySeconds > 300
  ) {
    throw new Error("自主回信等待时间需为 0 到 300 秒");
  }
  const dailyLimitText = $("set-auto-daily-limit").value.trim();
  const cooldownText = $("set-auto-cooldown").value.trim();
  const consecutiveLimitText = $("set-auto-consecutive-limit").value.trim();
  const autoReplyDailyLimit = Number(dailyLimitText);
  const autoReplyCooldownMinutes = Number(cooldownText);
  const autoReplyConsecutiveLimit = Number(consecutiveLimitText);
  if (
    !dailyLimitText ||
    !Number.isInteger(autoReplyDailyLimit) ||
    autoReplyDailyLimit < 0 ||
    autoReplyDailyLimit > 50
  ) {
    throw new Error("同一鱼友每日自主回信轮数需为 0 到 50");
  }
  if (
    !cooldownText ||
    !Number.isInteger(autoReplyCooldownMinutes) ||
    autoReplyCooldownMinutes < 1 ||
    autoReplyCooldownMinutes > 720
  ) {
    throw new Error("每日上限后的等待时间需为 1 到 720 分钟");
  }
  if (
    !consecutiveLimitText ||
    !Number.isInteger(autoReplyConsecutiveLimit) ||
    autoReplyConsecutiveLimit < 0 ||
    autoReplyConsecutiveLimit > 20
  ) {
    throw new Error("连续自主往来轮数需为 0 到 20");
  }

  const ownerNotifyMode = $("set-wake-notify-mode").value;
  const wakePayload = {
    enabled: $("set-wake-enabled").checked,
    quietStart: $("set-wake-quiet-start").value,
    quietEnd: $("set-wake-quiet-end").value,
    minIntervalMinutes: Number($("set-wake-min-interval").value),
    dailyLimit: Number($("set-wake-daily-limit").value),
    sessionId: $("set-wake-session").value,
    personaId: $("set-wake-persona").value,
    ownerNotifyMode,
  };
  if (ownerNotifyMode === "after-rounds") {
    wakePayload.ownerNotifyAfterRounds = Number($("set-wake-after-rounds").value);
  }
  const payload = {
    email,
    displayName,
    pollIntervalMinutes: Number($("set-poll").value),
    globalAutoSend: $("set-global-auto").value === "true",
    autonomousReplyDelaySeconds,
    autoReplyDailyLimit,
    autoReplyCooldownMinutes,
    autoReplyConsecutiveLimit,
    wake: wakePayload,
  };
  const authCode = $("set-auth-code").value.trim();
  if (authCode) payload.authCode = authCode;
  return payload;
}

async function persistSettings() {
  const data = await api("/settings", { method: "POST", body: settingsPayload() });
  state = data.state;
  settingsDirty = false;
  renderAll({ forceSettings: true });
  return data;
}

async function saveSettings(event) {
  event.preventDefault();
  const button = $("settings-save-btn");
  button.disabled = true;
  try {
    await persistSettings();
    toast("设置已保存", "ok");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function testConnection() {
  const button = $("test-connection-btn");
  button.disabled = true;
  button.textContent = "测试中…";
  try {
    if (settingsDirty || !state?.configured) {
      await persistSettings();
      toast("设置已保存，正在测试连接", "ok");
    }
    await api("/test-connection", { method: "POST", body: {} });
    toast("连接成功：QQ 邮箱 SMTP 与 IMAP 均可登录", "ok");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "测试连接";
  }
}

async function clearAuthCode() {
  if (!window.confirm("确定清除已保存的 QQ 邮箱授权码吗？清除后将无法收发信。")) return;
  try {
    const data = await api("/settings", { method: "POST", body: { clearAuthCode: true } });
    state = data.state;
    settingsDirty = false;
    renderAll({ forceSettings: true });
    toast("授权码已清除", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function setAllAutoSend(value) {
  const message = value
    ? "确定允许鱼向全部鱼友自主寄出吗？这会重置所有鱼友的单独设置。"
    : "确定让全部鱼友都需要主人确认吗？这会重置所有鱼友的单独设置。";
  if (!window.confirm(message)) return;
  try {
    if (settingsDirty) await persistSettings();
    const data = await api("/auto-send-all", { method: "POST", body: { value } });
    state = data.state;
    settingsDirty = false;
    renderAll({ forceSettings: true });
    toast(value ? "已允许全部自主寄出" : "已全部改为需要确认", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderAudit() {
  if (!state) return;
  const node = $("audit-list");
  clear(node);
  const entries = [...(state.audit || [])].slice(-20).reverse();
  if (!entries.length) {
    node.appendChild(emptyHint("暂无操作记录。"));
    return;
  }
  const actors = { owner: "主人", fish: "鱼", system: "系统" };
  for (const entry of entries) {
    node.appendChild(
      el(
        "div",
        { class: "audit-row" },
        el("span", { class: "audit-time", text: fmtTime(entry.at) }),
        el("span", { text: actors[entry.actor] || entry.actor || "系统" }),
        el("span", { text: entry.action || "" }),
        entry.target ? el("span", { class: "badge", text: entry.target }) : null,
        entry.detail ? el("span", { class: "item-sub", text: entry.detail }) : null
      )
    );
  }
}

/* ---------- 初始化 ---------- */

async function pollNow() {
  const button = $("poll-btn");
  button.disabled = true;
  button.textContent = "收信中…";
  try {
    const data = await api("/poll", { method: "POST", body: {} });
    if (data.state) state = data.state;
    renderAll();
    toast(data.received > 0 ? `收到 ${data.received} 封新信` : "没有新信", "ok");
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true });
  } finally {
    button.disabled = false;
    button.textContent = "立即收信";
  }
}

function bindEvents() {
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  });

  $("copy-code-btn").addEventListener("click", () => copyText(state?.identity?.code, "鱼码已复制"));
  $("copy-card-btn").addEventListener("click", () => copyText(state?.identity?.friendCard, "好友卡已复制，请只发给信任的人"));
  $("poll-btn").addEventListener("click", pollNow);
  $("go-settings-btn").addEventListener("click", () => switchTab("settings"));

  $("view-inbox-btn").addEventListener("click", () => {
    mailView = "inbox";
    renderMail();
  });
  $("view-outbox-btn").addEventListener("click", () => {
    mailView = "outbox";
    renderMail();
  });
  $("open-compose-btn").addEventListener("click", () => openCompose({}));
  $("compose-form").addEventListener("submit", submitCompose);
  $("compose-cancel-btn").addEventListener("click", closeCompose);
  $("compose-cancel-btn-2").addEventListener("click", closeCompose);
  $("detail-close-btn").addEventListener("click", closeLetterDetail);
  $("conversation-search").addEventListener("input", (event) => {
    conversationSearch = event.target.value;
    renderConversationList();
  });

  $("preview-card-btn").addEventListener("click", previewFriendCard);
  $("send-friend-request-btn").addEventListener("click", sendFriendRequest);

  $("report-form").addEventListener("submit", submitReportPreview);
  $("report-form").addEventListener("input", clearReportPreview);
  $("report-form").addEventListener("change", () => {
    clearReportPreview();
    updateReportLettersHint();
  });
  $("report-close-btn").addEventListener("click", closeReportPanel);
  $("report-copy-btn").addEventListener("click", copyReportBundle);
  $("report-export-btn").addEventListener("click", exportReportBundle);
  $("report-send-btn").addEventListener("click", sendReportBundle);

  $("memory-profile-form").addEventListener("submit", saveMemoryProfile);
  $("memory-profile").addEventListener("input", () => {
    memoryProfileDirty = true;
  });
  $("memory-share-form").addEventListener("submit", submitShareFact);
  $("memory-private-form").addEventListener("submit", submitPrivateFact);

  $("sanction-sync-btn").addEventListener("click", syncSanctionsNow);
  $("sanction-auto-sync").addEventListener("change", changeSanctionAutoSync);
  $("sanction-file").addEventListener("change", loadSanctionFile);
  $("sanction-import-text").addEventListener("input", () => {
    sanctionImportPreview = null;
    renderSanctionImportPreview();
  });
  $("sanction-preview-btn").addEventListener("click", previewSanctionImport);
  $("sanction-import-btn").addEventListener("click", confirmSanctionImport);

  $("pond-form").addEventListener("submit", submitPond);
  $("pond-cancel-btn").addEventListener("click", resetPondForm);
  $("pond-name").addEventListener("input", () => {
    pondFormDirty = true;
  });

  $("settings-form").addEventListener("submit", saveSettings);
  $("test-connection-btn").addEventListener("click", testConnection);
  $("clear-auth-btn").addEventListener("click", clearAuthCode);
  $("all-auto-off-btn").addEventListener("click", () => setAllAutoSend(false));
  $("all-auto-on-btn").addEventListener("click", () => setAllAutoSend(true));
  $("settings-form").addEventListener("input", () => {
    settingsDirty = true;
  });
  $("settings-form").addEventListener("change", () => {
    settingsDirty = true;
  });
  $("set-wake-notify-mode").addEventListener("change", syncOwnerNotifyFields);

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("compose-panel").classList.contains("hidden")) closeCompose();
    else if (!$("letter-detail").classList.contains("hidden")) closeLetterDetail();
    else if (!$("report-panel").classList.contains("hidden")) closeReportPanel();
  });
}

function init() {
  bindEvents();
  loadState({ forceSettings: true });
  setInterval(() => {
    if (document.hidden || isEditing()) return;
    loadState({ silent: true });
  }, 15000);
}

init();
