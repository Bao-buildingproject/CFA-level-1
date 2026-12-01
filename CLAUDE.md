# CFA Level I study site — rules for Claude Code

Personal study site for the CFA Level I exam, used by a Vietnamese candidate. Talk to the owner in Vietnamese; the site's own text is English with Vietnamese where a page is written for Vietnamese readers.

## What this project is

- A **static** site: plain HTML, CSS and JavaScript, no build step, no server. GitHub Pages serves `main` at https://bao-buildingproject.github.io/CFA-level-1/.
- Hash router in `js/app.js` (`ROUTES`, `NAV_ITEMS`, `renderMore`). Each feature is a page module (`js/<feature>.js` or `js/<feature>/…`) with its own CSS.
- Data lives in the browser: one `DATA` object per account (`localStorage`, saved with `saveData()`), IndexedDB for large files. Accounts (profiles) are separate; never read or show another account's data.
- AI: Google Gemini, called from the browser with the owner's own key (`js/tutor.js`, speed logic in `js/tutor-core.js`). The AI Learning Studio (`js/studio.js`, logic in `js/studio-core.js`) uses the same engine.

## Golden rules

1. **Only add; do not rebuild.** Keep every working feature. Change existing code only as much as a new feature needs, and keep old behaviour (old links, saved data) working.
2. **Never commit secrets or private data.** No API keys, no Question Bank access key, no plaintext Question Bank content (only the encrypted `qb/*.bin`), no WiData-derived data (not even encrypted). Never print a key in chat or logs, never put a key in a URL.
3. **No fake data shown as real.** Empty states when there is no data; simulated content is labelled as simulated; AI output is labelled as AI.
4. **Every button works.** No placeholders, no dead links.
5. **Test before saying it works.** Never claim a test ran when it did not. Browser tests use a simulated Gemini API (no real key).
6. When a script or stylesheet changes, bump its `?v=` in `index.html`; the `app.js` tag must equal `version.json`.

## Commands

```
node --test tests/*.test.js                       # all unit tests (Node 18+)
python3 -m http.server 8765 --bind 127.0.0.1      # serve the site for Playwright checks
```

Playwright and Chromium are installed in the cloud environment (`require('playwright')`). Check pages at desktop 1366 px and phone 390 px, light and dark, with no console errors.

## The development team (5 agents)

Agent definitions are in `.claude/agents/`. Not every request needs all five:

| Agent | Role | Typical use |
|---|---|---|
| `architect` | Senior Software Architect | where a feature goes, data model, impact on existing code, risks |
| `fullstack` | Senior Full-Stack Developer | writes the code |
| `uiux` | Senior UI/UX & Product Designer | layout, design system, responsive, accessibility |
| `ai-engineer` | Senior AI Engineer | prompts, model calls, structured output, cost and speed |
| `qa` | Senior QA, Security & DevOps | tests, security review, release check |

Order for a new feature: architect → uiux → fullstack → ai-engineer (if AI) → qa. QA sends problems back to the agent that owns them and tests again after the fix. Examples: a colour change → uiux + fullstack; an API bug → fullstack + qa; a chatbot feature → ai-engineer + fullstack + qa.

## Commit messages

End with the attribution lines the session asks for. Do not put model names in commits or code.
