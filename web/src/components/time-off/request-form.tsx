import { Modal, ModalTitle, toast } from '@parallelworks/ui';
import { CheckIcon, CloseIcon } from '@parallelworks/ui/icons';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { FULL_DAY } from '@/components/days-off';
import { controlClass, Field } from '@/components/field';
import { ErrorNote } from '@/components/page';
import { Segmented } from '@/components/segmented';
import { employedOn } from '@/lib/employment';
import { type TimeOff, useHolidays, useRequestTimeOff, useTimeOffTypes } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, type Day, daysBetween } from '@/lib/time';
import { holidaysOn, isWeekend, MAX_REQUEST_DAYS, useDayLabel, useHoursText } from './runs';

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** What the form would record, or why it can't. */
type Plan =
  | {
      ok: true;
      /** Each day to record, with its hours: what was asked, less what a company holiday pays them that day. */
      days: { day: Day; hours: number }[];
      skipped: number;
      /** The days a company holiday pays some or all of, and how many of the hours asked it pays. */
      covered: Day[];
      coveredHours: number;
    }
  | { ok: false; reason: 'invalidDates' | 'invalidOrder' | 'invalidTimes' | 'tooLong' | 'noDays' | 'paidByHolidays' };

/** An HH:mm time input's value as minutes after midnight; NaN when it isn't one. */
function minutesOf(time: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

/** The time from start to end, in hours to two places as the server keeps them; NaN unless it ends after it starts. */
function between(start: string, end: string): number {
  const minutes = minutesOf(end) - minutesOf(start);
  return minutes > 0 ? Math.round((minutes / 60) * 100) / 100 : Number.NaN;
}

/** As the server records it: a holiday that pays them already pays its hours, so a day off takes only the rest. */
function plan(from: string, to: string, hours: number, weekends: boolean, holidayPays: (day: Day) => number): Plan {
  if (!isDay(from) || !isDay(to)) return { ok: false, reason: 'invalidDates' };
  if (to < from) return { ok: false, reason: 'invalidOrder' };
  // Checked before listing the days, so a mistyped year doesn't walk centuries.
  if (to >= addDays(from, MAX_REQUEST_DAYS)) return { ok: false, reason: 'tooLong' };
  if (!(hours > 0 && hours <= 24)) return { ok: false, reason: 'invalidTimes' };
  const all = daysBetween(from, to);
  const asked = weekends ? all : all.filter((d) => !isWeekend(d));
  if (asked.length === 0) return { ok: false, reason: 'noDays' };
  const days: { day: Day; hours: number }[] = [];
  const covered: Day[] = [];
  let coveredHours = 0;
  for (const day of asked) {
    const paid = holidayPays(day);
    if (paid > 0) {
      covered.push(day);
      coveredHours += Math.min(hours, paid);
    }
    const rest = Math.round((hours - paid) * 100) / 100;
    if (rest > 0) days.push({ day, hours: rest });
  }
  if (days.length === 0) return { ok: false, reason: 'paidByHolidays' };
  return { ok: true, days, skipped: all.length - asked.length, covered, coveredHours };
}

/** Segmented while the choices fit side by side; a list beyond that. */
const SIDE_BY_SIDE = 2;

export function RequestDialog({ day, onClose }: { day: Day; onClose: () => void }) {
  const t = useTranslations('timeOff.request');
  const ui = useTranslations('ui.common');
  const request = useRequestTimeOff();
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!request.isPending}
      className="max-h-full w-[52rem] max-w-full overflow-y-auto p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <ModalTitle className="text-base font-semibold">{t('title')}</ModalTitle>
        <Button variant="ghost" aria-label={ui('close')} onClick={onClose} disabled={request.isPending}>
          <CloseIcon aria-hidden />
        </Button>
      </div>
      <RequestForm request={request} day={day} onRecorded={onClose} />
    </Modal>
  );
}

/** Records time off of one of the workspace's types on a run of days, showing the total before it's sent. */
export function RequestForm({
  request,
  day,
  onRecorded,
}: {
  request: ReturnType<typeof useRequestTimeOff>;
  day?: Day;
  onRecorded?: () => void;
}) {
  const t = useTranslations('timeOff.request');
  const tc = useTranslations('common');
  const format = useFormatter();
  const hoursText = useHoursText();
  const dayLabel = useDayLabel();
  const { today, settings, person } = useSession();
  const types = useTimeOffTypes();
  const holidays = useHolidays();
  const offered = (types.data ?? []).filter((type) => !type.archived);
  const [chosen, setChosen] = useState('');
  // The first type offered until one is chosen, or when the one chosen stops being offered.
  const typeId = offered.some((type) => type.id === chosen) ? chosen : (offered[0]?.id ?? '');
  const typeName = offered.find((type) => type.id === typeId)?.name ?? '';
  const [from, setFrom] = useState<Day>(day ?? today);
  const [to, setTo] = useState<Day>(day ?? today);
  // A day off is a full day's hours; part of one is the time between when it starts and ends.
  const [allDay, setAllDay] = useState(true);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('17:00');
  const hours = allDay ? FULL_DAY : between(startTime, endTime);
  const [weekends, setWeekends] = useState(() => !!day && isWeekend(day));
  const [note, setNote] = useState('');
  const confirmation = (items: TimeOff[]) => {
    const total = hoursText(items.reduce((sum, r) => sum + r.hours, 0));
    const pending = items.some((r) => r.status === 'pending');
    return t(pending ? 'donePending' : 'doneRecorded', { count: items.length, total });
  };
  const clearResult = () => {
    if (request.isSuccess || request.isError) request.reset();
  };

  // What a company holiday pays on each day, where it pays them: only then does it pay part of the time off.
  const holidayHours = new Map<Day, number>();
  for (const h of holidays.data ?? []) {
    for (const d of h.days ?? []) holidayHours.set(d.day, d.hours);
  }
  const holidayPays = (day: Day) => (person.holidayPay && employedOn(person, day) ? (holidayHours.get(day) ?? 0) : 0);
  const planned = plan(from, to, hours, weekends, holidayPays);
  const total = planned.ok ? planned.days.reduce((sum, d) => sum + d.hours, 0) : 0;

  // The holidays that pay part of what was asked, in words, and how much of it they pay.
  const paying = planned.ok
    ? holidaysOn(planned.covered, holidays.data ?? []).map((h) => ({
        name: h.name,
        days: dayLabel.range(h.first, h.last),
      }))
    : [];
  const [only] = paying;
  const paidHours = planned.ok ? hoursText(planned.coveredHours) : '';
  const holidayNote =
    paying.length > 1
      ? t('holidaysPay', { hours: paidHours, list: format.list(paying.map((h) => t('holidayNamed', h))) })
      : only
        ? t('holidayPays', { ...only, hours: paidHours })
        : null;

  return (
    <form
      className="space-y-3"
      onChange={clearResult}
      onSubmit={(e) => {
        e.preventDefault();
        if (!planned.ok || !typeId) return;
        request.mutate(
          {
            typeId,
            from,
            to,
            ...(allDay ? { hours } : { startTime, endTime }),
            weekends,
            note: note.trim() || undefined,
          },
          {
            onSuccess: ({ timeOff }) => {
              setNote('');
              if (onRecorded) {
                toast.success(confirmation(timeOff ?? []));
                onRecorded();
              }
            },
          },
        );
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {offered.length <= SIDE_BY_SIDE ? (
          // A few choices: all in view. Not a Field: its label would forward a click to the first.
          <div className="col-span-2 text-sm sm:col-span-1">
            <span className="mb-1 block font-medium">{t('kind')}</span>
            <Segmented<string>
              label={t('kind')}
              value={typeId}
              onChange={(value) => {
                setChosen(value);
                clearResult();
              }}
              options={offered.map((type) => ({ value: type.id, label: type.name }))}
            />
          </div>
        ) : (
          <Field label={t('kind')} className="col-span-2 sm:col-span-1">
            <select className={controlClass} value={typeId} onChange={(e) => setChosen(e.target.value)}>
              {offered.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t('from')}>
          <input
            type="date"
            required
            className={`${controlClass} w-full`}
            value={from}
            onChange={(e) => {
              const next = e.target.value;
              // The last day follows the first until it's set apart, and never falls before it.
              if (to === from || to < next) setTo(next);
              setFrom(next);
            }}
          />
        </Field>
        <Field label={t('to')}>
          <input
            type="date"
            required
            min={from}
            className={`${controlClass} w-full`}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </Field>
      </div>
      {/* Several controls under one name. Not a Field: its label would forward a click to the first. */}
      <fieldset className="min-w-0 text-sm">
        <legend className="mb-1 block font-medium">{t('time')}</legend>
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={allDay}
              onChange={(e) => setAllDay(e.target.checked)}
            />
            {t('allDay')}
          </label>
          {!allDay && (
            <div className="flex items-center gap-1.5">
              <input
                type="time"
                required
                aria-label={t('startTime')}
                className={`${controlClass} tabular w-auto`}
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
              <span aria-hidden className="text-muted-foreground">
                –
              </span>
              <input
                type="time"
                required
                aria-label={t('endTime')}
                className={`${controlClass} tabular w-auto`}
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </div>
          )}
          {hours > 0 && <span className="tabular font-medium">{tc('hours', { hours: hoursText(hours) })}</span>}
        </div>
      </fieldset>
      <Field label={tc('note')}>
        <input
          className={`${controlClass} w-full`}
          value={note}
          maxLength={2000}
          placeholder={t('notePlaceholder')}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={weekends}
          onChange={(e) => setWeekends(e.target.checked)}
        />
        {t('weekends')}
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <p className="text-sm" aria-live="polite">
          {planned.ok ? (
            <>
              <span className="tabular font-medium">
                {planned.covered.length > 0
                  ? t('previewLessHolidays', { count: planned.days.length, total: hoursText(total), kind: typeName })
                  : t('preview', {
                      count: planned.days.length,
                      hours: hoursText(hours),
                      total: hoursText(total),
                      kind: typeName,
                    })}
              </span>
              {planned.skipped > 0 && (
                <span className="text-muted-foreground"> · {t('previewSkipped', { count: planned.skipped })}</span>
              )}
              {/* In the text's own color, not muted: it bears on what those days pay. */}
              {holidayNote && <span> · {holidayNote}</span>}
            </>
          ) : (
            <span className="text-muted-foreground">
              {planned.reason === 'tooLong' ? t('tooLong', { max: MAX_REQUEST_DAYS }) : t(planned.reason)}
            </span>
          )}
        </p>
        <Button type="submit" variant="primary" disabled={!planned.ok || !typeId} loading={request.isPending}>
          {settings.approveTimeOff ? t('submitForApproval') : t('submit')}
        </Button>
      </div>
      {request.isError && <ErrorNote context={t('failed')} error={request.error} />}
      {request.isSuccess && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-success-subtle px-3 py-2 text-sm text-success">
          <CheckIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {confirmation(request.data.timeOff ?? [])}
        </p>
      )}
    </form>
  );
}
