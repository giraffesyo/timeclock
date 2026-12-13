import { useContext } from 'react';
import { cn } from '@/lib/cn';
import { HoursFormatContext } from '@/lib/hours-format';
import { decimalHours, hoursMinutes } from '@/lib/time';

/** Hours in a column, decimal or as hours and minutes (8:30): zero is quiet, so the eye lands on real time. */
export function Hours({ value, className, strong }: { value: number; className?: string; strong?: boolean }) {
  const format = useContext(HoursFormatContext);
  const { hours, minutes } = hoursMinutes(value * 3600000);
  return (
    <span className={cn('tabular', value === 0 ? 'text-muted-foreground/60' : strong && 'font-semibold', className)}>
      {format === 'clock' ? (
        <time dateTime={`PT${hours}H${minutes}M`}>{`${hours}:${String(minutes).padStart(2, '0')}`}</time>
      ) : (
        decimalHours(value)
      )}
    </span>
  );
}
