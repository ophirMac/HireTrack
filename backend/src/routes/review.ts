import { Router, Request, Response } from 'express';
import {
  createLead,
  getEmailById,
  listBlockedSenders,
  listReviewEmails,
  blockSender,
  unblockSender,
  labelEmail,
  type Email,
} from '../db';
import { companyService, parseAnalysisJson } from '../services/company.service';
import { extractAddress, statusForCategory, type PipelineStatus } from '../services/job-signals';

const router = Router();
const STATUSES: PipelineStatus[] = ['applied', 'interviewing', 'offer', 'rejected'];

function toItem(e: Email) {
  const a = parseAnalysisJson(e.analysis_json);
  return {
    id: e.id,
    gmail_message_id: e.gmail_message_id,
    subject: e.subject,
    snippet: e.snippet,
    from_address: e.from_address,
    from_name: e.from_name,
    received_at: e.received_at,
    category: e.category,
    reason: e.user_label === 0 ? 'You marked this as not a job' : e.decision_reason,
    company_name: a?.companyName ?? null,
    role: a?.jobRole ?? null,
    evidence: a?.evidence ?? null,
    status: e.category ? statusForCategory(e.category) : 'applied',
  };
}

function findEmail(req: Request, res: Response): Email | null {
  const email = getEmailById(parseInt(req.params.id, 10));
  if (!email) res.status(404).json({ error: 'Email not found' });
  return email ?? null;
}

// GET /api/review — emails waiting for a decision, recent near misses, blocked senders
router.get('/', (_req: Request, res: Response) => {
  res.json({
    pending: listReviewEmails('pending').map(toItem),
    filtered: listReviewEmails('filtered', 60).map(toItem),
    blocked: listBlockedSenders(),
  });
});

// Registered before /:id so "blocked" isn't read as an id
router.post('/blocked', (req: Request, res: Response) => {
  const address = extractAddress(typeof req.body?.address === 'string' ? req.body.address : null);
  if (!address) {
    res.status(400).json({ error: 'Enter a full email address' });
    return;
  }
  blockSender(address);
  res.status(201).json({ address });
});

router.delete('/blocked/:address', (req: Request, res: Response) => {
  res.json({ success: unblockSender(req.params.address.toLowerCase()) });
});

// POST /api/review/:id/accept — it is an application; body may correct the details
router.post('/:id/accept', (req: Request, res: Response) => {
  const email = findEmail(req, res);
  if (!email) return;
  const { company_name, role, status } = (req.body ?? {}) as Record<string, unknown>;
  if (status !== undefined && !STATUSES.includes(status as PipelineStatus)) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }
  try {
    const company = companyService.acceptEmail(email, {
      companyName: typeof company_name === 'string' && company_name.trim() ? company_name.trim().slice(0, 80) : undefined,
      role: role === undefined ? undefined : typeof role === 'string' ? role.trim().slice(0, 120) || null : null,
      status: status as PipelineStatus | undefined,
    });
    res.json({ company });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add this email' });
  }
});

// POST /api/review/:id/reject — not an application
router.post('/:id/reject', (req: Request, res: Response) => {
  const email = findEmail(req, res);
  if (email) res.json(companyService.rejectEmail(email));
});

// POST /api/review/:id/reset — undo either decision
router.post('/:id/reset', (req: Request, res: Response) => {
  const email = findEmail(req, res);
  if (!email) return;
  companyService.resetEmail(email);
  res.json({ success: true });
});

// POST /api/review/:id/lead — recruiter outreach worth pursuing, not applied yet
router.post('/:id/lead', (req: Request, res: Response) => {
  const email = findEmail(req, res);
  if (!email) return;
  const a = parseAnalysisJson(email.analysis_json);
  const lead = createLead({
    company_name: a?.companyName ?? email.from_name ?? 'Recruiter',
    role: a?.jobRole ?? null,
    contact_person: email.from_name,
    contact_source: 'email',
    date_first_contacted: email.received_at?.slice(0, 10) ?? null,
    status: 'contacted',
    notes: email.subject ? `From email: ${email.subject}` : null,
  });
  labelEmail(email.id, false);
  res.status(201).json({ lead });
});

export default router;
