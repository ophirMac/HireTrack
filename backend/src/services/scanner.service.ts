/**
 * ScannerService — Gmail scanning engine
 *
 * Historical scan (first run): every email since SCAN_START_DATE, resumable
 * from the page token in sync_state.
 * Incremental scan (daily / on demand): emails since the last scan, plus the
 * newest 20 as a safety net for late deliveries.
 *
 * ── Per email ────────────────────────────────────────────────────────────────
 *   1. screenEmail()   rules: drop alerts, receipts, sent mail, blocked senders
 *   2. AI triage       subject + snippet, only when the rules can't tell
 *   3. AI analysis     full body: category, employer, role, verbatim proof
 *   4. decide()        checks the analysis against the email → track/review/drop
 *
 * Only "track" creates an application. "review" waits for the user. An email is
 * judged once; it is judged again only when CLASSIFIER_VERSION goes up, and
 * never after the user has decided.
 */

import {
  getSyncState,
  updateSyncState,
  createScanRun,
  updateScanRun,
  getActiveScanRun,
  upsertEmail,
  getEmailByGmailMessageId,
  saveEmailDecision,
  listPendingEmailMessageIds,
  listCorrections,
  listEmailsToRecheck,
  requeueLinkedInApplications,
  isBlockedSender,
  isCuratedCompany,
  findCompanyByThread,
  getInteractionByEmail,
  deleteInteractionByEmail,
  dismissIfEmpty,
  recomputeCompany,
  transaction,
  type Company,
  type Email,
} from '../db';
import { gmailService } from './gmail.service';
import { openAIService, type Correction } from './openai.service';
import { companyService } from './company.service';
import { logoService } from './logo.service';
import {
  CLASSIFIER_VERSION,
  decide,
  extractAddress,
  screenEmail,
  type Decision,
  type EmailContent,
  type JobAnalysis,
} from './job-signals';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';

const SCAN_START_DATE = process.env.SCAN_START_DATE ?? '2026/01/01';
// Inter-batch delay to stay within Gmail API rate limits
const INTER_BATCH_DELAY_MS = 500;
const INCREMENTAL_SAFETY_RESCAN_COUNT = 20;
const ENV_BLOCKED_SENDERS = new Set(parseCsvSet(process.env.NON_JOB_SENDERS));
const ENV_BLOCKED_DOMAINS = new Set(parseCsvSet(process.env.NON_JOB_SENDER_DOMAINS));

interface BatchResult {
  scanned: number;
  jobEmails: number;
}

type EmailOutcome = 'job' | 'other' | 'already-done' | 'retry-later';

export class ScannerService {
  private isRunning = false;
  private corrections: Correction[] = [];

  // ─── Public API ─────────────────────────────────────────────────────────────

  /**
   * Initiates a historical scan from SCAN_START_DATE.
   * Safe to call multiple times — resumes from last page token if interrupted.
   */
  async runHistoricalScan(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Scan already in progress — skipping historical scan trigger');
      return;
    }

    const state = getSyncState();
    if (state.history_scan_completed) {
      logger.info('Historical scan already completed — running incremental instead');
      await this.runIncrementalScan();
      return;
    }

    // Stale 'running' scan_run from a previous crash — mark it failed
    const staleRun = getActiveScanRun();
    if (staleRun) {
      updateScanRun(staleRun.id, {
        status: 'failed',
        error_message: 'Interrupted by server restart',
        finished_at: new Date().toISOString(),
      });
    }

    this.isRunning = true;
    const scanRun = createScanRun('historical');
    logger.info(`[scanner] Historical scan started`, { scanRunId: scanRun.id });

    let emailsScanned = 0;
    let jobEmailsDetected = 0;

    try {
      await this.recheckTracked();

      // Retry previously pending emails first so deep-stage failures are resumed
      // even if Gmail query cursors have advanced.
      const pendingRetry = await this.retryPendingEmails();
      emailsScanned += pendingRetry.scanned;
      jobEmailsDetected += pendingRetry.jobEmails;

      const query = `after:${SCAN_START_DATE}`;

      // Get total estimate for progress tracking (first page gives resultSizeEstimate)
      let currentPageToken: string | null = getSyncState().last_page_token ?? null;

      // If starting fresh, get estimate
      if (!currentPageToken) {
        const firstPage = await gmailService.listMessageIds(query, null);
        if (state.total_estimated_emails === 0) {
          updateSyncState({ total_estimated_emails: firstPage.resultSizeEstimate });
          logger.info(`[scanner] Estimated ${firstPage.resultSizeEstimate} total emails`);
        }
        // Immediately process this first page
        const { scanned, jobEmails } = await this.processMessageIds(firstPage.messageIds);
        emailsScanned += scanned;
        jobEmailsDetected += jobEmails;

        currentPageToken = firstPage.nextPageToken;
        updateSyncState({
          last_page_token: currentPageToken,
          total_processed_emails: getSyncState().total_processed_emails + scanned,
        });
        updateScanRun(scanRun.id, { emails_scanned: emailsScanned, job_emails_detected: jobEmailsDetected });

        if (!currentPageToken) {
          // Only one page — done
          await this.completeHistoricalScan(scanRun.id, emailsScanned, jobEmailsDetected);
          return;
        }
      }

      // Paginate through remaining pages
      while (currentPageToken) {
        const page = await gmailService.listMessageIds(query, currentPageToken);

        const { scanned, jobEmails } = await this.processMessageIds(page.messageIds);
        emailsScanned += scanned;
        jobEmailsDetected += jobEmails;

        currentPageToken = page.nextPageToken;

        // Persist cursor after every page — enables safe restart after crash
        updateSyncState({
          last_page_token: currentPageToken,
          total_processed_emails: getSyncState().total_processed_emails + scanned,
        });
        updateScanRun(scanRun.id, {
          emails_scanned: emailsScanned,
          job_emails_detected: jobEmailsDetected,
        });

        logger.info(`[scanner] Page processed`, {
          emailsScanned,
          jobEmailsDetected,
          hasMore: !!currentPageToken,
        });

        if (currentPageToken) await sleep(INTER_BATCH_DELAY_MS);
      }

      await this.completeHistoricalScan(scanRun.id, emailsScanned, jobEmailsDetected);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('re-authenticate at /auth/google')) {
        logger.error('[scanner] Historical scan aborted — Gmail token expired or revoked. Re-authenticate at /auth/google', { error: msg });
      } else {
        logger.error('[scanner] Historical scan failed', { error: msg });
      }
      updateScanRun(scanRun.id, {
        status: 'failed',
        error_message: msg,
        finished_at: new Date().toISOString(),
      });
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Incremental scan: fetches only emails newer than last_scanned_after.
   * Also checks the newest 20 inbox emails, in case one arrived out of order.
   * Runs daily via scheduler after historical scan is complete.
   */
  async runIncrementalScan(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Scan already in progress — skipping incremental scan trigger');
      return;
    }

    const state = getSyncState();

    if (!state.history_scan_completed) {
      logger.warn('[scanner] Historical scan not complete — deferring incremental scan');
      return;
    }

    this.isRunning = true;
    const scanRun = createScanRun('incremental');

    let emailsScanned = 0;
    let jobEmailsDetected = 0;
    const seenMessageIds = new Set<string>();

    try {
      await this.recheckTracked();
      const pendingRetry = await this.retryPendingEmails();
      emailsScanned += pendingRetry.scanned;
      jobEmailsDetected += pendingRetry.jobEmails;

      // Build Gmail query: "after:YYYY/MM/DD" or Unix timestamp
      const after = state.last_scanned_after
        ? this.toGmailDate(state.last_scanned_after)
        : SCAN_START_DATE;

      const query = `after:${after}`;
      const scanStart = new Date().toISOString();

      logger.info(`[scanner] Incremental scan started`, { query });

      let pageToken: string | null = null;

      do {
        const page = await gmailService.listMessageIds(query, pageToken);

        if (page.messageIds.length === 0) break;

        const uniquePageMessageIds = page.messageIds.filter((id) => !seenMessageIds.has(id));
        for (const id of uniquePageMessageIds) seenMessageIds.add(id);

        if (uniquePageMessageIds.length === 0) {
          pageToken = page.nextPageToken;
          if (pageToken) await sleep(INTER_BATCH_DELAY_MS);
          continue;
        }

        const { scanned, jobEmails } = await this.processMessageIds(uniquePageMessageIds);
        emailsScanned += scanned;
        jobEmailsDetected += jobEmails;

        pageToken = page.nextPageToken;
        updateScanRun(scanRun.id, {
          emails_scanned: emailsScanned,
          job_emails_detected: jobEmailsDetected,
        });

        if (pageToken) await sleep(INTER_BATCH_DELAY_MS);
      } while (pageToken);

      const newestMessages = await gmailService.listMessageIds(
        'in:inbox',
        null,
        INCREMENTAL_SAFETY_RESCAN_COUNT
      );
      const safetyRescanIds = newestMessages.messageIds;

      if (safetyRescanIds.length > 0) {
        logger.info('[scanner] Incremental safety rescan started', {
          count: safetyRescanIds.length,
        });
        const { scanned, jobEmails } = await this.processMessageIds(safetyRescanIds);
        emailsScanned += scanned;
        jobEmailsDetected += jobEmails;
      }

      // Update cursor to scan start time (not end time, to avoid gaps)
      updateSyncState({ last_scanned_after: scanStart });
      updateScanRun(scanRun.id, {
        status: 'completed',
        finished_at: new Date().toISOString(),
        emails_scanned: emailsScanned,
        job_emails_detected: jobEmailsDetected,
      });

      logger.info(`[scanner] Incremental scan completed`, {
        emailsScanned,
        jobEmailsDetected,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('re-authenticate at /auth/google')) {
        logger.error('[scanner] Incremental scan aborted — Gmail token expired or revoked. Re-authenticate at /auth/google', { error: msg });
      } else {
        logger.error('[scanner] Incremental scan failed', { error: msg });
      }
      updateScanRun(scanRun.id, {
        status: 'failed',
        error_message: msg,
        finished_at: new Date().toISOString(),
      });
    } finally {
      this.isRunning = false;
    }
  }

  isCurrentlyRunning(): boolean {
    return this.isRunning;
  }

  private async retryPendingEmails(limit = 500): Promise<BatchResult> {
    const pendingIds = listPendingEmailMessageIds(limit);
    if (pendingIds.length === 0) return { scanned: 0, jobEmails: 0 };

    logger.info(`[scanner] Retrying pending emails`, { count: pendingIds.length });
    return this.processMessageIds(pendingIds);
  }

  // ─── Re-check after a detection upgrade ─────────────────────────────────────

  /**
   * Judges already-tracked emails again with the current classifier, so an
   * upgrade cleans up old mistakes. Anything the user touched is left alone, and
   * companies that end up empty are hidden (restorable), never deleted.
   */
  async recheckTracked(force = false): Promise<{ checked: number; removed: number; toReview: number }> {
    const version = force ? Number.MAX_SAFE_INTEGER : CLASSIFIER_VERSION;
    const result = { checked: 0, removed: 0, toReview: 0 };
    companyService.repairLegacyData();
    const requeued = requeueLinkedInApplications(CLASSIFIER_VERSION);
    if (requeued) logger.info(`[scanner] ${requeued} LinkedIn application email(s) queued for another look`);

    const emails = listEmailsToRecheck(version);
    if (emails.length === 0) return result;
    logger.info('[scanner] Re-checking tracked emails', { count: emails.length });
    this.loadCorrections();

    // Oldest first within a thread, so a verified first email can vouch for its replies.
    const threads = new Map<string, Email[]>();
    for (const e of emails) {
      const key = e.thread_id ?? `email-${e.id}`;
      threads.set(key, [...(threads.get(key) ?? []), e]);
    }
    const recheckOne = async (stale: Email): Promise<void> => {
      try {
        const email = await this.withBody(stale);
        const { analysis, decision } = await this.judge(email);
        const interaction = getInteractionByEmail(email.id);
        if (!interaction) return;
        result.checked++;

        if (isCuratedCompany(interaction.company_id)) {
          transaction(() => {
            this.save(email, analysis, { ...decision, outcome: 'track' });
            if (analysis && decision.outcome === 'track') {
              companyService.record(email, analysis, { companyId: interaction.company_id });
            }
          });
          return;
        }
        if (decision.outcome === 'track' && analysis) {
          this.track(email, analysis, decision);
          return;
        }
        transaction(() => {
          deleteInteractionByEmail(email.id);
          this.save(email, analysis, decision);
          if (!dismissIfEmpty(interaction.company_id)) recomputeCompany(interaction.company_id);
        });
        if (decision.outcome === 'review') result.toReview++;
        else result.removed++;
      } catch (err) {
        logger.warn('[scanner] Re-check failed; will retry on the next scan', { error: errorMessage(err) });
      }
    };
    await inBatches([...threads.values()], 5, async (thread) => {
      for (const email of thread) await recheckOne(email);
    });

    logger.info('[scanner] Re-check finished', result);
    return result;
  }

  /** User-triggered re-check, logged as its own run. */
  async runRecheck(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    const run = createScanRun('recheck');
    try {
      const { checked, removed, toReview } = await this.recheckTracked(true);
      const pending = await this.retryPendingEmails();
      updateScanRun(run.id, {
        status: 'completed',
        finished_at: new Date().toISOString(),
        emails_scanned: checked + pending.scanned,
        job_emails_detected: checked - removed - toReview + pending.jobEmails,
      });
    } catch (err) {
      updateScanRun(run.id, { status: 'failed', error_message: errorMessage(err), finished_at: new Date().toISOString() });
    } finally {
      this.isRunning = false;
    }
  }

  // ─── Private: Batch Processing ─────────────────────────────────────────────

  private async processMessageIds(messageIds: string[]): Promise<BatchResult> {
    const result: BatchResult = { scanned: 0, jobEmails: 0 };
    this.loadCorrections();
    await inBatches(messageIds, 10, async (id) => {
      try {
        const outcome = await this.processEmail(id);
        if (outcome !== 'already-done') result.scanned++;
        if (outcome === 'job') result.jobEmails++;
      } catch (err) {
        if (errorMessage(err).includes('re-authenticate')) throw err; // every other call would fail too
        logger.warn(`[scanner] Failed to process email ${id}`, { error: errorMessage(err) });
      }
    });
    return result;
  }

  // ─── Private: Single Email Pipeline ───────────────────────────────────────

  /** Safe to call repeatedly: a judged email returns immediately. */
  private async processEmail(gmailMessageId: string): Promise<EmailOutcome> {
    let email = getEmailByGmailMessageId(gmailMessageId);
    if (email?.processed_flag === 1) return 'already-done';

    if (!email || email.raw_payload_json === null) {
      try {
        const meta = await gmailService.fetchMessageMetadata(gmailMessageId);
        email = upsertEmail({
          gmail_message_id: meta.gmailMessageId,
          thread_id: meta.threadId,
          subject: meta.subject,
          snippet: meta.snippet,
          from_address: meta.fromAddress,
          from_name: meta.fromName,
          received_at: meta.receivedAt,
          raw_payload_json: meta.rawPayloadJson,
          full_body_fetched: 0,
        });
      } catch (err) {
        if (errorMessage(err).includes('re-authenticate')) throw err;
        logger.warn(`[scanner] Could not read Gmail message ${gmailMessageId}`, { error: errorMessage(err) });
        // Remember the id so the next scan retries it, whatever the date cursor says.
        const stub = email ?? upsertEmail({ gmail_message_id: gmailMessageId });
        if (!isGone(err)) return 'retry-later';
        this.save(stub, null, { outcome: 'drop', reason: 'Deleted from Gmail', status: 'applied' });
        return 'other';
      }
    }

    let judged: { email: Email; analysis: JobAnalysis | null; decision: Decision };
    try {
      judged = await this.judge(email);
    } catch (err) {
      if (errorMessage(err).includes('re-authenticate')) throw err;
      // processed_flag stays 0, so the next scan picks it up again.
      logger.warn(`[scanner] Could not analyze ${gmailMessageId}; will retry`, { error: errorMessage(err) });
      return 'retry-later';
    }

    const { analysis } = judged;
    let { decision } = judged;
    if (decision.outcome === 'track' && analysis) {
      // The user removed this company before. Ask, rather than bring it back.
      if (companyService.match(analysis, judged.email)?.dismissed_by === 'user') {
        decision = { ...decision, outcome: 'review', reason: 'You removed this company before' };
      } else {
        this.track(judged.email, analysis, decision);
        return 'job';
      }
    }
    this.save(judged.email, analysis, decision);
    return 'other';
  }

  /** Rules → triage → analysis → verification. Reads only; writes nothing but the body. */
  private async judge(email: Email): Promise<{ email: Email; analysis: JobAnalysis | null; decision: Decision }> {
    const address = extractAddress(email.from_address);
    const drop = (reason: string) => ({
      email,
      analysis: null,
      decision: { outcome: 'drop', reason, status: 'applied' } as Decision,
    });

    const content = toContent(email);
    const screening = screenEmail(content, {
      isBlockedSender: isBlockedSender(address) || (!!address && ENV_BLOCKED_SENDERS.has(address)),
      extraBlockedDomains: ENV_BLOCKED_DOMAINS,
    });
    if (screening.verdict === 'drop') return drop(screening.reason);

    const knownThread = !!findCompanyByThread(email.thread_id, email.id);
    if (screening.verdict === 'triage' && !knownThread && !(await openAIService.triage(content))) {
      return drop('Not about a job application');
    }

    const full = await this.withBody(email);
    const fullContent = toContent(full);
    const analysis = await openAIService.analyzeEmail(fullContent, this.corrections);
    return { email: full, analysis, decision: decide(analysis, fullContent, { knownThread }) };
  }

  private track(email: Email, analysis: JobAnalysis, decision: Decision): Company {
    const company = transaction(() => {
      const c = companyService.record(email, analysis, { status: decision.status });
      this.save(email, analysis, decision);
      return c;
    });
    if (company.domain && !company.logo_url) {
      logoService.resolveForCompany(company.id, company.domain).catch(() => {});
    }
    return company;
  }

  private save(email: Email, analysis: JobAnalysis | null, decision: Decision): void {
    saveEmailDecision(email.id, {
      isJob: decision.outcome === 'track',
      category: analysis?.category ?? null,
      confidence: analysis?.confidence ?? null,
      analysisJson: analysis ? JSON.stringify(analysis) : null,
      reason: decision.reason,
      reviewState: decision.outcome === 'review' ? 'pending' : null,
      classifierVersion: CLASSIFIER_VERSION,
    });
  }

  private async withBody(email: Email): Promise<Email> {
    if (email.full_body_fetched === 1) return email;
    const full = await gmailService.fetchMessage(email.gmail_message_id);
    return upsertEmail({
      gmail_message_id: full.gmailMessageId,
      thread_id: full.threadId,
      subject: full.subject,
      snippet: full.snippet,
      from_address: full.fromAddress,
      from_name: full.fromName,
      received_at: full.receivedAt,
      body_text: full.bodyText,
      raw_payload_json: full.rawPayloadJson,
      full_body_fetched: 1,
    });
  }

  private loadCorrections(): void {
    this.corrections = listCorrections(10).map((c) => ({
      subject: c.subject,
      fromAddress: c.from_address,
      isJob: c.user_label === 1,
    }));
  }

  private async completeHistoricalScan(
    scanRunId: number,
    emailsScanned: number,
    jobEmailsDetected: number
  ): Promise<void> {
    const now = new Date().toISOString();
    updateSyncState({
      history_scan_completed: 1,
      last_scanned_after: now,
      last_page_token: null,
    });
    updateScanRun(scanRunId, {
      status: 'completed',
      finished_at: now,
      emails_scanned: emailsScanned,
      job_emails_detected: jobEmailsDetected,
    });
    logger.info(`[scanner] Historical scan completed`, { emailsScanned, jobEmailsDetected });
  }

  /** Convert ISO datetime to Gmail "after:YYYY/MM/DD" format */
  private toGmailDate(iso: string): string {
    const d = new Date(iso);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}/${m}/${day}`;
  }
}

export const scannerService = new ScannerService();

function toContent(email: Email): EmailContent {
  let labelIds: string[] = [];
  let isBulk = false;
  try {
    const raw = JSON.parse(email.raw_payload_json ?? '{}') as {
      labelIds?: string[];
      payload?: { headers?: Array<{ name?: string; value?: string }> };
    };
    labelIds = raw.labelIds ?? [];
    isBulk = (raw.payload?.headers ?? []).some(
      (h) =>
        h.name?.toLowerCase() === 'list-unsubscribe' ||
        (h.name?.toLowerCase() === 'precedence' && /bulk|list/i.test(h.value ?? ''))
    );
  } catch {
    // Old rows may hold no headers; the rules cope without them.
  }
  return {
    subject: email.subject,
    snippet: email.snippet,
    bodyText: email.body_text,
    fromAddress: email.from_address,
    fromName: email.from_name,
    labelIds,
    isBulk,
  };
}

function isGone(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown };
  return String(e?.status) === '404' || String(e?.code) === '404';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function inBatches<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
    if (i + size < items.length) await sleep(200); // small intra-batch pause
  }
}

function parseCsvSet(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}
