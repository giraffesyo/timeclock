import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Switch } from '@/components/settings/switch';
import { Chip } from '@/components/status';
import type { Day } from '@/lib/time';

/** A report's table: dense, and scrolling sideways inside its panel on a narrow screen. */
export function ReportTable({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={`w-full border-collapse text-sm ${className ?? ''}`}>{children}</table>
    </div>
  );
}

export const th = 'px-4 py-2 text-left text-xs font-medium whitespace-nowrap text-muted-foreground';
export const thNum = `${th} text-right`;
export const td = 'px-4 py-2 align-top';
export const tdNum = `${td} text-right whitespace-nowrap`;
export const rowLine = 'border-t border-border';

export const textLink = 'font-medium underline decoration-border underline-offset-2 hover:decoration-foreground';

/** A link to a person's timesheet for the pay period containing a day. */
export function TimesheetLink({
  person,
  day,
  children,
  className = textLink,
  label,
}: {
  person: string;
  day: Day;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <Link to="/timesheet" search={{ person, day }} className={className} aria-label={label}>
      {children}
    </Link>
  );
}

/** A former employee's row, dimmed so the eye lands on who is still here. */
export const formerRow = 'opacity-60';

/** Shows or hides former employees in a report: a switch, with how many there are. Nothing when there are none. */
export function FormerSwitch({
  count,
  value,
  onChange,
}: {
  count: number;
  value: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useTranslations('reports.former');
  if (count === 0) return null;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control, and names itself
    <label className="flex h-8 cursor-pointer items-center gap-2 text-sm">
      <Switch value={value} onChange={onChange} label={t('show')} />
      {t('count', { count })}
    </label>
  );
}

/** Marks someone no longer active, beside their name. */
export function FormerChip() {
  const t = useTranslations('reports.former');
  return <Chip tone="neutral">{t('inactive')}</Chip>;
}
