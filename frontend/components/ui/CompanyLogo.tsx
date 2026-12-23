'use client';

import { useState } from 'react';
import clsx from 'clsx';

const HUES = [222, 260, 190, 158, 28, 338];

export default function CompanyLogo({ name, logoUrl, size = 'md' }: { name: string; logoUrl?: string | null; size?: 'md' | 'lg' }) {
  const [failed, setFailed] = useState<string | null>(null);
  const box = size === 'lg' ? 'w-14 h-14 rounded-2xl text-xl' : 'w-10 h-10 rounded-xl text-sm';

  if (logoUrl && failed !== logoUrl) {
    return (
      // Logos come from whatever host resolved them, so next/image can't optimise these.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={logoUrl} alt="" onError={() => setFailed(logoUrl)} className={clsx(box, 'shrink-0 object-contain bg-white p-1')} />
    );
  }
  const hue = HUES[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];
  return (
    <div
      aria-hidden="true"
      className={clsx(box, 'shrink-0 grid place-items-center font-display font-semibold')}
      style={{ background: `hsl(${hue} 32% 24%)`, color: `hsl(${hue} 65% 82%)` }}
    >
      {name.split(/\s+/).slice(0, 2).map((w) => [...w][0]?.toUpperCase() ?? '').join('')}
    </div>
  );
}
