/**
 * CompanyService
 *
 * Attaches a verified job email to the right employer, and applies the user's
 * corrections.
 *
 * Matching order:
 *  1. Same Gmail thread as an email already tracked
 *  2. Company name (exact after normalisation, never a substring)
 *  3. The employer's own domain. Hiring platforms, job boards and freemail are
 *     never used: they would merge unrelated employers into one.
 */

import {
  Company,
  Email,
  blockSender,
  clearSharedCompanyDomains,
  convertLead,
  createCompany,
  createJobInteraction,
  createLeadMove,
  deleteCompany,
  deleteInteractionByEmail,
  dismissCompany,
  dismissIfEmpty,
  findCompanyByDomain,
  findCompanyByName,
  findCompanyByThread,
  findLeadByCompanyName,
  getCompanyById,
  getDb,
  getInteractionByEmail,
  getInteractionsByCompany,
  labelEmail,
  recomputeCompany,
  restoreCompany,
  transaction,
  unblockCompanySenders,
  unblockSender,
} from '../db';
import {
  TRACKED_CATEGORIES,
  extractAddress,
  isBlockableSender,
  isSharedDomain,
  isUsableCompanyName,
  nameFromDomain,
  normalizeCompanyName,
  registrableDomain,
  senderDomain,
  statusForCategory,
  type EmailCategory,
  type JobAnalysis,
  type PipelineStatus,
} from './job-signals';
import { logger } from '../utils/logger';

export function parseAnalysisJson(raw: string | null): JobAnalysis | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as JobAnalysis;
  } catch {
    return null;
  }
}

const resembles = (name: string, domain: string | null): boolean => {
  const label = normalizeCompanyName(domain?.split('.')[0] ?? '');
  const n = normalizeCompanyName(name);
  if (!label || !n) return false;
  return label === n || (Math.min(label.length, n.length) >= 3 && (label.startsWith(n) || n.startsWith(label)));
};

export class CompanyService {
  /** Finds the employer this email belongs to, dismissed ones included. */
  match(analysis: Pick<JobAnalysis, 'companyName' | 'companyDomain'>, email: Email): Company | undefined {
    const byThread = findCompanyByThread(email.thread_id, email.id);
    if (byThread) return byThread;

    const name = isUsableCompanyName(analysis.companyName) ? analysis.companyName : null;
    if (name) {
      const byName = findCompanyByName(name);
      if (byName) return byName;
    }

    for (const domain of [analysis.companyDomain, senderDomain(email.from_address)]) {
      if (!domain) continue;
      // An agency's domain matches its own record, not the client it writes about.
      if (name && !resembles(name, registrableDomain(domain))) continue;
      const byDomain = findCompanyByDomain(domain);
      if (byDomain) return byDomain;
    }
    return undefined;
  }

  /** Adds a job email to the tracker, creating the company if needed. */
  record(
    email: Email,
    analysis: Pick<JobAnalysis, 'companyName' | 'companyDomain' | 'jobRole' | 'category' | 'confidence'>,
    opts: { companyId?: number; status?: PipelineStatus; exactName?: boolean } = {}
  ): Company {
    const at = email.received_at ?? new Date().toISOString();
    const status = opts.status ?? statusForCategory(analysis.category);
    let company = opts.companyId
      ? getCompanyById(opts.companyId)
      : opts.exactName && analysis.companyName
        ? findCompanyByName(analysis.companyName)
        : this.match(analysis, email);
    if (!company) company = this.create(analysis, email, status, at);
    else if (company.dismissed_at) restoreCompany(company.id);

    const previous = getInteractionByEmail(email.id);
    createJobInteraction({
      company_id: company.id,
      email_id: email.id,
      role: analysis.jobRole,
      status,
      category: analysis.category,
      extracted_confidence: analysis.confidence,
    });
    recomputeCompany(company.id);
    if (previous && previous.company_id !== company.id && !dismissIfEmpty(previous.company_id)) {
      recomputeCompany(previous.company_id);
    }
    return getCompanyById(company.id)!;
  }

  private create(
    analysis: Pick<JobAnalysis, 'companyName' | 'companyDomain'>,
    email: Email,
    status: PipelineStatus,
    at: string
  ): Company {
    const sender = senderDomain(email.from_address);
    const name = (isUsableCompanyName(analysis.companyName) ? analysis.companyName : null) ?? nameFromDomain(sender);
    if (!name) throw new Error('Enter the company name to add this email');

    const company = createCompany({
      name,
      domain: this.employerDomain(name, analysis.companyDomain, sender, email.body_text),
      current_status: status,
      first_interaction_at: at,
      last_interaction_at: at,
    });
    logger.info(`Created company: ${name}`, { id: company.id, domain: company.domain });

    // A lead for the same employer has now become a real application. Keep it
    // (notes, contacts, history) linked to the company.
    const lead = findLeadByCompanyName(name);
    if (lead) {
      convertLead(lead.id, company.id);
      createLeadMove({
        lead_id: lead.id,
        date: at.slice(0, 10),
        description: 'Application detected in Gmail. Lead linked automatically.',
      });
    }
    return company;
  }

  /** The employer's website domain, only when something in the email supports it. */
  private employerDomain(name: string, claimed: string | null, sender: string | null, body: string | null): string | null {
    const mentioned = (body?.toLowerCase().match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/g) ?? [])
      .slice(0, 200)
      .map((h) => registrableDomain(h))
      .find((d) => d && normalizeCompanyName(d.split('.')[0]) === normalizeCompanyName(name));
    for (const d of [sender && resembles(name, sender) ? sender : null, claimed, mentioned ?? null]) {
      const reg = registrableDomain(d ?? null);
      if (reg && (!isSharedDomain(reg) || resembles(name, reg)) && !findCompanyByDomain(reg)) return reg;
    }
    return null;
  }

  // ─── User corrections ──────────────────────────────────────────────────────

  /** "Yes, this is my application." */
  acceptEmail(
    email: Email,
    edits: { companyName?: string; role?: string | null; status?: PipelineStatus }
  ): Company {
    const analysis = parseAnalysisJson(email.analysis_json);
    const tracked = analysis && ([...TRACKED_CATEGORIES, 'recruiter_outreach'] as string[]).includes(analysis.category);
    const category: EmailCategory = tracked ? analysis.category : 'application_update';
    const renamed = edits.companyName !== undefined && edits.companyName !== analysis?.companyName;
    return transaction(() => {
      const address = extractAddress(email.from_address);
      if (address) unblockSender(address);
      const company = this.record(
        email,
        {
          companyName: edits.companyName ?? analysis?.companyName ?? null,
          companyDomain: renamed ? null : analysis?.companyDomain ?? null,
          jobRole: edits.role !== undefined ? edits.role : analysis?.jobRole ?? null,
          category,
          confidence: analysis?.confidence ?? 1,
        },
        // A name the user typed beats whatever the thread or sender suggests.
        { status: edits.status, exactName: edits.companyName !== undefined }
      );
      labelEmail(email.id, true);
      return company;
    });
  }

  /** "Not my application." Removes the email and, when safe, blocks its sender. */
  rejectEmail(email: Email): { blocked: string | null } {
    return transaction(() => {
      const interaction = getInteractionByEmail(email.id);
      deleteInteractionByEmail(email.id);
      labelEmail(email.id, false);
      if (interaction && !dismissIfEmpty(interaction.company_id)) recomputeCompany(interaction.company_id);
      return { blocked: this.blockIfSafe(email.from_address, null) };
    });
  }

  /** Puts an email back in the review queue and undoes any block it caused. */
  resetEmail(email: Email): void {
    transaction(() => {
      const interaction = getInteractionByEmail(email.id);
      deleteInteractionByEmail(email.id);
      const address = extractAddress(email.from_address);
      if (address) unblockSender(address);
      labelEmail(email.id, null);
      if (!interaction) return;
      // An undo should leave no trace: drop a company that existed only for this email
      if (dismissIfEmpty(interaction.company_id)) deleteCompany(interaction.company_id);
      else recomputeCompany(interaction.company_id);
    });
  }

  /** Removes a company; optionally teaches the detector it was never an application. */
  dismiss(companyId: number, notAJob: boolean): { blocked: string[] } {
    return transaction(() => {
      dismissCompany(companyId, 'user');
      const blocked = new Set<string>();
      if (notAJob) {
        for (const i of getInteractionsByCompany(companyId)) {
          labelEmail(i.email_id, false);
          const address = this.blockIfSafe(i.from_address, companyId);
          if (address) blocked.add(address);
        }
      }
      return { blocked: [...blocked] };
    });
  }

  restore(companyId: number): void {
    transaction(() => {
      restoreCompany(companyId);
      unblockCompanySenders(companyId);
      for (const i of getInteractionsByCompany(companyId)) labelEmail(i.email_id, true);
      recomputeCompany(companyId);
    });
  }

  /** Never blocks an address that also sends mail for applications you kept. */
  private blockIfSafe(from: string | null, companyId: number | null): string | null {
    const address = extractAddress(from);
    if (!address || !isBlockableSender(from)) return null;
    const inUse = getDb()
      .prepare(
        `SELECT 1 FROM job_interactions ji
           JOIN emails e ON e.id = ji.email_id
           JOIN companies c ON c.id = ji.company_id
          WHERE lower(e.from_address) = ? AND c.dismissed_at IS NULL LIMIT 1`
      )
      .get(address);
    if (inUse) return null;
    blockSender(address, companyId);
    return address;
  }

  /** One-off repair of data written by older versions. */
  repairLegacyData(): void {
    const cleared = clearSharedCompanyDomains();
    if (cleared) logger.info(`Cleared hiring-platform domains from ${cleared} companies`);
  }
}

export const companyService = new CompanyService();
