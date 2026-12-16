/* Markdown 在沙箱预览中显示；原始 HTML 关闭，样式值统一校验。 */
(() => {
  "use strict";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function content(article, typeset) {
    const s = WorkbenchStore.normalizeTypeset(typeset);
    const md = window.markdownit({ html: false, breaks: true });
    // 渲染后只操作 Markdown 文本节点，避免将用户 HTML 或属性当成代码。
    const doc = new DOMParser().parseFromString(md.render(article.body || ""), "text/html");
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const text of texts) {
      if (text.parentElement.closest("code, pre")) continue;
      const parts = text.textContent.split(/\+\+([^\n]+?)\+\+/g);
      if (parts.length < 2) continue;
      const fragment = doc.createDocumentFragment();
      parts.forEach((part, i) => { const el = i % 2 ? doc.createElement("u") : doc.createTextNode(part); if (i % 2) el.textContent = part; fragment.append(el); });
      text.replaceWith(fragment);
    }
    const heading = `font-size:${s.body_size + 1}px;line-height:1.5;margin:30px 0 14px;color:${s.text_color};`;
    const styles = {
      p: `font-size:${s.body_size}px;line-height:1.75;margin:0 0 20px;color:${s.text_color};`,
      h1: heading, h2: heading, h3: heading,
      blockquote: `margin:20px 0;padding:12px 14px;background:${s.quote_bg};border-radius:4px;`,
      ul: "padding-left:24px;", ol: "padding-left:24px;", li: "margin-bottom:8px;",
      a: "color:#576b95;overflow-wrap:anywhere;", img: "max-width:100%;height:auto;", pre: "overflow:auto;padding:12px;background:#f7f7f7;",
    };
    doc.body.querySelectorAll("*").forEach(el => {
      const tag = el.tagName.toLowerCase();
      if (styles[tag]) el.setAttribute("style", styles[tag]);
      if (tag === "h2") {
        if (s.h2_style === "accent") el.style.color = s.accent_color;
        if (s.h2_style === "leftbar") { el.style.borderLeft = `4px solid ${s.accent_color}`; el.style.paddingLeft = "12px"; }
        if (s.h2_style === "underline") { el.style.borderBottom = `2px solid ${s.accent_color}`; el.style.paddingBottom = "6px"; }
      }
      if (tag === "h3" && s.h3_style === "accent") el.style.color = s.accent_color;
    });
    return `<section style="font-size:${s.body_size}px;color:${s.text_color};line-height:1.75;overflow-wrap:anywhere;">${doc.body.innerHTML}<hr><p style="font-size:13px;color:#999;">本文由 AI 辅助创作与排版，内容仅供参考。</p></section>`;
  }
  function preview(article, typeset, account = "内容工作台") {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:;"><title>${escape(article.title)}</title></head><body style="margin:0;background:#f5f5f5;font-family:system-ui,sans-serif;"><main style="max-width:677px;margin:auto;background:white;padding:24px 20px;box-sizing:border-box;min-height:100vh;"><h1 style="font-size:22px;">${escape(article.title)}</h1><p style="color:#576b95;">${escape(account)}　${escape((article.created || "").slice(0, 10))}</p>${content(article, typeset)}</main></body></html>`;
  }
  window.WorkbenchRenderer = { content, preview };
})();
