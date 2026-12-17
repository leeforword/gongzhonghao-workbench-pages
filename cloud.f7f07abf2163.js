/* 个人云端连接。手机只保存专用访问凭据，不接触模型或微信的服务端密钥。 */
(() => {
  "use strict";
  const S = window.WorkbenchStore;
  let connection = null, pending = null, active = 0, trustedPending = false, starting = false, checking = null;
  let health = "unknown", profile = null, failure = "", lastHealth = 0, lastDiscovery = 0;
  const decode = text => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  async function verify(proof) {
    const key = window.WORKBENCH_CONFIG?.pairingKey;
    if (!key || !crypto.subtle || proof?.format !== "content-workbench-signed-connection" || proof.version !== 1) throw new Error("此连接尚未通过电脑验证，请保存并更新工作台后重试");
    try {
      if (typeof proof.payload !== "string" || proof.payload.length > 10000 || typeof proof.signature !== "string") throw new Error();
      const publicKey = await crypto.subtle.importKey("jwk", key, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const bytes = decode(proof.payload);
      if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, decode(proof.signature), bytes)) throw new Error();
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch { throw new Error("电脑连接签名无效，请使用这台电脑生成的二维码"); }
  }
  async function trusted(input) {
    if (!input.proof) return false;
    const signed = await verify(input.proof);
    for (const key of ["format", "version", "kind", "endpoint", "token"]) if (signed[key] !== input[key]) throw new Error("电脑连接信息已改变，请重新扫码");
    return true;
  }
  async function unpack(input) {
    if (input?.format !== "content-workbench-signed-connection") return input;
    return { ...await verify(input), proof: input };
  }
  function validate(input) {
    if (input?.format !== "content-workbench-connection" || input.version !== 1) throw new Error("不是工作台连接配置");
    const url = new URL(input.endpoint);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) throw new Error("云端地址必须使用 HTTPS");
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("请填写云端根地址，不包含路径或参数");
    if (typeof input.token !== "string" || input.token.length < 32 || input.token.length > 500) throw new Error("连接凭据无效");
    return { endpoint: url.origin, token: input.token, kind: input.kind === "local" ? "local" : "cloud" };
  }
  async function request(path, data, current = connection, attempt = 0) {
    if (!current?.token) throw new Error("请先在「我的 → 模型与栏目」导入个人云端连接");
    active++;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), data === undefined ? 12000 : 180000);
      let response, result;
      try {
        response = await fetch(current.endpoint + path, {
          method: data === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${current.token}`, ...(data === undefined ? {} : { "Content-Type": "application/json" }) },
          body: data === undefined ? undefined : JSON.stringify(data), cache: "no-store", credentials: "omit", signal: controller.signal,
        });
        try { result = await response.json(); }
        catch { throw new Error("公网连接未返回工作台数据，可能已失效或被限速，请点「重新连接」"); }
      } finally { clearTimeout(timer); }
      if (!response.ok) { const error = new Error(result.message || `连接请求失败（${response.status}），请重新连接`); error.status = response.status; throw error; }
      return result;
    } catch (error) {
      if (data === undefined && attempt === 0 && (error instanceof TypeError || error.name === "AbortError" || error.status >= 500)) return request(path, data, current, 1);
      if (error.name === "TimeoutError" || error.name === "AbortError") throw new Error(data === undefined ? "连接电脑超时，请检查电脑是否开机并点「重新连接」" : "请求超时，提交结果尚未确认。请先检查公众号后台，不要连续发送");
      if (error instanceof TypeError) throw new Error(current.kind === "local" ? "无法连接电脑，请保持电脑和手机连接窗口开启；临时地址变化后请重新扫码" : "无法连接云端，请检查网络");
      throw error;
    } finally { active--; }
  }
  async function connect(input) {
    const current = validate(input);
    let result;
    try { result = await request("/api/health", undefined, current); }
    catch (error) { if (error.status !== 404) throw error; result = await request("/api/status", undefined, current); }
    if (result.ok !== true || !result.model) throw new Error("连接地址不是可用的工作台接口");
    await S.change(data => {
      data.cloud = { ...current, kind: result.kind === "local" ? "local" : current.kind };
      const model = { id: "personal-cloud", name: `GPT 6.1 SOL（${data.cloud.kind === "local" ? "电脑连接" : "个人云端"}）`, model: result.model || "gpt-6.1-sol", base_url: current.endpoint + "/v1", api_key: current.token, api_type: "chat_completions" };
      data.models = [model, ...data.models.filter(m => m.id !== model.id)];
      data.account = result.account || data.account;
    });
    connection = { ...current, kind: result.kind === "local" ? "local" : current.kind };
    profile = result; health = "online"; failure = "";
    pending = null;
    trustedPending = false;
    try { sessionStorage.removeItem("workbench-pending-connection"); } catch { /* 存储不可用时仍保留页面状态 */ }
    updateStatus();
    return result;
  }
  function updateStatus() {
    const message = health === "checking" ? "正在检查电脑与公众号连接…" : health === "error" ? failure
      : pending ? "已读取二维码，等待连接；可点击重新连接，无需填写微信密钥"
      : !connection ? "此浏览器尚未连接公众号，请扫描电脑上的新二维码"
      : health !== "online" ? "已保存连接，尚未检查是否在线"
      : profile?.wechat === true ? `公众号连接正常 · ${profile.account || ""} · 草稿箱可用`
      : profile?.wechat === false ? `电脑已连接；${profile.wechat_message || "微信暂不可用"}`
      : "电脑已连接，正在检查微信公众号…";
    for (const id of ["cloud-status", "articles-connection-status"]) {
      const element = document.getElementById(id); if (element) element.textContent = message;
    }
  }
  async function latestAddress() {
    const source = window.WORKBENCH_CONFIG?.connectionDiscovery;
    if (!source || !connection || connection.kind !== "local") return;
    if (Date.now() - lastDiscovery < 60000) return;
    lastDiscovery = Date.now();
    const url = new URL(source, location.href);
    if (url.origin !== location.origin) return;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch(url.href, { cache: "no-store", credentials: "omit", signal: controller.signal });
      if (!response.ok) return;
      const data = await verify(await response.json());
      if (data.format !== "content-workbench-endpoint" || data.version !== 1) return;
      validate({ ...connection, format: "content-workbench-connection", version: 1, endpoint: data.endpoint });
      if (data.endpoint !== connection.endpoint) await connect({ ...connection, format: "content-workbench-connection", version: 1, endpoint: data.endpoint });
    } finally { clearTimeout(timer); }
  }
  async function ensure(force = false) {
    if (checking) return checking;
    if (!connection) throw new Error("请先扫描电脑上的新二维码");
    if (!force && health === "online" && Date.now() - lastHealth < 30000) return;
    checking = (async () => {
      health = "checking"; updateStatus();
      try {
        // 更新地址只处理已签名的公开数据；失败后仍检查原连接。
        try { await latestAddress(); } catch { /* 原连接仍可能有效 */ }
        try { await request("/api/health"); }
        catch (error) { if (error.status !== 404) throw error; }
        lastHealth = Date.now(); health = "online"; updateStatus();
      } catch (error) { health = "error"; failure = error.message; updateStatus(); throw error; }
    })().finally(() => { checking = null; });
    return checking;
  }
  async function check() {
    lastDiscovery = 0;
    await ensure(true);
    try { profile = await request("/api/status"); updateStatus(); return profile; }
    catch (error) { health = "error"; failure = error.message; updateStatus(); throw error; }
  }
  async function fromLink(text) {
    let url, encoded;
    try {
      url = new URL(text.trim());
      encoded = new URLSearchParams(url.hash.slice(1)).get("setup");
      const base = new URL("./", location.href);
      const entryPaths = [base.pathname, new URL("index.html", base).pathname, new URL("connect.html", base).pathname];
      if (url.origin !== location.origin || !entryPaths.includes(url.pathname) || !encoded || encoded.length > 10000) throw new Error();
      const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const setup = await unpack(JSON.parse(new TextDecoder().decode(bytes)));
      validate(setup);
      return setup;
    } catch { throw new Error("请粘贴电脑二维码页生成的完整连接链接（包含 #setup=），无需填写微信 AppSecret"); }
  }
  async function applyConnection(setup) {
    await window.saveEditor();
    const profile = await connect(setup);
    await window.init();
    window.dispatchEvent(new Event("workbench:connected"));
    toast(profile.wechat === false ? `已连接；${profile.wechat_message}` : "电脑已连接，正在检查公众号", profile.wechat === false ? "info" : "ok");
  }
  async function init() {
    connection = (await S.read()).cloud;
    if (!connection?.token) connection = null;
    let encoded = new URLSearchParams(location.hash.slice(1)).get("setup");
    if (!encoded && !pending) { try { encoded = sessionStorage.getItem("workbench-pending-connection"); } catch { /* 可继续手动连接 */ } }
    if (!encoded) return;
    // 读取后立即去掉片段，避免连接凭据留在地址栏或分享链接中。
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const setup = await unpack(JSON.parse(new TextDecoder().decode(decode(encoded))));
      validate(setup);
      const verified = await trusted(setup);
      try { sessionStorage.setItem("workbench-pending-connection", encoded); } catch { /* 页面内仍可重试 */ }
      const expected = window.WORKBENCH_CONFIG?.cloudEndpoint;
      pending = { ...validate(setup), format: setup.format, version: setup.version };
      trustedPending = verified || (!!expected && new URL(setup.endpoint).origin === expected);
      if (!trustedPending) {
        // 旧的未签名链接仍需明确确认，不能由任意链接更换模型服务。
        toast("电脑连接已填好，请在「我的 → 模型与栏目」核对地址后点保存并连接", "info");
        return;
      }
      updateStatus();
    } catch (error) { toast(error.message, "error"); }
  }
  async function start() {
    if (starting) return;
    starting = true;
    try {
      if (pending && trustedPending) {
        await applyConnection(pending);
        window.dispatchEvent(new Event("workbench:paired"));
      }
      if (connection) await check();
    } catch (error) {
      health = "error"; failure = error.message; updateStatus();
      window.dispatchEvent(new Event("workbench:connection-error"));
    } finally { starting = false; }
  }
  function cover(article, account) {
    const canvas = document.createElement("canvas"); canvas.width = 900; canvas.height = 383;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 900, 383); gradient.addColorStop(0, "#173b37"); gradient.addColorStop(1, "#367e60");
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 900, 383);
    ctx.fillStyle = "#d7eddf"; ctx.font = "24px system-ui, sans-serif"; ctx.fillText(String(account || "内容工作台").slice(0, 20), 60, 65);
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 52px system-ui, sans-serif";
    const lines = []; let line = "";
    for (const char of article.title) {
      if (line && ctx.measureText(line + char).width > 780) { lines.push(line); line = ""; }
      line += char;
    }
    if (line) lines.push(line);
    lines.slice(0, 3).forEach((text, index) => ctx.fillText(text, 60, 170 + index * 72));
    return canvas.toDataURL("image/png");
  }
  async function push(article, typeset, mode) {
    if (!connection) throw new Error("请先导入个人云端连接，才能一键推送公众号");
    if (!navigator.onLine) throw new Error("微信推送需要联网，文章已保存在手机");
    if (Array.from(article.title || "").length > 32) throw new Error("请把公众号标题缩短至 32 个字以内");
    await ensure();
    const data = await S.read();
    return request("/api/wechat/push", { mode, confirm_mass: mode === "mass", article: { title: article.title, digest: article.digest || "", content_html: WorkbenchRenderer.content(article, typeset), cover: cover(article, data.account) } });
  }
  function render() {
    const panel = document.querySelector("#cloud-settings");
    if (!panel) return;
    panel.classList.toggle("hidden", window.WORKBENCH_CONFIG?.mode !== "static");
    updateStatus();
    document.querySelector("#cloud-endpoint").value = pending?.endpoint || connection?.endpoint || window.WORKBENCH_CONFIG?.cloudEndpoint || "";
    document.querySelector("#cloud-token").value = pending?.token || "";
    if (pending) document.querySelector("#cloud-settings details").open = true;
  }
  window.WorkbenchCloud = { init, start, connect, push, render, request, async resolveModel(model) {
    if (model?.id !== "personal-cloud" || !connection) return model;
    await ensure();
    return { ...model, base_url: connection.endpoint + "/v1", api_key: connection.token };
  }, get autoPairing() { return trustedPending; }, get hasPending() { return !!pending; }, get connected() { return !!connection; }, get busy() { return active > 0; }, owns(url) { return !!connection && url.startsWith(connection.endpoint + "/"); } };
  document.querySelector("#btn-cloud-link-connect").addEventListener("click", async event => {
    const button = event.target; if (button.disabled) return; button.disabled = true;
    try {
      const input = document.querySelector("#cloud-link");
      const setup = await fromLink(input.value);
      input.value = "";
      await applyConnection(setup);
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  });
  document.querySelector("#btn-cloud-import").addEventListener("click", () => document.querySelector("#cloud-file").click());
  document.querySelector("#cloud-file").addEventListener("change", async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      if (file.size > 10000) throw new Error("连接配置文件过大");
      await applyConnection(JSON.parse(await file.text()));
    } catch (error) { toast(error.message, "error"); }
    finally { event.target.value = ""; }
  });
  document.querySelector("#btn-cloud-connect").addEventListener("click", async event => {
    const button = event.target; if (button.disabled) return; button.disabled = true;
    try {
      await applyConnection({ format: "content-workbench-connection", version: 1, kind: pending?.kind || connection?.kind || "local", endpoint: document.querySelector("#cloud-endpoint").value.trim(), token: document.querySelector("#cloud-token").value.trim() });
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  });
  document.querySelector("#btn-cloud-test").addEventListener("click", async event => {
    const button = event.target; if (button.disabled) return; button.disabled = true;
    try { if (pending && trustedPending) await applyConnection(pending); await check(); }
    catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  });
  document.querySelector("#btn-articles-reconnect").addEventListener("click", () => document.querySelector("#btn-cloud-test").click());
  window.addEventListener("online", () => { if (connection) start(); });
})();
