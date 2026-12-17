/* 手机与电脑双向内容同步：只交换素材、文章、对话和写作档案，不传输模型、云端连接凭据或微信密钥，不自动发送。 */
(() => {
  "use strict";
  const S = window.WorkbenchStore;
  const C = window.WorkbenchCloud;
  const META_KEY = "workbench-sync-meta";
  const MAX_TEXT = 2000000;
  const VOICE_KEYS = ["ideal", "style", "author", "reader", "principles", "samples", "banned", "feedback"];
  const LABELS = { articles: "文章", notes: "素材", dialogues: "对话" };
  const STATUS_RANK = { "": 0, local: 1, pushed_draft: 2, mass_submitted: 3, published: 4 };
  let running = null, lastAuto = 0;

  const nowIso = () => new Date().toISOString();
  const text = (value, max = MAX_TEXT) => typeof value === "string" ? value.slice(0, max) : "";
  const idOk = value => typeof value === "string" && /^[0-9A-Za-z_-]{1,80}$/.test(value);
  const statusOk = value => ["local", "pushed_draft", "mass_submitted", "published"].includes(value) ? value : "local";
  function meta() { try { return JSON.parse(localStorage.getItem(META_KEY) || "{}") || {}; } catch { return {}; } }
  function saveMeta(value) { try { localStorage.setItem(META_KEY, JSON.stringify(value)); } catch { /* 仅影响状态显示 */ } }
  function stamp(item) {
    if (!item || typeof item !== "object") return 0;
    for (const key of ["updated", "created"]) {
      let value = typeof item[key] === "string" ? item[key].trim() : "";
      if (!value) continue;
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) value = value.replace(" ", "T") + ":00Z";
      else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) value = value.replace(" ", "T") + "Z";
      const time = Date.parse(value);
      if (Number.isFinite(time)) return time;
    }
    return 0;
  }
  function cleanChat(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value.slice(-2000)) {
      if (!item || typeof item !== "object") continue;
      const content = text(item.content);
      if (!content) continue;
      const message = { role: item.role === "user" ? "user" : "assistant", content };
      if (typeof item.time === "string" && item.time) message.time = text(item.time, 40);
      if (item.has_proposal) message.has_proposal = true;
      out.push(message);
    }
    return out;
  }
  function cleanArticle(raw) {
    if (!raw || typeof raw !== "object" || !idOk(raw.id)) return null;
    const out = {
      id: raw.id, created: text(raw.created, 40), updated: text(raw.updated, 40),
      title: text(raw.title, 500), digest: text(raw.digest, 1000), body: text(raw.body),
      outline: text(raw.outline, 200000), topic: text(raw.topic, 1000), extra: text(raw.extra, 4000),
      status: statusOk(raw.status), model_id: text(raw.model_id, 120), model_name: text(raw.model_name, 200),
      template_id: text(raw.template_id, 120),
      titles: Array.isArray(raw.titles) ? raw.titles.slice(0, 20).map(t => text(t, 200)).filter(Boolean) : [],
      material_ids: Array.isArray(raw.material_ids) ? raw.material_ids.slice(0, 500).filter(idOk) : [],
      chat: cleanChat(raw.chat), rating: ["good", "ok", "bad"].includes(raw.rating) ? raw.rating : "",
      abandoned: !!raw.abandoned,
    };
    if (!out.title && !out.body) return null;
    if (raw.origin === "phone") out.origin = "phone";
    if (raw.wechat && typeof raw.wechat === "object") {
      const wechat = {};
      for (const k of ["msg_id", "media_id", "status"]) if (typeof raw.wechat[k] === "string" && raw.wechat[k]) wechat[k] = text(raw.wechat[k], 200);
      if (Object.keys(wechat).length) out.wechat = wechat;
    }
    if (raw.metrics && typeof raw.metrics === "object") {
      const metrics = {};
      for (const k of ["reads", "likes", "shares", "wow"]) if (Number.isFinite(raw.metrics[k]) && raw.metrics[k] >= 0) metrics[k] = Math.floor(raw.metrics[k]);
      if (Object.keys(metrics).length) out.metrics = metrics;
    }
    return out;
  }
  function cleanNote(raw) {
    if (!raw || typeof raw !== "object" || !idOk(raw.id)) return null;
    const content = text(raw.content).trim();
    if (!content) return null;
    const tags = [];
    for (const tag of Array.isArray(raw.tags) ? raw.tags.slice(0, 100) : []) {
      const clean = text(tag, 100).trim();
      if (clean && !tags.includes(clean)) tags.push(clean);
    }
    return { id: raw.id, created: text(raw.created, 40), updated: text(raw.updated, 40), content, tags, used: !!raw.used };
  }
  function cleanDialogue(raw) {
    if (!raw || typeof raw !== "object" || !idOk(raw.id)) return null;
    const rounds = [];
    for (const item of Array.isArray(raw.rounds) ? raw.rounds.slice(0, 2000) : []) {
      if (!item || typeof item !== "object") continue;
      rounds.push({
        kind: item.kind === "critique" ? "critique" : "chat",
        ack: text(item.ack, 4000), draft: text(item.draft, 8000), text: text(item.text, 12000),
        reply: text(item.reply, 12000), style_hint: text(item.style_hint, 1000),
        questions: (Array.isArray(item.questions) ? item.questions.slice(0, 10) : []).filter(q => q && typeof q === "object" && typeof q.question === "string").map(q => ({ angle: text(q.angle, 100), question: text(q.question, 2000) })),
        answers: (Array.isArray(item.answers) ? item.answers.slice(-10) : []).filter(a => a && typeof a === "object").map(a => ({ question: text(a.question, 2000), answer: text(a.answer, 4000), angle: text(a.angle, 100) })),
      });
    }
    return {
      id: raw.id, created: text(raw.created, 40), updated: text(raw.updated, 40), topic: text(raw.topic, 500),
      status: ["open", "finished", "closed"].includes(raw.status) ? raw.status : "open",
      summary: text(raw.summary, 20000), carry_summary: text(raw.carry_summary, 20000),
      memory_summary: text(raw.memory_summary, 20000), prev_id: text(raw.prev_id, 80), rounds,
    };
  }
  function mergeChat(older, newer) {
    const seen = new Set(), out = [];
    for (const item of [...(older || []), ...(newer || [])]) {
      const key = item.role + "\n" + item.content;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out.slice(-2000);
  }
  function mergeArticle(local, remote) {
    if (!local) return { ...remote, updated: remote.updated || nowIso() };
    const newerRemote = stamp(remote) >= stamp(local);
    const newer = newerRemote ? remote : local, older = newerRemote ? local : remote;
    const merged = { ...local };
    for (const key of ["title", "digest", "body", "outline", "topic", "extra", "model_id", "model_name", "template_id", "titles", "material_ids", "rating", "abandoned", "metrics"]) if (key in newer) merged[key] = newer[key];
    merged.created = local.created || newer.created || "";
    merged.updated = newer.updated || local.updated || "";
    const localStatus = local.status || "local", remoteStatus = remote.status || "local";
    merged.status = (STATUS_RANK[localStatus] || 1) >= (STATUS_RANK[remoteStatus] || 1) ? localStatus : remoteStatus;
    merged.chat = mergeChat(older.chat, newer.chat);
    const wechat = newer.wechat || local.wechat || remote.wechat;
    if (wechat) merged.wechat = wechat;
    return merged;
  }
  function mergeNote(local, remote) {
    if (!local) return { ...remote, updated: remote.updated || nowIso() };
    const newer = stamp(remote) >= stamp(local) ? remote : local;
    const merged = { ...local, ...newer };
    merged.created = local.created || remote.created || "";
    merged.updated = newer.updated || local.updated || "";
    merged.used = !!(local.used || remote.used);
    return merged;
  }
  function mergeDialogue(local, remote) {
    if (!local) return { ...remote, updated: remote.updated || nowIso() };
    const newerRemote = stamp(remote) >= stamp(local);
    const newer = newerRemote ? remote : local;
    const merged = { ...local, ...newer };
    const localRounds = Array.isArray(local.rounds) ? local.rounds : [];
    const remoteRounds = Array.isArray(remote.rounds) ? remote.rounds : [];
    merged.rounds = remoteRounds.length > localRounds.length ? remoteRounds : localRounds.length > remoteRounds.length ? localRounds : (newer.rounds || []);
    merged.created = local.created || newer.created || "";
    merged.updated = newer.updated || local.updated || "";
    return merged;
  }
  function mergeList(localList, remoteList, kind) {
    const list = Array.isArray(localList) ? localList.slice() : [];
    const clean = { articles: cleanArticle, notes: cleanNote, dialogues: cleanDialogue }[kind];
    const merge = { articles: mergeArticle, notes: mergeNote, dialogues: mergeDialogue }[kind];
    const counts = { added: 0, updated: 0, skipped: 0 };
    const index = new Map();
    const signatures = new Set();
    list.forEach((item, position) => {
      if (!item || !idOk(item.id)) return;
      index.set(item.id, position);
      if (kind === "notes") signatures.add(text(item.content).trim());
    });
    for (const raw of Array.isArray(remoteList) ? remoteList : []) {
      const item = clean(raw);
      if (!item) continue;
      if (index.has(item.id)) {
        const position = index.get(item.id), before = list[position], after = merge(before, item);
        if (JSON.stringify(after) !== JSON.stringify(before)) { list[position] = after; counts.updated++; }
      } else {
        if (kind === "notes" && signatures.has(item.content.trim())) { counts.skipped++; continue; }
        list.push(merge(null, item));
        index.set(item.id, list.length - 1);
        counts.added++;
        if (kind === "notes") signatures.add(item.content.trim());
      }
    }
    return { list, counts };
  }
  function applyVoice(localVoice, remoteVoice) {
    const out = { ...(localVoice || {}) };
    if (!remoteVoice || typeof remoteVoice !== "object") return out;
    for (const key of VOICE_KEYS) {
      const value = text(remoteVoice[key]);
      if (value) out[key] = value;
    }
    return out;
  }
  async function applyRemote(bundle) {
    let applied;
    await S.change(data => {
      const articles = mergeList(data.articles, bundle.articles, "articles");
      const notes = mergeList(data.notes, bundle.notes, "notes");
      const dialogues = mergeList(data.dialogues, bundle.dialogues, "dialogues");
      data.articles = articles.list;
      data.notes = notes.list;
      data.dialogues = dialogues.list;
      data.voice = applyVoice(data.voice, bundle.voice);
      applied = { articles: articles.counts, notes: notes.counts, dialogues: dialogues.counts };
    });
    return applied;
  }
  function summaryText(groups) {
    if (!groups || typeof groups !== "object") return "无新增";
    const parts = [];
    for (const kind of ["articles", "notes", "dialogues"]) {
      const counts = groups[kind] || {};
      const added = Number(counts.added) || 0, updated = Number(counts.updated) || 0;
      if (added) parts.push(`${LABELS[kind]}新增 ${added}`);
      if (updated) parts.push(`${LABELS[kind]}更新 ${updated}`);
    }
    return parts.join("、") || "无新增";
  }
  function formatTime(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return value || "";
    return date.toLocaleString("zh-CN", { hour12: false }).slice(5);
  }
  function render(options = {}) {
    const element = document.getElementById("phone-sync-status");
    if (!element) return;
    if (options.state === "syncing") { element.textContent = "正在同步…"; return; }
    if (options.state === "error") { element.textContent = "同步失败：" + (options.message || "请稍后重试"); return; }
    if (!C?.connected) { element.textContent = "尚未连接电脑；连接后可同步内容"; return; }
    const info = meta();
    if (!info.syncedAt) { element.textContent = "尚未同步；点「同步到电脑」把内容送到电脑"; return; }
    element.textContent = `上次同步 ${formatTime(info.syncedAt)} · 电脑收到：${summaryText(info.summary)} · 手机收到：${summaryText(info.applied)}`;
  }
  async function sync(options = {}) {
    const quiet = !!options.quiet;
    if (!C?.connected) { if (!quiet) throw new Error("请先连接电脑，再同步内容"); return null; }
    if (!navigator.onLine) { if (!quiet) throw new Error("当前离线，联网后再同步；本机内容不受影响"); return null; }
    if (running) return running;
    running = (async () => {
      render({ state: "syncing" });
      const data = await S.read();
      const info = meta();
      const payload = {
        format: "content-workbench-sync", version: 1, device: "phone", sentAt: nowIso(),
        account: text(data.account, 100),
        articles: data.articles || [], notes: data.notes || [], dialogues: data.dialogues || [],
        voice: data.voice || {}, voiceBase: info.voiceBase && typeof info.voiceBase === "object" ? info.voiceBase : {},
      };
      const result = await C.request("/api/sync", payload);
      if (!result || result.ok !== true) throw new Error("同步失败，请稍后重试");
      const applied = await applyRemote(result);
      const syncedAt = typeof result.syncedAt === "string" && result.syncedAt ? result.syncedAt : nowIso();
      saveMeta({
        syncedAt, summary: result.summary && typeof result.summary === "object" ? result.summary : {},
        applied, voiceBase: result.voiceBase && typeof result.voiceBase === "object" ? result.voiceBase : {},
      });
      window.dispatchEvent(new CustomEvent("workbench:synced", { detail: { ...result, applied, syncedAt, quiet } }));
      render();
      if (!quiet) toast(`同步完成：电脑收到 ${summaryText(result.summary)}；手机收到 ${summaryText(applied)}`, "ok");
      return { ...result, applied };
    })();
    try { return await running; }
    catch (error) {
      const message = error.message || "同步失败，请稍后重试";
      render({ state: "error", message });
      if (!quiet) throw error;
      return null;
    } finally { running = null; }
  }
  async function auto() {
    if (!C?.connected || !navigator.onLine) { render(); return null; }
    if (Date.now() - lastAuto < 15000) return null;
    lastAuto = Date.now();
    return sync({ quiet: true });
  }
  window.addEventListener("online", () => { render(); if (C?.connected) auto(); });
  window.addEventListener("offline", () => render());
  window.addEventListener("workbench:connected", () => render());
  window.addEventListener("workbench:connection-error", () => render());
  window.addEventListener("workbench:paired", () => { render(); auto(); });
  render();
  window.WorkbenchSync = { sync, auto, render, summaryText, get busy() { return !!running; } };
})();
