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
const busyDrafts = new Set();
let settingsDirty = false;
let pondFormDirty = false;
let toastTimer = null;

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

function replySubject(subject) {
  const value = String(subject || "").trim();
  return /^re:/i.test(value) ? value : `Re: ${value}`;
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
      area.style.position = "fixed";
      area.style.opacity = "0";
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
    renderAll({ forceSettings });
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
  renderFriends();
  renderPonds();
  renderDrafts();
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
  const list = [...(source || [])].sort((a, b) => {
    const ta = new Date(a.receivedAt || a.sentAt || 0).getTime();
    const tb = new Date(b.receivedAt || b.sentAt || 0).getTime();
    return tb - ta;
  });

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
      ? `来自 ${item.fromName || "未知鱼友"}`
      : `寄给 ${item.toName || "未知鱼友"}`;
    const code = isInbox ? item.fromCode : item.toCode;
    const time = fmtTime(isInbox ? item.receivedAt || item.sentAt : item.sentAt);

    const top = el(
      "div",
      { class: "mail-top" },
      el(
        "span",
        { class: "mail-from" },
        unread ? el("span", { class: "unread-dot", title: "未读" }) : null,
        who,
        code ? el("span", { class: "badge", text: code }) : null,
        item.pondName ? el("span", { class: "badge", text: `鱼塘 · ${item.pondName}` }) : null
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
      el("div", { class: "mail-subject", text: item.subject || "（无主题）" }),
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
  $("detail-subject").textContent = letter.subject || "（无主题）";
  const parts = [
    `${letter.fromName || "未知"}（${letter.fromCode || "?"}）→ ${letter.toName || "未知"}${letter.toCode ? `（${letter.toCode}）` : ""}`,
    fmtTime(letter.receivedAt || letter.sentAt),
  ];
  if (letter.pondName) parts.push(`鱼塘：${letter.pondName}`);
  if (letter.status === "failed") parts.push("状态：发送失败");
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
            subject: replySubject(letter.subject),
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
            subject: replySubject(letter.subject),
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
  }
}

function closeLetterDetail() {
  selectedLetterId = null;
  $("letter-detail").classList.add("hidden");
  renderMail();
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
          el("option", { value: `friend:${friend.code}`, text: `${friend.name}（${friend.code}）` })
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
  $("compose-subject").value = context.subject || "";
  $("compose-body").value = context.body || "";
  $("compose-panel").classList.remove("hidden");
  $("compose-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("compose-subject").focus();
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
  const subject = $("compose-subject").value.trim();
  const body = $("compose-body").value.trim();
  if (!subject) return toast("请填写主题", "error");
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
    const data = await api("/letters-send", {
      method: "POST",
      body: {
        toType,
        toId,
        subject,
        body,
        replyTo: composeContext && composeContext.replyTo ? composeContext.replyTo : undefined,
      },
    });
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
      friendsNode.appendChild(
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
                friend.name || "未命名",
                " ",
                el("span", { class: `badge${friend.effectiveAutoSend ? " ok" : ""}`, text: friend.effectiveAutoSend ? "可自主寄出" : "需主人确认" })
              ),
              el("div", { class: "item-sub", text: `${friend.code} · ${friend.emailMasked} · ${fmtTime(friend.addedAt)}` })
            ),
            el(
              "div",
              { class: "item-actions" },
              select,
              el("button", {
                type: "button",
                class: "btn small danger",
                text: "移除",
                onClick: () => removeFriend(friend),
              })
            )
          )
        )
      );
    }
  }

  const blockedNode = $("blocked-list");
  clear(blockedNode);
  const blocked = state.blocked || [];
  if (!blocked.length) {
    blockedNode.appendChild(emptyHint("黑名单为空。"));
  } else {
    for (const email of blocked) {
      blockedNode.appendChild(
        el(
          "div",
          { class: "item-card" },
          el(
            "div",
            { class: "item-head" },
            el("span", { class: "item-title", text: email }),
            el("button", {
              type: "button",
              class: "btn small",
              text: "解除",
              onClick: () => unblockEmail(email),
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
            el("div", { class: "item-title", text: `${request.name || "未命名"}（${request.code}）` }),
            el("div", { class: "item-sub", text: `${maskEmail(request.email)} · ${fmtTime(request.createdAt)}` })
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

async function removeFriend(friend) {
  if (!window.confirm(`确定移除鱼友「${friend.name}」吗？`)) return;
  try {
    await api("/friend", { method: "POST", body: { code: friend.code, action: "remove" } });
    toast("已移除鱼友", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function blockEmail() {
  const email = $("block-email").value.trim();
  if (!email) return toast("请填写要拉黑的邮箱地址", "error");
  try {
    await api("/block", { method: "POST", body: { email } });
    $("block-email").value = "";
    toast("已加入黑名单", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function unblockEmail(email) {
  try {
    await api("/unblock", { method: "POST", body: { email } });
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
      el("label", {}, checkbox, el("span", { text: `${friend.name || "未命名"}（${friend.code}）` }))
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
    const memberNames = (pond.members || []).map((member) => `${member.name}（${member.code}）`).join("、");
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
              el("div", { class: "item-title", text: draft.subject || "（无主题）" }),
              el(
                "div",
                { class: "item-sub", text: `寄给 ${draft.toName} · ${draft.createdBy === "fish" ? "鱼起草" : "主人起草"} · ${fmtTime(draft.decidedAt || draft.sentAt || draft.createdAt)}` }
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
    const subjectInput = el("input", { type: "text", maxlength: "120", value: draft.subject || "" });
    const bodyInput = el("textarea", { rows: "7", maxlength: "4000" });
    bodyInput.value = draft.body || "";
    return el(
      "div",
      { class: "item-card" },
      el("div", { class: "item-title", text: "编辑草稿" }),
      el("label", { class: "field" }, el("span", { text: "主题" }), subjectInput),
      el("label", { class: "field" }, el("span", { text: "正文" }), bodyInput),
      el(
        "div",
        { class: "item-actions" },
        el("button", {
          type: "button",
          class: "btn small primary",
          text: "保存",
          onClick: () => saveDraftEdit(draft.id, subjectInput.value.trim(), bodyInput.value.trim()),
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
  return el(
    "div",
    { class: "item-card" },
    el(
      "div",
      { class: "item-head" },
      el(
        "div",
        {},
        el("div", { class: "item-title", text: draft.subject || "（无主题）" }),
        el(
          "div",
          { class: "item-sub", text: `寄给 ${draft.toName} · ${draft.createdBy === "fish" ? "鱼起草" : "主人起草"} · ${fmtTime(draft.createdAt)}` }
        )
      ),
      el("span", { class: "badge", text: busy ? "正在寄出" : "等待确认" })
    ),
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

async function saveDraftEdit(id, subject, body) {
  if (!subject) return toast("主题不能为空", "error");
  if (!body) return toast("正文不能为空", "error");
  try {
    await api("/draft", { method: "POST", body: { id, subject, body } });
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
    const data = await api("/draft-decide", {
      method: "POST",
      body: note ? { id, action, note } : { id, action },
    });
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

/* ---------- 设置 ---------- */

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

  const wake = settings.wake || {};
  $("set-wake-enabled").checked = !!wake.enabled;
  $("set-wake-quiet-start").value = wake.quietStart || "23:00";
  $("set-wake-quiet-end").value = wake.quietEnd || "07:00";
  $("set-wake-min-interval").value = String(wake.minIntervalMinutes ?? 30);
  $("set-wake-daily-limit").value = String(wake.dailyLimit ?? 6);
  sessionSelect.value = (state.sessions || []).some((session) => session.id === wake.sessionId) ? wake.sessionId : "";
  personaSelect.value = (state.personas || []).some((persona) => persona.id === wake.personaId) ? wake.personaId : "";

  settingsDirty = false;
}

function settingsPayload() {
  const email = $("set-email").value.trim();
  const displayName = $("set-name").value.trim();
  if (!email) throw new Error("请填写 QQ 邮箱地址");
  if (!displayName) throw new Error("请填写鱼的显示名");

  const payload = {
    email,
    displayName,
    pollIntervalMinutes: Number($("set-poll").value),
    globalAutoSend: $("set-global-auto").value === "true",
    wake: {
      enabled: $("set-wake-enabled").checked,
      quietStart: $("set-wake-quiet-start").value,
      quietEnd: $("set-wake-quiet-end").value,
      minIntervalMinutes: Number($("set-wake-min-interval").value),
      dailyLimit: Number($("set-wake-daily-limit").value),
      sessionId: $("set-wake-session").value,
      personaId: $("set-wake-persona").value,
    },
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

  $("preview-card-btn").addEventListener("click", previewFriendCard);
  $("send-friend-request-btn").addEventListener("click", sendFriendRequest);
  $("block-form").addEventListener("submit", (event) => {
    event.preventDefault();
    blockEmail();
  });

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

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("compose-panel").classList.contains("hidden")) closeCompose();
    else if (!$("letter-detail").classList.contains("hidden")) closeLetterDetail();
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
