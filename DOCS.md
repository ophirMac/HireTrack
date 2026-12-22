# HireTrack — Full Documentation

> Last updated: 2026-03-29

---

## Table of Contents

1. [Overview](#overview)
2. [Tech Stack](#tech-stack)
3. [Project Structure](#project-structure)
4. [Getting Started](#getting-started)
5. [Frontend](#frontend)
   - [Pages & Routes](#pages--routes)
   - [Components](#components)
   - [State Management](#state-management)
   - [Types & Interfaces](#types--interfaces)
6. [Backend](#backend)
   - [API Endpoints](#api-endpoints)
   - [Services](#services)
   - [Utilities](#utilities)
7. [Database Schema](#database-schema)
8. [Authentication](#authentication)
9. [Email Processing Pipeline](#email-processing-pipeline)
10. [Configuration](#configuration)
11. [User Workflows](#user-workflows)
12. [Architecture Notes](#architecture-notes)

---

## Overview

HireTrack is a single-user, local-first job application tracker. It combines two workflows:

- **Automatic:** Connects to Gmail via OAuth2 and uses OpenAI to scan, classify, and extract job-related emails — automatically populating a company dashboard with application statuses.
- **Manual:** A lead management system for proactively tracking companies before applying — logging outreach moves, contacts, and converting leads into the main dashboard.

All data is stored locally in SQLite. No external storage or accounts required beyond Gmail + OpenAI API keys.

---

## Tech Stack

### Frontend
| Technology | Version | Purpose |
|-----------|---------|---------|
| Next.js | 14 (App Router) | React framework, routing |
| TypeScript | 5.4.3 | Type safety |
| Tailwind CSS | 3 | Styling (dark theme) |
| SWR | — | Data fetching + polling |
| date-fns | — | Date formatting |
| clsx | — | Conditional classNames |

### Backend
| Technology | Version | Purpose |
|-----------|---------|---------|
| Node.js | v22.5+ | Runtime |
| Express | 4 | HTTP server |
| TypeScript | — | Type safety |
| SQLite | `node:sqlite` (built-in) | Database |
| Google APIs | v144 | Gmail OAuth2 + read access |
| OpenAI SDK | v4.29.0 | Email classification + extraction |
| node-cron | — | Daily incremental scan |
| Winston | — | Structured logging |
| axios | — | HTTP client |

---

## Project Structure

```
HireTrack/
├── package.json              # Workspace root (npm workspaces)
│
├── backend/
│   ├── src/
│   │   ├── index.ts          # Express app entry, route registration, cron setup
│   │   ├── db/
│   │   │   └── index.ts      # SQLite init, all DB types, schema creation
│   │   ├── routes/
│   │   │   ├── auth.ts       # Google OAuth2 routes
│   │   │   ├── companies.ts  # Company CRUD + contacts
│   │   │   ├── leads.ts      # Lead CRUD + moves + contacts
│   │   │   ├── review.ts     # Review queue, filtered mail, blocked senders
│   │   │   └── scan.ts       # Scan trigger, re-check + status
│   │   ├── services/
│   │   │   ├── gmail.service.ts    # Gmail OAuth2 + message fetching
│   │   │   ├── job-signals.ts      # Detection rules + checks (pure)
│   │   │   ├── pipeline-status.ts  # Stage from history (pure)
│   │   │   ├── openai.service.ts   # AI triage + analysis
│   │   │   ├── scanner.service.ts  # Pipeline orchestration
│   │   │   ├── company.service.ts  # Company dedup + aggregation
│   │   │   └── logo.service.ts     # Logo URL resolution + cache
│   │   └── utils/
│   │       ├── retry.ts      # withRetry(), withTimeout(), sleep()
│   │       └── logger.ts     # Winston logger instance
│   ├── data/
│   │   ├── hiretrack.db      # SQLite database (gitignored)
│   │   └── tokens.json       # Gmail OAuth tokens (gitignored)
│   └── logs/
│       ├── combined.log      # All log levels (JSON)
│       └── error.log         # Errors only (JSON)
│
└── frontend/
    ├── app/
    │   ├── layout.tsx         # Root layout (Sidebar + main content)
    │   ├── page.tsx           # Applications (/)
    │   ├── leads/
    │   │   ├── page.tsx       # Leads list (/leads)
    │   │   └── [id]/
    │   │       └── page.tsx   # Lead detail (/leads/:id)
    │   ├── companies/
    │   │   └── [id]/
    │   │       └── page.tsx   # Company detail (/companies/:id)
    │   ├── review/
    │   │   └── page.tsx       # Review (/review)
    │   ├── scan/
    │   │   └── page.tsx       # Sync (/scan)
    │   └── quick-lead/
    │       └── page.tsx       # Quick add lead (/quick-lead)
    ├── components/
    │   ├── Sidebar.tsx
    │   ├── Track.tsx
    │   ├── ApplicationForm.tsx
    │   ├── LeadFromLink.tsx
    │   ├── LeadOrigin.tsx
    │   ├── LeadForm.tsx
    │   ├── LeadStatusBadge.tsx
    │   ├── LeadMoveTimeline.tsx
    │   ├── ContactsPanel.tsx
    │   ├── CompanyContactsPanel.tsx
    │   └── ui/                # Menu, Toast, ConfirmDialog, StageControl, CompanyLogo, Icon
    └── lib/
        ├── stages.ts          # Stage names, colours, wording
        ├── types.ts           # Shared TypeScript interfaces
        └── api.ts             # API base URL + fetch helpers
```

---

## Getting Started

### Prerequisites
- Node.js v22.5+
- npm
- Google Cloud project with Gmail API enabled + OAuth2 credentials
- OpenAI API key

### Setup

```bash
# Install all workspaces
npm install

# Configure backend
cp backend/.env.example backend/.env
# Fill in: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OPENAI_API_KEY, SCAN_START_DATE

# Configure frontend
echo "NEXT_PUBLIC_API_URL=http://localhost:3001" > frontend/.env.local

# Start both servers
npm run dev
```

Backend runs on `http://localhost:3001`, frontend on `http://localhost:3000`.

On first launch, visit the dashboard and click "Connect Gmail" to complete OAuth2.

---

## Frontend

### Pages & Routes

#### `/` — Applications
- Every application on one shared timeline, grouped by stage; a dotted line shows how long it has been silent
- Filters: open, gone quiet (14 days without an email), closed, all; `/` focuses search
- Row menu: move stage, "Not a job application", remove; each can be undone
- Add an application by hand

#### `/review` — Review
- Needs you: unsure emails with the quote and the reason; add, save as lead, or mark as not a job
- Filtered out, Removed and Blocked senders: see and reverse what was hidden

#### `/leads` — Leads
- Jobs not applied to yet; filter, search, change status, "I applied" moves it to Applications
- Add from a job link or by hand

#### `/leads/:id` — Lead Detail
- Edit all lead fields (company, role, URL, contact, status, notes)
- `LeadMoveTimeline`: log and view interactions (date, description, person, link)
- `ContactsPanel`: manage outreach contacts with status tracking
- Convert lead to company (creates Company entry, sets status=`converted`)

#### `/companies/:id` — Company Detail
- Set the stage; edit name, role, website, job link and notes; merge duplicates
- Emails newest first, each with the quote that proves it, a Gmail link and "Not my application"
- Contacts, and the lead it started from

#### `/scan` — Sync
- Check for new emails, re-check tracked ones, reconnect Gmail, past scans

#### `/quick-lead` — Add a lead from a link
- The same form as "Add from link" on Leads, at its own address for bookmarking

---

### Components

| Component | File | Description |
|-----------|------|-------------|
| `Sidebar` | `components/Sidebar.tsx` | Sidebar on desktop, tab bar on phones; review count |
| `Track` | `components/Track.tsx` | One application drawn on the shared time axis |
| `ApplicationForm` | `components/ApplicationForm.tsx` | Add or edit an application |
| `LeadFromLink` | `components/LeadFromLink.tsx` | Paste a job link, check the details, save |
| `LeadOrigin` | `components/LeadOrigin.tsx` | The lead an application grew out of |
| `StageControl`, `Menu`, `Toast`, `ConfirmDialog` | `components/ui/` | Shared controls |
| `LeadForm` | `components/LeadForm.tsx` | Create/edit lead fields: company, role, URL, contact person, source, dates, status, notes |
| `LeadStatusBadge` | `components/LeadStatusBadge.tsx` | Color-coded pill for lead statuses |
| `LeadMoveTimeline` | `components/LeadMoveTimeline.tsx` | Chronological log of user actions on a lead (add/delete moves) |
| `ContactsPanel` | `components/ContactsPanel.tsx` | Lead outreach contacts: add, edit, delete, track contact status |
| `CompanyContactsPanel` | `components/CompanyContactsPanel.tsx` | Company contacts extracted from emails; add/edit/delete manually |

---

### State Management

SWR is used for all server state. Key patterns:

```typescript
// Auto-polling example
const { data, mutate } = useSWR('/api/companies', fetcher, { refreshInterval: 30000 })

// Optimistic delete
mutate(companies.filter(c => c.id !== id), false)
await fetch(`/api/companies/${id}`, { method: 'DELETE' })
mutate()

// Conditional polling (fast when scan is running)
const interval = isRunning ? 5000 : 30000
useSWR('/api/scan/status', fetcher, { refreshInterval: interval })
```

---

### Types & Interfaces

See `frontend/lib/types.ts`. Stage names, colours and event wording are in `frontend/lib/stages.ts`.

---

## Backend

### API Endpoints

#### Auth
| Method | Path | Description |
|--------|------|-------------|
| GET | `/auth/status` | Returns `{ authenticated: boolean }` |
| GET | `/auth/google` | Redirects to Google OAuth2 consent screen |
| GET | `/auth/callback` | Handles OAuth2 callback; saves tokens; redirects to frontend |

#### Companies
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/companies` | Applications with their events; `?dismissed=1` for removed ones |
| POST | `/api/companies` | Add by hand; 409 if it already exists |
| GET | `/api/companies/:id` | Company detail + interactions + contacts + source lead |
| PATCH | `/api/companies/:id` | Edit name, role, domain, job link, notes |
| PATCH | `/api/companies/:id/status` | Set the stage by hand |
| POST | `/api/companies/:id/dismiss` | Remove from the list; `{ not_a_job: true }` also teaches the detector |
| POST | `/api/companies/:id/restore` | Bring it back |
| POST | `/api/companies/:id/merge` | Merge into `{ into: id }` |
| PATCH | `/api/companies/:id/lead` | Update source lead fields (role, contact, notes) |
| DELETE | `/api/companies/:id` | Delete company and all related data |
| POST | `/api/companies/extract-linkedin` | AI-extract profile info from LinkedIn URL |
| GET | `/api/companies/:id/contacts` | List company contacts |
| POST | `/api/companies/:id/contacts` | Create company contact |
| PATCH | `/api/companies/:id/contacts/:contactId` | Update company contact |
| DELETE | `/api/companies/:id/contacts/:contactId` | Delete company contact |

#### Review
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/review` | `{ pending, filtered, blocked }` |
| POST | `/api/review/:id/accept` | Track the email (`company_name`, `role`, `status`) |
| POST | `/api/review/:id/reject` | Not a job |
| POST | `/api/review/:id/reset` | Back to the queue |
| POST | `/api/review/:id/lead` | Save as a lead |
| POST | `/api/review/blocked` | Block an address |
| DELETE | `/api/review/blocked/:address` | Unblock it |

#### Leads
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/leads` | List all leads; optional `?status=` filter |
| GET | `/api/leads/:id` | Lead detail + moves + contacts |
| POST | `/api/leads` | Create new lead |
| PATCH | `/api/leads/:id` | Update lead fields |
| DELETE | `/api/leads/:id` | Delete lead and related data |
| POST | `/api/leads/extract-url` | AI-extract company + role from job URL |
| POST | `/api/leads/:id/convert` | Convert lead → company on dashboard |
| GET | `/api/leads/:id/contacts` | List lead contacts |
| POST | `/api/leads/:id/contacts` | Add lead contact |
| PATCH | `/api/leads/:id/contacts/:contactId` | Update lead contact |
| DELETE | `/api/leads/:id/contacts/:contactId` | Delete lead contact |
| GET | `/api/leads/:id/moves` | List lead interaction moves |
| POST | `/api/leads/:id/moves` | Log a new move |
| DELETE | `/api/leads/:id/moves/:moveId` | Delete a move |

#### Scan
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/scan/status` | Current progress, active run, recent history |
| POST | `/api/scan/trigger` | Manually trigger scan (`{ type: 'historical' \| 'incremental' }`) |
| POST | `/api/scan/recheck` | Re-check the emails already tracked |
| GET | `/api/scan/runs` | Paginated scan run history |

---

### Services

#### `gmail.service.ts`
- Manages OAuth2 client lifecycle (token load, refresh, save to `tokens.json`)
- `listMessages(query, pageToken)` → paginated Gmail message list
- `getFullMessage(id)` → full message payload with body
- `parseEmailBody(payload)` → decodes base64 body parts (plain text preference)
- `isAuthenticated()` → checks if tokens exist

#### `job-signals.ts` and `pipeline-status.ts`
- Pure functions, no I/O: `screenEmail()` (rules before any AI), `decide()` (checks after it), `deriveStatus()` (stage)

#### `openai.service.ts`
- `triage(email)` → could this be about an application?
- `analyzeEmail(email, corrections)` → category, company, role, quote, confidence
- Lead helpers: company and role from a job page, profile details from LinkedIn

#### `scanner.service.ts`
- Historical, incremental and re-check runs, one at a time; failed reads are retried on the next scan

#### `company.service.ts`
- `match()`, `record()`: find or create the employer and add the email
- `acceptEmail()`, `rejectEmail()`, `resetEmail()`, `dismiss()`, `restore()`: your corrections

#### `logo.service.ts`
- `resolveLogoUrl(domain)` → background logo resolution with `logo_cache` table
- Returns cached URL if resolved within last N days

---

### Utilities

#### `retry.ts`
```typescript
withRetry(fn, maxAttempts, baseDelayMs)  // Exponential backoff retry
withTimeout(fn, timeoutMs)               // Promise timeout wrapper
sleep(ms)                                // Promisified setTimeout
```

#### `logger.ts`
- Winston instance with two transports:
  - Console: colored, human-readable
  - File (`combined.log`): JSON, all levels
  - File (`error.log`): JSON, errors only
- Log level controlled by `LOG_LEVEL` env var (default: `info`)

---

## Database Schema

### Tables

#### `companies`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | Auto-increment |
| `name` | TEXT NOT NULL | Company display name |
| `domain` | TEXT UNIQUE | Email domain; NULL if unknown |
| `logo_url` | TEXT | Resolved logo URL |
| `current_status` | TEXT | `applied` \| `interviewing` \| `offer` \| `rejected` |
| `status_override` | INTEGER | `1` = set by you; holds until a newer email |
| `status_override_at` | TEXT | When you set it |
| `role`, `notes`, `job_url` | TEXT | Your own details |
| `dismissed_at`, `dismissed_by` | TEXT | Hidden from the list, by `user` or `auto` |
| `first_interaction_at` | TEXT | ISO timestamp |
| `last_interaction_at` | TEXT | ISO timestamp |

#### `emails`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `gmail_message_id` | TEXT UNIQUE | Gmail message ID |
| `thread_id` | TEXT | Gmail thread ID |
| `subject` | TEXT | |
| `snippet` | TEXT | Gmail auto-snippet |
| `from_address` | TEXT | Sender email |
| `received_at` | TEXT | ISO timestamp |
| `body_text` | TEXT | Decoded plain-text body |
| `raw_payload_json` | TEXT | Full Gmail payload JSON |
| `full_body_fetched` | INTEGER | `0`/`1` |
| `processed_flag` | INTEGER | `0`/`1` — processed through pipeline |
| `initial_is_job_related` | INTEGER | Stage 1 result |
| `initial_classification_confidence` | REAL | Stage 1 confidence |
| `is_job_related` | INTEGER | Final classification |
| `final_classification_confidence` | REAL | Final confidence |
| `category` | TEXT | What the email is |
| `analysis_json` | TEXT | The AI's full answer |
| `decision_reason` | TEXT | Why it was kept or dropped |
| `review_state` | TEXT | Set while it waits for you |
| `user_label` | INTEGER | Your verdict: `1` job, `0` not |
| `classifier_version` | INTEGER | Version that judged it |

#### `job_interactions`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `company_id` | INTEGER FK | → `companies.id` |
| `email_id` | INTEGER FK UNIQUE | → `emails.id` |
| `role` | TEXT | Extracted job role |
| `status` | TEXT | `applied` \| `interviewing` \| `offer` \| `rejected` |
| `extracted_confidence` | REAL | AI confidence score |
| `raw_extraction_json` | TEXT | Full AI response JSON |

#### `scan_runs`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `started_at` | TEXT | ISO timestamp |
| `finished_at` | TEXT | ISO timestamp or NULL if running |
| `status` | TEXT | `running` \| `completed` \| `failed` |
| `emails_scanned` | INTEGER | |
| `job_emails_detected` | INTEGER | |
| `scan_type` | TEXT | `historical` \| `incremental` \| `recheck` |
| `error_message` | TEXT | Set on failure |

#### `sync_state` (single row, id=1)
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | Always `1` |
| `last_scanned_after` | TEXT | ISO timestamp cursor for incremental scans |
| `history_scan_completed` | INTEGER | `0`/`1` |
| `last_page_token` | TEXT | Gmail pagination resume token |
| `total_estimated_emails` | INTEGER | Estimated total for progress % |
| `total_processed_emails` | INTEGER | Actual processed count |

#### `logo_cache`
| Column | Type | Notes |
|--------|------|-------|
| `domain` | TEXT PK | Company domain |
| `logo_url` | TEXT | Resolved URL |
| `resolved_at` | TEXT | ISO timestamp |

#### `leads`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `company_name` | TEXT NOT NULL | |
| `role` | TEXT | |
| `job_url` | TEXT | |
| `contact_person` | TEXT | |
| `contact_source` | TEXT | `linkedin` \| `email` \| `referral` \| `event` \| `other` |
| `date_first_contacted` | TEXT | |
| `status` | TEXT | `researching` \| `contacted` \| `waiting_response` \| `preparing_to_apply` \| `applied` \| `converted` |
| `notes` | TEXT | |
| `converted_company_id` | INTEGER FK | → `companies.id` if converted |
| `created_at` | TEXT | ISO timestamp |

#### `lead_moves`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `lead_id` | INTEGER FK | → `leads.id` |
| `date` | TEXT | |
| `description` | TEXT NOT NULL | |
| `person_contacted` | TEXT | |
| `link` | TEXT | |

#### `lead_contacts`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `lead_id` | INTEGER FK | → `leads.id` |
| `name` | TEXT NOT NULL | |
| `role` | TEXT | |
| `linkedin_url` | TEXT | |
| `status` | TEXT | `identified` \| `connected` \| `messaged` \| `replied` \| `referred` |
| `notes` | TEXT | |

#### `company_contacts`
| Column | Type | Notes |
|--------|------|-------|
| `id` | INTEGER PK | |
| `company_id` | INTEGER FK | → `companies.id` |
| `name` | TEXT NOT NULL | |
| `role` | TEXT | |
| `linkedin_url` | TEXT | |
| `notes` | TEXT | |

---

## Authentication

### Gmail OAuth2 Flow

```
User → GET /auth/google
  → Backend generates Google auth URL (scope: gmail.readonly, access: offline)
  → User consents on Google screen
  → Google → GET /auth/callback?code=...
  → Backend exchanges code for tokens
  → Tokens saved to backend/data/tokens.json
  → Redirect to frontend (/)
```

- **Token refresh:** OAuth2Client emits `tokens` event on refresh; tokens file updated automatically
- **Token check:** `gmailService.isAuthenticated()` reads tokens file existence
- **Scope:** `gmail.readonly` — read-only access to Gmail messages

---

## Email Processing Pipeline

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

**When you find a mistake**, add it to `backend/test/fixtures.ts`, then:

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

### Scan Modes

| Mode | Trigger | Scope |
|------|---------|-------|
| **Historical** | First run OR manual trigger | All emails since `SCAN_START_DATE` |
| **Incremental** | Daily at 06:00 (cron) OR manual trigger | Emails since `last_scanned_after` + newest 20 |

### Rate Limiting
- Gmail: batches of 25 with 400ms inter-batch delay
- OpenAI: 3× retry with exponential backoff, 15s timeout per call

### Non-Job Sender Filtering
Configured via `.env`:
```
NON_JOB_SENDERS=news@example.com
NON_JOB_SENDER_DOMAINS=example.com
```
These are dropped before any AI call. Leave `linkedin.com` out: LinkedIn's application receipts are tracked, and its job alerts are already filtered by the rules.

---

## Configuration

### Backend `.env`
```bash
PORT=3001
BACKEND_PUBLIC_URL=http://localhost:3001
FRONTEND_ORIGIN=http://localhost:3000

# Google OAuth2
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:3001/auth/callback

# OpenAI
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini             # Optional

# Storage
HIRETRACK_DATA_DIR=                  # Optional; default backend/data

# Scanning
SCAN_START_DATE=2026/01/01          # Earliest date to scan from
NON_JOB_SENDERS=...                  # Comma-separated email addresses to skip
NON_JOB_SENDER_DOMAINS=...           # Comma-separated domains to skip

# Logging
LOG_LEVEL=info                       # debug | info | warn | error
```

### Frontend `.env.local`
```bash
NEXT_PUBLIC_API_URL=http://localhost:3001
```

---

## User Workflows

### Workflow 1: Automatic Inbox Scanning
1. Connect Gmail via OAuth (`/auth/google`)
2. Backend runs historical scan automatically
3. Daily cron at 06:00 runs incremental scan
4. Frontend polls `/api/scan/status` every 5s (when running) or 30s (idle)
5. Applications appear as emails are processed; unsure ones wait on `/review`

### Workflow 2: Manual Lead Tracking
1. User finds a job → navigates to `/quick-lead`
2. Pastes job URL → AI extracts company + role
3. Saves as lead with status `researching`
4. On `/leads/:id`: adds contacts, logs outreach moves
5. When ready to apply: converts lead → it appears in Applications

### Workflow 3: Correcting a Mistake
1. On `/`, open the row menu and choose "Not a job application" (Undo appears right away)
2. On `/companies/:id`, "Not my application" removes a single email
3. On `/review`, "It's a job" brings back something that was filtered out

---

## Architecture Notes

### Idempotency Guarantees
- `emails.gmail_message_id` UNIQUE → no duplicate email storage
- `job_interactions.email_id` UNIQUE → one event per email
- `processed_flag=1` → skip re-processing on next scan

### Crash Recovery
- On startup: any stale `status='running'` scan_run is marked `failed`
- Scan resumes from `last_page_token` stored in `sync_state`
- Already-processed emails skipped via `processed_flag`

### Single-User Design
- No auth layer on API routes: anyone who can reach the backend URL can read the data
- SQLite — no connection pooling needed
- `sync_state` is a single-row table (always `id=1`)
- Token file stored locally, not in DB

### Dark Theme
- Tailwind configured with custom `bg-surface`, `text-zinc-100` tokens
- All UI components use dark palette by default
