/* 个人云端连接。手机只保存专用访问凭据，不接触模型或微信的服务端密钥。 */
(() => {
  "use strict";
  const S = window.WorkbenchStore;
  let connection = null, pending = null, active = 0;
  function validate(input) {
    if (input?.format !== "content-workbench-connection" || input.version !== 1) throw new Error("不是工作台连接配置");
    const url = new URL(input.endpoint);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) throw new Error("云端地址必须使用 HTTPS");
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("请填写云端根地址，不包含路径或参数");
    if (typeof input.token !== "string" || input.token.length < 32 || input.token.length > 500) throw new Error("连接凭据无效");
    return { endpoint: url.origin, token: input.token, kind: input.kind === "local" ? "local" : "cloud" };
  }
  async function request(path, data, current = connection) {
    if (!current?.token) throw new Error("请先在「我的 → 模型与栏目」导入个人云端连接");
    active++;
    try {
      const response = await fetch(current.endpoint + path, {
        method: data === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${current.token}`, ...(data === undefined ? {} : { "Content-Type": "application/json" }) },
        body: data === undefined ? undefined : JSON.stringify(data), cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(180000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || `云端请求失败（${response.status}）`);
      return result;
    } catch (error) {
      if (error.name === "TimeoutError" || error.name === "AbortError") throw new Error("请求超时。推送可能已提交，请先检查公众号后台；重复点击会查询相同内容的提交记录");
      if (error instanceof TypeError) throw new Error(current.kind === "local" ? "无法连接电脑，请保持电脑和手机连接窗口开启；临时地址变化后请重新扫码" : "无法连接云端，请检查网络");
      throw error;
    } finally { active--; }
  }
  async function connect(input) {
    const current = validate(input);
    const profile = await request("/api/status", undefined, current);
    await S.change(data => {
      data.cloud = { ...current, kind: profile.kind === "local" ? "local" : current.kind };
      const model = { id: "personal-cloud", name: `GPT 6.1 SOL（${data.cloud.kind === "local" ? "电脑连接" : "个人云端"}）`, model: profile.model || "gpt-6.1-sol", base_url: current.endpoint + "/v1", api_key: current.token, api_type: "chat_completions" };
      data.models = [model, ...data.models.filter(m => m.id !== model.id)];
      data.account = profile.account || data.account;
    });
    connection = { ...current, kind: profile.kind === "local" ? "local" : current.kind };
    pending = null;
    return profile;
  }
  function fromLink(text) {
    let url, encoded;
    try {
      url = new URL(text.trim());
      encoded = new URLSearchParams(url.hash.slice(1)).get("setup");
      if (url.origin !== location.origin || url.pathname !== location.pathname || !encoded || encoded.length > 10000) throw new Error();
      const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const setup = JSON.parse(new TextDecoder().decode(bytes));
      validate(setup);
      return setup;
    } catch { throw new Error("请粘贴电脑二维码页生成的完整连接链接（包含 #setup=），无需填写微信 AppSecret"); }
  }
  async function applyConnection(setup) {
    await window.saveEditor();
    const profile = await connect(setup);
    await window.init();
    window.dispatchEvent(new Event("workbench:connected"));
    toast(profile.wechat ? "连接成功，可以返回文章库发送" : `已连接；${profile.wechat_message}`, profile.wechat ? "ok" : "info");
  }
  async function init() {
    connection = (await S.read()).cloud;
    if (!connection?.token) connection = null;
    const encoded = new URLSearchParams(location.hash.slice(1)).get("setup");
    if (!encoded) return;
    // 读取后立即去掉片段，避免连接凭据留在地址栏或分享链接中。
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const setup = JSON.parse(new TextDecoder().decode(bytes));
      const expected = window.WORKBENCH_CONFIG?.cloudEndpoint;
      if (!expected || new URL(setup.endpoint).origin !== expected) {
        pending = validate(setup);
        // 新电脑地址需用户点击连接，不能由任意链接静默更换模型服务。
        toast("电脑连接已填好，请在「我的 → 模型与栏目」核对地址后点保存并连接", "info");
        return;
      }
      const profile = await connect(setup);
      toast(profile.wechat ? "个人云端已连接，模型与微信推送已配置" : `云端已连接；${profile.wechat_message}`, profile.wechat ? "ok" : "info");
    } catch (error) { toast(error.message, "error"); }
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
    const data = await S.read();
    return request("/api/wechat/push", { mode, confirm_mass: mode === "mass", article: { title: article.title, digest: article.digest || "", content_html: WorkbenchRenderer.content(article, typeset), cover: cover(article, data.account) } });
  }
  function render() {
    const panel = document.querySelector("#cloud-settings");
    if (!panel) return;
    panel.classList.toggle("hidden", window.WORKBENCH_CONFIG?.mode !== "static");
    document.querySelector("#cloud-status").textContent = pending ? "请核对这是电脑刚生成的连接地址，再点保存并连接" : connection ? (connection.kind === "local" ? "电脑已配置连接 · 调用模型与推送时需保持电脑和连接窗口开启" : "个人云端已连接 · 模型与微信凭据保存在云端") : "导入电脑生成的连接配置，即可调用模型和推送公众号";
    document.querySelector("#cloud-endpoint").value = pending?.endpoint || connection?.endpoint || window.WORKBENCH_CONFIG?.cloudEndpoint || "";
    document.querySelector("#cloud-token").value = pending?.token || "";
    if (pending) document.querySelector("#cloud-settings details").open = true;
  }
  window.WorkbenchCloud = { init, connect, push, render, request, get hasPending() { return !!pending; }, get connected() { return !!connection; }, get busy() { return active > 0; }, owns(url) { return !!connection && url.startsWith(connection.endpoint + "/"); } };
  document.querySelector("#btn-cloud-link-connect").addEventListener("click", async event => {
    const button = event.target; if (button.disabled) return; button.disabled = true;
    try {
      const input = document.querySelector("#cloud-link");
      const setup = fromLink(input.value);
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
    try { const profile = await request("/api/status"); document.querySelector("#cloud-status").textContent = profile.wechat ? "公众号连接正常，可推送草稿；群发受微信接口权限和次数限制" : profile.wechat_message; }
    catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  });
})();
