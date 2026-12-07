import { Modal, ModalDescription, ModalTitle } from '@parallelworks/ui';
import { DateTime } from 'luxon';
import { useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { ErrorNote } from '@/components/page';
import { type Entry, useSplitEntry } from '@/lib/queries';
import { useZone } from '@/lib/zone';

// The server stores microseconds; Date and native time fields stop at milliseconds.
function micros(iso: string) {
  const fraction = /\.(\d+)/.exec(iso)?.[1] ?? '';
  return BigInt(Date.parse(iso)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3, 6));
}

function midpoint(start: bigint, end: bigint, zone: string) {
  if (end - start < 2n) return null;
  const point = start + (end - start) / 2n;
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
  const [initial] = useState(() => midpoint(start, end, zone));
  const [date, setDate] = useState(initial?.date ?? '');
  const [time, setTime] = useState(initial?.time ?? '');
  const [offset, setOffset] = useState(initial?.offset);
  const [submitted, setSubmitted] = useState(false);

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
          // Keep the exact midpoint when its date and time were left alone.
          const iso =
            initial && date === initial.date && time === initial.time && instant.offset === initial.offset
              ? initial.iso
              : instant.toUTC().toISO();
          return iso && inside(iso) ? [{ instant, iso }] : [];
        })
      : [];
  const selected = possible.find(({ instant }) => instant.offset === offset) ?? possible[0];
  const splitAt = selected?.iso;
  const unavailable = entry.locked || !entry.endedAt || end - start < 2n;
  const invalid = submitted && !splitAt;
  const clearError = () => {
    if (split.isError) split.reset();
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
        <p className="mt-3 text-sm font-medium tabular-nums">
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
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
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
                step={initial?.time.includes('.') ? 0.001 : end - start < 60_000_000n || time.length > 5 ? 1 : 60}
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
