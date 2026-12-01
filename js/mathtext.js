// ============================================================
// mathtext.js — formulas drawn properly wherever AI answers or explanations show them
//   (CFA Tutor, AI Learning Studio, Practice explanations)
//   • LaTeX \( … \), \[ … \], $$ … $$ and $ … $ → KaTeX: fractions with the numerator above the denominator,
//     raised powers, lowered indices, Greek letters, roots, sums. KaTeX (js/vendor/katex) loads when first needed;
//     a formula drawn before that shows its source and is redrawn as soon as KaTeX is there.
//   • a power typed with a caret in ordinary text — 3^n, (1 + r)^n, x^{n+1}, 10^(-3) — becomes a raised exponent.
// The pure part (caretSplit) is tested in tests/mathtext.test.js; md() and plain() need a browser.
// ============================================================
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MathText = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const KATEX_V = "0.19.1";

  // ---------- powers written with a caret ----------
  // The base is whatever stands right before the caret (a caret after a space or at the start stays as typed).
  // The exponent is {…}, (…) or a run of letters and digits (a leading minus and one decimal part allowed).
  const CARET = /\^(?:\{([^{}\n]{1,40})\}|\(([^()\n]{1,40})\)|(-?[\p{L}\p{N}]+(?:\.\p{N}+)?))/gu;
  function caretSplit(text) {
    const s = String(text == null ? "" : text), out = [];
    let last = 0, m;
    CARET.lastIndex = 0;
    while ((m = CARET.exec(s))) {
      const prev = s[m.index - 1];
      if (!prev || /\s/.test(prev) || prev === "^") continue;
      if (m.index > last) out.push({ text: s.slice(last, m.index) });
      out.push({ sup: (m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]).trim() });
      last = m.index + m[0].length;
    }
    if (last < s.length || !out.length) out.push({ text: s.slice(last) });
    return out;
  }

  // ---------- KaTeX ----------
  const doc = () => root.document;
  const OPTS = display => ({ displayMode: display, throwOnError: false, strict: "ignore", trust: false, maxSize: 30, maxExpand: 300 });
  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let loading = null;
  function load() {
    if (root.katex) return Promise.resolve(true);
    if (loading) return loading;
    const d = doc();
    if (!d) return Promise.resolve(false);
    loading = new Promise(res => {
      const l = d.createElement("link");
      l.rel = "stylesheet"; l.href = `js/vendor/katex/katex.min.css?v=${KATEX_V}`;
      const s = d.createElement("script");
      s.src = `js/vendor/katex/katex.min.js?v=${KATEX_V}`;
      s.onload = () => { upgrade(); fit(); res(true); };
      s.onerror = () => { loading = null; res(false); };
      d.head.append(l, s);
    });
    return loading;
  }
  function tex(m) {
    if (root.katex) {
      try { return root.katex.renderToString(m.tex, OPTS(m.display)); } catch (e) { /* show the source */ }
    } else load();
    return `<span class="math-pending" data-tex="${escHtml(m.tex)}" data-display="${m.display ? 1 : 0}"><code>${escHtml(m.tex)}</code></span>`;
  }
  // formulas put on the page while KaTeX was still loading
  function upgrade(scope) {
    const d = doc();
    if (!root.katex || !d) return;
    (scope || d).querySelectorAll(".math-pending").forEach(el => {
      try { el.outerHTML = root.katex.renderToString(el.getAttribute("data-tex") || "", OPTS(el.getAttribute("data-display") === "1")); }
      catch (e) { /* keep the source */ }
    });
  }

  // ---------- a formula wider than its box: made smaller to fit (down to 62 %), and scrolls beyond that ----------
  function fit(scope) {
    const d = doc();
    if (!d) return;
    (scope && scope.querySelectorAll ? scope : d).querySelectorAll(".katex-display").forEach(el => {
      const k = el.querySelector(".katex");
      if (!k) return;
      k.style.fontSize = ""; el.classList.remove("math-wide");
      const avail = el.clientWidth, need = el.scrollWidth;
      if (!avail || need <= avail + 1) return;
      const px = parseFloat(root.getComputedStyle(k).fontSize) || 16;
      k.style.fontSize = (px * Math.max(0.62, avail / need)).toFixed(2) + "px";
      if (el.scrollWidth > el.clientWidth + 1) el.classList.add("math-wide");
    });
  }
  // fitted again whenever formulas appear (answers stream in) or the window changes size
  let watching = false, queued = false;
  function watch() {
    const d = doc();
    if (watching || !d || !d.body || !root.MutationObserver) return;
    watching = true;
    const queue = () => { if (!queued) { queued = true; root.requestAnimationFrame(() => { queued = false; fit(); }); } };
    new root.MutationObserver(list => {
      if (list.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && (n.classList.contains("katex-display") || n.querySelector(".katex-display"))))) queue();
    }).observe(d.body, { childList: true, subtree: true });
    root.addEventListener("resize", queue);
  }

  // ---------- raised exponents in an HTML string (never inside code or a formula) ----------
  function polish(html) {
    const d = doc();
    if (!d || String(html).indexOf("^") < 0) return html;
    const t = d.createElement("template");
    t.innerHTML = html;
    const walker = d.createTreeWalker(t.content, 4 /* text nodes */), nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (n.nodeValue.indexOf("^") >= 0 && !(p && p.closest("code, pre, .katex, .math-pending"))) nodes.push(n);
    }
    nodes.forEach(node => {
      const parts = caretSplit(node.nodeValue);
      if (parts.length < 2) return;
      const frag = d.createDocumentFragment();
      parts.forEach(x => {
        if (x.sup == null) frag.appendChild(d.createTextNode(x.text));
        else { const s = d.createElement("sup"); s.className = "caret-sup"; s.textContent = x.sup; frag.appendChild(s); }
      });
      node.parentNode.replaceChild(frag, node);
    });
    return t.innerHTML;
  }

  // ---------- text → HTML ----------
  // markers: StudioCore.splitMath leaves \u0000n\u0001 (HTML parsing would drop a NUL), so they become private-use characters
  const MARK = /\u0000(\d+)\u0001/g, PUA = /(\d+)/g;
  function split(text) {
    const SC = root.StudioCore;
    const r = SC && SC.splitMath ? SC.splitMath(text) : { text: String(text == null ? "" : text), math: [] };
    return { text: r.text.replace(MARK, "$1"), math: r.math };
  }
  const put = (html, math) => html.replace(PUA, (_, i) => (math[+i] ? tex(math[+i]) : ""));
  // Markdown answers (the AI): mdToHtml escapes and formats the text, e.g. tutorMd
  function md(text, mdToHtml) {
    watch();
    const s = split(text);
    return put(polish(mdToHtml(s.text)), s.math);
  }
  // plain text (a student's message, an explanation): escape(…) escapes it, line breaks kept
  function plain(text, escape) {
    watch();
    const s = split(text);
    return put(polish(escape(s.text).replace(/\n/g, "<br>")), s.math);
  }

  return { KATEX_V, caretSplit, load, upgrade, polish, fit, md, plain };
});
