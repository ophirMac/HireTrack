import type { ApplicationStatus, EmailCategory } from './types';

export const STAGES: ApplicationStatus[] = ['applied', 'interviewing', 'offer', 'rejected'];

export const STAGE: Record<ApplicationStatus, { label: string; color: string; chip: string }> = {
  applied: { label: 'Applied', color: '#8aa6dc', chip: 'bg-stage-applied/15 text-stage-applied' },
  interviewing: { label: 'Interviewing', color: '#f0b74e', chip: 'bg-stage-interviewing/15 text-stage-interviewing' },
  offer: { label: 'Offer', color: '#56cf9a', chip: 'bg-stage-offer/15 text-stage-offer' },
  rejected: { label: 'Closed', color: '#c47480', chip: 'bg-stage-rejected/15 text-stage-rejected' },
};

const CATEGORY_LABEL: Record<EmailCategory, string> = {
  application_received: 'Application received',
  application_update: 'Update',
  assessment: 'Assessment',
  interview: 'Interview',
  offer: 'Offer',
  rejection: 'Rejection',
  recruiter_outreach: 'Recruiter message',
  job_alert: 'Job alert',
  job_tool: 'Job-search tool',
  marketing: 'Marketing',
  other_application: 'Other application',
  not_job: 'Unrelated',
};

/** Emails tracked before categories existed only have a stage. */
export const eventLabel = (category: EmailCategory | null, status: ApplicationStatus): string =>
  category ? CATEGORY_LABEL[category] : status === 'rejected' ? 'Rejection' : STAGE[status].label;

export const DAY = 86_400_000;
export const daysSince = (iso: string | null): number | null =>
  iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY)) : null;

/** Silence after which following up makes sense. */
export const QUIET_DAYS = 14;

export const isQuiet = (c: { current_status: ApplicationStatus; last_interaction_at: string | null }): boolean =>
  (c.current_status === 'applied' || c.current_status === 'interviewing') && (daysSince(c.last_interaction_at) ?? 0) >= QUIET_DAYS;

export const agoShort = (iso: string | null): string => {
  const d = daysSince(iso);
  if (d === null) return '';
  if (d === 0) return 'today';
  if (d === 1) return 'yesterday';
  return d < 60 ? `${d}d ago` : `${Math.round(d / 30)}mo ago`;
};

export const gmailUrl = (messageId: string): string => `https://mail.google.com/mail/#all/${messageId}`;
