/**
 * Everything the subscription tracker decides without I/O: which emails are
 * worth reading, whether the AI's answer holds up against the email, and what
 * a list of billing events says about one subscription.
 */
import type { BillingCycle, ChargeEvent, SubscriptionEvent, SubscriptionStatus } from '../db/subscriptions';
import { cleanText, quoteAppears, senderDomain } from './job-signals';

export const EMAIL_KINDS = [
  'subscription',
  'one_time_purchase',
  'order_or_booking',
  'bill_or_statement',
  'free_account',
  'marketing',
  'other',
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

export interface SubscriptionExtraction {
  kind: EmailKind;
  event_type: ChargeEvent;
  service_name: string | null;
  plan_name: string | null;
  vendor_domain: string | null;
  category: string;
  amount: number | null;
  currency: string | null;
  billing_cycle: BillingCycle;
  occurred_at: string | null;
  next_renewal_at: string | null;
  trial_ends_at: string | null;
  cancel_url: string | null;
  /** Word-for-word proof of what happened. */
  evidence: string | null;
  /** Word-for-word proof that it repeats, if the email has any. */
  recurring_evidence: string | null;
  confidence: number;
}

export interface BillingEmail {
  subject: string | null;
  fromAddress: string | null;
  fromName: string | null;
  receivedAt: string | null;
  bodyText: string | null;
  snippet: string | null;
  labelIds?: string[];
  isBulk?: boolean;
}

const MIN_CONFIDENCE = 0.6;
const DAY = 86_400_000;

/** Language that only makes sense for something that repeats. */
const RECURRING =
  /\b(subscriptions?|subscribed|memberships?|renews?|renewal|renewed|auto-?renew\w*|recurring|billing (period|cycle)|next (billing|payment|charge|invoice)|(free |your )trial|per (month|year|week|quarter)|month-to-month|monthly|yearly|annual(ly)?|weekly|quarterly|every (month|year|week|\d+ (days|months))|billed (monthly|annually|yearly))\b|\/\s?(mo|month|yr|year|wk|week)\b|מנוי|חודשי|שנתי|מתחדש|חידוש|הוראת קבע|תקופת ניסיון/i;

const PURCHASE_SUBJECT =
  /\b(your|order|trip|ride) (order|trip|ride|booking|reservation|flight|tickets?|delivery|itinerary|confirmation)\b|\border (#|no\b|number|confirm|received|placed)|\b(has shipped|out for delivery|e-?tickets?|boarding pass)\b|הזמנה מספר|אישור הזמנה|המשלוח/i;

const OFFER_SUBJECT = /\b\d{1,2}% off\b|\b(last chance|sale ends|special offer|limited[- ]time|black friday|save up to)\b|\bsave [$€£₪\d]|מבצע|הנחה/i;
const MONEY_SUBJECT = /\b(receipt|invoice|payment|charged|billing|renew\w*|cancel\w*|declined|trial (ends|ending|expires))\b|קבלה|חשבונית|חיוב|חידוש/i;

export type Screening = { read: true } | { read: false; reason: string };

/** Before any AI call. */
export function screenBillingEmail(email: BillingEmail): Screening {
  const labels = new Set(email.labelIds ?? []);
  if (['SENT', 'DRAFT', 'CHAT', 'SPAM', 'TRASH'].some((l) => labels.has(l))) return { read: false, reason: 'Not an incoming email' };
  const subject = cleanText(email.subject);
  const recurring = RECURRING.test(`${subject} ${cleanText(email.snippet)}`);
  if (PURCHASE_SUBJECT.test(subject) && !recurring) return { read: false, reason: 'Order or booking' };
  if ((email.isBulk || labels.has('CATEGORY_PROMOTIONS')) && OFFER_SUBJECT.test(subject) && !MONEY_SUBJECT.test(subject)) {
    return { read: false, reason: 'Promotion' };
  }
  return { read: true };
}

// ─── Money ────────────────────────────────────────────────────────────────────

/** "1,299.00", "1.299,00", "12,99" and "20" all read correctly. */
export function parseMoney(raw: string): number | null {
  const s = raw.replace(/[^\d.,]/g, '').replace(/^[.,]+|[.,]+$/g, '');
  if (!/\d/.test(s)) return null;
  const decimals = s.match(/[.,](\d{1,2})$/);
  const whole = (decimals ? s.slice(0, -decimals[0].length) : s).replace(/[.,]/g, '');
  const n = Number(`${whole || '0'}.${decimals ? decimals[1] : '0'}`);
  return Number.isFinite(n) ? n : null;
}

const NUMBER = /\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d)/g;
const MARK = '₪|ILS|NIS|ש["״\']?ח|€|EUR|£|GBP|US\\$|USD|CA?\\$|CAD|AU?\\$|AUD|\\$';
const MARK_BEFORE = new RegExp(`(${MARK})\\s*$`, 'i');
const MARK_AFTER = new RegExp(`^\\s*(${MARK})`, 'i');
function currencyOf(mark: string): string {
  const m = mark.toUpperCase();
  if (/^(₪|ILS|NIS|ש)/.test(m)) return 'ILS';
  if (/^(€|EUR)/.test(m)) return 'EUR';
  if (/^(£|GBP)/.test(m)) return 'GBP';
  if (m.startsWith('C')) return 'CAD';
  if (m.startsWith('A')) return 'AUD';
  return m === '$' ? '$' : 'USD';
}

/** Finds an amount in the text, with the currency written right next to it ("$" when it doesn't say which dollar). */
export function findAmount(amount: number, text: string): { currency: string | null } | null {
  let found: { currency: string | null } | null = null;
  for (const m of text.matchAll(NUMBER)) {
    const value = parseMoney(m[0]);
    if (value === null || Math.abs(value - amount) > 0.005) continue;
    const mark = text.slice(0, m.index).slice(-6).match(MARK_BEFORE) ?? text.slice(m.index! + m[0].length).slice(0, 6).match(MARK_AFTER);
    if (mark) return { currency: currencyOf(mark[1]) };
    found ??= { currency: null };
  }
  return found;
}

// ─── Names ────────────────────────────────────────────────────────────────────

/** Payment middlemen: they send the receipt but are not the service. */
const AGGREGATOR_DOMAINS = new Set([
  'apple.com', 'google.com', 'stripe.com', 'paypal.com', 'paypal.co.il', 'paddle.com', 'paddle.net', 'gumroad.com',
  'lemonsqueezy.com', 'lemonsqueezy-mail.com', 'fastspring.com', 'chargebee.com', 'recurly.com', 'cleverbridge.com',
  '2checkout.com', 'greeninvoice.co.il', 'icount.co.il', 'morning.co', 'payplus.co.il',
]);
const AGGREGATOR_NAMES = new Set([
  'apple', 'appstore', 'itunes', 'google', 'googleplay', 'googlepayments', 'stripe', 'paypal', 'paddle', 'gumroad',
  'lemonsqueezy', 'fastspring', 'chargebee', 'recurly', 'unknown', 'subscription', 'invoice', 'receipt', 'payment',
]);

export const isAggregatorDomain = (d: string | null): boolean => !!d && AGGREGATOR_DOMAINS.has(d);

const squash = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/\+/g, ' plus ').replace(/[^\p{L}\p{N}]+/gu, '');

/** Tier words at the end of a name don't make it another service: "Claude Pro" is "Claude". */
const TIER =
  /\s+(pro|plus|premium|premier|basic|standard|starter|hobby|max|team|teams|business|enterprise|individual|personal|family|duo|student|unlimited|essentials?|lite|gold|silver|monthly|yearly|annual|plan|subscription|membership|inc|ltd|llc|pbc|corp|corporation|gmbh|limited)$/;

export function canonicalKey(name: string): string {
  let s = name.toLowerCase().normalize('NFKC').replace(/\+/g, ' plus ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  for (let next = s.replace(TIER, ''); next !== s; next = s.replace(TIER, '')) s = next;
  return s.replace(/ /g, '');
}

export const isAggregatorName = (name: string): boolean => AGGREGATOR_NAMES.has(canonicalKey(name));

function nameAppears(name: string, email: BillingEmail): boolean {
  const key = canonicalKey(name);
  if (key.length < 1) return false;
  const text = squash([email.subject, email.fromName, email.fromAddress, email.snippet, email.bodyText].map((v) => cleanText(v)).join(' '));
  return text.includes(key);
}

// ─── After the AI ─────────────────────────────────────────────────────────────

export interface AcceptedEvent extends Omit<SubscriptionExtraction, 'kind' | 'recurring_evidence' | 'confidence'> {
  service_name: string;
  occurred_at: string;
  /** The email itself shows that the payment repeats. */
  recurring: boolean;
}
export type Judgement = { accept: true; event: AcceptedEvent } | { accept: false; reason: string };

const daysApart = (a: string, b: string): number => (Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / DAY;

/** Checks the AI's answer against the email. Anything it can't back up is discarded. */
export function judgeExtraction(ex: SubscriptionExtraction, email: BillingEmail): Judgement {
  const reject = (reason: string): Judgement => ({ accept: false, reason });
  if (ex.kind !== 'subscription') return reject(ex.kind);
  if (ex.event_type === 'other') return reject('No billing event');
  if (ex.confidence < MIN_CONFIDENCE) return reject('Not certain enough');

  const text = cleanText([email.subject, email.snippet, email.bodyText].filter(Boolean).join(' '));
  if (!quoteAppears(ex.evidence, text)) return reject('Quote is not in the email');

  let name = ex.service_name;
  if (!name || isAggregatorName(name) || !nameAppears(name, email)) {
    // Fall back to the sender, unless the sender only relays payments
    const domain = senderDomain(email.fromAddress);
    if (!domain || isAggregatorDomain(domain) || (name && isAggregatorName(name))) return reject('Service not named in the email');
    name = domain.split('.')[0].replace(/^\w/, (c) => c.toUpperCase());
  }

  const received = (email.receivedAt ?? new Date().toISOString()).slice(0, 10);
  const age = ex.occurred_at ? daysApart(ex.occurred_at, received) : NaN;
  const occurred_at = age >= 0 && age <= 10 ? ex.occurred_at! : received;

  let { amount, currency } = ex;
  if (amount !== null) {
    const found = findAmount(amount, text);
    if (!found) amount = currency = null;
    else if (found.currency === '$') currency = ['AUD', 'CAD', 'NZD', 'SGD'].includes(currency ?? '') ? currency : 'USD';
    else if (found.currency) currency = found.currency;
  }
  const trial = ex.event_type === 'trial_started' || ex.event_type === 'trial_ending';
  if (amount === 0 && !trial) {
    if (ex.event_type === 'charge' || ex.event_type === 'signup') return reject('Nothing was charged');
    amount = null;
  }

  const within = (d: string | null, max: number): string | null => {
    const gap = d ? daysApart(received, d) : NaN;
    return gap >= -1 && gap <= max ? d : null;
  };
  const quoted = quoteAppears(ex.recurring_evidence, text) && RECURRING.test(ex.recurring_evidence!);
  const implied = ['trial_started', 'trial_ending', 'renewal_notice', 'price_change', 'cancelled'].includes(ex.event_type) && RECURRING.test(text);
  // A link the AI made up could lead anywhere, so it must be in the email
  const cancel_url = ex.cancel_url && `${email.bodyText ?? ''}`.includes(ex.cancel_url) ? ex.cancel_url : null;

  return {
    accept: true,
    event: {
      event_type: ex.event_type,
      service_name: name,
      plan_name: ex.plan_name,
      vendor_domain: isAggregatorDomain(ex.vendor_domain) && !/^(apple|icloud|google|youtube)/.test(canonicalKey(name)) ? null : ex.vendor_domain,
      category: ex.category,
      amount,
      currency,
      billing_cycle: ex.billing_cycle,
      occurred_at,
      next_renewal_at: within(ex.next_renewal_at, 400),
      trial_ends_at: within(ex.trial_ends_at, 400),
      cancel_url,
      evidence: ex.evidence,
      recurring: quoted || implied,
    },
  };
}

// ─── What the events add up to ────────────────────────────────────────────────

type E = Pick<
  SubscriptionEvent,
  'id' | 'event_type' | 'amount' | 'currency' | 'billing_cycle' | 'plan_name' | 'next_renewal_at' | 'trial_ends_at' | 'cancel_url' | 'occurred_at' | 'recurring'
>;

export interface Derived {
  amount: number | null;
  currency: string | null;
  previous_amount: number | null;
  billing_cycle: BillingCycle;
  plan_name: string | null;
  cancel_url: string | null;
  status: SubscriptionStatus;
  status_at: string | null;
  first_seen_at: string;
  last_charged_at: string | null;
  trial_ends_at: string | null;
  next_renewal_at: string | null;
  /** Shown to repeat, by an email that says so or by regular payments. */
  recurring: boolean;
  duplicate_ids: number[];
}

/** Adds whole cycles; a day that doesn't exist (31 Feb) becomes the month's last. */
export function addCycle(isoDate: string, cycle: BillingCycle, times = 1): string | null {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || cycle === 'unknown') return null;
  if (cycle === 'weekly') d.setUTCDate(d.getUTCDate() + 7 * times);
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + { monthly: 1, quarterly: 3, yearly: 12 }[cycle] * times);
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  }
  return d.toISOString().slice(0, 10);
}

function cycleForGap(days: number): BillingCycle | null {
  if (days >= 5 && days <= 9) return 'weekly';
  if (days >= 25 && days <= 36) return 'monthly';
  if (days >= 80 && days <= 100) return 'quarterly';
  if (days >= 345 && days <= 385) return 'yearly';
  return null;
}

/** Same day: failed → paid → notices → cancelled, whatever order Gmail listed them in. */
const RANK: Partial<Record<ChargeEvent, number>> = { payment_failed: 0, trial_started: 1, signup: 1, charge: 2, cancelled: 9 };
const rank = (e: E): number => RANK[e.event_type] ?? 5;

const STARTS = new Set<ChargeEvent>(['charge', 'signup', 'trial_started']);
const STATUS: Partial<Record<ChargeEvent, SubscriptionStatus>> = {
  charge: 'active', signup: 'active', renewal_notice: 'active', price_change: 'active',
  trial_started: 'trial', trial_ending: 'trial', payment_failed: 'payment_issue', cancelled: 'cancelled',
};

export function deriveSubscription(all: E[], userCycle: BillingCycle | null = null): Derived | null {
  if (all.length === 0) return null;
  const sorted = [...all].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || rank(a) - rank(b) || a.id - b.id);

  // An invoice and a receipt (or PayPal and the shop) for one payment are one charge
  const duplicate_ids: number[] = [];
  const charges: E[] = [];
  for (const e of sorted) {
    if (e.event_type !== 'charge') continue;
    const twin = charges.find((c) => {
      const gap = daysApart(c.occurred_at, e.occurred_at);
      if (gap > 4) return false;
      if (c.amount === null || e.amount === null) return true;
      if (c.currency && e.currency && c.currency !== e.currency) return gap <= 1;
      return Math.abs(c.amount - e.amount) < 0.01;
    });
    if (!twin) charges.push(e);
    else if (twin.amount === null && e.amount !== null) {
      duplicate_ids.push(twin.id);
      charges[charges.indexOf(twin)] = e;
    } else duplicate_ids.push(e.id);
  }
  const events = sorted.filter((e) => !duplicate_ids.includes(e.id));
  const last = charges[charges.length - 1] ?? null;
  const newest = <T>(pick: (e: E) => T | null | undefined): T | null => {
    for (let i = events.length - 1; i >= 0; i--) {
      const v = pick(events[i]);
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };

  // Rhythm of the payments at the current price level (a switch to yearly starts over)
  const run: E[] = [];
  for (let i = charges.length - 1; i >= 0; i--) {
    const c = charges[i];
    if (last?.amount && c.amount && (c.amount > last.amount * 2 || c.amount < last.amount / 2)) break;
    run.unshift(c);
  }
  const gaps = run.slice(1).map((c, i) => daysApart(run[i].occurred_at, c.occurred_at));
  const mid = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const rhythm = gaps.length ? cycleForGap(mid) : null;
  const steady = rhythm !== null && gaps.filter((g) => cycleForGap(g) === rhythm).length * 2 > gaps.length;
  const samePrice = run.length >= 2 && run.every((c) => c.amount !== null && last?.amount != null && Math.abs(c.amount - last.amount) <= last.amount * 0.02);
  const stated = newest((e) => (e.billing_cycle && e.billing_cycle !== 'unknown' ? e.billing_cycle : null));
  const billing_cycle = userCycle ?? (steady && gaps.length >= 2 ? rhythm : null) ?? stated ?? (steady ? rhythm : null) ?? 'unknown';

  const priced = events.filter((e) => ['charge', 'signup', 'price_change', 'renewal_notice'].includes(e.event_type) && e.amount !== null);
  const price = priced[priced.length - 1] ?? null;
  const before = priced.slice(0, -1).reverse().find((e) => (e.currency ?? price?.currency) === price?.currency);

  let status: SubscriptionStatus = 'active';
  let status_at: string | null = null;
  for (const e of events) {
    const next = STATUS[e.event_type];
    // A stray notice after cancelling doesn't bring it back; a payment does
    if (!next || (status === 'cancelled' && !STARTS.has(e.event_type))) continue;
    status = next;
    status_at = e.occurred_at;
  }

  const trial_ends_at = newest((e) => e.trial_ends_at);
  const horizon = last && (addCycle(last.occurred_at, billing_cycle, 2) ?? null);
  const stated_next = newest((e) => (e.next_renewal_at && (!last || e.next_renewal_at > last.occurred_at) ? e.next_renewal_at : null));
  const next_renewal_at =
    status === 'cancelled' ? null
      : stated_next && (!horizon || stated_next < horizon) ? stated_next
        : last ? addCycle(last.occurred_at, billing_cycle)
          : status === 'trial' ? trial_ends_at : null;

  return {
    amount: price?.amount ?? null,
    currency: price?.currency ?? null,
    previous_amount: before && before.amount !== price!.amount ? before.amount : null,
    billing_cycle,
    plan_name: newest((e) => e.plan_name),
    cancel_url: newest((e) => e.cancel_url),
    status,
    status_at,
    first_seen_at: events[0].occurred_at,
    last_charged_at: last?.occurred_at ?? null,
    trial_ends_at,
    next_renewal_at,
    // null: tracked before this was recorded, trusted until the re-check reads it again
    recurring: events.some((e) => e.recurring !== 0) || (steady && (gaps.length >= 2 || samePrice)),
    duplicate_ids,
  };
}
