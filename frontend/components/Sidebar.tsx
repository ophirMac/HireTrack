'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import useSWR from 'swr';
import clsx from 'clsx';
import { formatDistanceToNow } from 'date-fns';
import { GOOGLE_AUTH_URL, fetchScanStatus } from '@/lib/api';
import Icon, { type IconName } from './ui/Icon';

const NAV: Array<{ href: string; label: string; icon: IconName }> = [
  { href: '/', label: 'Applications', icon: 'list' },
  { href: '/review', label: 'Review', icon: 'inbox' },
  { href: '/leads', label: 'Leads', icon: 'leads' },
  { href: '/subscriptions', label: 'Subscriptions', icon: 'card' },
  { href: '/scan', label: 'Sync', icon: 'sync' },
];

export default function Sidebar() {
  const pathname = usePathname();
  const { data } = useSWR('scan-status', fetchScanStatus, { refreshInterval: (d) => (d?.isRunning ? 5_000 : 30_000) });
  const pending = data?.pendingReviews ?? 0;

  const isActive = (href: string) => (href === '/' ? pathname === '/' || pathname.startsWith('/companies') : pathname.startsWith(href));
  const badge = (href: string) =>
    href === '/review' && pending > 0 ? (
      <span className="min-w-[20px] px-1.5 rounded-full bg-stage-interviewing text-[11px] leading-5 font-semibold text-surface text-center tabular-nums">
        {pending}
        <span className="sr-only"> waiting</span>
      </span>
    ) : null;

  return (
    <>
      <aside className="hidden md:flex shrink-0 w-56 flex-col border-r border-surface-border">
        <Link href="/" className="flex items-center gap-2.5 px-6 pt-7 pb-6 font-display text-lg font-bold tracking-tight text-zinc-100">
          <Mark />
          HireTrack
        </Link>
        <nav aria-label="Main" className="flex-1 px-3 space-y-0.5">
          {NAV.map(({ href, label, icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={isActive(href) ? 'page' : undefined}
              className={clsx(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors',
                isActive(href) ? 'bg-surface-elevated text-zinc-100' : 'text-zinc-400 hover:text-zinc-100 hover:bg-surface-card'
              )}
            >
              <Icon name={icon} className="w-[18px] h-[18px]" />
              <span className="flex-1">{label}</span>
              {badge(href)}
            </Link>
          ))}
        </nav>
        {data && (
          <div className="px-6 py-5 text-xs text-zinc-500 leading-relaxed">
            {!data.gmailConnected ? (
              <a href={GOOGLE_AUTH_URL} className="font-medium text-stage-interviewing hover:underline">Connect Gmail</a>
            ) : data.isRunning ? (
              'Reading your inbox…'
            ) : data.syncState.last_scanned_after ? (
              `Synced ${formatDistanceToNow(new Date(data.syncState.last_scanned_after), { addSuffix: true })}`
            ) : (
              'Gmail connected'
            )}
          </div>
        )}
      </aside>

      <nav
        aria-label="Main"
        className="md:hidden fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 bg-surface-card/95 backdrop-blur border-t border-surface-border pb-[env(safe-area-inset-bottom)]"
      >
        {NAV.map(({ href, label, icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={isActive(href) ? 'page' : undefined}
            className={clsx('relative flex flex-col items-center gap-1 pt-2.5 pb-2 text-[10px] font-medium', isActive(href) ? 'text-zinc-100' : 'text-zinc-500')}
          >
            <Icon name={icon} className="w-[22px] h-[22px]" />
            {label}
            <span className="absolute top-1 left-1/2 ml-1.5">{badge(href)}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}

/** The app's own timeline: applied, interviewing, offer. */
function Mark() {
  return (
    <svg viewBox="0 0 28 14" className="w-7 h-3.5" aria-hidden="true">
      <path d="M3 7h22" stroke="#3d4457" strokeWidth="2" />
      <circle cx="4" cy="7" r="3" fill="#8aa6dc" />
      <circle cx="13" cy="7" r="4" fill="#f0b74e" />
      <circle cx="23" cy="7" r="5" fill="#56cf9a" />
    </svg>
  );
}
