/**
 * Derives a company's stage from its whole email history.
 *
 * "Latest email wins" is wrong in practice: a survey after a rejection would
 * reopen the application, and a rejection for one role would hide an ongoing
 * interview for another. So events are grouped by role, each group moves only
 * the way a real process does, and the company shows its best open group.
 */
import type { PipelineStatus } from './job-signals';

export interface StageEvent {
  status: PipelineStatus;
  category: string | null;
  role: string | null;
  threadId: string | null;
  at: string;
}

const RANK: Record<PipelineStatus, number> = { rejected: 0, applied: 1, interviewing: 2, offer: 3 };
const FILLER = new Set(['the', 'a', 'an', 'of', 'for', 'and', 'at', 'in', 'remote', 'hybrid', 'position', 'role', 'job', 'm', 'f', 'd']);

function roleTokens(role: string): Set<string> {
  const tokens = role
    .toLowerCase()
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/\bjr\b\.?/g, 'junior')
    .replace(/\b(front|back)[ -]end\b/g, '$1end')
    .replace(/\bfull[ -]stack\b/g, 'fullstack')
    .replace(/\b(developer|engineer(ing)?|programmer)\b/g, 'engineer')
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((t) => t && !FILLER.has(t));
  return new Set(tokens);
}

export function sameRole(a: string, b: string): boolean {
  const x = roleTokens(a);
  const y = roleTokens(b);
  if (x.size === 0 || y.size === 0) return true;
  const shared = [...x].filter((t) => y.has(t)).length;
  const smaller = Math.min(x.size, y.size);
  // "Backend Engineer" ⊂ "Senior Backend Engineer – Payments", but "Engineer" alone proves little.
  if (shared === smaller && smaller >= 2) return true;
  return shared / (x.size + y.size - shared) >= 0.5;
}

interface Group {
  role: string | null;
  threads: Set<string>;
  status: PipelineStatus;
}

export function deriveStatus(events: StageEvent[]): PipelineStatus {
  const ordered = [...events].sort((a, b) => a.at.localeCompare(b.at));
  const groups: Group[] = []; // most recently active last

  for (const e of ordered) {
    let group =
      (e.threadId && groups.find((g) => g.threads.has(e.threadId!))) ||
      (e.role && [...groups].reverse().find((g) => g.role && sameRole(g.role, e.role!))) ||
      undefined;
    if (!group) {
      // Emails often omit the role: attach them to the latest open application.
      const candidates = [...groups].reverse().filter((g) => !e.role || !g.role);
      group = candidates.find((g) => g.status !== 'rejected') ?? candidates[0];
    }

    const isNewApplication = e.category === 'application_received';
    if (!group || (isNewApplication && group.status === 'rejected')) {
      group = { role: e.role, threads: new Set(), status: e.status };
    } else {
      groups.splice(groups.indexOf(group), 1);
      if (e.status === 'rejected' || e.status === 'offer') group.status = e.status;
      else if (group.status !== 'rejected' && RANK[e.status] > RANK[group.status]) group.status = e.status;
      else if (group.status === 'rejected' && e.status === 'interviewing') group.status = e.status;
    }
    group.role ??= e.role;
    if (e.threadId) group.threads.add(e.threadId);
    groups.push(group);
  }

  return groups.reduce<PipelineStatus>((best, g) => (RANK[g.status] > RANK[best] ? g.status : best), groups.length ? 'rejected' : 'applied');
}
