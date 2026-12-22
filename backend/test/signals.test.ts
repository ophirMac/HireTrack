import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES, type Fixture } from './fixtures';
import {
  companyAppears,
  decide,
  isBlockableSender,
  normalizeCompanyName,
  quoteAppears,
  registrableDomain,
  screenEmail,
  type JobAnalysis,
} from '../src/services/job-signals';
import { deriveStatus, sameRole, type StageEvent } from '../src/services/pipeline-status';

/** A correct AI answer for a fixture. */
export const analysisFor = (f: Fixture): JobAnalysis => ({
  category: f.category ?? 'not_job',
  userIsCandidate: true,
  companyName: f.company ?? null,
  companyDomain: null,
  jobRole: null,
  evidence: f.email.bodyText!.slice(0, 120),
  confidence: 0.95,
});

test('rules never drop a real application or a recruiter', () => {
  for (const f of FIXTURES.filter((x) => x.expect !== 'drop')) {
    assert.notEqual(screenEmail(f.email).verdict, 'drop', f.name);
  }
});

test('rules alone drop noise that needs no AI', () => {
  for (const f of FIXTURES.filter((x) => x.expect === 'drop' && !x.category)) {
    assert.equal(screenEmail(f.email).verdict, 'drop', f.name);
  }
});

test('with a correct AI answer every fixture gets the right outcome', () => {
  for (const f of FIXTURES) {
    const s = screenEmail(f.email);
    const outcome = s.verdict === 'drop' ? 'drop' : decide(analysisFor(f), f.email).outcome;
    assert.equal(outcome, f.expect, f.name);
  }
});

test('a wrong AI answer is caught instead of tracked', () => {
  const base = FIXTURES.find((f) => f.name === 'greenhouse confirmation')!;
  const good = analysisFor(base);
  assert.equal(decide(good, base.email).outcome, 'track');
  const cases: Array<[string, Partial<JobAnalysis>, string]> = [
    ['invented quote', { evidence: 'We would love to schedule an interview with you soon' }, 'review'],
    ['no quote', { evidence: null }, 'review'],
    ['company not in the email', { companyName: 'Globex' }, 'review'],
    ['no company', { companyName: null }, 'review'],
    ['platform as company', { companyName: 'Greenhouse' }, 'review'],
    ['unsure', { confidence: 0.6 }, 'review'],
    ['guessing', { confidence: 0.3 }, 'drop'],
    ['someone else applied', { userIsCandidate: false }, 'drop'],
  ];
  for (const [name, patch, want] of cases) assert.equal(decide({ ...good, ...patch }, base.email).outcome, want, name);
});

test('a short reply in a tracked thread is accepted without naming the company', () => {
  const email = { subject: 'Re: chat', snippet: null, bodyText: 'Confirming our interview on Tuesday at 14:00.', fromAddress: 'maya@gmail.com', fromName: 'Maya' };
  const a: JobAnalysis = { category: 'interview', userIsCandidate: true, companyName: null, companyDomain: null, jobRole: null, evidence: 'Confirming our interview on Tuesday at 14:00.', confidence: 0.7 };
  assert.equal(decide(a, email, { knownThread: true }).outcome, 'track');
  assert.equal(decide(a, email).outcome, 'review');
});

test('blocked senders are dropped, shared senders cannot be blocked', () => {
  const f = FIXTURES[0];
  assert.equal(screenEmail(f.email, { isBlockedSender: true }).verdict, 'drop');
  assert.equal(isBlockableSender('no-reply@us.greenhouse-mail.io'), false);
  assert.equal(isBlockableSender('jobs-noreply@linkedin.com'), false);
  assert.equal(isBlockableSender('someone@gmail.com'), false);
  assert.equal(isBlockableSender('news@shoply.com'), true);
});

test('company names and domains', () => {
  assert.equal(normalizeCompanyName('Wix.com Ltd.'), normalizeCompanyName('WIX'));
  assert.notEqual(normalizeCompanyName('Meta'), normalizeCompanyName('Metabase'));
  assert.equal(normalizeCompanyName('אורבן טק בע"מ'), normalizeCompanyName('אורבן טק'));
  assert.equal(registrableDomain('careers.mail.acme.co.il'), 'acme.co.il');
  assert.equal(registrableDomain('https://www.acme.com/jobs'), 'acme.com');
  assert.ok(quoteAppears('Thank you for applying to Acme!', 'hi — thank you for applying to acme, dana'));
  const email = { subject: 'Hi', snippet: null, bodyText: 'The metabase dashboard', fromAddress: 'x@gmail.com', fromName: null };
  assert.equal(companyAppears('Meta', email), false);
});

const ev = (status: StageEvent['status'], category: string, at: string, role: string | null = null, threadId: string | null = null): StageEvent => ({ status, category, at, role, threadId });

test('stage follows the process, not the latest email', () => {
  assert.equal(deriveStatus([ev('applied', 'application_received', '1'), ev('rejected', 'rejection', '2'), ev('applied', 'application_update', '3')]), 'rejected');
  assert.equal(deriveStatus([ev('applied', 'application_received', '1'), ev('interviewing', 'interview', '2'), ev('applied', 'application_update', '3')]), 'interviewing');
  assert.equal(deriveStatus([ev('rejected', 'rejection', '1', 'QA'), ev('applied', 'application_received', '2', 'Data Engineer')]), 'applied');
});

test('a rejection for one role does not hide another', () => {
  const events = [
    ev('applied', 'application_received', '1', 'Backend Engineer'),
    ev('applied', 'application_received', '2', 'Data Analyst'),
    ev('interviewing', 'interview', '3', 'Data Analyst'),
    ev('rejected', 'rejection', '4', 'Senior Backend Engineer'),
  ];
  assert.equal(deriveStatus(events), 'interviewing');
  assert.equal(deriveStatus([...events, ev('rejected', 'rejection', '5')]), 'rejected');
});

test('role matching', () => {
  assert.ok(sameRole('Senior Software Engineer', 'Software Developer, Senior'));
  assert.ok(sameRole('Backend Engineer', 'Senior Back-End Engineer – Payments'));
  assert.ok(!sameRole('Data Engineer', 'Frontend Engineer'));
});
