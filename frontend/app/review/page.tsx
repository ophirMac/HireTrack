'use client';

import { useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import clsx from 'clsx';
import { format } from 'date-fns';
import {
  acceptReview,
  blockSender,
  deleteLead,
  fetchDismissedCompanies,
  fetchReview,
  rejectReview,
  resetReview,
  restoreCompany,
  reviewToLead,
  unblockSender,
} from '@/lib/api';
import { agoShort, gmailUrl } from '@/lib/stages';
import type { ReviewItem } from '@/lib/types';
import CompanyLogo from '@/components/ui/CompanyLogo';
import Icon from '@/components/ui/Icon';
import StageControl from '@/components/ui/StageControl';
import { errorText, useToast } from '@/components/ui/Toast';

type Tab = 'pending' | 'filtered' | 'removed' | 'blocked';

export default function ReviewPage() {
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();
  const [tab, setTab] = useState<Tab>('pending');
  const { data, error, isLoading, mutate } = useSWR('review', fetchReview, { refreshInterval: 30_000 });
  const removed = useSWR('companies-dismissed', fetchDismissedCompanies);

  const refresh = () => {
    mutate();
    removed.mutate();
    mutateGlobal('scan-status');
    mutateGlobal('companies');
  };

  /** Runs an action, refreshes, and offers undo when there is one. */
  const act = async (fn: () => Promise<string>, undo?: () => Promise<unknown>) => {
    try {
      const message = await fn();
      refresh();
      toast(message, undo && { undo: async () => { await undo(); refresh(); } });
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };

  const tabs: Array<[Tab, string, number | undefined]> = [
    ['pending', 'Needs you', data?.pending.length],
    ['filtered', 'Filtered out', data?.filtered.length],
    ['removed', 'Removed', removed.data?.companies.length],
    ['blocked', 'Blocked senders', data?.blocked.length],
  ];

  return (
    <div className="page max-w-3xl">
      <h1 className="text-[1.65rem] sm:text-4xl font-semibold">Review</h1>
      <p className="mt-1.5 mb-6 text-sm sm:text-base text-zinc-400">Emails that aren’t clear enough to add for you. Each answer makes the next scan better.</p>

      <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex gap-1 mb-6 overflow-x-auto no-scrollbar" role="group" aria-label="Show">
        {tabs.map(([value, label, n]) => (
          <button
            key={value}
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
            className={clsx('min-h-[36px] px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors', tab === value ? 'bg-surface-elevated text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}
          >
            {label} <span className="tabular-nums text-zinc-500">{n ?? ''}</span>
          </button>
        ))}
      </div>

      {error ? (
        <div className="card p-8 text-center">
          <p className="font-medium mb-4">Couldn’t load your review list</p>
          <button className="btn-quiet" onClick={() => mutate()}>Try again</button>
        </div>
      ) : isLoading || !data ? (
        <div className="h-60 card animate-pulse" aria-busy="true" />
      ) : tab === 'pending' ? (
        data.pending.length === 0 ? (
          <Blank title="You’re all caught up" body="Anything the scanner isn’t sure about will wait for you here." />
        ) : (
          <ul className="space-y-4">
            {data.pending.map((item) => (
              <PendingCard key={item.id} item={item} act={act} />
            ))}
          </ul>
        )
      ) : tab === 'filtered' ? (
        data.filtered.length === 0 ? (
          <Blank title="Nothing filtered out yet" body="Emails that looked like applications but weren’t are listed here, so you can catch a mistake." />
        ) : (
          <ul className="card divide-y divide-surface-border">
            {data.filtered.map((item) => (
              <li key={item.id} className="flex items-center gap-4 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <p dir="auto" className="truncate text-sm font-medium">{item.subject ?? '(no subject)'}</p>
                  <p className="truncate text-xs text-zinc-500 mt-0.5">{item.from_name || item.from_address}, {agoShort(item.received_at)}</p>
                  <p className="text-xs text-zinc-400 mt-0.5">{item.reason}</p>
                </div>
                <button className="btn-quiet" onClick={() => act(async () => { await resetReview(item.id); setTab('pending'); return 'Moved to Needs you. Check the details and add it.'; })}>
                  It’s a job
                </button>
              </li>
            ))}
          </ul>
        )
      ) : tab === 'removed' ? (
        !removed.data?.companies.length ? (
          <Blank title="Nothing removed" body="Companies you remove, or that a re-check rules out, can be restored from here." />
        ) : (
          <ul className="card divide-y divide-surface-border">
            {removed.data.companies.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-4 py-3">
                <CompanyLogo name={c.name} logoUrl={c.logo_url} />
                <div className="flex-1 min-w-0">
                  <p className="truncate text-sm font-medium">{c.name}</p>
                  <p className="text-xs text-zinc-500 mt-0.5">{c.dismissed_by === 'auto' ? 'Ruled out by a re-check' : 'Removed by you'}, {agoShort(c.dismissed_at)}</p>
                </div>
                <button className="btn-quiet" onClick={() => act(async () => { await restoreCompany(c.id); return `${c.name} restored`; })}>Restore</button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <Blocked data={data.blocked} act={act} />
      )}
    </div>
  );
}

type Act = (fn: () => Promise<string>, undo?: () => Promise<unknown>) => Promise<void>;

function PendingCard({ item, act }: { item: ReviewItem; act: Act }) {
  const outreach = item.category === 'recruiter_outreach';
  const [company, setCompany] = useState(item.company_name ?? '');
  const [role, setRole] = useState(item.role ?? '');
  const [status, setStatus] = useState(item.status);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<string>, undo?: () => Promise<unknown>) => {
    setBusy(true);
    await act(fn, undo);
    setBusy(false);
  };
  const undo = () => resetReview(item.id);

  return (
    <li className="card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-4 text-xs text-zinc-500">
        <p className="min-w-0 truncate">{item.from_name ? `${item.from_name}, ${item.from_address}` : item.from_address}</p>
        <time className="shrink-0">{item.received_at && format(new Date(item.received_at), 'MMM d')}</time>
      </div>
      <h2 dir="auto" className="mt-1 text-lg font-semibold leading-snug break-words">{item.subject ?? '(no subject)'}</h2>
      <p dir="auto" className="mt-2 text-sm text-zinc-400 line-clamp-4 break-words">{item.evidence ? `“${item.evidence}”` : item.snippet}</p>
      <div className="flex flex-wrap items-center gap-x-4 mt-2 text-xs">
        <span className="text-stage-interviewing">{item.reason}</span>
        <a href={gmailUrl(item.gmail_message_id)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 py-1 text-brand hover:text-brand-hover">
          Open in Gmail <Icon name="external" className="w-3 h-3" />
        </a>
      </div>

      <form
        className="mt-4 pt-4 border-t border-surface-border"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { company: c } = await acceptReview(item.id, { company_name: company, role, status });
            return `Added to ${c.name}`;
          }, undo);
        }}
      >
        <div className="grid sm:grid-cols-2 gap-3">
          <label>
            <span className="label">Company</span>
            <input dir="auto" className="field" required value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Who is hiring?" />
          </label>
          <label>
            <span className="label">Role</span>
            <input dir="auto" className="field" value={role} onChange={(e) => setRole(e.target.value)} />
          </label>
        </div>
        <div className="mt-3">
          <span className="label">Stage</span>
          <StageControl value={status} onChange={setStatus} />
        </div>
        <div className="flex flex-wrap gap-2 mt-4">
          {outreach && (
            <button
              type="button"
              disabled={busy}
              className="btn-primary"
              onClick={() => {
                let leadId = 0;
                run(
                  async () => {
                    const { lead } = await reviewToLead(item.id);
                    leadId = lead.id;
                    return `${lead.company_name} saved to Leads`;
                  },
                  async () => { await deleteLead(leadId); await undo(); }
                );
              }}
            >
              Save as lead
            </button>
          )}
          <button disabled={busy} className={outreach ? 'btn-quiet' : 'btn-primary'}>Add application</button>
          <button
            type="button"
            disabled={busy}
            className="btn-quiet"
            onClick={() =>
              run(async () => {
                const { blocked } = await rejectReview(item.id);
                return blocked ? `Not a job. Blocked ${blocked}` : 'Marked as not a job';
              }, undo)
            }
          >
            Not a job
          </button>
        </div>
      </form>
    </li>
  );
}

function Blocked({ data, act }: { data: Array<{ address: string; created_at: string }>; act: Act }) {
  const [address, setAddress] = useState('');
  return (
    <>
      <form
        className="flex gap-2 mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            const r = await blockSender(address);
            setAddress('');
            return `Blocked ${r.address}`;
          });
        }}
      >
        <input type="email" required aria-label="Email address to block" className="field" placeholder="newsletter@example.com" value={address} onChange={(e) => setAddress(e.target.value)} />
        <button className="btn-quiet">Block sender</button>
      </form>
      {data.length === 0 ? (
        <Blank title="No blocked senders" body="Marking something “not a job” blocks its sender when that can’t hide real applications." />
      ) : (
        <ul className="card divide-y divide-surface-border">
          {data.map((b) => (
            <li key={b.address} className="flex items-center gap-4 px-4 py-3">
              <p className="flex-1 min-w-0 truncate text-sm">{b.address}</p>
              <button className="btn-quiet" onClick={() => act(async () => { await unblockSender(b.address); return `Unblocked ${b.address}`; })}>Unblock</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Blank({ title, body }: { title: string; body: string }) {
  return (
    <div className="card px-6 py-14 text-center">
      <p className="font-display text-lg font-semibold">{title}</p>
      <p className="text-sm text-zinc-500 mt-1 max-w-sm mx-auto">{body}</p>
    </div>
  );
}
