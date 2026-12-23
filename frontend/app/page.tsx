'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import clsx from 'clsx';
import {
  API_BASE,
  GOOGLE_AUTH_URL,
  createCompany,
  dismissCompany,
  fetchCompanies,
  fetchScanStatus,
  restoreCompany,
  updateCompanyStatus,
} from '@/lib/api';
import { STAGE, STAGES, agoShort, daysSince, eventLabel, isQuiet } from '@/lib/stages';
import type { ApplicationStatus, CompanyListItem } from '@/lib/types';
import ApplicationForm from '@/components/ApplicationForm';
import Sheet from '@/components/subscriptions/Sheet';
import Track, { TrackAxis, makeAxis, type Axis } from '@/components/Track';
import CompanyLogo from '@/components/ui/CompanyLogo';
import Icon from '@/components/ui/Icon';
import Menu from '@/components/ui/Menu';
import { errorText, useToast } from '@/components/ui/Toast';

type Filter = 'open' | 'quiet' | 'rejected' | 'all';
const GROUP_ORDER: ApplicationStatus[] = ['offer', 'interviewing', 'applied', 'rejected'];
const PAGE_SIZE = 40;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function ApplicationsPage() {
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR('companies', fetchCompanies, { refreshInterval: 30_000 });
  const { data: scan } = useSWR('scan-status', fetchScanStatus);
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest('input, textarea, select, [role=dialog]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const all = useMemo(() => data?.companies ?? [], [data]);
  const count = useMemo(
    () => ({
      open: all.filter((c) => c.current_status !== 'rejected').length,
      quiet: all.filter(isQuiet).length,
      rejected: all.filter((c) => c.current_status === 'rejected').length,
      all: all.length,
      interviewing: all.filter((c) => c.current_status === 'interviewing').length,
      offer: all.filter((c) => c.current_status === 'offer').length,
    }),
    [all]
  );

  const query = search.trim().toLowerCase();
  const groups = useMemo(() => {
    const visible = all.filter((c) => {
      // Search looks everywhere, so a closed application is never "missing".
      if (query) return [c.name, c.role, c.domain].some((v) => v?.toLowerCase().includes(query));
      if (filter === 'open') return c.current_status !== 'rejected';
      if (filter === 'rejected') return c.current_status === 'rejected';
      return filter === 'all' || isQuiet(c);
    });
    let left = limit;
    return {
      total: visible.length,
      list: GROUP_ORDER.map((status) => {
        const items = visible.filter((c) => c.current_status === status);
        const shown = items.slice(0, Math.max(0, left));
        left -= shown.length;
        return { status, count: items.length, items: shown };
      }).filter((g) => g.items.length > 0),
    };
  }, [all, filter, query, limit]);
  const axis = useMemo(() => makeAxis(groups.list.flatMap((g) => g.items)), [groups]);

  const patchList = useCallback(
    (fn: (list: CompanyListItem[]) => CompanyListItem[]) => mutate((d) => d && { companies: fn(d.companies) }, { revalidate: false }),
    [mutate]
  );

  const move = async (c: CompanyListItem, status: ApplicationStatus) => {
    const previous = c.current_status;
    if (previous === status) return;
    const apply = async (s: ApplicationStatus) => {
      patchList((l) => l.map((x) => (x.id === c.id ? { ...x, current_status: s } : x)));
      try {
        await updateCompanyStatus(c.id, s);
      } finally {
        mutate();
      }
    };
    try {
      await apply(status);
      toast(`${c.name} moved to ${STAGE[status].label}`, { undo: () => apply(previous) });
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  };

  const remove = async (c: CompanyListItem, notAJob: boolean) => {
    patchList((l) => l.filter((x) => x.id !== c.id));
    try {
      const { blocked } = await dismissCompany(c.id, notAJob);
      toast(blocked.length ? `${c.name} removed. Blocked ${blocked.join(', ')}` : `${c.name} removed`, {
        undo: async () => {
          await restoreCompany(c.id);
          mutate();
        },
      });
    } catch (err) {
      toast(errorText(err), { error: true });
      mutate();
    }
  };

  const pending = scan?.pendingReviews ?? 0;

  return (
    <div className="page max-w-6xl">
      <header className="flex items-start justify-between gap-4 mb-6">
        <div className="min-w-0">
          <h1 className="text-[1.65rem] sm:text-4xl font-semibold leading-tight text-balance">
            {isLoading ? ' ' : count.open === 0 ? 'No open applications' : plural(count.open, 'open application')}
          </h1>
          {count.open > 0 && (
            <p className="mt-1.5 text-sm sm:text-base text-zinc-400">
              {[
                count.offer > 0 && plural(count.offer, 'offer'),
                `${count.interviewing || 'none'} interviewing`,
                count.quiet > 0 && `${count.quiet} quiet for over two weeks`,
              ]
                .filter(Boolean)
                .join(', ')}
            </p>
          )}
        </div>
        <button className="btn-primary mt-1" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          Add<span className="hidden sm:inline -ml-1">application</span>
        </button>
      </header>

      {scan && !scan.gmailConnected && (
        <Notice action={<a className="btn-primary" href={GOOGLE_AUTH_URL}>Connect Gmail</a>}>
          Connect Gmail and your applications appear here on their own.
        </Notice>
      )}
      {scan?.gmailConnected && !scan.aiConfigured && (
        <Notice>New emails aren’t being read. Set OPENAI_API_KEY on the backend to turn detection on.</Notice>
      )}
      {pending > 0 && (
        <Notice action={<Link className="btn-quiet" href="/review">Review</Link>}>
          {pending === 1 ? 'One email might be an application.' : `${pending} emails might be applications.`} You decide.
        </Notice>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
        <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex gap-1 overflow-x-auto no-scrollbar" role="group" aria-label="Filter">
          {(
            [
              ['open', 'Open'],
              ['quiet', 'Gone quiet'],
              ['rejected', 'Closed'],
              ['all', 'All'],
            ] as Array<[Filter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value && !query}
              onClick={() => {
                setFilter(value);
                setSearch('');
                setLimit(PAGE_SIZE);
              }}
              className={clsx(
                'min-h-[36px] px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors',
                filter === value && !query ? 'bg-surface-elevated text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
              )}
            >
              {label} <span className="tabular-nums text-zinc-500">{count[value]}</span>
            </button>
          ))}
        </div>
        <label className="relative sm:ml-auto sm:w-64">
          <span className="sr-only">Search applications</span>
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setSearch(''), e.currentTarget.blur())}
            placeholder="Search company or role"
            className="field pl-9"
          />
        </label>
      </div>

      {isLoading ? (
        <div className="card divide-y divide-surface-border" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 p-4">
              <div className="w-10 h-10 rounded-xl bg-surface-elevated animate-pulse" />
              <div className="h-3 w-40 rounded bg-surface-elevated animate-pulse" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="card p-8 text-center">
          <p className="font-medium">Couldn’t load your applications</p>
          <p className="text-sm text-zinc-500 mt-1 mb-4">No answer from {API_BASE}. Check that the backend is running.</p>
          <button className="btn-quiet" onClick={() => mutate()}>Try again</button>
        </div>
      ) : groups.total === 0 ? (
        <Empty filter={filter} query={search.trim()} hasAny={all.length > 0} onAdd={() => setAdding(true)} />
      ) : (
        <>
          <div className="hidden lg:grid grid-cols-[minmax(0,17rem)_minmax(0,1fr)_9.5rem_2.25rem] gap-6 px-4 mb-2">
            <span />
            <TrackAxis axis={axis} />
          </div>
          <div className="space-y-6">
            {groups.list.map((g) => (
              <section key={g.status} aria-labelledby={`stage-${g.status}`}>
                <h2 id={`stage-${g.status}`} className="flex items-center gap-2 mb-2 text-sm font-semibold text-zinc-300">
                  <span className="w-2 h-2 rounded-full" style={{ background: STAGE[g.status].color }} />
                  {STAGE[g.status].label}
                  <span className="font-normal text-zinc-500 tabular-nums">{g.count}</span>
                </h2>
                <ul className="card divide-y divide-surface-border">
                  {g.items.map((c) => (
                    <Row key={c.id} company={c} axis={axis} onMove={move} onRemove={remove} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {groups.total > limit && (
            <button className="btn-quiet w-full mt-4" onClick={() => setLimit((l) => l + PAGE_SIZE)}>
              Show {Math.min(PAGE_SIZE, groups.total - limit)} more
            </button>
          )}
        </>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title={<p className="font-display text-lg font-semibold">Add application</p>}>
        <ApplicationForm
          submitLabel="Add application"
          withStage
          onSubmit={async (d) => {
            const { company } = await createCompany(d);
            setAdding(false);
            toast(`${company.name} added`);
            mutate();
          }}
        />
      </Sheet>
    </div>
  );
}

function Row({
  company: c,
  axis,
  onMove,
  onRemove,
}: {
  company: CompanyListItem;
  axis: Axis;
  onMove: (c: CompanyListItem, s: ApplicationStatus) => void;
  onRemove: (c: CompanyListItem, notAJob: boolean) => void;
}) {
  const quiet = isQuiet(c);
  const label = c.latest_category || c.interaction_count ? eventLabel(c.latest_category, c.current_status) : 'Added by you';
  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_9.5rem_2.25rem] items-center gap-x-3 lg:gap-x-6 pl-3 sm:pl-4 pr-2 sm:pr-4 py-2.5 first:rounded-t-xl last:rounded-b-xl hover:bg-surface-elevated/50 transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <CompanyLogo name={c.name} logoUrl={c.logo_url} />
        <div className="min-w-0">
          {/* The link covers the row; the menu sits above it */}
          <Link href={`/companies/${c.id}`} className="block truncate font-medium text-zinc-100 after:absolute after:inset-0 after:content-['']">
            <bdi>{c.name}</bdi>
          </Link>
          <p className="truncate text-sm text-zinc-500"><bdi>{c.role ?? 'Role not stated'}</bdi></p>
          <p className={clsx('lg:hidden truncate text-xs mt-0.5', quiet ? 'text-stage-interviewing' : 'text-zinc-500')}>
            {quiet ? `No reply for ${daysSince(c.last_interaction_at)} days` : `${label}, ${agoShort(c.last_interaction_at)}`}
          </p>
        </div>
      </div>
      <div className="hidden lg:block"><Track company={c} axis={axis} /></div>
      <div className="hidden lg:block text-sm leading-snug">
        <p className="text-zinc-300 truncate">{label}</p>
        <p className={clsx('text-xs', quiet ? 'text-stage-interviewing' : 'text-zinc-500')}>
          {quiet ? `Quiet for ${daysSince(c.last_interaction_at)} days` : agoShort(c.last_interaction_at)}
        </p>
      </div>
      <div className="relative z-10">
        <Menu
          label={`Actions for ${c.name}`}
          groups={[
            {
              title: 'Move to',
              items: STAGES.map((s) => ({ label: STAGE[s].label, dot: STAGE[s].color, checked: c.current_status === s, onSelect: () => onMove(c, s) })),
            },
            {
              items: [
                { label: 'Not a job application', hint: 'Removes it and learns from the mistake', danger: true, onSelect: () => onRemove(c, true) },
                { label: 'Remove from list', onSelect: () => onRemove(c, false) },
              ],
            },
          ]}
        />
      </div>
    </li>
  );
}

function Notice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 mb-5 pl-4 pr-3 py-2.5 rounded-xl bg-stage-interviewing/10 text-sm text-zinc-200">
      <p>{children}</p>
      {action}
    </div>
  );
}

function Empty({ filter, query, hasAny, onAdd }: { filter: Filter; query: string; hasAny: boolean; onAdd: () => void }) {
  const [title, body] = query
    ? [`Nothing matches “${query}”`, 'Search covers company, role and website.']
    : filter === 'quiet'
      ? ['Nobody has gone quiet', 'Applications show up here after two weeks without a reply.']
      : hasAny
        ? ['Nothing here', filter === 'open' ? 'All your applications are closed.' : 'No closed applications yet.']
        : ['No applications yet', 'They appear here as confirmation emails reach your inbox. You can also add one yourself.'];
  return (
    <div className="card px-6 py-14 text-center">
      <p className="font-display text-lg font-semibold">{title}</p>
      <p className="text-sm text-zinc-500 mt-1">{body}</p>
      {!hasAny && !query && <button className="btn-quiet mt-5" onClick={onAdd}>Add application</button>}
    </div>
  );
}
