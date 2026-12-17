/* 内容工作台前端（零依赖原生 JS） */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const STATIC_MODE = window.WORKBENCH_CONFIG?.mode === "static";

const state = {
  notes: [],
  tags: [],
  models: [],
  templates: [],
  style: "",
  articles: [],
  currentArticle: null,
  selectedMaterialIds: new Set(),
  editingNoteId: null,
  typeset: {},
  autopilot: {},
  voice: {},
  voiceDrafts: {},
  voiceLayer: "ideal",
  articleView: "edit",
  pendingProposal: null,
  dialogues: [],
  currentDialogue: null,
};

const VOICE_LAYERS = [
  ["ideal", "理想风格"],
  ["style", "文风"],
  ["author", "作者档案"],
  ["reader", "读者画像"],
  ["principles", "写作原则"],
  ["samples", "原声样本（仅参考）"],
  ["banned", "禁用清单"],
  ["feedback", "反馈记录"],
];

async function api(path, opts = {}) {
  if (STATIC_MODE) return WorkbenchLocal.request(path, opts);
  const init = { method: opts.method || "GET", headers: {} };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300000);
  let resp, data = null;
  try {
    resp = await fetch(path, { ...init, signal: controller.signal, cache: "no-store" });
    try { data = await resp.json(); } catch { /* 下方统一处理响应格式 */ }
  } catch (error) {
    throw new Error(error.name === "AbortError" ? "请求超时，输入已保留，请稍后重试" : "无法连接工作台服务，请检查网络并确认 Python 服务正在运行");
  } finally { clearTimeout(timer); }
  if (!resp.ok) {
    const msg = (data && (data.detail || data.message)) || `请求失败 (${resp.status})`;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  if (!data) throw new Error("服务返回格式有误，请刷新页面后重试");
  return data;
}

async function uploadNotes(files, tags) {
  if (STATIC_MODE) return WorkbenchLocal.upload(files, tags);
  const fd = new FormData();
  files.forEach(f => fd.append("files", f));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const resp = await fetch(`/api/notes/upload?tags=${encodeURIComponent(tags)}`, { method: "POST", body: fd, signal: controller.signal });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "上传失败");
    return data;
  } finally { clearTimeout(timer); }
}

let toastTimer = null;
function toast(msg, type = "info") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 3600);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function withBusy(btn, fn) {
  return async (...args) => {
    if (btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = old + "…";
    try { await fn(...args); }
    catch (e) { toast(e.message || String(e), "error"); }
    finally { btn.disabled = false; btn.textContent = old; }
  };
}

let articleLocked = false;
async function withArticleLock(fn) {
  if (articleLocked) throw new Error("正在处理文章，请稍候再切换");
  articleLocked = true;
  const controls = $$("#a-editor input, #a-editor textarea, #a-editor button").map(el => [el, el.disabled]);
  controls.forEach(([el]) => { el.disabled = true; });
  $("#article-panel").setAttribute("aria-busy", "true");
  try { return await fn(); }
  finally {
    controls.forEach(([el, disabled]) => { el.disabled = disabled; });
    $("#article-panel").removeAttribute("aria-busy");
    articleLocked = false;
  }
}

function parseTags(s) {
  return String(s || "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
}

/* ---------------- 导航 ---------------- */
function switchTab(name) {
  $$(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
  if (name === "dialogue") renderHome();
  if (name === "write") renderMaterialPicker();
  if (name !== "dialogue") document.body.classList.remove("keyboard-open");
  if (name === "me") closeMe();
  window.scrollTo({ top: 0 });
}
$$(".tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

/* ---------------- 素材库 ---------------- */
function renderNotes() {
  const q = ($("#note-search").value || "").trim().toLowerCase();
  const tag = $("#note-tag-filter").value;
  const status = $("#note-status-filter").value;

  const tagSel = $("#note-tag-filter");
  const curTag = tagSel.value || tag;
  tagSel.innerHTML = '<option value="">全部标签</option>' + state.tags
    .map((t) => `<option value="${esc(t.tag)}" ${t.tag === curTag ? "selected" : ""}>${esc(t.tag)} (${t.count})</option>`)
    .join("");

  const list = state.notes.filter((n) => {
    if (tag && !(n.tags || []).includes(tag)) return false;
    if (status === "used" && !n.used) return false;
    if (status === "unused" && n.used) return false;
    if (q) {
      const hay = (n.content + " " + (n.tags || []).join(",")).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  $("#note-count").textContent = `共 ${state.notes.length} 条，当前显示 ${list.length} 条`;

  const box = $("#notes-list");
  if (!list.length) {
    box.innerHTML = '<div class="empty">还没有素材，先在上面记一条吧。</div>';
    return;
  }
  box.innerHTML = list.map((n) => {
    if (state.editingNoteId === n.id) {
      return `<div class="note-card editing" data-id="${esc(n.id)}">
        <textarea class="edit-content" rows="4">${esc(n.content)}</textarea>
        <div style="height:8px"></div>
        <input class="edit-tags" value="${esc((n.tags || []).join(", "))}" placeholder="标签，用逗号分隔">
        <div class="row" style="margin-top:8px">
          <button class="primary small btn-edit-save" data-id="${esc(n.id)}">保存</button>
          <button class="ghost small btn-edit-cancel">取消</button>
        </div>
      </div>`;
    }
    const tagsHtml = (n.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join("");
    const clamp = n.content.length > 160 ? " clamp" : "";
    return `<div class="note-card" data-id="${esc(n.id)}">
      <div class="note-content${clamp}" title="${n.content.length > 160 ? "点击展开/收起" : ""}">${esc(n.content)}</div>
      <div class="note-meta">
        <span class="muted small">${esc(n.created)}</span>
        ${tagsHtml}
        <span class="badge ${n.used ? "used" : "unused"}">${n.used ? "已用" : "未用"}</span>
      </div>
      <div class="row">
        <button class="ghost small btn-toggle-used" data-id="${esc(n.id)}">${n.used ? "标为未用" : "标为已用"}</button>
        <button class="ghost small btn-edit-note" data-id="${esc(n.id)}">编辑</button>
        <button class="danger small btn-del-note" data-id="${esc(n.id)}">删除</button>
      </div>
    </div>`;
  }).join("");
}

$("#btn-save-note").addEventListener("click", withBusy($("#btn-save-note"), async () => {
  const content = $("#note-content").value.trim();
  if (!content) throw new Error("先写点内容再保存");
  const tags = parseTags($("#note-tags").value);
  const res = await api("/api/notes", { method: "POST", body: { content, tags } });
  state.notes.unshift(res.note);
  state.tags = res.tags;
  $("#note-content").value = "";
  $("#note-tags").value = "";
  scheduleEditorSave();
  renderNotes();
  renderMaterialPicker();
  toast("已保存素材", "ok");
}));

$("#btn-upload-note").addEventListener("click", () => $("#note-file").click());

$("#note-file").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  const btn = $("#btn-upload-note");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "上传中…";
  try {
    const tags = $("#note-tags").value.trim();
    const data = await uploadNotes(files, tags);
    state.notes = data.notes;
    state.tags = data.tags;
    if (data.created) {
      $("#note-tags").value = "";
      $("#note-content").value = "";
    }
    renderNotes();
    renderMaterialPicker();
    let msg = `已导入 ${data.created} 条素材`;
    if (data.errors && data.errors.length) msg += `；失败 ${data.errors.length} 个：${data.errors.join("；")}`;
    toast(msg, data.errors && data.errors.length ? "error" : "ok");
  } catch (err) {
    toast(err.message || String(err), "error");
  }
  btn.disabled = false;
  btn.textContent = old;
  e.target.value = "";
});

$("#notes-list").addEventListener("click", async (e) => {
  const clampEl = e.target.closest(".note-content.clamp");
  if (clampEl) {
    clampEl.classList.toggle("expanded");
    return;
  }
  const btn = e.target.closest("button");
  if (!btn) return;
  const id = btn.dataset.id;
  const note = state.notes.find((n) => n.id === id);
  try {
    if (btn.classList.contains("btn-toggle-used") && note) {
      const res = await api(`/api/notes/${id}`, { method: "PUT", body: { used: !note.used } });
      Object.assign(note, res.note);
      state.tags = res.tags;
      renderNotes(); renderMaterialPicker();
    } else if (btn.classList.contains("btn-edit-note")) {
      state.editingNoteId = id;
      renderNotes();
    } else if (btn.classList.contains("btn-edit-cancel")) {
      state.editingNoteId = null;
      renderNotes();
    } else if (btn.classList.contains("btn-edit-save") && note) {
      const card = btn.closest(".note-card");
      const content = card.querySelector(".edit-content").value.trim();
      const tags = parseTags(card.querySelector(".edit-tags").value);
      if (!content) { toast("内容不能为空", "error"); return; }
      const res = await api(`/api/notes/${id}`, { method: "PUT", body: { content, tags } });
      Object.assign(note, res.note);
      state.tags = res.tags;
      state.editingNoteId = null;
      renderNotes(); renderMaterialPicker();
      toast("已保存", "ok");
    } else if (btn.classList.contains("btn-del-note") && note) {
      if (!confirm("确定删除这条素材？")) return;
      const res = await api(`/api/notes/${id}`, { method: "DELETE" });
      state.notes = state.notes.filter((n) => n.id !== id);
      state.selectedMaterialIds.delete(id);
      state.tags = res.tags;
      renderNotes(); renderMaterialPicker();
      toast("已删除", "ok");
    }
  } catch (err) {
    toast(err.message, "error");
  }
});

["#note-search", "#note-tag-filter", "#note-status-filter"].forEach((sel) => {
  $(sel).addEventListener("input", renderNotes);
  $(sel).addEventListener("change", renderNotes);
});

/* ---------------- 首页 · 对话（自由对话 + 评点 + 长对话管理） ---------------- */
function formatIvText(s) {
  return esc(s || "").replace(/\n/g, "<br>");
}

function renderHome() {
  const feed = $("#home-chat");
  if (!feed) return;
  const d = state.currentDialogue;
  const actions = $("#home-actions");
  const chips = $("#home-dock-chips");
  const finishBtn = $("#btn-iv-finish");
  const contBtn = $("#btn-iv-continue");
  const noteBtn = $("#btn-iv-to-note");
  if (!d) {
    feed.innerHTML = '<div class="bubble-row"><div class="bubble white">你好，我是你的写作搭档。<br>直接告诉我你最近在想什么、想写什么；或者什么都不说直接按发送，我们就随便聊聊。想让我看看一段文字的话，点「评点一段文字」。</div></div>';
    actions.classList.remove("hidden");
    chips.classList.add("hidden");
    return;
  }
  actions.classList.add("hidden");
  let html = "";
  if (d.carry_summary) {
    html += `<div class="carry-note">承接上一次对话：${esc(d.carry_summary)}</div>`;
  }
  if (!(d.rounds || []).length) {
    html += '<div class="bubble-row"><div class="bubble white">我在听，继续说。</div></div>';
  }
  (d.rounds || []).forEach((r) => {
    if (r.kind === "critique") {
      html += `<div class="bubble-row mine"><div class="bubble green">${esc(r.text)}</div></div>`;
      const hint = r.style_hint ? `<div class="style-hint">💡 从这段文字看，你可能喜欢：${esc(r.style_hint)}</div>` : "";
      html += `<div class="bubble-row"><div class="bubble white">${formatIvText(r.reply)}${hint}</div></div>`;
      return;
    }
    if (r.ack) html += `<div class="bubble-row"><div class="bubble white">${formatIvText(r.ack)}</div></div>`;
    const qs = r.questions || [];
    const qHtml = qs.length
      ? '<div class="bubble-questions">' + qs.map((q) => `<div class="bq">${q.angle ? `<span class="iv-angle">${esc(q.angle)}</span>` : ""}${esc(q.question)}</div>`).join("") + "</div>"
      : "";
    if (r.draft || qHtml) {
      html += `<div class="bubble-row"><div class="bubble white${r.draft ? " passage-bubble" : ""}">${formatIvText(r.draft)}${qHtml}</div></div>`;
    }
    (r.answers || []).forEach((a) => {
      html += `<div class="bubble-row mine"><div class="bubble green">${esc(a.answer)}</div></div>`;
    });
  });
  if (d.status === "finished" && d.summary) {
    html += `<div class="bubble-row"><div class="bubble white">${formatIvText(d.summary)}</div></div>`;
  }
  feed.innerHTML = html;

  const rounds = d.rounds || [];
  const hasAnswers = rounds.some((r) => (r.answers || []).length);
  const showChips = rounds.length > 0 && d.status !== "closed";
  chips.classList.toggle("hidden", !showChips);
  finishBtn.classList.toggle("hidden", d.status !== "open" || !hasAnswers);
  contBtn.classList.toggle("hidden", d.status !== "open");
  noteBtn.classList.toggle("hidden", d.status === "closed");
  if ($("#tab-dialogue").classList.contains("active")) window.scrollTo({ top: document.body.scrollHeight });
}

async function homeSend() {
  const ta = $("#iv-topic");
  const text = ta.value.trim();
  const modelId = $("#w-model").value;
  if (!modelId) { toast("请先在「我的 → 模型与栏目」里配置模型", "error"); return; }
  const btn = $("#btn-iv-send");
  if (btn.disabled) return;
  btn.disabled = true;
  ta.readOnly = true;
  const d = state.currentDialogue;
  const active = d && d.status === "open";
  if (active) {
    const feed = $("#home-chat");
    feed.insertAdjacentHTML(
      "beforeend",
      `<div class="bubble-row mine"><div class="bubble green">${esc(text || "（继续）")}</div></div><div class="bubble-row" id="home-thinking"><div class="bubble white muted">正在想…</div></div>`
    );
    window.scrollTo({ top: document.body.scrollHeight });
  }
  try {
    let res;
    if (active) {
      res = await api(`/api/interview/${d.id}/reply`, { method: "POST", body: { model_id: modelId, text: text || "继续" } });
    } else {
      res = await api("/api/interview/start", { method: "POST", body: { model_id: modelId, topic: text } });
    }
    state.currentDialogue = res.dialogue;
    state.dialogues = res.dialogues || state.dialogues;
    ta.value = "";
    ta.style.height = "auto";
    scheduleEditorSave();
    renderHome();
  } catch (err) {
    toast(err.message, "error");
    ta.value = text;
    renderHome();
  }
  btn.disabled = false;
  ta.readOnly = false;
  scheduleEditorSave();
}

$("#btn-iv-send").addEventListener("click", homeSend);
$("#iv-topic").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); homeSend(); }
});
$("#iv-topic").addEventListener("input", () => {
  const ta = $("#iv-topic");
  ta.style.height = "auto";
  ta.style.height = Math.min(110, ta.scrollHeight) + "px";
});
$("#btn-home-start").addEventListener("click", () => { $("#iv-topic").value = ""; homeSend(); });
$("#btn-home-write").addEventListener("click", () => switchTab("write"));

$("#btn-iv-finish").addEventListener("click", withBusy($("#btn-iv-finish"), async () => {
  const d = state.currentDialogue;
  if (!d) throw new Error("还没有对话");
  const modelId = $("#w-model").value;
  if (!modelId) throw new Error("请先选择模型");
  const res = await api(`/api/interview/${d.id}/finish`, { method: "POST", body: { model_id: modelId } });
  state.currentDialogue = res.dialogue;
  state.dialogues = res.dialogues || state.dialogues;
  if (res.voice) state.voice = res.voice;
  renderHome();
  toast("已沉淀进理想风格", "ok");
}));

$("#btn-iv-continue").addEventListener("click", withBusy($("#btn-iv-continue"), async () => {
  const d = state.currentDialogue;
  if (!d) throw new Error("还没有对话");
  const modelId = $("#w-model").value;
  if (!modelId) throw new Error("请先选择模型");
  const res = await api(`/api/interview/${d.id}/continue`, { method: "POST", body: { model_id: modelId } });
  state.currentDialogue = res.dialogue;
  state.dialogues = res.dialogues || state.dialogues;
  renderHome();
  toast("已开启新对话，接着上次聊", "ok");
}));

$("#btn-iv-to-note").addEventListener("click", withBusy($("#btn-iv-to-note"), async () => {
  const d = state.currentDialogue;
  if (!d) throw new Error("还没有对话");
  const res = await api(`/api/interview/${d.id}/to-note`, { method: "POST", body: {} });
  if (res.notes) state.notes = res.notes;
  if (res.tags) state.tags = res.tags;
  renderNotes();
  renderMaterialPicker();
  toast(res.message || "已存进素材库", "ok");
}));

/* ---------------- 评点一段文字 ---------------- */
function openCritiqueModal() {
  $("#critique-modal").classList.remove("hidden");
  setTimeout(() => $("#cr-text").focus(), 40);
}
function closeCritiqueModal() {
  $("#critique-modal").classList.add("hidden");
}
$("#btn-home-critique").addEventListener("click", openCritiqueModal);
$("#cr-close").addEventListener("click", closeCritiqueModal);
$("#critique-modal").addEventListener("click", (e) => { if (e.target.id === "critique-modal") closeCritiqueModal(); });
$("#cr-submit").addEventListener("click", withBusy($("#cr-submit"), async () => {
  const text = $("#cr-text").value.trim();
  if (!text) throw new Error("先贴一段文字进来");
  const modelId = $("#w-model").value;
  if (!modelId) throw new Error("请先在「我的 → 模型与栏目」里配置模型");
  const d = state.currentDialogue;
  const body = { model_id: modelId, text };
  if (d && d.status === "open") body.dialogue_id = d.id;
  const res = await api("/api/critique", { method: "POST", body });
  state.currentDialogue = res.dialogue;
  state.dialogues = res.dialogues || state.dialogues;
  $("#cr-text").value = "";
  closeCritiqueModal();
  renderHome();
  toast("评点好了", "ok");
}));

/* ---------------- 首页随手记素材弹层 ---------------- */
function openNoteModal() {
  $("#note-modal").classList.remove("hidden");
  setTimeout(() => $("#qn-content").focus(), 40);
}
function closeNoteModal() {
  $("#note-modal").classList.add("hidden");
}
$("#btn-home-note").addEventListener("click", openNoteModal);
$("#btn-home-plus").addEventListener("click", openNoteModal);
$("#qn-close").addEventListener("click", closeNoteModal);
$("#note-modal").addEventListener("click", (e) => { if (e.target.id === "note-modal") closeNoteModal(); });
$("#qn-save").addEventListener("click", withBusy($("#qn-save"), async () => {
  const content = $("#qn-content").value.trim();
  if (!content) throw new Error("先写点内容再保存");
  const tags = parseTags($("#qn-tags").value);
  const res = await api("/api/notes", { method: "POST", body: { content, tags } });
  state.notes.unshift(res.note);
  state.tags = res.tags;
  $("#qn-content").value = "";
  $("#qn-tags").value = "";
  scheduleEditorSave();
  closeNoteModal();
  renderNotes();
  renderMaterialPicker();
  toast("已记下", "ok");
}));
$("#qn-upload").addEventListener("click", () => $("#qn-file").click());
$("#qn-file").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  const btn = $("#qn-upload");
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = "上传中…";
  try {
    const data = await uploadNotes(files, $("#qn-tags").value.trim());
    state.notes = data.notes;
    state.tags = data.tags;
    let msg = `已导入 ${data.created} 条素材`;
    if (data.errors && data.errors.length) msg += `；失败：${data.errors.join("；")}`;
    toast(msg, data.errors && data.errors.length ? "error" : "ok");
    renderNotes();
    renderMaterialPicker();
  } catch (err) { toast(err.message || String(err), "error"); }
  btn.disabled = false;
  btn.textContent = old;
  e.target.value = "";
});

/* ---------------- 我的 · 菜单与子页 ---------------- */
function openMe(sec) {
  $("#me-menu").classList.add("hidden");
  $$(".me-sub").forEach((p) => p.classList.toggle("hidden", p.id !== `sub-${sec}`));
  if (sec === "articles") {
    renderArticles();
    if (STATIC_MODE) { WorkbenchSync.render(); WorkbenchSync.auto(); }
    else { syncDesktopArticles(false, true); startDesktopSyncWatch(); }
  }
  if (sec === "models") WorkbenchCloud.render();
  if (sec === "notes") renderNotes();
  if (sec === "theme") renderThemes();
  if (sec === "voice") renderVoice();
  if (sec === "autopilot") renderAutopilot();
  if (sec === "typeset") renderTypeset();
  window.scrollTo({ top: 0 });
}
function closeMe() {
  $("#me-menu").classList.remove("hidden");
  $$(".me-sub").forEach((p) => p.classList.add("hidden"));
  stopDesktopSyncWatch();
  window.scrollTo({ top: 0 });
}
$$(".me-item").forEach((b) => b.addEventListener("click", () => openMe(b.dataset.me)));
$$(".me-back").forEach((b) => b.addEventListener("click", closeMe));

/* ---------------- 主题外观 ---------------- */
const THEMES = [
  { id: "green", name: "青绿", color: "#07c160", img: "./bg_green.1370496690f1.jpg" },
  { id: "pink", name: "樱花粉", color: "#ec5f8e", img: "./bg_pink.2ace6787fee3.jpg" },
  { id: "blue", name: "晴空蓝", color: "#3b82f6", img: "./bg_blue.a188ec175610.jpg" },
  { id: "purple", name: "薰衣草", color: "#8b5cf6", img: "./bg_purple.fb99f372ed9a.jpg" },
  { id: "amber", name: "暖阳橙", color: "#f59e0b", img: "./bg_amber.9adeb827f9a6.jpg" },
];

function applyTheme(id) {
  if (!THEMES.some((t) => t.id === id)) id = "green";
  document.body.dataset.theme = id;
  const t = THEMES.find((x) => x.id === id);
  const bg = document.querySelector(".bg");
  if (bg && t) bg.style.backgroundImage = `url("${t.img}")`;
  try { localStorage.setItem("wb_theme", id); } catch (e) { /* ignore */ }
}

function renderThemes() {
  const grid = $("#theme-grid");
  if (!grid) return;
  const cur = document.body.dataset.theme || "green";
  grid.innerHTML = THEMES.map((t) => `<button type="button" class="theme-card ${t.id === cur ? "active" : ""}" data-theme="${t.id}">
    <span class="theme-thumb" style="background-image:url('${t.img}')"></span>
    <span class="theme-name"><span class="theme-dot" style="background:${t.color}"></span>${t.name}</span>
  </button>`).join("");
  grid.querySelectorAll(".theme-card").forEach((b) => b.addEventListener("click", () => {
    applyTheme(b.dataset.theme);
    renderThemes();
    const t = THEMES.find((x) => x.id === b.dataset.theme);
    toast(`已切换主题：${t ? t.name : ""}`, "ok");
  }));
}

(function initTheme() {
  let saved = "green";
  try { saved = localStorage.getItem("wb_theme") || "green"; } catch (e) { /* ignore */ }
  applyTheme(saved);
})();

/* ---------------- 写作台 ---------------- */
function renderModelSelect() {
  const sel = $("#w-model");
  const cur = sel.value;
  sel.innerHTML = state.models.length
    ? state.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.model)}</option>`).join("")
    : '<option value="">（请先在「设置」里配置模型）</option>';
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

function renderTemplateSelect() {
  const sel = $("#w-template");
  const cur = sel.value;
  sel.innerHTML = state.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

function renderMaterialPicker() {
  const q = ($("#w-mat-search").value || "").trim().toLowerCase();
  const list = state.notes.filter((n) => {
    if (!q) return true;
    return (n.content + " " + (n.tags || []).join(",")).toLowerCase().includes(q);
  });
  $("#w-mat-count").textContent = state.selectedMaterialIds.size;
  const box = $("#w-materials");
  if (!list.length) {
    box.innerHTML = '<div class="muted small" style="padding:8px">还没有素材，去素材库记几条。</div>';
    return;
  }
  box.innerHTML = list.map((n) => {
    const checked = state.selectedMaterialIds.has(n.id);
    return `<label class="mat-item ${checked ? "checked" : ""}">
      <input type="checkbox" data-id="${esc(n.id)}" ${checked ? "checked" : ""}>
      <span class="mat-text">${esc(n.content)}</span>
      <span class="badge ${n.used ? "used" : "unused"}">${n.used ? "已用" : "未用"}</span>
    </label>`;
  }).join("");
}

$("#w-materials").addEventListener("change", (e) => {
  const cb = e.target.closest("input[type=checkbox]");
  if (!cb) return;
  if (cb.checked) state.selectedMaterialIds.add(cb.dataset.id);
  else state.selectedMaterialIds.delete(cb.dataset.id);
  renderMaterialPicker();
});
$("#w-mat-search").addEventListener("input", renderMaterialPicker);

$("#btn-hot").addEventListener("click", withBusy($("#btn-hot"), async () => {
  const res = await api("/api/topics/hot");
  const box = $("#hot-list");
  box.classList.remove("hidden");
  box.innerHTML = res.items.length
    ? res.items.map((it) => `<button class="hot-item" data-title="${esc(it.title)}"><span class="chip">${esc(it.source)}</span>${esc(it.title)}</button>`).join("")
    : '<div class="muted small" style="padding:8px">没抓到热点，可以直接手填选题</div>';
}));

$("#hot-list").addEventListener("click", (e) => {
  const b = e.target.closest(".hot-item");
  if (!b) return;
  $("#w-topic").value = b.dataset.title;
  $("#hot-list").classList.add("hidden");
});

function writePayload() {
  const tpl = state.templates.find((t) => t.id === $("#w-template").value);
  return {
    model_id: $("#w-model").value,
    template_id: $("#w-template").value,
    topic: $("#w-topic").value.trim(),
    extra: $("#w-extra").value.trim(),
    words: (tpl && tpl.default_words) || 1800,
    material_ids: [...state.selectedMaterialIds],
  };
}

$("#btn-outline").addEventListener("click", withBusy($("#btn-outline"), async () => {
  const p = writePayload();
  if (!p.model_id) throw new Error("请先在「设置」里配置模型");
  if (!p.topic) throw new Error("请先填写选题，或点「抓取今日热点」选一个");
    const res = await api("/api/write/outline", { method: "POST", body: p });
    $("#w-outline").value = res.outline;
    scheduleEditorSave();
  toast("大纲已生成，可以直接修改后再成稿", "ok");
}));

$("#btn-draft").addEventListener("click", withBusy($("#btn-draft"), async () => {
  const p = writePayload();
  if (!p.model_id) throw new Error("请先在「设置」里配置模型");
  if (!p.topic) throw new Error("请先填写选题");
  const outline = $("#w-outline").value.trim();
  if (!outline) throw new Error("请先生成大纲（或自己写一份大纲）");
  await withArticleLock(async () => {
  if (state.currentArticle) await saveArticle(true);
  const res = await api("/api/write/article", { method: "POST", body: { ...p, outline } });
  state.notes = res.notes;
  state.tags = res.tags;
  state.articles = res.articles;
  setCurrentArticle(res.article);
  scheduleEditorSave();
  renderNotes();
  renderMaterialPicker();
  renderArticles();
  toast("成稿完成，已自动保存", "ok");
  });
}));

/* ---------------- 文章面板 ---------------- */
const STATUS_TEXT = { local: "已自动保存（本地）", pushed_draft: "已送入草稿箱", mass_submitted: "群发已提交微信", published: "已发布" };

function renderChat(a) {
  const box = $("#a-chat");
  if (!box) return;
  const msgs = a.chat || [];
  if (!msgs.length) {
    box.innerHTML = '<div class="chat-empty">初稿写好了。哪里不像你想说的，直接在下面说；也可以切到「分段打磨」一节一节改。你说的话会记进反馈记录，用来校准以后的稿子。</div>';
    return;
  }
  box.innerHTML = msgs.map((m) => {
    if (m.role === "user") return `<div class="bubble-row mine"><div class="bubble green">${esc(m.content)}</div></div>`;
    const note = m.has_proposal ? '<div class="bubble-note">（附修改方案，可在下方采纳或忽略）</div>' : "";
    return `<div class="bubble-row"><div class="bubble white">${esc(m.content)}${note}</div></div>`;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

function renderProposal() {
  const box = $("#a-proposal");
  if (!box) return;
  const p = state.pendingProposal;
  if (!p) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  box.classList.remove("hidden");
  box.innerHTML = `<div class="proposal-title">搭档给出了修改方案（${p.body.length} 字），采纳后才会写入文章</div>
    <div class="row"><button id="btn-adopt" class="primary small">采纳修改</button><button id="btn-discard" class="ghost small">不采纳</button></div>`;
  $("#btn-adopt").addEventListener("click", async () => {
    if (!state.pendingProposal) return;
    $("#a-title").value = state.pendingProposal.title || $("#a-title").value;
    $("#a-digest").value = state.pendingProposal.digest || $("#a-digest").value;
    $("#a-body").value = state.pendingProposal.body;
    state.pendingProposal = null;
    renderProposal();
    state.articleView = "edit";
    try { await switchArticleView("edit"); await saveArticle(true); toast("已采纳修改", "ok"); } catch (e) { toast(e.message, "error"); }
  });
  $("#btn-discard").addEventListener("click", () => { state.pendingProposal = null; renderProposal(); });
}

function splitSections(body) {
  const lines = String(body || "").replace(/\r/g, "").split("\n");
  const sections = [];
  let cur = [];
  const flush = () => { const t = cur.join("\n").trim(); if (t) sections.push(t); cur = []; };
  for (const line of lines) {
    if (/^##\s+/.test(line)) flush();
    cur.push(line);
  }
  flush();
  return sections;
}

function renderSections() {
  const box = $("#a-sections");
  if (!box) return;
  const secs = splitSections($("#a-body").value);
  if (!secs.length) { box.innerHTML = '<div class="empty">正文是空的</div>'; return; }
  box.innerHTML = secs.map((s, i) => `<div class="sec-card" data-idx="${i}">
    <div class="sec-head">第 ${i + 1} 节 · ${s.length} 字</div>
    <textarea class="sec-text" rows="${Math.min(9, Math.max(3, Math.ceil(s.length / 28)))}">${esc(s)}</textarea>
    <div class="row" style="margin-top:8px">
      <input class="sec-ins" placeholder="这一节想怎么改？比如：更平实、少用设问">
      <button class="ghost small btn-sec-revise" data-idx="${i}">改写这段</button>
    </div>
  </div>`).join("");
}

function sectionsToBody() {
  return $$("#a-sections .sec-text").map((t) => t.value.trim()).filter(Boolean).join("\n\n");
}

function setCurrentArticle(a) {
  state.currentArticle = a;
  state.pendingProposal = null;
  state.articleView = "edit";
  $("#a-empty").classList.add("hidden");
  $("#a-editor").classList.remove("hidden");
  $("#a-title").value = a.title || "";
  $("#a-digest").value = a.digest || "";
  $("#a-body").value = a.body || "";
  if (a.outline !== undefined) $("#w-outline").value = a.outline || "";
  if (a.topic) $("#w-topic").value = a.topic;
  $("#a-title-alt").innerHTML = (a.titles || [])
    .map((t) => `<button class="chip-btn ${t === a.title ? "active" : ""}" data-title="${esc(t)}">${esc(t)}</button>`)
    .join("");
  $("#a-status").textContent = STATUS_TEXT[a.status] || a.status || "";
  $("#btn-mass-status").classList.toggle("hidden", !a.wechat?.msg_id);
  if (!STATIC_MODE) $("#a-cover-thumb").src = `/api/articles/${a.id}/cover.png?t=${Date.now()}`;
  $("#a-cover-thumb").classList.toggle("hidden", STATIC_MODE);
  const rateSel = $("#a-rating");
  if (rateSel) rateSel.value = a.rating || "";
  const abSel = $("#a-abandoned");
  if (abSel) abSel.value = a.abandoned ? "1" : "0";
  const readsEl = $("#a-reads");
  if (readsEl) readsEl.value = a.metrics?.reads ?? "";
  const likesEl = $("#a-likes");
  if (likesEl) likesEl.value = a.metrics?.likes ?? "";
  const revBox = $("#a-review");
  if (revBox) {
    const notes = a.review_notes || "";
    revBox.textContent = notes ? `审稿记录：${notes}` : "";
    revBox.classList.toggle("hidden", !notes);
  }
  renderChat(a);
  renderProposal();
  switchArticleView("edit");
}

$("#a-title-alt").addEventListener("click", (e) => {
  const b = e.target.closest(".chip-btn");
  if (!b) return;
  $("#a-title").value = b.dataset.title;
  $$("#a-title-alt .chip-btn").forEach((x) => x.classList.toggle("active", x === b));
});

async function switchArticleView(view) {
  const prev = state.articleView || "edit";
  if (prev === "sections" && view !== "sections") {
    const body = sectionsToBody();
    $("#a-body").value = body;
    try { await saveArticle(true); } catch (e) { toast(e.message, "error"); }
  } else if (prev === "edit" && view === "preview") {
    try { await saveArticle(true); } catch (e) { toast(e.message, "error"); }
  }
  state.articleView = view;
  $$(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  $("#a-body").classList.toggle("hidden", view !== "edit");
  $("#a-preview").classList.toggle("hidden", view !== "preview");
  $("#a-sections").classList.toggle("hidden", view !== "sections");
  if (view === "sections") renderSections();
  if (view === "preview") {
    const a = state.currentArticle;
    if (a) {
      if (STATIC_MODE) $("#a-preview").srcdoc = WorkbenchRenderer.preview({ ...a, ...collectArticleFields() }, state.typeset, $("#account-name").textContent);
      else $("#a-preview").src = `/api/articles/${a.id}/preview?t=${Date.now()}`;
    }
  }
  scheduleEditorSave();
}

$$(".seg-btn").forEach((b) => b.addEventListener("click", async () => {
  if (!state.currentArticle) { toast("还没有文章", "info"); return; }
  try { await switchArticleView(b.dataset.view); } catch (e) { toast(e.message, "error"); }
}));

function collectArticleFields() {
  return {
    title: $("#a-title").value.trim(),
    digest: $("#a-digest").value.trim(),
    body: state.articleView === "sections" ? sectionsToBody() : $("#a-body").value,
    outline: $("#w-outline").value.trim(),
  };
}

async function saveArticle(silent = false) {
  const a = state.currentArticle;
  if (!a) return;
  if (state.articleView === "sections") $("#a-body").value = sectionsToBody();
  const payload = collectArticleFields();
  if (!payload.title) throw new Error("标题不能为空");
  if (!payload.body.trim()) throw new Error("正文不能为空");
  const res = await api(`/api/articles/${a.id}`, { method: "PUT", body: payload });
  state.currentArticle = res.article;
  const alt = (res.article.titles || []).map((t) => `<button class="chip-btn ${t === res.article.title ? "active" : ""}" data-title="${esc(t)}">${esc(t)}</button>`).join("");
  $("#a-title-alt").innerHTML = alt;
  if (!STATIC_MODE) $("#a-cover-thumb").src = `/api/articles/${a.id}/cover.png?t=${Date.now()}`;
  const index = state.articles.findIndex(item => item.id === a.id);
  if (index >= 0) state.articles[index] = res.article;
  scheduleEditorSave();
  if (!silent) toast("已保存修改", "ok");
}

$("#btn-save-article").addEventListener("click", withBusy($("#btn-save-article"), async () => {
  if (state.articleView === "sections") $("#a-body").value = sectionsToBody();
  await saveArticle(false);
  state.articles = (await api("/api/articles")).articles;
  renderArticles();
}));

$("#a-sections").addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-sec-revise");
  if (!btn) return;
  const card = btn.closest(".sec-card");
  const ta = card.querySelector(".sec-text");
  const insEl = card.querySelector(".sec-ins");
  const instruction = insEl.value.trim();
  const a = state.currentArticle;
  if (!a) return;
  if (!instruction) { toast("先说说这一节想怎么改", "error"); return; }
  if (btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "改写中…";
  try {
    const res = await api("/api/write/section/revise", {
      method: "POST",
      body: { article_id: a.id, model_id: $("#w-model").value, section_text: ta.value.trim(), instruction },
    });
    ta.value = res.text;
    insEl.value = "";
    $("#a-body").value = sectionsToBody();
    await saveArticle(true);
    card.querySelector(".sec-head").textContent = `第 ${Number(card.dataset.idx) + 1} 节 · ${res.text.length} 字（已改写并保存）`;
    toast("这一段已改写", "ok");
  } catch (err) {
    toast(err.message, "error");
  }
  btn.disabled = false;
  btn.textContent = old;
});

$("#btn-chat-send").addEventListener("click", withBusy($("#btn-chat-send"), async () => {
  const a = state.currentArticle;
  if (!a) throw new Error("还没有文章");
  const message = $("#a-instruction").value.trim();
  if (!message) throw new Error("先说点什么");
  const modelId = $("#w-model").value;
  if (!modelId) throw new Error("请先选择模型");
  if (state.articleView === "sections") {
    const body = sectionsToBody();
    if (body) $("#a-body").value = body;
    state.articleView = "edit";
    $$(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === "edit"));
    $("#a-body").classList.remove("hidden");
    $("#a-sections").classList.add("hidden");
    $("#a-preview").classList.add("hidden");
  }
  await saveArticle(true);
  const box = $("#a-chat");
  box.insertAdjacentHTML(
    "beforeend",
    `<div class="bubble-row mine"><div class="bubble green">${esc(message)}</div></div><div class="bubble-row" id="chat-thinking"><div class="bubble white muted">正在想…</div></div>`
  );
  box.scrollTop = box.scrollHeight;
  $("#a-instruction").readOnly = true;
  try {
    const res = await api("/api/write/chat", { method: "POST", body: { article_id: a.id, model_id: modelId, message } });
    state.currentArticle = res.article;
    state.pendingProposal = res.proposal || null;
    $("#a-instruction").value = "";
    scheduleEditorSave();
    renderChat(res.article);
    renderProposal();
  } catch (err) {
    renderChat(state.currentArticle);
    $("#a-instruction").value = message;
    throw err;
  } finally { $("#a-instruction").readOnly = false; }
}));
$("#a-instruction").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    $("#btn-chat-send").click();
  }
});

let connectionFromArticles = false;
function showWechatConnection(fromArticles = false) {
  connectionFromArticles = fromArticles;
  switchTab("me");
  openMe("models");
  WorkbenchCloud.render();
  const target = STATIC_MODE ? $("#cloud-settings") : $("#desktop-phone-card");
  target?.scrollIntoView({ block: "start" });
  toast(STATIC_MODE ? "请点「扫码连接电脑」在软件内扫描电脑上的二维码，连接后回到文章库选择发送" : "请用手机工作台内的「扫码连接电脑」扫描二维码", "info");
}
$("#btn-articles-connect").addEventListener("click", () => showWechatConnection(true));
window.addEventListener("workbench:connected", () => {
  if (!connectionFromArticles) return;
  connectionFromArticles = false;
  switchTab("me");
  openMe("articles");
});
window.addEventListener("workbench:paired", () => { switchTab("me"); openMe("articles"); });
window.addEventListener("workbench:connection-error", () => {
  if (WorkbenchCloud.hasPending) showWechatConnection();
});

async function pushCurrentArticle(mode) {
  if (STATIC_MODE && !WorkbenchCloud.connected) { showWechatConnection(); return; }
  return withArticleLock(async () => {
  const a = state.currentArticle;
  if (!a) throw new Error("还没有文章");
  await saveArticle(true);
  await saveEditor();
  if (mode === "mass" && !confirm(`确认将《${state.currentArticle.title}》群发给全部粉丝？\n这会占用公众号的群发次数，请确认正文与标题已审核。`)) return;
  const res = await api(`/api/articles/${a.id}/push`, { method: "POST", body: { mode, confirm_mass: mode === "mass" } });
  state.currentArticle = res.article;
  $("#a-status").textContent = STATUS_TEXT[res.article.status] || "";
  $("#btn-mass-status").classList.toggle("hidden", !res.article.wechat?.msg_id);
  state.articles = (await api("/api/articles")).articles;
  renderArticles();
  toast(res.message || "已提交微信", "ok");
  });
}
$("#btn-push-draft").addEventListener("click", withBusy($("#btn-push-draft"), () => pushCurrentArticle("draft")));
$("#btn-push-mass").addEventListener("click", withBusy($("#btn-push-mass"), () => pushCurrentArticle("mass")));
$("#btn-mass-status").addEventListener("click", withBusy($("#btn-mass-status"), async () => {
  const msg_id = state.currentArticle?.wechat?.msg_id;
  if (!msg_id) throw new Error("这篇文章还没有群发任务");
  const result = STATIC_MODE ? await WorkbenchCloud.request("/api/wechat/result", { msg_id }) : await api("/api/wechat/result", { method: "POST", body: { msg_id } });
  const labels = { SEND_SUCCESS: "微信已完成群发", SENDING: "微信正在群发", SEND_FAIL: "群发失败，请查看公众号后台", DELETE: "群发消息已删除" };
  toast(labels[result.msg_status] || `微信状态：${result.msg_status}`, "info");
}));

$("#btn-a-feedback").addEventListener("click", withBusy($("#btn-a-feedback"), async () => {
  const a = state.currentArticle;
  if (!a) throw new Error("还没有文章");
  const metrics = {};
  const reads = $("#a-reads").value.trim();
  const likes = $("#a-likes").value.trim();
  if (reads) metrics.reads = Number(reads);
  if (likes) metrics.likes = Number(likes);
  const res = await api(`/api/articles/${a.id}/feedback`, {
    method: "POST",
    body: { rating: $("#a-rating").value, abandoned: $("#a-abandoned").value === "1", metrics },
  });
  state.currentArticle = { ...state.currentArticle, ...res.article };
  state.articles = (await api("/api/articles")).articles;
  renderArticles();
  toast("评价已保存，会进入记忆", "ok");
}));

$("#btn-a-sync").addEventListener("click", withBusy($("#btn-a-sync"), async () => {
  const res = await api("/api/metrics/fetch", { method: "POST", body: {} });
  toast(res.message || (res.ok ? "已同步" : "未同步"), res.ok ? "ok" : "error");
}));

/* ---------------- 文章库 ---------------- */
let desktopSyncTimer = null, desktopSyncRevision = "";
function updateDesktopSyncLine(status) {
  const line = $("#desktop-sync-status");
  if (!line) return;
  if (!status.synced_at) { line.textContent = "尚未收到手机同步。在手机上打开文章库会自动同步。"; return; }
  const when = new Date(status.synced_at);
  const label = Number.isFinite(when.getTime()) ? when.toLocaleString("zh-CN", { hour12: false }).slice(5) : status.synced_at;
  line.textContent = `上次收到手机同步：${label}（${WorkbenchSync.summaryText(status.summary)}）`;
}
async function syncDesktopArticles(announce = false, force = false) {
  if (STATIC_MODE) return;
  let status;
  try { status = await api("/api/sync/status"); } catch { return; }
  updateDesktopSyncLine(status);
  const revision = String(status.revision || 0);
  if (!force && revision === desktopSyncRevision) return;
  const changed = Boolean(desktopSyncRevision) && revision !== desktopSyncRevision;
  desktopSyncRevision = revision;
  try {
    state.articles = (await api("/api/articles")).articles;
    renderArticles();
    if (announce && changed) toast("已收到手机同步的内容，可在文章库直接发送", "ok");
  } catch (error) { if (announce) toast(error.message, "error"); }
}
function startDesktopSyncWatch() {
  stopDesktopSyncWatch();
  desktopSyncTimer = setInterval(() => { if (!document.hidden) syncDesktopArticles(true); }, 8000);
}
function stopDesktopSyncWatch() {
  if (desktopSyncTimer) clearInterval(desktopSyncTimer);
  desktopSyncTimer = null;
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !STATIC_MODE && !$("#sub-articles").classList.contains("hidden")) syncDesktopArticles(true);
});
$("#btn-desktop-sync-refresh").addEventListener("click", withBusy($("#btn-desktop-sync-refresh"), async () => {
  if (STATIC_MODE) return;
  await syncDesktopArticles(false, true);
  toast("文章库已刷新", "ok");
}));
$("#btn-sync-now").addEventListener("click", withBusy($("#btn-sync-now"), async () => {
  if (!STATIC_MODE) return;
  await WorkbenchSync.sync();
}));
window.addEventListener("workbench:synced", async () => {
  if (!STATIC_MODE) return;
  try {
    const data = await WorkbenchStore.read();
    state.articles = data.articles || [];
    state.notes = data.notes || [];
    state.tags = WorkbenchStore.tags(state.notes);
    state.dialogues = data.dialogues || state.dialogues;
    state.voice = data.voice || state.voice;
    renderNotes();
    renderArticles();
    renderMaterialPicker();
    if (!state.currentDialogue) renderHome();
    syncPickers();
  } catch (error) { toast(error.message, "error"); }
});

function renderArticles() {
  const box = $("#articles-list");
  const mc = $("#me-articles-count");
  if (mc) mc.textContent = state.articles.length ? `${state.articles.length} 篇` : "";
  const connected = !STATIC_MODE || WorkbenchCloud.connected;
  const help = $("#articles-push-help");
  if (help) help.textContent = !connected
    ? "此浏览器尚未连接公众号。点「连接公众号」，连接成功后即可发送；文章会保留在这里。"
    : STATIC_MODE
      ? "「存入草稿箱」只存草稿；「一键发送」会群发给全部粉丝，需确认并保持电脑和连接窗口开启。"
      : "「存入草稿箱」只存草稿；「一键发送」会群发给全部粉丝，提交前需要确认。";
  $("#btn-articles-connect").classList.toggle("hidden", connected);
  $("#btn-articles-reconnect").classList.toggle("hidden", !STATIC_MODE || !connected);
  if (STATIC_MODE) WorkbenchCloud.render();
  if (STATIC_MODE && window.WorkbenchSync) WorkbenchSync.render();
  if (!state.articles.length) {
    box.innerHTML = '<div class="empty">还没有文章。去「写作台」生成一篇吧。</div>';
    return;
  }
  const statusMap = { local: ["本地草稿", "unused"], pushed_draft: ["已入草稿箱", "used"], mass_submitted: ["群发已提交", "used"], published: ["已发布", "used"] };
  box.innerHTML = state.articles.map((a) => {
    const [label, cls] = statusMap[a.status] || [a.status || "本地草稿", "unused"];
    return `<div class="article-card">
      <div class="article-main">
        <div class="article-title">${esc(a.title || "未命名")}</div>
        <div class="muted small">${esc(a.created)} · ${esc(a.model_name || "")} <span class="badge ${cls}">${esc(label)}</span>${a.origin === "phone" ? ' <span class="badge unused">来自手机</span>' : ""}</div>
        <div class="muted small">${esc(a.digest || "")}</div>
      </div>
      <div class="row">
        <button class="ghost small btn-open-article" data-id="${esc(a.id)}">打开</button>
        <button class="ghost small btn-push-article" data-id="${esc(a.id)}" data-mode="draft">存入草稿箱</button>
        <button class="primary small btn-push-article" data-id="${esc(a.id)}" data-mode="mass">一键发送</button>
        <button class="danger small btn-del-article" data-id="${esc(a.id)}">删除</button>
      </div>
    </div>`;
  }).join("");
}

async function pushArticleFromLibrary(id, mode) {
  if (STATIC_MODE && !WorkbenchCloud.connected) { showWechatConnection(true); return; }
  const item = state.articles.find((x) => x.id === id);
  if (!item) throw new Error("文章不存在，请刷新后重试");
  return withArticleLock(async () => {
    if (state.currentArticle?.id === id) await saveArticle(true);
    await saveEditor();
    const latest = state.articles.find((x) => x.id === id) || item;
    if (mode === "mass") {
      if (Array.from(latest.title || "").length > 32) throw new Error("请先打开文章，把公众号标题缩短至 32 个字以内");
      if (!confirm(`确认将《${latest.title || "这篇文章"}》一键群发给全部粉丝？\n这会占用公众号群发次数；若开启群发保护，微信仍会要求管理员确认。`)) return;
    }
    const res = await api(`/api/articles/${id}/push`, { method: "POST", body: { mode, confirm_mass: mode === "mass" } });
    state.articles = (await api("/api/articles")).articles;
    if (state.currentArticle?.id === id) {
      const pushed = res.article || state.articles.find((x) => x.id === id) || {};
      state.currentArticle = { ...state.currentArticle, status: pushed.status || res.status || state.currentArticle.status, wechat: pushed.wechat || res };
      $("#a-status").textContent = STATUS_TEXT[state.currentArticle.status] || state.currentArticle.status || "";
      $("#btn-mass-status").classList.toggle("hidden", !state.currentArticle.wechat?.msg_id);
    }
    renderArticles();
    toast(res.message || (mode === "mass" ? "群发任务已提交微信" : "已送入公众号草稿箱"), "ok");
  });
}

$("#articles-list").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const id = b.dataset.id;
  if (b.classList.contains("btn-open-article")) {
    try {
      await withArticleLock(async () => {
      if (state.currentArticle) await saveArticle(true);
      const res = await api(`/api/articles/${id}`);
      const a = res.article;
      setCurrentArticle(a);
      if (a.template_id && [...$("#w-template").options].some((o) => o.value === a.template_id)) $("#w-template").value = a.template_id;
      if (a.model_id && [...$("#w-model").options].some((o) => o.value === a.model_id)) $("#w-model").value = a.model_id;
      state.selectedMaterialIds = new Set(a.material_ids || []);
      scheduleEditorSave();
      renderMaterialPicker();
      switchTab("write");
      });
    } catch (err) { toast(err.message, "error"); }
  } else if (b.classList.contains("btn-push-article")) {
    const mode = b.dataset.mode === "mass" ? "mass" : "draft";
    await withBusy(b, () => pushArticleFromLibrary(id, mode))();
  } else if (b.classList.contains("btn-del-article")) {
    const item = (state.articles || []).find((x) => x.id === id);
    if (!confirm(`确定删除《${item ? item.title : "这篇文章"}》？\n本地的正文、封面、预览文件都会一起删掉，不可恢复。`)) return;
    if (b.disabled) return;
    b.disabled = true;
    b.textContent = "删除中…";
    try {
      const res = await api(`/api/articles/${id}`, { method: "DELETE" });
      state.articles = res.articles || [];
      if (state.currentArticle && state.currentArticle.id === id) {
        state.currentArticle = null;
        state.pendingProposal = null;
        state.articleView = "edit";
        $("#a-empty").classList.remove("hidden");
        $("#a-editor").classList.add("hidden");
        $("#a-status").textContent = "";
      }
      scheduleEditorSave();
      renderArticles();
      toast("已删除", "ok");
    } catch (err) {
      toast(err.message, "error");
      b.disabled = false;
      b.textContent = "删除";
    }
  }
});

/* ---------------- 设置 ---------------- */
function renderSettings() {
  WorkbenchCloud.render();
  renderVoice();
  const tc = $("#tpl-count");
  if (tc) tc.textContent = state.templates.length;

  const mbox = $("#models-list");
  if (!state.models.length) {
    mbox.innerHTML = '<div class="empty">还没有模型配置，点上方「+ 新增模型」。</div>';
  } else {
    mbox.innerHTML = state.models.map((m, i) => `<div class="model-card" data-idx="${i}">
      <div class="grid2">
        <div><label>名称（显示用）</label><input class="m-name" value="${esc(m.name)}"></div>
        <div><label>模型名（接口的 model 字段）</label><input class="m-model" value="${esc(m.model)}"></div>
      </div>
      <label>Base URL（到 /v1 为止，例如 https://api.deepseek.com/v1）</label>
      <input class="m-base" value="${esc(m.base_url)}">
      <label>API Key</label>
      <input class="m-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="模型 API Key" value="${esc(m.api_key)}">
      <label>接口类型</label><select class="m-protocol"><option value="chat_completions" ${m.api_type !== "responses" ? "selected" : ""}>Chat Completions</option><option value="responses" ${m.api_type === "responses" ? "selected" : ""}>Responses API</option></select>
      <div class="row" style="margin-top:8px">
        <button class="ghost small btn-test-model" data-idx="${i}">测试连接</button>
        <button class="danger small btn-del-model" data-idx="${i}">删除</button>
      </div>
    </div>`).join("");
  }

  const tbox = $("#templates-list");
  if (!state.templates.length) {
    tbox.innerHTML = '<div class="empty">还没有栏目模板。</div>';
  } else {
    tbox.innerHTML = state.templates.map((t, i) => `<div class="template-card" data-idx="${i}">
      <div class="grid2">
        <div><label>栏目名称</label><input class="t-name" value="${esc(t.name)}"></div>
        <div><label>默认字数</label><input class="t-words" type="number" value="${esc(t.default_words || 1800)}"></div>
      </div>
      <label>一句话说明</label><input class="t-desc" value="${esc(t.description || "")}">
      <label>写作指令（会放进提示词）</label>
      <textarea class="t-prompt" rows="3">${esc(t.prompt || "")}</textarea>
      <div class="row" style="margin-top:8px">
        <button class="danger small btn-del-template" data-idx="${i}">删除</button>
      </div>
    </div>`).join("");
  }
  renderTypeset();
  renderAutopilot();
  syncPickers();
}

/* 排版风格 & 自动发文 */
function renderTypeset() {
  const t = state.typeset || {};
  const el = $("#ts-current");
  if (el) el.textContent = `当前排版：${t.name || "极简"} —— ${t.description || ""}`;
}

function fillSelect(sel, items, value) {
  sel.innerHTML = items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join("");
  if (items.some((it) => it.value === value)) sel.value = value;
}

function renderAutopilot() {
  const c = state.autopilot || {};
  const tplSel = $("#ap-template");
  if (!tplSel) return;
  fillSelect(tplSel, state.templates.map((t) => ({ value: t.id, label: t.name })), c.template_id);
  fillSelect($("#ap-model"), state.models.map((m) => ({ value: m.id, label: m.name || m.model })), c.model_id);
  $("#ap-enabled").checked = !!c.enabled;
  $("#ap-time").value = c.time || "07:30";
  $("#ap-notes").value = c.use_notes === false ? "0" : "1";
  renderAutopilotStatus();
}

function renderAutopilotStatus() {
  const c = state.autopilot || {};
  const el = $("#ap-status");
  if (!el) return;
  if (STATIC_MODE) { el.textContent = "定时发文需要持续运行的 Python 服务。静态版不会在浏览器关闭后执行任务。"; return; }
  let txt = "";
  if (c.last_run) txt = `上次运行：${c.last_run}　${c.last_status || ""}`;
  if (c.enabled) txt += `${txt ? "；" : ""}已开启：每天 ${c.time} 自动发文`;
  el.textContent = txt || "未开启定时。开启后到点自动抓热点、按风格写稿并存入草稿箱（工作台需保持运行）。";
}

$("#btn-ap-save").addEventListener("click", withBusy($("#btn-ap-save"), async () => {
  const body = {
    enabled: $("#ap-enabled").checked,
    time: $("#ap-time").value || "07:30",
    template_id: $("#ap-template").value,
    model_id: $("#ap-model").value,
    use_notes: $("#ap-notes").value === "1",
  };
  const res = await api("/api/autopilot", { method: "PUT", body });
  state.autopilot = res.config;
  renderAutopilotStatus();
  toast(body.enabled ? `已开启：每天 ${body.time} 自动发文（需保持工作台运行）` : "已保存（定时未开启）", "ok");
}));

$("#btn-ap-run").addEventListener("click", withBusy($("#btn-ap-run"), async () => {
  toast("开始自动写稿并存入草稿箱，约需 30~60 秒…", "info");
  try {
    const res = await api("/api/autopilot/run", { method: "POST", body: {} });
    if (res.config) state.autopilot = res.config;
    if (res.articles) state.articles = res.articles;
    if (res.notes) state.notes = res.notes;
    if (res.tags) state.tags = res.tags;
    renderArticles();
    renderNotes();
    renderMaterialPicker();
    renderAutopilotStatus();
    toast(res.message || "完成", "ok");
  } catch (err) {
    try {
      state.autopilot = (await api("/api/autopilot")).config;
      renderAutopilotStatus();
    } catch (e2) { /* ignore */ }
    throw err;
  }
}));

$("#btn-ts-ai").addEventListener("click", withBusy($("#btn-ts-ai"), async () => {
  const instruction = $("#ts-instruction").value.trim();
  if (!instruction) throw new Error("先说说你想要什么风格");
  const res = await api("/api/typeset/ai", { method: "POST", body: { instruction, model_id: $("#w-model").value } });
  state.typeset = res.typeset;
  $("#ts-instruction").value = "";
  renderTypeset();
  toast(res.message || "排版风格已更新", "ok");
}));

$("#btn-ts-reset").addEventListener("click", withBusy($("#btn-ts-reset"), async () => {
  const res = await api("/api/typeset/reset", { method: "POST", body: {} });
  state.typeset = res.typeset;
  renderTypeset();
  toast(res.message || "已恢复默认", "ok");
}));

function collectModels() {
  return $$("#models-list .model-card").map((c) => ({
    id: (state.models[Number(c.dataset.idx)] || {}).id || "",
    name: c.querySelector(".m-name").value.trim(),
    model: c.querySelector(".m-model").value.trim(),
    base_url: c.querySelector(".m-base").value.trim(),
    api_key: c.querySelector(".m-key").value.trim(),
    api_type: c.querySelector(".m-protocol").value,
  }));
}

function collectTemplates() {
  return $$("#templates-list .template-card").map((c) => ({
    id: (state.templates[Number(c.dataset.idx)] || {}).id || "",
    name: c.querySelector(".t-name").value.trim(),
    description: c.querySelector(".t-desc").value.trim(),
    prompt: c.querySelector(".t-prompt").value.trim(),
    default_words: parseInt(c.querySelector(".t-words").value, 10) || 1800,
  }));
}

$("#btn-add-model").addEventListener("click", () => {
  state.models = collectModels();
  state.models.push({ id: "", name: "", base_url: "https://api.deepseek.com/v1", api_key: "", model: "" });
  renderSettings();
});

$("#btn-add-template").addEventListener("click", () => {
  state.templates = collectTemplates();
  state.templates.push({ id: "", name: "", description: "", prompt: "", default_words: 1800 });
  renderSettings();
});

$("#btn-save-models").addEventListener("click", withBusy($("#btn-save-models"), async () => {
  const res = await api("/api/models", { method: "PUT", body: { models: collectModels() } });
  state.models = res.models;
  renderSettings();
  renderModelSelect();
  toast("模型配置已保存", "ok");
}));

/* 写作沉淀 */
function renderVoice() {
  const sel = $("#v-layer");
  const box = $("#v-content");
  if (!sel || !box) return;
  sel.innerHTML = VOICE_LAYERS.map(([k, label]) => `<option value="${k}">${label}</option>`).join("");
  if (!VOICE_LAYERS.some(([k]) => k === state.voiceLayer)) state.voiceLayer = "style";
  sel.value = state.voiceLayer;
  box.value = state.voiceDrafts[state.voiceLayer] ?? state.voice[state.voiceLayer] ?? "";
}

$("#v-layer").addEventListener("change", () => {
  state.voiceLayer = $("#v-layer").value;
  $("#v-content").value = state.voiceDrafts[state.voiceLayer] ?? state.voice[state.voiceLayer] ?? "";
});
$("#v-content").addEventListener("input", () => { state.voiceDrafts[state.voiceLayer] = $("#v-content").value; });

$("#btn-v-save").addEventListener("click", withBusy($("#btn-v-save"), async () => {
  const layer = state.voiceLayer;
  const content = $("#v-content").value;
  await api(`/api/voice/${layer}`, { method: "PUT", body: { content } });
  state.voice = state.voice || {};
  state.voice[layer] = content;
  delete state.voiceDrafts[layer];
  scheduleEditorSave();
  toast("已保存", "ok");
}));

$("#btn-v-learn").addEventListener("click", withBusy($("#btn-v-learn"), async () => {
  const res = await api("/api/voice/learn", { method: "POST", body: { model_id: $("#w-model").value } });
  state.voice = res.voice || state.voice;
  state.voiceDrafts = {};
  state.voiceLayer = "style";
  renderVoice();
  toast(res.message || "已沉淀", "ok");
}));

$("#btn-save-templates").addEventListener("click", withBusy($("#btn-save-templates"), async () => {
  const res = await api("/api/templates", { method: "PUT", body: { templates: collectTemplates() } });
  state.templates = res.templates;
  renderSettings();
  renderTemplateSelect();
  toast("栏目模板已保存", "ok");
}));

$("#models-list").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const idx = Number(b.dataset.idx);
  try {
    if (b.classList.contains("btn-del-model")) {
      if (!confirm("删除这个模型配置？")) return;
      state.models = collectModels();
      state.models.splice(idx, 1);
      const res = await api("/api/models", { method: "PUT", body: { models: state.models } });
      state.models = res.models;
      renderSettings();
      renderModelSelect();
      toast("已删除", "ok");
    } else if (b.classList.contains("btn-test-model")) {
      const card = b.closest(".model-card");
      const payload = {
        base_url: card.querySelector(".m-base").value.trim(),
        api_key: card.querySelector(".m-key").value.trim(),
        model: card.querySelector(".m-model").value.trim(),
        api_type: card.querySelector(".m-protocol").value,
      };
      if (!payload.base_url || !payload.model) { toast("请先填 Base URL 和模型名", "error"); return; }
      if (b.disabled) return;
      b.disabled = true;
      const old = b.textContent;
      b.textContent = "测试中…";
      try {
        const res = await api("/api/models/test", { method: "POST", body: payload });
        toast(res.message, res.ok ? "ok" : "error");
      } catch (err) {
        toast(err.message, "error");
      }
      b.disabled = false;
      b.textContent = old;
    }
  } catch (err) {
    toast(err.message, "error");
  }
});

$("#templates-list").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.classList.contains("btn-del-template")) {
    if (!confirm("删除这个栏目模板？")) return;
    state.templates = collectTemplates();
    state.templates.splice(Number(b.dataset.idx), 1);
    renderSettings();
  }
});

/* ---------------- 自定义移动端选择器（替代原生 select / time 弹窗） ---------------- */
let pickerMask = null;

function ensurePickerDom() {
  if (pickerMask) return;
  pickerMask = document.createElement("div");
  pickerMask.className = "pk-mask hidden";
  pickerMask.innerHTML = '<div class="pk-sheet" id="pk-sheet"></div>';
  document.body.appendChild(pickerMask);
  pickerMask.addEventListener("click", (e) => {
    if (e.target === pickerMask) closePicker();
  });
}

function closePicker() {
  if (!pickerMask) return;
  pickerMask.classList.add("hidden");
  const sheet = $("#pk-sheet");
  if (sheet) sheet.innerHTML = "";
}

function openOptionPicker(select) {
  ensurePickerDom();
  const sheet = $("#pk-sheet");
  const opts = [...select.options].map((o, i) => ({ i, value: o.value, label: o.textContent }));
  const cur = select.value;
  sheet.innerHTML = `<div class="pk-head"><span>请选择</span><button type="button" class="pk-close">取消</button></div>
    <div class="pk-options">${opts
      .map(
        (o) =>
          `<button type="button" class="pk-opt ${o.value === cur ? "active" : ""}" data-idx="${o.i}">${esc(o.label)}${
            o.value === cur ? '<span class="pk-check">✓</span>' : ""
          }</button>`
      )
      .join("")}</div>`;
  pickerMask.classList.remove("hidden");
  sheet.querySelector(".pk-close").addEventListener("click", closePicker);
  sheet.querySelectorAll(".pk-opt").forEach((btn) =>
    btn.addEventListener("click", () => {
      const o = opts[Number(btn.dataset.idx)];
      if (!o) return;
      select.value = o.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      closePicker();
      syncPickers();
    })
  );
}

function openTimePicker(input) {
  ensurePickerDom();
  const sheet = $("#pk-sheet");
  const cur = (input.value || "07:30").split(":");
  let hh = cur[0] || "07";
  let mm = cur[1] || "30";
  const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
  const mins = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
  sheet.innerHTML = `<div class="pk-head"><span>选择时间</span><button type="button" class="pk-close">取消</button></div>
    <div class="pk-time-cols">
      <div class="pk-time-col" id="pk-hours">${hours
        .map((h) => `<button type="button" class="pk-time-opt ${h === hh ? "active" : ""}" data-v="${h}">${h} 时</button>`)
        .join("")}</div>
      <div class="pk-time-col" id="pk-mins">${mins
        .map((m) => `<button type="button" class="pk-time-opt ${m === mm ? "active" : ""}" data-v="${m}">${m} 分</button>`)
        .join("")}</div>
    </div>
    <div class="row" style="padding:10px 14px 14px">
      <button type="button" class="ghost pk-close" style="flex:1">取消</button>
      <button type="button" class="primary" id="pk-time-ok" style="flex:1">确定</button>
    </div>`;
  pickerMask.classList.remove("hidden");
  const hCol = $("#pk-hours");
  const mCol = $("#pk-mins");
  const mark = (col, val) => col.querySelectorAll(".pk-time-opt").forEach((b) => b.classList.toggle("active", b.dataset.v === val));
  const scrollActive = (col) => {
    const a = col.querySelector(".active");
    if (a) a.scrollIntoView({ block: "center" });
  };
  setTimeout(() => { scrollActive(hCol); scrollActive(mCol); }, 30);
  hCol.addEventListener("click", (e) => {
    const b = e.target.closest(".pk-time-opt");
    if (!b) return;
    hh = b.dataset.v;
    mark(hCol, hh);
  });
  mCol.addEventListener("click", (e) => {
    const b = e.target.closest(".pk-time-opt");
    if (!b) return;
    mm = b.dataset.v;
    mark(mCol, mm);
  });
  sheet.querySelectorAll(".pk-close").forEach((b) => b.addEventListener("click", closePicker));
  $("#pk-time-ok").addEventListener("click", () => {
    input.value = `${hh}:${mm}`;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    closePicker();
    syncPickers();
  });
}

function enhanceSelects() {
  document.querySelectorAll("select").forEach((sel) => {
    if (sel.dataset.enhanced) return;
    sel.dataset.enhanced = "1";
    sel.classList.add("native-hidden");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pk-btn";
    btn.dataset.for = sel.id;
    sel.insertAdjacentElement("afterend", btn);
    btn.addEventListener("click", () => openOptionPicker(sel));
    sel.addEventListener("change", syncPickers);
  });
}

function enhanceTimeInputs() {
  document.querySelectorAll('input[type="time"]').forEach((inp) => {
    if (inp.dataset.enhanced) return;
    inp.dataset.enhanced = "1";
    inp.classList.add("native-hidden");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pk-btn";
    btn.dataset.for = inp.id;
    inp.insertAdjacentElement("afterend", btn);
    btn.addEventListener("click", () => openTimePicker(inp));
    inp.addEventListener("change", syncPickers);
  });
}

function syncPickers() {
  document.querySelectorAll(".pk-btn").forEach((btn) => {
    const el = document.getElementById(btn.dataset.for);
    if (!el) return;
    btn.disabled = el.disabled;
    let text = "";
    if (el.tagName === "SELECT") {
      const o = el.options[el.selectedIndex];
      text = o ? o.textContent : "请选择";
    } else {
      text = el.value || "07:30";
    }
    if (btn.dataset.text === text) return;
    btn.dataset.text = text;
    btn.innerHTML = `<span class="pk-label">${esc(text)}</span><span class="pk-arrow"></span>`;
  });
}

/* ---------------- 本地草稿、备份和移动端 ---------------- */
const EDITOR_FIELDS = ["w-topic", "w-extra", "w-outline", "a-title", "a-body", "a-digest", "iv-topic", "note-content", "note-tags", "qn-content", "qn-tags", "a-instruction", "cr-text", "v-content", "w-model", "w-template"];
let editorTimer, initialized = false, initRunning = false, editorWrites = Promise.resolve();
let editorRevision = 0, savedRevision = 0;
function editorData() {
  const data = Object.fromEntries(EDITOR_FIELDS.map(id => [id, document.getElementById(id).value]));
  if (state.articleView === "sections") data["a-body"] = sectionsToBody();
  data.articleId = state.currentArticle?.id || "";
  data.materialIds = [...state.selectedMaterialIds];
  data.voiceLayer = state.voiceLayer;
  data.voiceDrafts = { ...state.voiceDrafts };
  return data;
}
function saveEditor() {
  if (!STATIC_MODE || !initialized) return Promise.resolve();
  clearTimeout(editorTimer);
  const draft = editorData(), revision = editorRevision;
  editorWrites = editorWrites.catch(() => {}).then(() => WorkbenchStore.change(data => { data.editor = draft; })).then(() => { savedRevision = revision; });
  return editorWrites;
}
function scheduleEditorSave() {
  if (!STATIC_MODE || !initialized) return;
  editorRevision++;
  clearTimeout(editorTimer);
  editorTimer = setTimeout(() => saveEditor().catch(error => toast(error.message, "error")), 300);
}
document.addEventListener("input", event => {
  if (EDITOR_FIELDS.includes(event.target.id) || event.target.matches(".sec-text")) scheduleEditorSave();
});
document.addEventListener("change", scheduleEditorSave);
document.addEventListener("click", event => {
  if (event.target.closest(".btn-open-article, .chip-btn, #qn-save, #btn-save-note, #btn-adopt, #btn-del-article")) setTimeout(scheduleEditorSave, 0);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveEditor().catch(error => toast(error.message, "error"));
});
window.addEventListener("pagehide", () => { saveEditor().catch(() => {}); });
window.addEventListener("beforeunload", event => {
  if (STATIC_MODE && initialized && (editorRevision > savedRevision || WorkbenchLocal.busy || WorkbenchCloud.busy)) { event.preventDefault(); event.returnValue = ""; }
});
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
for (const format of ["md", "html"]) $("#btn-export-" + format).addEventListener("click", withBusy($("#btn-export-" + format), async () => {
  if (!state.currentArticle) throw new Error("先写一篇文章");
  const article = { ...state.currentArticle, ...collectArticleFields() };
  const name = article.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 80) || "文章";
  download(`${name}.${format}`, format === "md" ? `# ${article.title}\n\n${article.body}\n` : WorkbenchRenderer.preview(article, state.typeset, $("#account-name").textContent), format === "md" ? "text/markdown;charset=utf-8" : "text/html;charset=utf-8");
}));
$("#btn-backup-export").addEventListener("click", withBusy($("#btn-backup-export"), async () => {
  const backup = await WorkbenchStore.backup($("#backup-keys").checked);
  // 即使设备存储已满，也能导出现有内容和当前尚未写入数据库的文字。
  backup.data.editor = editorData();
  download(`内容工作台-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2), "application/json");
  $("#backup-status").textContent = "备份已生成，请确认文件已保存到设备。";
}));
$("#btn-backup-import").addEventListener("click", () => $("#backup-file").click());
$("#backup-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 50 * 1024 * 1024) throw new Error("备份文件超过 50MB");
    const backup = JSON.parse(await file.text());
    WorkbenchStore.validateBackup(backup);
    if (WorkbenchLocal.busy || WorkbenchCloud.busy) throw new Error("请等待当前请求完成后再导入备份");
    if (!confirm("导入将替换此浏览器中的素材、文章、对话和设置。请先导出当前备份。确定继续？")) return;
    clearTimeout(editorTimer);
    await editorWrites.catch(() => {});
    await WorkbenchStore.restore(backup);
    initialized = false;
    await init();
    closeMe();
    toast("备份已恢复", "ok");
  } catch (error) { toast(error.message || "备份文件格式有误", "error"); }
  finally { event.target.value = ""; }
});
$("#btn-storage-persist").addEventListener("click", withBusy($("#btn-storage-persist"), async () => {
  const granted = await navigator.storage?.persist?.();
  $("#backup-status").textContent = granted ? "已获得持久存储权限，仍建议定期导出备份。" : "浏览器暂未授予持久存储权限，请定期导出备份。";
}));
function networkStatus() {
  const offline = !navigator.onLine;
  $("#connection-status").classList.toggle("hidden", !offline);
  $("#connection-status").textContent = STATIC_MODE ? "当前离线 · 可以继续记录、编辑和备份，AI 需要联网" : "网络已断开 · 请联网后保存到工作台";
}
window.addEventListener("online", networkStatus);
window.addEventListener("offline", networkStatus);
function mobileViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale > 1.05) return;
  const bottom = Math.max(0, innerHeight - viewport.height - viewport.offsetTop);
  document.documentElement.style.setProperty("--keyboard-bottom", `${bottom}px`);
  document.documentElement.style.setProperty("--visible-height", `${viewport.height}px`);
  const editing = document.activeElement?.matches("input, textarea");
  document.body.classList.toggle("keyboard-open", !!editing && (bottom > 120 || (screen.height - viewport.height > 240 && matchMedia("(pointer: coarse)").matches)));
}
window.visualViewport?.addEventListener("resize", mobileViewport);
window.visualViewport?.addEventListener("scroll", mobileViewport);
document.addEventListener("focusin", mobileViewport);
document.addEventListener("focusout", () => requestAnimationFrame(mobileViewport));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") { closePicker(); closeNoteModal(); closeCritiqueModal(); }
});
function setupMode() {
  $("#backup-menu").classList.toggle("hidden", !STATIC_MODE);
  $("#phone-sync-card").classList.toggle("hidden", !STATIC_MODE);
  $("#desktop-sync-card").classList.toggle("hidden", STATIC_MODE);
  $("#storage-mode").textContent = STATIC_MODE ? "内容保存在此浏览器 · 请定期备份" : "内容工作台 · Python 服务";
  for (const id of ["static-model-help", "static-publish-help"]) $("#" + id).classList.toggle("hidden", !STATIC_MODE);
  if (STATIC_MODE) {
    for (const id of ["btn-a-sync", "btn-hot", "btn-ap-run", "btn-ap-save", "ap-enabled", "ap-time", "ap-template", "ap-model", "ap-notes"]) $("#" + id).disabled = true;
    $("#hot-help").textContent = "填写选题，或把新闻原文保存为素材";
    $("#ap-status").textContent = "定时发文需要持续运行的 Python 服务。静态版不会在浏览器关闭后执行任务。";
    $("#a-empty").textContent = "先生成或填写大纲，再写成稿。也可以点击「手动写一篇」直接开始。";
    if (!$("#btn-manual-article")) {
      const button = document.createElement("button"); button.id = "btn-manual-article"; button.className = "ghost"; button.textContent = "＋ 手动写一篇";
      $("#a-empty").before(button);
      button.addEventListener("click", withBusy(button, () => withArticleLock(async () => {
        if (state.currentArticle) await saveArticle(true);
        const article = { id: WorkbenchStore.id(), created: WorkbenchStore.now(), updated: new Date().toISOString(), status: "local", title: $("#w-topic").value.trim() || "未命名文章", body: "从这里开始写。", digest: "", titles: [], chat: [] };
        await WorkbenchStore.change(data => { data.articles.unshift(article); });
        state.articles.unshift(article); setCurrentArticle(article); renderArticles(); scheduleEditorSave();
      })));
    }
  }
  networkStatus(); mobileViewport();
}

/* ---------------- 初始化 ---------------- */
async function init() {
  if (initRunning) return;
  initRunning = true;
  initialized = false;
  $("#workspace").inert = true;
  $(".tabbar").inert = true;
  $("#startup-status").classList.remove("hidden");
  $("#startup-status span").textContent = "正在打开工作台…";
  $("#btn-retry-init").classList.add("hidden");
  enhanceSelects();
  enhanceTimeInputs();
  syncPickers();
  try {
    if (STATIC_MODE) await WorkbenchCloud.init();
    const data = await api("/api/bootstrap");
    state.currentArticle = null;
    state.currentDialogue = null;
    state.pendingProposal = null;
    state.articleView = "edit";
    state.voiceLayer = "ideal";
    state.editingNoteId = null;
    state.voiceDrafts = {};
    state.selectedMaterialIds = new Set();
    for (const id of EDITOR_FIELDS) if (document.getElementById(id).tagName !== "SELECT") document.getElementById(id).value = "";
    $("#a-editor").classList.add("hidden");
    $("#a-empty").classList.remove("hidden");
    state.notes = data.notes;
    state.tags = data.tags;
    state.models = data.models;
    state.style = data.style;
    state.templates = data.templates;
    state.articles = data.articles;
    state.typeset = data.typeset || {};
    state.autopilot = data.autopilot || {};
    state.voice = data.voice || {};
    state.dialogues = data.dialogues || [];
    $("#account-name").textContent = data.account || "内容工作台";
    document.title = `${data.account || "内容工作台"} · 内容工作台`;
    renderNotes();
    renderModelSelect();
    renderTemplateSelect();
    renderMaterialPicker();
    renderArticles();
    renderSettings();
    if (STATIC_MODE && data.editor) {
      const article = state.articles.find(a => a.id === data.editor.articleId);
      if (article) setCurrentArticle(article);
      for (const id of EDITOR_FIELDS) if (typeof data.editor[id] === "string") document.getElementById(id).value = data.editor[id];
      state.voiceLayer = data.editor.voiceLayer || "ideal";
      state.voiceDrafts = data.editor.voiceDrafts || {};
      $("#v-layer").value = state.voiceLayer;
      state.selectedMaterialIds = new Set((data.editor.materialIds || []).filter(id => state.notes.some(n => n.id === id)));
      renderMaterialPicker();
    }
    renderHome();
    syncPickers();
    const openDlg = (state.dialogues || []).find((x) => x.status === "open");
    if (openDlg) {
      try {
        const full = await api(`/api/interview/${openDlg.id}`);
        state.currentDialogue = full.dialogue;
        renderHome();
      } catch (e) { /* ignore */ }
    }
    setupMode();
    syncPickers();
    initialized = true;
    editorRevision = savedRevision = 0;
    $("#workspace").inert = false;
    $(".tabbar").inert = false;
    $("#startup-status").classList.add("hidden");
    if (!STATIC_MODE && location.hash === "#phone") {
      history.replaceState(null, "", location.pathname + location.search);
      switchTab("me");
      openMe("models");
    }
    if (STATIC_MODE && WorkbenchCloud.hasPending && !WorkbenchCloud.autoPairing) showWechatConnection();
    if (STATIC_MODE) WorkbenchCloud.start().then(() => { if (WorkbenchCloud.connected) WorkbenchSync.auto(); });
    if (STATIC_MODE && "serviceWorker" in navigator && isSecureContext) {
      navigator.serviceWorker.register("./sw.js").then(registration => {
        const offerUpdate = () => {
          if (!registration.waiting) { $("#update-banner")?.remove(); return; }
          if (!navigator.serviceWorker.controller || $("#update-banner")) return;
          const banner = document.createElement("div"); banner.id = "update-banner"; banner.className = "update-banner";
          banner.innerHTML = '<span>工作台有新版本</span><button class="primary small">保存并更新</button>';
          banner.querySelector("button").addEventListener("click", withBusy(banner.querySelector("button"), async () => {
            if (WorkbenchLocal.busy || WorkbenchCloud.busy) throw new Error("请等待当前请求完成后再更新");
            await saveEditor();
            navigator.serviceWorker.addEventListener("controllerchange", () => { location.reload(); }, { once: true });
            registration.waiting?.postMessage("ACTIVATE_UPDATE");
          }));
          document.body.append(banner);
        };
        offerUpdate();
        registration.addEventListener("updatefound", () => registration.installing?.addEventListener("statechange", offerUpdate));
      }).catch(() => { $("#storage-mode").textContent += " · 离线缓存未启用"; });
    }
  } catch (e) {
    $("#startup-status span").textContent = "加载失败：" + e.message;
    $("#btn-retry-init").classList.remove("hidden");
    toast("加载失败: " + e.message, "error");
  } finally { initRunning = false; }
}
$("#btn-retry-init").addEventListener("click", init);
new MutationObserver(syncPickers).observe(document.querySelector("main"), { childList: true, subtree: true });
init();
