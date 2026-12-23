/** Scores the whole detector with the live AI on the labelled emails: OPENAI_API_KEY=… npm run eval */
import 'dotenv/config';
import { FIXTURES } from './fixtures';
import { decide, screenEmail } from '../src/services/job-signals';
import { openAIService } from '../src/services/openai.service';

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
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
