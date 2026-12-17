/* 浏览器本地存储。所有修改在 IndexedDB 事务里提交，失败时不返回保存成功。 */
(() => {
  "use strict";
  const DEFAULT_TYPESET = {
    name: "极简", description: "普通字体，重点只用加粗和下划线。",
    text_color: "#191919", accent_color: "#191919", body_size: 17,
    h2_style: "plain", h3_style: "plain", quote_bg: "#f7f7f7",
  };
  const templates = [
    ["essay", "思考随笔", "从具体的小事或真实的困惑写起，把一个问题慢慢想清楚。"],
    ["relationship", "心理与关系", "从真实的人际互动入手，解释情绪与关系，不下诊断、不贴标签。"],
    ["growth", "成长方法", "诚实分析真实遇到的卡点，给一个足够小、能马上试的办法。"],
    ["hot", "热点冷看", "只使用素材里有来源的事实，说明自己的看法和保留，不编造细节。"],
  ].map(([id, name, prompt]) => ({ id, name, prompt, description: prompt, default_words: 1600 }));
  const fresh = () => ({
    account: "内容工作台", notes: [], articles: [], models: [], dialogues: [],
    templates: JSON.parse(JSON.stringify(templates)), voice: {}, typeset: { ...DEFAULT_TYPESET },
    autopilot: { enabled: false }, editor: null, cloud: null,
  });
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("此浏览器无法保存数据，请使用 Safari 或 Chrome 的普通浏览模式")); return; }
      const request = indexedDB.open("content-workbench", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("workspace");
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => { opening = null; reject(new Error("无法打开本地数据库，请检查浏览器存储权限")); };
      request.onblocked = () => { opening = null; reject(new Error("请关闭此网站的其他旧标签页后重试")); };
    });
    return opening;
  }
  async function transaction(change) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("workspace", change ? "readwrite" : "readonly");
      const store = tx.objectStore("workspace");
      const request = store.get("data");
      let result, failure;
      request.onsuccess = () => {
        try {
          const data = request.result || fresh();
          result = change ? change(data) : data;
          if (change) store.put(data, "data");
        } catch (error) { failure = error; tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(failure || new Error(
        tx.error?.name === "QuotaExceededError" ? "存储空间不足，请先导出备份并释放设备空间" : "保存失败，请检查浏览器存储权限后重试"
      ));
    });
  }
  const string = (value, max = 1000000) => typeof value === "string" ? value.slice(0, max) : "";
  const id = () => `${Date.now().toString(36)}-${Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, "0")).join("")}`;
  const now = () => new Date().toLocaleString("sv-SE").slice(0, 16);
  function normalizeTypeset(value = {}) {
    if (!value || typeof value !== "object") value = {};
    const out = { ...DEFAULT_TYPESET };
    for (const key of ["name", "description"]) if (string(value[key]).trim()) out[key] = value[key].trim().slice(0, 60);
    for (const key of ["text_color", "accent_color", "quote_bg"]) if (/^#[\da-f]{6}$/i.test(value[key])) out[key] = value[key];
    out.body_size = Math.min(19, Math.max(15, Number(value.body_size) || 17));
    if (["plain", "leftbar", "underline", "accent"].includes(value.h2_style)) out.h2_style = value.h2_style;
    if (["plain", "accent"].includes(value.h3_style)) out.h3_style = value.h3_style;
    return out;
  }
  function tags(notes) {
    const counts = new Map();
    notes.forEach(n => n.tags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1)));
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
  }
  function newNote(content, tagList = []) {
    if (!string(content).trim()) throw new Error("素材内容不能为空");
    return { id: id(), created: now(), updated: new Date().toISOString(), content: content.trim(), tags: [...new Set(tagList.map(t => string(t, 100).trim()).filter(Boolean))], used: false };
  }
  function validateBackup(input) {
    if (!input || input.format !== "content-workbench" || input.version !== 1 || !input.data) throw new Error("不是有效的工作台备份文件，或备份版本不受支持");
    const source = input.data;
    const out = fresh();
    for (const key of ["notes", "articles", "models", "templates", "dialogues"]) {
      if (!Array.isArray(source[key]) || source[key].length > 50000) throw new Error(`备份中的 ${key} 格式有误`);
      const seen = new Set();
      out[key] = source[key].map(item => {
        if (!item || typeof item !== "object" || !/^[\w-]+$/.test(item.id) || seen.has(item.id)) throw new Error(`备份中的 ${key} ID 无效或重复`);
        seen.add(item.id);
        // 只保留本应用使用的字段，拒绝任意对象属性进入应用状态。
        const fields = {
          notes: ["id", "created", "updated", "content"],
          articles: ["id", "created", "updated", "origin", "title", "digest", "body", "outline", "status", "topic", "extra", "model_id", "model_name", "template_id", "review_notes", "rating"],
          models: ["id", "name", "model", "base_url", "api_key", "api_type"],
          templates: ["id", "name", "description", "prompt"],
          dialogues: ["id", "created", "updated", "topic", "status", "summary", "carry_summary", "memory_summary", "prev_id"],
        }[key];
        const clean = Object.fromEntries(fields.map(k => [k, string(item[k])]));
        if (key === "notes") { clean.tags = Array.isArray(item.tags) ? item.tags.map(t => string(t, 100)).filter(Boolean) : []; clean.used = !!item.used; }
        if (key === "templates") clean.default_words = Math.max(200, Math.min(10000, Number(item.default_words) || 1600));
        if (key === "articles") {
          clean.origin = item.origin === "phone" ? "phone" : "";
          clean.titles = Array.isArray(item.titles) ? item.titles.map(t => string(t, 200)) : [];
          clean.material_ids = Array.isArray(item.material_ids) ? item.material_ids.map(t => string(t, 100)) : [];
          clean.abandoned = !!item.abandoned;
          clean.metrics = Object.fromEntries(["reads", "likes", "shares", "wow"].filter(k => Number.isFinite(item.metrics?.[k])).map(k => [k, Math.max(0, item.metrics[k])]));
          clean.chat = Array.isArray(item.chat) ? item.chat.map(m => ({ role: m?.role === "user" ? "user" : "assistant", content: string(m?.content), has_proposal: !!m?.has_proposal })) : [];
          if (item.wechat && typeof item.wechat === "object") clean.wechat = Object.fromEntries(["msg_id", "media_id", "status"].map(k => [k, string(item.wechat[k], 200)]));
        }
        if (key === "dialogues") {
          clean.rounds = Array.isArray(item.rounds) ? item.rounds.map(r => ({
            kind: r?.kind === "critique" ? "critique" : "chat", ack: string(r?.ack), draft: string(r?.draft),
            text: string(r?.text), reply: string(r?.reply), style_hint: string(r?.style_hint),
            questions: Array.isArray(r?.questions) ? r.questions.map(q => ({ angle: string(q?.angle, 100), question: string(q?.question) })) : [],
            answers: Array.isArray(r?.answers) ? r.answers.map(a => ({ question: string(a?.question), answer: string(a?.answer), angle: string(a?.angle, 100) })) : [],
          })) : [];
        }
        return clean;
      });
    }
    out.account = string(source.account, 100) || out.account;
    out.typeset = normalizeTypeset(source.typeset);
    if (source.cloud && typeof source.cloud === "object") out.cloud = { endpoint: string(source.cloud.endpoint, 500), token: string(source.cloud.token, 500), kind: source.cloud.kind === "local" ? "local" : "cloud" };
    for (const key of ["ideal", "style", "author", "reader", "principles", "samples", "banned", "feedback"]) out.voice[key] = string(source.voice?.[key]);
    // 恢复写作草稿，但不从备份启用任何自动发布任务。
    if (source.editor && typeof source.editor === "object") {
      out.editor = {};
      for (const key of ["w-topic", "w-extra", "w-outline", "a-title", "a-body", "a-digest", "articleId", "iv-topic", "note-content", "note-tags", "qn-content", "qn-tags", "a-instruction", "cr-text", "v-content", "voiceLayer", "w-model", "w-template"]) out.editor[key] = string(source.editor[key]);
      out.editor.materialIds = Array.isArray(source.editor.materialIds) ? source.editor.materialIds.map(x => string(x, 100)) : [];
      out.editor.voiceDrafts = {};
      for (const key of ["ideal", "style", "author", "reader", "principles", "samples", "banned", "feedback"]) if (typeof source.editor.voiceDrafts?.[key] === "string") out.editor.voiceDrafts[key] = string(source.editor.voiceDrafts[key]);
    }
    return out;
  }
  window.WorkbenchStore = {
    read: () => transaction(), change: transaction, id, now, tags, newNote, normalizeTypeset, fresh,
    async backup(includeKeys = false) {
      const data = await transaction();
      if (!includeKeys) { data.models.forEach(m => { m.api_key = ""; }); if (data.cloud) data.cloud.token = ""; }
      return { format: "content-workbench", version: 1, exportedAt: new Date().toISOString(), data };
    },
    async restore(input) {
      const clean = validateBackup(input);
      await transaction(data => { Object.keys(data).forEach(k => delete data[k]); Object.assign(data, clean); });
    },
    validateBackup,
  };
})();
