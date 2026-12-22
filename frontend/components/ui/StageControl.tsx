'use client';

import clsx from 'clsx';
import { STAGE, STAGES } from '@/lib/stages';
import type { ApplicationStatus } from '@/lib/types';

export function StageChip({ status }: { status: ApplicationStatus }) {
  return <span className={clsx('inline-block px-2 py-0.5 rounded-md text-xs font-medium whitespace-nowrap', STAGE[status].chip)}>{STAGE[status].label}</span>;
}

export default function StageControl({ value, onChange }: { value: ApplicationStatus; onChange: (s: ApplicationStatus) => void }) {
  return (
    <div role="radiogroup" aria-label="Stage" className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-surface border border-surface-border">
      {STAGES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={value === s}
          onClick={() => value !== s && onChange(s)}
          className={clsx(
            'min-h-[36px] px-1 sm:px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors',
            value === s ? STAGE[s].chip : 'text-zinc-500 hover:text-zinc-200'
          )}
        >
          {STAGE[s].label}
        </button>
      ))}
    </div>
  );
}
