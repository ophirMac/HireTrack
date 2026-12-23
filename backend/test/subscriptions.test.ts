/** Subscription detection: rules, checks, maths, and whole scans on a temporary database with Gmail and the AI faked. */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SUBSCRIPTION_FIXTURES, type SubscriptionFixture } from './subscription-fixtures';
import {
  addCycle, canonicalKey, deriveSubscription, findAmount, judgeExtraction, parseMoney, screenBillingEmail,
  type BillingEmail, type SubscriptionExtraction,
} from '../src/services/subscription-signals';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiretrack-subs-'));
process.env.HIRETRACK_DATA_DIR = dir;
process.env.LOG_LEVEL = 'error';

let db: typeof import('../src/db/subscriptions');
let svc: typeof import('../src/services/subscription-scanner.service');
let insights: typeof import('../src/services/subscription-insights.service');

type Mail = { id: string; email: BillingEmail; answer: SubscriptionExtraction };
const inbox = new Map<string, Mail>();
let failOn: string | null = null;
let aiCalls = 0;

const day = (ago: number): string => new Date(Date.now() - ago * 86_400_000).toISOString();
const answer = (over: Partial<SubscriptionExtraction>): SubscriptionExtraction => ({
  kind: 'subscription', event_type: 'charge', service_name: null, plan_name: null, vendor_domain: null, category: 'other', amount: null, currency: null,
  billing_cycle: 'unknown', occurred_at: null, next_renewal_at: null, trial_ends_at: null, cancel_url: null, evidence: null, recurring_evidence: null, confidence: 0.95, ...over,
});
const receipt = (service: string, amount: number, extra = ''): BillingEmail => {
  const bodyText = `Receipt from ${service}. You paid $${amount.toFixed(2)} for ${service}. ${extra}`;
  return { subject: `Your receipt from ${service}`, fromName: service, fromAddress: 'receipts@stripe.com', receivedAt: day(0), bodyText, snippet: bodyText.slice(0, 100), labelIds: ['INBOX'], isBulk: false };
};
let n = 0;
const add = (service: string, amount: number, ago: number, over: Partial<SubscriptionExtraction> = {}, extra = ''): string => {
  const id = `s${n++}`;
  const email = { ...receipt(service, amount, extra), receivedAt: day(ago) };
  inbox.set(id, { id, email, answer: answer({ service_name: service, amount, currency: 'USD', evidence: `You paid $${amount.toFixed(2)} for ${service}`, ...over }) });
  return id;
};
const monthly = { billing_cycle: 'monthly', recurring_evidence: 'renews every month' } as const;
const MONTHLY = 'Your subscription renews every month.';
const view = () => insights.buildInsights(db.listSubscriptions());
const sub = (name: string) => view().subscriptions.find((s) => s.name === name)!;
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

before(async () => {
  db = await import('../src/db/subscriptions');
  svc = await import('../src/services/subscription-scanner.service');
  insights = await import('../src/services/subscription-insights.service');
  const { gmailService } = await import('../src/services/gmail.service');
  const { subscriptionExtractor } = await import('../src/services/subscription-extractor.service');
  gmailService.isAuthenticated = () => true;
  gmailService.loadTokens = () => undefined as never;
  gmailService.listMessageIds = async () => ({ messageIds: [...inbox.keys()], nextPageToken: null, resultSizeEstimate: inbox.size });
  gmailService.fetchMessage = async (id) => {
    if (id === failOn) throw new Error('socket hang up');
    const { labelIds, isBulk: _b, ...email } = inbox.get(id)!.email;
    return { ...email, gmailMessageId: id, threadId: null, rawPayloadJson: JSON.stringify({ labelIds }) };
  };
  subscriptionExtractor.isConfigured = () => true;
  subscriptionExtractor.extract = async (e) => {
    aiCalls++;
    return [...inbox.values()].find((m) => m.email.bodyText === e.bodyText && m.email.receivedAt === e.receivedAt)!.answer;
  };
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// ── Rules and checks ────────────────────────────────────────────────────────

test('reads money in every format', () => {
  for (const [raw, value] of [['1,299.00', 1299], ['1.299,00', 1299], ['12,99', 12.99], ['1,299', 1299], ['20', 20], ['$9.5', 9.5]] as const) assert.equal(parseMoney(raw), value, raw);
  assert.equal(findAmount(1299, 'Total ₪1,299.00 today')?.currency, 'ILS');
  assert.equal(findAmount(10, 'was €5 now $10')?.currency, '$');
  assert.equal(findAmount(10, 'CA$10.00')?.currency, 'CAD');
  assert.equal(findAmount(99, 'חויבת בסך 99 ש"ח')?.currency, 'ILS');
  assert.equal(findAmount(20, 'Pay $120.00 or 2026'), null);
});

test('plan names do not split a service, different products stay apart', () => {
  assert.equal(canonicalKey('Claude Pro'), canonicalKey('Claude'));
  assert.equal(canonicalKey('Disney+'), canonicalKey('Disney Plus'));
  assert.notEqual(canonicalKey('Apple Music'), canonicalKey('Apple TV+'));
  assert.notEqual(canonicalKey('Google One'), canonicalKey('Google Workspace'));
});

test('orders and promotions never reach the AI', () => {
  const read = (name: string) => screenBillingEmail(SUBSCRIPTION_FIXTURES.find((f) => f.name === name)!.email).read;
  for (const name of ['food order', 'ride', 'discount offer']) assert.equal(read(name), false, name);
  for (const f of SUBSCRIPTION_FIXTURES.filter((x) => x.expect !== 'ignore')) assert.equal(read(f.name), true, f.name);
});

test('discards what the email does not back up', () => {
  const email = receipt('Pixelforge', 12);
  const ok = answer({ service_name: 'Pixelforge', amount: 12, currency: 'USD', evidence: 'You paid $12.00 for Pixelforge' });
  const accepted = (over: Partial<SubscriptionExtraction>) => {
    const j = judgeExtraction({ ...ok, ...over }, email);
    return j.accept ? j.event : null;
  };
  assert.equal(accepted({})!.recurring, false, 'nothing says it repeats');
  assert.equal(accepted({ recurring_evidence: 'renews every month' })!.recurring, false, 'invented proof');
  assert.equal(accepted({ evidence: 'Your membership was renewed today' }), null, 'invented quote');
  assert.equal(accepted({ service_name: 'Netflix' }), null, 'a service the email never names');
  assert.equal(accepted({ service_name: 'Stripe' }), null, 'the payment company');
  assert.equal(accepted({ amount: 144 })!.amount, null, 'a price that is not there');
  assert.equal(accepted({ currency: 'ILS' })!.currency, 'USD', 'the currency as written');
  assert.equal(accepted({ cancel_url: 'https://evil.example/cancel' })!.cancel_url, null, 'an invented link');
  assert.equal(accepted({ kind: 'one_time_purchase' }), null);
  assert.equal(accepted({ confidence: 0.55 }), null);
  assert.equal(accepted({ occurred_at: '2019-01-01' })!.occurred_at, email.receivedAt!.slice(0, 10), 'an impossible date');
});

// ── Maths ───────────────────────────────────────────────────────────────────

const ev = (id: number, occurred_at: string, amount: number | null, over: object = {}) => ({
  id, occurred_at, amount, event_type: 'charge' as const, currency: 'USD', billing_cycle: null, plan_name: null, next_renewal_at: null,
  trial_ends_at: null, cancel_url: null, recurring: 0 as number | null, ...over,
});

test('works out rhythm, duplicates and price', () => {
  const m = deriveSubscription([ev(3, '2026-03-10', 12), ev(1, '2026-01-10', 10), ev(2, '2026-02-10', 10), ev(4, '2026-03-11', 12)])!;
  assert.deepEqual([m.billing_cycle, m.recurring, m.duplicate_ids, m.amount, m.previous_amount, m.next_renewal_at], ['monthly', true, [4], 12, 10, '2026-04-10']);

  const twoShops = deriveSubscription([ev(1, '2026-01-10', 10), ev(2, '2026-01-22', 48)])!;
  assert.deepEqual([twoShops.billing_cycle, twoShops.recurring], ['unknown', false], 'two unrelated payments are not a subscription');

  const wrong = deriveSubscription([1, 2, 3].map((i) => ev(i, `2026-0${i}-10`, 10, { billing_cycle: 'yearly' })))!;
  assert.equal(wrong.billing_cycle, 'monthly', 'real payments beat what one email was read as');

  const switched = deriveSubscription([ev(1, '2026-01-10', 10), ev(2, '2026-02-10', 10), ev(3, '2026-03-10', 10), ev(4, '2026-04-10', 100, { billing_cycle: 'yearly' })])!;
  assert.deepEqual([switched.billing_cycle, switched.next_renewal_at], ['yearly', '2027-04-10'], 'moved to a yearly plan');
});

test('status follows events, not the order they were read in', () => {
  const cancelled = deriveSubscription([ev(1, '2026-03-10', null, { event_type: 'cancelled' }), ev(2, '2026-03-10', 10), ev(3, '2026-03-12', null, { event_type: 'renewal_notice' })])!;
  assert.deepEqual([cancelled.status, cancelled.next_renewal_at], ['cancelled', null]);
  assert.equal(deriveSubscription([ev(1, '2026-03-10', null, { event_type: 'cancelled' }), ev(2, '2026-04-10', 10)])!.status, 'active', 'paying again brings it back');
  assert.equal(addCycle('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(addCycle('2026-01-31', 'monthly', 2), '2026-03-31');
});

// ── Whole scans ─────────────────────────────────────────────────────────────

const fixtureAnswer = (f: SubscriptionFixture): SubscriptionExtraction =>
  f.expect === 'ignore'
    ? answer({ kind: 'marketing' })
    : answer({
        event_type: (f.event ?? 'charge') as SubscriptionExtraction['event_type'], service_name: f.service!, amount: f.amount ?? null, currency: f.currency ?? null,
        billing_cycle: (f.cycle ?? 'unknown') as SubscriptionExtraction['billing_cycle'], evidence: f.email.bodyText!.slice(0, 60),
        recurring_evidence: f.expect === 'track' ? f.email.bodyText : null,
      });

test('a scan tracks subscriptions, asks about unclear ones, ignores the rest', async () => {
  SUBSCRIPTION_FIXTURES.forEach((f, i) => inbox.set(`f${i}`, { id: `f${i}`, email: { ...f.email, receivedAt: day(3) }, answer: fixtureAnswer(f) }));
  await svc.subscriptionScanner.run();
  const all = view().subscriptions;
  assert.deepEqual(all.map((s) => s.name).sort(), SUBSCRIPTION_FIXTURES.filter((f) => f.expect !== 'ignore').map((f) => f.service!).sort());
  assert.deepEqual(all.filter((s) => s.group === 'check').map((s) => s.name), ['Pixelforge']);
  assert.equal(sub('Spotify').group, 'ended');
  assert.equal(sub('iCloud+').currency, 'ILS');
  assert.equal(sub('סלקום tv').amount, 99);
  near(view().summary.monthly_usd, 15.49 + 20 + (3.9 + 99) / 3.7 + 99.48 / 12);
});

test('answering "yes, yearly" counts it; "no" survives later receipts', async () => {
  const id = sub('Pixelforge').id;
  svc.setVerdict(id, 'yes', 'yearly');
  assert.deepEqual([sub('Pixelforge').group, sub('Pixelforge').monthly_usd], ['active', 1]);
  svc.setVerdict(id, 'no');
  svc.setVerdict(id, null);
  assert.equal(sub('Pixelforge').monthly_usd, 1, 'undoing "no" remembers the earlier answer');
  svc.setVerdict(id, null);
  assert.equal(sub('Pixelforge').group, 'check', 'undo');
  svc.setVerdict(id, 'no');
  add('Pixelforge', 12, 1, monthly, MONTHLY);
  await svc.subscriptionScanner.run();
  assert.equal(sub('Pixelforge').group, 'removed');
  assert.equal(view().subscriptions.filter((s) => s.name === 'Pixelforge').length, 1);
});

test('a restored entry is asked about, not guessed at', async () => {
  add('Domainly', 18, 2);
  await svc.subscriptionScanner.run();
  svc.setVerdict(sub('Domainly').id, 'no');
  svc.setVerdict(sub('Domainly').id, 'yes');
  assert.deepEqual([sub('Domainly').group, sub('Domainly').monthly_usd], ['check', 0]);
});

test('an invoice and its receipt are one payment', async () => {
  add('Linearly', 8, 32, monthly, MONTHLY);
  add('Linearly', 8, 2, monthly, MONTHLY);
  add('Linearly', 8, 1, monthly, `${MONTHLY} Invoice 77.`);
  await svc.subscriptionScanner.run();
  assert.deepEqual([sub('Linearly').charge_count, sub('Linearly').total_spent], [2, 16]);
});

test('payments that stopped are no longer counted', async () => {
  for (const ago of [160, 130, 100]) add('Oldcast', 30, ago, monthly, MONTHLY);
  const before = view().summary.monthly_usd;
  await svc.subscriptionScanner.run();
  assert.deepEqual([sub('Oldcast').group, sub('Oldcast').looks_inactive], ['ended', true]);
  near(view().summary.monthly_usd, before);
  assert.ok(view().recommendations.some((r) => r.kind === 'looks_inactive' && r.title.includes('Oldcast')));
  db.updateSubscription(sub('Oldcast').id, { decision: 'keep' });
  assert.equal(sub('Oldcast').group, 'active', 'unless you say it is still running');
});

test('a merged name keeps following the merge', async () => {
  add('Brightnote', 5, 40, monthly, MONTHLY);
  add('Brightnote App', 5, 10, monthly, MONTHLY);
  await svc.subscriptionScanner.run();
  svc.mergeInto(sub('Brightnote').id, sub('Brightnote App').id);
  add('Brightnote App', 5, 0, monthly, `${MONTHLY} June.`);
  await svc.subscriptionScanner.run();
  assert.equal(sub('Brightnote App'), undefined);
  assert.equal(db.listSubscriptionEvents(sub('Brightnote').id).length, 3);
});

test('an email you removed stays removed after a full rescan, and edits survive', async () => {
  const s = sub('Brightnote');
  const event = db.listSubscriptionEvents(s.id)[0];
  db.hideSubscriptionEvent(event.id, 'user');
  db.updateSubscription(s.id, { amount: 7, user_edited: 1, next_renewal_at: '2099-01-01' });
  db.resetSubscriptionScanLedger();
  await svc.subscriptionScanner.run();
  assert.equal(db.listSubscriptionEvents(s.id).length, 2);
  const now = db.getSubscription(s.id)!;
  assert.deepEqual([now.amount, now.next_renewal_at], [7, '2099-01-01']);
});

test('an email that failed to load is read on the next scan', async () => {
  failOn = add('Latecomer', 9, 20, monthly, MONTHLY);
  const since = db.getSubscriptionScanState().last_scanned_after;
  add('Ontime', 9, 1, monthly, MONTHLY);
  await svc.subscriptionScanner.run();
  assert.equal(sub('Latecomer'), undefined);
  assert.equal(db.getSubscriptionScanState().last_scanned_after, since, 'the window stays open');
  failOn = null;
  const calls = aiCalls;
  await svc.subscriptionScanner.run();
  assert.equal(sub('Latecomer').group, 'active');
  assert.equal(aiCalls, calls + 1, 'nothing else was read again');
});

test('entries from the old version are checked again', async () => {
  const old = (name: string, mail: string, extra: object = {}) => {
    const s = db.createSubscription({ service_key: `old${name.toLowerCase().replace(/\W/g, '')}`, name, amount: 40, billing_cycle: 'monthly', ...extra });
    db.saveSubscriptionEvent({
      subscription_id: s.id, gmail_message_id: mail, event_type: 'charge', amount: 40, currency: 'USD', billing_cycle: 'monthly', plan_name: null,
      next_renewal_at: null, trial_ends_at: null, cancel_url: null, occurred_at: day(5).slice(0, 10), subject: 'x', from_address: 'x', evidence: null,
      recurring: null as never, classifier_version: 1,
    });
    db.markEmailScanned(mail, true);
    return s.id;
  };
  const course = old('Node Course', add('Node Course', 40, 5, { kind: 'one_time_purchase' }));
  const mine = old('My Gym', add('My Gym', 40, 5, { kind: 'one_time_purchase' }), { notes: 'gym downtown' });
  const real = old('Ontime Pro', add('Ontime', 9, 2, monthly, `${MONTHLY} Again.`));
  assert.equal(view().subscriptions.find((s) => s.id === course)!.group, 'active', 'nothing disappears before the re-check');
  await svc.subscriptionScanner.run();
  assert.equal(db.getSubscription(course)!.dismissed_by, 'auto');
  assert.equal(db.getSubscription(mine)!.dismissed_at, null, 'your own entries are left alone');
  assert.equal(db.getSubscription(real), undefined, 'folded into the entry for the same service');
  svc.setVerdict(course, 'yes');
  assert.deepEqual([db.getSubscription(course)!.dismissed_at, db.listSubscriptionEvents(course).length], [null, 1], 'and it can be restored');
});
