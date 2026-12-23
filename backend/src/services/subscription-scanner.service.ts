/**
 * SubscriptionScanner
 *
 * Gmail search → rules → AI → checks against the email itself → stored as an
 * event → subscription worked out again from all of its events. Working from the
 * history makes the result independent of the order Gmail returns messages in.
 *
 * The rules, checks and maths are in subscription-signals.ts.
 */
import { gmailService, isGone, messageTraits, type ParsedEmail } from './gmail.service';
import { subscriptionExtractor } from './subscription-extractor.service';
import {
  createSubscription,
  getSubscription,
  getSubscriptionByAlias,
  getSubscriptionEventByMessage,
  getSubscriptionScanState,
  hideSubscriptionEvent,
  isCuratedSubscription,
  listStaleSubscriptionEvents,
  listSubscriptionEvents,
  listSubscriptions,
  markEmailScanned,
  markSubscriptionEventCurrent,
  mergeSubscriptions,
  moveSubscriptionEvent,
  saveSubscriptionEvent,
  setDuplicateEvents,
  unhideSubscriptionEvents,
  updateSubscription,
  updateSubscriptionScanState,
  wasEmailScanned,
  type BillingCycle,
  type Subscription,
  type SubscriptionCategory,
  type SubscriptionEvent,
} from '../db/subscriptions';
import { senderDomain } from './job-signals';
import {
  canonicalKey,
  deriveSubscription,
  isAggregatorDomain,
  isAggregatorName,
  judgeExtraction,
  screenBillingEmail,
  type AcceptedEvent,
  type Judgement,
} from './subscription-signals';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';

/** Raise when detection changes: emails already tracked are judged again on the next scan. */
export const SUBSCRIPTION_VERSION = 2;

/** How far back the very first scan looks (months). */
const INITIAL_LOOKBACK_MONTHS = parseInt(process.env.SUBSCRIPTION_LOOKBACK_MONTHS ?? '14', 10) || 14;
const MAX_MESSAGES_PER_RUN = parseInt(process.env.SUBSCRIPTION_MAX_MESSAGES ?? '1500', 10) || 1500;
const CONCURRENCY = 5;

const SEARCH_TERMS = [
  'subject:(receipt OR invoice OR subscription OR renewal OR renewed OR renews OR "your plan" OR membership OR trial OR billing OR payment OR charged OR "auto-renew" OR "price change" OR cancelled OR canceled OR declined)',
  'subject:(חשבונית OR קבלה OR מנוי OR חיוב OR חידוש OR "הוראת קבע")',
  '"manage subscription"',
  '"manage your subscription"',
  '"next billing date"',
  '"renews on"',
  '"cancel anytime"',
].join(' OR ');

function fmtGmailDate(d: Date): string {
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
}

// ─── Working out one subscription ─────────────────────────────────────────────

/** Fields the user edited by hand are left alone. */
export function recomputeSubscription(id: number): Subscription | undefined {
  const sub = getSubscription(id);
  if (!sub) return undefined;
  const events = listSubscriptionEvents(id);
  const d = deriveSubscription(events, sub.user_cycle);
  setDuplicateEvents(id, d?.duplicate_ids ?? []);
  if (!d) {
    return sub.source === 'email' && sub.user_edited === 0
      ? updateSubscription(id, { last_charged_at: null, next_renewal_at: null, previous_amount: null })
      : sub;
  }

  const patch: Partial<Subscription> = {
    first_seen_at: sub.source === 'manual' && sub.first_seen_at && sub.first_seen_at < d.first_seen_at ? sub.first_seen_at : d.first_seen_at,
    last_charged_at: d.last_charged_at,
    recurring: d.recurring ? 1 : 0,
  };
  if (d.cancel_url) patch.cancel_url = d.cancel_url;
  if (sub.user_edited) {
    // Keep the date you entered until a payment passes it
    if (!sub.next_renewal_at || (d.last_charged_at && d.last_charged_at >= sub.next_renewal_at)) patch.next_renewal_at = d.next_renewal_at;
  } else {
    patch.amount = d.amount;
    patch.currency = d.currency ?? sub.currency;
    patch.previous_amount = d.previous_amount;
    patch.billing_cycle = d.billing_cycle;
    patch.plan_name = d.plan_name;
    patch.next_renewal_at = d.next_renewal_at;
    patch.trial_ends_at = d.trial_ends_at;
  }
  if (d.status_at && (!sub.status_manual_at || d.status_at > sub.status_manual_at)) patch.status = d.status;
  else if (d.status_at) delete patch.next_renewal_at;
  return updateSubscription(id, patch);
}

/** Yes, no, or undecided again. "No" hides it for good, so later receipts can't bring it back. */
export function setVerdict(id: number, verdict: 'yes' | 'no' | null, cycle?: BillingCycle): Subscription | undefined {
  if (verdict === 'no') {
    return updateSubscription(id, { dismissed_at: new Date().toISOString(), dismissed_by: 'user', user_verdict: 0 });
  }
  const before = getSubscription(id);
  updateSubscription(id, {
    dismissed_at: null,
    dismissed_by: null,
    // Undoing a "no" goes back to an earlier "yes, yearly"; undoing a "yes" goes back to not knowing
    user_verdict: verdict === 'yes' || (before?.user_verdict === 0 && before.user_cycle) ? 1 : null,
    ...(cycle ? { user_cycle: cycle } : verdict === null && before?.user_verdict !== 0 ? { user_cycle: null } : {}),
  });
  if (verdict === 'yes') unhideSubscriptionEvents(id);
  return recomputeSubscription(id);
}

export function mergeInto(intoId: number, fromId: number): Subscription | undefined {
  const from = getSubscription(fromId)!;
  const into = getSubscription(intoId)!;
  // Mail for the merged name must keep coming here, not start a new entry
  mergeSubscriptions(intoId, fromId, [...new Set([canonicalKey(from.name), from.service_key])].filter((k) => k && k !== canonicalKey(into.name)));
  return recomputeSubscription(intoId);
}

/** The tracked subscription an email belongs to, if there is one. */
function findExisting(name: string, domain: string | null): Subscription | undefined {
  const key = canonicalKey(name);
  const alias = getSubscriptionByAlias(key);
  if (alias) return alias;
  const all = listSubscriptions().sort((a, b) => Number(!!a.dismissed_at) - Number(!!b.dismissed_at));
  const same = all.find((s) => canonicalKey(s.name) === key || s.service_key === key);
  if (same) return same;
  // The company and its only product: "Anthropic" and "Claude"
  if (!domain || isAggregatorDomain(domain)) return undefined;
  const label = canonicalKey(domain.split('.')[0]);
  const vendor = all.filter((s) => !s.dismissed_at && s.vendor_domain === domain);
  return vendor.length === 1 && (key === label || canonicalKey(vendor[0].name) === label) ? vendor[0] : undefined;
}

function findOrCreate(ev: AcceptedEvent, email: ParsedEmail): Subscription | null {
  const sender = senderDomain(email.fromAddress);
  const domain = ev.vendor_domain ?? (isAggregatorDomain(sender) ? null : sender);
  const existing = findExisting(ev.service_name, domain);
  if (existing) return existing;
  // These only mean something next to a subscription that is already known
  if (ev.event_type === 'one_off' || ev.event_type === 'refund') return null;
  const key = canonicalKey(ev.service_name);
  if (!key) return null;
  return createSubscription({
    service_key: key,
    name: ev.service_name,
    plan_name: ev.plan_name,
    vendor_domain: domain,
    category: ev.category as SubscriptionCategory,
    amount: ev.amount,
    currency: ev.currency ?? 'USD',
    billing_cycle: ev.billing_cycle,
    source: 'email',
  });
}

// ─── Scanner ──────────────────────────────────────────────────────────────────

class SubscriptionScannerService {
  private running = false;
  private progress = { scanned: 0, total: 0, matches: 0 };

  isRunning(): boolean {
    return this.running;
  }

  getProgress(): { scanned: number; total: number; matches: number } {
    return { ...this.progress };
  }

  isConfigured(): boolean {
    return subscriptionExtractor.isConfigured();
  }

  async run(): Promise<void> {
    if (this.running) throw new Error('Subscription scan already running');
    if (!subscriptionExtractor.isConfigured()) throw new Error('OPENAI_API_KEY is not set');
    if (!gmailService.isAuthenticated()) throw new Error('Gmail not authenticated');

    this.running = true;
    this.progress = { scanned: 0, total: 0, matches: 0 };
    const startedAt = new Date();
    updateSubscriptionScanState({ last_run_started_at: startedAt.toISOString(), last_run_status: 'running', last_error: null });

    try {
      gmailService.loadTokens();
      await this.recheckTracked();

      const state = getSubscriptionScanState();
      let after: Date;
      if (state.initial_scan_completed && state.last_scanned_after) {
        // Re-read 3 days of overlap so late-arriving mail is never missed.
        after = new Date(new Date(state.last_scanned_after).getTime() - 3 * 86_400_000);
      } else {
        after = new Date();
        after.setUTCMonth(after.getUTCMonth() - INITIAL_LOOKBACK_MONTHS);
      }
      const query = `after:${fmtGmailDate(after)} -category:promotions -category:social -in:sent -in:chats (${SEARCH_TERMS})`;
      logger.info('[subscriptions] scan started', { query });

      const ids: string[] = [];
      let pageToken: string | null = null;
      do {
        const page = await gmailService.listMessageIds(query, pageToken, 200);
        for (const id of page.messageIds) if (!wasEmailScanned(id)) ids.push(id);
        pageToken = page.nextPageToken;
      } while (pageToken && ids.length < MAX_MESSAGES_PER_RUN);
      const todo = ids.slice(0, MAX_MESSAGES_PER_RUN);
      const more = !!pageToken || ids.length > todo.length;

      this.progress.total += todo.length;
      const touched = new Set<number>();
      const failed = await this.inBatches(todo, async (id) => {
        const subId = await this.processMessage(id);
        if (subId === null) return;
        touched.add(subId);
        this.progress.matches++;
      });
      for (const id of touched) recomputeSubscription(id);
      if (todo.length > 0 && failed.count === todo.length) throw new Error(failed.lastError ?? 'No email could be read');

      updateSubscriptionScanState({
        // After a failure the window stays open; emails already read are skipped
        ...(failed.count === 0 && { last_scanned_after: startedAt.toISOString() }),
        initial_scan_completed: more || (failed.count > 0 && !state.initial_scan_completed) ? state.initial_scan_completed : 1,
        last_run_finished_at: new Date().toISOString(),
        last_run_status: 'completed',
        last_run_emails_scanned: this.progress.scanned,
        last_run_matches: this.progress.matches,
      });
      logger.info('[subscriptions] scan completed', { ...this.progress, failed: failed.count });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      updateSubscriptionScanState({
        last_run_finished_at: new Date().toISOString(),
        last_run_status: 'failed',
        last_error: message,
        last_run_emails_scanned: this.progress.scanned,
        last_run_matches: this.progress.matches,
      });
      logger.error('[subscriptions] scan failed', { error: message });
      throw err;
    } finally {
      this.running = false;
    }
  }

  private async inBatches<T>(items: T[], fn: (item: T) => Promise<void>): Promise<{ count: number; lastError: string | null }> {
    const failed = { count: 0, lastError: null as string | null };
    for (let i = 0; i < items.length; i += CONCURRENCY) {
      const batch = items.slice(i, i + CONCURRENCY);
      for (const r of await Promise.allSettled(batch.map(fn))) {
        if (r.status === 'fulfilled') continue;
        failed.count++;
        failed.lastError = r.reason instanceof Error ? r.reason.message : String(r.reason);
        logger.warn('[subscriptions] message failed', { error: failed.lastError });
      }
      this.progress.scanned += batch.length;
      if (i + CONCURRENCY < items.length) await sleep(250);
    }
    return failed;
  }

  /**
   * Judges emails tracked by an older version again. A subscription left without
   * any is hidden (it can be restored), unless the user has worked on it.
   */
  private async recheckTracked(): Promise<void> {
    const stale = listStaleSubscriptionEvents(SUBSCRIPTION_VERSION);
    if (stale.length === 0) return;
    logger.info(`[subscriptions] re-checking ${stale.length} tracked emails`);
    this.progress.total += stale.length;
    const touched = new Set<number>();

    await this.inBatches(stale, async (event) => {
      let email: ParsedEmail;
      try {
        email = await gmailService.fetchMessage(event.gmail_message_id!);
      } catch (err) {
        if (!isGone(err)) throw err;
        markSubscriptionEventCurrent(event.id, SUBSCRIPTION_VERSION); // deleted from Gmail: keep what we have
        return;
      }
      const result = await this.judge(email);
      // Merged, removed or edited while the AI was reading
      const current = getSubscriptionEventByMessage(event.gmail_message_id!);
      const sub = current && getSubscription(current.subscription_id);
      if (!current || !sub || current.hidden_reason === 'user') return;
      touched.add(sub.id);

      if (!result.accept) {
        if (isCuratedSubscription(sub)) markSubscriptionEventCurrent(current.id, SUBSCRIPTION_VERSION);
        else hideSubscriptionEvent(current.id, 'not_subscription', SUBSCRIPTION_VERSION);
        return;
      }
      this.save(result.event, email, sub.id);
      // Filed under the payment company instead of the product
      if (isAggregatorName(sub.name) && !isCuratedSubscription(sub)) {
        const target = findOrCreate(result.event, email);
        if (target && target.id !== sub.id) {
          moveSubscriptionEvent(current.id, target.id);
          touched.add(target.id);
        }
      }
    });

    for (const id of touched) {
      recomputeSubscription(id);
      const sub = getSubscription(id);
      if (sub && !sub.dismissed_at && !isCuratedSubscription(sub) && listSubscriptionEvents(id).length === 0) {
        updateSubscription(id, { dismissed_at: new Date().toISOString(), dismissed_by: 'auto' });
      }
    }
    this.mergeDuplicates();
  }

  /** "Claude" and "Claude Pro" from before plan names were ignored. Never touches two entries you both edited. */
  private mergeDuplicates(): void {
    const byKey = new Map<string, Subscription>();
    const ordered = listSubscriptions()
      .filter((s) => !s.dismissed_at)
      .sort((a, b) => Number(isCuratedSubscription(b)) - Number(isCuratedSubscription(a)) || a.id - b.id);
    for (const s of ordered) {
      const key = canonicalKey(s.name);
      const first = byKey.get(key);
      if (!first) byKey.set(key, s);
      else if (!isCuratedSubscription(s)) mergeInto(first.id, s.id);
    }
  }

  private async judge(email: ParsedEmail): Promise<Judgement> {
    const content = { ...email, ...messageTraits(email.rawPayloadJson) };
    const screening = screenBillingEmail(content);
    if (!screening.read) return { accept: false, reason: screening.reason };
    const known = listSubscriptions().filter((s) => !isAggregatorName(s.name)).map((s) => s.name);
    return judgeExtraction(await subscriptionExtractor.extract(content, known), content);
  }

  private save(ev: AcceptedEvent, email: ParsedEmail, subscriptionId: number): void {
    const { service_name: _name, category: _category, vendor_domain: _domain, recurring, ...fields } = ev;
    saveSubscriptionEvent({
      ...fields,
      subscription_id: subscriptionId,
      gmail_message_id: email.gmailMessageId,
      subject: email.subject,
      from_address: email.fromAddress,
      recurring: recurring ? 1 : 0,
      classifier_version: SUBSCRIPTION_VERSION,
    });
  }

  /** Returns the subscription id the message was attached to, or null. */
  private async processMessage(messageId: string): Promise<number | null> {
    const email = await gmailService.fetchMessage(messageId);
    const result = await this.judge(email);
    const previous: SubscriptionEvent | undefined = getSubscriptionEventByMessage(messageId);
    if (previous?.hidden_reason === 'user') {
      markEmailScanned(messageId, false);
      return null;
    }

    const sub = result.accept
      ? (previous && getSubscription(previous.subscription_id)) ?? findOrCreate(result.event, email)
      : null;
    if (!result.accept || !sub) {
      markEmailScanned(messageId, false);
      return null;
    }
    this.save(result.event, email, sub.id);
    // Only your own "no" is final; a re-check's guess gives way to new proof
    if (sub.dismissed_by === 'auto') updateSubscription(sub.id, { dismissed_at: null, dismissed_by: null });
    markEmailScanned(messageId, true);
    return sub.id;
  }
}

export const subscriptionScanner = new SubscriptionScannerService();
