import clsx from 'clsx';
import type { LeadStatus } from '../lib/types';

const CONFIG: Record<LeadStatus, { label: string; classes: string }> = {
  researching:       { label: 'Researching',       classes: 'bg-amber-500/15 text-amber-400' },
  contacted:         { label: 'Contacted',          classes: 'bg-blue-500/15 text-blue-400' },
  waiting_response:  { label: 'Waiting',   classes: 'bg-purple-500/15 text-purple-400' },
  preparing_to_apply:{ label: 'Preparing', classes: 'bg-cyan-500/15 text-cyan-400' },
  applied:           { label: 'Applied',            classes: 'bg-indigo-500/15 text-indigo-400' },
  converted:         { label: 'Converted',          classes: 'bg-emerald-500/15 text-emerald-400' },
};

interface Props {
  status: LeadStatus | string;
  size?: 'sm' | 'md';
}

export default function LeadStatusBadge({ status, size = 'md' }: Props) {
  const cfg = CONFIG[status as LeadStatus] ?? CONFIG.researching;

  return (
    <span
      className={clsx(
        'inline-flex items-center rounded-md font-medium whitespace-nowrap',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-xs',
        cfg.classes
      )}
    >
      {cfg.label}
    </span>
  );
}
