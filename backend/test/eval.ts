/** Scores the whole detector with the live AI on the labelled emails: OPENAI_API_KEY=… npm run eval */
import 'dotenv/config';
import { FIXTURES } from './fixtures';
import { decide, screenEmail } from '../src/services/job-signals';
import { subscriptionExtractor } from '../src/services/subscription-extractor.service';
import { canonicalKey, judgeExtraction, screenBillingEmail } from '../src/services/subscription-signals';
import { SUBSCRIPTION_FIXTURES } from './subscription-fixtures';
import { openAIService } from '../src/services/openai.service';

async function subscriptions(): Promise<void> {
  const results = await Promise.all(
    SUBSCRIPTION_FIXTURES.map(async (f) => {
      const s = screenBillingEmail(f.email);
      const j = s.read ? judgeExtraction(await subscriptionExtractor.extract(f.email), f.email) : { accept: false as const, reason: s.reason };
      if (!j.accept) return { f, ok: f.expect === 'ignore', why: `ignored: ${j.reason}`, found: false };
      const e = j.event;
      const ok = f.expect !== 'ignore' && e.recurring === (f.expect === 'track') && (f.amount === undefined || e.amount === f.amount)
        && (f.currency === undefined || e.currency === f.currency) && canonicalKey(e.service_name) === canonicalKey(f.service!)
        && (f.cycle === undefined || e.billing_cycle === f.cycle) && (f.event === undefined || e.event_type === f.event);
      return { f, ok, why: `${e.service_name} ${e.event_type} ${e.amount} ${e.currency} ${e.billing_cycle} repeats=${e.recurring}`, found: true };
    })
  );
  console.log('\nSubscriptions');
  for (const r of results.filter((x) => !x.ok)) console.log(`✗ ${r.f.name}: expected ${r.f.expect}, got ${r.why}`);
  console.log(`${results.filter((r) => r.ok).length}/${results.length} correct   False positives: ${results.filter((r) => r.found && r.f.expect === 'ignore').length}`);
}

async function main(): Promise<void> {
  if (!openAIService.isConfigured()) throw new Error('Set OPENAI_API_KEY to run the evaluation');
  const results = await Promise.all(
    FIXTURES.map(async (f) => {
      const s = screenEmail(f.email);
      if (s.verdict === 'drop') return { f, got: 'drop', why: s.reason };
      if (s.verdict === 'triage' && !(await openAIService.triage(f.email))) return { f, got: 'drop', why: 'triage' };
      const a = await openAIService.analyzeEmail(f.email);
      const d = decide(a, f.email);
      return { f, got: d.outcome, why: `${a.category} ${a.confidence}, ${a.companyName ?? 'no company'}: ${d.reason}` };
    })
  );
  const tracked = results.filter((r) => r.got === 'track');
  const real = results.filter((r) => r.f.expect === 'track');
  const falsePositives = tracked.filter((r) => r.f.expect !== 'track');
  for (const r of results.filter((x) => x.got !== x.f.expect)) console.log(`✗ ${r.f.name}: expected ${r.f.expect}, got ${r.got} (${r.why})`);
  console.log(`\n${results.filter((r) => r.got === r.f.expect).length}/${results.length} correct`);
  console.log(`False positives: ${falsePositives.length}   Missed applications: ${real.filter((r) => r.got === 'drop').length}   Sent to review: ${results.filter((r) => r.got === 'review').length}`);
  await subscriptions();
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
