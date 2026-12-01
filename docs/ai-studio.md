# CFA Intelligence — AI Learning Studio and the development team

This round answers the master prompt *“CFA Intelligence — Personal AI Learning Platform, built by a team of 5 AI agents”*. The site already existed, so the rule was: **keep everything that works and only add**.

## 1. What already existed and what was added

| Master prompt | Before | Added now |
|---|---|---|
| Dashboard: countdown, progress of 10 topics, today's tasks, topics to review, last test | yes (countdown band, syllabus allocation and ledger, *Today* list with Hoa Tiêu tasks, flashcards, mistakes, Question Bank redo, last mock) | **hours studied** (from the Hoa Tiêu log, shown only when there is some) and a **“Gợi ý học tập từ AI”** card |
| Curriculum: 10 topics, modules, lessons, formulas, status | yes (102 modules, SchweserNotes checklist, module pages) | **your own documents** (PDF/TXT) for the AI to read |
| AI Learning Studio (chat like a modern assistant, explain, solve, formulas, BA II Plus, read uploads, history) | the floating CFA Tutor (one chat, pictures, fast Gemini) | **#/studio**: five AI functions, several conversations, documents with retrieval, formulas with KaTeX |
| Practice center | yes (topic, module, level, order, count, instant feedback, mistake log) | AI question sets with **practice or timed test** mode |
| Mock exam | yes (#/mock, and Hoa Tiêu's 180-question mock in two 135-minute sessions) | — |
| Performance analytics | yes (Weak spots by topic and module; Hoa Tiêu's five-level analysis, error types, trends) | **AI Performance Analyst**: explains causes from the real data |
| Adaptive planner | yes (Hoa Tiêu: plan by day, replanning, spaced reviews, mocks) | **AI Study Coach**: advice for today and this week from the plan |
| Several students, separate data | yes (accounts with their own data) | all new data is per account too |

### Decisions (Agent 01, architect)

- **No rewrite to Next.js / FastAPI / PostgreSQL / Docker.** The site is static on GitHub Pages: free, no server, data private in the browser. A rewrite would break dozens of working pages and saved progress. What a server would add — sync between devices, a key kept on a server, one database for all students — is **not built** and would need hosting.
- **AI stays on Google Gemini** with the owner's own key (free tier), as chosen earlier for the CFA Tutor. The Studio reuses the Tutor's fast engine (`tutorRace` in `js/tutor.js`, `js/tutor-core.js`): model fallback across families, least thinking in fast mode, streaming, Stop and Try again. Anthropic Claude could be added later as a second provider with its own key (paid); not built.
- New code in new files (`js/studio-core.js` logic with tests, `js/studio.js` page, `css/studio.css`); existing files got small, backward-compatible additions only.

## 2. The development team (5 agents)

Real Claude Code subagent definitions in `.claude/agents/` (usable in later Claude Code sessions of this repository, e.g. “use the qa agent to review this change”), and the rules every agent follows in `CLAUDE.md`:

| File | Role |
|---|---|
| `architect.md` | Senior Software Architect — where a feature goes, data, impact, risks (read-only) |
| `fullstack.md` | Senior Full-Stack Developer — writes the code |
| `uiux.md` | Senior UI/UX & Product Designer — layout, design system, phone/desktop, dark mode, accessibility |
| `ai-engineer.md` | Senior AI Engineer — prompts, Gemini calls, JSON output, retrieval, speed and cost |
| `qa.md` | Senior QA, Security & DevOps — tests, security review, release check |

For this round the roles ran in order (architect → UI/UX → full-stack → AI engineer → QA), done in this session; the QA review was also run by a separate subagent with no part in writing the code (section 6).

## 3. AI Learning Studio (#/studio)

Menu **AI Learning Studio** (Plan group; on phones in More, and from the Dashboard card). Left: the five functions, *Tài liệu của tôi* and the conversations of the current function (new, open, delete). Right: the conversation, with **⚡ Nhanh / 🎯 Kỹ** (shared with the CFA Tutor).

| Function | What it does | Its instructions (`StudioCore.systemPrompt`) |
|---|---|---|
| **Giảng viên CFA** (AI CFA Instructor) | Explains any Level I idea | Intuition → concept → formula (symbols explained) → worked example → BA II Plus → exam traps → one practice question with the answer last. When the student says *mình chưa hiểu*, the model is told (hidden note) to explain another way, not repeat itself |
| **Giải bài tập** (AI Financial Problem Solver) | Text or a picture of a problem | Givens → unknown → formula → numbers step by step → result → BA II Plus keystrokes → sanity check → trap; states assumptions |
| **Tạo đề luyện tập** (AI Exam Generator) | New A/B/C questions | See below |
| **Phân tích năng lực** (AI Performance Analyst) | Explains why you lose marks | Uses **only** the data block: answers and accuracy by topic (with exam weights), by difficulty, by week, open mistakes, mocks, Hoa Tiêu first-attempt accuracy, error types and trends, minutes studied. Separates concept gaps, calculation, traps, time and too little practice; “chưa đủ dữ liệu” below about 20 answers in a topic; 3 priorities with actions on this site. Disabled with an empty state when the account has no answers |
| **Huấn luyện viên** (AI Study Coach) | Advice for today and this week | Uses the Hoa Tiêu plan (today's tasks, next 7 days, missed tasks), minutes, weak topics, flashcards due, mistakes. The last advice is shown on the Dashboard |

The data block is visible under the button (*Xem dữ liệu sẽ gửi cho AI*) and under the question once sent. Every answer shows the time to the first words, the model and “AI có thể sai”. Follow-up buttons under the last answer (*Mình chưa hiểu, Ví dụ có số, Bấm BA II Plus, Bẫy khi thi, 3 câu luyện tập …*).

**Formulas.** The model writes LaTeX between `\( \)` / `\[ \]`; `StudioCore.splitMath` takes formulas out before Markdown (prices like $5 and $10 stay text) and KaTeX 0.19.1 (in `js/vendor/katex`, loaded with the page, `trust: false`) draws them.

**Pictures and documents.** The picture button: pictures (as in the Tutor: shrunk to 1,400 px, up to 4 per message), **PDF, TXT, MD, CSV**, a screenshot of another tab or window, Ctrl+V, drag and drop. A PDF is read **in the browser** with pdf.js 6.5.438 (`js/vendor/pdfjs`, legacy build, loaded only when needed, `isEvalSupported: false`); only its text, cut into passages that never cross a page, is kept — in IndexedDB, for this account; the file itself is not stored or uploaded. Documents are attached to a conversation (chips above the input). For each question, BM25 retrieval (`StudioCore.retrieve`) picks the best passages (about 7,000 characters; a short document goes in full) and the model is asked to cite the document and page; the answer lists the sources used. Scanned PDFs (no text), password-protected PDFs and files over 80 MB are refused with a message. *Tài liệu của tôi* lists, searches (best match first) and deletes documents.

**Conversations** are saved per account in `cfaStudy_studio_<account>` (30 conversations, 60 messages each; pictures as 320 px copies, dropped first if storage is full).

### AI question generator

1. Choose topic, learning module (or the whole topic), 5/10/15 questions, *Cơ bản / Như đề thi / Khó*, practice or test, and optionally one of your documents.
2. The AI writes 3 more questions than asked, in a fixed JSON format (`responseSchema`), with the model's full thinking: English stem and options, Vietnamese explanation with the formula and numbers, why each wrong option is wrong, the trap, BA II Plus keys.
3. Checks: three different, non-empty options, one answer A/B/C, no repeats (`cleanQuestions`).
4. **A different model solves every question again without the answers** (`verifyPrompt`); only questions where both agree (confidence ≥ 0.5) are kept (`agree`). Then the options are shuffled so the right answer is not always B.
5. The set is saved: its questions go into the account's question bank labelled AI (`source: "ai"`), so Practice, the mistake log and the statistics include them; up to 20 sets (the oldest is removed with its questions).

**Practice**: answer → *Kiểm tra đáp án* → explanation. **Test**: a timer at the exam pace (1.5 minutes a question), question grid with answered/flagged, flag, Submit (asks first, blanks count as wrong), automatic submission when time runs out (also if you are on another page), no answer or explanation in the page before submission, and the CFA Tutor is hidden meanwhile. Results: score, time, every question with your answer, the right one and the explanation, *Hỏi AI về câu này* (opens Giải bài tập with the question).

## 4. Where things are saved

| What | Where |
|---|---|
| Conversations | `localStorage` `cfaStudy_studio_<account>` |
| Documents (text passages only) | IndexedDB `cfaStudy_studio` → `docs`, field `profile` |
| AI sets, test in progress, last coaching tip | `DATA.aiSets`, `DATA.aiRun`, `DATA.aiTip` (in the account's backup); questions in `DATA.questions` with `source: "ai"` |
| Gemini key | shared with the CFA Tutor (`cfaStudy_tutor_shared`), only in this browser, sent only in the `x-goog-api-key` header |

Deleting an account also deletes its conversations, documents and CFA Tutor chat.

## 5. Not built

- Server, database, cross-device sync, Docker deployment (static site by design).
- Anthropic Claude as a provider (Gemini is used).
- New charts on the Weak spots page (score over time, by difficulty): those numbers go to the AI analyst instead.
- A timer on the Practice page itself (timed tests exist in Mock exams, Hoa Tiêu and AI question sets).
- Word (.docx) documents and scanned PDFs (pictures of pages can be sent as pictures).

## 6. Tests

- `node --test tests/studio-core.test.js` — 14 tests: the five roles and their instructions, “chưa hiểu”, formulas vs prices and code, passages that do not cross pages, BM25 order and accents, short vs long documents, JSON read and checks, agreement with the second solve, shuffling with the answer following, schema/prompts/timing/score, analyst and coach data, conversation titles and limits.
- Browser checks (Playwright, desktop 1366 px and phone 390 px, light and dark) with a **simulated** Gemini API that streams real SSE and answers JSON for the generator and the checker — no real key, no request to Google: 64 checks covering navigation, the no-key state, the instructor prompt, KaTeX, prices, escaped HTML (no script, no `javascript:` link from a formula), follow-ups and the hidden “chưa hiểu” note, history, conversations (new, reload, delete), a text document and its passages and sources, a real 3-page PDF read in the browser and searched, deletion, a pasted picture, the generator (schema, 8 written → 6 valid → 5 kept, check by another model without answers), practice and test runs (nothing revealed before submission, grid, blanks, recorded answers, timer auto-submission, Tutor hidden), *Hỏi AI về câu này*, analyst and coach data, the Dashboard card and its link, Stop, all models busy, a new account with no data, account deletion, phone layout (page width 390, input above the bottom bar), no console errors.
- The earlier CFA Tutor checks were run again (unchanged behaviour).
- **Independent QA review** by a separate subagent (Agent 05) that did not write the code: it re-ran the tests, reviewed the change for security and correctness and wrote its own checks. It found 1 high, 4 medium and 6 low problems; all were fixed and each was re-tested in the browser (20 checks):
  - *high* — “Reset all accounts” left AI Studio conversations and documents for the next account → the reset now deletes them (and waits before reloading); “Delete all data” erases the account's Studio data and CFA Tutor chat.
  - *medium* — switching account while an AI request, a question set or a document was in progress could save it into the other account → work stops when the account changes, and each job checks its account before saving; a document is always saved for the account that added it.
  - *medium* — ids and numbers from an imported backup were put into the page unescaped → saved sets and tests are checked when read (malformed ones dropped) and every value is escaped.
  - *medium* — a question set finishing on another page could replace a running test or draw over another page → it starts only from the generator page with no test running; errors elsewhere become a message.
  - *medium* — explanations naming a letter without a word before it (“A đúng”, “(B) sai”) could contradict shuffled options → any standalone A/B/C now prevents shuffling.
  - *low* — the input stayed disabled after an answer finished on another function; AI questions had no label on the Practice page and could enter mock exams (now an “AI” badge, and they are kept out of mocks; formulas in explanations are plain text); “Tạm dừng” in a timed test now says the clock keeps running, and results of a set are hidden while its test runs; an answer cut off at the token limit keeps its complete questions; document passages keep their words in memory instead of being re-read for every question; a double click on Send no longer stops the answer.
- Not tested: the real Gemini API and its answers, the browser's own screen-sharing prompt.
