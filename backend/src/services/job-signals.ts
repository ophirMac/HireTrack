/**
 * Job signals — the deterministic half of email detection.
 *
 * Everything here is pure (no DB, no network) so it can be unit-tested against
 * a labelled set of emails. It does two jobs:
 *
 *  screenEmail()  before the AI: drop mail that can never be an application
 *                 (job alerts, receipts, your own sent mail, blocked senders).
 *  decide()       after the AI: check the AI's answer against the email itself
 *                 and choose track / review / drop. The AI alone never creates
 *                 an application.
 */

/** Raise this when detection changes, to re-judge what is already tracked. */
export const CLASSIFIER_VERSION = 2;

// ─── Types ────────────────────────────────────────────────────────────────────

export const TRACKED_CATEGORIES = [
  'application_received',
  'application_update',
  'assessment',
  'interview',
  'offer',
  'rejection',
] as const;

export const EMAIL_CATEGORIES = [
  ...TRACKED_CATEGORIES,
  'recruiter_outreach',
  'job_alert',
  'job_tool',
  'marketing',
  'other_application',
  'not_job',
] as const;

export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];
export type PipelineStatus = 'applied' | 'interviewing' | 'offer' | 'rejected';

export interface JobAnalysis {
  category: EmailCategory;
  /** The mailbox owner is personally the candidate (not the recruiter, not a reader). */
  userIsCandidate: boolean;
  companyName: string | null;
  companyDomain: string | null;
  jobRole: string | null;
  /** Verbatim sentence from the email that proves the category. */
  evidence: string | null;
  confidence: number;
}

export interface EmailContent {
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  fromAddress: string | null;
  fromName: string | null;
  labelIds?: string[];
  /** True when the message carries List-Unsubscribe / Precedence: bulk. */
  isBulk?: boolean;
}

export type Screening =
  | { verdict: 'drop'; reason: string }
  /** Strong enough to skip the cheap triage call and go to full analysis. */
  | { verdict: 'analyze' }
  | { verdict: 'triage' };

export type Decision = {
  outcome: 'track' | 'review' | 'drop';
  reason: string;
  status: PipelineStatus;
};

// ─── Sender knowledge ─────────────────────────────────────────────────────────

/** Hiring platforms that email on behalf of many employers. */
const ATS_DOMAINS = [
  'greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'ashbyhq.com', 'myworkday.com', 'myworkdayjobs.com',
  'workday.com', 'smartrecruiters.com', 'icims.com', 'jobvite.com', 'bamboohr.com', 'workable.com',
  'workablemail.com', 'breezy.hr', 'breezy-mail.com', 'recruitee.com', 'teamtailor.com', 'teamtailor-mail.com',
  'comeet.co', 'comeet.com', 'comeet-notifications.com', 'successfactors.com', 'successfactors.eu', 'taleo.net',
  'oraclecloud.com', 'applytojob.com', 'jazz.co', 'jazzhr.com', 'personio.de', 'personio.com', 'pinpointhq.com',
  'hibob.com', 'gem.com', 'dover.com', 'freshteam.com', 'zohorecruit.com', 'eightfold.ai', 'avature.net',
  'phenompeople.com', 'ultipro.com', 'ukg.com', 'paylocity.com', 'adp.com', 'rippling.com', 'join.com',
  'homerun.co', 'civi.co.il', 'niloosoft.com', 'hunterhrms.com', 'adamtotal.co.il',
  // Assessments and scheduling
  'hackerrank.com', 'hackerrankforwork.com', 'codility.com', 'codesignal.com', 'testgorilla.com', 'hirevue.com',
  'coderbyte.com', 'karat.com', 'karat.io', 'devskiller.com', 'coderpad.io', 'calendly.com', 'goodtime.io',
  'modernloop.io', 'cal.com', 'doodle.com',
];

/** Boards mostly send alerts, but also relay real application confirmations. */
const JOB_BOARD_DOMAINS = [
  'linkedin.com', 'indeed.com', 'indeedemail.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'dice.com',
  'wellfound.com', 'angel.co', 'hired.com', 'welcometothejungle.com', 'otta.com', 'jooble.org', 'jobgether.com',
  'remoteok.com', 'weworkremotely.com', 'builtin.com', 'simplyhired.com', 'careerbuilder.com', 'talent.com',
  'jobcase.com', 'lensa.com', 'jobleads.com', 'ladders.com', 'theladders.com', 'adzuna.com', 'reed.co.uk',
  'totaljobs.com', 'stepstone.de', 'xing.com', 'handshake.com', 'joinhandshake.com', 'ripplematch.com',
  'alljobs.co.il', 'drushim.co.il', 'jobmaster.co.il', 'jobnet.co.il', 'jobkarov.com', 'ycombinator.com',
];

/** Résumé builders, auto-appliers and coaching. Never an employer relationship. */
const JOB_TOOL_DOMAINS = [
  'aiapply.co', 'chataiapply.co', 'tealhq.com', 'simplify.jobs', 'jobscan.co', 'resume.io', 'zety.com',
  'huntr.co', 'lazyapply.com', 'sonara.ai', 'kickresume.com', 'novoresume.com', 'enhancv.com', 'rezi.ai',
  'jobright.ai', 'loopcv.pro', 'resumeworded.com', 'myperfectresume.com', 'livecareer.com', 'topresume.com',
  'interviewing.io', 'leetcode.com', 'pramp.com', 'neetcode.io', 'igotanoffer.com', 'tryexponent.com',
];

const FREEMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'me.com',
  'protonmail.com', 'proton.me', 'mail.com', 'aol.com', 'live.com', 'msn.com', 'gmx.com', 'gmx.net', 'zoho.com',
  'walla.co.il', 'walla.com', 'yandex.com',
];

const SECOND_LEVEL_TLDS = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'muni']);

export function extractAddress(from: string | null): string | null {
  const m = from?.toLowerCase().match(/[a-z0-9._%+=-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return m ? m[0] : null;
}

/** "careers.mail.acme.co.il" → "acme.co.il" */
export function registrableDomain(host: string | null): string | null {
  if (!host) return null;
  const parts = host
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/[/:?#].*$/, '')
    .split('.')
    .filter(Boolean);
  if (parts.length < 2 || parts.some((p) => /\s/.test(p))) return null;
  const tld = parts[parts.length - 1];
  const take = parts.length >= 3 && tld.length === 2 && SECOND_LEVEL_TLDS.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-take).join('.');
}

export function senderDomain(from: string | null): string | null {
  return registrableDomain(extractAddress(from)?.split('@')[1] ?? null);
}

const ats = new Set(ATS_DOMAINS);
const boards = new Set(JOB_BOARD_DOMAINS);
const tools = new Set(JOB_TOOL_DOMAINS);
const freemail = new Set(FREEMAIL_DOMAINS);

export const isAtsDomain = (d: string | null): boolean => !!d && ats.has(d);
export const isJobBoardDomain = (d: string | null): boolean => !!d && boards.has(d);
export const isJobToolDomain = (d: string | null): boolean => !!d && tools.has(d);
export const isFreemailDomain = (d: string | null): boolean => !!d && freemail.has(d);

/** Domains that say nothing about who the employer is. */
export const isSharedDomain = (d: string | null): boolean =>
  isAtsDomain(d) || isJobBoardDomain(d) || isJobToolDomain(d) || isFreemailDomain(d);

// ─── Company names ────────────────────────────────────────────────────────────

/** Canonical form for comparing employers: "Wix.com Ltd." and "WIX" are equal. */
export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\.(com|io|ai|co|net|org|dev|app)\b/g, '')
    .replace(/בע["״']?מ/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(inc|ltd|llc|corp|corporation|gmbh|plc|limited|bv|pty|careers|recruiting|recruitment|hiring team|talent team|talent acquisition)\b/g, ' ')
    .replace(/\s+/g, '')
    .trim();
}

export function nameFromDomain(domain: string | null): string | null {
  const reg = registrableDomain(domain);
  if (!reg || isSharedDomain(reg)) return null;
  const label = reg.split('.')[0].replace(/-/g, ' ');
  return label.length >= 2 ? label.replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}

const PLACEHOLDER_NAMES = new Set([
  'unknown', 'unknowncompany', 'company', 'thecompany', 'confidential', 'confidentialcompany', 'na', 'none', 'null',
  'hiringteam', 'recruiter', 'employer', 'gmail', 'noreply', 'mail',
]);

export function isUsableCompanyName(name: string | null): name is string {
  if (!name) return false;
  const n = normalizeCompanyName(name);
  return n.length >= 1 && name.length <= 80 && !PLACEHOLDER_NAMES.has(n);
}

const platformNames = new Set(
  [...ATS_DOMAINS, ...JOB_BOARD_DOMAINS, ...JOB_TOOL_DOMAINS].map((d) => normalizeCompanyName(d.split('.')[0]))
);
export const isPlatformName = (name: string): boolean => platformNames.has(normalizeCompanyName(name));

// ─── Text ─────────────────────────────────────────────────────────────────────

/** Strips tracking URLs, invisible preheader padding and quoted whitespace. */
export function cleanText(text: string | null): string {
  return (text ?? '')
    .replace(/&(#x27|#39|rsquo|lsquo|apos);/gi, "'")
    .replace(/&(quot|ldquo|rdquo);/gi, '"')
    .replace(/&(nbsp|zwnj|zwj|shy|#847|#8199|#65279);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\u034f\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const comparable = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Is this quote really in the email? Tolerates small copying differences. */
export function quoteAppears(quote: string | null, text: string): boolean {
  if (!quote) return false;
  const q = comparable(quote);
  const t = comparable(text);
  if (q.length < 8) return false;
  if (t.includes(q)) return true;
  const words = q.split(' ');
  if (words.length < 5) return false;
  // Any run of 5 consecutive words is proof enough; made-up quotes don't have one.
  for (let i = 0; i + 5 <= words.length; i++) {
    if (t.includes(words.slice(i, i + 5).join(' '))) return true;
  }
  return false;
}

export function companyAppears(name: string, email: EmailContent): boolean {
  const squash = normalizeCompanyName(name);
  if (!squash) return false;
  const domain = senderDomain(email.fromAddress);
  if (domain && !isSharedDomain(domain) && squash.length >= 3) {
    const label = normalizeCompanyName(domain.split('.')[0]);
    if (label.includes(squash) || (label.length >= 3 && squash.includes(label))) return true;
  }
  const hay = ` ${comparable([email.subject, email.fromName, email.fromAddress, email.snippet, email.bodyText].map((v) => cleanText(v ?? null)).join(' '))} `;
  if (hay.includes(` ${comparable(name)} `)) return true;
  // Workday-style senders: acme@myworkday.com
  return squash.length >= 3 && normalizeCompanyName(extractAddress(email.fromAddress)?.split('@')[0] ?? '').includes(squash);
}

// ─── Patterns ─────────────────────────────────────────────────────────────────

const CANDIDACY: RegExp[] = [
  /thank(s| you) (so much |very much )?for (applying|your (job )?application|submitting your)/i,
  /(received|reviewed|reviewing|considered) your (job )?(application|resume|résumé|cv)\b/i,
  /your (job )?application (to|for|at|with|was|has|status|update)/i,
  /\bapplication (received|submitted|update|status|confirmation|confirmed)\b/i,
  /\b(your|the) candidacy\b/i,
  /\b(schedule|book|invite you|invitation|availability|confirm\w*|upcoming)\b.{0,40}\b(interview|phone screen|screening call)\b/i,
  /\binterview (invitation|confirmation|scheduled|with|for the)\b/i,
  /\b(coding|technical|take[- ]home) (challenge|test|assessment|assignment|exercise|interview)\b/i,
  /(move|moving|moved|proceed\w*) forward with (other|your|you|another)/i,
  /\b(offer letter|pleased to offer you|extend (you )?an offer|offer of employment)\b/i,
  /\bnot (be )?(moving forward|selected|proceeding)\b/i,
  /מועמדות|קורות[ -]?ה?חיים|ראיון (עבודה|טלפוני|טכני|אישי)|לראיון|הגשת מועמדות|פנייתך למשר|מבחן בית|הצעת עבודה/,
];

const ALERT_SUBJECT: RegExp[] = [
  /\b\d[\d,.]*\+?\s+(new\s+|more\s+|open\s+|remote\s+)?([a-z]+\s+){0,3}(jobs?|openings?|positions?|roles?|vacanc(y|ies)|opportunities)\b/i,
  /\bjobs?\s+(alerts?|digest|match(es)?|recommendations?|for you|you (may|might|could)|picked|near you|in your area|of the (day|week))\b/i,
  /\b(recommended|new|top|latest|similar|trending|hot|more) (jobs|roles|openings|opportunities)\b/i,
  /\b(is|are|we're|now) hiring\b/i,
  /\b(people|companies) (are )?(viewed|looking at|searching for) your profile\b/i,
  /משרות (חדשות|חמות|מתאימות|שמתאימות|בשבילך|עבורך)|התרא(ת|ות) (על )?משר|סוכן (חכם|משרות)/,
];

/** Subjects boards use for something that happened to *your* application. */
const BOARD_STATUS_SUBJECT =
  /\byour (job )?application\b|\bapplication (was |has been )?(sent|submitted|viewed|received)\b|\bindeed application\b|\byou applied\b|\bupdate on your\b|מועמדות|קורות[ -]?ה?חיים (שלך )?נשלח/i;

const TRANSACTIONAL_SUBJECT =
  /\b(verification code|security code|one[- ]time (code|passcode|password)|verify your (e-?mail|account)|(reset|change) your password|password reset|new sign[- ]?in|security alert|your receipt|receipt (from|for)|invoice|your order|order (confirmation|#)|has shipped|out for delivery|payment (received|confirmation|failed)|statement is ready|subscription (renewed|confirmed))\b|קוד אימות|חשבונית|אישור הזמנה/i;

const JOB_WORDS = /\b(application|applying|candidate|candidacy|interview|resume|résumé|cv|position|role|recruit\w*|hiring)\b|מועמד|משרה|ראיון/i;

const any = (patterns: RegExp[], text: string): boolean => patterns.some((p) => p.test(text));

export const looksLikeCandidacy = (text: string): boolean => any(CANDIDACY, text);

// ─── Before the AI ────────────────────────────────────────────────────────────

export function screenEmail(
  email: EmailContent,
  opts: { isBlockedSender?: boolean; extraBlockedDomains?: Set<string> } = {}
): Screening {
  const labels = new Set(email.labelIds ?? []);
  for (const [label, reason] of [
    ['SENT', 'You sent this email'],
    ['DRAFT', 'Draft, never sent'],
    ['CHAT', 'Chat message'],
    ['SPAM', 'Marked as spam by Gmail'],
    ['TRASH', 'In the trash'],
  ] as const) {
    if (labels.has(label)) return { verdict: 'drop', reason };
  }

  if (opts.isBlockedSender) return { verdict: 'drop', reason: 'You blocked this sender' };

  const domain = senderDomain(email.fromAddress);
  if (domain && opts.extraBlockedDomains?.has(domain)) return { verdict: 'drop', reason: 'Sender is on the block list' };
  if (isJobToolDomain(domain)) return { verdict: 'drop', reason: 'Job-search tool, not an employer' };

  const subject = cleanText(email.subject);
  const preview = `${subject} ${cleanText(email.snippet)}`;
  const boardStatus = BOARD_STATUS_SUBJECT.test(subject);
  const alert = any(ALERT_SUBJECT, subject);

  if (isJobBoardDomain(domain)) {
    if (alert && !boardStatus) return { verdict: 'drop', reason: 'Job alert' };
    // LinkedIn sends far more social mail than application mail.
    if (domain === 'linkedin.com' && !boardStatus) return { verdict: 'drop', reason: 'LinkedIn notification' };
    return { verdict: 'analyze' };
  }

  const bulk = email.isBulk || labels.has('CATEGORY_PROMOTIONS');
  if (alert && bulk && !any(CANDIDACY, subject)) return { verdict: 'drop', reason: 'Job alert' };
  if (TRANSACTIONAL_SUBJECT.test(subject) && !JOB_WORDS.test(subject)) {
    return { verdict: 'drop', reason: 'Account or purchase notification' };
  }

  if (isAtsDomain(domain) || any(CANDIDACY, preview)) return { verdict: 'analyze' };
  return { verdict: 'triage' };
}

// ─── After the AI ─────────────────────────────────────────────────────────────

export const TRACK_THRESHOLD = 0.8;
export const REVIEW_THRESHOLD = 0.45;

const DROP_REASON: Partial<Record<EmailCategory, string>> = {
  job_alert: 'Job alert or recommendation',
  job_tool: 'Job-search tool, not an employer',
  marketing: 'Newsletter or marketing',
  other_application: 'An application, but not for a job',
  not_job: 'Not about a job application',
};

export function statusForCategory(category: EmailCategory): PipelineStatus {
  switch (category) {
    case 'interview':
    case 'assessment':
      return 'interviewing';
    case 'offer':
      return 'offer';
    case 'rejection':
      return 'rejected';
    default:
      return 'applied';
  }
}

export function decide(
  a: JobAnalysis,
  email: EmailContent,
  ctx: { knownThread?: boolean } = {}
): Decision {
  const status = statusForCategory(a.category);
  const drop = (reason: string): Decision => ({ outcome: 'drop', reason, status });
  const review = (reason: string): Decision => ({ outcome: 'review', reason, status });
  const track = (reason: string): Decision => ({ outcome: 'track', reason, status });

  const dropReason = DROP_REASON[a.category];
  if (dropReason) {
    // A category "no" the AI itself doubts, in a conversation already tracked, deserves a look.
    return ctx.knownThread && a.confidence < 0.6 ? review('Reply in a conversation you track') : drop(dropReason);
  }
  if (!a.userIsCandidate) return drop('About someone else’s hiring, not your application');
  if (a.confidence < REVIEW_THRESHOLD && !ctx.knownThread) return drop('Too little evidence of an application');

  const domain = senderDomain(email.fromAddress);
  const promo = (email.labelIds ?? []).includes('CATEGORY_PROMOTIONS');

  if (a.category === 'recruiter_outreach') {
    if (ctx.knownThread) return track('Reply in a conversation you track');
    if (email.isBulk || promo) return drop('Mass recruiter email');
    return review('A recruiter reached out, but you haven’t applied');
  }

  // The rest claims to be a real application event: verify it against the text.
  const text = [email.subject, email.snippet, email.bodyText].map((v) => cleanText(v)).join(' \n ');
  if (!quoteAppears(a.evidence, text)) return review('Couldn’t find clear proof in the email');

  if (!ctx.knownThread) {
    if (!isUsableCompanyName(a.companyName)) {
      if (!nameFromDomain(domain)) return review('Couldn’t tell which company this is from');
    } else {
      if (isPlatformName(a.companyName) && (isAtsDomain(domain) || isJobBoardDomain(domain))) {
        return review('Named a hiring platform instead of the employer');
      }
      if (!companyAppears(a.companyName, email)) return review('The company name isn’t in the email');
    }
    if (promo && !isAtsDomain(domain) && !isJobBoardDomain(domain)) return review('Looks partly promotional');
  }

  if (a.confidence < TRACK_THRESHOLD && !(ctx.knownThread && a.confidence >= 0.6)) {
    return review('Not certain enough to add automatically');
  }
  return track(a.evidence ?? '');
}

// ─── Learning from corrections ────────────────────────────────────────────────

/**
 * "Not a job" blocks the exact sender — unless that address is shared by many
 * employers or people, where blocking it would hide real applications.
 */
export function isBlockableSender(from: string | null): boolean {
  const address = extractAddress(from);
  if (!address) return false;
  return !isSharedDomain(senderDomain(from));
}
