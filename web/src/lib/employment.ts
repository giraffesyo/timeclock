import type { Schemas } from '@/api/client';
import type { Day } from '@/lib/time';

export type EmploymentPeriod = Schemas['EmploymentPeriod'];

/**
 * Whether someone worked here on a day, as the server decides it: inside one
 * of their stints. A stint without a last day counts only while they're
 * active; with no stints at all, they're employed whenever they're active.
 */
export function employedOn(person: { active: boolean; employment: EmploymentPeriod[] }, day: Day): boolean {
  if (person.employment.length === 0) return person.active;
  return person.employment.some((e) => day >= e.started && (e.lastDay ? day <= e.lastDay : person.active));
}

/** Why a list of stints can't be saved, or null when it can. Stints are checked in the order of their first days. */
export type EmploymentProblem = 'noStart' | 'endsBeforeStart' | 'overlap' | 'stillGoing';

export function employmentProblem(periods: { started: string; lastDay: string }[]): EmploymentProblem | null {
  const sorted = [...periods].sort((a, b) => a.started.localeCompare(b.started));
  for (const [i, p] of sorted.entries()) {
    if (!p.started) return 'noStart';
    if (p.lastDay && p.lastDay < p.started) return 'endsBeforeStart';
    const prev = sorted[i - 1];
    if (!prev) continue;
    if (!prev.lastDay) return 'stillGoing';
    if (p.started <= prev.lastDay) return 'overlap';
  }
  return null;
}
