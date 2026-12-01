// AI Learning Studio: roles and prompts, formulas, document passages, AI-generated questions, data for the analyst and the coach
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../js/studio-core.js");

test("five AI functions, each with its own instructions", () => {
  assert.deepEqual(S.ROLES.map(r => r.id), ["teach", "solve", "exam", "analyst", "coach"]);
  const ctx = { name: "Bao", today: "2026-12-01", examDate: "2027-05-13", daysLeft: 163, mode: "fast" };
  const teach = S.systemPrompt("teach", ctx), solve = S.systemPrompt("solve", ctx), an = S.systemPrompt("analyst", ctx), co = S.systemPrompt("coach", ctx);
  assert.match(teach, /Trực giác[\s\S]*Khái niệm[\s\S]*Công thức[\s\S]*Ví dụ có số[\s\S]*BA II Plus[\s\S]*Bẫy khi thi[\s\S]*Luyện tập/);
  assert.match(teach, /do not understand[\s\S]*another way/);
  assert.match(solve, /Đề bài cho gì[\s\S]*Thay số[\s\S]*BA II Plus/);
  assert.match(an, /ONLY the data block/);
  assert.match(co, /Hoa Tiêu/);
  [teach, solve, an, co].forEach(p => {
    assert.match(p, /Never invent/);
    assert.match(p, /Never give the answers of a test/);
    assert.match(p, /\\\( … \\\)/);                       // LaTeX delimiters
    assert.match(p, /\\frac\{numerator\}\{denominator\}/);   // fractions written so they can be drawn
    assert.match(p, /no convexity or Macaulay duration key/);    // calculator facts
    assert.match(p, /Bao/); assert.match(p, /163 days left/);
    assert.match(p, /Scope:/);
  });
  assert.doesNotMatch(S.systemPrompt("teach", { ...ctx, scopeAll: true }), /Scope:/);
  assert.match(S.systemPrompt("teach", { ...ctx, mode: "deep" }), /thorough/);
  assert.equal(S.roleById("nope").id, "teach");
});

test("'I don't understand' makes the model change its approach; other messages are sent as typed", () => {
  ["Mình chưa hiểu", "vẫn không hiểu lắm", "khó hiểu quá", "I don't understand"].forEach(t => assert.match(S.decorateUserText(t), /đổi cách/, t));
  assert.equal(S.decorateUserText("Giải thích duration"), "Giải thích duration");
  assert.ok(S.FOLLOWUPS.teach.some(([l]) => l === "Mình chưa hiểu"));
});

test("formulas are taken out of the text; prices and code stay as they are", () => {
  let r = S.splitMath("Giá: \\[P = \\frac{C}{(1+r)^t}\\] và \\(r = 5\\%\\).");
  assert.equal(r.math.length, 2);
  assert.deepEqual(r.math[0], { tex: "P = \\frac{C}{(1+r)^t}", display: true });
  assert.deepEqual(r.math[1], { tex: "r = 5\\%", display: false });
  assert.equal(r.text.replace(S.MATH_MARK, "#$1"), "Giá: #0 và #1.");
  r = S.splitMath("$$E(R) = R_f + \\beta (R_m - R_f)$$ and $x_i^2$");
  assert.deepEqual(r.math.map(m => m.display), [true, false]);
  // money and prices: not formulas
  r = S.splitMath("The bond costs $95.5 and the face value is $100.");
  assert.equal(r.math.length, 0); assert.equal(r.text, "The bond costs $95.5 and the face value is $100.");
  r = S.splitMath("Pay $5 and $10 later");
  assert.equal(r.math.length, 0);
  r = S.splitMath("Escaped \\$20 stays");
  assert.equal(r.text, "Escaped $20 stays");
  // code is left alone
  r = S.splitMath("Use `\\(x\\)` and\n```\n$a$\n```\n");
  assert.equal(r.math.length, 0);
  // an unfinished formula while the answer is still streaming
  r = S.splitMath("Starting \\[ P = ");
  assert.equal(r.math.length, 0); assert.equal(r.text, "Starting \\[ P = ");
});

test("documents: passages never cross a page; the best-matching passages come back in reading order", () => {
  const long = "Duration measures the sensitivity of a bond's price to changes in yield. ".repeat(30);
  const chunks = S.chunkPages([{ page: 1, text: long }, { page: 2, text: "Short page." }], 500, 80);
  assert.ok(chunks.length >= 4);
  assert.ok(chunks.every(c => c.text.length <= 520 && (c.page === 1 || c.page === 2)));
  assert.equal(chunks[chunks.length - 1].text, "Short page.");
  const pages = [
    { page: 3, text: "Macaulay duration is the weighted average time to receive the bond's cash flows. Modified duration equals Macaulay duration divided by one plus the yield per period." },
    { page: 7, text: "Inventory under IFRS cannot use LIFO. US GAAP permits LIFO. Write-downs may be reversed under IFRS." },
    { page: 9, text: "The money-weighted return is the internal rate of return of the portfolio's cash flows." },
    { page: 12, text: "Convexity improves the duration estimate of price changes for large yield moves." }
  ];
  const all = S.chunkPages(pages);
  let hit = S.retrieve(all, "Modified duration là gì?", { k: 2 });
  assert.deepEqual(hit.map(h => h.page), [3, 12]);                  // reading order, both mention duration
  hit = S.retrieve(all, "LIFO trong IFRS và US GAAP", { k: 1 });
  assert.equal(hit[0].page, 7);
  assert.deepEqual(S.retrieve(all, "là gì?"), []);                    // only stop words
  assert.deepEqual(S.retrieve(all, "derivative forward pricing"), []); // nothing matches
  // Vietnamese without accents still matches accented text
  hit = S.retrieve(S.chunkPages([{ page: 1, text: "Tỷ suất sinh lời theo trọng số tiền" }, { page: 2, text: "Hàng tồn kho" }]), "ty suat sinh loi");
  assert.equal(hit[0].page, 1);
});

test("documents: short documents go in full, long ones by passage, with names and pages for citing", () => {
  const small = { name: "Notes.pdf", chunks: S.chunkPages([{ page: 1, text: "Duration is a measure of interest rate risk." }]) };
  let c = S.docContext([small], "anything");
  assert.match(c.text, /\[Notes\.pdf, tr\. 1\]/); assert.equal(c.passages.length, 1);
  const pages = Array.from({ length: 40 }, (_, i) => ({ page: i + 1, text: (i === 30 ? "Forward rate agreements lock in an interest rate. " : "Unrelated filler about ethics standards. ").repeat(20) }));
  const big = { name: "Big.pdf", chunks: S.chunkPages(pages) };
  c = S.docContext([big], "forward rate agreement", 3000);
  assert.ok(c.passages.length >= 1 && c.passages.every(p => p.page === 31));
  assert.ok(c.text.length < 4000);
  c = S.docContext([big], "binomial option tree", 3000);
  assert.match(c.text, /no passage that matches/);
  assert.deepEqual(S.docContext([], "x"), { text: "", passages: [] });
});

test("AI questions: JSON is read even when wrapped; broken questions and repeats are dropped", () => {
  assert.deepEqual(S.parseJSONLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(S.parseJSONLoose('Here you go: {"a":[1,2]} thanks'), { a: [1, 2] });
  assert.equal(S.parseJSONLoose("no json"), null);
  const good = { stem: "A bond pays a 6% annual coupon and has 5 years to maturity. If its YTM is 7%, its price is closest to:", A: "95.90", B: "100.00", C: "104.21", answer: "a",
    explanation: "Giá = PV của coupon và mệnh giá chiết khấu ở 7%: 95,90.", whyNot: "100 là khi YTM bằng coupon.", trap: "Nhầm dấu.", calc: "N=5, I/Y=7, PMT=6, FV=100, CPT PV", kind: "calculation" };
  const { questions, rejected } = S.cleanQuestions([good, { ...good }, { ...good, stem: "Too short" }, { ...good, stem: good.stem + " (B)", B: "95.90" }, { ...good, stem: good.stem + "!", answer: "D" }, null]);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].answer, "A");
  assert.deepEqual(rejected.map(r => r.why), ["duplicate", "stem too short", "options repeat", "answer is not A, B or C", "not an object"]);
  assert.equal(S.validateQuestion({ ...good, explanation: "short" }).ok, false);
});

test("AI questions: the complete questions of an answer that was cut off are kept", () => {
  const full = JSON.stringify({ questions: [{ stem: "One {curly} \"quoted\" stem", A: "1", B: "2", C: "3", answer: "A" }, { stem: "Two", A: "x", B: "y", C: "z", answer: "C" }] });
  assert.equal(S.partialQuestions(full).length, 2);
  const cut = full.slice(0, full.indexOf("Two") + 5);                    // cut inside the second question
  const got = S.partialQuestions(cut);
  assert.equal(got.length, 1); assert.equal(got[0].stem, 'One {curly} "quoted" stem');
  assert.deepEqual(S.partialQuestions("no array here"), []);
});

test("documents: a document's passages are made once and keep their words between questions", () => {
  const d = { name: "N.pdf", chunks: S.chunkPages([{ page: 1, text: "Duration and convexity. ".repeat(80) }, { page: 2, text: "LIFO under US GAAP. ".repeat(80) }], 500) };
  const p1 = S.docPassages(d), p2 = S.docPassages(d);
  assert.equal(p1, p2);
  assert.ok(!Object.keys(d).includes("_passages"));            // not saved with the document
  S.docContext([d], "convexity", 600);
  assert.ok(p1.every(p => Array.isArray(p._t)) && !Object.keys(p1[0]).includes("_t"));
  assert.ok(!JSON.stringify(d).includes("_t"));
});

test("AI questions: only those the independent second solve agrees with are kept", () => {
  const qs = [{ answer: "A" }, { answer: "B" }, { answer: "C" }, { answer: "A" }];
  const r = S.agree(qs, [{ n: 1, answer: "A", confidence: 0.9 }, { n: 2, answer: "C", confidence: 0.8 }, { n: 3, answer: "C", confidence: 0.3 }]);
  assert.equal(r.kept.length, 1); assert.equal(r.kept[0].verified, true);
  assert.deepEqual(r.dropped.map(d => d.check), ["C", "C", null]);
});

test("AI questions: options are shuffled with the answer following them, unless an explanation names a letter", () => {
  const q = { stem: "s", A: "x", B: "y", C: "z", answer: "B", explanation: "Because y.", whyNot: "x and z are wrong.", trap: "" };
  const counts = { A: 0, B: 0, C: 0 };
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 300; i++) { const s = S.shuffleChoices(q, rnd); assert.equal(s[s.answer], "y"); counts[s.answer]++; }
  assert.ok(counts.A > 60 && counts.B > 60 && counts.C > 60, JSON.stringify(counts));
  const named = S.shuffleChoices({ ...q, whyNot: "Phương án A sai vì…" }, rnd);
  assert.equal(named.answer, "B"); assert.equal(named.B, "y");
  // letters without a word before them (found in review): never shuffled
  ["A đúng vì…", "(B) sai", "B và C sai vì…", "Đáp án: C", "A sai, C sai."].forEach(t => {
    for (let i = 0; i < 20; i++) { const x = S.shuffleChoices({ ...q, explanation: t }, rnd); assert.equal(x.answer, "B", t); assert.equal(x.B, "y", t); }
  });
  // ordinary words that contain A, B or C are not letters
  const plain = { ...q, explanation: "CAPM và WACC: Beta đo rủi ro hệ thống.", whyNot: "ABS khác CDO." };
  assert.ok(Array.from({ length: 30 }, () => S.shuffleChoices(plain, rnd).answer).some(a => a !== "B"));
});

test("AI questions: schema, prompts, timing and score", () => {
  const sc = S.examSchema();
  assert.deepEqual(sc.properties.questions.items.properties.answer.enum, ["A", "B", "C"]);
  assert.ok(sc.properties.questions.items.required.includes("explanation"));
  const p = S.examPrompt({ n: 10, topic: "Fixed Income", module: "Yield-Based Bond Duration Measures", level: "exam", passages: "Duration is …" });
  assert.match(p, /10 original CFA Level I/); assert.match(p, /exactly three options/); assert.match(p, /at least 4 calculation/);
  assert.match(p, /never by their letter/); assert.match(p, /student's own study notes/); assert.match(p, /LaTeX between[\s\S]*\\frac/);
  const v = S.verifyPrompt([{ stem: "Q?", A: "1", B: "2", C: "3", answer: "B" }]);
  assert.match(v, /Question 1:\nQ\?\nA\. 1\nB\. 2\nC\. 3/); assert.doesNotMatch(v, /answer"?: ?"?B/);
  assert.equal(S.minutesFor(10), 15); assert.equal(S.minutesFor(90), 135);
  assert.deepEqual(S.score([{ id: 1, answer: "A" }, { id: 2, answer: "B" }, { id: 3, answer: "C" }], { 1: "A", 2: "C" }), { right: 1, answered: 2, total: 3, pct: 33 });
  assert.equal(S.countStems('{"questions":[{"stem":"a"},{"stem" : "b"'), 2);
});

test("data for the analyst: real numbers only, and 'not enough data' when there are few answers", () => {
  const d = { examDate: "2027-05-13", daysLeft: 163, mistakesOpen: 4,
    topics: [{ id: "FI", name: "Fixed Income", weight: "11–14%", answered: 40, right: 22 }, { id: "ETH", name: "Ethics", weight: "15–20%", answered: 0, right: 0 }],
    levels: { foundation: { answered: 10, right: 9 }, challenge: { answered: 8, right: 2 }, exam: { answered: 0, right: 0 } },
    weeks: [{ week: "2026-W47", answered: 20, right: 10 }, { week: "2026-W48", answered: 20, right: 12 }],
    mocks: [{ date: "2026-11-20", name: "Mock 1", correct: 120, total: 180 }],
    coach: { topics: { FI: { acc: 0.55, n: 30, trend: "up" } }, errors: { calc: 5, concept: 3, trap: 0 } }, minutes: { last7: 300, last30: 900, total: 1500 } };
  const b = S.analystBrief(d);
  assert.equal(b.answers, 40); assert.equal(b.enough, true);
  assert.match(b.text, /All answers: 40, right 22 \(55%\)/);
  assert.match(b.text, /Fixed Income \(11–14%\): 40 · 22 · 55%/);
  assert.match(b.text, /Ethics \(15–20%\): 0 · 0 · no answers/);
  assert.match(b.text, /foundation 9\/10 \(90%\); challenge 2\/8 \(25%\)\./);
  assert.match(b.text, /2026-W47 50% of 20; 2026-W48 60% of 20/);
  assert.match(b.text, /Mock 1: 120\/180 \(67%\)/);
  assert.match(b.text, /FI 55% of 30 \(trend up\)/); assert.match(b.text, /calc 5, concept 3\./);
  assert.match(b.text, /last 7 days 300/);
  const none = S.analystBrief({ topics: [{ name: "Ethics", answered: 3, right: 1 }] });
  assert.equal(none.enough, false);
});

test("data for the coach: the plan, the missed tasks and the time studied", () => {
  const b = S.coachBrief({ today: "2026-12-01", examDate: "2027-05-13", daysLeft: 163, hasPlan: true,
    todayTasks: [{ label: "Học FI-01", min: 45, status: "todo" }, { label: "Ôn ETH-02", min: 15, status: "done" }],
    week: { tasks: 12, minutes: 540 }, missed: ["Luyện QM-03", "Ôn ECO-01"], minutes: { last7: 210 }, weak: ["Fixed Income (55% of 40)"], flashDue: 12, mistakes: 4 });
  assert.match(b.text, /- Học FI-01 · 45 min · to do\n- Ôn ETH-02 · 15 min · done/);
  assert.match(b.text, /12 tasks, 540 minutes/); assert.match(b.text, /Missed tasks \(2\): Luyện QM-03; Ôn ECO-01\./);
  assert.match(b.text, /last 7 days 210/); assert.match(b.text, /Fixed Income \(55% of 40\)/);
  assert.match(S.coachBrief({ hasPlan: false }).text, /Hoa Tiêu plan: none yet/);
});

test("conversations: titles and a store that stays small", () => {
  assert.equal(S.chatTitle("  Giải thích   duration  "), "Giải thích duration");
  assert.ok(S.chatTitle("x".repeat(30) + " " + "y".repeat(40)).endsWith("…"));
  assert.equal(S.chatTitle(""), "Cuộc trò chuyện mới");
  const st = { active: "c1", chats: Array.from({ length: 35 }, (_, i) => ({ id: "c" + i, updated: i, msgs: Array.from({ length: 70 }, () => ({})) })) };
  S.trimStore(st);
  assert.equal(st.chats.length, 30); assert.equal(st.chats[0].id, "c34");
  assert.ok(st.chats.every(c => c.msgs.length === 60));
  assert.equal(st.active, "c34");                      // the active chat was dropped → newest
});
