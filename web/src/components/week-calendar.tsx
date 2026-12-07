import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { DayTimeline, type MovePreview } from '@/components/day-timeline';
import { DayOffChip, useDaysOff } from '@/components/days-off';
import { cn } from '@/lib/cn';
import { type Entry, useCalendarEvents } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { type Day, dayToDate, hoursMinutes } from '@/lib/time';
import { covered, dayBounds, dayScale, HOUR, type Span } from '@/lib/timeline';
import { useMedia } from '@/lib/use-media';
import { useNow } from '@/lib/use-now';
import { useZone } from '@/lib/zone';

/**
 * A workweek as seven day rulers side by side over the same hours, each with
 * its total. On a narrow screen one day shows at a time, picked from the
 * week's days above it. Holidays and time off sit in a row under the days,
 * a day's head counts its hours off apart from the time worked, and a day
 * away for good is hatched across its hours. Where the host reads
 * the caller's Google Calendar, their own week has its events beside the
 * time, to add from.
 */
export function WeekCalendar({
  week,
  entries,
  readOnly,
  personId,
}: {
  week: Day[];
  /** Every entry that touches the week. */
  entries: Entry[];
  /** Whether a day's time can't be changed here. */
  readOnly: (day: Day) => boolean;
  /** Whose week, in their time zone; absent is the caller's. */
  personId?: string;
}) {
  const t = useTranslations('timeline');
  const tc = useTranslations('common');
  const format = useFormatter();
  const { today, settings, info } = useSession();
  const planning = settings.plannedTime === 'year';
  const zone = useZone(personId);
  const wide = useMedia('(min-width: 48rem)');
  const [picked, setPicked] = useState<Day | null>(null);
  const [movePreview, setMovePreview] = useState<MovePreview | null>(null);
  const scroll = useRef<HTMLElement>(null);
  const positioned = useRef('');
  const hasToday = week.includes(today);
  const now = useNow(30_000, hasToday);
  const calendar = useCalendarEvents(week[0] ?? today, week[6] ?? today, !!info.calendar && !personId);
  const events = calendar.data?.connected ? (calendar.data.events ?? []) : undefined;
  const off = useDaysOff(week, personId);

  const days = week.map((day) => {
    const bounds = dayBounds(day, zone);
    const own = entries.filter((e) => {
      const start = Date.parse(e.startedAt);
      const end = e.endedAt ? Date.parse(e.endedAt) : Math.max(now, start);
      return start < bounds.end && end > bounds.start;
    });
    const spans: Span[] = own.map((e) => ({
      start: Math.max(Date.parse(e.startedAt), bounds.start),
      end: Math.min(e.endedAt ? Date.parse(e.endedAt) : now, bounds.end),
    }));
    // Worked time stops at now; what lies ahead is planned, and counts once it passes.
    const past = spans.filter((s) => s.start < now).map((s) => ({ start: s.start, end: Math.min(s.end, now) }));
    const ahead = spans.filter((s) => s.end > now).map((s) => ({ start: Math.max(s.start, now), end: s.end }));
    return {
      day,
      bounds,
      scale: dayScale(day, zone),
      entries: own,
      spans,
      worked: covered(past),
      planned: covered(ahead),
    };
  });

  // Render the whole day at a constant scale. Start at the working day, or
  // the first earlier entry, but leave every hour reachable by scrolling.
  const from = 0;
  const to = 24;
  let initialHour = 7;
  for (const d of days) {
    for (const s of d.spans) {
      initialHour = Math.min(initialHour, Math.floor(d.scale.hour(s.start)));
    }
  }
  const todayScale = days.find((d) => d.day === today)?.scale;
  const currentHour = todayScale ? todayScale.hour(now) : null;
  const positionKey = `${week[0]}:${zone}`;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || positioned.current === positionKey) return;
    const height = el.firstElementChild?.clientHeight ?? 0;
    el.scrollTop =
      currentHour === null ? (initialHour / to) * height : (currentHour / to) * height - el.clientHeight / 2;
    positioned.current = positionKey;
  }, [positionKey, initialHour, currentHour]);
  const hours = { from, to };
  const marks = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const hourLabel = (h: number) => format.dateTime(new Date(h * HOUR), { hour: 'numeric', timeZone: 'UTC' });

  const shown = wide ? days : days.filter((d) => d.day === (picked ?? (hasToday ? today : week[0])));
  const total = (ms: number) => tc('duration', hoursMinutes(ms));
  const longDate = (day: Day) => format.dateTime(dayToDate(day), { weekday: 'long', month: 'long', day: 'numeric' });
  const anyOff = shown.some((d) => off.on(d.day).length > 0);

  return (
    <div className="wk">
      {/* The days: on a wide screen the heads of the columns, on a narrow one the way to pick a day. */}
      <div className={cn('wk-head grid shrink-0 border-b border-border', wide ? 'wk-grid' : 'grid-cols-7')}>
        {wide && <span />}
        {days.map((d) => {
          const date = dayToDate(d.day);
          const isToday = d.day === today;
          const dayOff = off.on(d.day);
          // Hours off are counted apart from time worked, in the hue of what they are.
          const offLength = hoursMinutes(off.hours(d.day) * HOUR);
          const hasOff = offLength.hours + offLength.minutes > 0;
          const offHue = cn('wk-off-total', dayOff.every((o) => o.kind === 'holiday') && 'wk-off-total-holiday');
          const head = (
            <>
              <span
                className={cn(
                  'tabular flex size-8 shrink-0 items-center justify-center rounded-full text-lg font-semibold',
                  isToday && 'bg-primary text-primary-foreground',
                )}
              >
                {format.dateTime(date, { day: 'numeric' })}
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className={cn('text-xs font-medium', isToday ? 'text-primary' : 'text-muted-foreground')}>
                  {format.dateTime(date, { weekday: 'short' })}
                </span>
                {d.worked === 0 && hasOff ? (
                  <span className={cn('tabular text-xs font-medium', offHue, !wide && 'text-center')}>
                    {t('off.total', offLength)}
                  </span>
                ) : (
                  <span className={cn('tabular text-xs', d.worked === 0 ? 'text-muted-foreground/60' : 'font-medium')}>
                    {total(d.worked)}
                  </span>
                )}
                {d.planned > 0 && wide && (
                  <span className="tabular text-[11px] text-muted-foreground">
                    {t('planned', { length: total(d.planned) })}
                  </span>
                )}
                {d.worked > 0 && hasOff && wide && (
                  <span className={cn('tabular text-[11px]', offHue)}>{t('off.extra', offLength)}</span>
                )}
              </span>
            </>
          );
          const totals = t(d.planned > 0 ? 'dayTotalPlanned' : 'dayTotal', {
            date: longDate(d.day),
            length: total(d.worked),
            planned: total(d.planned),
          });
          const offNames = dayOff.map((o) => (o.kind === 'holiday' ? o.name : o.item.typeName)).join(', ');
          const label =
            dayOff.length === 0
              ? totals
              : hasOff
                ? t('off.dayWithHours', { day: totals, length: t('off.total', offLength), off: offNames })
                : t('off.dayWithOff', { day: totals, off: offNames });
          return wide ? (
            // biome-ignore lint/a11y/useSemanticElements: the head of a column of the calendar, not a table's
            <div
              key={d.day}
              role="group"
              aria-label={label}
              className="flex items-center gap-2 border-l border-border px-2.5 py-2"
            >
              {head}
            </div>
          ) : (
            <button
              key={d.day}
              type="button"
              aria-label={label}
              aria-pressed={shown[0]?.day === d.day}
              className={cn(
                'relative flex cursor-pointer flex-col items-center gap-0.5 py-2 [&>span:nth-child(2)]:items-center',
                shown[0]?.day === d.day && 'bg-muted',
              )}
              onClick={() => setPicked(d.day)}
            >
              {head}
              <span
                aria-hidden
                className={cn(
                  'wk-off-mark',
                  dayOff.length > 0 && 'wk-off-mark-on',
                  dayOff.every((o) => o.kind === 'holiday') && 'wk-off-mark-holiday',
                )}
              />
            </button>
          );
        })}
      </div>

      {/* Holidays and time off: a row under the days, there when the days shown have any. */}
      {anyOff && (
        <div className={cn('wk-allday grid shrink-0 border-b border-border', wide ? 'wk-grid' : 'wk-one')}>
          <span className="wk-allday-label" aria-hidden>
            {t('off.row')}
          </span>
          {shown.map((d) => (
            <ul key={d.day} className="wk-allday-day" aria-label={t('off.dayLabel', { date: longDate(d.day) })}>
              {off.on(d.day).map((o) => (
                <DayOffChip key={o.key} off={o} />
              ))}
            </ul>
          ))}
        </div>
      )}

      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to focus and scroll the hours. */}
      <section ref={scroll} className="wk-scroll" aria-label={t('hours')} tabIndex={0}>
        <div className={cn('grid', wide ? 'wk-grid' : 'wk-one')}>
          <div className="wk-gutter" aria-hidden style={{ '--tl-hours': to - from } as CSSProperties}>
            {marks.map((h, i) => (
              <span key={h} className="tl-at" style={{ '--s': i / Math.max(1, to - from) } as CSSProperties}>
                {i > 0 && <span className="tl-hour-label tabular">{hourLabel(h)}</span>}
              </span>
            ))}
          </div>
          {shown.map((d) => (
            <div
              key={d.day}
              className={cn(
                'min-w-0 border-l border-border',
                d.day === today && 'bg-primary/[0.035]',
                d.day > today && !planning && 'wk-future',
                off.out(d.day) && 'wk-out',
                off.out(d.day) === 'holiday' && 'wk-out-holiday',
              )}
            >
              <DayTimeline
                day={d.day}
                entries={d.entries}
                readOnly={readOnly(d.day)}
                hours={hours}
                movePreview={movePreview?.day === d.day ? movePreview : null}
                onMovePreview={setMovePreview}
                personId={personId}
                events={events?.filter(
                  (e) => Date.parse(e.startedAt) < d.bounds.end && Date.parse(e.endedAt) > d.bounds.start,
                )}
                calendar={calendar.data?.calendar}
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
