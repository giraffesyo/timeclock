import type { Holiday, TeamTimeOff } from '@/lib/queries';
import type { Day } from '@/lib/time';

export type Slot = {
  key: string;
  name: string;
  kind: 'holiday' | TeamTimeOff['status'];
  hours: number;
  items: TeamTimeOff[];
};

/** One name per status in a cell, even when several leave types make up the day. */
function byDay(days: Day[], holidays: Holiday[], timeOff: TeamTimeOff[], unnamed: string) {
  const dates = new Map(days.map((day) => [day, new Map<string, Slot>()]));
  for (const holiday of holidays) {
    for (const { day, hours } of holiday.days ?? []) {
      dates.get(day)?.set(holiday.id, { key: holiday.id, kind: 'holiday', name: holiday.name, hours, items: [] });
    }
  }
  for (const item of timeOff) {
    const slots = dates.get(item.day);
    if (!slots) continue;
    const key = `${item.personId}:${item.status}`;
    const slot = slots.get(key) ?? { key, kind: item.status, name: item.personName || unnamed, hours: 0, items: [] };
    slot.hours += item.hours;
    slot.items.push(item);
    slots.set(key, slot);
  }
  return dates;
}

export type Bar = {
  slot: Slot;
  lane: number;
  column: number;
  days: { day: Day; hours: number }[];
  before: boolean;
  after: boolean;
};

/** Keep continuing bars in their lane and fill gaps with the day's remaining names. */
export function calendarLayout(days: Day[], holidays: Holiday[], timeOff: TeamTimeOff[], unnamed: string) {
  const dates = byDay(days, holidays, timeOff, unnamed);
  const weeks = [];
  let previous = new Map<string, Bar>();
  for (let start = 0; start < days.length; start += 7) {
    const bars: Bar[] = [];
    const cells = days.slice(start, start + 7).map((day, column) => {
      const slots = [...(dates.get(day)?.values() ?? [])];
      const priority = (slot: Slot) => (slot.kind === 'holiday' ? 0 : previous.has(slot.key) ? 1 : 2);
      const available = new Set([0, 1, 2]);
      const shown = slots.sort((a, b) => priority(a) - priority(b)).slice(0, available.size);
      const current = new Map<string, Bar>();
      for (const slot of shown) {
        const continuing = previous.get(slot.key);
        if (column && continuing) available.delete(continuing.lane);
      }
      for (const slot of shown) {
        const prior = previous.get(slot.key);
        let bar = prior;
        if (!bar || column === 0) {
          const lane = Math.min(...available);
          available.delete(lane);
          if (prior) prior.after = true;
          bar = { slot, lane, column, days: [], before: !!prior, after: false };
          bars.push(bar);
        }
        bar.days.push({ day, hours: slot.hours });
        current.set(slot.key, bar);
      }
      previous = current;
      return { day, hidden: slots.length - shown.length, shown };
    });
    weeks.push({ cells, bars });
  }
  return { dates, weeks };
}
