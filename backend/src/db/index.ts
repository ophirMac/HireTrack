// Using Node.js built-in SQLite (node:sqlite) — no native compilation required.
// Available since Node.js v22.5.0.
import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { DATA_DIR } from '../config/env';
import { deriveStatus } from '../services/pipeline-status';
import {
  CLASSIFIER_VERSION,
  isSharedDomain,
  normalizeCompanyName,
  registrableDomain,
  type EmailCategory,
  type PipelineStatus,
} from '../services/job-signals';
import { logger } from '../utils/logger';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Company {
  id: number;
  name: string;
  domain: string | null;
  logo_url: string | null;
  current_status: string;
  status_override: number;
  status_override_at: string | null;
  role: string | null;
  notes: string | null;
  job_url: string | null;
  /** Set when removed from the tracker. Kept so it can be restored. */
  dismissed_at: string | null;
  dismissed_by: 'user' | 'auto' | null;
  first_interaction_at: string | null;
  last_interaction_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CompanyEvent {
  at: string;
  status: PipelineStatus;
  category: EmailCategory | null;
}

export interface CompanyWithStats extends Company {
  interaction_count: number;
  latest_subject: string | null;
  latest_category: EmailCategory | null;
  /** Oldest → newest, for the timeline. */
  events: CompanyEvent[];
}

export interface Email {
  id: number;
  gmail_message_id: string;
  thread_id: string | null;
  subject: string | null;
  snippet: string | null;
  from_address: string | null;
  from_name: string | null;
  received_at: string | null;
  body_text: string | null;
  raw_payload_json: string | null;
  initial_is_job_related: number | null;
  initial_classification_confidence: number | null;
  is_job_related: number | null;
  final_classification_confidence: number | null;
  full_body_fetched: number;
  processed_flag: number;
  category: EmailCategory | null;
  analysis_json: string | null;
  decision_reason: string | null;
  review_state: ReviewState | null;
  user_label: number | null;
  labelled_at: string | null;
  classifier_version: number | null;
  created_at: string;
}

/** pending = waiting for the user, accepted / rejected = the user decided. */
export type ReviewState = 'pending' | 'accepted' | 'rejected';

export interface JobInteraction {
  id: number;
  company_id: number;
  email_id: number;
  role: string | null;
  status: PipelineStatus;
  category: EmailCategory | null;
  extracted_confidence: number | null;
  raw_extraction_json: string | null;
  created_at: string;
}

export interface JobInteractionWithEmail extends JobInteraction {
  subject: string | null;
  snippet: string | null;
  from_address: string | null;
  from_name: string | null;
  received_at: string | null;
  gmail_message_id: string;
  thread_id: string | null;
  decision_reason: string | null;
}

export interface ScanRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: string;
  emails_scanned: number;
  job_emails_detected: number;
  scan_type: string;
  error_message: string | null;
  created_at: string;
}

export interface SyncState {
  id: number;
  last_scanned_after: string | null;
  history_scan_completed: number;
  last_page_token: string | null;
  total_estimated_emails: number;
  total_processed_emails: number;
  updated_at: string;
}

// ─── DB Singleton ─────────────────────────────────────────────────────────────

const DB_PATH = path.join(DATA_DIR, 'hiretrack.db');
const SCHEMA_PATH_CANDIDATES = [
  path.join(__dirname, 'schema.sql'),
  path.join(__dirname, '../../src/db/schema.sql'),
  path.join(process.cwd(), 'dist/db/schema.sql'),
  path.join(process.cwd(), 'src/db/schema.sql'),
];

let _db: DatabaseSync | null = null;

function resolveSchemaPath(): string {
  for (const candidate of SCHEMA_PATH_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Database schema.sql not found. Checked: ${SCHEMA_PATH_CANDIDATES.join(', ')}`
  );
}

export function getDb(): DatabaseSync {
  if (!_db) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    _db = new DatabaseSync(DB_PATH);
    _db.exec('PRAGMA journal_mode = WAL');
    _db.exec('PRAGMA synchronous = NORMAL');
    _db.exec('PRAGMA foreign_keys = ON');

    // node:sqlite's exec() handles multi-statement SQL natively
    const schemaPath = resolveSchemaPath();
    const schema = fs.readFileSync(schemaPath, 'utf8');
    _db.exec(schema);
    ensureCompanyColumns(_db);
    ensureEmailColumns(_db);
    ensureLeadColumns(_db);
    ensureCompanyContactsTable(_db);
    ensureDetectionTables(_db);
    ensureCanonicalStatuses(_db);
    recomputeAllCompanies();

    logger.info('Database initialized', { path: DB_PATH });
  }
  return _db;
}

function ensureCompanyColumns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(companies)`).all() as Array<{ name: string }>;
  const hasStatusOverride = cols.some((c) => c.name === 'status_override');
  if (!hasStatusOverride) {
    db.exec(`ALTER TABLE companies ADD COLUMN status_override INTEGER NOT NULL DEFAULT 0`);
  }
  for (const col of ['status_override_at', 'role', 'notes', 'job_url', 'dismissed_at', 'dismissed_by']) {
    if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE companies ADD COLUMN ${col} TEXT`);
  }
}

function ensureDetectionTables(db: DatabaseSync): void {
  const interactionCols = db.prepare(`PRAGMA table_info(job_interactions)`).all() as Array<{ name: string }>;
  if (!interactionCols.some((c) => c.name === 'category')) {
    db.exec(`ALTER TABLE job_interactions ADD COLUMN category TEXT`);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_emails_review ON emails(review_state);

    CREATE TABLE IF NOT EXISTS blocked_senders (
      address     TEXT PRIMARY KEY,
      company_id  INTEGER REFERENCES companies(id) ON DELETE SET NULL,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

function ensureEmailColumns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(emails)`).all() as Array<{ name: string }>;
  const has = (name: string): boolean => cols.some((c) => c.name === name);

  if (!has('body_text')) {
    db.exec(`ALTER TABLE emails ADD COLUMN body_text TEXT`);
  }
  if (!has('initial_is_job_related')) {
    db.exec(`ALTER TABLE emails ADD COLUMN initial_is_job_related INTEGER`);
  }
  if (!has('initial_classification_confidence')) {
    db.exec(`ALTER TABLE emails ADD COLUMN initial_classification_confidence REAL`);
  }
  if (!has('final_classification_confidence')) {
    db.exec(`ALTER TABLE emails ADD COLUMN final_classification_confidence REAL`);
  }
  for (const col of ['category', 'analysis_json', 'decision_reason', 'review_state', 'labelled_at']) {
    if (!has(col)) db.exec(`ALTER TABLE emails ADD COLUMN ${col} TEXT`);
  }
  for (const col of ['user_label', 'classifier_version']) {
    if (!has(col)) db.exec(`ALTER TABLE emails ADD COLUMN ${col} INTEGER`);
  }
  if (!has('full_body_fetched')) {
    db.exec(`ALTER TABLE emails ADD COLUMN full_body_fetched INTEGER NOT NULL DEFAULT 0`);
  }
}

function ensureLeadColumns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'job_url')) {
    db.exec(`ALTER TABLE leads ADD COLUMN job_url TEXT`);
  }
}

function ensureCompanyContactsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_contacts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name         TEXT    NOT NULL,
      role         TEXT,
      linkedin_url TEXT,
      notes        TEXT,
      created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_company_contacts_company_id
      ON company_contacts(company_id);
  `);
}

function ensureCanonicalStatuses(db: DatabaseSync): void {
  db.exec(`
    UPDATE job_interactions
       SET status = CASE
         WHEN lower(status) = 'offer' THEN 'offer'
         WHEN lower(status) IN ('rejected', 'rejection') THEN 'rejected'
         WHEN lower(status) IN ('interviewing', 'interview', 'assignment') THEN 'interviewing'
         ELSE 'applied'
       END;

    UPDATE companies
       SET current_status = CASE
         WHEN lower(current_status) = 'offer' THEN 'offer'
         WHEN lower(current_status) IN ('rejected', 'rejection') THEN 'rejected'
         WHEN lower(current_status) IN ('interviewing', 'interview', 'assignment') THEN 'interviewing'
         ELSE 'applied'
       END;
  `);
}

/** Convert null-prototype objects returned by node:sqlite to plain objects */
function row<T>(obj: unknown): T {
  return Object.assign({}, obj) as T;
}

function rows<T>(arr: unknown[]): T[] {
  return arr.map((o) => Object.assign({}, o) as T);
}

// ─── Companies ────────────────────────────────────────────────────────────────

/** Runs fn atomically. Not reentrant. */
export function transaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listCompanies(opts: { dismissed?: boolean } = {}): CompanyWithStats[] {
  const db = getDb();
  const companies = rows<Company>(
    db
      .prepare(
        `SELECT * FROM companies
          WHERE dismissed_at IS ${opts.dismissed ? 'NOT NULL' : 'NULL'}
          ORDER BY ${opts.dismissed ? 'dismissed_at' : 'last_interaction_at'} DESC`
      )
      .all()
  );
  const events = rows<CompanyEvent & { company_id: number; role: string | null; subject: string | null }>(
    db
      .prepare(
        `SELECT ji.company_id, ji.status, ji.category, ji.role, e.subject,
                COALESCE(e.received_at, ji.created_at) AS at
           FROM job_interactions ji
           JOIN emails e ON e.id = ji.email_id
          ORDER BY at ASC`
      )
      .all()
  );

  const byCompany = new Map<number, typeof events>();
  for (const e of events) {
    const list = byCompany.get(e.company_id);
    if (list) list.push(e);
    else byCompany.set(e.company_id, [e]);
  }

  return companies.map((c) => {
    const list = byCompany.get(c.id) ?? [];
    const latest = list[list.length - 1];
    return {
      ...c,
      role: c.role ?? [...list].reverse().find((e) => e.role)?.role ?? null,
      interaction_count: list.length,
      latest_subject: latest?.subject ?? null,
      latest_category: latest?.category ?? null,
      events: list.map(({ at, status, category }) => ({ at, status, category })),
    };
  });
}

export function getCompanyById(id: number): Company | undefined {
  const r = getDb().prepare(`SELECT * FROM companies WHERE id = ?`).get(id);
  return r ? row<Company>(r) : undefined;
}

/** Matches on the employer's own domain. Platform domains never identify a company. */
export function findCompanyByDomain(domain: string): Company | undefined {
  const reg = registrableDomain(domain);
  if (!reg || isSharedDomain(reg)) return undefined;
  const r = getDb()
    .prepare(`SELECT * FROM companies WHERE lower(domain) = @d OR lower(domain) LIKE '%.' || @d ORDER BY dismissed_at IS NOT NULL LIMIT 1`)
    .get({ d: reg });
  return r ? row<Company>(r) : undefined;
}

/** Exact match after normalisation ("Wix.com Ltd" = "WIX"), never a substring. */
export function findCompanyByName(name: string): Company | undefined {
  const target = normalizeCompanyName(name);
  if (!target) return undefined;
  return rows<Company>(getDb().prepare(`SELECT * FROM companies ORDER BY dismissed_at IS NOT NULL, id`).all()).find(
    (c) => normalizeCompanyName(c.name) === target
  );
}

/**
 * The company another email in this thread belongs to. Only counts emails the
 * current classifier or the user vouched for, so old mistakes don't spread.
 */
export function findCompanyByThread(threadId: string | null, excludeEmailId: number): Company | undefined {
  if (!threadId) return undefined;
  const r = getDb()
    .prepare(
      `SELECT c.* FROM companies c
         JOIN job_interactions ji ON ji.company_id = c.id
         JOIN emails e ON e.id = ji.email_id
        WHERE e.thread_id = @threadId AND e.id != @excludeEmailId AND c.dismissed_at IS NULL
          AND (e.user_label = 1 OR e.classifier_version >= @version)
        LIMIT 1`
    )
    .get({ threadId, excludeEmailId, version: CLASSIFIER_VERSION });
  return r ? row<Company>(r) : undefined;
}

export function createCompany(data: {
  name: string;
  domain?: string | null;
  logo_url?: string | null;
  current_status?: string;
  role?: string | null;
  notes?: string | null;
  job_url?: string | null;
  first_interaction_at?: string;
  last_interaction_at?: string;
}): Company {
  const result = getDb()
    .prepare(
      `INSERT INTO companies (name, domain, logo_url, current_status, role, notes, job_url, first_interaction_at, last_interaction_at)
       VALUES (@name, @domain, @logo_url, @current_status, @role, @notes, @job_url, @first_interaction_at, @last_interaction_at)
       RETURNING *`
    )
    .get({
      name: data.name,
      domain: data.domain ?? null,
      logo_url: data.logo_url ?? null,
      current_status: data.current_status ?? 'applied',
      role: data.role ?? null,
      notes: data.notes ?? null,
      job_url: data.job_url ?? null,
      first_interaction_at: data.first_interaction_at ?? null,
      last_interaction_at: data.last_interaction_at ?? null,
    });
  return row<Company>(result);
}

const NOW_SQL = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

export function updateCompanyStatusManual(id: number, status: string): void {
  getDb()
    .prepare(
      `UPDATE companies
          SET current_status = @status, status_override = 1, status_override_at = ${NOW_SQL}, updated_at = ${NOW_SQL}
        WHERE id = @id`
    )
    .run({ id, status });
}

export function updateCompany(
  id: number,
  data: Partial<Pick<Company, 'name' | 'domain' | 'role' | 'notes' | 'job_url' | 'logo_url'>>
): Company | undefined {
  const keys = Object.keys(data);
  if (keys.length > 0) {
    getDb()
      .prepare(`UPDATE companies SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = ${NOW_SQL} WHERE id = @id`)
      .run({ id, ...data });
  }
  return getCompanyById(id);
}

/**
 * Recalculates stage and dates from the company's emails. A stage the user set
 * by hand holds until a newer email moves the process on.
 */
export function recomputeCompany(id: number): void {
  const company = getCompanyById(id);
  if (!company) return;
  const events = getInteractionsByCompany(id).map((i) => ({
    status: i.status,
    category: i.category,
    role: i.role,
    threadId: i.thread_id,
    at: i.received_at ?? i.created_at,
  }));
  if (events.length === 0) return;

  let status = deriveStatus(events);
  let override = company.status_override;
  if (override) {
    const since = company.status_override_at;
    const superseded = since !== null && events.some((e) => e.at > since && e.status !== 'applied' && e.status !== company.current_status);
    if (superseded) override = 0;
    else status = company.current_status as PipelineStatus;
  }

  const dates = events.map((e) => e.at).sort();
  getDb()
    .prepare(
      `UPDATE companies
          SET current_status = @status, status_override = @override,
              first_interaction_at = @first, last_interaction_at = @last, updated_at = ${NOW_SQL}
        WHERE id = @id`
    )
    .run({ id, status, override, first: dates[0], last: dates[dates.length - 1] });
}

function recomputeAllCompanies(): void {
  for (const { id } of getDb().prepare(`SELECT id FROM companies`).all() as Array<{ id: number }>) recomputeCompany(id);
}

export function dismissCompany(id: number, by: 'user' | 'auto'): void {
  getDb().prepare(`UPDATE companies SET dismissed_at = ${NOW_SQL}, dismissed_by = @by WHERE id = @id`).run({ id, by });
}

export function restoreCompany(id: number): void {
  getDb().prepare(`UPDATE companies SET dismissed_at = NULL, dismissed_by = NULL WHERE id = ?`).run(id);
}

/** Something the user added by hand means the company stays, whatever the emails say. */
export function isCuratedCompany(id: number): boolean {
  const r = getDb()
    .prepare(
      `SELECT (c.status_override = 1
               OR COALESCE(c.role, c.notes, c.job_url) IS NOT NULL
               OR EXISTS (SELECT 1 FROM company_contacts WHERE company_id = c.id)
               OR EXISTS (SELECT 1 FROM leads WHERE converted_company_id = c.id)
               OR EXISTS (SELECT 1 FROM job_interactions ji JOIN emails e ON e.id = ji.email_id
                           WHERE ji.company_id = c.id AND e.user_label = 1)) AS curated
         FROM companies c WHERE c.id = ?`
    )
    .get(id) as { curated: number } | undefined;
  return r?.curated === 1;
}

/** Hides a company that was only ever backed by emails which are now gone. */
export function dismissIfEmpty(id: number): boolean {
  const { n } = getDb().prepare(`SELECT COUNT(*) AS n FROM job_interactions WHERE company_id = ?`).get(id) as { n: number };
  if (n > 0 || isCuratedCompany(id)) return false;
  dismissCompany(id, 'auto');
  return true;
}

/** Moves everything from one company into another and deletes the empty one. */
export function mergeCompanies(fromId: number, intoId: number): void {
  transaction(() => {
    const db = getDb();
    const from = getCompanyById(fromId);
    const into = getCompanyById(intoId);
    if (!from || !into) throw new Error('Company not found');
    db.prepare(`UPDATE job_interactions SET company_id = ? WHERE company_id = ?`).run(intoId, fromId);
    db.prepare(`UPDATE company_contacts SET company_id = ? WHERE company_id = ?`).run(intoId, fromId);
    db.prepare(`UPDATE leads SET converted_company_id = ? WHERE converted_company_id = ?`).run(intoId, fromId);
    db.prepare(`DELETE FROM companies WHERE id = ?`).run(fromId);
    updateCompany(intoId, {
      domain: into.domain ?? from.domain,
      logo_url: into.logo_url ?? from.logo_url,
      role: into.role ?? from.role,
      job_url: into.job_url ?? from.job_url,
      notes: [into.notes, from.notes].filter(Boolean).join('\n\n') || null,
    });
    recomputeCompany(intoId);
  });
}

/**
 * Older versions stored the platform's domain (greenhouse-mail.io, gmail.com…)
 * on companies, which merged unrelated employers. Clears those.
 */
export function clearSharedCompanyDomains(): number {
  const db = getDb();
  let cleared = 0;
  for (const c of rows<Company>(db.prepare(`SELECT * FROM companies WHERE domain IS NOT NULL`).all())) {
    const reg = registrableDomain(c.domain);
    if (!isSharedDomain(reg)) continue;
    if (normalizeCompanyName(reg!.split('.')[0]).startsWith(normalizeCompanyName(c.name))) continue; // e.g. a job at Greenhouse
    db.prepare(`UPDATE companies SET domain = NULL, logo_url = NULL WHERE id = ?`).run(c.id);
    cleared++;
  }
  return cleared;
}

export function deleteCompany(id: number): boolean {
  const result = getDb()
    .prepare(`DELETE FROM companies WHERE id = ?`)
    .run(id);
  return (result as { changes: number }).changes > 0;
}

export function updateCompanyLogo(id: number, logoUrl: string): void {
  getDb()
    .prepare(
      `UPDATE companies
          SET logo_url = @logo_url,
              updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = @id`
    )
    .run({ id, logo_url: logoUrl });
}

// ─── Emails ───────────────────────────────────────────────────────────────────

export function getEmailByGmailMessageId(gmailMessageId: string): Email | undefined {
  const r = getDb()
    .prepare(`SELECT * FROM emails WHERE gmail_message_id = ?`)
    .get(gmailMessageId);
  return r ? row<Email>(r) : undefined;
}

export function upsertEmail(data: {
  gmail_message_id: string;
  thread_id?: string | null;
  subject?: string | null;
  snippet?: string | null;
  from_address?: string | null;
  from_name?: string | null;
  received_at?: string | null;
  body_text?: string | null;
  raw_payload_json?: string | null;
  full_body_fetched?: number;
}): Email {
  const result = getDb()
    .prepare(
      `INSERT INTO emails
         (gmail_message_id, thread_id, subject, snippet, from_address, from_name, received_at, body_text, raw_payload_json, full_body_fetched)
       VALUES
         (@gmail_message_id, @thread_id, @subject, @snippet, @from_address, @from_name, @received_at, @body_text, @raw_payload_json, @full_body_fetched)
       ON CONFLICT(gmail_message_id) DO UPDATE SET
         thread_id        = COALESCE(excluded.thread_id, emails.thread_id),
         subject          = COALESCE(excluded.subject, emails.subject),
         snippet          = COALESCE(excluded.snippet, emails.snippet),
         from_address     = COALESCE(excluded.from_address, emails.from_address),
         from_name        = COALESCE(excluded.from_name, emails.from_name),
         received_at      = COALESCE(excluded.received_at, emails.received_at),
         body_text        = COALESCE(excluded.body_text, emails.body_text),
         raw_payload_json = CASE
                              WHEN excluded.full_body_fetched = 1 THEN excluded.raw_payload_json
                              WHEN emails.raw_payload_json IS NULL THEN excluded.raw_payload_json
                              ELSE emails.raw_payload_json
                            END,
         full_body_fetched = MAX(emails.full_body_fetched, excluded.full_body_fetched)
       RETURNING *`
    )
    .get({
      gmail_message_id: data.gmail_message_id,
      thread_id: data.thread_id ?? null,
      subject: data.subject ?? null,
      snippet: data.snippet ?? null,
      from_address: data.from_address ?? null,
      from_name: data.from_name ?? null,
      received_at: data.received_at ?? null,
      body_text: data.body_text ?? null,
      raw_payload_json: data.raw_payload_json ?? null,
      full_body_fetched: data.full_body_fetched ?? 0,
    });
  return row<Email>(result);
}

/** Records the final verdict for an email and marks it processed. */
export function saveEmailDecision(
  id: number,
  d: {
    isJob: boolean;
    category?: EmailCategory | null;
    confidence?: number | null;
    analysisJson?: string | null;
    reason: string;
    reviewState?: ReviewState | null;
    classifierVersion: number;
  }
): void {
  getDb()
    .prepare(
      `UPDATE emails
          SET is_job_related = @is_job, category = @category, final_classification_confidence = @confidence,
              analysis_json = @analysis, decision_reason = @reason, review_state = @review_state,
              classifier_version = @version, processed_flag = 1
        WHERE id = @id`
    )
    .run({
      id,
      is_job: d.isJob ? 1 : 0,
      category: d.category ?? null,
      confidence: d.confidence ?? null,
      analysis: d.analysisJson ?? null,
      reason: d.reason.slice(0, 400),
      review_state: d.reviewState ?? null,
      version: d.classifierVersion,
    });
}

/** The user's own verdict. null clears it and puts the email back in review. */
export function labelEmail(id: number, isJob: boolean | null): void {
  getDb()
    .prepare(
      `UPDATE emails
          SET user_label = @label, labelled_at = ${NOW_SQL}, review_state = @state,
              is_job_related = @is_job, processed_flag = 1
        WHERE id = @id`
    )
    .run({
      id,
      label: isJob === null ? null : isJob ? 1 : 0,
      state: isJob === null ? 'pending' : isJob ? 'accepted' : 'rejected',
      is_job: isJob ? 1 : 0,
    });
}

export function listReviewEmails(kind: 'pending' | 'filtered', limit = 100): Email[] {
  // "Filtered" shows only near misses: mail that got as far as full analysis.
  const where =
    kind === 'pending'
      ? `review_state = 'pending'`
      : `is_job_related = 0 AND COALESCE(review_state, '') != 'pending' AND (analysis_json IS NOT NULL OR user_label = 0)`;
  return rows<Email>(
    getDb().prepare(`SELECT * FROM emails WHERE ${where} ORDER BY received_at DESC LIMIT ?`).all(limit)
  );
}

export function countPendingReviews(): number {
  return (getDb().prepare(`SELECT COUNT(*) AS n FROM emails WHERE review_state = 'pending'`).get() as { n: number }).n;
}

export function listCorrections(limit = 10): Array<{ subject: string | null; from_address: string | null; user_label: number }> {
  return rows(
    getDb()
      .prepare(
        `SELECT subject, from_address, user_label FROM emails
          WHERE user_label IS NOT NULL ORDER BY labelled_at DESC LIMIT ?`
      )
      .all(limit)
  );
}

/** Tracked emails judged by an older classifier that the user hasn't confirmed. */
export function listEmailsToRecheck(version: number): Email[] {
  return rows<Email>(
    getDb()
      .prepare(
        `SELECT e.* FROM emails e JOIN job_interactions ji ON ji.email_id = e.id
          WHERE e.user_label IS NULL AND COALESCE(e.classifier_version, 0) < ?
          ORDER BY e.received_at ASC`
      )
      .all(version)
  );
}

/** Older versions discarded all LinkedIn mail, real application receipts included. */
export function requeueLinkedInApplications(version: number): number {
  const r = getDb()
    .prepare(
      `UPDATE emails SET processed_flag = 0, is_job_related = NULL
        WHERE from_address LIKE '%linkedin.com%' AND is_job_related = 0 AND user_label IS NULL
          AND COALESCE(classifier_version, 0) < ?
          AND (subject LIKE '%your application%' OR subject LIKE '%application was sent%')`
    )
    .run(version) as { changes: number };
  return Number(r.changes);
}

// ─── Blocked senders ──────────────────────────────────────────────────────────

export interface BlockedSender {
  address: string;
  company_id: number | null;
  created_at: string;
}

export function listBlockedSenders(): BlockedSender[] {
  return rows<BlockedSender>(getDb().prepare(`SELECT * FROM blocked_senders ORDER BY created_at DESC`).all());
}

export function isBlockedSender(address: string | null): boolean {
  return !!address && !!getDb().prepare(`SELECT 1 FROM blocked_senders WHERE address = ?`).get(address);
}

export function blockSender(address: string, companyId: number | null = null): void {
  getDb().prepare(`INSERT OR IGNORE INTO blocked_senders (address, company_id) VALUES (?, ?)`).run(address, companyId);
}

export function unblockSender(address: string): boolean {
  return Number(getDb().prepare(`DELETE FROM blocked_senders WHERE address = ?`).run(address).changes) > 0;
}

export function unblockCompanySenders(companyId: number): void {
  getDb().prepare(`DELETE FROM blocked_senders WHERE company_id = ?`).run(companyId);
}

export function getEmailById(id: number): Email | undefined {
  const r = getDb().prepare(`SELECT * FROM emails WHERE id = ?`).get(id);
  return r ? row<Email>(r) : undefined;
}

export function listPendingEmailMessageIds(limit = 500): string[] {
  const rows = getDb()
    .prepare(
      `SELECT gmail_message_id
         FROM emails
        WHERE processed_flag = 0
        ORDER BY created_at ASC
        LIMIT ?`
    )
    .all(limit) as Array<{ gmail_message_id: string }>;

  return rows.map((r) => r.gmail_message_id);
}

// ─── Job Interactions ─────────────────────────────────────────────────────────

export function createJobInteraction(data: {
  company_id: number;
  email_id: number;
  role?: string | null;
  status: PipelineStatus;
  category?: EmailCategory | null;
  extracted_confidence?: number | null;
}): JobInteraction {
  const result = getDb()
    .prepare(
      `INSERT INTO job_interactions (company_id, email_id, role, status, category, extracted_confidence)
       VALUES (@company_id, @email_id, @role, @status, @category, @extracted_confidence)
       ON CONFLICT(email_id) DO UPDATE SET
         company_id = excluded.company_id, role = excluded.role, status = excluded.status,
         category = excluded.category, extracted_confidence = excluded.extracted_confidence
       RETURNING *`
    )
    .get({
      company_id: data.company_id,
      email_id: data.email_id,
      role: data.role ?? null,
      status: data.status,
      category: data.category ?? null,
      extracted_confidence: data.extracted_confidence ?? null,
    });
  return row<JobInteraction>(result);
}

export function getInteractionByEmail(emailId: number): JobInteraction | undefined {
  const r = getDb().prepare(`SELECT * FROM job_interactions WHERE email_id = ?`).get(emailId);
  return r ? row<JobInteraction>(r) : undefined;
}

export function deleteInteractionByEmail(emailId: number): void {
  getDb().prepare(`DELETE FROM job_interactions WHERE email_id = ?`).run(emailId);
}

export function getInteractionsByCompany(
  companyId: number
): JobInteractionWithEmail[] {
  return rows<JobInteractionWithEmail>(
    getDb()
      .prepare(
        `SELECT ji.*,
                e.subject, e.snippet, e.from_address, e.from_name, e.received_at,
                e.gmail_message_id, e.thread_id, e.decision_reason
           FROM job_interactions ji
           JOIN emails e ON e.id = ji.email_id
          WHERE ji.company_id = ?
          ORDER BY COALESCE(e.received_at, ji.created_at) DESC`
      )
      .all(companyId)
  );
}

// ─── Scan Runs ────────────────────────────────────────────────────────────────

export function createScanRun(scanType: 'historical' | 'incremental' | 'recheck'): ScanRun {
  const result = getDb()
    .prepare(
      `INSERT INTO scan_runs (started_at, scan_type, status)
       VALUES (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), ?, 'running')
       RETURNING *`
    )
    .get(scanType);
  return row<ScanRun>(result);
}

export function updateScanRun(
  id: number,
  data: {
    status?: string;
    emails_scanned?: number;
    job_emails_detected?: number;
    error_message?: string | null;
    finished_at?: string;
  }
): void {
  const fields: string[] = [];
  const params: Record<string, unknown> = { id };

  if (data.status !== undefined) {
    fields.push('status = @status');
    params.status = data.status;
  }
  if (data.emails_scanned !== undefined) {
    fields.push('emails_scanned = @emails_scanned');
    params.emails_scanned = data.emails_scanned;
  }
  if (data.job_emails_detected !== undefined) {
    fields.push('job_emails_detected = @job_emails_detected');
    params.job_emails_detected = data.job_emails_detected;
  }
  if (data.error_message !== undefined) {
    fields.push('error_message = @error_message');
    params.error_message = data.error_message;
  }
  if (data.finished_at !== undefined) {
    fields.push('finished_at = @finished_at');
    params.finished_at = data.finished_at;
  }

  if (fields.length === 0) return;
  getDb()
    .prepare(`UPDATE scan_runs SET ${fields.join(', ')} WHERE id = @id`)
    .run(params);
}

export function getActiveScanRun(): ScanRun | undefined {
  const r = getDb()
    .prepare(`SELECT * FROM scan_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`)
    .get();
  return r ? row<ScanRun>(r) : undefined;
}

/** A run still marked running at boot was cut off by a restart. */
export function failInterruptedScanRuns(): void {
  getDb().exec(
    `UPDATE scan_runs SET status = 'failed', error_message = 'Interrupted by a server restart',
            finished_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE status = 'running'`
  );
}

export function listScanRuns(limit = 20): ScanRun[] {
  return rows<ScanRun>(
    getDb()
      .prepare(`SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT ?`)
      .all(limit)
  );
}

// ─── Sync State ───────────────────────────────────────────────────────────────

export function getSyncState(): SyncState {
  const r = getDb().prepare(`SELECT * FROM sync_state WHERE id = 1`).get();
  return row<SyncState>(r);
}

export function updateSyncState(
  data: Partial<Omit<SyncState, 'id' | 'updated_at'>>
): void {
  const fields: string[] = [
    `updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
  ];
  const params: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    fields.push(`${key} = @${key}`);
    params[key] = value;
  }

  getDb()
    .prepare(`UPDATE sync_state SET ${fields.join(', ')} WHERE id = 1`)
    .run(params);
}

// ─── Logo Cache ───────────────────────────────────────────────────────────────

export function getLogoCache(domain: string): string | null {
  const r = getDb()
    .prepare(`SELECT logo_url FROM logo_cache WHERE domain = ?`)
    .get(domain) as { logo_url: string } | undefined;
  return r?.logo_url ?? null;
}

export function setLogoCache(domain: string, logoUrl: string | null): void {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO logo_cache (domain, logo_url, resolved_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
    )
    .run(domain, logoUrl);
}

// ─── Leads ────────────────────────────────────────────────────────────────────

export interface Lead {
  id: number;
  company_name: string;
  role: string | null;
  job_url: string | null;
  contact_person: string | null;
  contact_source: string | null;
  date_first_contacted: string | null;
  status: string;
  notes: string | null;
  converted_company_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface LeadWithMoveCount extends Lead {
  move_count: number;
}

export interface LeadMove {
  id: number;
  lead_id: number;
  date: string;
  description: string;
  person_contacted: string | null;
  link: string | null;
  created_at: string;
}

export interface LeadContact {
  id: number;
  lead_id: number;
  name: string;
  role: string | null;
  linkedin_url: string | null;
  status: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export function listLeads(status?: string): LeadWithMoveCount[] {
  const db = getDb();
  if (status && status !== 'all') {
    return rows<LeadWithMoveCount>(
      db
        .prepare(
          `SELECT l.*, COUNT(lm.id) AS move_count
             FROM leads l
             LEFT JOIN lead_moves lm ON lm.lead_id = l.id
            WHERE l.status = ?
            GROUP BY l.id
            ORDER BY l.updated_at DESC`
        )
        .all(status)
    );
  }
  return rows<LeadWithMoveCount>(
    db
      .prepare(
        `SELECT l.*, COUNT(lm.id) AS move_count
           FROM leads l
           LEFT JOIN lead_moves lm ON lm.lead_id = l.id
          GROUP BY l.id
          ORDER BY l.updated_at DESC`
      )
      .all()
  );
}

export function getLeadById(id: number): Lead | undefined {
  const r = getDb().prepare(`SELECT * FROM leads WHERE id = ?`).get(id);
  return r ? row<Lead>(r) : undefined;
}

export function getLeadByConvertedCompanyId(companyId: number): Lead | undefined {
  const r = getDb()
    .prepare(`SELECT * FROM leads WHERE converted_company_id = ? LIMIT 1`)
    .get(companyId);
  return r ? row<Lead>(r) : undefined;
}

export function findLeadByCompanyName(name: string): Lead | undefined {
  const target = normalizeCompanyName(name);
  if (!target) return undefined;
  return rows<Lead>(getDb().prepare(`SELECT * FROM leads WHERE status != 'converted'`).all()).find(
    (l) => normalizeCompanyName(l.company_name) === target
  );
}

export function createLead(data: {
  company_name: string;
  role?: string | null;
  job_url?: string | null;
  contact_person?: string | null;
  contact_source?: string | null;
  date_first_contacted?: string | null;
  status?: string;
  notes?: string | null;
}): Lead {
  const result = getDb()
    .prepare(
      `INSERT INTO leads (company_name, role, job_url, contact_person, contact_source, date_first_contacted, status, notes)
       VALUES (@company_name, @role, @job_url, @contact_person, @contact_source, @date_first_contacted, @status, @notes)
       RETURNING *`
    )
    .get({
      company_name: data.company_name,
      role: data.role ?? null,
      job_url: data.job_url ?? null,
      contact_person: data.contact_person ?? null,
      contact_source: data.contact_source ?? null,
      date_first_contacted: data.date_first_contacted ?? null,
      status: data.status ?? 'researching',
      notes: data.notes ?? null,
    });
  return row<Lead>(result);
}

export function updateLead(
  id: number,
  data: Partial<Pick<Lead, 'company_name' | 'role' | 'job_url' | 'contact_person' | 'contact_source' | 'date_first_contacted' | 'status' | 'notes'>>
): Lead | undefined {
  const fields: string[] = [`updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`];
  const params: Record<string, unknown> = { id };

  for (const [key, value] of Object.entries(data)) {
    fields.push(`${key} = @${key}`);
    params[key] = value;
  }

  if (fields.length === 1) return getLeadById(id); // only updated_at, nothing changed

  getDb()
    .prepare(`UPDATE leads SET ${fields.join(', ')} WHERE id = @id`)
    .run(params);

  return getLeadById(id);
}

export function deleteLead(id: number): boolean {
  const result = getDb().prepare(`DELETE FROM leads WHERE id = ?`).run(id);
  return (result as { changes: number }).changes > 0;
}

export function convertLead(leadId: number, companyId: number): void {
  getDb()
    .prepare(
      `UPDATE leads
          SET status = 'converted',
              converted_company_id = @company_id,
              updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = @id`
    )
    .run({ id: leadId, company_id: companyId });
  // Carry over what the lead already knew
  getDb()
    .prepare(
      `UPDATE companies
          SET role = COALESCE(role, (SELECT role FROM leads WHERE id = @id)),
              job_url = COALESCE(job_url, (SELECT job_url FROM leads WHERE id = @id))
        WHERE id = @company_id`
    )
    .run({ id: leadId, company_id: companyId });
}

// ─── Lead Moves ───────────────────────────────────────────────────────────────

export function listLeadMoves(leadId: number): LeadMove[] {
  return rows<LeadMove>(
    getDb()
      .prepare(`SELECT * FROM lead_moves WHERE lead_id = ? ORDER BY date DESC, created_at DESC`)
      .all(leadId)
  );
}

export function createLeadMove(data: {
  lead_id: number;
  date: string;
  description: string;
  person_contacted?: string | null;
  link?: string | null;
}): LeadMove {
  const result = getDb()
    .prepare(
      `INSERT INTO lead_moves (lead_id, date, description, person_contacted, link)
       VALUES (@lead_id, @date, @description, @person_contacted, @link)
       RETURNING *`
    )
    .get({
      lead_id: data.lead_id,
      date: data.date,
      description: data.description,
      person_contacted: data.person_contacted ?? null,
      link: data.link ?? null,
    });
  return row<LeadMove>(result);
}

export function deleteLeadMove(id: number): boolean {
  const result = getDb().prepare(`DELETE FROM lead_moves WHERE id = ?`).run(id);
  return (result as { changes: number }).changes > 0;
}

// ─── Lead Contacts ────────────────────────────────────────────────────────────

export function listLeadContacts(leadId: number): LeadContact[] {
  return rows<LeadContact>(
    getDb()
      .prepare(`SELECT * FROM lead_contacts WHERE lead_id = ? ORDER BY created_at ASC`)
      .all(leadId)
  );
}

export function getLeadContactById(id: number): LeadContact | undefined {
  const r = getDb().prepare(`SELECT * FROM lead_contacts WHERE id = ?`).get(id);
  return r ? row<LeadContact>(r) : undefined;
}

export function createLeadContact(data: {
  lead_id: number;
  name: string;
  role?: string | null;
  linkedin_url?: string | null;
  status?: string;
  notes?: string | null;
}): LeadContact {
  const result = getDb()
    .prepare(
      `INSERT INTO lead_contacts (lead_id, name, role, linkedin_url, status, notes)
       VALUES (@lead_id, @name, @role, @linkedin_url, @status, @notes)
       RETURNING *`
    )
    .get({
      lead_id: data.lead_id,
      name: data.name,
      role: data.role ?? null,
      linkedin_url: data.linkedin_url ?? null,
      status: data.status ?? 'identified',
      notes: data.notes ?? null,
    });
  return row<LeadContact>(result);
}

export function updateLeadContact(
  id: number,
  data: Partial<Pick<LeadContact, 'name' | 'role' | 'linkedin_url' | 'status' | 'notes'>>
): LeadContact | undefined {
  const fields: string[] = [`updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`];
  const params: Record<string, unknown> = { id };

  for (const [key, value] of Object.entries(data)) {
    fields.push(`${key} = @${key}`);
    params[key] = value;
  }

  if (fields.length === 1) return getLeadContactById(id);

  getDb()
    .prepare(`UPDATE lead_contacts SET ${fields.join(', ')} WHERE id = @id`)
    .run(params);

  return getLeadContactById(id);
}

export function deleteLeadContact(id: number): boolean {
  const result = getDb().prepare(`DELETE FROM lead_contacts WHERE id = ?`).run(id);
  return (result as { changes: number }).changes > 0;
}

// ─── Company Contacts ─────────────────────────────────────────────────────────

export interface CompanyContact {
  id: number;
  company_id: number;
  name: string;
  role: string | null;
  linkedin_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export function listCompanyContacts(companyId: number): CompanyContact[] {
  return rows<CompanyContact>(
    getDb()
      .prepare(`SELECT * FROM company_contacts WHERE company_id = ? ORDER BY created_at ASC`)
      .all(companyId)
  );
}

export function getCompanyContactById(id: number): CompanyContact | undefined {
  const r = getDb().prepare(`SELECT * FROM company_contacts WHERE id = ?`).get(id);
  return r ? row<CompanyContact>(r) : undefined;
}

export function createCompanyContact(data: {
  company_id: number;
  name: string;
  role?: string | null;
  linkedin_url?: string | null;
  notes?: string | null;
}): CompanyContact {
  const result = getDb()
    .prepare(
      `INSERT INTO company_contacts (company_id, name, role, linkedin_url, notes)
       VALUES (@company_id, @name, @role, @linkedin_url, @notes)
       RETURNING *`
    )
    .get({
      company_id: data.company_id,
      name: data.name,
      role: data.role ?? null,
      linkedin_url: data.linkedin_url ?? null,
      notes: data.notes ?? null,
    });
  return row<CompanyContact>(result);
}

export function updateCompanyContact(
  id: number,
  data: Partial<Pick<CompanyContact, 'name' | 'role' | 'linkedin_url' | 'notes'>>
): CompanyContact | undefined {
  const fields: string[] = [`updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`];
  const params: Record<string, unknown> = { id };

  for (const [key, value] of Object.entries(data)) {
    fields.push(`${key} = @${key}`);
    params[key] = value;
  }

  if (fields.length === 1) return getCompanyContactById(id);

  getDb()
    .prepare(`UPDATE company_contacts SET ${fields.join(', ')} WHERE id = @id`)
    .run(params);

  return getCompanyContactById(id);
}

export function deleteCompanyContact(id: number): boolean {
  const result = getDb().prepare(`DELETE FROM company_contacts WHERE id = ?`).run(id);
  return (result as { changes: number }).changes > 0;
}
