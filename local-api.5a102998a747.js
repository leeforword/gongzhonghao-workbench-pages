/* 静态工作台适配器：本地数据 + OpenAI 兼容接口，无需 Python 服务。 */
(() => {
  "use strict";
  const S = window.WorkbenchStore;
  let activeAi = 0;
  const touch = item => { item.updated = new Date().toISOString(); return item; };
  const required = (value, message) => { if (!String(value || "").trim()) throw new Error(message); return String(value).trim(); };
  const find = (items, id, label) => { const item = items.find(x => x.id === id); if (!item) throw new Error(`${label}不存在，请刷新后重试`); return item; };
  const feedback = (data, text) => { data.voice.feedback = `${data.voice.feedback || ""}\n[${S.now()}] ${text}`.trim(); };
  const snapshot = data => ({ ...data, tags: S.tags(data.notes), style: data.voice.style || "" });
  function json(text) {
    const clean = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let parsed;
    try { parsed = JSON.parse(clean); }
    catch { try { parsed = JSON.parse(clean.slice(clean.indexOf("{"), clean.lastIndexOf("}") + 1)); } catch { throw new Error("模型返回的格式无法识别，内容未覆盖，请重试"); } }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("模型返回的内容格式有误，请重试");
    return parsed;
  }
  async function chat(model, messages, { maxTokens = 5000, temperature = 0.7, timeout = 180000 } = {}) {
    model = await window.WorkbenchCloud.resolveModel(model);
    required(model?.model, "请先填写并保存模型名");
    let base;
    try { base = new URL(model.base_url); } catch { throw new Error("模型 Base URL 无效，请填写完整的 https:// 地址"); }
    if (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) throw new Error("模型接口请使用 HTTPS");
    if (base.username || base.password || base.search || base.hash) throw new Error("Base URL 不应包含账号、查询参数或片段");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    activeAi++;
    try {
      const headers = { "Content-Type": "application/json" };
      if (model.api_key) headers.Authorization = `Bearer ${model.api_key}`;
      const responses = model.api_type === "responses";
      const payload = responses
        ? { model: model.model, input: messages, max_output_tokens: Math.max(128, maxTokens), stream: false, store: false }
        : { model: model.model, messages, temperature, max_tokens: maxTokens, stream: false };
      const response = await fetch(`${base.href.replace(/\/$/, "")}/${responses ? "responses" : "chat/completions"}`, {
        method: "POST", headers, signal: controller.signal, cache: "no-store", credentials: "omit",
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const messages = { 401: "API Key 无效", 403: "模型接口拒绝此应用访问，请确认供应商允许通用 API 调用", 404: "接口地址或模型名不存在", 429: "请求过于频繁或额度不足，请稍后重试" };
        if (window.WorkbenchCloud?.owns(base.href)) {
          const detail = await response.json().catch(() => ({}));
          throw new Error(detail.message || messages[response.status] || `模型服务请求失败（${response.status}）`);
        }
        throw new Error(messages[response.status] || `模型接口暂时不可用（${response.status}），请稍后重试`);
      }
      let result;
      try { result = await response.json(); } catch { throw new Error("模型接口未返回有效 JSON，请检查 Base URL"); }
      if (responses) {
        const text = result.output_text || (result.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("");
        if (result.status === "incomplete") throw new Error("模型输出被截断，请缩短篇幅或要求后重试");
        if (!text.trim()) throw new Error("模型未返回文字，请确认 Responses API 支持此模型");
        return text.trim();
      }
      const choice = result.choices?.[0];
      const text = choice?.message?.content;
      if (choice?.finish_reason === "length") throw new Error("模型输出被截断，请缩短篇幅或要求后重试");
      if (typeof text !== "string" || !text.trim()) throw new Error("模型没有返回文字，请确认支持 Chat Completions 接口");
      return text.trim();
    } catch (error) {
      if (error.name === "AbortError") throw new Error("模型响应超时，已保留输入，请重试");
      if (error instanceof TypeError) throw new Error("无法连接模型，请检查网络，以及接口是否允许浏览器跨域访问（CORS）");
      throw error;
    } finally { clearTimeout(timer); activeAi--; }
  }
  function system(data) {
    const layers = ["ideal", "style", "author", "reader", "principles", "banned", "feedback", "samples"];
    return "你是作者的写作搭档，重视准确、具体、诚实，使用简体中文。遵守本次具体要求。不要编造作者经历、数据、研究或名人名言；缺少素材就说明。正文使用 Markdown。\n" + layers.map(k => `${k}：${(data.voice[k] || "").slice(-2200)}`).join("\n");
  }
  async function ask(data, payload, prompt, options) {
    const model = find(data.models, payload.model_id, "模型配置");
    return chat(model, [{ role: "system", content: system(data) }, { role: "user", content: prompt }], options);
  }
  function writingContext(data, p) {
    const template = data.templates.find(t => t.id === p.template_id);
    const materials = data.notes.filter(n => (p.material_ids || []).includes(n.id));
    return `选题：${p.topic}\n栏目：${template?.name || "随笔"}；${template?.prompt || ""}\n篇幅：约 ${p.words || 1600} 字\n补充要求：${p.extra || "无"}\n真实素材（只能采用其中确实存在的事实）：\n${materials.map(n => n.content.slice(0, 1800)).join("\n\n").slice(0, 5500) || "暂无，不要编造具体经历"}`;
  }
  function articleResult(result, previous = {}) {
    const titles = Array.isArray(result.titles) ? result.titles.filter(t => typeof t === "string" && t.trim()).map(t => t.trim()) : previous.titles || [];
    const title = required(result.title || titles[0] || previous.title, "模型没有返回标题，请重试");
    const body = required(result.body, "模型没有返回正文，请重试").replace(/^#\s+[^\n]+\n+/, "");
    if (body.length < 200) throw new Error("模型返回的正文过短，请重试");
    return { titles: titles.length ? titles : [title], title, body, digest: String(result.digest || previous.digest || "").slice(0, 120) };
  }
  function round(result) {
    const questions = Array.isArray(result.questions) ? result.questions.filter(q => q && typeof q.question === "string").slice(0, 3).map(q => ({ angle: String(q.angle || ""), question: q.question })) : [];
    const ack = String(result.reply || "");
    const draft = String(result.draft || "");
    if (!ack.trim() && !draft.trim() && !questions.length) throw new Error("模型没有返回对话内容，请重试");
    return { ack, draft, questions, answers: [] };
  }
  function dialogueText(dialogue) {
    return [`# 写作对话：${dialogue.topic || "自由话题"}`, dialogue.carry_summary || "", ...(dialogue.rounds || []).map((r, i) => [
      `## 第 ${i + 1} 轮`, r.text || "", r.reply || r.ack || "", r.draft || "",
      ...(r.questions || []).map(q => `问：${q.question}`), ...(r.answers || []).map(a => `答：${a.answer}`),
    ].join("\n\n")), dialogue.summary || ""].join("\n\n");
  }
  async function upload(files, tagText) {
    const notes = [], errors = [];
    for (const file of files) {
      try {
        if (file.size > 5 * 1024 * 1024) throw new Error("文件超过 5MB");
        const bytes = new Uint8Array(await file.arrayBuffer());
        let text;
        if (/\.docx$/i.test(file.name)) {
          // 先检查文档 XML 的声明大小，避免在手机上解压巨型文档。
          const chunks = window.fflate.unzipSync(bytes, { filter: entry => entry.name === "word/document.xml" && entry.originalSize <= 10 * 1024 * 1024 });
          if (!chunks["word/document.xml"]) throw new Error("Word 文件无正文或解压后超过 10MB");
          const doc = new DOMParser().parseFromString(new TextDecoder().decode(chunks["word/document.xml"]), "application/xml");
          if (doc.querySelector("parsererror")) throw new Error("Word 文档格式有误");
          text = [...doc.getElementsByTagNameNS("*", "p")].map(p => [...p.getElementsByTagNameNS("*", "t")].map(t => t.textContent).join("")).join("\n\n");
        } else if (/\.(md|markdown|txt)$/i.test(file.name)) {
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
          catch { text = new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
        } else throw new Error("支持 .md / .txt / .docx 文件");
        notes.push(S.newNote(text, tagText.split(/[,，]/).map(t => t.trim()).filter(Boolean).concat(["导入"])));
      } catch (error) { errors.push(`${file.name}：${error.message}`); }
    }
    return S.change(data => { data.notes.unshift(...notes); return { created: notes.length, errors, notes: data.notes, tags: S.tags(data.notes) }; });
  }
  async function request(path, options = {}) {
    const p = options.body || {};
    const method = options.method || "GET";
    const route = path.split("?")[0];
    const parts = route.split("/").filter(Boolean);
    if (route === "/api/bootstrap") return snapshot(await S.read());
    if (route === "/api/notes" && method === "POST") return S.change(data => { const note = S.newNote(p.content, p.tags); data.notes.unshift(note); return { note, tags: S.tags(data.notes) }; });
    if (parts[1] === "notes" && parts[2]) return S.change(data => {
      const note = find(data.notes, parts[2], "素材");
      if (method === "DELETE") data.notes = data.notes.filter(n => n.id !== note.id);
      else if (method === "PUT") {
        if ("content" in p) note.content = required(p.content, "内容不能为空");
        if ("tags" in p) note.tags = [...new Set(p.tags.map(String).map(t => t.trim()).filter(Boolean))];
        if ("used" in p) note.used = !!p.used;
        touch(note);
      } else throw new Error("不支持的素材操作");
      return { note, tags: S.tags(data.notes) };
    });
    if (["/api/models", "/api/templates"].includes(route) && method === "PUT") return S.change(data => {
      const key = parts[1], used = new Set();
      data[key] = p[key].map(item => {
        const next = key === "models" ? {
          id: item.id, name: String(item.name || item.model || "未命名模型"), model: String(item.model || ""),
           base_url: String(item.base_url || "").replace(/\/$/, ""), api_key: String(item.api_key || ""),
           api_type: item.api_type === "responses" ? "responses" : "chat_completions",
        } : { id: item.id, name: String(item.name || "未命名栏目"), description: String(item.description || ""), prompt: String(item.prompt || ""), default_words: Math.max(200, Math.min(10000, Number(item.default_words) || 1600)) };
        if (!next.id || used.has(next.id)) next.id = S.id();
        used.add(next.id);
        return next;
      });
      return { [key]: data[key] };
    });
    if (route === "/api/models/test") {
      try { return { ok: true, message: `连接成功，模型回复：${(await chat(p, [{ role: "user", content: "只回复两个字：正常" }], { maxTokens: 20, timeout: 40000 })).slice(0, 30)}` }; }
      catch (error) { return { ok: false, message: error.message }; }
    }
    if (parts[1] === "voice" && parts[2] !== "learn" && method === "PUT") return S.change(data => {
      if (!["ideal", "style", "author", "reader", "principles", "samples", "banned", "feedback"].includes(parts[2])) throw new Error("无效的写作档案层");
      data.voice[parts[2]] = String(p.content || ""); return { content: data.voice[parts[2]] };
    });
    if (route === "/api/typeset/reset") return S.change(data => { data.typeset = S.normalizeTypeset(); return { typeset: data.typeset }; });
    if (route === "/api/autopilot") return { config: { enabled: false } };
    if (parts[1] === "articles" && parts[3] === "push") {
      const data = await S.read();
      const article = find(data.articles, parts[2], "文章");
      const result = await WorkbenchCloud.push(article, data.typeset, p.mode || "draft");
      return S.change(current => {
        const latest = find(current.articles, parts[2], "文章");
        latest.status = result.status; latest.wechat = result; touch(latest);
        return { ...result, article: latest };
      });
    }
    if (route.startsWith("/api/autopilot/") || route === "/api/metrics/fetch") throw new Error("此功能需要运行 Python 服务，请使用本地工作台");
    if (route === "/api/topics/hot") throw new Error("静态版无法保证实时热点来源，请手动填写选题，或把有来源的新闻保存为素材");
    if (route === "/api/articles" && method === "GET") return { articles: (await S.read()).articles };
    if (parts[1] === "articles" && parts[2]) return S.change(data => {
      const article = find(data.articles, parts[2], "文章");
      if (method === "DELETE") { data.articles = data.articles.filter(a => a.id !== article.id); if (data.editor?.articleId === article.id) data.editor = null; return { articles: data.articles }; }
      if (method === "PUT") { required(p.title, "标题不能为空"); required(p.body, "正文不能为空"); for (const key of ["title", "digest", "body", "outline"]) if (key in p) article[key] = String(p[key]); touch(article); }
      if (method === "POST" && parts[3] === "feedback") { article.rating = p.rating; article.abandoned = !!p.abandoned; article.metrics = p.metrics || {}; touch(article); }
      return { article };
    });
    const data = await S.read();
    if (route === "/api/typeset/ai") {
      const result = json(await ask(data, p, `根据要求调整公众号排版。只输出 JSON，保留未提及字段。颜色为六位十六进制；body_size 是 15~19；h2_style 仅 plain/leftbar/underline/accent；h3_style 仅 plain/accent。\n当前：${JSON.stringify(data.typeset)}\n要求：${required(p.instruction, "请填写排版要求")}`));
      return S.change(current => { current.typeset = S.normalizeTypeset({ ...current.typeset, ...result }); return { typeset: current.typeset }; });
    }
    if (route === "/api/voice/learn") {
      const result = json(await ask(data, p, "根据已有写作档案和反馈，整理理想风格、文风、禁用清单。保留明确要求，不编造作者信息。只输出 JSON：{\"ideal\":\"\",\"style\":\"\",\"banned\":\"\",\"summary\":\"本次调整说明\"}"));
      if (!["ideal", "style", "banned"].every(k => typeof result[k] === "string" && result[k].trim())) throw new Error("模型未返回完整风格档案，原内容已保留");
      return S.change(current => { for (const k of ["ideal", "style", "banned"]) current.voice[k] = result[k]; return { voice: current.voice, message: String(result.summary || "风格已沉淀") }; });
    }
    if (route === "/api/write/outline") return { outline: await ask(data, p, `${writingContext(data, p)}\n先分析作者视角、读者视角，再给出 3~4 节结构大纲与写作边界。只输出可修改的 Markdown 文本。`, { maxTokens: 2000 }) };
    if (route === "/api/write/article") {
      required(p.topic, "请填写选题"); required(p.outline, "请先生成或填写大纲");
      const article = touch({ id: S.id(), created: S.now(), status: "local", topic: p.topic, outline: p.outline, extra: p.extra,
        model_id: p.model_id, model_name: find(data.models, p.model_id, "模型").name, template_id: p.template_id,
        material_ids: p.material_ids || [], chat: [], ...articleResult(json(await ask(data, p,
          `${writingContext(data, p)}\n大纲：${p.outline}\n按大纲写完整文章。从具体场景写起，结尾自然停住，少用套话、比喻和排比。不增加未出现的事实。用 ## 标题、**加粗**、++下划线++，不加 AI 声明。只输出 JSON：{\"titles\":[\"标题1\",\"标题2\",\"标题3\"],\"digest\":\"54字以内摘要\",\"body\":\"完整Markdown正文\"}`)))});
      // 成稿先保存，再由作者打磨，避免第二次模型请求失败导致整篇文章丢失。
      return S.change(current => { current.articles.unshift(article); current.notes.forEach(n => { if (article.material_ids.includes(n.id)) n.used = true; }); return { article, articles: current.articles, notes: current.notes, tags: S.tags(current.notes) }; });
    }
    if (route === "/api/write/section/revise") {
      const article = find(data.articles, p.article_id, "文章");
      const text = await ask(data, p, `文章标题：${article.title}\n上下文：${article.body.slice(0, 4000)}\n只改这一节：${p.section_text}\n要求：${required(p.instruction, "请填写修改要求")}\n只输出修改后的这一节 Markdown，保留原有标题，不输出解释。`, { maxTokens: 2000 });
      await S.change(current => feedback(current, p.instruction)); return { text };
    }
    if (route === "/api/write/chat") {
      const article = find(data.articles, p.article_id, "文章");
      const result = json(await ask(data, p, `文章：${JSON.stringify({ title: article.title, digest: article.digest, body: article.body })}\n最近对话：${JSON.stringify((article.chat || []).slice(-6))}\n作者说：${p.message}\n回应作者。如果需要改稿，给完整正文；仅讨论偏好就将 body 留空。只输出 JSON：{\"reply\":\"1~3句回应\",\"title\":\"\",\"digest\":\"\",\"body\":\"\"}`));
      const proposal = result.body ? articleResult(result, article) : null;
      const reply = String(result.reply || "收到，我记下了。");
      return S.change(current => { const latest = find(current.articles, p.article_id, "文章"); latest.chat ||= []; latest.chat.push({ role: "user", content: p.message }, { role: "assistant", content: reply, has_proposal: !!proposal }); touch(latest); feedback(current, p.message); return { article: latest, reply, proposal }; });
    }
    if (route === "/api/interviews") return { dialogues: data.dialogues };
    if (parts[1] === "interview" && method === "GET") return { dialogue: find(data.dialogues, parts[2], "对话") };
    if (route === "/api/interview/start" || route === "/api/critique" || parts[1] === "interview") {
      let dialogue = route === "/api/interview/start" ? null : data.dialogues.find(d => d.id === (p.dialogue_id || parts[2]));
      if (route !== "/api/critique" && route !== "/api/interview/start" && !dialogue) throw new Error("对话不存在");
      const original = dialogue;
      const action = parts[3];
      if (action === "to-note") return S.change(current => { const d = find(current.dialogues, dialogue.id, "对话"); const note = S.newNote(dialogueText(d), ["对话", d.topic || "写作对话"]); current.notes.unshift(note); return { notes: current.notes, tags: S.tags(current.notes), message: "完整对话已存入素材库" }; });
      if (action === "finish") {
        const summary = await ask(data, p, `总结这段对话中作者明确表达的写作偏好、关键结论和疑问，300 字以内，不编造。\n${dialogueText(dialogue).slice(-18000)}`, { maxTokens: 800 });
        return S.change(current => { const d = find(current.dialogues, dialogue.id, "对话"); d.status = "finished"; d.summary = summary; touch(d); feedback(current, summary); current.voice.ideal = `${current.voice.ideal || ""}\n${summary}`.trim(); return { dialogue: d, dialogues: current.dialogues, voice: current.voice }; });
      }
      let carry = "";
      if (action === "continue") {
        carry = await ask(data, p, `将对话压缩为不超过 600 字的承接摘要，保留作者偏好、结论和未解决问题：\n${dialogueText(dialogue).slice(-18000)}`, { maxTokens: 1000 });
        dialogue = null;
      }
      if (dialogue && dialogue.status !== "open") throw new Error("这段对话已结束，请开启新对话");
      // 较早轮次压缩为记忆，所有原文仍保存在数据库里。
      if (dialogue && dialogue.rounds.length > 6 && (dialogue.compressed_until || 0) < dialogue.rounds.length - 4) {
        const cutoff = dialogue.rounds.length - 4;
        dialogue.memory_summary = await ask(data, p, `将已有摘要和以下对话压缩成 500 字记忆，保留作者偏好、具体细节和疑问。\n${dialogue.memory_summary || ""}\n${JSON.stringify(dialogue.rounds.slice(dialogue.compressed_until || 0, cutoff)).slice(-14000)}`, { maxTokens: 1000 });
        dialogue.compressed_until = cutoff;
      }
      const context = dialogue ? `${dialogue.carry_summary || ""}\n${dialogue.memory_summary || ""}\n${JSON.stringify(dialogue.rounds.slice(dialogue.compressed_until || 0)).slice(-18000)}` : carry;
      const prompt = route === "/api/critique"
        ? `作者贴来的文字：${required(p.text, "请贴一段文字").slice(0, 6000)}\n具体评点句子、节奏、视角和得失，并说明可能反映出的风格偏好；不确定就说明。只输出 JSON：{\"reply\":\"评点正文\",\"style_hint\":\"偏好线索\"}`
        : `你是作者的对话伙伴，平等、具体、自然地聊天，不套模板。可以写一段文字，也可以追问 0~3 个真正好奇的问题。\n上下文：${context}\n作者说：${p.text || p.topic || dialogue?.topic || "随便聊聊写作"}\n只输出 JSON：{\"reply\":\"想对作者说的话\",\"draft\":\"示例文字，可空\",\"questions\":[{\"angle\":\"角度\",\"question\":\"问题\"}]}`;
      const result = json(await ask(data, p, prompt, { maxTokens: 2200 }));
      const newRound = route === "/api/critique" ? { kind: "critique", text: p.text, reply: required(result.reply, "模型未返回评点"), style_hint: String(result.style_hint || ""), answers: [] } : round(result);
      const newDialogue = dialogue || { id: S.id(), created: S.now(), status: "open", topic: p.topic || original?.topic || (route === "/api/critique" ? "文字评点" : "自由话题"), carry_summary: carry, rounds: [], summary: "" };
      return S.change(current => {
        const target = dialogue ? find(current.dialogues, dialogue.id, "对话") : newDialogue;
        if (target.status !== "open") throw new Error("对话状态已变更，请刷新后重试");
        if (dialogue) { target.memory_summary = dialogue.memory_summary || ""; target.compressed_until = dialogue.compressed_until || 0; }
        if (action === "reply" && target.rounds.length) target.rounds.at(-1).answers.push({ answer: p.text || "继续", question: target.rounds.at(-1).questions?.[0]?.question || "继续聊" });
        target.rounds.push(newRound);
        touch(target);
        if (!dialogue) current.dialogues.unshift(target);
        if (action === "continue") { const old = find(current.dialogues, original.id, "对话"); old.status = "closed"; touch(old); }
        if (newRound.style_hint) feedback(current, newRound.style_hint);
        return { dialogue: target, dialogues: current.dialogues };
      });
    }
    throw new Error("静态版暂不支持此操作");
  }
  window.WorkbenchLocal = { request, upload, chat, get busy() { return activeAi > 0; } };
})();
