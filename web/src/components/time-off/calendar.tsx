import { Avatar, avatarInitials, HoverCard, Modal, ModalTitle } from '@parallelworks/ui';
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
import { type Bar, calendarLayout, type Slot } from './calendar-layout';
import { RequestDialog } from './request-form';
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

function tile(kind: Slot['kind']) {
  return cn('dayoff', kind === 'holiday' && 'dayoff-holiday', kind === 'pending' && 'dayoff-pending');
}

function CalendarBar({ bar }: { bar: Bar }) {
  const tc = useTranslations('common');
  const hoursText = useHoursText();
  const { slot, column, lane, days, before, after } = bar;
  const firstPartial = days.findIndex(({ hours }) => hours < FULL_DAY);
  return (
    <div
      className={cn(
        tile(slot.kind),
        'grid h-5 grid-cols-subgrid items-center p-0 font-medium',
        before ? 'rounded-l-none' : 'ml-1 sm:ml-1.5',
        after ? 'rounded-r-none' : 'mr-1 sm:mr-1.5',
        slot.kind === 'pending' && 'bg-card',
      )}
      style={{ gridColumn: `${column + 1} / span ${days.length}`, gridRow: lane + 1 }}
    >
      <span className="col-span-full row-start-1 mx-auto truncate sm:hidden">
        {slot.kind === 'holiday' ? <CalendarIcon aria-hidden className="size-4" /> : avatarInitials(slot.name)}
      </span>
      {days.map(({ day, hours }, i) => {
        const label = firstPartial < 0 ? i === days.length - 1 : i === firstPartial;
        if (!label && hours >= FULL_DAY) return null;
        return (
          <span
            key={day}
            className="row-start-1 hidden items-center justify-end gap-1 px-1.5 sm:flex"
            style={{ gridColumn: label ? `1 / span ${i + 1}` : i + 1 }}
          >
            {label && <span className="flex-1 truncate">{slot.name}</span>}
            {hours < FULL_DAY && (
              <span className="tabular hidden whitespace-nowrap lg:inline">
                {tc('hours', { hours: hoursText(hours) })}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

function DayOverflow({ label, slots }: { label: string; slots: Slot[] }) {
  const tc = useTranslations('common');
  const hoursText = useHoursText();
  return (
    <div className="flex max-h-[min(22rem,var(--available-height))] w-64 max-w-[calc(100vw-1.5rem)] flex-col">
      <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">{label}</div>
      <ul aria-label={label} className="space-y-2 overflow-y-auto overscroll-contain px-3 py-2.5 text-sm">
        {slots.map(({ key, name, kind, hours }) => (
          <li key={key} className="flex items-center gap-2">
            <Avatar name={name} decorative size="sm" className="shrink-0" />
            <span className="min-w-0 flex-1 wrap-anywhere font-medium">{name}</span>
            {kind === 'pending' && <Chip tone="warning">{tc('timeOffStatus.pending')}</Chip>}
            {hours < FULL_DAY && (
              <span className="tabular text-xs whitespace-nowrap text-muted-foreground">
                {tc('hours', { hours: hoursText(hours) })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function DayDetails({
  label,
  slots,
  onClose,
  onRecord,
}: {
  label: string;
  slots: Slot[];
  onClose: () => void;
  onRecord: () => void;
}) {
  const t = useTranslations('timeOff.calendar');
  const request = useTranslations('timeOff.request');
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
      <div className="flex justify-end border-t border-border px-4 py-3">
        <Button onClick={onRecord}>{request('title')}</Button>
      </div>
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
  const { today } = useSession();
  const [selected, setSelected] = useState<{ day: Day; view: 'preview' | 'details' | 'record' }>();
  const { dates, weeks } = calendarLayout(days, holidays, timeOff, t('unnamed'));
  const preview = (day: Day, open: boolean) => {
    setSelected((current) => {
      if (current && current.view !== 'preview') return current;
      if (open) return { day, view: 'preview' };
      return current?.day === day ? undefined : current;
    });
  };
  const record = (day: Day) => setSelected({ day, view: 'record' });
  const close = () => setSelected(undefined);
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
        {weeks.map(({ cells, bars }) => (
          <div
            key={cells[0]?.day}
            className="col-span-full grid min-h-20 grid-cols-7 border-t border-border sm:min-h-28"
          >
            {cells.map(({ day, hidden, shown }, column) => {
              const label = dateLabel(day);
              const slotLabel = ({ name, kind }: Slot) =>
                kind === 'pending' ? `${name} (${tc('timeOffStatus.pending')})` : name;
              const more = hidden.length ? t('more', { count: hidden.length }) : '';
              const button = (
                <button
                  key={day}
                  type="button"
                  aria-label={[label, ...shown.map(slotLabel), more].filter(Boolean).join(', ')}
                  aria-description={more ? hidden.map(slotLabel).join(', ') : undefined}
                  aria-current={day === today ? 'date' : undefined}
                  aria-haspopup="dialog"
                  style={{ gridColumn: column + 1 }}
                  className={cn(
                    'row-start-1 flex min-w-0 cursor-pointer flex-col justify-between border-border p-1 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:p-1.5',
                    column !== 0 && 'border-l',
                    isWeekend(day) && 'bg-muted/30',
                    !day.startsWith(month) && 'text-muted-foreground',
                  )}
                  onClick={() => setSelected({ day, view: 'details' })}
                  onContextMenu={(event) => {
                    if (event.shiftKey) return;
                    event.preventDefault();
                    record(day);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                    event.preventDefault();
                    record(day);
                  }}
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
                  {more && (
                    <span className="font-medium text-muted-foreground sm:px-1.5">
                      <span className="sm:hidden">+{hidden.length}</span>
                      <span className="hidden sm:inline">{more}</span>
                    </span>
                  )}
                </button>
              );
              if (!more) return button;
              return (
                <HoverCard
                  key={day}
                  open={selected?.view === 'preview' && selected.day === day}
                  onOpenChange={(open) => preview(day, open)}
                  card={<DayOverflow label={label} slots={hidden} />}
                >
                  {button}
                </HoverCard>
              );
            })}
            <div
              aria-hidden
              className={cn(
                'pointer-events-none col-span-full row-start-1 grid auto-rows-5 grid-cols-7 content-start gap-y-0.5 pt-7.5 sm:gap-y-1 sm:pt-8.5',
                cells.some(({ hidden }) => hidden.length > 0) ? 'pb-6 sm:pb-7' : 'pb-1 sm:pb-1.5',
              )}
            >
              {bars.map((bar) => (
                <CalendarBar key={`${bar.slot.key}:${bar.column}`} bar={bar} />
              ))}
            </div>
          </div>
        ))}
      </div>
      {selected?.view === 'details' && (
        <DayDetails
          label={dateLabel(selected.day)}
          slots={[...(dates.get(selected.day)?.values() ?? [])]}
          onRecord={() => record(selected.day)}
          onClose={close}
        />
      )}
      {selected?.view === 'record' && <RequestDialog day={selected.day} onClose={close} />}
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
