'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import { format } from 'date-fns';
import {
  acceptReview,
  createCompanyContact,
  deleteCompanyContact,
  dismissCompany,
  fetchCompanies,
  fetchCompany,
  mergeCompany,
  rejectReview,
  restoreCompany,
  updateCompany,
  updateCompanyStatus,
} from '@/lib/api';
import { STAGE, daysSince, eventLabel, gmailUrl, isQuiet } from '@/lib/stages';
import type { ApplicationStatus, Company, JobInteraction } from '@/lib/types';
import ApplicationForm from '@/components/ApplicationForm';
import CompanyContactsPanel from '@/components/CompanyContactsPanel';
import LeadOrigin from '@/components/LeadOrigin';
import Sheet from '@/components/subscriptions/Sheet';
import CompanyLogo from '@/components/ui/CompanyLogo';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import Menu from '@/components/ui/Menu';
import StageControl from '@/components/ui/StageControl';
import { errorText, useToast } from '@/components/ui/Toast';

const longDate = (iso: string | null) => (iso ? format(new Date(iso), 'MMM d, yyyy') : 'Unknown');

export default function CompanyPage() {
  const id = Number(useParams().id);
  const router = useRouter();
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR(Number.isInteger(id) ? `company-${id}` : null, () => fetchCompany(id), { refreshInterval: 30_000 });
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);

  const refresh = async () => {
    await mutate();
    mutateGlobal('companies');
  };

  if (isLoading) {
    return (
      <div className="page max-w-5xl space-y-4" aria-busy="true">
        <div className="h-14 w-64 rounded-xl bg-surface-card animate-pulse" />
        <div className="h-12 rounded-xl bg-surface-card animate-pulse" />
        <div className="h-64 rounded-xl bg-surface-card animate-pulse" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="page max-w-5xl">
        <p className="font-display text-xl font-semibold">Couldn’t open this company</p>
        <p className="text-sm text-zinc-500 mt-1 mb-4">It may have been merged or deleted.</p>
        <Link className="btn-quiet" href="/">All applications</Link>
      </div>
    );
  }

  const { company, interactions, contacts, source_lead, source_lead_moves, source_lead_contacts } = data;
  const roles = [...new Set([company.role, ...interactions.map((i) => i.role)].filter((r): r is string => !!r))];

  const setStage = async (status: ApplicationStatus) => {
    const previous = company.current_status;
    const apply = async (s: ApplicationStatus) => {
      mutate({ ...data, company: { ...company, current_status: s } }, { revalidate: false });
      try {
        await updateCompanyStatus(id, s);
      } finally {
        refresh();
      }
    };
    try {
      await apply(status);
      toast(`Moved to ${STAGE[status].label}`, { undo: () => apply(previous) });
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };

  const remove = async (notAJob: boolean) => {
    try {
      const { blocked } = await dismissCompany(id, notAJob);
      mutateGlobal('companies');
      router.push('/');
      toast(blocked.length ? `${company.name} removed. Blocked ${blocked.join(', ')}` : `${company.name} removed`, {
        undo: async () => {
          await restoreCompany(id);
          mutateGlobal('companies');
        },
      });
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };

  const rejectOne = async (i: JobInteraction) => {
    try {
      const { blocked } = await rejectReview(i.email_id);
      await refresh();
      toast(blocked ? `Email removed. Blocked ${blocked}` : 'Email removed', {
        undo: async () => {
          await acceptReview(i.email_id, { company_name: company.name, role: i.role, status: i.status });
          await refresh();
        },
      });
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };

  return (
    <div className="page max-w-5xl">
      <Link href="/" className="inline-flex items-center gap-1 -ml-1 mb-5 text-sm text-zinc-500 hover:text-zinc-200">
        <Icon name="back" /> Applications
      </Link>

      {company.dismissed_at && (
        <div className="flex items-center justify-between gap-4 mb-5 pl-4 pr-3 py-2.5 rounded-xl bg-surface-elevated text-sm">
          <p>This company is not in your list.</p>
          <button className="btn-quiet" onClick={async () => { await restoreCompany(id); await refresh(); toast(`${company.name} restored`); }}>Restore</button>
        </div>
      )}

      <header className="flex items-start gap-4 mb-6">
        <CompanyLogo name={company.name} logoUrl={company.logo_url} size="lg" />
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl sm:text-3xl font-semibold break-words"><bdi>{company.name}</bdi></h1>
          <p className="text-zinc-400 break-words"><bdi>{roles.length ? roles.join(' · ') : 'Role not stated'}</bdi></p>
        </div>
        <button className="btn-quiet hidden sm:inline-flex" onClick={() => setEditing(true)}><Icon name="edit" /> Edit</button>
        <Menu
          label="More actions"
          groups={[
            {
              items: [
                { label: 'Edit details', onSelect: () => setEditing(true) },
                { label: 'Merge into another company', hint: 'When the same employer appears twice', onSelect: () => setMerging(true) },
              ],
            },
            {
              items: [
                { label: 'Not a job application', hint: 'Removes it and learns from the mistake', danger: true, onSelect: () => remove(true) },
                { label: 'Remove from list', onSelect: () => remove(false) },
              ],
            },
          ]}
        />
      </header>

      <div className="mb-8"><StageControl value={company.current_status} onChange={setStage} /></div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_18rem] gap-8 items-start">
        <section aria-labelledby="emails" className="min-w-0">
          <h2 id="emails" className="text-lg font-semibold mb-4">Emails</h2>
          {interactions.length === 0 ? (
            <p className="card p-6 text-sm text-zinc-500">No emails yet. New ones from {company.name} will be added here.</p>
          ) : (
            <ol>
              {isQuiet(company) && (
                <li className="relative pl-8 pb-6">
                  <span className="absolute left-[7px] top-2 bottom-0 border-l-2 border-dotted border-zinc-700" />
                  <p className="text-sm text-stage-interviewing">No reply for {daysSince(company.last_interaction_at)} days. A short follow-up is fair.</p>
                </li>
              )}
              {interactions.map((i, n) => (
                <EmailEvent key={i.id} i={i} last={n === interactions.length - 1} showRole={roles.length > 1} onReject={() => rejectOne(i)} />
              ))}
            </ol>
          )}
        </section>

        <aside className="space-y-6 min-w-0">
          <dl className="card p-5 space-y-4 text-sm">
            <Fact term={interactions.length ? 'First email' : 'Applied'}>{longDate(company.first_interaction_at)}</Fact>
            {interactions.length > 1 && <Fact term="Latest">{longDate(company.last_interaction_at)}</Fact>}
            {company.domain && <Fact term="Website"><Ext href={`https://${company.domain}`}>{company.domain}</Ext></Fact>}
            {company.job_url && <Fact term="Job link"><Ext href={company.job_url}>Open listing</Ext></Fact>}
            <Fact term="Notes">
              {company.notes ? (
                <span dir="auto" className="block whitespace-pre-wrap break-words">{company.notes}</span>
              ) : (
                <button className="text-brand hover:text-brand-hover" onClick={() => setEditing(true)}>Add notes</button>
              )}
            </Fact>
          </dl>
          <div className="card p-5">
            <CompanyContactsPanel
              contacts={contacts}
              onAdd={async (c) => { await createCompanyContact(id, c); await mutate(); }}
              onDelete={async (cid) => { await deleteCompanyContact(id, cid); await mutate(); }}
            />
          </div>
        </aside>
      </div>

      {source_lead && (
        <div className="mt-8">
          <LeadOrigin companyId={id} sourceLead={source_lead} sourceLeadMoves={source_lead_moves} sourceLeadContacts={source_lead_contacts} onSaved={mutate} />
        </div>
      )}

      <Sheet open={editing} onClose={() => setEditing(false)} title={<p className="font-display text-lg font-semibold">Edit details</p>}>
        <ApplicationForm
          initial={{ ...company, role: company.role ?? roles[0] ?? null }}
          submitLabel="Save changes"
          onSubmit={async (d) => {
            await updateCompany(id, d);
            await refresh();
            setEditing(false);
            toast('Changes saved');
          }}
        />
      </Sheet>
      <Sheet open={merging} onClose={() => setMerging(false)} title={<p className="font-display text-lg font-semibold">Merge {company.name} into…</p>}>
        {merging && (
          <MergePicker
            current={company}
            onMerged={(into) => {
              mutateGlobal('companies');
              toast(`Merged into ${into.name}`);
              router.replace(`/companies/${into.id}`);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}

function EmailEvent({ i, last, showRole, onReject }: { i: JobInteraction; last: boolean; showRole: boolean; onReject: () => void }) {
  // The quote that proves the event, or the preview for emails tracked before quotes existed
  const quote = i.decision_reason || i.snippet;
  return (
    <li className="relative pl-8 pb-7">
      {!last && <span className="absolute left-[7px] top-4 -bottom-1 border-l-2 border-surface-border" />}
      <span className="absolute left-0 top-1 w-4 h-4 rounded-full border-4 border-surface" style={{ background: STAGE[i.status].color }} />
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-semibold">{eventLabel(i.category, i.status)}</h3>
        <time className="shrink-0 text-xs text-zinc-500 tabular-nums" dateTime={i.received_at ?? i.created_at}>{format(new Date(i.received_at ?? i.created_at), 'MMM d, HH:mm')}</time>
      </div>
      <p dir="auto" className="text-sm text-zinc-300 mt-0.5 break-words">{i.subject ?? '(no subject)'}</p>
      {quote && <blockquote dir="auto" className="mt-2 text-sm text-zinc-500 line-clamp-3 break-words">“{quote}”</blockquote>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-zinc-500">
        <span className="truncate max-w-full">{i.from_name || i.from_address}</span>
        {showRole && i.role && <span><bdi>{i.role}</bdi></span>}
        <Ext href={gmailUrl(i.gmail_message_id)}>Open in Gmail</Ext>
        <button className="py-1 hover:text-red-300" onClick={onReject}>Not my application</button>
      </div>
    </li>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-zinc-500 mb-0.5">{term}</dt>
      <dd className="text-zinc-200">{children}</dd>
    </div>
  );
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 py-1 text-brand hover:text-brand-hover">
      {children}
      <Icon name="external" className="w-3 h-3" />
    </a>
  );
}

function MergePicker({ current, onMerged }: { current: Company; onMerged: (into: Company) => void }) {
  const toast = useToast();
  const { data } = useSWR('companies', fetchCompanies);
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<Company | null>(null);
  const options = (data?.companies ?? []).filter((c) => c.id !== current.id && c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 30);
  return (
    <>
      <input className="field mb-3" placeholder="Find a company" aria-label="Find a company" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <ul className="space-y-1">
        {options.map((c) => (
          <li key={c.id}>
            <button className="w-full flex items-center gap-3 p-2 rounded-lg text-left hover:bg-surface-elevated" onClick={() => setTarget(c)}>
              <CompanyLogo name={c.name} logoUrl={c.logo_url} />
              <span className="min-w-0 truncate">{c.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {options.length === 0 && <p className="text-sm text-zinc-500">No other company matches.</p>}
      {target && (
        <ConfirmDialog
          title={`Merge into ${target.name}?`}
          body={`All emails, contacts and notes move to ${target.name}, and ${current.name} disappears. This can’t be undone.`}
          confirmLabel="Merge"
          onClose={() => setTarget(null)}
          onConfirm={async () => {
            try {
              onMerged((await mergeCompany(current.id, target.id)).company);
            } catch (err) {
              toast(errorText(err), { error: true });
            }
          }}
        />
      )}
    </>
  );
}
