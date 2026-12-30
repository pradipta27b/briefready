# BriefReady

Turn a messy client message (WhatsApp, Slack, or email) into a **source-grounded, editable project brief** without inventing anything. Built solo for the **Byte Me! — HackTheFuture Hackathon**.

- **Live Demo:** [https://briefready-8fxj.onrender.com](https://briefready-8fxj.onrender.com)  
  *Hosted on Render free tier — if idle, first load may take ~30–50 seconds to wake up.*
- **Walkthrough Video:** [Watch the walkthrough on Google Drive](https://drive.google.com/file/d/1h7BMnaBEKmDwGV0DvvqqxA7YY6GnEBmg/view?usp=sharing)

## Screenshots

### Landing Page
![BriefReady landing page with warm paper background, animated diagonal doodle grid, frosted full-width header, and specimen card](docs/screenshots/landing.png)

### Workspace — Light Mode
![BriefReady workspace in light mode showing the collapsible project history sidebar, warm doodle grid, Bakery WhatsApp analysis, and curved SVG thread connecting "modern" to Visual style](docs/screenshots/app-light.png)

### Workspace — Dark Mode
![BriefReady workspace in dark mode showing the same analyzed brief and subtle warm-cream diagonal doodle grid contrast](docs/screenshots/app-dark.png)

## The Problem

Clients rarely send structured specs. They send *"Build a modern website quickly for my bakery with a contact form and simple admin."* Freelancers and small agencies then spend hours untangling scope, missing budget/timeline/hosting details, or accidentally guessing requirements that cause rework later.

Most AI tools make this worse by summarizing fluently and **inventing confident-sounding scope that was never written**.

## The Rule BriefReady Never Breaks

**A guess is never shown as a fact.**

- Every item marked `Confirmed` or `Unclear` carries an exact verbatim substring of the client’s original text, with **UTF-16 code-unit offsets** (`start`, `end`) computed on the server to match JavaScript string slicing accurately across line breaks, double spaces, `₹`, and emojis.
- Every unresolved brief field reads **`To be confirmed`**.
- When Hybrid AI mode is enabled, the LLM returns **only** structured extracted items — never free-form prose. The server deterministically builds the readiness score, summary, brief fields, deliverables checklist, and client questions from guard-verified items.
- Any quote that fails verbatim verification is downgraded to `Missing` (`downgraded_by_guard`), any vague term forces its related item to `Unclear`, and negated features (e.g. `"no admin panel needed"`) are excluded from wanted deliverables.

## Key Features

- **No login wall:** Complete Guest Mode works immediately with zero `.env` configuration (`rule_fallback` mode).
- **Curved SVG evidence threads:** Hover, focus, or click any review item on desktop to draw a thin curved Bézier thread straight to its highlighted words in the manuscript. On mobile, tapping opens the source quote inside a bottom sheet.
- **Deterministic Readiness Score (0–100):** 10 brief fields (`Confirmed = 10`, `Unclear = 5`, `Missing = 0`), capped at `74` if `deliverables`, `timeline`, or `budget` is unconfirmed. Click the score to see the exact breakdown.
- **Reply Loop:** Paste the client’s reply to your questions, re-analyze alongside the original message, keep quotes tagged `Original` vs `Reply`, and watch the score jump (for example, `30 → 95` on the Bakery sample).
- **Editable Brief & Checklist CRUD:** Manual edits are marked `Edited by you` and protected from accidental overwrites. Checklist keeps `Confirmed` and `To be confirmed` strictly separated.
- **Prioritized Questions (Casual / Formal):** Templates quote the client’s exact vague words back (`"When you say 'quickly'..."`), with an instant tone toggle and live ready-to-send message preview.
- **Export & Print:** Copy brief/checklist/questions, download `.md`, clean `print.css` PDF output, and save drafts (guest `localStorage` or signed-in SQLite account drafts).
- **Vague-word Dictionary:** View 18 built-in vague terms, add/remove custom words, and re-analyze on word boundaries (`"fast"` never matches `"breakfast"`).
- **Optional Accounts:** Email/password registration & login (`werkzeug.security`) plus Google OAuth (`authlib`, gracefully disabled when `GOOGLE_CLIENT_ID` is unset).

## Architecture

```text
  Browser (Vanilla JS ES Modules + Newsreader / Instrument Sans + CSS Tokens)
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ source.js (UTF-16 highlights + SVG threads + mobile sheet)              │
  │ review.js  ·  brief.js (Brief + Checklist)  ·  questions.js  ·  export  │
  └──────────────────────────┬──────────────────────────────────────────────┘
                             │ JSON + X-CSRF-Token + HttpOnly Session Cookie
                             ▼
  Flask Server (app.py) — CSP, CSRF, Rate Limit, Zero Message Logging
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ /api/analyze ──► analyzer.py                                            │
  │                    ├─ Rule Scanner (vague words, negations, regex facts)│
  │                    ├─ Optional LLM Extractor (1 call, 15s, jsonschema)  │
  │                    ├─ Quote-Verification Guard + UTF-16 Offset Indexer  │
  │                    └─ Deterministic Scorer, Brief, Checklist, Questions │
  │                                                                         │
  │ /auth/* & /api/drafts, /api/dictionary ──► db.py (SQLite, user-scoped)  │
  └─────────────────────────────────────────────────────────────────────────┘
```

## Local Setup

```bash
git clone <your-repo-url>
cd briefready
python -m venv .venv
```

Activate the virtual environment:
- **Windows (PowerShell):** `.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install dependencies and run:

```bash
pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000`. No `.env` file is required to run locally in rule-engine mode.

To enable optional features, copy `.env.example` to `.env`:

| Variable | Purpose |
|---|---|
| `SECRET_KEY` | Strong random Flask session signing key (required in production) |
| `LLM_API_KEY` | Enables Hybrid AI extraction (OpenAI-compatible or Gemini REST) |
| `LLM_BASE_URL` | e.g. `https://api.openai.com/v1` or `https://generativelanguage.googleapis.com/v1beta` |
| `LLM_MODEL` | e.g. `gpt-4o-mini` or `gemini-2.0-flash` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Enables Google OAuth Sign-In (leave blank to disable only the Google button) |
| `DATABASE_PATH` | SQLite file path (default: `briefready.db`) |
| `FLASK_ENV` | Set to `production` on HTTPS hosts to enforce `Secure` session cookies |

## Running Tests

```bash
pytest -v
```

Covers the Bakery/E-commerce/Scoped App samples, invented-quote downgrades, vague-term enforcement, label grounding, UTF-16 offsets across emojis/`₹`/`\r\n`/double spaces, `breakfast` ≠ `fast`, negated features, custom vague words, empty/oversized/XSS inputs, critical-field score cap at `74`, zero-`.env` execution, and Reply Loop source tagging & score upgrades.

## Deploying to Render

This repository includes [Procfile](Procfile) and [render.yaml](render.yaml) (with `PYTHON_VERSION` pinned to `"3.12"`).

1. Push the repository to GitHub.
2. In Render, choose **New → Blueprint** and select this repository.
3. Render automatically provisions `briefready` with `gunicorn app:app`, `PYTHON_VERSION=3.12`, and a generated `SECRET_KEY`.
4. Optionally add `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` and/or `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in Render’s **Environment** tab.
   - If using Google OAuth, register `https://<your-app>.onrender.com/auth/google/callback` as an authorized redirect URI in Google Cloud Console.

> **Important storage note:** Render’s **free** filesystem is ephemeral — local SQLite data (accounts, cloud drafts, synced dictionaries) can vanish on restart or redeploy. To persist SQLite on Render, attach a **Persistent Disk** (uncomment the `disk:` block in `render.yaml`, requires a paid instance) and keep `DATABASE_PATH=/var/data/briefready.db`. For horizontal scaling or free-tier persistence, migrate [db.py](db.py) to managed PostgreSQL via `DATABASE_URL`.

## API Reference

All state-changing endpoints (`POST`, `PUT`, `DELETE`) require `X-CSRF-Token` matching the session cookie (`GET /api/config` or `GET /api/me` returns the active token).

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/config` | Public | CSRF token, `analysis_mode`, `max_text_length`, built-in vague terms, `google_enabled` |
| `GET` | `/api/samples` | Public | 3 built-in sample client messages |
| `POST` | `/api/analyze` | Public (rate-limited) | Body: `{ text, custom_vague_words?, reply_text? }` → `200`, `400` empty, `413` > 20,000 chars, `429` rate limit |
| `GET` | `/api/me` | Public | Current signed-in user (or `null`), CSRF token, `google_enabled` |
| `POST` | `/auth/register` | Public | Body: `{ name, email, password }` (`password >= 8` chars) → `201` / `409` duplicate |
| `POST` | `/auth/login` | Public | Body: `{ email, password }` → `200` / `401` |
| `POST` | `/auth/logout` | Public | Clears session and rotates CSRF token |
| `GET` | `/auth/google` | Public | Starts Google OAuth flow (`503` if unconfigured) |
| `GET` | `/auth/google/callback` | Public | OAuth callback, creates/links account |
| `GET` | `/api/drafts` | Required | Lists signed-in user’s drafts |
| `POST` | `/api/drafts` | Required | Saves draft scoped to signed-in user (max 50/user) |
| `DELETE` | `/api/drafts/<id>` | Required | Deletes draft only if owned by signed-in user |
| `GET` | `/api/dictionary` | Required | Lists signed-in user’s custom vague words |
| `PUT` | `/api/dictionary` | Required | Body: `{ words: [...] }` replaces user’s custom dictionary |

## Known Limitations

- **Single-language focus:** Built-in rules, vague terms, and question templates are currently English-only.
- **Rule-engine precision:** Without `LLM_API_KEY`, unusual phrasing outside common regex/keyword patterns may require manual editing or adding custom dictionary words.
- **In-memory rate limiting:** The `/api/analyze` rate limiter resets on restart and is per worker process (swap to Redis if running multiple workers at scale).
- **SQLite persistence on Render Free:** See the ephemeral disk note above.
- **Print preview automation note:** `static/css/print.css` loads cleanly (`200 OK`) and styles the brief/checklist/questions as a clean document; visual PDF output should be spot-checked from your browser’s Print dialog.

## Disclosures

- **Libraries:** Flask, Gunicorn, python-dotenv, Requests, Authlib, jsonschema, Werkzeug, pytest, Google Fonts (`Newsreader`, `Instrument Sans`), and inline Lucide SVG icon paths.
- **AI & Privacy:** Client message text is **never logged**. In default `rule_fallback` mode, analysis stays on the server with zero third-party AI calls. In `hybrid_llm` mode, text is sent once (temperature `0`, 15s timeout) to the configured LLM provider strictly to extract candidate JSON items, which must pass local quote verification before display.
- **Development Assistance:** Built collaboratively with AI coding assistance (design review, implementation, test generation, and browser QA), with every test and interactive flow verified against live execution.
