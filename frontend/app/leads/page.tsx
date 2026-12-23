'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import clsx from 'clsx';
import { convertLead, createLead, deleteLead, fetchLeads, updateLead } from '@/lib/api';
import { agoShort } from '@/lib/stages';
import type { Lead, LeadStatus } from '@/lib/types';
import LeadForm from '@/components/LeadForm';
import LeadFromLink from '@/components/LeadFromLink';
import LeadStatusBadge from '@/components/LeadStatusBadge';
import Sheet from '@/components/subscriptions/Sheet';
import CompanyLogo from '@/components/ui/CompanyLogo';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import Menu from '@/components/ui/Menu';
import { errorText, useToast } from '@/components/ui/Toast';

const STATUSES: Array<[LeadStatus, string]> = [
  ['researching', 'Researching'],
  ['contacted', 'Contacted'],
  ['waiting_response', 'Waiting response'],
  ['preparing_to_apply', 'Preparing to apply'],
  ['applied', 'Applied'],
];
type Filter = 'active' | LeadStatus;

export default function LeadsPage() {
  const toast = useToast();
  const router = useRouter();
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR('leads', () => fetchLeads(), { refreshInterval: 30_000 });
  const [filter, setFilter] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const [sheet, setSheet] = useState<'link' | 'manual' | null>(null);
  const [deleting, setDeleting] = useState<Lead | null>(null);

  const all = data?.leads ?? [];
  const inFilter = (l: Lead, f: Filter) => (f === 'active' ? l.status !== 'converted' : l.status === f);
  const q = search.trim().toLowerCase();
  const leads = all.filter((l) => (q ? [l.company_name, l.role, l.contact_person].some((v) => v?.toLowerCase().includes(q)) : inFilter(l, filter)));

  const act = async (fn: () => Promise<string>) => {
    try {
      const message = await fn();
      await mutate();
      toast(message);
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };
  const convert = (l: Lead) =>
    act(async () => {
      const { company } = await convertLead(l.id);
      mutateGlobal('companies');
      return `${company.name} added to Applications`;
    });

  return (
    <div className="page max-w-5xl">
      <header className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-[1.65rem] sm:text-4xl font-semibold">Leads</h1>
          <p className="mt-1.5 text-sm sm:text-base text-zinc-400">Jobs you’re considering but haven’t applied to yet.</p>
        </div>
        <div className="flex gap-2 sm:mt-1">
          <button className="btn-quiet" onClick={() => setSheet('manual')}><Icon name="plus" /> Add by hand</button>
          <button className="btn-primary" onClick={() => setSheet('link')}><Icon name="link" /> Add from link</button>
        </div>
      </header>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
        <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex gap-1 overflow-x-auto no-scrollbar" role="group" aria-label="Filter">
          {([['active', 'Active'], ...STATUSES.filter(([s]) => all.some((l) => l.status === s)), ['converted', 'Converted']] as Array<[Filter, string]>).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value && !q}
              onClick={() => { setFilter(value); setSearch(''); }}
              className={clsx('min-h-[36px] px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors', filter === value && !q ? 'bg-surface-elevated text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}
            >
              {label} <span className="tabular-nums text-zinc-500">{all.filter((l) => inFilter(l, value)).length}</span>
            </button>
          ))}
        </div>
        <label className="relative sm:ml-auto sm:w-56 shrink-0">
          <span className="sr-only">Search leads</span>
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
          <input type="search" className="field pl-9" placeholder="Search leads" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      {isLoading ? (
        <div className="card h-48 animate-pulse" aria-busy="true" />
      ) : error ? (
        <div className="card p-8 text-center">
          <p className="font-medium mb-4">Couldn’t load your leads</p>
          <button className="btn-quiet" onClick={() => mutate()}>Try again</button>
        </div>
      ) : leads.length === 0 ? (
        <div className="card px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">{all.length === 0 ? 'No leads yet' : 'Nothing here'}</p>
          <p className="text-sm text-zinc-500 mt-1">{all.length === 0 ? 'Paste a job link to save it, then track who you talk to.' : 'Try another filter or search.'}</p>
        </div>
      ) : (
        <ul className="card divide-y divide-surface-border">
          {leads.map((l) => (
            <li key={l.id} className="relative flex items-center gap-3 sm:gap-4 pl-3 sm:pl-4 pr-2 sm:pr-4 py-2.5 first:rounded-t-xl last:rounded-b-xl hover:bg-surface-elevated/50 transition-colors">
              <CompanyLogo name={l.company_name} />
              <div className="flex-1 min-w-0">
                <Link href={`/leads/${l.id}`} className="block truncate font-medium after:absolute after:inset-0 after:content-['']"><bdi>{l.company_name}</bdi></Link>
                <p className="truncate text-sm text-zinc-500"><bdi>{l.role ?? 'Role not stated'}</bdi></p>
              </div>
              <div className="hidden md:block w-44 text-sm min-w-0">
                <p className="truncate text-zinc-300">{l.contact_person ?? 'No contact yet'}</p>
                <p className="text-xs text-zinc-500">Updated {agoShort(l.updated_at)}</p>
              </div>
              <div className="md:w-28 shrink-0"><LeadStatusBadge status={l.status} size="sm" /></div>
              <div className="relative z-10">
                <Menu
                  label={`Actions for ${l.company_name}`}
                  groups={[
                    ...(l.status === 'converted'
                      ? [{ items: [{ label: 'Open application', onSelect: () => router.push(`/companies/${l.converted_company_id}`) }] }]
                      : [
                          { items: [{ label: 'I applied', hint: 'Moves it to Applications', onSelect: () => convert(l) }] },
                          { title: 'Mark as', items: STATUSES.map(([s, label]) => ({ label, checked: l.status === s, onSelect: () => act(async () => { await updateLead(l.id, { status: s }); return `${l.company_name}: ${label}`; }) })) },
                        ]),
                    {
                      items: [
                        ...(l.job_url ? [{ label: 'Open job listing', onSelect: () => window.open(l.job_url!, '_blank', 'noopener') }] : []),
                        { label: 'Delete lead', danger: true, onSelect: () => setDeleting(l) },
                      ],
                    },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={sheet === 'link'} onClose={() => setSheet(null)} title={<p className="font-display text-lg font-semibold">Add from link</p>}>
        <LeadFromLink onSaved={(lead) => { setSheet(null); mutate(); toast(`${lead.company_name} saved`); }} />
      </Sheet>
      <Sheet open={sheet === 'manual'} onClose={() => setSheet(null)} title={<p className="font-display text-lg font-semibold">Add lead</p>}>
        <LeadForm submitLabel="Save lead" onCancel={() => setSheet(null)} onSubmit={async (d) => { await createLead(d); await mutate(); setSheet(null); toast(`${d.company_name} saved`); }} />
      </Sheet>
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.company_name}?`}
          body="Its contacts and action history go too. This can’t be undone."
          confirmLabel="Delete lead"
          onClose={() => setDeleting(null)}
          onConfirm={() => act(async () => { await deleteLead(deleting.id); return `${deleting.company_name} deleted`; })}
        />
      )}
    </div>
  );
}
