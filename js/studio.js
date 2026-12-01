// ============================================================
// studio.js — AI Learning Studio (#/studio): a full-page AI tutor with five functions for the student
//   Giảng viên CFA · Giải bài tập · Tạo đề luyện tập · Phân tích năng lực · Huấn luyện viên
// Uses the CFA Tutor's Gemini key and fast engine (tutorRace in tutor.js); logic in studio-core.js.
// Saved per account, in this browser only:
//   localStorage cfaStudy_studio_<account>   conversations (pictures as small copies)
//   IndexedDB  cfaStudy_studio / docs        the student's documents as text passages (the files themselves are not kept)
//   DATA.aiSets / DATA.aiRun / DATA.aiTip    AI question sets (their questions are in DATA.questions, source "ai"),
//                                            the test in progress, the last coaching tip (part of the account backup)
// ============================================================
const SC = StudioCore;
const STUDIO_KEY = id => `cfaStudy_studio_${id}`;
const STUDIO_DB = "cfaStudy_studio";
const STUDIO_MAX_SETS = 20;
const STUDIO_PDF = "js/vendor/pdfjs/pdf.min.mjs?v=6.5.438", STUDIO_PDF_WORKER = "js/vendor/pdfjs/pdf.worker.min.mjs?v=6.5.438";
const STUDIO_KATEX = "0.19.1";
const STUDIO_GEN_SYS = "You write original CFA Level I practice questions for one student. Accuracy matters more than speed: check every fact and every number before you write it. Follow the JSON schema exactly.";
const STUDIO_CHECK_SYS = "You are an independent CFA Level I examiner checking a question set written by someone else. Solve every question yourself, carefully. Follow the JSON schema exactly.";
let STU = { profile: null, store: null, busy: false, abort: null, status: "", pending: [], docs: null, docsProfile: null, db: null,
  gen: null, tick: null, queue: null, docBusy: "", role: "teach" };

// ---------- conversations ----------
function stStore() {
  if (STU.store && STU.profile === PROFILES.active) return STU.store;
  STU.profile = PROFILES.active; STU.pending = []; STU.docs = null;
  let st = null;
  try { st = JSON.parse(localStorage.getItem(STUDIO_KEY(PROFILES.active)) || "null"); } catch (e) { st = null; }
  if (!st || !Array.isArray(st.chats)) st = { v: 1, chats: [], current: {}, role: "teach" };
  if (!st.current || typeof st.current !== "object") st.current = {};
  STU.store = st;
  return st;
}
function stSave() {
  const st = stStore();
  st.chats = SC.trimStore({ chats: st.chats }).chats;
  Object.keys(st.current).forEach(r => { if (!st.chats.some(c => c.id === st.current[r])) delete st.current[r]; });
  const put = () => localStorage.setItem(STUDIO_KEY(PROFILES.active), JSON.stringify(st));
  try { put(); return true; } catch (e) { /* full: drop the small pictures, oldest chats first */ }
  for (const c of [...st.chats].reverse()) {
    c.msgs.forEach(m => (m.imgs || []).forEach(x => { x.thumb = ""; }));
    try { put(); return true; } catch (e) { /* keep going */ }
  }
  toast("Không lưu được cuộc trò chuyện: bộ nhớ trình duyệt đã đầy.", "error");
  return false;
}
const stChats = role => stStore().chats.filter(c => c.role === role).sort((a, b) => (b.updated || 0) - (a.updated || 0));
function stChat(role) { const st = stStore(); return st.chats.find(c => c.id === st.current[role] && c.role === role) || null; }
function stNewChat(role) {
  const st = stStore(), c = { id: "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), role, title: "", created: Date.now(), updated: Date.now(), msgs: [], docs: [] };
  st.chats.unshift(c); st.current[role] = c.id;
  return c;
}
// an account is deleted or its data erased: its conversations, documents and CFA Tutor chat go too.
// Resolves when the documents are gone (callers that reload the page wait for it).
function studioClearProfile(id) {
  try { localStorage.removeItem(STUDIO_KEY(id)); localStorage.removeItem(`cfaStudy_tutorlog_${id}`); } catch (e) { /* ignore */ }
  if (STU.profile === id) { STU.store = null; STU.docs = null; STU.pending = []; }
  return stDb().then(db => new Promise(res => {
    const tx = db.transaction("docs", "readwrite"), req = tx.objectStore("docs").index("profile").openCursor(IDBKeyRange.only(id));
    req.onsuccess = () => { const cur = req.result; if (cur) { cur.delete(); cur.continue(); } };
    tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res();
  })).catch(() => { /* no database */ });
}
// "Reset all accounts": every conversation and the whole document database of this browser
async function studioClearAll() {
  studioProfileSwitch();
  try { Object.keys(localStorage).filter(k => k.startsWith("cfaStudy_studio_")).forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
  try { if (STU.db) (await STU.db).close(); } catch (e) { /* not open */ }
  STU.db = null;
  await new Promise(res => { try { const r = indexedDB.deleteDatabase(STUDIO_DB); r.onsuccess = r.onerror = r.onblocked = () => res(); } catch (e) { res(); } });
}
// another account takes over (switchProfile): stop what this one was doing, forget its state
function studioProfileSwitch() {
  if (STU.abort) STU.abort.abort();
  if (STU.gen && STU.gen.abort) STU.gen.abort.abort();
  clearInterval(STU.tick);
  Object.assign(STU, { gen: null, tick: null, store: null, docs: null, docsProfile: null, pending: [], queue: null, docChips: [] });
}
// saved data can come from an imported backup: only well-formed ids and numbers reach the page
const stId = x => (typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x) ? x : "");
const stNum = x => (Number.isFinite(+x) ? +x : 0);
const stLetter = x => (/^[ABC]$/.test(x) ? x : "?");

// ---------- the student's documents (IndexedDB) ----------
function stDb() {
  if (STU.db) return STU.db;
  STU.db = new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error("no-idb"));
    const r = indexedDB.open(STUDIO_DB, 1);
    r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains("docs")) db.createObjectStore("docs", { keyPath: "id" }).createIndex("profile", "profile"); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  STU.db.catch(() => { STU.db = null; });
  return STU.db;
}
async function stDocsLoad() {
  if (STU.docs && STU.docsProfile === PROFILES.active) return STU.docs;
  const profile = PROFILES.active, db = await stDb();
  const list = await new Promise((res, rej) => {
    const req = db.transaction("docs").objectStore("docs").index("profile").getAll(IDBKeyRange.only(profile));
    req.onsuccess = () => res(req.result || []); req.onerror = () => rej(req.error);
  });
  STU.docs = new Map(list.filter(d => d.profile === profile).sort((a, b) => b.added - a.added).map(d => [d.id, d]));
  STU.docsProfile = profile;
  return STU.docs;
}
async function stDocPut(doc) {
  const db = await stDb();
  await new Promise((res, rej) => { const tx = db.transaction("docs", "readwrite"); tx.objectStore("docs").put(doc); tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  if (doc.profile === PROFILES.active) (await stDocsLoad()).set(doc.id, doc);
}
async function stDocDelete(id) {
  const db = await stDb(), docs = await stDocsLoad(), d = docs.get(id);
  if (!d || d.profile !== PROFILES.active) return;
  await new Promise((res, rej) => { const tx = db.transaction("docs", "readwrite"); tx.objectStore("docs").delete(id); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  docs.delete(id);
  stStore().chats.forEach(c => { c.docs = (c.docs || []).filter(x => x !== id); });
  stSave();
}
async function stChatDocs(chat) {
  if (!chat || !(chat.docs || []).length) return [];
  try { const docs = await stDocsLoad(); return chat.docs.map(id => docs.get(id)).filter(Boolean); } catch (e) { return []; }
}
// text files: "pages" of about 3,000 characters, cut at a paragraph
function stTextPages(text) {
  const t = String(text || "").replace(/\r\n?/g, "\n"), pages = [];
  let i = 0;
  while (i < t.length) {
    let end = Math.min(t.length, i + 3000);
    if (end < t.length) { const cut = t.lastIndexOf("\n\n", end); if (cut > i + 1200) end = cut; }
    pages.push({ page: pages.length + 1, text: t.slice(i, end) });
    i = end;
  }
  return pages;
}
// PDF → text of each page, in the browser (pdf.js, loaded the first time it is needed). Nothing is uploaded.
async function stPdfText(file, onPage) {
  const pdfjs = await import(new URL(STUDIO_PDF, document.baseURI).href);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(STUDIO_PDF_WORKER, document.baseURI).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, disableFontFace: true, enableXfa: false });
  const pdf = await task.promise;
  const pages = [], n = Math.min(pdf.numPages, 2000);
  for (let p = 1; p <= n; p++) {
    const page = await pdf.getPage(p), tc = await page.getTextContent();
    let t = "";
    tc.items.forEach(it => { if (typeof it.str === "string") t += it.str + (it.hasEOL ? "\n" : " "); });
    pages.push({ page: p, text: t.replace(/[ \t]+/g, " ").trim() });
    page.cleanup();
    if (onPage) onPage(p, n);
  }
  try { await task.destroy(); } catch (e) { /* the worker is gone anyway */ }
  return pages;
}
async function stAddDocFile(file, role) {
  const profile = PROFILES.active;          // the document belongs to the account that added it, even if the reading takes long
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  if (file.size > 80 * 1024 * 1024) { toast("Tài liệu lớn hơn 80 MB. Hãy tách nhỏ file.", "error"); return null; }
  const name = String(file.name || (isPdf ? "document.pdf" : "notes.txt")).slice(0, 120);
  const paint = s => { STU.docBusy = s; const el = document.getElementById("st-docbusy"); if (el) { el.textContent = s; el.hidden = !s; } };
  paint(`Đang đọc ${name}…`);
  try {
    let pages;
    if (isPdf) {
      try { pages = await stPdfText(file, (p, n) => paint(`Đang đọc ${name}: trang ${p}/${n}`)); }
      catch (e) {
        const pw = e && e.name === "PasswordException";
        toast(pw ? "PDF này có mật khẩu. Hãy mở khóa rồi tải lên lại." : "Không đọc được file PDF này.", "error");
        return null;
      }
    } else pages = stTextPages(await file.text());
    const chars = pages.reduce((s, p) => s + p.text.length, 0);
    if (chars < Math.max(40, pages.length * 25)) {
      toast(isPdf ? "PDF này là ảnh quét, không có chữ để tìm. Hãy chụp trang cần hỏi và gửi ảnh." : "File không có nội dung chữ.", "error");
      return null;
    }
    const doc = { id: "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), profile, name, kind: isPdf ? "pdf" : "text",
      size: file.size, pages: pages.length, chars, chunks: SC.chunkPages(pages), added: Date.now() };
    await stDocPut(doc);
    if (PROFILES.active !== profile) return null;
    if (role) {
      const chat = stChat(role) || stNewChat(role);
      if (!chat.docs.includes(doc.id)) chat.docs.push(doc.id);
      chat.updated = Date.now(); stSave();
    }
    toast(`Đã thêm ${name} (${doc.pages} ${isPdf ? "trang" : "đoạn"}). Khi bạn hỏi, AI tìm đoạn liên quan trong tài liệu.`);
    return doc;
  } catch (e) {
    toast(e && e.message === "no-idb" ? "Trình duyệt này không lưu được tài liệu (IndexedDB bị tắt)." : "Không lưu được tài liệu.", "error");
    return null;
  } finally { paint(""); }
}

// ---------- pictures ----------
function stAddPicture(src) {
  if (STU.pending.length >= TutorCore.MAX_IMAGES) { toast(`Mỗi tin nhắn gửi được tối đa ${TutorCore.MAX_IMAGES} ảnh.`, "error"); return false; }
  const w = src.naturalWidth || src.videoWidth || src.width, h = src.naturalHeight || src.videoHeight || src.height;
  if (!w || !h) throw new Error("empty picture");
  const full = tutorDraw(src, w, h, TutorCore.IMAGE_MAX, 0.82), thumb = tutorDraw(src, w, h, TutorCore.THUMB_MAX, 0.6);
  const id = "i" + Date.now().toString(36) + (++TUTOR_IMG_N);
  TUTOR_IMG.set(id, { mime: "image/jpeg", data: full.split(",")[1] });
  STU.pending.push({ id, thumb });
  stPaintAttached();
  return true;
}
async function stAddFiles(files, role) {
  for (const f of [...files]) {
    if (/^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || "")) {
      try {
        let src;
        try { src = await createImageBitmap(f); } catch (e) { src = await tutorLoadImg(f); }
        const ok = stAddPicture(src);
        if (src.close) src.close();
        if (!ok) break;
      } catch (e) { toast("Không đọc được ảnh này. Thử ảnh PNG hoặc JPG.", "error"); }
    } else if (/\.(pdf|txt|md|csv)$/i.test(f.name || "") || /^(application\/pdf|text\/)/.test(f.type)) {
      if (await stAddDocFile(f, role)) stPaintAttached();
    } else toast(`Không dùng được file ${f.name}: chỉ ảnh, PDF, TXT, MD, CSV.`, "error");
  }
}
// one frame of a shared screen or window (e.g. the Question Bank open in another tab)
async function stShoot() {
  if (!tutorCanShoot()) return toast("Trình duyệt này không chụp được màn hình. Hãy chụp bằng máy rồi chọn ảnh.", "error");
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false, selfBrowserSurface: "exclude", surfaceSwitching: "exclude" }); }
  catch (e) { if (e && e.name !== "NotAllowedError" && e.name !== "AbortError") toast("Không chụp được màn hình.", "error"); return; }
  try {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    await v.play();
    for (let i = 0; i < 30 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 250));
    stAddPicture(v);
  } catch (e) { toast("Không chụp được màn hình.", "error"); }
  finally { stream.getTracks().forEach(t => t.stop()); }
}

// ---------- formulas (KaTeX, loaded with the page) ----------
function stKatex() {
  if (window.katex || STU.katexLoading) return;
  STU.katexLoading = true;
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = `js/vendor/katex/katex.min.css?v=${STUDIO_KATEX}`;
  const s = document.createElement("script");
  s.src = `js/vendor/katex/katex.min.js?v=${STUDIO_KATEX}`;
  s.onload = () => stRepaintAnswers();
  s.onerror = () => { STU.katexLoading = false; };
  document.head.append(l, s);
}
function stMd(text) {
  const { text: t, math } = SC.splitMath(text);
  return tutorMd(t).replace(SC.MATH_MARK, (_, n) => {
    const m = math[+n];
    if (!m) return "";
    if (window.katex) {
      try { return katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false, strict: "ignore", trust: false, maxSize: 30, maxExpand: 300 }); }
      catch (e) { /* show the source */ }
    }
    return `<code class="st-tex">${esc(m.tex)}</code>`;
  });
}

// ---------- the student's data ----------
function stCtx(mode) {
  let weak = [];
  try {
    const W = weakStats();
    weak = TOPICS.map(t => ({ t, s: W.topic[t.id] })).filter(x => x.s.answered >= 5).sort((a, b) => a.s.pct - b.s.pct).slice(0, 3).map(x => `${x.t.name} (${x.s.pct}% of ${x.s.answered})`);
  } catch (e) { /* no stats yet */ }
  const c = countdownInfo();
  return { name: activeProfile().name, today: todayStr(), examDate: DATA.settings.examDate, daysLeft: c.daysLeft, mode, scopeAll: tutorCfg().scope === "all", weak };
}
function stWeek(d) {
  const t = new Date(d + "T12:00:00"); if (isNaN(t)) return "";
  const day = (t.getDay() + 6) % 7; t.setDate(t.getDate() - day + 3);
  const y = t.getFullYear(), first = new Date(y, 0, 4), wk = 1 + Math.round(((t - first) / 864e5 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return `${y}-W${String(wk).padStart(2, "0")}`;
}
function stMinutes() {
  const log = (DATA.coach && DATA.coach.log) || {}, t = todayStr(), sum = days => Object.entries(log).filter(([d]) => !days || d > addDays(t, -days)).reduce((s, [, m]) => s + (+m || 0), 0);
  return { last7: sum(7), last30: sum(30), total: sum(0) };
}
function stAnalystData() {
  const W = weakStats(), c = countdownInfo(), levels = {}, weeks = {};
  DATA.questions.forEach(q => (q.attempts || []).forEach(a => {
    const name = (typeof LEVELS === "object" && LEVELS[q.level]) || q.level || "other";
    const l = levels[name] || (levels[name] = { answered: 0, right: 0 }); l.answered++; if (a.correct) l.right++;
    const k = stWeek(a.date); if (!k) return;
    const w = weeks[k] || (weeks[k] = { week: k, answered: 0, right: 0 }); w.answered++; if (a.correct) w.right++;
  }));
  let coach = null;
  try {
    if (typeof HT !== "undefined" && DATA.coach && DATA.coach.v === 2) {
      const an = HT.analysis();
      coach = { topics: {}, errors: (an.errors && an.errors.types) || {} };
      Object.entries(an.topics || {}).forEach(([k, v]) => { if (v && v.n) coach.topics[k] = { acc: v.acc || 0, n: v.n, trend: v.trend && v.trend.status && v.trend.status !== "insufficient" ? v.trend.status : "" }; });
    }
  } catch (e) { coach = null; }
  return { examDate: DATA.settings.examDate, daysLeft: c.daysLeft, mistakesOpen: DATA.questions.filter(q => q.inMistakeLog).length,
    topics: TOPICS.map(t => ({ id: t.id, name: t.name, weight: t.weight, answered: W.topic[t.id].answered, right: W.topic[t.id].right })),
    levels, weeks: Object.values(weeks).sort((a, b) => (a.week < b.week ? -1 : 1)).slice(-8),
    mocks: (DATA.mocks || []).slice(-6).map(m => ({ date: m.date, name: m.name, correct: m.correct, total: m.total })), coach, minutes: stMinutes() };
}
function stCoachData() {
  const c = countdownInfo(), today = todayStr();
  const d = { today, examDate: DATA.settings.examDate, daysLeft: c.daysLeft, hasPlan: false, minutes: stMinutes(), mistakes: DATA.questions.filter(q => q.inMistakeLog).length };
  try { d.flashDue = typeof todayQueue === "function" ? todayQueue().length : null; } catch (e) { d.flashDue = null; }
  try {
    if (typeof HT !== "undefined" && DATA.coach && DATA.coach.profile && DATA.coach.v === 2) {
      const p = HT.plan();
      if (p) {
        d.hasPlan = true;
        const day = p.days.find(x => x.date === today), end = addDays(today, 7);
        d.todayTasks = (day ? day.tasks : []).map(t => ({ label: HT.label(t), min: t.min, status: t.status }));
        const next = p.days.filter(x => x.date > today && x.date <= end).flatMap(x => x.tasks);
        d.week = { tasks: next.length, minutes: next.reduce((s, t) => s + (t.min || 0), 0) };
        d.missed = HT.missedTasks().map(t => HT.label(t));
      }
    }
  } catch (e) { d.hasPlan = false; }
  try { d.weak = stCtx("fast").weak; } catch (e) { d.weak = []; }
  return d;
}

// ---------- asking ----------
function stContents(chat, mode, docs) {
  const msgs = chat.msgs, out = [];
  msgs.forEach((m, i) => {
    const nx = msgs[i + 1];
    if (m.role === "user") { if (!(nx && (nx.error || nx.void))) out.push(m); }
    else if (m.text && !m.error && !m.void) out.push(m);
  });
  let list = out.slice(-TutorCore.MODES[mode].historyMessages);
  while (list.length && list[0].role !== "user") list = list.slice(1);
  let left = TutorCore.SENT_IMAGES;
  const pics = list.map(() => []);
  for (let i = list.length - 1; i >= 0; i--) (list[i].imgs || []).forEach(im => {
    const d = TUTOR_IMG.get(im.id);
    if (d && left > 0) { left--; pics[i].push({ inlineData: { mimeType: d.mime, data: d.data } }); }
  });
  const users = list.filter(m => m.role === "user"), last = users[users.length - 1], prev = users[users.length - 2];
  const ctx = docs.length && last ? SC.docContext(docs, `${last.text} ${prev ? prev.text : ""}`) : { text: "", passages: [] };
  const clip = (t, n) => (t.length > n ? t.slice(0, n) + " …" : t);
  return {
    passages: ctx.passages,
    contents: list.map((m, i) => {
      let text = m.text;
      if (i === list.length - 1) {
        text = SC.decorateUserText(text);
        if (m.data) text += `\n\n${m.data}`;
        if (ctx.text) text = `${ctx.text}\n\nStudent's question: ${text}`;
      } else {
        text = clip(text, m.role === "user" ? 2500 : 1500);
        if (m.data) text += `\n\n${m.data}`;
      }
      if (m.imgs && m.imgs.length && !pics[i].length) text += "\n(The student attached a picture here, but it is no longer available.)";
      return { role: m.role === "user" ? "user" : "model", parts: [...pics[i], { text }] };
    })
  };
}
// extra: { data, fresh, title }
async function stSend(role, text, extra) {
  extra = extra || {};
  if (STU.busy) return;
  if (!tutorCfg().key) { toast("Cần khóa Gemini trước (cài một lần trong CFA Tutor).", "error"); return; }
  text = String(text || "").trim();
  const pend = STU.pending;
  if (!text && !pend.length && !extra.data) return;
  let chat = extra.fresh ? null : stChat(role);
  if (!chat) {
    const keepDocs = (stChat(role) || {}).docs || [];
    chat = stNewChat(role);
    if (extra.fresh && keepDocs.length) chat.docs = [...keepDocs];
  }
  if (!text) text = pend.length > 1 ? "Giải thích giúp mình nội dung các ảnh này." : "Giải thích giúp mình nội dung trong ảnh này.";
  const m = { role: "user", text, ts: Date.now() };
  if (pend.length) { m.imgs = pend.map(x => ({ id: x.id, thumb: x.thumb })); STU.pending = []; }
  if (extra.data) m.data = extra.data;
  const docs = await stChatDocs(chat);
  if (docs.length) m.docs = docs.map(d => d.name);
  STU.sentAt = Date.now();
  chat.msgs.push(m);
  if (!chat.title) chat.title = SC.chatTitle(extra.title || text);
  chat.updated = Date.now();
  await stAnswer(role, chat);
}
function stRetry(role) {
  const chat = stChat(role);
  if (STU.busy || !chat) return;
  const last = chat.msgs[chat.msgs.length - 1];
  if (!last || last.role !== "model") return;
  chat.msgs.pop();
  stAnswer(role, chat);
}
async function stAnswer(role, chat) {
  const reply = { role: "model", text: "", model: "", ts: Date.now() }, profile = PROFILES.active;
  chat.msgs.push(reply);
  STU.busy = true; STU.abort = new AbortController(); STU.status = "Đang kết nối Gemini…";
  stRenderPage(role);
  const mode = tutorMode(), docs = await stChatDocs(chat), { contents, passages } = stContents(chat, mode, docs), t0 = performance.now();
  try {
    const res = await tutorRace(contents, { mode, sys: SC.systemPrompt(role, Object.assign(stCtx(mode), { hasDocs: docs.length > 0 })), signal: STU.abort.signal,
      onStatus: s => { STU.status = s; stPaintStatus(); },
      onWinner: model => { reply.model = model; reply.ms = Math.round(performance.now() - t0); },
      onText: t => { reply.text = t; stPaintLast(); } });
    reply.model = res.model; reply.mode = mode;
    if (reply.ms == null) reply.ms = Math.round(performance.now() - t0);
    reply.text = res.out.text;
    if (!res.out.text) { reply.error = true; reply.retry = true; reply.text = ["BLOCKED", "SAFETY"].includes(res.out.finish) ? "Google chặn câu trả lời này. Thử hỏi theo cách khác nhé." : "Không nhận được câu trả lời. Bấm Thử lại."; }
    else if (res.out.finish === "MAX_TOKENS") reply.text += "\n\n*(Câu trả lời bị cắt — gõ “tiếp tục” để viết tiếp.)*";
    if (!reply.error && passages.length) reply.src = [...new Map(passages.map(p => [`${p.doc}|${p.page}`, { doc: p.doc, page: p.page }])).values()].slice(0, 8);
    if (role === "coach" && !reply.error && PROFILES.active === profile) {
      const plain = reply.text.replace(/\\[\[\]()]/g, "").replace(/[#*_`>|]/g, "").replace(/\n{2,}/g, "\n").trim();
      DATA.aiTip = { date: todayStr(), text: plain.slice(0, 600) };
      saveData();
    }
  } catch (err) {
    if (err.byUser || err.name === "AbortError") { reply.retry = true; if (!reply.text) { reply.text = "*(Đã dừng.)*"; reply.void = true; } }
    else if (err.partial) { reply.retry = true; reply.text += "\n\n*(Gemini bị ngắt giữa chừng — bấm Thử lại để trả lời lại.)*"; }
    else { reply.error = true; reply.retry = true; reply.text = tutorErrText(err, false, err.tried || 0); }
  }
  STU.busy = false; STU.abort = null; STU.status = "";
  if (PROFILES.active !== profile) return;                   // the account changed meanwhile: its conversation is not touched
  chat.updated = Date.now();
  stSave();
  if (currentRoute()[0] === "studio" && ["teach", "solve", "analyst", "coach"].includes(STU.role)) stRenderPage(STU.role);
}

// ---------- AI question sets ----------
const stSets = () => (DATA.aiSets = (Array.isArray(DATA.aiSets) ? DATA.aiSets : []).filter(s => s && stId(s.id) && Array.isArray(s.qids))
  .map(s => (Array.isArray(s.results) ? s : Object.assign(s, { results: [] }))));
function stRun() {
  const r = DATA.aiRun;
  if (!r) return null;
  const ok = stId(r.set) && ["practice", "test"].includes(r.mode) && r.answers && typeof r.answers === "object" && Array.isArray(r.flags) && Number.isFinite(+r.i);
  if (!ok) { DATA.aiRun = null; return null; }
  r.i = Math.floor(+r.i); r.checked = r.checked && typeof r.checked === "object" ? r.checked : {};
  Object.keys(r.answers).forEach(k => { if (!/^[ABC]$/.test(r.answers[k])) delete r.answers[k]; });
  return r;
}
const stSet = id => stSets().find(s => s.id === id) || null;
const stSetQuestions = set => (set ? set.qids.map(id => DATA.questions.find(q => q.id === id)).filter(Boolean) : []);
async function stGenerate(o) {
  if (STU.gen && STU.gen.running) return;
  if (!tutorCfg().key) return toast("Cần khóa Gemini trước (cài một lần trong CFA Tutor).", "error");
  const t = topicById(o.topic), m = o.module ? MODULES.find(x => x.id === o.module) : null;
  if (!t) return;
  const nGen = Math.min(18, o.n + 3), abort = new AbortController(), profile = PROFILES.active;
  const still = () => { if (PROFILES.active !== profile) throw Object.assign(new Error("account changed"), { name: "AbortError", byUser: true }); };
  STU.gen = { running: true, step: 1, made: 0, nGen, n: o.n, abort, status: "", error: "" };
  stPaintGen();
  const onStatus = s => { if (STU.gen) { STU.gen.status = s; stPaintGen(); } };
  try {
    let passages = "", docName = "";
    if (o.doc) {
      const d = (await stDocsLoad()).get(o.doc);
      if (d) { passages = SC.docContext([d], `${t.name} ${m ? m.title : ""}`, 6000).text; docName = d.name; }
    }
    still();
    const prompt = SC.examPrompt({ n: nGen, topic: t.name, module: m ? `${m.id} ${m.title}` : "", level: o.level, passages });
    const res = await tutorRace([{ role: "user", parts: [{ text: prompt }] }], { mode: "deep", sys: STUDIO_GEN_SYS, signal: abort.signal, firstTokenMs: 120000, hedgeMs: 30000,
      gen: { responseMimeType: "application/json", responseSchema: SC.examSchema(), maxOutputTokens: 16384 },
      onStatus, onText: tx => { if (STU.gen) { STU.gen.made = Math.min(nGen, SC.countStems(tx)); stPaintGen(); } } });
    still();
    const j = SC.parseJSONLoose(res.out.text);
    let list = j && (Array.isArray(j) ? j : j.questions);
    if (!Array.isArray(list)) list = SC.partialQuestions(res.out.text);       // cut off (MAX_TOKENS): keep the complete ones
    const { questions } = SC.cleanQuestions(list);
    if (!questions.length) throw new Error("AI không trả về câu hỏi hợp lệ. Bấm Tạo đề để thử lại.");
    STU.gen.step = 2; STU.gen.status = ""; stPaintGen();
    const ver = await tutorRace([{ role: "user", parts: [{ text: SC.verifyPrompt(questions) }] }], { mode: "deep", sys: STUDIO_CHECK_SYS, signal: abort.signal, avoid: res.model, firstTokenMs: 120000, hedgeMs: 30000,
      gen: { responseMimeType: "application/json", responseSchema: SC.verifySchema(), maxOutputTokens: 8192 }, onStatus });
    still();
    const vj = SC.parseJSONLoose(ver.out.text);
    const { kept, dropped } = SC.agree(questions, vj && (Array.isArray(vj) ? vj : vj.answers));
    if (!kept.length) throw new Error("Không câu nào qua bước giải lại độc lập. Bấm Tạo đề để thử lại, hoặc đổi độ khó.");
    still();
    const final = kept.slice(0, o.n).map(q => SC.shuffleChoices(q));
    const set = stSaveSet(final, { ...o, topicName: t.name, moduleTitle: m ? m.title : "", asked: nGen, valid: questions.length, dropped: dropped.length, model: res.model, checker: ver.model, doc: docName });
    STU.gen = null;
    toast(`Đã tạo ${set.n} câu đã kiểm tra${dropped.length ? ` (loại ${dropped.length} câu AI giải lại không khớp)` : ""}.`);
    // start it only from the generator page itself, and never over a test in progress
    if (stOnExamList() && !stRun()) stStartRun(set.id, o.mode);
    else if (stOnExamList()) stRenderPage("exam");
  } catch (e) {
    if (PROFILES.active !== profile) return;                 // another account now: nothing of this run is kept or shown
    const stopped = e && (e.byUser || e.name === "AbortError");
    const msg = e && e.status != null ? tutorErrText(e, false, e.tried || 0) : (e && e.message) || "Không tạo được đề.";
    STU.gen = stopped ? null : { running: false, error: msg };
    if (stOnExamList()) stRenderPage("exam");
    else if (!stopped) toast(`Tạo đề: ${msg}`, "error");
  }
}
function stSaveSet(qs, o) {
  const id = "ai" + Date.now().toString(36);
  const qids = qs.map(q => {
    const qid = makeId("q");
    DATA.questions.push(normalizeQuestion({ id: qid, topic: o.topic, chapter: o.module || null, los: q.los || "", level: o.level,
      question: q.stem, choices: { A: q.A, B: q.B, C: q.C }, answer: q.answer, explanation: q.explanation, whyNot: q.whyNot, trap: q.trap, calc: q.calc,
      source: "ai", aiSet: id, createdAt: todayStr() }));
    return qid;
  });
  const set = { id, created: Date.now(), topic: o.topic, topicName: o.topicName, module: o.module || "", moduleTitle: o.moduleTitle || "", level: o.level, n: qids.length, qids,
    asked: o.asked, valid: o.valid, dropped: o.dropped, model: o.model, checker: o.checker, doc: o.doc || "", results: [] };
  stSets().unshift(set);
  while (stSets().length > STUDIO_MAX_SETS) stDeleteSet(stSets()[stSets().length - 1].id, true);
  saveData();
  return set;
}
function stDeleteSet(id, quiet) {
  const set = stSet(id);
  if (!set) return;
  DATA.questions = DATA.questions.filter(q => !(q.source === "ai" && q.aiSet === id));
  DATA.aiSets = stSets().filter(s => s.id !== id);
  if (DATA.aiRun && DATA.aiRun.set === id) DATA.aiRun = null;
  if (!quiet) saveData();
}
function stGo(hash) {
  if (location.hash === hash) renderStudio(...hash.replace(/^#\/studio\/?/, "").split("/").filter(Boolean));
  else location.hash = hash;
}
function stStartRun(setId, mode) {
  const set = stSet(setId);
  if (!set) return;
  DATA.aiRun = { set: setId, mode: mode === "test" ? "test" : "practice", i: 0, answers: {}, checked: {}, flags: [], started: Date.now(),
    deadline: mode === "test" ? Date.now() + SC.minutesFor(set.n) * 60000 : null };
  saveData();
  stGo(`#/studio/exam/run/${setId}`);
}
function studioTestRunning() { const r = DATA && stRun(); return !!(r && r.mode === "test" && currentRoute()[0] === "studio" && currentRoute()[2] === "run"); }
const stOnExamList = () => { const r = currentRoute(); return r[0] === "studio" && r[1] === "exam" && !r[2]; };
function stFinish(auto) {
  const run = stRun(), set = run && stSet(run.set);
  clearInterval(STU.tick); STU.tick = null;
  if (!run || !set) { DATA.aiRun = null; saveData(); return; }
  const qs = stSetQuestions(set);
  if (run.mode === "test") qs.forEach(q => recordAnswer(q, run.answers[q.id] || null));     // practice answers were recorded one by one
  const sc = SC.score(qs, run.answers);
  set.results.push({ date: todayStr(), mode: run.mode, right: sc.right, answered: sc.answered, total: sc.total, secs: Math.round((Date.now() - run.started) / 1000), answers: run.answers });
  if (set.results.length > 10) set.results.splice(0, set.results.length - 10);
  DATA.aiRun = null;
  saveData();
  if (auto) toast("Hết giờ — bài đã tự nộp.");
  if (currentRoute()[0] === "studio") stGo(`#/studio/exam/result/${set.id}`);
}
function stTick() {
  const run = stRun();
  if (!run || !run.deadline) { clearInterval(STU.tick); STU.tick = null; return; }
  const left = run.deadline - Date.now(), el = document.getElementById("st-timer");
  if (left <= 0) { stFinish(true); return; }
  if (el) { const s = Math.ceil(left / 1000); el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; el.classList.toggle("low", s <= 60); }
}

// ---------- page ----------
function renderStudio(a, b, c) {
  const st = stStore();
  stKatex();
  if (a === "docs") { STU.role = "docs"; return stRenderPage("docs"); }
  const role = SC.ROLES.some(r => r.id === a) ? a : (SC.ROLES.some(r => r.id === st.role) ? st.role : "teach");
  STU.role = role;
  if (st.role !== role) { st.role = role; stSave(); }
  if (role === "exam") {
    if (b === "run" && c) {
      const run = stRun();
      if (!run || run.set !== c || !stSet(c)) { location.replace("#/studio/exam"); return; }
      if (run.deadline && run.deadline <= Date.now()) return stFinish(true);
      return stRenderPage("exam", { run: c });
    }
    if (b === "result" && c && stSet(c)) {
      const run = stRun();
      if (run && run.set === c && run.mode === "test") { location.replace(`#/studio/exam/run/${c}`); return; }   // no answers during the test
      return stRenderPage("exam", { result: c });
    }
    return stRenderPage("exam");
  }
  if (b === "go" && (role === "analyst" || role === "coach")) { STU.queue = { role, auto: true }; try { history.replaceState(null, "", `#/studio/${role}`); } catch (e) { /* ignore */ } }
  else if (b && stStore().chats.some(x => x.id === b && x.role === role)) st.current[role] = b;
  stRenderPage(role);
}
function stRenderPage(role, o) {
  o = o || {};
  if (role === "docs" || ["teach", "solve", "exam", "analyst", "coach"].includes(role)) STU.role = role;
  const cfg = tutorCfg();
  const html = `
      <aside class="st-side">
        <div class="st-brand"><div class="kicker">CFA Intelligence</div><h1>AI Learning Studio</h1></div>
        <nav class="st-roles" aria-label="Chức năng AI">
          ${SC.ROLES.map(r => `<a class="st-role${r.id === role ? " on" : ""}" href="#/studio/${r.id}"${r.id === role ? ' aria-current="page"' : ""}>${icon(r.icon, 18)}<span><strong>${r.name}</strong><small>${r.en}</small></span></a>`).join("")}
          <a class="st-role${role === "docs" ? " on" : ""}" href="#/studio/docs"${role === "docs" ? ' aria-current="page"' : ""}>${icon("layers", 18)}<span><strong>Tài liệu của tôi</strong><small>PDF · TXT cho AI đọc</small></span></a>
        </nav>
        ${["teach", "solve", "analyst", "coach"].includes(role) ? stChatListHtml(role) : ""}
      </aside>
      <section class="st-main" id="st-main">
        ${!cfg.key ? stNoKeyHtml() : role === "docs" ? stDocsHtml() : role === "exam" ? stExamHtml(o) : stChatHtml(role)}
      </section>`;
  // redraws inside the page keep the same container, so the page-enter animation runs only when arriving
  const root = view.querySelector(":scope > .st");
  if (root && !ROUTE_ENTER) root.innerHTML = html; else view.innerHTML = `<div class="st">${html}</div>`;
  stBind(role, o);
  if (role === "docs" && cfg.key) stFillDocs();
  if (["teach", "solve", "analyst", "coach"].includes(role) && cfg.key) stFillDocChips(role);
  if (o.run) { stTick(); if (stRun() && stRun().deadline && !STU.tick) STU.tick = setInterval(stTick, 1000); }
  const q = STU.queue;
  if (q && q.role === role && cfg.key && !STU.busy) {
    STU.queue = null;
    if (q.auto) { const btn = document.querySelector('[data-st="brief"]'); if (btn && !btn.disabled) btn.click(); }
    else stSend(role, q.text, { fresh: true, title: q.title });
  }
}
const stWhen = t => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleDateString("vi-VN", { day: "numeric", month: "numeric" }) + " " + d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }); };
function stChatListHtml(role) {
  const list = stChats(role), cur = stChat(role);
  return `<details class="st-chats" ${list.length && !tutorMobile() ? "open" : ""}>
    <summary><span>Cuộc trò chuyện (${list.length})</span></summary>
    <button class="btn btn-sm btn-secondary st-newchat" data-st="new">${icon("plus", 14)} Cuộc trò chuyện mới</button>
    ${list.length ? `<ul>${list.map(c => `<li class="${cur && c.id === cur.id ? "on" : ""}">
      <a href="#/studio/${role}/${esc(c.id)}"${cur && c.id === cur.id ? ' aria-current="true"' : ""}><span>${esc(c.title || "Cuộc trò chuyện mới")}</span><small>${stWhen(c.updated)} · ${c.msgs.filter(m => m.role === "user").length} câu hỏi</small></a>
      <button class="icon-btn" data-st="del" data-v="${esc(c.id)}" aria-label="Xóa cuộc trò chuyện ${esc(c.title || "")}" title="Xóa">${icon("x", 14)}</button></li>`).join("")}</ul>` : `<p class="text-3 small">Chưa có cuộc trò chuyện nào.</p>`}
  </details>`;
}
function stNoKeyHtml() {
  return `<div class="st-empty card">
    <div class="tt-hello-mark">${tutorOwlSvg("owl-hello")}</div>
    <h2>Cần khóa Gemini một lần</h2>
    <p>AI Learning Studio dùng chung khóa Gemini với CFA Tutor (miễn phí từ Google AI Studio). Khóa chỉ lưu trong trình duyệt này.</p>
    <div class="st-actions"><button class="btn btn-primary" data-st="setup">Cài khóa trong CFA Tutor</button><button class="btn btn-secondary" data-st="reload">Đã cài xong — tải lại</button></div>
  </div>`;
}
function stModeHtml() {
  const deep = tutorMode() === "deep";
  return `<button class="st-mode" data-st="mode" title="${deep ? "Kỹ: suy nghĩ nhiều hơn, giải thích đủ 7 bước (chậm hơn). Bấm để chuyển sang Nhanh." : "Nhanh: trả lời ngắn gọn, bắt đầu ngay. Bấm để chuyển sang Kỹ."}">${deep ? "🎯 Kỹ" : "⚡ Nhanh"}</button>`;
}
function stChatHtml(role) {
  const r = SC.roleById(role), chat = stChat(role), msgs = chat ? chat.msgs : [];
  return `
    <header class="st-head">
      <div><div class="kicker">${r.en}</div><h2>${r.name}</h2><p>${r.tagline}</p></div>
      <div class="st-tools">${stModeHtml()}</div>
    </header>
    ${role === "analyst" || role === "coach" ? stDataCardHtml(role) : ""}
    <div class="st-log" id="st-log" aria-live="polite">
      ${msgs.length ? msgs.map((m, i) => stMsgHtml(role, chat, m, i)).join("") : role === "teach" || role === "solve" ? `
        <div class="st-hello"><p>${role === "teach" ? "Hỏi bất kỳ khái niệm CFA Level I nào. Bấm 🎯 Kỹ để có bài giảng đủ 7 bước." : "Gõ hoặc dán đề bài, hoặc gửi ảnh chụp bài toán."}</p>
          <div class="tt-suggest">${r.starters.map(s => `<button class="tt-chip" data-st="ask" data-v="${esc(s)}">${esc(s)}</button>`).join("")}</div></div>` : ""}
    </div>
    ${stComposerHtml(role)}`;
}
function stDataCardHtml(role) {
  if (role === "analyst") {
    const d = stAnalystData(), b = SC.analystBrief(d), tot = d.topics.reduce((s, t) => ({ a: s.a + t.answered, r: s.r + t.right }), { a: 0, r: 0 });
    const none = !b.answers && !d.mocks.length;
    return `<section class="card st-data">
      <div class="st-data-head"><div><h3>Dữ liệu thật của bạn</h3><p class="text-2 small">${none ? "Chưa có câu trả lời nào để phân tích." : `${tot.a} câu đã làm · đúng ${tot.a ? Math.round(tot.r / tot.a * 100) : 0}% · ${d.mistakesOpen} lỗi sai chờ làm lại · ${d.mocks.length} bài thi thử`}${!none && !b.enough ? " · còn ít dữ liệu, AI sẽ nói rõ phần nào chưa đủ" : ""}</p></div>
        <button class="btn btn-primary" data-st="brief" ${none || STU.busy ? "disabled" : ""}>${icon("pulse", 16)} Phân tích năng lực</button></div>
      ${none ? `<p class="small">Làm vài câu ở <a href="#/practice">Practice</a>, <a href="#/qbank">Question Bank</a> hoặc một bài của <a href="#/coach">Hoa Tiêu</a> rồi quay lại.</p>` :
        `<details><summary>Xem dữ liệu sẽ gửi cho AI</summary><pre class="st-pre">${esc(b.text)}</pre></details>`}
    </section>`;
  }
  const d = stCoachData(), b = SC.coachBrief(d), left = (d.todayTasks || []).filter(t => t.status === "todo");
  return `<section class="card st-data">
    <div class="st-data-head"><div><h3>Dữ liệu thật của bạn</h3><p class="text-2 small">${d.hasPlan ? `Hoa Tiêu hôm nay: ${(d.todayTasks || []).length - left.length}/${(d.todayTasks || []).length} nhiệm vụ xong · ${(d.missed || []).length} nhiệm vụ trễ` : "Chưa có lộ trình Hoa Tiêu — AI sẽ gợi ý kế hoạch đơn giản cho hôm nay"} · ${d.minutes.last7} phút học 7 ngày qua</p></div>
      <button class="btn btn-primary" data-st="brief" ${STU.busy ? "disabled" : ""}>${icon("target", 16)} Lời khuyên hôm nay</button></div>
    <details><summary>Xem dữ liệu sẽ gửi cho AI</summary><pre class="st-pre">${esc(b.text)}</pre></details>
  </section>`;
}
function stMsgHtml(role, chat, m, i) {
  const lastIdx = chat.msgs.length - 1;
  if (m.role === "user") {
    const pics = (m.imgs || []).map(x => /^data:image\//.test(x.thumb || "") ? `<img class="tt-img" src="${x.thumb}" alt="Ảnh đính kèm">` : `<span class="tt-img tt-img-gone">${icon("image", 18)}</span>`).join("");
    return `<div class="tt-msg tt-user">
      ${(m.docs || []).length ? `<div class="tt-ctx-tag">${icon("layers", 12)} ${m.docs.map(esc).join(", ")}</div>` : ""}
      ${pics ? `<div class="tt-imgs">${pics}</div>` : ""}
      <div class="tt-bubble">${esc(m.text).replace(/\n/g, "<br>")}</div>
      ${m.data ? `<details class="st-sent"><summary>Dữ liệu đã gửi kèm</summary><pre class="st-pre">${esc(m.data)}</pre></details>` : ""}</div>`;
  }
  const live = STU.busy && i === lastIdx, typing = live && !m.text;
  const meta = !live && m.model && m.ms != null && !m.error ? `<div class="tt-meta">${m.mode === "deep" ? "🎯" : "⚡"} ${tutorSecs(m.ms)} · ${esc(m.model)} · AI có thể sai</div>` : "";
  const src = !live && (m.src || []).length ? `<div class="st-src">${icon("layers", 12)} Nguồn: ${m.src.map(s => `<span>${esc(s.doc)}${s.page ? `, tr. ${s.page}` : ""}</span>`).join("")}</div>` : "";
  const retry = !live && m.retry && i === lastIdx ? `<button class="btn btn-sm btn-secondary tt-retry" data-st="retry">${icon("next", 14)} Thử lại</button>` : "";
  const follow = !STU.busy && i === lastIdx && !m.error && !m.void && m.text && SC.FOLLOWUPS[role]
    ? `<div class="st-follow">${SC.FOLLOWUPS[role].map(([l, t]) => `<button class="tt-chip" data-st="ask" data-v="${esc(t)}">${esc(l)}</button>`).join("")}</div>` : "";
  return `<div class="tt-msg tt-bot${m.error ? " tt-error" : ""}" data-i="${i}">
    <div class="tt-bubble st-md">${typing ? `<span class="tt-typing"><i></i><i></i><i></i></span><span class="tt-status" id="st-status">${esc(STU.status || "")}</span>` : stMd(m.text)}</div>
    ${meta}${src}${retry}${follow}</div>`;
}
function stComposerHtml(role) {
  const r = SC.roleById(role), busy = STU.busy;
  return `<div class="st-compose">
    <div class="st-docbusy" id="st-docbusy" ${STU.docBusy ? "" : "hidden"}>${esc(STU.docBusy)}</div>
    <div class="st-attached" id="st-attached"></div>
    <div class="tt-menu st-menu" id="st-menu" role="menu" hidden>
      <button type="button" role="menuitem" data-st="pick">${icon("image", 18)}<span><strong>Ảnh hoặc tài liệu</strong><small>Ảnh, PDF, TXT, MD, CSV từ máy của bạn${tutorCanShoot() ? "" : " (trên điện thoại: thư viện ảnh hoặc camera)"}</small></span></button>
      ${tutorCanShoot() ? `<button type="button" role="menuitem" data-st="shot">${icon("monitor", 18)}<span><strong>Chụp màn hình</strong><small>Chọn tab hoặc cửa sổ đang mở câu hỏi</small></span></button>` : ""}
      <div class="st-menu-docs" id="st-menu-docs"></div>
      <p>Dán ảnh (Ctrl+V) hoặc kéo thả file vào đây cũng được. Tài liệu chỉ lưu trong trình duyệt này.</p>
    </div>
    <input type="file" id="st-file" accept="image/*,.pdf,.txt,.md,.csv,application/pdf,text/plain,text/markdown,text/csv" multiple hidden>
    <div class="tt-row">
      <button type="button" class="tt-attach" data-st="attach" aria-label="Đính kèm ảnh, tài liệu hoặc chụp màn hình" aria-haspopup="menu" aria-expanded="false" title="Ảnh · tài liệu · chụp màn hình" ${busy ? "disabled" : ""}>${icon("image", 20)}</button>
      <textarea id="st-input" class="input" rows="1" placeholder="${esc(r.placeholder || "Nhập câu hỏi…")}" ${busy ? "disabled" : ""}></textarea>
      ${busy ? `<button class="btn btn-secondary tt-send" data-st="stop" aria-label="Dừng">${icon("stop", 18)}</button>` : `<button class="btn btn-primary tt-send" data-st="send" aria-label="Gửi">${icon("send", 18)}</button>`}
    </div>
  </div>`;
}
async function stFillDocChips(role) {
  const chat = stChat(role);
  let docs = [];
  try { docs = await stDocsLoad(); } catch (e) { docs = new Map(); }
  const att = document.getElementById("st-attached"), menu = document.getElementById("st-menu-docs");
  if (!att) return;
  const on = new Set((chat && chat.docs) || []);
  STU.docChips = [...on].map(id => docs.get(id)).filter(Boolean);
  stPaintAttached();
  if (menu) menu.innerHTML = docs.size ? `<div class="st-menu-label">Tài liệu của tôi — bấm để dùng trong cuộc trò chuyện này</div>${[...docs.values()].slice(0, 12).map(d => `
    <button type="button" class="st-doc-toggle${on.has(d.id) ? " on" : ""}" data-st="doc" data-v="${esc(d.id)}" aria-pressed="${on.has(d.id)}">${icon(on.has(d.id) ? "check" : "layers", 16)}<span>${esc(d.name)}<small>${stNum(d.pages)} ${d.kind === "pdf" ? "trang" : "đoạn"}</small></span></button>`).join("")}` : "";
}
function stPaintAttached() {
  const box = document.getElementById("st-attached");
  if (!box) return;
  const docs = STU.docChips || [];
  box.innerHTML = docs.map(d => `<span class="st-docchip" title="AI tìm đoạn liên quan trong tài liệu này">${icon("layers", 14)}<span>${esc(d.name)}</span><button type="button" data-st="undoc" data-v="${esc(d.id)}" aria-label="Bỏ tài liệu ${esc(d.name)}">${icon("x", 12)}</button></span>`).join("")
    + STU.pending.map((x, i) => `<span class="tt-thumb"><img src="${x.thumb}" alt="Ảnh ${i + 1}"><button type="button" class="tt-thumb-x" data-st="unimg" data-v="${x.id}" aria-label="Bỏ ảnh ${i + 1}">${icon("x", 12)}</button></span>`).join("");
  box.hidden = !box.innerHTML;
}
function stPaintStatus() { const el = document.getElementById("st-status"); if (el) el.textContent = STU.status || ""; }
let stPaintQueued = false;
function stPaintLast() {
  if (stPaintQueued) return;
  stPaintQueued = true;
  requestAnimationFrame(() => {
    stPaintQueued = false;
    const chat = stChat(STU.role), log = document.getElementById("st-log");
    if (!chat || !log) return;
    const i = chat.msgs.length - 1, el = log.querySelector(`.tt-msg[data-i="${i}"] .tt-bubble`);
    if (!el) return;
    const stick = log.getBoundingClientRect().bottom - window.innerHeight < 120;
    el.innerHTML = stMd(chat.msgs[i].text);
    if (stick) el.scrollIntoView({ block: "end" });
  });
}
function stRepaintAnswers() {
  const chat = stChat(STU.role);
  if (!chat) return;
  document.querySelectorAll("#st-log .tt-bot[data-i]").forEach(el => {
    const m = chat.msgs[+el.dataset.i], b = el.querySelector(".tt-bubble");
    if (m && b && m.text && !(STU.busy && +el.dataset.i === chat.msgs.length - 1)) b.innerHTML = stMd(m.text);
  });
}

// ---------- the question generator, the test, the results ----------
function stExamHtml(o) {
  if (o.run) return stRunHtml();
  if (o.result) return stResultHtml(stSet(o.result));
  const g = STU.gen, f = STU.genForm || (STU.genForm = { topic: TOPICS[0].id, module: "", n: 10, level: "exam", mode: "practice", doc: "" });
  const mods = modulesOf(f.topic), sets = stSets();
  const seg = (name, list, cur) => `<div class="segmented" data-seg="${name}">${list.map(([k, v]) => `<button type="button" data-st="seg" data-k="${name}" data-v="${k}" class="${String(cur) === String(k) ? "active" : ""}">${v}</button>`).join("")}</div>`;
  return `
    <header class="st-head"><div><div class="kicker">AI Exam Generator</div><h2>Tạo đề luyện tập</h2><p>${SC.roleById("exam").tagline}</p></div></header>
    ${stRun() && stSet(stRun().set) ? `<div class="callout warning section">${icon("clock", 18)}<div style="flex:1">Bạn đang làm dở một bài ${stRun().mode === "test" ? "kiểm tra" : "luyện tập"} AI.</div><a class="btn btn-primary btn-sm" href="#/studio/exam/run/${esc(stRun().set)}">Tiếp tục</a></div>` : ""}
    <section class="card st-gen">
      <div class="form-grid">
        <label class="field"><span class="field-label">Môn</span><select class="select" id="st-topic">${TOPICS.map(t => `<option value="${t.id}" ${t.id === f.topic ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
        <label class="field"><span class="field-label">Learning module</span><select class="select" id="st-module"><option value="">Cả môn</option>${mods.map(m => `<option value="${m.id}" ${m.id === f.module ? "selected" : ""}>${esc(m.id)} · ${esc(m.title)}</option>`).join("")}</select></label>
        <div class="field"><span class="field-label">Số câu</span>${seg("n", [[5, "5"], [10, "10"], [15, "15"]], f.n)}</div>
        <div class="field"><span class="field-label">Độ khó</span>${seg("level", Object.entries(SC.LEVELS).map(([k, v]) => [k, v.vi]), f.level)}</div>
        <div class="field full"><span class="field-label">Cách làm</span>${seg("mode", [["practice", "Luyện tập — xem lời giải sau mỗi câu"], ["test", `Kiểm tra — có giờ (${SC.minutesFor(f.n)} phút), đáp án sau khi nộp`]], f.mode)}</div>
        <label class="field full" id="st-docpick-wrap" hidden><span class="field-label">Dựa trên tài liệu của tôi (không bắt buộc)</span><select class="select" id="st-docpick"><option value="">Không — theo curriculum</option></select></label>
      </div>
      <div class="st-gen-foot">
        <p class="text-3 small">AI viết ${Math.min(18, f.n + 3)} câu, một model khác giải lại từng câu; chỉ giữ câu có đáp án khớp. Câu hỏi vào ngân hàng Practice của tài khoản (nhãn AI) và kết quả cập nhật thống kê.</p>
        <button class="btn btn-primary" data-st="gen" ${g && g.running ? "disabled" : ""}>${icon("check", 16)} Tạo đề</button>
      </div>
      <div class="st-progress" id="st-progress">${stGenHtml()}</div>
    </section>
    <section class="st-sets">
      <h3>Bộ đề đã tạo (${sets.length})</h3>
      ${sets.length ? sets.map(s => {
        const last = s.results[s.results.length - 1], id = esc(s.id), testing = stRun() && stRun().set === s.id && stRun().mode === "test";
        const lr = last ? stNum(last.right) : 0, lt = last ? Math.max(1, stNum(last.total)) : 1;
        return `<article class="card st-set">
          <div class="st-set-main"><strong>${esc(s.topicName || s.topic)}${s.moduleTitle ? ` · ${esc(s.moduleTitle)}` : ""}</strong>
            <span class="text-2 small">${stNum(s.n)} câu · ${esc((SC.LEVELS[s.level] || {}).vi || String(s.level || ""))} · ${stWhen(s.created)}${s.doc ? ` · từ ${esc(s.doc)}` : ""} · đã kiểm tra bởi ${esc(s.checker || "AI")}</span>
            ${last ? `<span class="small">Lần gần nhất: <strong>${lr}/${lt}</strong> (${Math.round(lr / lt * 100)}%) · ${last.mode === "test" ? "kiểm tra" : "luyện tập"}</span>` : `<span class="text-3 small">Chưa làm</span>`}</div>
          <div class="st-set-act">
            <button class="btn btn-sm btn-primary" data-st="take" data-v="${id}" data-m="practice">Luyện tập</button>
            <button class="btn btn-sm btn-secondary" data-st="take" data-v="${id}" data-m="test">${icon("clock", 14)} Kiểm tra</button>
            ${last && !testing ? `<a class="btn btn-sm btn-ghost" href="#/studio/exam/result/${id}">Xem lại</a>` : ""}
            <button class="icon-btn" data-st="delset" data-v="${id}" aria-label="Xóa bộ đề" title="Xóa bộ đề và các câu của nó">${icon("x", 16)}</button>
          </div></article>`;
      }).join("") : `<p class="text-3 small">Chưa có bộ đề nào. Chọn môn rồi bấm Tạo đề.</p>`}
    </section>`;
}
function stGenHtml() {
  const g = STU.gen;
  if (!g) return "";
  if (!g.running) return g.error ? `<div class="callout danger">${icon("alert", 18)}<div>${esc(g.error)}</div></div>` : "";
  const steps = [["1", g.step > 1 ? "Đã viết câu hỏi" : `Đang viết câu hỏi… ${g.made ? `(${g.made}/${g.nGen})` : ""}`], ["2", g.step > 2 ? "Đã giải lại" : g.step === 2 ? "Model khác đang giải lại từng câu để kiểm tra…" : "Giải lại độc lập để kiểm tra"], ["3", "Lưu bộ đề và bắt đầu"]];
  return `<ol class="st-steps">${steps.map(([n, t], i) => `<li class="${g.step > i + 1 ? "done" : g.step === i + 1 ? "now" : ""}"><span>${g.step > i + 1 ? icon("check", 14) : n}</span>${esc(t)}</li>`).join("")}</ol>
    <div class="st-gen-status"><span class="tt-typing"><i></i><i></i><i></i></span><span>${esc(g.status || "Đề có giải thích chi tiết nên thường mất 20–60 giây.")}</span><button class="btn btn-sm btn-ghost" data-st="genstop">Hủy</button></div>`;
}
function stPaintGen() { const el = document.getElementById("st-progress"); if (el) el.innerHTML = stGenHtml(); const b = document.querySelector('[data-st="gen"]'); if (b) b.disabled = !!(STU.gen && STU.gen.running); }
function stQText(s) { return esc(s).replace(/\n/g, "<br>"); }
function stRunHtml() {
  const run = stRun(), set = run && stSet(run.set), qs = stSetQuestions(set);
  if (!qs.length) return `<p>Bộ đề không còn câu hỏi.</p>`;
  run.i = Math.min(Math.max(run.i, 0), qs.length - 1);
  const q = qs[run.i], picked = run.answers[q.id] || null, test = run.mode === "test", checked = !test && run.checked[q.id];
  const choice = L => {
    let cls = "choice";
    if (checked) { if (L === q.answer) cls += " correct"; else if (L === picked) cls += " wrong"; } else if (L === picked) cls += " selected";
    return `<button class="${cls}" data-st="choose" data-v="${L}" role="radio" aria-checked="${L === picked}" ${checked ? "disabled" : ""}><span class="letter">${L}</span><span class="choice-text">${stQText(q.choices[L])}</span></button>`;
  };
  const done = Object.keys(run.answers).length;
  return `
    <header class="st-head st-run-head">
      <div><div class="kicker">${test ? "Kiểm tra" : "Luyện tập"} · AI · ${esc(set.topicName || set.topic)}</div><h2>Câu ${run.i + 1}/${qs.length}</h2></div>
      <div class="st-tools">${test ? `<span class="st-timer" id="st-timer" role="timer" aria-label="Thời gian còn lại">--:--</span><button class="btn btn-sm btn-ghost" data-st="quit" title="Đồng hồ vẫn chạy; hết giờ bài tự nộp">Rời trang (giờ vẫn chạy)</button>` : `<button class="btn btn-sm btn-ghost" data-st="quit">Tạm dừng</button>`}</div>
    </header>
    ${test ? `<nav class="st-grid" aria-label="Danh sách câu">${qs.map((x, i) => `<button class="${i === run.i ? "cur " : ""}${run.answers[x.id] ? "ans " : ""}${run.flags.includes(x.id) ? "flag" : ""}" data-st="jump" data-v="${i}" aria-label="Câu ${i + 1}${run.answers[x.id] ? ", đã trả lời" : ""}${run.flags.includes(x.id) ? ", đã đánh dấu" : ""}">${i + 1}</button>`).join("")}</nav>` : ""}
    <article class="card st-q">
      <p class="st-stem">${stQText(q.question)}</p>
      <div class="choices" role="radiogroup" aria-label="Các lựa chọn">${["A", "B", "C"].map(choice).join("")}</div>
      ${checked ? stExplainHtml(q, picked) : ""}
      <div class="st-q-foot">
        ${test ? `<button class="btn btn-secondary" data-st="prev" ${run.i ? "" : "disabled"}>${icon("prev", 16)} Trước</button>
          <button class="btn btn-ghost" data-st="flag">${icon("flag", 16)} ${run.flags.includes(q.id) ? "Bỏ đánh dấu" : "Đánh dấu"}</button>
          ${run.i < qs.length - 1 ? `<button class="btn btn-primary" data-st="next">Câu sau ${icon("next", 16)}</button>` : `<button class="btn btn-primary" data-st="submit">Nộp bài (${done}/${qs.length})</button>`}`
        : checked ? `<button class="btn btn-primary" data-st="next">${run.i < qs.length - 1 ? `Câu tiếp ${icon("next", 16)}` : "Xem kết quả"}</button>`
          : `<button class="btn btn-primary" data-st="check" ${picked ? "" : "disabled"}>Kiểm tra đáp án</button>`}
      </div>
    </article>
    ${test ? `<p class="text-3 small">Đáp án và lời giải chỉ hiện sau khi nộp bài. Hết giờ bài tự nộp. CFA Tutor tạm ẩn trong lúc làm bài.</p><div class="st-actions"><button class="btn btn-secondary" data-st="submit">Nộp bài (${done}/${qs.length} câu đã trả lời)</button></div>` : ""}`;
}
function stExplainHtml(q, picked) {
  const ans = stLetter(q.answer), ok = picked === ans;
  return `<div class="st-explain ${picked ? (ok ? "ok" : "bad") : "skip"}">
    <strong>${picked ? (ok ? "Đúng" : `Sai — đáp án đúng là ${ans}`) : `Chưa trả lời — đáp án đúng là ${ans}`}</strong>
    <div class="st-md">${stMd(q.explanation)}</div>
    ${q.whyNot ? `<p><strong>Vì sao các lựa chọn khác sai:</strong> ${esc(q.whyNot)}</p>` : ""}
    ${q.trap ? `<p><strong>Bẫy:</strong> ${esc(q.trap)}</p>` : ""}
    ${q.calc ? `<p><strong>BA II Plus:</strong> <code>${esc(q.calc)}</code></p>` : ""}
    <p class="text-3 small">Câu hỏi do AI tạo và đã được giải lại độc lập; vẫn có thể sai. Thấy sai, hãy hỏi Giải bài tập.</p>
  </div>`;
}
function stResultHtml(set) {
  const res = set.results[set.results.length - 1], qs = stSetQuestions(set);
  if (!res) return `<p>Chưa có kết quả.</p>`;
  const answers = res.answers && typeof res.answers === "object" ? res.answers : {}, pick = id => (/^[ABC]$/.test(answers[id]) ? answers[id] : null);
  const right = stNum(res.right), total = Math.max(1, stNum(res.total)), secs = Math.max(0, Math.round(stNum(res.secs))), id = esc(set.id);
  return `
    <header class="st-head"><div><div class="kicker">Kết quả · ${res.mode === "test" ? "Kiểm tra" : "Luyện tập"} · AI</div><h2>${right}/${total} câu đúng (${Math.round(right / total * 100)}%)</h2>
      <p>${esc(set.topicName || set.topic)}${set.moduleTitle ? ` · ${esc(set.moduleTitle)}` : ""} · ${Math.floor(secs / 60)} phút ${secs % 60} giây · ${stNum(res.answered)}/${total} câu đã trả lời</p></div>
      <div class="st-tools"><a class="btn btn-sm btn-secondary" href="#/studio/exam">Danh sách bộ đề</a></div></header>
    <div class="st-actions"><button class="btn btn-primary" data-st="take" data-v="${id}" data-m="practice">Luyện tập lại</button><button class="btn btn-secondary" data-st="take" data-v="${id}" data-m="test">${icon("clock", 14)} Kiểm tra lại</button><a class="btn btn-ghost" href="#/practice">Practice → Mistakes</a></div>
    ${qs.map((q, i) => `<article class="card st-q st-review">
      <div class="kicker">Câu ${i + 1}</div>
      <p class="st-stem">${stQText(q.question)}</p>
      <div class="choices">${["A", "B", "C"].map(L => `<div class="choice${L === q.answer ? " correct" : L === pick(q.id) ? " wrong" : ""}"><span class="letter">${L}</span><span class="choice-text">${stQText(q.choices[L])}</span></div>`).join("")}</div>
      ${stExplainHtml(q, pick(q.id))}
      <button class="btn btn-sm btn-secondary" data-st="askq" data-v="${esc(q.id)}">${icon("chat", 14)} Hỏi AI về câu này</button>
    </article>`).join("")}`;
}

// ---------- documents page ----------
function stDocsHtml() {
  return `
    <header class="st-head"><div><div class="kicker">My documents</div><h2>Tài liệu của tôi</h2>
      <p>Tải lên ghi chú, tóm tắt hoặc tài liệu CFA bạn có quyền dùng (PDF, TXT, MD, CSV). Chữ trong tài liệu được tách ngay trong trình duyệt và chỉ lưu ở đây, cho tài khoản này; khi bạn hỏi, chỉ những đoạn liên quan được gửi tới Gemini.</p></div></header>
    <div class="st-actions"><label class="btn btn-primary">${icon("upload", 16)} Tải tài liệu lên<input type="file" id="st-docfile" accept=".pdf,.txt,.md,.csv,application/pdf,text/plain,text/markdown,text/csv" multiple hidden></label></div>
    <div class="st-docbusy" id="st-docbusy" ${STU.docBusy ? "" : "hidden"}>${esc(STU.docBusy)}</div>
    <div id="st-doclist" class="st-doclist"><p class="text-3 small">Đang tải…</p></div>
    <section class="card st-search"><h3>Tìm trong tài liệu</h3>
      <div class="tt-row"><input class="input" id="st-q" placeholder="Ví dụ: modified duration, LIFO, money-weighted return"><button class="btn btn-secondary" data-st="search">Tìm</button></div>
      <div id="st-hits"></div></section>`;
}
async function stFillDocs() {
  const box = document.getElementById("st-doclist");
  let docs;
  try { docs = await stDocsLoad(); } catch (e) { if (box) box.innerHTML = `<p class="small">Trình duyệt này không lưu được tài liệu (IndexedDB bị tắt hoặc đang ở chế độ ẩn danh).</p>`; return; }
  if (!box) return;
  const kb = n => n > 1048576 ? `${(n / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
  box.innerHTML = docs.size ? [...docs.values()].map(d => `<article class="card st-doc">
      <span class="st-doc-ico">${icon("layers", 18)}</span>
      <div><strong>${esc(d.name)}</strong><span class="text-2 small">${d.kind === "pdf" ? "PDF" : "Văn bản"} · ${stNum(d.pages)} ${d.kind === "pdf" ? "trang" : "đoạn"} · ${(d.chunks || []).length} đoạn tìm kiếm · ${kb(stNum(d.size))} · thêm ${stWhen(d.added)}</span></div>
      <button class="icon-btn" data-st="docdel" data-v="${esc(d.id)}" aria-label="Xóa tài liệu ${esc(d.name)}" title="Xóa">${icon("x", 16)}</button></article>`).join("")
    : `<p class="text-3 small">Chưa có tài liệu nào.</p>`;
}

// ---------- events ----------
function stBind(role, o) {
  const root = view.querySelector(".st");
  if (!root) return;
  root.onclick = async e => {
    const b = e.target.closest("[data-st]");
    if (!e.target.closest("#st-menu, .tt-attach")) { const m = document.getElementById("st-menu"); if (m && !m.hidden) { m.hidden = true; const a = root.querySelector('[data-st="attach"]'); if (a) a.setAttribute("aria-expanded", "false"); } }
    if (!b || b.disabled) return;
    const act = b.dataset.st, v = b.dataset.v;
    const ta = document.getElementById("st-input");
    if (act === "setup") { if (typeof tutorOpen === "function") tutorOpen(); }
    else if (act === "reload") stRenderPage(role, o);
    else if (act === "mode") { const c = tutorCfg(); c.mode = tutorMode() === "deep" ? "fast" : "deep"; tutorSaveCfg(c); toast(c.mode === "deep" ? "Chế độ Kỹ: đủ các bước, chậm hơn" : "Chế độ Nhanh: ngắn gọn, bắt đầu ngay"); stRenderPage(role, o); }
    else if (act === "new") { stNewChat(role); stSave(); stRenderPage(role); }
    else if (act === "del") {
      if (!await confirmDialog({ title: "Xóa cuộc trò chuyện?", message: "Cuộc trò chuyện này sẽ bị xóa khỏi trình duyệt.", confirmText: "Xóa", danger: true })) return;
      const st = stStore(); st.chats = st.chats.filter(c => c.id !== v); if (st.current[role] === v) delete st.current[role]; stSave(); stRenderPage(role);
    }
    else if (act === "send") { if (ta) stSend(role, ta.value); }
    else if (act === "stop") { if (STU.abort && Date.now() - (STU.sentAt || 0) > 600) STU.abort.abort(); }   // not the second click of a double click on Send
    else if (act === "retry") stRetry(role);
    else if (act === "ask") stSend(role, v);
    else if (act === "brief") {
      if (role === "analyst") stSend("analyst", "Phân tích năng lực của mình dựa trên dữ liệu này.", { data: SC.analystBrief(stAnalystData()).text, fresh: true, title: `Phân tích ngày ${todayStr()}` });
      else stSend("coach", "Cho mình lời khuyên học tập cho hôm nay và tuần này.", { data: SC.coachBrief(stCoachData()).text, fresh: true, title: `Lời khuyên ngày ${todayStr()}` });
    }
    else if (act === "attach") { const m = document.getElementById("st-menu"); if (m) { m.hidden = !m.hidden; b.setAttribute("aria-expanded", String(!m.hidden)); } }
    else if (act === "pick") { const f = document.getElementById("st-file"); if (f) f.click(); }
    else if (act === "shot") stShoot();
    else if (act === "unimg") { TUTOR_IMG.delete(v); STU.pending = STU.pending.filter(x => x.id !== v); stPaintAttached(); }
    else if (act === "doc" || act === "undoc") {
      let chat = stChat(role);
      if (!chat) { if (act === "undoc") return; chat = stNewChat(role); }
      chat.docs = chat.docs || [];
      if (act === "doc" && !chat.docs.includes(v)) chat.docs.push(v); else chat.docs = chat.docs.filter(x => x !== v);
      stSave(); stFillDocChips(role);
    }
    // documents page
    else if (act === "docdel") {
      if (!await confirmDialog({ title: "Xóa tài liệu?", message: "Tài liệu sẽ bị xóa khỏi trình duyệt này và khỏi mọi cuộc trò chuyện.", confirmText: "Xóa", danger: true })) return;
      await stDocDelete(v); stFillDocs(); toast("Đã xóa tài liệu");
    }
    else if (act === "search") stSearchDocs();
    // generator, test, results
    else if (act === "seg") { STU.genForm[b.dataset.k] = b.dataset.k === "n" ? +v : v; stRenderPage("exam"); }
    else if (act === "gen") stGenerate({ ...STU.genForm });
    else if (act === "genstop") { if (STU.gen && STU.gen.abort) STU.gen.abort.abort(); }
    else if (act === "take") {
      if (stRun() && stRun().set !== v && stSet(stRun().set) && !await confirmDialog({ title: "Bỏ bài đang làm dở?", message: "Bạn đang làm dở một bộ đề AI khác. Bắt đầu bộ này sẽ bỏ bài đó.", confirmText: "Bắt đầu" })) return;
      stStartRun(v, b.dataset.m);
    }
    else if (act === "delset") {
      if (!await confirmDialog({ title: "Xóa bộ đề?", message: "Bộ đề và các câu hỏi AI của nó sẽ bị xóa (kể cả lịch sử làm bài của các câu đó).", confirmText: "Xóa", danger: true })) return;
      stDeleteSet(v); stRenderPage("exam"); toast("Đã xóa bộ đề");
    }
    else if (act === "choose") stRunAction("pick", v);
    else if (["prev", "next", "jump", "flag", "check", "submit", "quit"].includes(act)) stRunAction(act, v);
    else if (act === "askq") {
      const q = DATA.questions.find(x => x.id === v), set = o.result && stSet(o.result), res = set && set.results[set.results.length - 1];
      if (!q) return;
      const picked = res && res.answers ? res.answers[q.id] : null;
      STU.queue = { role: "solve", title: `Câu AI: ${q.question.slice(0, 40)}`,
        text: `${q.question}\nA. ${q.choices.A}\nB. ${q.choices.B}\nC. ${q.choices.C}\n\nĐáp án của bộ đề: ${q.answer}.${picked ? ` Mình chọn ${picked}.` : ""} Giải giúp mình từng bước${picked && picked !== q.answer ? `, vì sao ${picked} sai` : ""}, và kiểm tra xem đáp án có đúng không.` };
      location.hash = "#/studio/solve";
    }
  };
  const ta = document.getElementById("st-input");
  if (ta) {
    const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 200) + "px"; };
    ta.oninput = grow;
    ta.onfocus = tutorWarm;
    ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); stSend(role, ta.value); } };
    if (!STU.busy && !tutorMobile()) ta.focus({ preventScroll: true });
  }
  const fi = document.getElementById("st-file");
  if (fi) fi.onchange = () => { const fs = [...fi.files]; fi.value = ""; const m = document.getElementById("st-menu"); if (m) m.hidden = true; if (fs.length) stAddFiles(fs, role).then(() => stFillDocChips(role)); };
  const df = document.getElementById("st-docfile");
  if (df) df.onchange = async () => { const fs = [...df.files]; df.value = ""; for (const f of fs) await stAddDocFile(f, null); stFillDocs(); };
  const sq = document.getElementById("st-q");
  if (sq) sq.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); stSearchDocs(); } };
  const main = document.getElementById("st-main");
  if (main && ["teach", "solve", "analyst", "coach"].includes(role)) {
    const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
    main.onpaste = e => { const fs = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fs.length && !STU.busy) { e.preventDefault(); stAddFiles(fs, role).then(() => stFillDocChips(role)); } };
    main.ondragover = e => { if (hasFiles(e) && !STU.busy) { e.preventDefault(); main.classList.add("drop"); } };
    main.ondragleave = e => { if (!main.contains(e.relatedTarget)) main.classList.remove("drop"); };
    main.ondrop = e => { main.classList.remove("drop"); if (hasFiles(e) && !STU.busy) { e.preventDefault(); stAddFiles(e.dataTransfer.files, role).then(() => stFillDocChips(role)); } };
  }
  // generator form selects
  const tp = document.getElementById("st-topic");
  if (tp) tp.onchange = () => { STU.genForm.topic = tp.value; STU.genForm.module = ""; stRenderPage("exam"); };
  const md = document.getElementById("st-module");
  if (md) md.onchange = () => { STU.genForm.module = md.value; };
  const dp = document.getElementById("st-docpick");
  if (dp) stDocsLoad().then(docs => {
    if (!docs.size) return;
    dp.innerHTML += [...docs.values()].map(d => `<option value="${d.id}" ${d.id === STU.genForm.doc ? "selected" : ""}>${esc(d.name)}</option>`).join("");
    document.getElementById("st-docpick-wrap").hidden = false;
    dp.onchange = () => { STU.genForm.doc = dp.value; };
  }).catch(() => { /* no documents */ });
}
function stRunAction(act, v) {
  const run = stRun(), set = run && stSet(run.set), qs = stSetQuestions(set);
  if (!run || !qs.length) return;
  const q = qs[run.i];
  if (act === "pick") { if (!/^[ABC]$/.test(v) || (run.mode === "practice" && run.checked[q.id])) return; run.answers[q.id] = v; }
  else if (act === "check") { if (!run.answers[q.id] || run.checked[q.id]) return; run.checked[q.id] = true; recordAnswer(q, run.answers[q.id]); }
  else if (act === "next") { if (run.i < qs.length - 1) run.i++; else if (run.mode === "practice") return stFinish(false); }
  else if (act === "prev") run.i = Math.max(0, run.i - 1);
  else if (act === "jump") run.i = Math.min(qs.length - 1, Math.max(0, +v));
  else if (act === "flag") run.flags = run.flags.includes(q.id) ? run.flags.filter(x => x !== q.id) : run.flags.concat(q.id);
  else if (act === "quit") { saveData(); location.hash = "#/studio/exam"; return; }
  else if (act === "submit") {
    const left = qs.filter(x => !run.answers[x.id]).length;
    confirmDialog({ title: "Nộp bài?", message: left ? `Còn ${left} câu chưa trả lời; câu bỏ trống tính là sai.` : "Bạn đã trả lời hết các câu.", confirmText: "Nộp bài" })
      .then(ok => { if (ok && DATA.aiRun === run) stFinish(false); });
    return;
  }
  saveData();
  stRenderPage("exam", { run: run.set });
}
async function stSearchDocs() {
  const inp = document.getElementById("st-q"), out = document.getElementById("st-hits");
  if (!inp || !out) return;
  const q = inp.value.trim();
  if (!q) { out.innerHTML = ""; return; }
  let docs;
  try { docs = [...(await stDocsLoad()).values()]; } catch (e) { docs = []; }
  const all = [];
  docs.forEach(d => SC.docPassages(d).forEach(p => all.push(p)));
  const hits = SC.retrieve(all, q, { k: 8, budget: 12000 }).sort((a, b) => b.score - a.score);    // best match first
  out.innerHTML = hits.length ? hits.map(h => `<div class="st-hit"><div class="text-3 small">${esc(h.doc)}${h.page ? ` · tr. ${h.page}` : ""}</div><p>${esc(h.text.length > 500 ? h.text.slice(0, 500) + "…" : h.text)}</p></div>`).join("")
    : `<p class="text-3 small">${docs.length ? "Không có đoạn nào khớp." : "Chưa có tài liệu."}</p>`;
}

// ---------- on the dashboard ----------
function studioDashCard() {
  const tip = DATA.aiTip, fresh = tip && tip.date === todayStr();
  return `<section class="card st-dash" aria-label="Gợi ý học tập từ AI">
    <div class="st-dash-text"><div class="kicker">AI Learning Studio</div><h2>Gợi ý học tập từ AI</h2>
      ${tip && typeof tip.text === "string" ? `<p>${esc(tip.text.length > 260 ? tip.text.slice(0, 258) + "…" : tip.text)}</p><span class="text-3 small">${fresh ? "Hôm nay" : esc(prettyDate(String(tip.date || "")))} · Huấn luyện viên AI · dựa trên dữ liệu của bạn</span>`
        : `<p class="text-2">Nhận lời khuyên cho hôm nay từ AI, dựa trên lộ trình Hoa Tiêu và kết quả thật của bạn. Hoặc hỏi giảng viên AI, giải bài tập, tạo đề có giấu đáp án.</p>`}</div>
    <div class="st-dash-act"><a class="btn btn-primary btn-sm" href="#/studio/coach/go">${fresh && tip && typeof tip.text === "string" ? "Hỏi lại" : "Nhận gợi ý hôm nay"}</a><a class="btn btn-secondary btn-sm" href="#/studio">Mở AI Studio</a></div>
  </section>`;
}
