// How a person reads hours in the reports: decimal, as payroll takes them, or
// as hours and minutes. Their own choice, kept in this browser.
import { createContext, useSyncExternalStore } from 'react';

export type HoursFormat = 'decimal' | 'clock';

const KEY = 'timeclock-hours-format';
const listeners = new Set<() => void>();

function read(): HoursFormat {
  try {
    return localStorage.getItem(KEY) === 'clock' ? 'clock' : 'decimal';
  } catch {
    return 'decimal'; // storage blocked
  }
}

let current = read();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setHoursFormat(next: HoursFormat) {
  current = next;
  try {
    if (next === 'decimal') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // storage blocked: it lasts until reload
  }
  notify();
}

/** The person's choice, which follows a change in another tab. */
export function useHoursFormat(): HoursFormat {
  return useSyncExternalStore(subscribe, () => current);
}

/** How the hours below read; decimal unless a page offers the choice. */
export const HoursFormatContext = createContext<HoursFormat>('decimal');

window.addEventListener('storage', (e) => {
  if (e.key !== KEY && e.key !== null) return;
  current = read();
  notify();
});
