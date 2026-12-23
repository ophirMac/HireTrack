'use client';

import { useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { format, formatDistanceToNow } from 'date-fns';
import { API_BASE, GOOGLE_AUTH_URL, fetchScanStatus, recheckTracked, triggerScan } from '@/lib/api';
import type { ScanRun } from '@/lib/types';
import { errorText, useToast } from '@/components/ui/Toast';

const TYPE_LABEL: Record<ScanRun['scan_type'], string> = {
  historical: 'Full history',
  incremental: 'New emails',
  recheck: 'Re-check',
};

function duration(run: ScanRun): string {
  if (!run.finished_at) return '';
  const s = Math.max(0, Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000));
  return s < 90 ? `${s}s` : `${Math.round(s / 60)} min`;
}

export default function SyncPage() {
  const toast = useToast();
  const { data, error, mutate } = useSWR('scan-status', fetchScanStatus, { refreshInterval: (d) => (d?.isRunning ? 4_000 : 30_000) });
  const [starting, setStarting] = useState(false);

  const start = async (fn: () => Promise<{ message: string }>) => {
    setStarting(true);
    try {
      toast((await fn()).message);
      setTimeout(() => mutate(), 800);
    } catch (err) {
      toast(errorText(err), { error: true });
    } finally {
      setStarting(false);
    }
  };

  if (error && !data) {
    return (
      <div className="page max-w-3xl">
        <h1 className="text-[1.65rem] sm:text-4xl font-semibold mb-6">Sync</h1>
        <div className="card p-8 text-center">
          <p className="font-medium">Couldn’t reach the backend</p>
          <p className="text-sm text-zinc-500 mt-1 mb-4">No answer from {API_BASE}.</p>
          <button className="btn-quiet" onClick={() => mutate()}>Try again</button>
        </div>
      </div>
    );
  }
  if (!data) return <div className="page max-w-3xl"><div className="card h-48 animate-pulse" aria-busy="true" /></div>;

  const { syncState, activeRun, isRunning, recentRuns, progressPercent, gmailConnected, aiConfigured } = data;
  const historyDone = syncState.history_scan_completed === 1;
  const busy = isRunning || starting;

  const headline = !gmailConnected
    ? 'Gmail isn’t connected'
    : isRunning
      ? 'Reading your inbox'
      : !historyDone
        ? 'First scan not finished'
        : syncState.last_scanned_after
          ? `Last checked ${formatDistanceToNow(new Date(syncState.last_scanned_after), { addSuffix: true })}`
          : 'Ready';

  return (
    <div className="page max-w-3xl">
      <h1 className="text-[1.65rem] sm:text-4xl font-semibold mb-6">Sync</h1>

      <section className="card p-5 sm:p-6 mb-8">
        <h2 className="text-xl font-semibold">{headline}</h2>
        <p className="text-sm text-zinc-400 mt-1">
          {!gmailConnected
            ? 'HireTrack needs read-only access to find your applications.'
            : !aiConfigured
              ? 'Set OPENAI_API_KEY on the backend to turn detection on.'
              : isRunning && activeRun
                ? `${activeRun.emails_scanned.toLocaleString()} emails read, ${activeRun.job_emails_detected.toLocaleString()} about your applications.`
                : 'New emails are checked every morning.'}
        </p>

        {gmailConnected && !historyDone && (
          <div className="mt-4">
            <div className="h-2 rounded-full bg-surface overflow-hidden" role="progressbar" aria-valuenow={progressPercent ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="Full history scan">
              <div className="h-full rounded-full bg-brand transition-all duration-500" style={{ width: `${progressPercent ?? 0}%` }} />
            </div>
            <p className="text-xs text-zinc-500 mt-1.5 tabular-nums">
              {syncState.total_processed_emails.toLocaleString()} of about {syncState.total_estimated_emails.toLocaleString()} emails
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 mt-5">
          {gmailConnected ? (
            <>
              <button className="btn-primary" disabled={busy || !aiConfigured} onClick={() => start(triggerScan)}>
                {isRunning ? 'Scanning…' : historyDone ? 'Check for new emails' : 'Continue scan'}
              </button>
              {historyDone && (
                <button className="btn-quiet" disabled={busy || !aiConfigured} onClick={() => start(recheckTracked)}>Re-check my applications</button>
              )}
              <a href={GOOGLE_AUTH_URL} className="ml-auto px-1 py-2 text-sm text-zinc-500 hover:text-zinc-200">Reconnect Gmail</a>
            </>
          ) : (
            <a className="btn-primary" href={GOOGLE_AUTH_URL}>Connect Gmail</a>
          )}
        </div>
        {historyDone && gmailConnected && (
          <p className="text-xs text-zinc-500 mt-3">A re-check reads your tracked emails again and removes mistakes. Anything you confirmed or edited stays.</p>
        )}
      </section>

      <h2 className="text-lg font-semibold mb-3">Past scans</h2>
      {recentRuns.length === 0 ? (
        <p className="card p-6 text-sm text-zinc-500">No scans yet.</p>
      ) : (
        <ul className="card divide-y divide-surface-border">
          {recentRuns.map((run) => (
            <li key={run.id} className="px-4 py-3 text-sm">
              <div className="flex items-baseline justify-between gap-4">
                <p>
                  <span className={clsx('font-medium', run.status === 'failed' ? 'text-red-300' : 'text-zinc-200')}>
                    {TYPE_LABEL[run.scan_type] ?? run.scan_type}
                    {run.status === 'failed' && ' failed'}
                    {run.status === 'running' && ' in progress'}
                  </span>
                  <span className="text-zinc-500">, {format(new Date(run.started_at), 'MMM d, HH:mm')}</span>
                </p>
                <span className="shrink-0 text-xs text-zinc-500 tabular-nums">{duration(run)}</span>
              </div>
              <p className="text-xs text-zinc-500 mt-0.5 tabular-nums">
                {run.emails_scanned.toLocaleString()} read, {run.job_emails_detected.toLocaleString()} about your applications
              </p>
              {run.error_message && <p className="text-xs text-red-300/90 mt-1 break-words">{run.error_message}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
