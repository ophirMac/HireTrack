'use client';

import { useState } from 'react';
import { format } from 'date-fns';
import { updateCompanySourceLead } from '@/lib/api';
import type { Lead, LeadContact, LeadMove } from '@/lib/types';

const SOURCE_LABELS: Record<string, string> = {
  linkedin: 'LinkedIn',
  email: 'Email',
  referral: 'Referral',
  event: 'Event',
  other: 'Other',
};

function formatDate(d: string | null) {
  if (!d) return '—';
  try { return format(new Date(d), 'MMM d, yyyy'); }
  catch { return d; }
}

/** The lead this application grew out of: details, people and logged actions. */
export default function LeadOrigin({
  companyId,
  sourceLead,
  sourceLeadMoves,
  sourceLeadContacts,
  onSaved,
}: {
  companyId: number;
  sourceLead: Lead;
  sourceLeadMoves: LeadMove[];
  sourceLeadContacts: LeadContact[];
  onSaved: () => Promise<unknown>;
}) {
  const [editingLead, setEditingLead] = useState(false);
  const [leadForm, setLeadForm] = useState<Partial<Lead>>({});
  const [savingLead, setSavingLead] = useState(false);
  const [leadError, setLeadError] = useState<string | null>(null);

  function startEditLead(lead: Lead) {
    setLeadForm({
      role: lead.role ?? '',
      job_url: lead.job_url ?? '',
      contact_person: lead.contact_person ?? '',
      contact_source: lead.contact_source ?? undefined,
      date_first_contacted: lead.date_first_contacted ?? '',
      notes: lead.notes ?? '',
    });
    setLeadError(null);
    setEditingLead(true);
  }

  async function handleSaveLead() {
    setSavingLead(true);
    setLeadError(null);
    try {
      await updateCompanySourceLead(companyId, {
        role: leadForm.role || null,
        job_url: leadForm.job_url || null,
        contact_person: leadForm.contact_person || null,
        contact_source: leadForm.contact_source || null,
        date_first_contacted: leadForm.date_first_contacted || null,
        notes: leadForm.notes || null,
      });
      await onSaved();
      setEditingLead(false);
    } catch (err) {
      setLeadError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSavingLead(false);
    }
  }

  return (
        <div className="card p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <h2 className="font-semibold">Started as a lead</h2>
            </div>
            {!editingLead && (
              <button
                onClick={() => startEditLead(sourceLead)}
                className="text-xs px-3 py-1.5 rounded-lg border border-surface-border text-zinc-400 hover:text-zinc-100 hover:border-zinc-500 transition-colors"
              >
                Edit
              </button>
            )}
          </div>

          {editingLead ? (
            <div className="space-y-3">
              {leadError && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                  {leadError}
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Role</label>
                  <input
                    type="text"
                    value={leadForm.role ?? ''}
                    onChange={(e) => setLeadForm((f) => ({ ...f, role: e.target.value }))}
                    placeholder="e.g. Senior Engineer"
                    className="field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Contact person</label>
                  <input
                    type="text"
                    value={leadForm.contact_person ?? ''}
                    onChange={(e) => setLeadForm((f) => ({ ...f, contact_person: e.target.value }))}
                    placeholder="e.g. Jane Smith"
                    className="field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Job link</label>
                  <input
                    type="url"
                    value={leadForm.job_url ?? ''}
                    onChange={(e) => setLeadForm((f) => ({ ...f, job_url: e.target.value }))}
                    placeholder="https://..."
                    className="field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Source</label>
                  <select
                    value={leadForm.contact_source ?? ''}
                    onChange={(e) => setLeadForm((f) => ({ ...f, contact_source: e.target.value as Lead['contact_source'] }))}
                    className="field"
                  >
                    <option value="">— None —</option>
                    <option value="linkedin">LinkedIn</option>
                    <option value="email">Email</option>
                    <option value="referral">Referral</option>
                    <option value="event">Event</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">First contacted</label>
                  <input
                    type="date"
                    value={leadForm.date_first_contacted ?? ''}
                    onChange={(e) => setLeadForm((f) => ({ ...f, date_first_contacted: e.target.value }))}
                    className="field"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">Notes</label>
                <textarea
                  rows={3}
                  value={leadForm.notes ?? ''}
                  onChange={(e) => setLeadForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Any notes about this opportunity…"
                  className="field resize-none"
                />
              </div>
              <div className="flex gap-2 justify-end pt-1">
                <button
                  onClick={() => setEditingLead(false)}
                  className="text-xs px-3 py-1.5 rounded-lg border border-surface-border text-zinc-400 hover:text-zinc-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveLead}
                  disabled={savingLead}
                  className="text-xs px-3 py-1.5 rounded-lg bg-brand-solid text-white hover:bg-brand-hover disabled:opacity-50 transition-colors"
                >
                  {savingLead ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-xs text-zinc-500 mb-0.5">Role</p>
                <p className="text-zinc-200 font-medium">{sourceLead.role || '—'}</p>
              </div>
              <div>
                <p className="text-xs text-zinc-500 mb-0.5">Contact</p>
                <p className="text-zinc-200">{sourceLead.contact_person || '—'}</p>
              </div>
              <div>
                <p className="text-xs text-zinc-500 mb-0.5">Source</p>
                <p className="text-zinc-200">{sourceLead.contact_source ? (SOURCE_LABELS[sourceLead.contact_source] ?? sourceLead.contact_source) : '—'}</p>
              </div>
              <div>
                <p className="text-xs text-zinc-500 mb-0.5">First contacted</p>
                <p className="text-zinc-200">{formatDate(sourceLead.date_first_contacted)}</p>
              </div>
              <div className="col-span-2">
                <p className="text-xs text-zinc-500 mb-0.5">Job link</p>
                {sourceLead.job_url ? (
                  <a
                    href={sourceLead.job_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline text-xs break-all"
                  >
                    {sourceLead.job_url}
                  </a>
                ) : (
                  <p className="text-zinc-500">—</p>
                )}
              </div>
              {sourceLead.notes && (
                <div className="col-span-2 sm:col-span-3">
                  <p className="text-xs text-zinc-500 mb-0.5">Notes</p>
                  <p className="text-zinc-300 text-sm whitespace-pre-wrap">{sourceLead.notes}</p>
                </div>
              )}
            </div>
          )}

          {/* Lead Contacts */}
          {sourceLeadContacts.length > 0 && (
            <div className="mt-5 pt-4 border-t border-surface-border">
              <p className="text-sm font-semibold text-zinc-300 mb-3">People</p>
              <div className="space-y-2">
                {sourceLeadContacts.map((c) => (
                  <div key={c.id} className="flex items-start gap-3 p-3 rounded-lg bg-surface-elevated">
                    <div className="w-7 h-7 rounded-full bg-brand/15 flex items-center justify-center shrink-0">
                      <span className="text-xs font-bold text-brand">{c.name[0]?.toUpperCase()}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-zinc-200">{c.name}</span>
                        {c.role && <span className="text-xs text-zinc-500">{c.role}</span>}
                        <span className="text-xs px-1.5 py-0.5 rounded bg-zinc-700/50 text-zinc-400 capitalize">{c.status}</span>
                      </div>
                      {c.linkedin_url && (
                        <a href={c.linkedin_url} target="_blank" rel="noopener noreferrer" className="text-xs text-brand hover:underline mt-0.5 block">
                          LinkedIn ↗
                        </a>
                      )}
                      {c.notes && <p className="text-xs text-zinc-500 mt-0.5">{c.notes}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Lead Move Timeline */}
          {sourceLeadMoves.length > 0 && (
            <div className="mt-5 pt-4 border-t border-surface-border">
              <p className="text-sm font-semibold text-zinc-300 mb-3">What you did</p>
              <div className="space-y-2">
                {sourceLeadMoves.map((m) => (
                  <div key={m.id} className="flex gap-3 text-sm">
                    <div className="flex flex-col items-center">
                      <div className="w-1.5 h-1.5 rounded-full bg-zinc-500 mt-1.5 shrink-0" />
                      <div className="w-px flex-1 bg-surface-border mt-1" />
                    </div>
                    <div className="pb-3 flex-1 min-w-0">
                      <p className="text-zinc-200">{m.description}</p>
                      <div className="flex gap-3 mt-0.5 flex-wrap">
                        <span className="text-xs text-zinc-500">{formatDate(m.date)}</span>
                        {m.person_contacted && (
                          <span className="text-xs text-zinc-500">via {m.person_contacted}</span>
                        )}
                        {m.link && (
                          <a href={m.link} target="_blank" rel="noopener noreferrer" className="text-xs text-brand hover:underline">
                            Link ↗
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
  );
}
