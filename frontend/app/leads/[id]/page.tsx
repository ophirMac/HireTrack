'use client';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import useSWR from 'swr';
import { format } from 'date-fns';
import {
  fetchLead,
  updateLead,
  deleteLead,
  createLeadMove,
  deleteLeadMove,
  convertLead,
  createLeadContact,
  updateLeadContact,
  deleteLeadContact,
} from '../../../lib/api';
import type { Lead, LeadStatus, LeadSource, ContactStatus } from '../../../lib/types';
import LeadStatusBadge from '../../../components/LeadStatusBadge';
import LeadForm from '../../../components/LeadForm';
import LeadMoveTimeline from '../../../components/LeadMoveTimeline';
import ContactsPanel from '../../../components/ContactsPanel';
import ConfirmDialog from '../../../components/ui/ConfirmDialog';
import { useToast } from '../../../components/ui/Toast';

const STATUS_OPTIONS: { value: LeadStatus; label: string }[] = [
  { value: 'researching',        label: 'Researching' },
  { value: 'contacted',          label: 'Contacted' },
  { value: 'waiting_response',   label: 'Waiting Response' },
  { value: 'preparing_to_apply', label: 'Preparing to Apply' },
  { value: 'applied',            label: 'Applied' },
];

const SOURCE_LABELS: Record<string, string> = {
  linkedin: 'LinkedIn', email: 'Email', referral: 'Referral', event: 'Event', other: 'Other',
};

function formatDate(d: string | null) {
  if (!d) return '—';
  try { return format(new Date(d), 'MMM d, yyyy'); }
  catch { return d; }
}

export default function LeadDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = parseInt(params.id as string, 10);

  const [editing, setEditing]       = useState(false);
  const [converting, setConverting] = useState(false);
  const [deleting, setDeleting]     = useState(false);
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);

  const { data, error, isLoading, mutate } = useSWR(
    isNaN(id) ? null : ['lead', id],
    () => fetchLead(id),
    { refreshInterval: 30000 }
  );

  const showToast = (type: 'success' | 'error', msg: string) => toast(msg, { error: type === 'error' });

  async function handleUpdate(formData: Partial<Lead>) {
    await updateLead(id, formData);
    await mutate();
    setEditing(false);
    showToast('success', 'Lead updated');
  }

  async function handleStatusChange(status: LeadStatus) {
    await updateLead(id, { status });
    await mutate();
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteLead(id);
      router.push('/leads');
    } catch {
      showToast('error', 'Failed to delete lead');
      setDeleting(false);
    }
  }

  async function handleConvert() {
    setConverting(true);
    try {
      const result = await convertLead(id);
      await mutate();
      showToast('success', `${result.company.name} added to Applications`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Conversion failed');
    } finally {
      setConverting(false);
    }
  }

  async function handleAddMove(moveData: { date: string; description: string; person_contacted?: string; link?: string }) {
    await createLeadMove(id, moveData);
    await mutate();
  }

  async function handleDeleteMove(moveId: number) {
    await deleteLeadMove(id, moveId);
    await mutate();
  }

  async function handleAddContact(contactData: { name: string; role?: string; linkedin_url?: string; notes?: string }) {
    await createLeadContact(id, contactData);
    await mutate();
  }

  async function handleUpdateContactStatus(contactId: number, status: ContactStatus) {
    await updateLeadContact(id, contactId, { status });
    await mutate();
  }

  async function handleDeleteContact(contactId: number) {
    await deleteLeadContact(id, contactId);
    await mutate();
  }

  if (isNaN(id)) {
    return <div className="p-6 text-red-400 text-sm">Invalid lead ID.</div>;
  }

  if (isLoading) {
    return (
      <div className="page max-w-4xl space-y-4">
        <div className="h-8 w-48 bg-surface-elevated rounded animate-pulse" />
        <div className="card h-40 animate-pulse" />
        <div className="card h-60 animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page max-w-4xl">
        <div className="card p-6 text-center">
          <p className="text-sm text-red-400">Failed to load lead. Is the backend running?</p>
          <Link href="/leads" className="mt-3 inline-block text-xs text-brand hover:underline">All leads</Link>
        </div>
      </div>
    );
  }

  const { lead, moves, contacts } = data;

  return (
    <div className="page max-w-4xl space-y-6">
      {/* Back link */}
      <Link href="/leads" className="inline-flex items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
        Leads
      </Link>

      {/* Header card */}
      <div className="card p-5 space-y-4">
        <div className="flex flex-wrap items-start gap-4 justify-between">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-semibold break-words">{lead.company_name}</h1>
              {lead.status === 'converted' && <LeadStatusBadge status={lead.status} />}
            </div>
            {lead.role && <p className="text-sm text-zinc-400">{lead.role}</p>}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {lead.status !== 'converted' && (
              <>
                <select
                  aria-label="Status"
                  value={lead.status}
                  onChange={(e) => handleStatusChange(e.target.value as LeadStatus)}
                  className="bg-surface border border-surface-border rounded-lg px-2.5 min-h-[36px] text-sm text-zinc-300 focus:outline-none focus:border-brand transition-colors"
                >
                  {STATUS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>

                <button
                  onClick={handleConvert}
                  disabled={converting}
                  className="btn-primary"
                >
                  {converting ? 'Moving…' : 'I applied'}
                </button>
              </>
            )}

            {lead.status === 'converted' && lead.converted_company_id && (
              <Link
                href={`/companies/${lead.converted_company_id}`}
                className="btn-primary"
              >
                Open application
              </Link>
            )}

            <button
              onClick={() => setEditing((v) => !v)}
              className="btn-quiet"
            >
              {editing ? 'Cancel' : 'Edit'}
            </button>

            <button
              onClick={() => setConfirming(true)}
              disabled={deleting}
              className="btn-danger"
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>

        {/* Edit form */}
        {editing && (
          <div className="border-t border-surface-border pt-4">
            <LeadForm
              initial={lead}
              onSubmit={handleUpdate}
              onCancel={() => setEditing(false)}
              submitLabel="Save changes"
            />
          </div>
        )}

        {/* Meta grid */}
        {!editing && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-surface-border pt-4">
            <div>
              <p className="text-xs text-zinc-500 mb-1">Contact person</p>
              <p className="text-sm text-zinc-200">{lead.contact_person || '—'}</p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">Source</p>
              <p className="text-sm text-zinc-200">
                {lead.contact_source ? SOURCE_LABELS[lead.contact_source] ?? lead.contact_source : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">First contacted</p>
              <p className="text-sm text-zinc-200">{formatDate(lead.date_first_contacted)}</p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">Actions logged</p>
              <p className="text-sm text-zinc-200">{moves.length}</p>
            </div>
          </div>
        )}

        {/* Job URL */}
        {!editing && lead.job_url && (
          <div className="border-t border-surface-border pt-4">
            <p className="text-xs text-zinc-500 mb-1">Job Listing</p>
            <a
              href={lead.job_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-brand hover:text-brand-hover transition-colors inline-flex items-center gap-1.5"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
              Open job listing
            </a>
          </div>
        )}

        {/* Notes */}
        {!editing && lead.notes && (
          <div className="border-t border-surface-border pt-4">
            <p className="text-xs text-zinc-500 mb-1">Notes</p>
            <p className="text-sm text-zinc-300 whitespace-pre-wrap">{lead.notes}</p>
          </div>
        )}
      </div>

      {/* Contacts */}
      <div className="card p-5">
        <ContactsPanel
          contacts={contacts ?? []}
          onAdd={handleAddContact}
          onUpdateStatus={handleUpdateContactStatus}
          onDelete={handleDeleteContact}
        />
      </div>

      {/* Move Timeline */}
      <div className="card p-5">
        <LeadMoveTimeline
          moves={moves}
          onAdd={handleAddMove}
          onDelete={handleDeleteMove}
        />
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Delete ${lead.company_name}?`}
          body="Its contacts and action history go too. This can’t be undone."
          confirmLabel="Delete lead"
          onClose={() => setConfirming(false)}
          onConfirm={handleDelete}
        />
      )}
    </div>
  );
}
