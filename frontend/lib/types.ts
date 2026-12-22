// ─── Domain Types — mirrors backend DB types ──────────────────────────────────

export type ApplicationStatus = 'applied' | 'interviewing' | 'offer' | 'rejected';

export type EmailCategory =
  | 'application_received'
  | 'application_update'
  | 'assessment'
  | 'interview'
  | 'offer'
  | 'rejection'
  | 'recruiter_outreach'
  | 'job_alert'
  | 'job_tool'
  | 'marketing'
  | 'other_application'
  | 'not_job';

export interface CompanyEvent {
  at: string;
  status: ApplicationStatus;
  category: EmailCategory | null;
}

export interface Company {
  id: number;
  name: string;
  domain: string | null;
  logo_url: string | null;
  current_status: ApplicationStatus;
  first_interaction_at: string | null;
  last_interaction_at: string | null;
  created_at: string;
  updated_at: string;
  role: string | null;
  notes: string | null;
  job_url: string | null;
  dismissed_at: string | null;
  dismissed_by: 'user' | 'auto' | null;
}

export interface CompanyListItem extends Company {
  interaction_count: number;
  latest_subject: string | null;
  latest_category: EmailCategory | null;
  events: CompanyEvent[];
}

export interface JobInteraction {
  id: number;
  company_id: number;
  email_id: number;
  role: string | null;
  status: ApplicationStatus;
  category: EmailCategory | null;
  created_at: string;
  // joined from emails
  subject: string | null;
  snippet: string | null;
  from_address: string | null;
  from_name: string | null;
  received_at: string | null;
  gmail_message_id: string;
  decision_reason: string | null;
}

export interface ReviewItem {
  id: number;
  gmail_message_id: string;
  subject: string | null;
  snippet: string | null;
  from_address: string | null;
  from_name: string | null;
  received_at: string | null;
  category: EmailCategory | null;
  reason: string | null;
  company_name: string | null;
  role: string | null;
  evidence: string | null;
  status: ApplicationStatus;
}

export interface ReviewResponse {
  pending: ReviewItem[];
  filtered: ReviewItem[];
  blocked: Array<{ address: string; company_id: number | null; created_at: string }>;
}

export interface ScanRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'failed';
  emails_scanned: number;
  job_emails_detected: number;
  scan_type: 'historical' | 'incremental' | 'recheck';
  error_message: string | null;
  created_at: string;
}

export interface SyncState {
  id: number;
  last_scanned_after: string | null;
  history_scan_completed: number;
  last_page_token: string | null;
  total_estimated_emails: number;
  total_processed_emails: number;
  updated_at: string;
}

export interface ScanStatus {
  syncState: SyncState;
  activeRun: ScanRun | null;
  progressPercent: number | null;
  isRunning: boolean;
  recentRuns: ScanRun[];
  pendingReviews: number;
  gmailConnected: boolean;
  aiConfigured: boolean;
}

// ─── API Response types ───────────────────────────────────────────────────────

export interface CompaniesResponse {
  companies: CompanyListItem[];
}

export interface CompanyDetailResponse {
  company: Company;
  interactions: JobInteraction[];
  contacts: CompanyContact[];
  source_lead: Lead | null;
  source_lead_moves: LeadMove[];
  source_lead_contacts: LeadContact[];
}

// ─── Company Contacts ─────────────────────────────────────────────────────────

export interface CompanyContact {
  id: number;
  company_id: number;
  name: string;
  role: string | null;
  linkedin_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExtractLinkedInResponse {
  name: string;
  role: string;
  bio: string;
  warning?: string;
}

// ─── Leads ────────────────────────────────────────────────────────────────────

export type LeadStatus =
  | 'researching'
  | 'contacted'
  | 'waiting_response'
  | 'preparing_to_apply'
  | 'applied'
  | 'converted';

export type LeadSource = 'linkedin' | 'email' | 'referral' | 'event' | 'other';

export interface Lead {
  id: number;
  company_name: string;
  role: string | null;
  job_url: string | null;
  contact_person: string | null;
  contact_source: LeadSource | null;
  date_first_contacted: string | null;
  status: LeadStatus;
  notes: string | null;
  converted_company_id: number | null;
  created_at: string;
  updated_at: string;
  move_count: number;
}

export interface LeadMove {
  id: number;
  lead_id: number;
  date: string;
  description: string;
  person_contacted: string | null;
  link: string | null;
  created_at: string;
}

export type ContactStatus = 'identified' | 'connected' | 'messaged' | 'replied' | 'referred';

export interface LeadContact {
  id: number;
  lead_id: number;
  name: string;
  role: string | null;
  linkedin_url: string | null;
  status: ContactStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadsResponse {
  leads: Lead[];
}

export interface LeadDetailResponse {
  lead: Lead;
  moves: LeadMove[];
  contacts: LeadContact[];
}

export interface ConvertLeadResponse {
  lead: Lead;
  company: Company;
}

export interface ExtractUrlResponse {
  company_name: string;
  role: string;
  warning?: string;
}
