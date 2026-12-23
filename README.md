# HireTrack

A production-grade personal job-application tracking platform that connects to your Gmail inbox, automatically scans emails, detects hiring pipeline activity using AI, and displays everything in a clean SaaS-style dashboard.

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│  FRONTEND  (Next.js 14 + Tailwind)  — localhost:3000        │
│                                                             │
│  /           → Applications on a shared timeline           │
│  /review     → Unsure emails, filtered out, blocked        │
│  /leads      → Jobs you haven't applied to yet             │
│  /companies/:id → Company detail + timeline                │
│  /scan       → Sync now, re-check, past scans              │
└──────────────────────┬──────────────────────────────────────┘
                       │  REST API (SWR polling)
┌──────────────────────▼──────────────────────────────────────┐
│  BACKEND   (Express + TypeScript)  — localhost:3001         │
│                                                             │
│  /health             health check                           │
│  /auth/google        OAuth2 initiation                      │
│  /auth/callback      OAuth2 token exchange                  │
│  /api/companies      list + detail                          │
│  /api/scan/status    progress + run logs                    │
│  /api/scan/trigger   manual scan trigger                    │
└──────┬────────────────────────────────────────────────────--┘
       │
       ├── Gmail API (googleapis)   ← reads your inbox
       ├── OpenAI API (gpt-4o-mini) ← classifies + extracts
       └── SQLite (node:sqlite)     ← stores everything
```

### Folder Structure

```
HireTrack/
├── package.json              # npm workspaces root
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   ├── data/                 # SQLite DB + OAuth tokens (gitignored)
│   ├── logs/                 # Winston logs (gitignored)
│   └── src/
│       ├── index.ts          # Express server entry point
│       ├── db/
│       │   ├── schema.sql    # All CREATE TABLE + indexes
│       │   └── index.ts      # Typed query functions
│       ├── services/
│       │   ├── gmail.service.ts    # OAuth2 + message fetching + parsing
│       │   ├── job-signals.ts      # Detection rules + checks (pure)
│       │   ├── pipeline-status.ts  # Stage from history (pure)
│       │   ├── openai.service.ts   # triage() + analyzeEmail()
│       │   ├── scanner.service.ts  # Pipeline orchestration
│       │   ├── company.service.ts  # Dedup + aggregation logic
│       │   └── logo.service.ts     # Logo resolution + caching
│       ├── jobs/
│       │   └── scheduler.ts        # node-cron daily scheduler
│       ├── routes/
│       │   ├── auth.ts
│       │   ├── companies.ts
│       │   ├── review.ts
│       │   └── scan.ts
│       ├── middleware/
│       │   └── error.ts
│       ├── types/
│       │   └── node-sqlite.d.ts    # Type declarations for node:sqlite
│       └── utils/
│           ├── logger.ts       # Winston logger
│           └── retry.ts        # withRetry + withTimeout + sleep
└── frontend/
    ├── package.json
    ├── next.config.js
    ├── tailwind.config.ts
    ├── app/
    │   ├── layout.tsx          # Root layout (sidebar)
    │   ├── page.tsx            # Applications
    │   ├── companies/[id]/page.tsx  # Company detail
    │   ├── review/page.tsx     # Emails that need you
    │   └── scan/page.tsx       # Sync
    ├── components/
    │   ├── Sidebar.tsx
    │   ├── Track.tsx           # One application on the shared time axis
    │   ├── ApplicationForm.tsx
    │   └── ui/                 # Menu, Toast, ConfirmDialog, StageControl…
    └── lib/
        ├── stages.ts           # Stage names, colours, wording
        ├── types.ts            # Shared TypeScript types
        └── api.ts              # fetch() wrappers for all endpoints
```

---

## Database Schema

| Table | Purpose |
|---|---|
| `companies` | One row per employer. Domain as dedup key. |
| `emails` | Raw Gmail messages. `gmail_message_id` UNIQUE. |
| `job_interactions` | Job-related emails with extracted structured data. |
| `blocked_senders` | Addresses whose mail is never treated as a job. |
| `scan_runs` | Append-only log of every scan execution. |
| `sync_state` | Single-row cursor: last page token + timestamps. |
| `logo_cache` | Persisted logo URL resolutions per domain. |

### Stages

| Stage | Shown as | Meaning |
|---|---|---|
| `applied` | Applied | Application sent or received |
| `interviewing` | Interviewing | Interview or assessment under way |
| `offer` | Offer | Offer received |
| `rejected` | Closed | Turned down, or closed by you |

---

## Quick Start

### 1. Prerequisites

- Node.js v22.5+ (uses built-in `node:sqlite`)
- Gmail account
- Google Cloud project with Gmail API enabled
- OpenAI API key

### 2. Google OAuth2 Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (or use existing)
3. Enable **Gmail API**: APIs & Services → Library → Gmail API → Enable
4. Create OAuth credentials: APIs & Services → Credentials → Create Credentials → OAuth client ID
   - Application type: **Web application**
   - Authorized redirect URIs: `http://localhost:3001/auth/callback`
5. Copy the **Client ID** and **Client Secret**

### 3. Installation

```bash
# Clone and install all dependencies
git clone <repo>
cd HireTrack
npm install
```

### 4. Configure Environment

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Edit `backend/.env`:

```
PORT=3001
BACKEND_PUBLIC_URL=http://localhost:3001
GOOGLE_CLIENT_ID=your_client_id_from_step_2
GOOGLE_CLIENT_SECRET=your_client_secret_from_step_2
GOOGLE_REDIRECT_URI=http://localhost:3001/auth/callback
OPENAI_API_KEY=sk-...
SCAN_START_DATE=2026/01/01
```

Edit `frontend/.env.local`:

```
NEXT_PUBLIC_API_URL=http://localhost:3001
```

### 5. Connect Gmail (One-Time)

```bash
# Start backend first
npm run dev:backend
```

Open your browser and navigate to:
```
http://localhost:3001/auth/google
```

Complete the Google consent screen. You'll be redirected back to the app with `?auth=success`.

Tokens are saved to `backend/data/tokens.json` and auto-refreshed.

### 6. Run the Full Stack

```bash
# Terminal 1: backend (port 3001)
npm run dev:backend

# Terminal 2: frontend (port 3000)
npm run dev:frontend

# Or both at once:
npm run dev
```

Open http://localhost:3000

---

## How the System Works

### Initial Historical Scan

On first boot (after Gmail auth), the scheduler automatically:

1. Detects `history_scan_completed = 0` in `sync_state`
2. Calls Gmail API with query `after:2026/01/01` (configurable via `SCAN_START_DATE`)
3. Gets `resultSizeEstimate` to display progress percentage
4. Paginates through ALL messages, 100 per page
5. For each page:
   - Fetches full message details (25 at a time, 400ms batch delay)
   - Runs each email through the detection pipeline below
   - Saves `pageToken` to `sync_state` after each page (crash-safe resume)
6. When complete: sets `history_scan_completed = 1`, clears `pageToken`

**If the server crashes mid-scan**, restart it — it resumes from the saved `pageToken`.

### Daily Incremental Scan

After historical scan completes, a cron job runs at **06:00 every day**:

1. Reads `last_scanned_after` from `sync_state`
2. Queries Gmail with `after:YYYY/MM/DD`
3. Processes only new emails through the same pipeline
4. Updates `last_scanned_after` to current time

### How Emails Are Judged

```
new Gmail message
   │  already judged? → skip (an email is judged once, never re-rolled)
   ▼
[1] Rules          screenEmail(): blocked senders, job alerts, tools, newsletters → out, no AI call
   ▼
[2] Triage         cheap AI question on subject + preview: could this be about my application?
   ▼
[3] Analysis       AI reads the whole email → category, company, role, a word-for-word quote, confidence
   ▼
[4] Checks         decide(): is the quote really in the email? is the company named in it?
   │               is the mailbox owner the candidate? is it confident enough?
   ├── track   → added to Applications
   ├── review  → waits on the Review page for you
   └── drop    → listed under Review → Filtered out, with the reason
```

- Only `application_received`, `application_update`, `assessment`, `interview`, `offer` and `rejection` can be
  tracked. Recruiter messages go to Review, where they can be saved as leads.
- A read that fails (network, rate limit) is retried on the next scan.
- Rules, categories and thresholds are in `backend/src/services/job-signals.ts`.

**Learning from corrections.** "Not a job application" hides the company and blocks its sender, unless that address
also sends mail for applications you kept or belongs to a shared hiring platform. Recent corrections are also given to
the AI as examples. Everything can be undone from Review.

**Upgrades.** `CLASSIFIER_VERSION` marks which version judged an email. When it goes up, the next scan first re-checks
the emails that are already tracked and hides companies that no longer qualify. Anything you confirmed or edited is kept,
and hidden companies can be restored from Review → Removed.

**When you find a mistake**, add it to `backend/test/fixtures.ts` (or `subscription-fixtures.ts`), then:

```bash
cd backend
npm test        # rules and full scans against a temporary database, no network
npm run eval    # the same emails through the live AI (needs OPENAI_API_KEY)
```

### Company Matching

1. An earlier verified email in the same Gmail thread
2. The employer's own domain (never a shared one such as greenhouse.io, linkedin.com or gmail.com)
3. The company name, ignoring case and suffixes such as Inc or Ltd
4. Otherwise a new company, which requires a real company name

Two entries for one employer can be merged from the company page. A matching lead is linked, not deleted.

### Stage Logic

The stage comes from the whole history of each role, not just the latest email, so a late "we received your application"
can't undo an interview. A stage you set by hand holds until a newer email moves the application on.

---

## Monitor Progress

Visit **http://localhost:3000/scan** for progress and past scans.

Or poll the API directly:
```bash
curl http://localhost:3001/api/scan/status | jq
```

### Trigger a Manual Scan

```bash
curl -X POST http://localhost:3001/api/scan/trigger
```

Or click **Check for new emails** on the Sync page. `POST /api/scan/recheck` re-checks the emails already tracked.

---

## Operational Notes

### Rate Limiting
- Gmail API: batches of 25 messages / 400ms inter-batch delay
- OpenAI: retried up to 3× with exponential backoff on 429/5xx errors
- All external calls have 15s timeouts

### Idempotency
- `gmail_message_id` UNIQUE — duplicate emails are never stored twice
- `email_id` UNIQUE on `job_interactions` — one tracked event per email
- `processed_flag = 1` guards against re-processing on restart
- Historical scan cursor persisted after every page — safe to restart at any time

### Crash Recovery
On restart, the server:
1. Detects any stale `running` scan_run and marks it `failed`
2. Resumes from the saved `last_page_token` in `sync_state`
3. Skips already-processed emails via `processed_flag`

### Logs
- Console: colored, human-readable
- `backend/logs/combined.log`: all levels (JSON)
- `backend/logs/error.log`: errors only (JSON)

---

## Subscriptions Tracker

A second feature that reuses the same Gmail connection: **`/subscriptions`** finds your recurring
payments in your inbox, shows what you pay per month/year, and suggests what to cancel and **when**.

**How it works**

1. Gmail search for billing emails (receipts, renewals, trials, failed payments, cancellations) over the
   last 14 months on the first run, then incrementally (startup + daily at 06:30). Promotions are excluded.
2. Rules drop orders, trips and promotions. The AI reads the rest and must quote the email. The quote, service
   name, price, currency and cancel link are then checked against the email, and anything not in it is discarded.
   App Store / Google Play / Stripe / PayPal receipts go to the underlying product (e.g. "iCloud+", not "Apple").
3. Events are stored per subscription (`subscription_events`), and the subscription's price, cycle, status
   and next renewal are **recomputed from the full history**, so results don't depend on scan order.
   An invoice and a receipt for the same payment count once.
   - **Unclear payments are asked about**, not counted: a single payment whose email doesn't say it repeats, or an
     unknown billing cycle. Unanswered single payments move to *Removed* after 45 days.
   - **Stopped payments** move to *Ended* and leave the total, even without a cancellation email.
   - **Your corrections stick:** later receipts and full rescans can't bring back what you removed or merged.
   - `SUBSCRIPTION_VERSION` works like `CLASSIFIER_VERSION`: when it goes up, the next scan re-checks tracked emails.
4. Insights (`subscription-insights.service.ts`) normalize everything to monthly cost and build
   rule-based suggestions: planned cancels (cancel the day before renewal), trials ending, annual renewals
   within 30 days, overlapping services in the same category, price increases, failed payments,
   subscriptions with no recent receipt, and monthly→annual switches.

**In the UI** you can mark each one *Keep / Not sure / Cancel it*, mark it cancelled, edit it (manual edits
are pinned against future scans), remove mis-detected emails, add subscriptions manually, and pick a
display currency.

| Endpoint | Purpose |
|---|---|
| `GET /api/subscriptions` | List + summary + suggestions + scan status |
| `GET /api/subscriptions/:id` | Detail + email history |
| `POST /api/subscriptions` | Add manually |
| `PATCH /api/subscriptions/:id` | Edit / set decision / status |
| `DELETE /api/subscriptions/:id` | Remove (can be restored) |
| `POST /api/subscriptions/:id/verdict` | `{ verdict: "yes" \| "no" \| null, billing_cycle? }`: is it a subscription? |
| `POST /api/subscriptions/:id/merge` | Fold `{ from_id }` into this one |
| `POST /api/subscriptions/:id/reset` | Drop manual edits, re-derive from emails |
| `DELETE /api/subscriptions/:id/events/:eventId` | Unlink a mis-detected email |
| `POST /api/subscriptions/scan[?full=1]` | Scan now (`full=1` re-reads the whole window) |

Optional env vars: `SUBSCRIPTION_LOOKBACK_MONTHS` (default 14), `SUBSCRIPTION_MAX_MESSAGES` per run
(default 1500), `SUBSCRIPTION_FX_RATES` (JSON of units per 1 USD, e.g. `{"ILS":3.65}`).

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend runtime | Node.js v22.5+ |
| Backend framework | Express 4 + TypeScript |
| Database | SQLite via `node:sqlite` (built-in, no compilation) |
| Gmail integration | `googleapis` v144 |
| AI extraction | OpenAI `gpt-4o-mini` via `openai` SDK |
| Scheduler | `node-cron` |
| Logging | `winston` |
| Frontend | Next.js 14 (App Router) |
| Styling | Tailwind CSS 3 |
| Data fetching | SWR (with auto-polling) |
