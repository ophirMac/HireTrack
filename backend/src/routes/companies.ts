import { Router, Request, Response } from 'express';
import axios from 'axios';
import {
  listCompanies,
  getCompanyById,
  getInteractionsByCompany,
  deleteCompany,
  updateCompanyStatusManual,
  listCompanyContacts,
  createCompanyContact,
  updateCompanyContact,
  deleteCompanyContact,
  getCompanyContactById,
  getLeadByConvertedCompanyId,
  listLeadMoves,
  listLeadContacts,
  updateLead,
  createCompany,
  findCompanyByName,
  updateCompany,
  mergeCompanies,
  recomputeCompany,
} from '../db';
import { logger } from '../utils/logger';
import { companyService } from '../services/company.service';
import { logoService } from '../services/logo.service';
import { isUsableCompanyName, registrableDomain } from '../services/job-signals';
import { openAIService } from '../services/openai.service';

const router = Router();
const ALLOWED_STATUSES = [
  'applied',
  'interviewing',
  'offer',
  'rejected',
] as const;

// GET /api/companies — list all companies with interaction count
router.get('/', (req: Request, res: Response) => {
  res.json({ companies: listCompanies({ dismissed: req.query.dismissed === '1' }) });
});

type Editable = Partial<Record<'name' | 'domain' | 'role' | 'notes' | 'job_url', string | null>>;

/** Validates the text fields a user can edit. Throws with a readable message. */
function parseEditable(body: Record<string, unknown>): Editable {
  const out: Editable = {};
  const limits = { name: 80, domain: 200, role: 120, notes: 5000, job_url: 1000 } as const;
  for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
    if (!(key in body)) continue;
    const v = body[key];
    if (v !== null && typeof v !== 'string') throw new Error(`${key} must be text`);
    out[key] = v?.trim().slice(0, limits[key]) || null;
  }
  if ('name' in out && !isUsableCompanyName(out.name ?? null)) throw new Error('Enter a company name');
  if (out.domain) {
    const domain = registrableDomain(out.domain);
    if (!domain) throw new Error('Enter a website like acme.com');
    out.domain = domain;
  }
  if (out.job_url && !/^https?:\/\//i.test(out.job_url)) throw new Error('The job link must start with http:// or https://');
  return out;
}

const badRequest = (res: Response, err: unknown): void => {
  const message = err instanceof Error ? err.message : 'Invalid input';
  if (/UNIQUE constraint/.test(message)) res.status(409).json({ error: 'Another company already uses that website. Merge them instead.' });
  else res.status(400).json({ error: message });
};

// POST /api/companies — add an application by hand
router.post('/', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fields = parseEditable({ name: null, ...body });
    const status = body.status ?? 'applied';
    if (!ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])) throw new Error('Invalid status');
    const date = typeof body.applied_at === 'string' ? new Date(body.applied_at) : new Date();
    if (Number.isNaN(date.getTime())) throw new Error('Invalid date');

    const existing = findCompanyByName(fields.name!);
    if (existing && !existing.dismissed_at) {
      res.status(409).json({ error: `${existing.name} is already in your list`, company_id: existing.id });
      return;
    }
    const company = createCompany({
      name: fields.name!,
      domain: fields.domain,
      role: fields.role,
      notes: fields.notes,
      job_url: fields.job_url,
      first_interaction_at: date.toISOString(),
      last_interaction_at: date.toISOString(),
    });
    updateCompanyStatusManual(company.id, status as string);
    if (company.domain) void logoService.resolveForCompany(company.id, company.domain);
    res.status(201).json({ company: getCompanyById(company.id) });
  } catch (err) {
    badRequest(res, err);
  }
});

// PATCH /api/companies/:id — edit details
router.patch('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const company = Number.isNaN(id) ? undefined : getCompanyById(id);
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  try {
    const fields = parseEditable((req.body ?? {}) as Record<string, unknown>);
    const domainChanged = fields.domain !== undefined && fields.domain !== company.domain;
    const updated = updateCompany(id, {
      ...(fields as Parameters<typeof updateCompany>[1]),
      ...(domainChanged && { logo_url: null }),
    });
    if (domainChanged && fields.domain) void logoService.resolveForCompany(id, fields.domain);
    res.json({ company: updated });
  } catch (err) {
    badRequest(res, err);
  }
});

// POST /api/companies/:id/dismiss — remove from the tracker (restorable)
// body: { not_a_job: boolean } — true also teaches the detector
router.post('/:id/dismiss', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id) || !getCompanyById(id)) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  res.json(companyService.dismiss(id, req.body?.not_a_job === true));
});

// POST /api/companies/:id/restore
router.post('/:id/restore', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id) || !getCompanyById(id)) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  companyService.restore(id);
  res.json({ company: getCompanyById(id) });
});

// POST /api/companies/:id/merge — move everything into another company
router.post('/:id/merge', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const into = Number(req.body?.into);
  if (!Number.isInteger(into) || into === id || !getCompanyById(id) || !getCompanyById(into)) {
    res.status(400).json({ error: 'Choose another company to merge into' });
    return;
  }
  mergeCompanies(id, into);
  recomputeCompany(into);
  res.json({ company: getCompanyById(into) });
});

// GET /api/companies/:id — company detail with full interaction timeline + contacts + source lead
router.get('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid company id' });
    return;
  }

  const company = getCompanyById(id);
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  const interactions = getInteractionsByCompany(id);
  const contacts = listCompanyContacts(id);

  const sourceLead = getLeadByConvertedCompanyId(id);
  const sourceLeadMoves = sourceLead ? listLeadMoves(sourceLead.id) : [];
  const sourceLeadContacts = sourceLead ? listLeadContacts(sourceLead.id) : [];

  res.json({ company, interactions, contacts, source_lead: sourceLead ?? null, source_lead_moves: sourceLeadMoves, source_lead_contacts: sourceLeadContacts });
});

// PATCH /api/companies/:id/status — manually update company current_status
router.patch('/:id/status', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid company id' });
    return;
  }

  const status = req.body?.status as string | undefined;
  if (!status || !ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }

  const company = getCompanyById(id);
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  updateCompanyStatusManual(id, status);
  const updated = getCompanyById(id);
  res.json({ company: updated });
});

// PATCH /api/companies/:id/lead — update the source lead for a converted company
router.patch('/:id/lead', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid company id' });
    return;
  }

  const company = getCompanyById(id);
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  const lead = getLeadByConvertedCompanyId(id);
  if (!lead) {
    res.status(404).json({ error: 'No source lead found for this company' });
    return;
  }

  const { role, job_url, contact_person, contact_source, notes, date_first_contacted } = req.body ?? {};

  const updated = updateLead(lead.id, {
    ...(role !== undefined && { role: role ?? null }),
    ...(job_url !== undefined && { job_url: job_url ?? null }),
    ...(contact_person !== undefined && { contact_person: contact_person ?? null }),
    ...(contact_source !== undefined && { contact_source: contact_source ?? null }),
    ...(notes !== undefined && { notes: notes ?? null }),
    ...(date_first_contacted !== undefined && { date_first_contacted: date_first_contacted ?? null }),
  });

  res.json({ lead: updated });
});

// DELETE /api/companies/:id — permanently remove a company and its related data
router.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid company id' });
    return;
  }

  const deleted = deleteCompany(id);
  if (!deleted) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  res.json({ success: true });
});

// ─── Company Contacts ─────────────────────────────────────────────────────────

// POST /api/companies/extract-linkedin — extract name + role from a LinkedIn profile URL
router.post('/extract-linkedin', async (req: Request, res: Response) => {
  const { url } = req.body ?? {};

  if (!url || typeof url !== 'string') {
    res.status(400).json({ error: 'url is required' });
    return;
  }

  // Validate LinkedIn URL
  if (!/linkedin\.com\/in\//i.test(url)) {
    res.status(400).json({ error: 'URL must be a LinkedIn profile URL (linkedin.com/in/...)' });
    return;
  }

  let html: string | null = null;
  try {
    const response = await axios.get(url, {
      timeout: 8000,
      maxRedirects: 3,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      responseType: 'text',
    });
    const rawHtml = typeof response.data === 'string' ? response.data : '';
    // Keep html even from authwall pages — og:title meta tags are still present
    html = rawHtml.length >= 500 ? rawHtml : null;
  } catch (err) {
    logger.warn('Failed to fetch LinkedIn URL', { url, error: err instanceof Error ? err.message : err });
  }

  try {
    const result = await openAIService.extractFromLinkedIn(url, html);
    res.json(result);
  } catch (err) {
    logger.error('LinkedIn extraction error', { url, error: err instanceof Error ? err.message : err });
    res.status(500).json({ error: 'Failed to extract LinkedIn profile information' });
  }
});

// GET /api/companies/:id/contacts
router.get('/:id/contacts', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid company id' }); return; }

  const company = getCompanyById(id);
  if (!company) { res.status(404).json({ error: 'Company not found' }); return; }

  res.json({ contacts: listCompanyContacts(id) });
});

// POST /api/companies/:id/contacts
router.post('/:id/contacts', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid company id' }); return; }

  const company = getCompanyById(id);
  if (!company) { res.status(404).json({ error: 'Company not found' }); return; }

  const { name, role, linkedin_url, notes } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'name is required' });
    return;
  }

  const contact = createCompanyContact({
    company_id: id,
    name: name.trim(),
    role: role ?? null,
    linkedin_url: linkedin_url ?? null,
    notes: notes ?? null,
  });

  res.status(201).json({ contact });
});

// PATCH /api/companies/:id/contacts/:contactId
router.patch('/:id/contacts/:contactId', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const contactId = parseInt(req.params.contactId, 10);
  if (isNaN(id) || isNaN(contactId)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }

  const contact = getCompanyContactById(contactId);
  if (!contact || contact.company_id !== id) {
    res.status(404).json({ error: 'Contact not found' });
    return;
  }

  const { name, role, linkedin_url, notes } = req.body ?? {};
  const updated = updateCompanyContact(contactId, {
    ...(name !== undefined && { name: String(name).trim() }),
    ...(role !== undefined && { role }),
    ...(linkedin_url !== undefined && { linkedin_url }),
    ...(notes !== undefined && { notes }),
  });

  res.json({ contact: updated });
});

// DELETE /api/companies/:id/contacts/:contactId
router.delete('/:id/contacts/:contactId', (req: Request, res: Response) => {
  const id = parseInt(req.params.id, 10);
  const contactId = parseInt(req.params.contactId, 10);
  if (isNaN(id) || isNaN(contactId)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }

  const contact = getCompanyContactById(contactId);
  if (!contact || contact.company_id !== id) {
    res.status(404).json({ error: 'Contact not found' });
    return;
  }

  deleteCompanyContact(contactId);
  res.json({ success: true });
});

export default router;
