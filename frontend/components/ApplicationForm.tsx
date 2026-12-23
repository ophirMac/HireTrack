'use client';

import { useState } from 'react';
import type { ApplicationStatus, Company } from '@/lib/types';
import StageControl from './ui/StageControl';
import { errorText } from './ui/Toast';

type Fields = Pick<Company, 'name' | 'domain' | 'role' | 'notes' | 'job_url'>;

export default function ApplicationForm({
  initial,
  submitLabel,
  withStage,
  onSubmit,
}: {
  initial?: Partial<Fields>;
  submitLabel: string;
  /** Also ask for stage and date, for applications without emails */
  withStage?: boolean;
  onSubmit: (d: Fields & { status?: ApplicationStatus; applied_at?: string }) => Promise<void>;
}) {
  const [f, setF] = useState({
    name: initial?.name ?? '',
    role: initial?.role ?? '',
    domain: initial?.domain ?? '',
    job_url: initial?.job_url ?? '',
    notes: initial?.notes ?? '',
  });
  const [status, setStatus] = useState<ApplicationStatus>('applied');
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const input = (key: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block">
      <span className="label">{label}</span>
      <input dir="auto" className="field" value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} {...props} />
    </label>
  );

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
          await onSubmit({
            name: f.name.trim(),
            role: f.role.trim() || null,
            domain: f.domain.trim() || null,
            job_url: f.job_url.trim() || null,
            notes: f.notes.trim() || null,
            ...(withStage && { status, applied_at: date }),
          });
        } catch (err) {
          setError(errorText(err));
          setSaving(false);
        }
      }}
    >
      {input('name', 'Company', { required: true, autoFocus: withStage })}
      {input('role', 'Role')}
      {withStage && (
        <>
          <div>
            <span className="label">Stage</span>
            <StageControl value={status} onChange={setStatus} />
          </div>
          <label className="block">
            <span className="label">Applied on</span>
            <input type="date" className="field" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </>
      )}
      {input('job_url', 'Job link', { type: 'url', placeholder: 'https://' })}
      {input('domain', 'Company website', { placeholder: 'acme.com' })}
      <label className="block">
        <span className="label">Notes</span>
        <textarea dir="auto" rows={4} className="field" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      </label>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <button className="btn-primary w-full" disabled={saving}>{saving ? 'Saving…' : submitLabel}</button>
    </form>
  );
}
