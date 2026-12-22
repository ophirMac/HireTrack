/** End-to-end through the real scanner and a real (temporary) database, with Gmail and the AI faked. */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURES, type Fixture } from './fixtures';
import type { JobAnalysis } from '../src/services/job-signals';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiretrack-test-'));
process.env.HIRETRACK_DATA_DIR = dir;
process.env.LOG_LEVEL = 'error';

type Db = typeof import('../src/db');
type Scanner = typeof import('../src/services/scanner.service');
type Companies = typeof import('../src/services/company.service');
let db: Db, scanner: Scanner['scannerService'], companies: Companies['companyService'];
const inbox = new Map<string, Fixture>();
let failNextRead = false;
let aiCalls = 0;

const answer = (f: Fixture): JobAnalysis => ({
  category: f.category ?? 'not_job', userIsCandidate: true, companyName: f.company ?? null, companyDomain: null,
  jobRole: null, evidence: f.email.bodyText!.slice(0, 120), confidence: 0.95,
});
const bySubject = (subject: string | null): Fixture => [...inbox.values()].find((f) => f.email.subject === subject)!;

before(async () => {
  db = await import('../src/db');
  const { gmailService } = await import('../src/services/gmail.service');
  const { openAIService } = await import('../src/services/openai.service');
  const { logoService } = await import('../src/services/logo.service');
  ({ scannerService: scanner } = await import('../src/services/scanner.service'));
  ({ companyService: companies } = await import('../src/services/company.service'));

  const parsed = (id: string, full: boolean) => {
    if (failNextRead) { failNextRead = false; throw new Error('socket hang up'); }
    const { email } = inbox.get(id)!;
    return {
      gmailMessageId: id, threadId: `t-${id}`, subject: email.subject, snippet: email.snippet, fromAddress: email.fromAddress,
      fromName: email.fromName, receivedAt: '2026-03-01T10:00:00.000Z', bodyText: full ? email.bodyText : null,
      rawPayloadJson: JSON.stringify({ labelIds: email.labelIds, payload: { headers: email.isBulk ? [{ name: 'List-Unsubscribe', value: '<x>' }] : [] } }),
    };
  };
  gmailService.listMessageIds = async () => ({ messageIds: [...inbox.keys()], nextPageToken: null, resultSizeEstimate: inbox.size });
  gmailService.fetchMessageMetadata = async (id) => parsed(id, false);
  gmailService.fetchMessage = async (id) => parsed(id, true);
  openAIService.triage = async () => { aiCalls++; return true; };
  openAIService.analyzeEmail = async (e) => { aiCalls++; return answer(bySubject(e.subject)); };
  logoService.resolveForCompany = async () => null;
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const names = () => db.listCompanies().map((c) => c.name).sort();
const emailOf = (id: string) => db.getEmailByGmailMessageId(id)!;

test('a full scan tracks only real applications', async () => {
  FIXTURES.forEach((f, i) => inbox.set(`m${i}`, f));
  await scanner.runHistoricalScan();
  const expected = [...new Set(FIXTURES.filter((f) => f.expect === 'track').map((f) => f.company!))].sort();
  assert.deepEqual(names(), expected);
  assert.deepEqual(
    db.listReviewEmails('pending').map((e) => e.subject).sort(),
    FIXTURES.filter((f) => f.expect === 'review').map((f) => f.email.subject!).sort()
  );
  const orbital = db.findCompanyByName('Orbital')!;
  assert.equal(db.listCompanies().find((c) => c.id === orbital.id)!.interaction_count, 2);
});

test('scanning again re-judges nothing', async () => {
  aiCalls = 0;
  const before = names();
  await scanner.runIncrementalScan();
  assert.equal(aiCalls, 0);
  assert.deepEqual(names(), before);
});

test('a Gmail read failure is retried on the next scan', async () => {
  inbox.set('late', { name: 'late', expect: 'track', category: 'application_received', company: 'Lateral', email: { ...FIXTURES[0].email, subject: 'Lateral application', bodyText: 'Thank you for applying to Lateral. We have your application.', fromName: 'Lateral' } });
  failNextRead = true;
  await scanner.runIncrementalScan();
  if (!db.findCompanyByName('Lateral')) await scanner.runIncrementalScan();
  assert.ok(db.findCompanyByName('Lateral'));
});

test('"not a job" hides the company, blocks its sender, and can be undone', async () => {
  const quill = db.findCompanyByName('Quillwork')!;
  const { blocked } = companies.dismiss(quill.id, true);
  assert.deepEqual(blocked, ['careers@quillwork.io']);
  assert.ok(!names().includes('Quillwork'));

  inbox.set('again', { ...FIXTURES.find((f) => f.company === 'Quillwork')!, email: { ...FIXTURES.find((f) => f.company === 'Quillwork')!.email, subject: 'Quillwork again' } });
  await scanner.runIncrementalScan();
  assert.ok(!names().includes('Quillwork'));
  assert.equal(emailOf('again').decision_reason, 'You blocked this sender');

  companies.restore(quill.id);
  assert.ok(names().includes('Quillwork'));
  assert.equal(db.isBlockedSender('careers@quillwork.io'), false);
});

test('a removed company comes back as a question, not silently', async () => {
  const orbital = db.findCompanyByName('Orbital')!;
  companies.dismiss(orbital.id, true);
  assert.equal(db.isBlockedSender('no-reply@hire.lever.co'), false, 'shared platform senders stay unblocked');
  const src = FIXTURES.find((f) => f.name === 'lever confirmation')!;
  inbox.set('orb', { ...src, email: { ...src.email, subject: 'Your application to Orbital (2)' } });
  await scanner.runIncrementalScan();
  assert.ok(!names().includes('Orbital'));
  assert.equal(emailOf('orb').review_state, 'pending');
});

test('review: accept with corrections, undo, reject', () => {
  const email = db.listReviewEmails('pending').find((e) => e.subject === 'Thank you for applying')!;
  assert.throws(() => companies.acceptEmail(email, {}), /company name/i);
  const company = companies.acceptEmail(email, { companyName: 'Tidewater', role: 'QA Engineer' });
  assert.equal(company.name, 'Tidewater');
  assert.equal(company.domain, null, 'the hiring platform is not the employer’s website');
  companies.resetEmail(db.getEmailById(email.id)!);
  assert.ok(!names().includes('Tidewater'));
  assert.equal(db.findCompanyByName('Tidewater'), undefined, 'undo leaves no empty company behind');
  companies.rejectEmail(db.getEmailById(email.id)!);
  assert.equal(db.getEmailById(email.id)!.user_label, 0);
});

test('a manual stage holds until a newer email moves it on', () => {
  const c = db.findCompanyByName('Kestrel')!;
  db.updateCompanyStatusManual(c.id, 'applied');
  db.recomputeCompany(c.id);
  assert.equal(db.getCompanyById(c.id)!.current_status, 'applied');
  const e = db.upsertEmail({ gmail_message_id: 'future', received_at: '2099-01-01T00:00:00.000Z' });
  db.createJobInteraction({ company_id: c.id, email_id: e.id, status: 'rejected', category: 'rejection' });
  db.recomputeCompany(c.id);
  assert.equal(db.getCompanyById(c.id)!.current_status, 'rejected');
});

test('a matching lead is linked, not deleted; a similar name is untouched', async () => {
  const lead = db.createLead({ company_name: 'Driftwood Inc', notes: 'met Ana at a meetup' });
  const other = db.createLead({ company_name: 'Driftwood Analytics' });
  inbox.set('drift', { name: 'd', expect: 'track', category: 'application_received', company: 'Driftwood', email: { ...FIXTURES[0].email, subject: 'Driftwood application', bodyText: 'Thank you for applying to Driftwood. We have your application.' } });
  await scanner.runIncrementalScan();
  const company = db.findCompanyByName('Driftwood')!;
  assert.equal(db.getLeadById(lead.id)!.converted_company_id, company.id);
  assert.equal(db.getLeadById(lead.id)!.notes, 'met Ana at a meetup');
  assert.equal(db.getLeadById(other.id)!.status, 'researching');
});

test('upgrading cleans up data from the old version', async () => {
  // Two employers merged under the platform's domain, plus a newsletter "application".
  const raw = db.getDb();
  const seed = (id: string, f: Fixture, companyId: number) => {
    inbox.set(id, f);
    const e = db.upsertEmail({ gmail_message_id: id, thread_id: `t-${id}`, subject: f.email.subject, snippet: f.email.snippet, from_address: f.email.fromAddress, from_name: f.email.fromName, received_at: '2026-02-01T00:00:00.000Z', raw_payload_json: '{}' });
    raw.prepare('UPDATE emails SET is_job_related = 1, processed_flag = 1 WHERE id = ?').run(e.id);
    db.createJobInteraction({ company_id: companyId, email_id: e.id, status: 'applied' });
  };
  const at = '2026-02-01T00:00:00.000Z';
  const merged = db.createCompany({ name: 'Us', domain: 'us.greenhouse-mail.io', first_interaction_at: at, last_interaction_at: at });
  const news = db.createCompany({ name: 'Careerweekly', domain: 'careerweekly.com', first_interaction_at: at, last_interaction_at: at });
  const kept = db.createCompany({ name: 'Handmade', first_interaction_at: at, last_interaction_at: at });
  db.updateCompanyStatusManual(kept.id, 'offer');
  const gh = (company: string): Fixture => ({ name: company, expect: 'track', category: 'application_received', company, email: { ...FIXTURES[0].email, fromName: company, subject: `Thank you for applying to ${company}`, bodyText: `Thank you for applying to ${company}. We will review it.` } });
  seed('old1', gh('Alderwood'), merged.id);
  seed('old2', gh('Birchline'), merged.id);
  seed('old3', { ...FIXTURES.find((f) => f.name === 'career newsletter')!, email: { ...FIXTURES.find((f) => f.name === 'career newsletter')!.email, subject: 'Old newsletter' } }, news.id);
  seed('old4', { ...FIXTURES.find((f) => f.name === 'career newsletter')!, email: { ...FIXTURES.find((f) => f.name === 'career newsletter')!.email, subject: 'Old newsletter 2' } }, kept.id);

  await scanner.runIncrementalScan();
  const now = names();
  assert.ok(now.includes('Alderwood') && now.includes('Birchline'));
  assert.ok(!now.includes('Us') && !now.includes('Careerweekly'));
  assert.ok(now.includes('Handmade'), 'companies the user edited are never removed');
  const removed = db.listCompanies({ dismissed: true });
  assert.ok(removed.some((c) => c.name === 'Careerweekly' && c.dismissed_by === 'auto'));
});

test('merging keeps every email', () => {
  const a = db.findCompanyByName('Alderwood')!;
  const b = db.findCompanyByName('Birchline')!;
  db.mergeCompanies(a.id, b.id);
  assert.equal(db.getCompanyById(a.id), undefined);
  assert.equal(db.getInteractionsByCompany(b.id).length, 2);
});

test('converting a lead keeps its role and job link', () => {
  const lead = db.createLead({ company_name: 'Openfield', role: 'GIS Developer', job_url: 'https://example.com/job', status: 'researching' } as Parameters<typeof db.createLead>[0]);
  const c = db.createCompany({ name: 'Openfield' });
  db.convertLead(lead.id, c.id);
  const saved = db.getCompanyById(c.id)!;
  assert.deepEqual([saved.role, saved.job_url], ['GIS Developer', 'https://example.com/job']);
});
