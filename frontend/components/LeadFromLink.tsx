'use client';

import { useState } from 'react';
import { createLead, extractJobUrl } from '@/lib/api';
import type { Lead, LeadSource } from '@/lib/types';
import { errorText } from './ui/Toast';

function sourceFor(url: string): LeadSource {
  try {
    return new URL(url).hostname.endsWith('linkedin.com') ? 'linkedin' : 'other';
  } catch {
    return 'other';
  }
}

/** Paste a job link, check what was read from it, save. */
export default function LeadFromLink({ onSaved }: { onSaved: (lead: Lead) => void }) {
  const [url, setUrl] = useState('');
  const [company, setCompany] = useState('');
  const [role, setRole] = useState('');
  const [step, setStep] = useState<'link' | 'reading' | 'details' | 'saving'>('link');
  const [message, setMessage] = useState<string | null>(null);

  const read = async () => {
    setStep('reading');
    setMessage(null);
    try {
      const r = await extractJobUrl(url.trim());
      setCompany(r.company_name);
      setRole(r.role);
      if (r.warning) setMessage('Couldn’t read the page fully. Check the details below.');
    } catch (err) {
      setMessage(errorText(err));
    }
    setStep('details');
  };

  const save = async () => {
    setStep('saving');
    try {
      const { lead } = await createLead({
        company_name: company.trim(),
        role: role.trim() || null,
        job_url: url.trim(),
        status: 'researching',
        contact_source: sourceFor(url),
      });
      onSaved(lead);
    } catch (err) {
      setMessage(errorText(err));
      setStep('details');
    }
  };

  const detailed = step === 'details' || step === 'saving';
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (detailed) save();
        else read();
      }}
    >
      <label className="block">
        <span className="label">Job link</span>
        <input type="url" required autoFocus className="field" placeholder="https://www.linkedin.com/jobs/view/…" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      {message && <p role="status" className="text-sm text-stage-interviewing">{message}</p>}
      {detailed && (
        <>
          <label className="block">
            <span className="label">Company</span>
            <input dir="auto" required className="field" value={company} onChange={(e) => setCompany(e.target.value)} />
          </label>
          <label className="block">
            <span className="label">Role</span>
            <input dir="auto" className="field" value={role} onChange={(e) => setRole(e.target.value)} />
          </label>
        </>
      )}
      <button className="btn-primary w-full" disabled={step === 'reading' || step === 'saving'}>
        {step === 'reading' ? 'Reading the page…' : step === 'saving' ? 'Saving…' : detailed ? 'Save lead' : 'Read job page'}
      </button>
    </form>
  );
}
