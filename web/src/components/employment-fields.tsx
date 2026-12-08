import { AddIcon, CloseIcon } from '@parallelworks/ui/icons';
import { useFormatter, useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { controlClass } from '@/components/field';
import { type EmploymentPeriod, employmentProblem } from '@/lib/employment';
import { dayToDate } from '@/lib/time';

/** A stint as typed: either day may still be empty. */
export interface DraftPeriod {
  key: number;
  started: string;
  lastDay: string;
}

let nextKey = 0;
const draft = (started = '', lastDay = ''): DraftPeriod => ({ key: nextKey++, started, lastDay });

/** A person's stints to edit; someone with none starts with one empty row, to fill in or leave. */
export const toDrafts = (periods: EmploymentPeriod[]): DraftPeriod[] =>
  periods.length ? periods.map((p) => draft(p.started, p.lastDay ?? '')) : [draft()];

/** The stints to save: rows left wholly empty are dropped. */
export const fromDrafts = (drafts: DraftPeriod[]): EmploymentPeriod[] =>
  drafts
    .filter((d) => d.started || d.lastDay)
    .map((d) => ({ started: d.started, lastDay: d.lastDay || null }))
    .sort((a, b) => a.started.localeCompare(b.started));

/** Whether the drafts can be saved. */
export const draftsValid = (drafts: DraftPeriod[]) =>
  employmentProblem(drafts.filter((d) => d.started || d.lastDay)) === null;

/** When someone worked here: a row a stint, so a rehire is one more row. */
export function EmploymentFields({
  value,
  onChange,
  hint,
}: {
  value: DraftPeriod[];
  onChange: (next: DraftPeriod[]) => void;
  hint: string;
}) {
  const t = useTranslations('settings.people.employment');
  const problem = employmentProblem(value.filter((d) => d.started || d.lastDay));
  const change = (key: number, patch: Partial<DraftPeriod>) =>
    onChange(value.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-sm font-medium">{t('legend')}</legend>
      {value.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
          <span className="text-xs text-muted-foreground" aria-hidden>
            {t('started')}
          </span>
          <span className="text-xs text-muted-foreground" aria-hidden>
            {t('lastDay')}
          </span>
          <span />
          {value.map((d, i) => (
            <div key={d.key} className="contents">
              <input
                type="date"
                className={controlClass}
                aria-label={t('startedLabel', { n: i + 1 })}
                value={d.started}
                onChange={(e) => change(d.key, { started: e.target.value })}
              />
              <input
                type="date"
                className={controlClass}
                aria-label={t('lastDayLabel', { n: i + 1 })}
                value={d.lastDay}
                min={d.started || undefined}
                onChange={(e) => change(d.key, { lastDay: e.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('remove', { n: i + 1 })}
                onClick={() => onChange(value.filter((x) => x.key !== d.key))}
              >
                <CloseIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <Button size="sm" variant="ghost" icon={<AddIcon aria-hidden />} onClick={() => onChange([...value, draft()])}>
        {t('add')}
      </Button>
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {t(`problems.${problem}`)}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{value.length ? hint : t('none')}</p>
      )}
    </fieldset>
  );
}

/** A person's stints in a line, as "Jun 5, 2023 – Dec 20, 2024; since Jul 7, 2025". */
export function useEmploymentText() {
  const t = useTranslations('settings.people.employment');
  const format = useFormatter();
  const opts = { month: 'short', day: 'numeric', year: 'numeric' } as const;
  return (periods: EmploymentPeriod[]) =>
    periods.length === 0
      ? null
      : periods
          .map((p) =>
            p.lastDay
              ? format.dateTimeRange(dayToDate(p.started), dayToDate(p.lastDay), opts)
              : t('since', { date: format.dateTime(dayToDate(p.started), opts) }),
          )
          .join('; ');
}
