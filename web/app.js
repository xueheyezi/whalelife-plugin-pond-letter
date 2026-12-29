/*! Copyright (c) 2026 Pond Letter contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

const API = "/plugins/pond-letter/api";

const $ = (id) => document.getElementById(id);

let state = null;
let currentTab = "mail";
let ui;
let mailbox;
let selectedLetterId = null;
let selectedLetter = null;
let letterRequest = 0;
let letterOrder = [];
let listPosition = 0;
let readerScale = 0;
let readerContent = null;
let bodyHits = [];
let hitIndex = 0;
let stateGeneration = 0;
let composer;
let friendCardPreview = null;
let previewedCard = "";
const unsavedRemarks = new Map();
let editingPondId = null;
let reviews;
let selectedConversationCode = null;
let activeConversation = null;
let conversationSearch = "";
let conversationRequestId = 0;
let conversationLoadingCode = null;
let renderedConversationSignature = "";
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

function toast(message, kind = "info", action = null) {
  const node = $("toast");
  const target = document.querySelector("#compose-panel[open]") || $("app");
  if (node.parentNode !== target) target.appendChild(node);
  const hide = () => node.classList.add("hidden");
  node.replaceChildren();
  if (kind === "ok") node.appendChild(ui.sticker("celebrate"));
  node.appendChild(el("span", { text: message }));
  if (action) {
    node.appendChild(el("button", {
      type: "button", text: action.label,
      onClick: () => { hide(); action.run(); },
    }));
  }
  node.className = "toast " + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 7500 : kind === "error" ? 5600 : 3200);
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
  const generation = ++stateGeneration;
  try {
    const data = await api("/state");
    if (generation !== stateGeneration) return;
    const signature = JSON.stringify(data.state);
    if (!forceSettings && signature === lastRenderedStateSignature) {
      if ($("status-line").classList.contains("error")) renderHeader();
      return;
    }
    const changedLetters = selectedConversationCode && JSON.stringify(data.state.letters) !== JSON.stringify(state?.letters);
    state = data.state;
    renderAll({ forceSettings, signature });
    if (changedLetters && currentTab === "conversations" && !conversationLoadingCode && !isEditing()) {
      void loadConversation(selectedConversationCode, { silent: true });
    }
  } catch (error) {
    if (!silent) toast(error.message, "error");
    setStatus(error.message, true);
  }
}

function setStatus(text, isError = false) {
  const node = $("status-line");
  node.textContent = text;
  node.title = text;
  node.classList.toggle("error", isError);
}

function renderPanel(forceSettings = false) {
  if (!state) return;
  switch (currentTab) {
    case "mail": renderMail(); break;
    case "conversations": renderConversations(); break;
    case "friends": renderFriends(); break;
    case "ponds": renderPonds(); break;
    case "drafts": composer.renderPrivate(); reviews.render(); break;
    case "security": renderSecurity(); break;
    case "settings": renderSettings({ force: forceSettings }); renderAudit(); break;
  }
}

function syncAvatars() {
  const map = {};
  const own = state?.identity?.code;
  if (own && state?.settings?.avatar) map[own] = state.settings.avatar;
  for (const friend of state?.friends || []) {
    if (friend.avatar) map[friend.code] = friend.avatar;
  }
  ui.setAvatars(map);
}

function renderAll({ forceSettings = false, signature } = {}) {
  if (!state) return;
  stateGeneration++;
  lastRenderedStateSignature = signature || JSON.stringify(state);
  syncAvatars();
  renderHeader();
  renderOnboarding();
  renderPanel(forceSettings);
}

function renderHeader() {
  $("fish-code").textContent = state.identity?.code || "—";
  const status = state.status || {};
  const configured = !!state.configured;
  if (!configured) setStatus("等待设置邮箱");
  else if (status.polling) setStatus("收信中…");
  else if (status.lastPollError) setStatus("收信失败 · " + status.lastPollError, true);
  else if (status.lastPollAt) {
    const when = status.lastPollAt;
    setStatus("上次收信 " + (fmtDayLabel(when) === "今天" ? fmtClock(when) : fmtTime(when)));
  } else setStatus("等待首次收信");
  $("poll-btn").disabled = !!status.polling || !configured;
  $("copy-card-btn").disabled = !state.identity?.friendCard;
  const counts = {
    mail: state.letters.inbox.filter((item) => !item.readAt).length,
    friends: state.friendRequests.filter((item) => item.status === "pending" && item.direction === "in").length,
    drafts: state.drafts.filter((item) => item.status === "pending" || item.status === "sending").length,
  };
  for (const [key, total] of Object.entries(counts)) ui.counter($("nav-" + key).querySelector(".counter"), total);
}

function renderPostcard(unread) {
  const inbox = state.letters.inbox;
  const haveMail = inbox.length > 0;
  const latest = inbox.find((item) => !item.readAt) || inbox[0];
  const now = new Date();
  $("postmark-date").textContent = new Intl.DateTimeFormat("zh-CN", {
    month: "long", day: "numeric", weekday: "long",
  }).format(now);
  const show = (title, status, action, label, handler) => {
    $("home-title").textContent = title;
    $("home-status").textContent = status;
    $("home-open").disabled = false;
    $("home-open").replaceChildren(ui.icon(action), label);
    $("home-open").onclick = handler;
  };
  if (!state.configured) {
    show("欢迎来到鱼塘邮局", "给我一个专用 QQ 邮箱，以后就由我来收信啦。", "settings", "设置邮箱", openAccount);
  } else if (unread) {
    show("主人，有 " + unread + " 封未读来信！", "我把信都收好啦，拆开看看吧。", "open", "拆开新信", () => openLetter(latest.id));
  } else if (haveMail) {
    show("信都读完啦，开饭！", "下一封信到达之前，给想念的鱼友写几句吧。", "open", "看最近来信", () => openLetter(latest.id));
  } else if (!state.friends.length) {
    show("来认识第一位鱼友吧", "私下交换好友卡，就能在这里收到彼此的信。", "friends", "添加鱼友", () => { switchTab("friends"); selectSection("friends", "add"); });
  } else {
    show("今天的鱼塘静悄悄", "先寄出一封问候，等一封回信。", "feather", "写第一封信", () => openCompose());
  }
  const second = $("home-secondary");
  second.hidden = !state.configured || !haveMail;
  const resume = !!state.compositions?.length;
  second.replaceChildren(ui.icon(resume ? "draft" : "feather"), resume ? "继续写信" : "写一封信");
  second.onclick = () => openCompose(resume ? state.compositions[0] : {});
  const recent = $("recent-friends");
  const peers = buildConversationEntries().filter((entry) => entry.latest).slice(0, 3);
  $("recent").hidden = !peers.length;
  recent.replaceChildren(...peers.map((entry) => el("button", {
    type: "button", title: "查看与" + conversationTitle(entry) + "的往来",
    onClick: () => openConversation(entry.code),
  }, ui.avatar(entry.code), el("span", { text: conversationTitle(entry) }))));
}

function renderOnboarding() {
  $("onboarding-banner").classList.toggle("hidden", !!state?.configured || currentTab === "settings" || currentTab === "mail");
}

function switchTab(tab) {
  if (tab !== currentTab && !$("toast").querySelector("button")) $("toast").classList.add("hidden");
  if (tab !== "mail" && $("tab-mail").hasAttribute("aria-busy")) {
    ++letterRequest;
    $("tab-mail").removeAttribute("aria-busy");
  }
  if (tab !== "security") showPrivateFacts(false);
  currentTab = tab;
  document.querySelectorAll(".tab").forEach((button) => {
    const selected = button.dataset.tab === tab;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panel === tab);
  });
  renderOnboarding();
  renderPanel();
  if (tab === "conversations" && state) {
    if (selectedConversationCode && !conversationLoadingCode) {
      void loadConversation(selectedConversationCode, { reset: false, scroll: false, silent: true });
    }
  }
}

function openConversation(code) {
  selectedConversationCode = null;
  switchTab("conversations");
  void loadConversation(code, { reset: true, scroll: true });
}

/* ---------- 信箱 ---------- */

function renderMail() {
  if (!state) return;
  if (!selectedLetter) renderPostcard(state.letters.inbox.filter((l) => !l.readAt).length);
  mailbox.render();
  if (selectedLetter) renderLetterDetail(selectedLetter);
}

function mailStateChanged() {
  stateGeneration++;
  lastRenderedStateSignature = JSON.stringify(state);
  renderHeader();
  if (currentTab === "mail") renderMail();
  if (currentTab === "conversations") renderConversationList();
}

function summaryFor(id) {
  return state.letters.inbox.find((item) => item.id === id) || state.letters.outbox.find((item) => item.id === id);
}

async function openLetter(id, navigating = false) {
  const token = ++letterRequest;
  const previous = selectedLetterId;
  const scroll = $("mail-scroll");
  if (!previous) listPosition = scroll.scrollTop;
  $("tab-mail").setAttribute("aria-busy", "true");
  try {
    const { letter } = await api("/letter?id=" + encodeURIComponent(id));
    const summary = summaryFor(id);
    if (letter.readAt && summary) summary.readAt = letter.readAt;
    if (token !== letterRequest || currentTab !== "mail") {
      mailStateChanged();
      return;
    }
    if (!navigating) letterOrder = mailbox.reveal(letter);
    selectedLetter = letter;
    selectedLetterId = id;
    $("tab-mail").classList.add("reading");
    $("letter-detail").classList.remove("hidden");
    mailStateChanged();
    document.querySelector(".letter-scroll").scrollTop = 0;
    const row = scroll.querySelector(".selected");
    if (row && scroll.clientHeight) {
      row.scrollIntoView({ block: "nearest" });
      listPosition = scroll.scrollTop;
    }
    if (bodyHits.length) {
      showBodyHit(0, true);
      bodyHits[0].focus({ preventScroll: true });
    } else $("detail-meta").focus({ preventScroll: true });
  } catch (error) {
    if (letterRequest === token) toast(error.message, "error");
  } finally {
    if (letterRequest === token) $("tab-mail").removeAttribute("aria-busy");
  }
}

function stepLetter(direction) {
  const index = letterOrder.indexOf(selectedLetterId);
  const id = letterOrder[index + direction];
  if (index >= 0 && id) void openLetter(id, true);
}

function iconButton(name, label, handler) {
  return el("button", {
    class: "icon-btn", type: "button", title: label, "aria-label": label, onClick: handler,
  }, ui.icon(name));
}

function showBodyHit(index, scroll = false) {
  if (!bodyHits.length) return;
  bodyHits[hitIndex]?.removeAttribute("aria-current");
  hitIndex = (index + bodyHits.length) % bodyHits.length;
  const hit = bodyHits[hitIndex];
  hit.setAttribute("aria-current", "true");
  $("hit-count").textContent = (hitIndex + 1) + " / " + bodyHits.length;
  if (scroll) {
    const pane = hit.closest(".letter-scroll");
    const top = hit.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.scrollTop += top - pane.clientHeight / 3;
  }
}

function currentBodyHitVisible() {
  const hit = bodyHits[hitIndex];
  const pane = hit?.closest(".letter-scroll");
  if (!pane || !pane.clientHeight) return false;
  const bounds = pane.getBoundingClientRect();
  return Array.from(hit.getClientRects()).some((rect) =>
    rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right
  );
}

function renderReaderBody(letter) {
  const query = mailbox.searchText();
  const body = letter.body || "";
  if (readerContent?.id === letter.id && readerContent.body === body && readerContent.query === query) return;
  readerContent = { id: letter.id, body, query };
  const parts = document.createDocumentFragment();
  bodyHits = [];
  hitIndex = 0;
  let start = 0;
  if (query) {
    // Only literal search terms; whitespace matches the search service's normalization.
    const words = query.split(" ").map((w) => w.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(words.join("\\s+"), "giu");
    for (const match of body.matchAll(pattern)) {
      const hit = el("mark", { text: match[0], tabindex: "-1" });
      parts.append(body.slice(start, match.index), hit);
      bodyHits.push(hit);
      start = match.index + match[0].length;
    }
  }
  parts.append(body.slice(start));
  $("detail-body").replaceChildren(parts);
  $("hit-nav").hidden = bodyHits.length < 2;
  if (bodyHits.length) showBodyHit(0);
}

function renderLetterDetail(letter) {
  const summary = summaryFor(letter.id);
  const incoming = letter.direction === "in";
  const code = incoming ? letter.fromCode : letter.toCode;
  const friend = friendByCode(code);
  const name = labelForCode(code, incoming ? letter.fromName : letter.toName);
  const time = observedLetterTime(letter);
  const index = letterOrder.indexOf(letter.id);
  $("detail-prev").disabled = index <= 0;
  $("detail-next").disabled = index < 0 || index >= letterOrder.length - 1;
  const tools = $("detail-tools");
  tools.replaceChildren();
  if (summary) {
    tools.appendChild(mailbox.starButton(summary));
    if (incoming) tools.appendChild(iconButton(summary.readAt ? "mail" : "open", summary.readAt ? "标为未读" : "标为已读",
      () => mailbox.mark([letter.id], summary.readAt ? "unread" : "read")));
  }
  tools.append(
    iconButton("copy", "复制正文", () => copyText(letter.body, "正文已复制")),
    iconButton("font", "调整字号", () => {
      const anchorHit = currentBodyHitVisible();
      readerScale = (readerScale + 1) % 3;
      $("detail-body").dataset.scale = readerScale;
      // Preserve an in-view hit on reflow, but never pull the reader back
      // when they have intentionally scrolled elsewhere in the letter.
      if (anchorHit && !currentBodyHitVisible()) showBodyHit(hitIndex, true);
      toast(["标准字号", "大字号", "特大字号"][readerScale]);
    }),
  );

  const heading = el("div", { class: "letter-peer" },
    el("h2", {}, incoming ? "" : "致 ", name, sanctionInlineBadge(sanctionForPeer(code))),
    el("div", { class: "meta-line" },
      el("time", { text: fmtTime(time), datetime: time }), code ? " · " + code : ""),
    letter.pondName ? el("span", { class: "badge", text: "鱼塘 · " + letter.pondName }) : null,
  );
  const postmark = el("div", { class: "postmark", "aria-hidden": "true" },
    ui.sticker(incoming ? "post" : "write"), el("span", { text: "鱼塘邮局" }));
  $("detail-meta").replaceChildren(ui.avatar(code), heading, postmark);
  renderReaderBody(letter);

  const extras = $("detail-extras");
  extras.replaceChildren();
  if (letter.status === "failed") {
    extras.append(el("div", { class: "privacy-warning", text: "这封信寄出失败，请先核对发件记录，再决定是否重新编辑。" }));
  }
  if (!friend) extras.append(el("p", { class: "hint", text: "对方已不在鱼友列表中，只能查看历史书信。" }));
  const actions = $("detail-actions");
  const action = (iconName, label, handler, variant = "") =>
    el("button", { type: "button", class: "btn " + variant, onClick: handler }, ui.icon(iconName), label);
  actions.replaceChildren();
  if (code) actions.append(action("chats", "查看往来", () => openConversation(code), "ghost history-link"));
  if (incoming) actions.append(iconButton("flag", "举报这封信", () => openReportPanel(code, { letterId: letter.id })));
  actions.append(el("div", { class: "spacer" }));
  if (friend) {
    if (incoming) actions.append(action("smile", "让鱼回信", (event) => askFishReply(letter.id, event.currentTarget)));
    if (letter.members?.length) {
      actions.append(action("friends", "回复全部", () => openCompose({ toType: "members", replyTo: letter.id, letter })));
    }
    actions.append(action(incoming ? "reply" : "feather",
      incoming ? "回信" : letter.status === "failed" ? "重新编辑" : "再写一封",
      () => openCompose({
        toType: "friend", toId: code,
        replyTo: incoming ? letter.id : undefined, letter: incoming ? letter : undefined,
        body: letter.status === "failed" ? letter.body : undefined,
      }), "primary"));
  }
}

function closeLetterDetail(restoreFocus = true) {
  ++letterRequest;
  const id = selectedLetterId;
  selectedLetterId = null;
  selectedLetter = null;
  $("tab-mail").classList.remove("reading");
  $("tab-mail").removeAttribute("aria-busy");
  $("letter-detail").classList.add("hidden");
  $("detail-body").replaceChildren();
  readerContent = null;
  bodyHits = [];
  $("hit-nav").hidden = true;
  renderMail();
  if (restoreFocus && id) {
    const scroll = $("mail-scroll");
    scroll.scrollTop = listPosition;
    const item = scroll.querySelector('[data-id="' + CSS.escape(id) + '"] .mail-item');
    (item || $("mail-search")).focus({ preventScroll: true });
    item?.scrollIntoView({ block: "nearest" });
  }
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
  $("conversation-count").textContent = visible.length + " 位鱼友 · " + entries.reduce((sum, e) => sum + e.letters.length, 0) + " 封";

  if (!visible.length) {
    listNode.appendChild(
      emptyHint(entries.length ? "没有匹配的鱼友。" : "还没有鱼友。先去「鱼友」添加一位鱼友吧。")
    );
    return;
  }

  for (const entry of visible) {
    const title = conversationTitle(entry);
    const fishName = entry.friend?.name || entry.name || "";
    const latest = entry.latest;
    const when = latest ? observedLetterTime(latest) : "";
    const time = fmtDayLabel(when) === "今天" ? fmtClock(when) : fmtTime(when).slice(0, 10);
    const subtitle = entry.friend ? (entry.friend.remark && entry.friend.name ? fishName + " · " : "") + entry.letters.length + " 封" : "历史往来";
    const preview = latest ? (latest.direction === "out" ? "我发出 · " : "") + latest.preview : "还没有往来，写第一封吧";
    const item = el("button", {
      type: "button",
      class: "conversation-item" + (selectedConversationCode === entry.code ? " selected" : ""),
      "aria-pressed": String(selectedConversationCode === entry.code),
      onClick: () => void loadConversation(entry.code, { reset: true, scroll: true }),
    },
    ui.avatar(entry.code),
    el("span", { class: "conversation-item-body" },
      el("span", { class: "mail-top" },
        el("span", { class: "mail-from", text: title }),
        sanctionInlineBadge(sanctionForPeer(entry.code)),
        el("span", { class: "mail-time", text: time })),
      el("span", { class: "mail-preview", text: preview }),
      el("span", { class: "conversation-item-sub" },
        el("span", { text: subtitle }),
        entry.unread ? el("span", { class: "conversation-unread", text: entry.unread + " 未读" }) : null)));
    listNode.appendChild(item);
  }
}

function closeConversation() {
  ++conversationRequestId;
  selectedConversationCode = null;
  activeConversation = null;
  conversationLoadingCode = null;
  renderConversations();
  $("conversation-search").focus({ preventScroll: true });
}

function searchTimeline() {
  const query = $("timeline-query").value.trim().toLowerCase();
  const nodes = $("conversation-timeline").children;
  let day = null;
  let matched = 0;
  for (const node of nodes) {
    if (node.classList.contains("timeline-day")) {
      day = node;
      day.hidden = !!query;
      continue;
    }
    const body = node.querySelector(".timeline-body");
    if (!body) continue;
    const text = body.textContent;
    const at = query ? text.toLowerCase().indexOf(query) : 0;
    node.hidden = at < 0;
    if (node.hidden) continue;
    if (day) day.hidden = false;
    matched++;
    if (!query) body.textContent = text;
    else body.replaceChildren(text.slice(0, at), el("mark", { text: text.slice(at, at + query.length) }), text.slice(at + query.length));
  }
  $("timeline-matches").textContent = matched ? matched + " 封" : query ? "没有匹配" : "";
  $("conversation-timeline").classList.toggle("no-results", !!query && !matched);
}

function conversationSignature(conversation, currentFriend, fallbackFriend) {
  const lastLetter = conversation.letters.at(-1);
  const lastPeerName = lastLetter
    ? (lastLetter.direction === "in" ? lastLetter.fromName : lastLetter.toName)
    : "";
  return JSON.stringify([
    conversation.code,
    sanctionForPeer(conversation.code),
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
  $("tab-conversations").classList.toggle("conversation-active", !!selectedConversationCode);
  const emptyNode = $("conversation-empty");
  const viewNode = $("conversation-view");
  const timeline = $("conversation-timeline");
  if (!conversation) {
    renderedConversationSignature = "";
    clear(timeline);
    viewNode.classList.add("hidden");
    emptyNode.classList.remove("hidden");
    emptyNode.replaceChildren(ui.sticker(loading ? "find" : "rice"),
      el("h2", { text: loading ? "正在找信…" : "一人一叠，慢慢读" }),
      el("p", { text: loading ? "稍等一下" : "选一位鱼友，沿着时间翻看你们的往来。" }));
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
        onClick: () => openCompose({ toType: "friend", toId: currentFriend.code }),
      }, ui.icon("feather"), "写新信")
    );
    actions.appendChild(iconButton("edit", "编辑备注", () => focusFriend(currentFriend.code)));
  }
  actions.appendChild(iconButton("flag", "举报该鱼", () => openReportPanel(conversation.code)));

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
    searchTimeline();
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
  searchTimeline();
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
    actions.append(el("button", {
      type: "button", class: "text-btn", text: "回信",
      onClick: () => openCompose({ toType: "friend", toId: currentFriend.code, replyTo: letter.id, letter }),
    }));
    if (letter.members?.length) {
      actions.append(el("button", {
        type: "button", class: "text-btn", text: "回复全部",
        onClick: () => openCompose({ toType: "members", replyTo: letter.id, letter }),
      }));
    }
    actions.append(el("button", {
      type: "button", class: "text-btn", text: "让鱼回信",
      onClick: (e) => askFishReply(letter.id, e.currentTarget),
    }));
    bubble.appendChild(actions);
  }
  return el("div", { class: "timeline-row " + (outgoing ? "out" : "in") },
    outgoing ? ui.sticker("post") : ui.avatar(letter.fromCode), bubble);
}

async function loadConversation(code, { reset = false, scroll = false, silent = false } = {}) {
  const requestId = ++conversationRequestId;
  selectedConversationCode = code;
  if (reset) {
    $("timeline-query").value = "";
    activeConversation = null;
    conversationLoadingCode = code;
    renderConversationList();
    renderConversationDetail(null, { loading: true });
  }
  try {
    const data = await api("/conversation?code=" + encodeURIComponent(code) + "&markRead=" + (reset ? "1" : "0"));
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
        renderAll({ signature });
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
  return composer.open(context);
}

function applyState(next) {
  state = next;
  renderAll();
  if (currentTab === "conversations" && selectedConversationCode && !conversationLoadingCode) {
    void loadConversation(selectedConversationCode, { scroll: true, silent: true });
  }
}

const fishReplyRequests = new Set();
async function askFishReply(letterId, button) {
  if (fishReplyRequests.has(letterId)) return;
  fishReplyRequests.add(letterId);
  if (button) button.disabled = true;
  try {
    await api("/ask-fish", { method: "POST", body: { action: "reply", letterId } });
    toast("已请鱼起草回信，可在草稿里查看", "ok");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    fishReplyRequests.delete(letterId);
    if (button) button.disabled = false;
  }
}

/* ---------- 鱼友 ---------- */

function selectSection(tab, key) {
  if (tab === "security" && key !== "private") showPrivateFacts(false);
  const panel = $("tab-" + tab);
  panel.querySelectorAll("[data-section]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.section === key));
  });
  panel.querySelectorAll("[data-view]").forEach((view) => { view.hidden = view.dataset.view !== key; });
  if (tab === "settings") $("settings-form").hidden = key === "audit";
  panel.scrollTop = 0;
}

function filterFriends() {
  const query = $("friends-query").value.trim().toLowerCase();
  let visible = 0;
  for (const card of $("friends-list").children) {
    card.hidden = !card.dataset.search.includes(query);
    if (!card.hidden) visible++;
  }
  const empty = $("no-friends");
  empty.hidden = !!visible;
  const hasFriends = !!state?.friends.length;
  empty.querySelector("p").textContent = hasFriends ? "找不到这位鱼友。" : "还没有鱼友，先来交换好友卡吧。";
  const action = empty.querySelector("button");
  action.textContent = hasFriends ? "清除搜索" : "去添加";
  action.onclick = () => {
    if (!hasFriends) return selectSection("friends", "add");
    $("friends-query").value = "";
    filterFriends();
  };
}

function focusFriend(code) {
  switchTab("friends");
  selectSection("friends", "directory");
  $("friends-query").value = "";
  filterFriends();
  const card = $("friend-" + code);
  if (!card) return;
  card.querySelector("details").open = true;
  card.scrollIntoView({ block: "nearest" });
  card.querySelector(".friend-remark-form input")?.focus({ preventScroll: true });
}

function renderFriends() {
  if (!state) return;
  const requests = state.friendRequests || [];
  const incoming = requests.filter((r) => r.direction === "in" && r.status === "pending");
  const outgoing = requests.filter((r) => r.direction === "out" && r.status === "pending");

  renderRequestList($("friend-requests-in"), incoming, true);
  renderRequestList($("friend-requests-out"), outgoing, false);

  $("friends-total").textContent = state.friends.length;
  ui.counter($("requests-total"), incoming.length);
  const friendsNode = $("friends-list");
  for (const code of unsavedRemarks.keys()) if (!friendByCode(code)) unsavedRemarks.delete(code);
  const expanded = new Set(Array.from(friendsNode.querySelectorAll("details[open]")).map((node) => node.closest(".friend-card").id));
  clear(friendsNode);
  for (const friend of state.friends) {
      const select = el(
        "select",
        { "aria-label": friend.name + "的自主寄信", onchange: (event) => updateFriendAutoSend(friend, event.currentTarget) },
        el("option", { value: "null", text: "跟随全局", selected: friend.autoSend === null }),
        el("option", { value: "false", text: "必须确认", selected: friend.autoSend === false }),
        el("option", { value: "true", text: "允许自主", selected: friend.autoSend === true })
      );
      const remarkInput = el("input", {
        type: "text",
        maxlength: "60",
        value: unsavedRemarks.get(friend.code) ?? friend.remark ?? "",
        onInput: (event) => {
          const value = event.target.value;
          if (value === (friend.remark || "")) unsavedRemarks.delete(friend.code);
          else unsavedRemarks.set(friend.code, value);
        },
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
      const id = "friend-" + friend.code;
      const controls = el("details", { class: "friend-settings" },
        el("summary", {}, ui.icon("sliders"), "管理"),
        el("div", { class: "friend-options" },
          el("span", { class: "item-sub", text: friend.emailMasked + " · 加于 " + fmtTime(friend.addedAt) }),
          el("label", { class: "auto-option" }, "寄信方式", select),
          remarkForm,
          el("div", { class: "item-actions" },
            el("button", { type: "button", class: "text-btn", text: "发我的头像", onClick: (event) => void pushAvatar({ code: friend.code }, event.currentTarget) }),
            el("button", { type: "button", class: "text-btn", text: "举报", onClick: () => openReportPanel(friend.code) }),
            el("button", { type: "button", class: "text-btn danger", text: "移除鱼友", onClick: () => removeFriend(friend) }),
            el("button", { type: "button", class: "text-btn danger", text: "拉黑", onClick: () => blockFriend(friend) }))));
      controls.open = expanded.has(id);
      const title = el("div", { class: "friend-id" },
        ui.avatar(friend.code),
        el("div", { class: "friend-main" },
          el("div", { class: "item-title", text: displayTitle }),
          el("div", { class: "item-sub", text: fishNamePart + friend.code })),
        iconButton("copy", "复制" + displayTitle + "的鱼码", () => copyText(friend.code, "鱼码已复制")));
      const card = el("article", {
        class: "card friend-card" + (sanction ? " has-sanction sanction-surface-" + sanctionDisplay(sanction).className : ""),
        id, dataset: { search: [friend.remark, friend.code, friend.name].join(" ").toLowerCase() },
      }, title,
      el("div", { class: "friend-state" },
        el("span", { class: "badge" + (friend.effectiveAutoSend && !sanction ? " ok" : ""), text: autonomyLabel }), sanctionBadge),
      sanction ? el("p", { class: "item-sub sanction-detail", text: [sanctionDisplay(sanction).detail, sanction.summary].filter(Boolean).join(" · ") }) : null,
      el("div", { class: "friend-quick" },
        el("button", { type: "button", class: "btn small", onClick: () => openCompose({ toType: "friend", toId: friend.code }) }, ui.icon("feather"), "写信"),
        el("button", { type: "button", class: "btn small", onClick: () => openConversation(friend.code) }, ui.icon("chats"), "查看往来")),
      controls);
      friendsNode.appendChild(card);
  }
  filterFriends();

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
            { class: "request-id" },
            ui.avatar(request.code, request.avatar || null),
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
    if (card !== $("friend-card-input").value.trim()) return;
    previewedCard = card;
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
  if (!friendCardPreview || previewedCard !== card) return toast("请重新预览这张好友卡", "error");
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

async function updateFriendAutoSend(friend, select) {
  const value = select.value === "null" ? null : select.value === "true";
  const enables = value ?? state.settings.globalAutoSend;
  select.disabled = true;
  select.value = String(friend.autoSend ?? null);
  try {
    if (enables && !friend.effectiveAutoSend && !await ui.promptAction(
      "符合自主寄信条件时，鱼可以直接给这位鱼友寄信。你可以随时改回「必须确认」。",
      { title: "允许给「" + friendLabel(friend) + "」自主寄信？", accept: "允许自主寄信" },
    )) return;
    const data = await api("/friend", { method: "POST", body: { code: friend.code, action: "auto-send", value } });
    applyState(data.state);
    toast("已更新该鱼友的寄信方式", "ok");
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true });
  } finally {
    select.disabled = false;
  }
}

async function updateFriendRemark(friend, remark, button) {
  if (button) button.disabled = true;
  try {
    await api("/friend", {
      method: "POST",
      body: { code: friend.code, action: "remark", remark: String(remark || "") },
    });
    unsavedRemarks.delete(friend.code);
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
  if (!await ui.promptAction("你和这位鱼友的历史书信会保留。", {
    title: "移除鱼友「" + friendLabel(friend, friend.name) + "」？", accept: "移除鱼友", danger: true,
  })) return;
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
  if (!await ui.promptAction("将移除鱼友关系和相关鱼塘成员记录，阻止待寄草稿并忽略后续来信。历史书信会保留。", {
    title: "拉黑「" + label + "」？", accept: "确认拉黑", danger: true,
  })) return;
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

const POND_CAPACITY = 19;

function selectedMembers() {
  return [...$("pond-members").querySelectorAll("input:checked")].map((input) => input.value);
}

function filterPondMembers() {
  const query = $("pond-search").value.trim().toLowerCase();
  const count = selectedMembers().length;
  $("pond-selected").textContent = `已选 ${count} / ${POND_CAPACITY}`;
  const rows = $("pond-members").querySelectorAll("label");
  let matches = 0;
  for (const row of rows) {
    row.hidden = !!query && !row.textContent.toLowerCase().includes(query);
    if (!row.hidden) matches++;
    const input = row.querySelector("input");
    input.disabled = !input.checked && count >= POND_CAPACITY;
  }
  $("pond-no-match").hidden = !rows.length || matches > 0;
}

function populatePondMembers(selectedCodes = null) {
  const container = $("pond-members");
  const previous = new Set(selectedCodes || selectedMembers());
  const offset = container.scrollTop;
  clear(container);
  const friends = state?.friends || [];
  if (!friends.length) {
    container.appendChild(el("span", { class: "hint", text: "还没有鱼友，先去「鱼友」添加。" }));
  }
  for (const friend of friends) {
    const checkbox = el("input", {
      type: "checkbox", value: friend.code, checked: previous.has(friend.code),
      onchange: () => {
        pondFormDirty = true;
        filterPondMembers();
      },
    });
    container.appendChild(el("label", {}, checkbox, ui.avatar(friend.code),
      el("span", { text: friendLabel(friend) }), el("small", { text: friend.code })));
  }
  filterPondMembers();
  container.scrollTop = offset;
}

function resetPondForm() {
  editingPondId = null;
  pondFormDirty = false;
  $("pond-form").reset();
  $("pond-form-title").textContent = "新建鱼塘";
  $("pond-cancel-btn").classList.add("hidden");
  populatePondMembers([]);
}

async function startEditPond(pond) {
  if (editingPondId === pond.id) return $("pond-name").focus();
  if (pondFormDirty && !await ui.promptAction("现在切换会丢失还没保存的鱼塘名称和成员选择。", {
    title: "切换到「" + pond.name + "」？", accept: "放弃并切换", danger: true,
  })) return;
  $("pond-search").value = "";
  editingPondId = pond.id;
  pondFormDirty = false;
  $("pond-form-title").textContent = "编辑鱼塘";
  $("pond-cancel-btn").classList.remove("hidden");
  $("pond-name").value = pond.name;
  populatePondMembers(pond.memberCodes || []);
  $("pond-name").focus();
  $("pond-form").scrollIntoView({ block: "nearest" });
}

async function submitPond(event) {
  event.preventDefault();
  const name = $("pond-name").value.trim();
  const memberCodes = selectedMembers();
  if (!name) return toast("请填写鱼塘名称", "error");
  if (!memberCodes.length) return toast("至少选择一位鱼友", "error");
  if ($("pond-save-btn").disabled) return;
  $("pond-save-btn").disabled = true;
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
  } finally {
    $("pond-save-btn").disabled = false;
  }
}

function renderPonds() {
  if (!state) return;
  const editing = (state.ponds || []).find((p) => p.id === editingPondId);
  populatePondMembers(pondFormDirty ? null : editing?.memberCodes);
  const listNode = $("ponds-list");
  clear(listNode);
  const ponds = state.ponds || [];
  if (!ponds.length) {
    listNode.appendChild(el("div", { class: "card empty-desk" }, ui.sticker("post"),
      el("strong", { text: "给常联系的鱼友建个塘" }),
      el("span", { text: "选好成员后，一封信就能寄给大家。" })));
    return;
  }
  for (const pond of ponds) {
    const members = pond.members || [];
    listNode.appendChild(el("article", { class: "card pond-card" },
      el("div", { class: "card-head" },
        el("div", {}, el("h2", {}, ui.icon("pond"), pond.name),
          el("div", { class: "meta-line", text: `${members.length} 位成员 · 创建于 ${fmtTime(pond.createdAt)}` })),
        el("button", { type: "button", class: "btn primary small", disabled: !members.length,
          onClick: () => openCompose({ toType: "pond", toId: pond.id }) }, ui.icon("feather"), "寄塘信")),
      el("div", { class: "pond-friends" }, members.map((member) => el("span", { title: member.code },
        ui.avatar(member.code), labelForCode(member.code, member.name)))),
      el("div", { class: "item-actions" },
        el("button", { type: "button", class: "btn ghost small", onClick: () => startEditPond(pond) }, ui.icon("edit"), "编辑"),
        el("button", { type: "button", class: "btn ghost small danger", onClick: () => deletePond(pond) }, ui.icon("trash"), "删除"))));
  }
}

async function deletePond(pond) {
  if (!await ui.promptAction("已收发的信件会保留，鱼友关系也不受影响。", {
    title: "删除「" + pond.name + "」？", accept: "删除鱼塘", danger: true,
  })) return;
  try {
    await api("/ponds-delete", { method: "POST", body: { id: pond.id } });
    if (editingPondId === pond.id) resetPondForm();
    toast("鱼塘已删除", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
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
  showPrivateFacts(false);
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
  const preview = reportPreview;
  if (!await ui.promptAction(`已预览的举报包将从 ${sender} 寄给 ${recipient}，维护者会看到你的发件地址。`, {
    title: "确定发送举报包？", accept: "发送举报包", danger: true,
  }) || !reportPreview || reportPreview !== preview) return;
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

function showPrivateFacts(visible) {
  $("memory-private-list").hidden = !visible;
  $("show-private").textContent = visible ? "收起隔离项" : "显示隔离项";
  $("show-private").setAttribute("aria-expanded", String(visible));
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
    select.appendChild(el("option", { value: "", disabled: true, text: "请选择分享范围" }));
    select.appendChild(el("option", { value: "all", text: "所有鱼友" }));
    for (const friend of friends) {
      select.appendChild(
        el("option", { value: friend.code, text: `${friendLabel(friend)}（${friend.code}）` })
      );
    }
    select.value = previous === "all" || friends.some((friend) => friend.code === previous) ? previous : "";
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
  $("isolated-count").textContent = privateFacts.length + " 条隔离项";
  $("show-private").hidden = !privateFacts.length;
  if (!privateFacts.length) showPrivateFacts(false);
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
  const scope = $("memory-share-friend").value;
  if (!scope) return toast("请先选择分享范围", "error");
  const friendCode = scope === "all" ? undefined : scope;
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
    $("memory-share-friend").value = "";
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
  if (!await ui.promptAction("移除后，这条内容将不再单独触发寄出提醒。", {
    title: "移除这条隔离项？", accept: "确认移除", danger: true,
  })) return;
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
  const preview = sanctionImportPreview;
  if (!await ui.promptAction("生效的限制会关闭自主寄信。被封禁的鱼友会自动加入黑名单并移出鱼塘。", {
    title: "导入签名名单版本 " + version + "？", accept: "确认导入", danger: true,
  }) || sanctionImportPreview !== preview) return;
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

function openAccount() {
  switchTab("settings");
  selectSection("settings", "account");
}

function settingsModified(value = true) {
  settingsDirty = value;
  $("settings-dirty").hidden = !value;
  $("test-connection-btn").textContent = value ? "保存并测试" : "测试连接";
}

function validateSettings() {
  const issue = $("settings-form").querySelector("input:invalid, select:invalid, textarea:invalid");
  if (!issue) return true;
  selectSection("settings", issue.closest("[data-view]").dataset.view);
  issue.reportValidity();
  return false;
}

function syncOwnerNotifyFields() {
  const afterRounds = $("set-wake-notify-mode").value === "after-rounds";
  $("set-wake-after-rounds").disabled = !afterRounds;
  $("set-wake-after-rounds-field").classList.toggle("hidden", !afterRounds);
  $("set-wake-after-rounds-hint").classList.toggle("hidden", !afterRounds);
}

const MAX_AVATAR_EDGE = 128;
const MAX_AVATAR_BYTES = 8192;

function renderOwnAvatar(avatar) {
  const box = $("own-avatar-preview");
  const clearBtn = $("avatar-clear-btn");
  const syncBtn = $("avatar-sync-btn");
  if (!box) return;
  clear(box);
  const src = ui.avatarDataUrl(avatar);
  box.classList.toggle("has-image", !!src);
  if (src) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    box.appendChild(img);
  }
  if (clearBtn) clearBtn.hidden = !src;
  if (syncBtn) syncBtn.hidden = !src || !(state?.friends?.length);
}

async function compressAvatar(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
    throw new Error("仅支持 PNG、JPEG 或 WebP 图片");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("图片太大了，请选 8MB 以内的图片");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("这张图片打不开，换一张试试");
  }
  if (!bitmap.width || !bitmap.height) {
    if (bitmap.close) bitmap.close();
    throw new Error("这张图片是空的，换一张试试");
  }
  const scale = Math.min(1, MAX_AVATAR_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("浏览器无法处理这张图片");
  try {
    g.drawImage(bitmap, 0, 0, w, h);
  } catch {
    throw new Error("这张图片处理不了，换一张试试");
  } finally {
    if (bitmap.close) bitmap.close();
  }
  const toBlob = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  // Prefer WebP for size; fall back to JPEG / PNG for browsers without WebP encoding.
  const attempts = [
    ["image/webp", [0.85, 0.7, 0.55, 0.4]],
    ["image/jpeg", [0.85, 0.7, 0.55]],
    ["image/png", [undefined]],
  ];
  for (const [type, qualities] of attempts) {
    for (const quality of qualities) {
      const blob = await toBlob(type, quality);
      if (!blob || !blob.size) continue;
      if (blob.size <= MAX_AVATAR_BYTES) {
        if (!attempts.some(([supported]) => supported === blob.type)) continue;
        const mime = blob.type.slice("image/".length);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return mime + ":" + btoa(binary);
      }
    }
  }
  throw new Error("图片压缩后仍超过 8KB，请换一张更简单的图");
}

async function chooseAvatar(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  await withSettingsLock(async () => {
    const avatar = await compressAvatar(file);
    const data = await api("/settings", { method: "POST", body: { avatar } });
    applyState(data.state);
    toast("头像已保存", "ok");
  });
}

async function clearOwnAvatar() {
  await withSettingsLock(async () => {
    const data = await api("/settings", { method: "POST", body: { avatar: null } });
    applyState(data.state);
    toast("头像已移除", "ok");
  });
}

let avatarPushInFlight = false;
async function pushAvatar(target, button) {
  if (avatarPushInFlight) {
    toast("头像更新正在发送，请稍候", "info");
    return;
  }
  avatarPushInFlight = true;
  const syncBtn = $("avatar-sync-btn");
  const restore = [];
  for (const node of [button, syncBtn]) {
    if (node && !node.disabled) {
      node.disabled = true;
      restore.push(node);
    }
  }
  try {
    const data = await api("/avatar-update", { method: "POST", body: target });
    applyState(data.state);
    const failed = Array.isArray(data.failed) ? data.failed : [];
    if (data.auditWarning) {
      const recipients = data.delivered.map((code) => labelForCode(code) + "（" + code + "）");
      const lines = [data.auditWarning + "，以下是本次发送结果。"];
      if (recipients.length) lines.push("已成功发送，请勿重复发送", ...recipients);
      if (failed.length) lines.push("发送失败", ...failed.map((item) => item.code + " " + item.error));
      // Keep the send lock until this result is acknowledged, even if another
      // settings prompt was opened while waiting for delivery.
      const dialog = $("confirm-dialog");
      while (dialog.open) {
        await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
      }
      await ui.promptAction(lines.join("\n"), { title: "头像发送结果", accept: "知道了", cancel: "" });
    } else if (failed.length) {
      toast(`已发给 ${data.sent} 位鱼友，${failed.length} 位失败：${failed.map((item) => item.code + " " + item.error).join("；")}`, "error");
    } else {
      toast(`头像已发给 ${data.sent} 位鱼友`, "ok");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    avatarPushInFlight = false;
    for (const node of restore) node.disabled = false;
  }
}

function renderSettings({ force = false } = {}) {
  if (!state) return;
  const settings = state.settings;
  renderOwnAvatar(settings.avatar || "");
  const authStatus = $("auth-status");
  authStatus.textContent = settings.hasAuthCode ? "已保存" : "未设置";
  authStatus.classList.toggle("missing", !settings.hasAuthCode);
  $("clear-auth-btn").hidden = !settings.hasAuthCode;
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

  settingsModified(false);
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
  settingsModified(false);
  applyState(data.state);
}

async function withSettingsLock(operation) {
  const form = $("settings-form");
  if (form.inert) return;
  form.inert = true;
  form.setAttribute("aria-busy", "true");
  try {
    await operation();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    form.inert = false;
    form.removeAttribute("aria-busy");
    settingsModified(settingsDirty);
  }
}

async function saveSettings(event) {
  event.preventDefault();
  if (!validateSettings()) return;
  await withSettingsLock(async () => {
    await persistSettings();
    toast("设置已保存", "ok");
  });
}

async function testConnection() {
  if (!validateSettings()) return;
  await withSettingsLock(async () => {
    if (settingsDirty || !state?.configured) {
      await persistSettings();
      toast("设置已保存，正在测试连接", "ok");
    }
    $("test-connection-btn").textContent = "测试中…";
    await api("/test-connection", { method: "POST", body: {} });
    toast("连接成功，QQ 邮箱 SMTP 与 IMAP 均可登录", "ok");
  });
}

async function clearAuthCode() {
  if (!await ui.promptAction("本机保存的授权码会被移除。重新填写前无法收发信。", {
    title: "清除邮箱授权码？", accept: "清除授权码", danger: true,
  })) return;
  await withSettingsLock(async () => {
    const data = await api("/settings", { method: "POST", body: { clearAuthCode: true } });
    $("set-auth-code").value = "";
    applyState(data.state);
    toast("授权码已清除", "ok");
  });
}

async function setAllAutoSend(value) {
  if (settingsDirty && !validateSettings()) return;
  const message = "这会重置所有鱼友的单独设置。" + (settingsDirty ? "其他修改也将一并保存。" : "");
  if (!await ui.promptAction(message, { title: value ? "允许向全部鱼友自主寄信？" : "全部改为需要你确认？",
    accept: value ? "全部允许" : "全部需确认", danger: value })) return;
  await withSettingsLock(async () => {
    if (settingsDirty) await persistSettings();
    const data = await api("/auto-send-all", { method: "POST", body: { value } });
    applyState(data.state);
    toast(value ? "已允许全部自主寄出" : "已全部改为需要确认", "ok");
  });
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
  button.querySelector("span").textContent = "收信中…";
  try {
    const data = await api("/poll", { method: "POST", body: {} });
    if (data.state) state = data.state;
    renderAll();
    toast(data.received > 0 ? `收到 ${data.received} 封新信` : "没有新信", "ok");
  } catch (error) {
    toast(error.message, "error");
    await loadState({ silent: true });
  } finally {
    button.disabled = !state?.configured || !!state?.status?.polling;
    button.querySelector("span").textContent = "立即收信";
  }
}

function openGuide() {
  if (!state || document.querySelector("dialog[open]")) return;
  const { inbox, outbox } = state.letters;
  $("guide-status").textContent = $("status-line").textContent;
  $("guide-unread").querySelector("strong").textContent = inbox.filter((entry) => !entry.readAt).length;
  $("guide-starred").querySelector("strong").textContent = [...inbox, ...outbox].filter((entry) => entry.starred).length;
  $("guide-drafts").querySelector("strong").textContent = state.compositions.length +
    state.drafts.filter((item) => item.status === "pending" || item.status === "sending").length;
  $("guide-panel").showModal();
  $("guide-panel").scrollTop = 0;
}

function bindEvents() {
  ui.decorate();
  if (window.self !== window.top) $("brand-title").textContent = "大肥鱼邮局";
  $("open-guide").addEventListener("click", openGuide);
  $("guide-close").addEventListener("click", () => $("guide-panel").close());
  for (const name of ["unread", "starred", "drafts", "settings"]) {
    $("guide-" + name).addEventListener("click", () => {
      $("guide-panel").close();
      if (name === "settings") return openAccount();
      if (name === "drafts") return switchTab("drafts");
      switchTab("mail");
      mailbox.jumpTo(name);
    });
  }
  window.addEventListener("beforeunload", (event) => {
    if (!settingsDirty && !pondFormDirty && !memoryProfileDirty && !unsavedRemarks.size && !reviews.dirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", "nav-" + panel.dataset.panel);
  });
  const tabs = Array.from(document.querySelectorAll(".tab"));
  document.querySelector(".tabs").addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = {
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1,
    }[event.key];
    if (typeof next === "number") {
      event.preventDefault();
      tabs[next].focus();
      switchTab(tabs[next].dataset.tab);
    }
  });
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  });

  $("copy-code-btn").addEventListener("click", () => copyText(state?.identity?.code, "鱼码已复制"));
  $("copy-card-btn").addEventListener("click", () => copyText(state?.identity?.friendCard, "好友卡已复制，请只发给信任的人"));
  $("poll-btn").addEventListener("click", pollNow);
  $("go-settings-btn").addEventListener("click", openAccount);

  $("open-compose-btn").addEventListener("click", () => openCompose({}));
  $("hit-prev").addEventListener("click", () => showBodyHit(hitIndex - 1, true));
  $("hit-next").addEventListener("click", () => showBodyHit(hitIndex + 1, true));
  $("detail-close-btn").addEventListener("click", () => closeLetterDetail());
  $("detail-prev").addEventListener("click", () => stepLetter(-1));
  $("detail-next").addEventListener("click", () => stepLetter(1));
  $("conversation-back").addEventListener("click", closeConversation);
  $("timeline-query").addEventListener("input", searchTimeline);
  $("timeline-latest").addEventListener("click", () => {
    $("timeline-query").value = "";
    searchTimeline();
    $("conversation-timeline").scrollTop = $("conversation-timeline").scrollHeight;
  });
  $("conversation-search").addEventListener("input", (event) => {
    conversationSearch = event.target.value;
    renderConversationList();
  });

  document.querySelectorAll("[data-section]").forEach((button) => {
    button.addEventListener("click", () => selectSection(button.closest("[data-panel]").dataset.panel, button.dataset.section));
  });
  $("friends-query").addEventListener("input", filterFriends);
  $("copy-own-card").addEventListener("click", () => $("copy-card-btn").click());
  $("friend-card-input").addEventListener("input", () => {
    previewedCard = "";
    friendCardPreview = null;
    renderFriendPreview();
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
  $("show-private").addEventListener("click", () => showPrivateFacts($("memory-private-list").hidden));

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
  $("pond-search").addEventListener("input", filterPondMembers);
  $("pond-search").addEventListener("keydown", (event) => { if (event.key === "Enter") event.preventDefault(); });
  $("pond-cancel-btn").addEventListener("click", resetPondForm);
  $("pond-name").addEventListener("input", () => {
    pondFormDirty = true;
  });

  $("settings-form").addEventListener("submit", saveSettings);
  $("test-connection-btn").addEventListener("click", testConnection);
  $("clear-auth-btn").addEventListener("click", clearAuthCode);
  $("all-auto-off-btn").addEventListener("click", () => setAllAutoSend(false));
  $("all-auto-on-btn").addEventListener("click", () => setAllAutoSend(true));
  const markSettingsEdit = (event) => {
    if (event.target !== $("avatar-file")) settingsModified();
  };
  $("settings-form").addEventListener("input", markSettingsEdit);
  $("settings-form").addEventListener("change", markSettingsEdit);
  $("set-wake-notify-mode").addEventListener("change", syncOwnerNotifyFields);
  $("avatar-file").addEventListener("change", (event) => {
    event.stopPropagation();
    void chooseAvatar(event);
  });
  $("avatar-clear-btn").addEventListener("click", () => void clearOwnAvatar());
  const avatarSyncBtn = $("avatar-sync-btn");
  if (avatarSyncBtn) avatarSyncBtn.addEventListener("click", (event) => void pushAvatar({ all: true }, event.currentTarget));

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
    if ((event.key === "?" || (event.key === "/" && event.shiftKey)) && !isEditing() && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      openGuide();
      return;
    }
    if (currentTab === "mail" && selectedLetterId && !isEditing() && !event.target.closest(".tabs")) {
      if (event.key === "ArrowRight") stepLetter(1);
      if (event.key === "ArrowLeft") stepLetter(-1);
    }
    if (event.key !== "Escape") return;
    if (currentTab === "mail" && selectedLetter) closeLetterDetail();
    else if (currentTab === "conversations" && selectedConversationCode && !isEditing()) closeConversation();
    else if (currentTab === "security" && !$("report-panel").classList.contains("hidden")) closeReportPanel();
  });
}

async function init() {
  ui = await import("./desk.js");
  const [{ createMailbox }, { createComposer }, { createReviews }] = await Promise.all([
    import("./mailbox.js"), import("./compose.js"), import("./reviews.js"),
  ]);
  reviews = createReviews({ $, el, api, getState: () => state, applyState, refresh: loadState, toast, fmtTime, labelForCode, isPrivacyError });
  composer = createComposer({ $, el, api, getState: () => state, applyState, refresh: loadState, toast, friendLabel, isPrivacyError, fmtTime });
  mailbox = createMailbox({
    $, api, el, toast, getState: () => state, isVisible: () => currentTab === "mail", isEditing,
    refresh: loadState, stateChanged: mailStateChanged, labelForCode,
    sanctionBadge: (code) => sanctionInlineBadge(sanctionForPeer(code)),
    observedLetterTime, compareConversationDescending, fmtTime, fmtClock, fmtDayLabel,
    openLetter, closeLetter: closeLetterDetail, getSelection: () => selectedLetterId,
    openCompose, switchTab,
  });
  bindEvents();
  loadState({ forceSettings: true });
  setInterval(() => {
    if (document.hidden || isEditing()) return;
    loadState({ silent: true });
  }, 15000);
}

init();
