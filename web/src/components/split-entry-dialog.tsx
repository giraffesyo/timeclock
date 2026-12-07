import { Modal, ModalDescription, ModalTitle } from '@parallelworks/ui';
import { DateTime } from 'luxon';
import { type CSSProperties, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { ErrorNote } from '@/components/page';
import { type Entry, useSplitEntry } from '@/lib/queries';
import { projectHue } from '@/lib/timeline';
import { useZone } from '@/lib/zone';

// The server stores microseconds; Date and native time fields stop at milliseconds.
function micros(iso: string) {
  const fraction = /\.(\d+)/.exec(iso)?.[1] ?? '';
  return BigInt(Date.parse(iso)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3, 6));
}

function pointFields(point: bigint, zone: string) {
  const fraction = ((point % 1000n) + 1000n) % 1000n;
  const local = DateTime.fromMillis(Number((point - fraction) / 1000n), { zone });
  const iso = local.toUTC().toISO();
  if (!iso) return null;
  return {
    iso: iso.replace('Z', `${fraction.toString().padStart(3, '0')}Z`),
    date: local.toISODate() ?? '',
    time: local.toFormat(local.millisecond ? 'HH:mm:ss.SSS' : local.second ? 'HH:mm:ss' : 'HH:mm'),
    offset: local.offset,
  };
}

type Props = { entry: Entry; onClose: () => void };

export function SplitEntryDialog(props: Props) {
  const zone = useZone(props.entry.personId);
  return <SplitForm key={`${props.entry.id}/${zone}`} {...props} zone={zone} />;
}

function SplitForm({ entry, onClose, zone }: Props & { zone: string }) {
  const t = useTranslations('splitEntry');
  const tc = useTranslations('common');
  const format = useFormatter();
  const split = useSplitEntry();
  const id = useId();
  const start = micros(entry.startedAt);
  const end = entry.endedAt ? micros(entry.endedAt) : start;
  const span = end - start;
  const middle = start + span / 2n;
  const [precise, setPrecise] = useState(() => pointFields(middle, zone));
  const [date, setDate] = useState(precise?.date ?? '');
  const [time, setTime] = useState(precise?.time ?? '');
  const [offset, setOffset] = useState(precise?.offset);
  const [submitted, setSubmitted] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const grab = useRef<{ y: number; point: bigint } | null>(null);

  const inside = (iso: string) => {
    const point = micros(iso);
    return start < point && point < end;
  };
  const wall = `${date}T${time}`;
  const local = DateTime.fromISO(wall, { zone });
  // A time skipped by the clocks is normalized by Luxon; don't split at a time the user didn't choose.
  const localIso = local.toISO({ includeOffset: false });
  const possible =
    localIso && localIso === DateTime.fromISO(wall, { zone: 'utc' }).toISO({ includeOffset: false })
      ? local.getPossibleOffsets().flatMap((instant) => {
          // Keep sub-millisecond precision when the date and time were left alone.
          const iso =
            precise && date === precise.date && time === precise.time && instant.offset === precise.offset
              ? precise.iso
              : instant.toUTC().toISO();
          return iso && inside(iso) ? [{ instant, iso }] : [];
        })
      : [];
  const selected = possible.find(({ instant }) => instant.offset === offset) ?? possible[0];
  const splitAt = selected?.iso;
  const point = splitAt ? micros(splitAt) : middle;
  const unavailable = entry.locked || !entry.endedAt || span < 2n;
  const invalid = submitted && !splitAt;
  const step = span >= 600_000_000n ? 60_000_000n : span >= 10_000_000n ? 1_000_000n : span >= 10_000n ? 1000n : 1n;
  const clearError = () => {
    if (split.isError) split.reset();
  };
  const choose = (at: bigint) => {
    const fields = pointFields(at <= start ? start + 1n : at >= end ? end - 1n : at, zone);
    if (!fields) return;
    setPrecise(fields);
    setDate(fields.date);
    setTime(fields.time);
    setOffset(fields.offset);
    clearError();
  };
  const stamp = (at: bigint) => new Date(Math.floor(Number(at) / 1000));
  const startLocal = DateTime.fromJSDate(stamp(start), { zone });
  const endLocal = DateTime.fromJSDate(stamp(end), { zone });
  const showDay = !startLocal.hasSame(endLocal, 'day');
  const showOffset = startLocal.offset !== endLocal.offset;
  const clockOptions = {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    second: span < 60_000_000n || time.length > 5 ? '2-digit' : undefined,
    month: showDay ? 'short' : undefined,
    day: showDay ? 'numeric' : undefined,
    timeZoneName: showOffset ? 'short' : undefined,
  } as const;
  const range = (from: bigint, to: bigint) =>
    showOffset
      ? t('range', { start: format.dateTime(stamp(from), clockOptions), end: format.dateTime(stamp(to), clockOptions) })
      : format.dateTimeRange(stamp(from), stamp(to), clockOptions);
  const duration = (us: bigint) => {
    if (us < 1_000_000n)
      return t('seconds', { seconds: format.number(Number(us) / 1_000_000, { maximumFractionDigits: 6 }) });
    const seconds = us / 1_000_000n;
    const digits = (value: bigint, minimumIntegerDigits = 2) =>
      format.number(Number(value), { minimumIntegerDigits, useGrouping: false });
    return t('duration', {
      hours: digits(seconds / 3600n, 1),
      minutes: digits((seconds / 60n) % 60n),
      seconds: digits(seconds % 60n),
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!split.isPending}
      className="max-h-full w-[27rem] max-w-full overflow-y-auto p-4"
    >
      <ModalTitle className="text-base font-semibold">{t('title')}</ModalTitle>
      <ModalDescription className="mt-1 text-sm text-muted-foreground">{t('description')}</ModalDescription>
      {entry.endedAt && (
        <p className="mt-3 text-sm text-muted-foreground tabular-nums">
          {format.dateTimeRange(new Date(entry.startedAt), new Date(entry.endedAt), {
            timeZone: zone,
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName: 'short',
            ...(end - start < 60_000_000n && { second: '2-digit' }),
          })}
        </p>
      )}
      <form
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          if (unavailable || split.isPending) return;
          setSubmitted(true);
          if (!splitAt) return;
          try {
            await split.mutateAsync({ id: entry.id, splitAt });
            onClose();
          } catch {
            // Show the API error without losing the chosen time.
          }
        }}
      >
        {!unavailable && (
          <div className="split-preview mt-4">
            <div
              ref={rail}
              className="split-rail"
              style={
                {
                  '--split-position': `${(Number(point - start) / Number(span)) * 100}%`,
                  '--split-hue': entry.projectId ? projectHue(entry.projectId) : 0,
                  '--split-chroma': entry.projectId ? 1 : 0,
                } as CSSProperties
              }
            >
              <div className="split-block" aria-hidden="true" />
              <div
                className="split-grip"
                role="slider"
                tabIndex={split.isPending ? -1 : 0}
                aria-label={t('position')}
                aria-describedby={`${id}-drag`}
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round((Number(point - start) / Number(span)) * 100)}
                aria-valuetext={format.dateTime(stamp(point), clockOptions)}
                aria-disabled={split.isPending || undefined}
                onKeyDown={(event) => {
                  if (split.isPending) return;
                  const targets: Record<string, bigint> = {
                    ArrowUp: point - step,
                    ArrowLeft: point - step,
                    ArrowDown: point + step,
                    ArrowRight: point + step,
                    Home: start + step,
                    End: end - step,
                  };
                  const target = Object.hasOwn(targets, event.key) ? targets[event.key] : undefined;
                  if (target === undefined) return;
                  event.preventDefault();
                  choose(target);
                }}
                onPointerDown={(event) => {
                  if (split.isPending || event.button !== 0 || !event.isPrimary) return;
                  event.preventDefault();
                  event.currentTarget.focus({ preventScroll: true });
                  grab.current = { y: event.clientY, point };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  if (!grab.current || !event.currentTarget.hasPointerCapture(event.pointerId) || split.isPending)
                    return;
                  const height = rail.current?.clientHeight;
                  if (!height) return;
                  const steps = Math.round(((event.clientY - grab.current.y) / height) * (Number(span) / Number(step)));
                  choose(grab.current.point + BigInt(steps) * step);
                }}
                onLostPointerCapture={() => {
                  grab.current = null;
                }}
              >
                <span className="split-grip-mark">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m7 6 3-3 3 3M5 10h10m-8 4 3 3 3-3" />
                  </svg>
                </span>
              </div>
            </div>
            <div className="split-parts">
              <div className="split-part">
                <span className="text-sm text-muted-foreground">{t('first')}</span>
                <strong className="font-semibold tabular-nums">{splitAt ? duration(point - start) : '—'}</strong>
                {splitAt && <span className="text-sm text-muted-foreground tabular-nums">{range(start, point)}</span>}
              </div>
              <div className="split-part">
                <span className="text-sm text-muted-foreground">{t('second')}</span>
                <strong className="font-semibold tabular-nums">{splitAt ? duration(end - point) : '—'}</strong>
                {splitAt && <span className="text-sm text-muted-foreground tabular-nums">{range(point, end)}</span>}
              </div>
            </div>
          </div>
        )}
        {!unavailable && (
          <p id={`${id}-drag`} className="mt-2 text-xs text-muted-foreground">
            {t('drag')}
          </p>
        )}
        {!unavailable && (
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">
            <label className="flex flex-col gap-1 text-sm">
              {t('date')}
              <input
                type="date"
                className="entry-day"
                value={date}
                disabled={split.isPending}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-error` : undefined}
                onChange={(event) => {
                  setDate(event.target.value);
                  clearError();
                }}
                required
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t('time')}
              <input
                type="time"
                className="entry-time min-w-32"
                step={
                  precise?.time.includes('.') || time.includes('.')
                    ? 0.001
                    : span < 60_000_000n || time.length > 5
                      ? 1
                      : 60
                }
                value={time}
                disabled={split.isPending}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-error` : undefined}
                onChange={(event) => {
                  setTime(event.target.value);
                  clearError();
                }}
                required
              />
            </label>
            {selected && possible.length > 1 && (
              <label className="flex flex-col gap-1 text-sm">
                {t('offset')}
                <select
                  className="entry-day"
                  value={selected.instant.offset}
                  disabled={split.isPending}
                  onChange={(event) => {
                    setOffset(Number(event.target.value));
                    clearError();
                  }}
                >
                  {possible.map(({ instant }) => (
                    <option key={instant.offset} value={instant.offset}>
                      {t('offsetValue', { offset: instant.toFormat('ZZ') })}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {(unavailable || invalid) && (
          <p id={`${id}-error`} role="alert" className="mt-3 text-sm text-danger">
            {t(unavailable ? 'unavailable' : 'invalid')}
          </p>
        )}
        {split.isError && <ErrorNote className="mt-3" context={t('failed')} error={split.error} />}
        <div className="mt-4 flex justify-end gap-2">
          <Button disabled={split.isPending} onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={unavailable} loading={split.isPending}>
            {t('submit')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
