'use client';

import { useRouter } from 'next/navigation';
import LeadFromLink from '@/components/LeadFromLink';

/** Kept as its own address so it can be bookmarked or shared to. */
export default function QuickLeadPage() {
  const router = useRouter();
  return (
    <div className="page max-w-xl">
      <h1 className="text-[1.65rem] sm:text-4xl font-semibold">Add a lead from a link</h1>
      <p className="mt-1.5 mb-6 text-zinc-400">Works with LinkedIn, Indeed and most company career pages.</p>
      <div className="card p-5"><LeadFromLink onSaved={(lead) => router.push(`/leads/${lead.id}`)} /></div>
    </div>
  );
}
