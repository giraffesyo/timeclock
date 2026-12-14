import { Avatar, Modal, ModalTitle } from '@parallelworks/ui';
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon } from '@parallelworks/ui/icons';
import { DateTime } from 'luxon';
import { type ReactNode, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { FULL_DAY } from '@/components/days-off';
import { ErrorNote, Loading, Page, Panel } from '@/components/page';
import { Segmented } from '@/components/segmented';
import { Chip } from '@/components/status';
import { cn } from '@/lib/cn';
import { type Holiday, type TeamTimeOff, useHolidays, useTeamTimeOff } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, type Day, daysBetween, dayToDate, weekStartOf } from '@/lib/time';
import { isWeekend, useHoursText } from './runs';

export interface CalendarSearch {
  view?: 'calendar';
  month?: string;
}

export function calendarSearch({ view, month }: Record<string, unknown>): CalendarSearch {
  if (view !== 'calendar') return {};
  return { view, month: typeof month === 'string' && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) ? month : undefined };
}

export function CalendarSwitch({
  label,
  view,
  onChange,
}: {
  label: string;
  view: CalendarSearch['view'];
  onChange: (view: CalendarSearch['view']) => void;
}) {
  const t = useTranslations('timeOff.calendar');
  return (
    <Segmented<'default' | 'calendar'>
      label={t('view')}
      value={view ?? 'default'}
      onChange={(value) => onChange(value === 'calendar' ? value : undefined)}
      options={[
        { value: 'default', label },
        { value: 'calendar', label: t('title'), icon: <CalendarIcon aria-hidden /> },
      ]}
    />
  );
}

type Slot = {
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

function tile(kind: Slot['kind']) {
  return cn('dayoff', kind === 'holiday' && 'dayoff-holiday', kind === 'pending' && 'dayoff-pending');
}

function DayDetails({ label, slots, onClose }: { label: string; slots: Slot[]; onClose: () => void }) {
  const t = useTranslations('timeOff.calendar');
  const tc = useTranslations('common');
  const ui = useTranslations('ui.common');
  const hoursText = useHoursText();
  const hours = (n: number) => tc('hours', { hours: hoursText(n) });
  return (
    <Modal open onClose={onClose} className="flex max-h-full w-[27rem] max-w-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
        <ModalTitle className="text-base font-semibold">{label}</ModalTitle>
        <Button variant="ghost" aria-label={ui('close')} onClick={onClose}>
          <CloseIcon aria-hidden />
        </Button>
      </div>
      <ul className="divide-y divide-border overflow-y-auto px-4 text-sm">
        {slots.length === 0 && <li className="py-4 text-muted-foreground">{t('empty')}</li>}
        {slots.map(({ key, name, kind, hours: total, items }) => (
          <li key={key} className="flex items-center gap-3 py-3">
            {kind === 'holiday' ? (
              <span className="dayoff dayoff-holiday size-8 shrink-0 items-center justify-center">
                <CalendarIcon aria-hidden className="size-4" />
              </span>
            ) : (
              <Avatar name={name} size="sm" className="shrink-0" />
            )}
            <div className="min-w-0 flex-1 wrap-anywhere">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-medium">{name}</span>
                {items[0]?.typeName && (
                  <Chip tone={kind === 'pending' ? 'warning' : 'success'}>
                    {kind === 'pending' ? tc('timeOffStatus.pending') : t('confirmed')}
                  </Chip>
                )}
              </div>
              {kind === 'holiday' && (
                <div className="mt-0.5 flex justify-between gap-2 text-muted-foreground">
                  {t('holiday')}
                  <span className="tabular whitespace-nowrap">{hours(total)}</span>
                </div>
              )}
              {items.map((item) => (
                <div key={item.typeName ?? key} className="mt-0.5 flex justify-between gap-2 text-muted-foreground">
                  {item.typeName || t('out')}
                  {(item.typeName || item.hours < FULL_DAY) && (
                    <span className="tabular whitespace-nowrap">{hours(item.hours)}</span>
                  )}
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function MonthGrid({
  days,
  month,
  holidays,
  timeOff,
}: {
  days: Day[];
  month: string;
  holidays: Holiday[];
  timeOff: TeamTimeOff[];
}) {
  const t = useTranslations('timeOff.calendar');
  const tc = useTranslations('common');
  const format = useFormatter();
  const hoursText = useHoursText();
  const { today } = useSession();
  const [selected, setSelected] = useState<Day>();
  const dates = byDay(days, holidays, timeOff, t('unnamed'));
  const dateLabel = (day: Day) => format.dateTime(dayToDate(day), { dateStyle: 'full' });
  return (
    <>
      <div className="grid grid-cols-7 overflow-hidden rounded-b-lg text-xs">
        {days.slice(0, 7).map((day) => (
          <div
            key={day}
            className="bg-muted/40 py-2 text-center font-medium text-muted-foreground sm:px-3 sm:text-left"
          >
            {format.dateTime(dayToDate(day), { weekday: 'short' })}
          </div>
        ))}
        {days.map((day, i) => {
          const slots = [...(dates.get(day)?.values() ?? [])];
          const shown = slots.slice(0, 3);
          const names = shown.map(({ name, kind }) =>
            kind === 'pending' ? `${name} (${tc('timeOffStatus.pending')})` : name,
          );
          const more = slots.length > shown.length ? t('more', { count: slots.length - shown.length }) : '';
          return (
            <button
              key={day}
              type="button"
              aria-label={[dateLabel(day), ...names, more].filter(Boolean).join(', ')}
              aria-current={day === today ? 'date' : undefined}
              aria-haspopup="dialog"
              className={cn(
                'flex min-h-20 min-w-0 cursor-pointer flex-col gap-0.5 border-t border-border p-1 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:min-h-28 sm:gap-1 sm:p-1.5',
                i % 7 !== 0 && 'border-l',
                isWeekend(day) && 'bg-muted/30',
                !day.startsWith(month) && 'text-muted-foreground',
              )}
              onClick={() => setSelected(day)}
            >
              <time
                dateTime={day}
                className={cn(
                  'tabular mx-auto grid size-6 place-items-center rounded-full font-medium sm:mx-0',
                  day === today && 'bg-primary text-primary-foreground',
                )}
              >
                {format.dateTime(dayToDate(day), { day: 'numeric' })}
              </time>
              {shown.map((slot) => (
                <span
                  key={slot.key}
                  className={cn(
                    tile(slot.kind),
                    'w-full flex-row items-center justify-center gap-1 px-0.5 py-0.5 font-medium sm:justify-between sm:px-1.5',
                  )}
                >
                  <span className="truncate sm:hidden">
                    {slot.kind === 'holiday' ? (
                      <CalendarIcon aria-hidden className="size-4" />
                    ) : (
                      slot.name
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((part) => Array.from(part)[0])
                        .join('')
                    )}
                  </span>
                  <span className="hidden truncate sm:block">{slot.name}</span>
                  {slot.hours < FULL_DAY && (
                    <span className="tabular hidden shrink-0 lg:inline">
                      {tc('hours', { hours: hoursText(slot.hours) })}
                    </span>
                  )}
                </span>
              ))}
              {more && (
                <span className="font-medium text-muted-foreground sm:px-1.5">
                  <span className="sm:hidden">+{slots.length - shown.length}</span>
                  <span className="hidden sm:inline">{more}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {selected && (
        <DayDetails
          label={dateLabel(selected)}
          slots={[...(dates.get(selected)?.values() ?? [])]}
          onClose={() => setSelected(undefined)}
        />
      )}
    </>
  );
}

export function CalendarPage({
  title,
  views,
  month,
  onChange,
}: {
  title: string;
  views: ReactNode;
  month?: string;
  onChange: (month?: string) => void;
}) {
  const t = useTranslations('timeOff.calendar');
  const tc = useTranslations('common');
  const format = useFormatter();
  const { today, settings } = useSession();
  const current = today.slice(0, 7);
  const shown = month ?? current;
  const first = `${shown}-01`;
  const next = DateTime.fromISO(first).plus({ months: 1 }).toISODate() ?? first;
  const from = weekStartOf(first, settings.weekStart);
  const to = addDays(weekStartOf(addDays(next, -1), settings.weekStart), 6);
  const timeOff = useTeamTimeOff(from, to);
  const holidays = useHolidays();
  return (
    <Page wide title={title} actions={views} description={t('description')}>
      <Panel
        flush
        title={<span aria-live="polite">{format.dateTime(dayToDate(first), { month: 'long', year: 'numeric' })}</span>}
        actions={
          <>
            <Button size="sm" disabled={current === shown} onClick={() => onChange()}>
              {t('thisMonth')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('previous')}
              onClick={() => onChange(addDays(first, -1).slice(0, 7))}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <Button size="sm" variant="ghost" aria-label={t('next')} onClick={() => onChange(next.slice(0, 7))}>
              <ChevronRightIcon aria-hidden />
            </Button>
          </>
        }
      >
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border px-3 py-2 text-xs text-muted-foreground sm:px-4">
          <span className="flex items-center gap-1.5">
            <span className={cn(tile('approved'), 'size-3.5')} />
            {t('confirmed')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className={cn(tile('pending'), 'size-3.5')} />
            {tc('timeOffStatus.pending')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className={cn(tile('holiday'), 'size-3.5')} />
            {t('holiday')}
          </span>
        </div>
        {timeOff.isError ? (
          <ErrorNote className="m-4" context={t('loadFailed')} error={timeOff.error} />
        ) : holidays.isError ? (
          <ErrorNote className="m-4" error={holidays.error} />
        ) : timeOff.isPending || holidays.isPending ? (
          <Loading />
        ) : (
          <MonthGrid
            key={shown}
            days={daysBetween(from, to)}
            month={shown}
            holidays={holidays.data}
            timeOff={timeOff.data}
          />
        )}
      </Panel>
    </Page>
  );
}
