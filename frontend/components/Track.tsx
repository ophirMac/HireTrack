import { format } from 'date-fns';
import { DAY, STAGE, eventLabel } from '@/lib/stages';
import type { CompanyListItem } from '@/lib/types';

export interface Axis {
  start: number;
  end: number;
}

/** Shared by every row, so silence and overlap are comparable at a glance. */
export function makeAxis(companies: CompanyListItem[], maxDays = 120): Axis {
  const end = Date.now();
  const first = Math.min(end - 21 * DAY, ...companies.map((c) => (c.first_interaction_at ? new Date(c.first_interaction_at).getTime() : end)));
  return { start: Math.max(first - 2 * DAY, end - maxDays * DAY), end };
}

const pct = (t: number, { start, end }: Axis): number => Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100));

export function TrackAxis({ axis }: { axis: Axis }) {
  const span = (axis.end - axis.start) / DAY;
  const step = span > 80 ? 30 : span > 40 ? 14 : 7;
  const ticks: number[] = [];
  for (let t = axis.end - step * DAY; t > axis.start + 2 * DAY; t -= step * DAY) ticks.push(t);
  return (
    <div className="relative h-4 text-[11px] text-zinc-500 tabular-nums" aria-hidden="true">
      {ticks.map((t) => (
        <span key={t} className="absolute -translate-x-1/2" style={{ left: `${pct(t, axis)}%` }}>{format(t, 'MMM d')}</span>
      ))}
      <span className="absolute right-0">Today</span>
    </div>
  );
}

/**
 * One application's life: solid while emails were arriving, dotted for the
 * silence since the last one, a dot per email coloured by what it said.
 */
export default function Track({ company, axis }: { company: CompanyListItem; axis: Axis }) {
  const events = company.events.length
    ? company.events
    : company.first_interaction_at
      ? [{ at: company.first_interaction_at, status: company.current_status, category: null }]
      : [];
  if (events.length === 0) return <div />;

  const at = (iso: string) => pct(new Date(iso).getTime(), axis);
  const first = at(events[0].at);
  const last = at(events[events.length - 1].at);
  const open = company.current_status === 'applied' || company.current_status === 'interviewing';
  const color = STAGE[company.current_status].color;

  return (
    <div
      className="relative h-9"
      role="img"
      aria-label={`${events.length} ${events.length === 1 ? 'email' : 'emails'}, last on ${format(new Date(events[events.length - 1].at), 'MMMM d')}`}
    >
      <div className="absolute inset-y-0 right-0 w-px bg-surface-border" />
      <div className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full" style={{ left: `${first}%`, width: `${last - first}%`, background: color, opacity: 0.55 }} />
      {open && (
        <div className="absolute top-1/2 -translate-y-1/2 border-t-2 border-dotted" style={{ left: `${last}%`, right: 0, borderColor: color, opacity: 0.35 }} />
      )}
      {events.map((e, i) => {
        const big = e.status !== 'applied';
        return (
          <span
            key={i}
            title={`${eventLabel(e.category, e.status)}, ${format(new Date(e.at), 'MMM d')}`}
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-[3px] ring-surface-card"
            style={{ left: `${at(e.at)}%`, width: big ? 11 : 7, height: big ? 11 : 7, background: STAGE[e.status].color }}
          />
        );
      })}
    </div>
  );
}
