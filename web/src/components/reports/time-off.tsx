import { Avatar } from '@parallelworks/ui';
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon } from '@parallelworks/ui/icons';
import { useTranslations } from 'use-intl';
import { apiUrl } from '@/api/client';
import { Button, buttonClass } from '@/components/button';
import { Hours } from '@/components/hours';
import { Empty, ErrorNote, Loading, Panel, Refreshing } from '@/components/page';
import { PersonIdentity } from '@/components/person-identity';
import { Switch } from '@/components/settings/switch';
import { Chip } from '@/components/status';
import { cn } from '@/lib/cn';
import { type TimeOffTotals, usePeople, useTimeOffReport, useTimeOffTypes } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { ReportTable, rowLine, td, tdNum, th, thNum } from './shared';

interface PersonRow {
  id: string;
  name: string;
  active: boolean;
  /** Hours taken, by type. */
  taken: Map<string, number>;
  total: number;
  booked: number;
  pending: number;
}

/** A row per person, in the order the API sends. */
function byPerson(rows: TimeOffTotals[]): PersonRow[] {
  const people = new Map<string, PersonRow>();
  for (const r of rows) {
    let p = people.get(r.personId);
    if (!p) {
      p = { id: r.personId, name: r.personName, active: r.active, taken: new Map(), total: 0, booked: 0, pending: 0 };
      people.set(r.personId, p);
    }
    p.taken.set(r.typeId, (p.taken.get(r.typeId) ?? 0) + r.taken);
    p.total += r.taken;
    p.booked += r.booked;
    p.pending += r.pending;
  }
  return [...people.values()];
}

/**
 * Each person's time off over a calendar year, by type: what they took up to
 * today, what's booked after it, and what waits for a decision. People no
 * longer active are left out unless asked for, and dimmed when shown.
 */
export function TimeOffReport({
  year,
  onYear,
  former,
  onFormer,
}: {
  year?: number;
  onYear: (year: number | undefined) => void;
  former: boolean;
  onFormer: (on: boolean) => void;
}) {
  const t = useTranslations('reports.timeOff');
  const { today, admin, manager } = useSession();
  const thisYear = Number(today.slice(0, 4));
  // Next year too, for time off already booked in it.
  const shown = year && year <= thisYear + 1 ? year : thisYear;
  const from = `${shown}-01-01`;
  const to = `${shown}-12-31`;
  const report = useTimeOffReport(from, to);
  const types = useTimeOffTypes();
  const people = usePeople(admin || manager);
  const showYear = (y: number) => onYear(y === thisYear ? undefined : y);

  // The profile card where the directory has them; their name and initials otherwise.
  const who = (id: string, name: string) => {
    const person = people.data?.find((p) => p.id === id);
    return person ? (
      <PersonIdentity person={person} people={people.data ?? []} />
    ) : (
      <span className="flex items-center gap-2">
        <Avatar name={name} size="sm" className="shrink-0" />
        {name}
      </span>
    );
  };

  const all = report.data ?? [];
  const formerCount = new Set(all.filter((r) => !r.active).map((r) => r.personId)).size;
  // Their types' columns go with them.
  const rows = former ? all : all.filter((r) => r.active);
  const used = new Set(rows.map((r) => r.typeId));
  // The workspace's order of types, then any it no longer lists.
  const columns = [
    ...(types.data ?? []).filter((ty) => used.has(ty.id)).map((ty) => ({ id: ty.id, name: ty.name })),
    ...[...new Map(rows.map((r) => [r.typeId, r.typeName]))]
      .filter(([id]) => !types.data?.some((ty) => ty.id === id))
      .map(([id, name]) => ({ id, name })),
  ];
  const list = byPerson(rows);
  const sum = (pick: (p: PersonRow) => number) => list.reduce((n, p) => n + pick(p), 0);

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" aria-label={t('previousYear')} onClick={() => showYear(shown - 1)}>
              <ChevronLeftIcon aria-hidden />
            </Button>
            <h2 className="tabular min-w-14 text-center text-sm font-semibold">{shown}</h2>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('nextYear')}
              disabled={shown > thisYear}
              onClick={() => showYear(shown + 1)}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
            {shown !== thisYear && (
              <Button variant="outline" size="sm" className="ml-1" onClick={() => showYear(thisYear)}>
                {t('thisYear')}
              </Button>
            )}
          </div>
          {formerCount > 0 && (
            // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control, and names itself
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Switch value={former} onChange={onFormer} label={t('showFormer')} />
              {t('formerCount', { count: formerCount })}
            </label>
          )}
          <a
            href={apiUrl('/reports/time-off.csv', { from, to, former: former ? undefined : 'false' })}
            download
            className={buttonClass('outline', 'md', 'ml-auto')}
          >
            <DownloadIcon aria-hidden />
            {t('export')}
          </a>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">{admin ? t('scopeAll') : t('scopeReports')}</p>
      </Panel>

      {report.isError ? (
        <ErrorNote context={t('loadFailed')} error={report.error} />
      ) : report.isPending ? (
        <Loading />
      ) : list.length === 0 ? (
        <Panel flush>
          <Empty>{formerCount > 0 ? t('emptyActive', { year: shown }) : t('empty', { year: shown })}</Empty>
        </Panel>
      ) : (
        <Refreshing stale={report.isPlaceholderData}>
          <Panel flush>
            <ReportTable>
              <thead>
                <tr>
                  <th scope="col" className={th}>
                    {t('columns.person')}
                  </th>
                  {columns.map((c) => (
                    <th key={c.id} scope="col" className={thNum}>
                      {c.name}
                    </th>
                  ))}
                  <th scope="col" className={thNum}>
                    {t('columns.total')}
                  </th>
                  <th scope="col" className={thNum}>
                    {t('columns.booked')}
                  </th>
                  <th scope="col" className={thNum}>
                    {t('columns.pending')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  // Centered: the name's profile button is taller than a line of text.
                  // Someone no longer here is dimmed, so the eye lands on who is.
                  <tr key={p.id} className={cn(rowLine, '[&>*]:align-middle', !p.active && 'opacity-60')}>
                    <th scope="row" className={`${td} min-w-44 text-left font-normal`}>
                      <span className="flex flex-wrap items-center gap-2">
                        {who(p.id, p.name)}
                        {!p.active && <Chip tone="neutral">{t('inactive')}</Chip>}
                      </span>
                    </th>
                    {columns.map((c) => (
                      <td key={c.id} className={tdNum}>
                        <Hours value={p.taken.get(c.id) ?? 0} />
                      </td>
                    ))}
                    <td className={tdNum}>
                      <Hours value={p.total} strong />
                    </td>
                    <td className={tdNum}>
                      <Hours value={p.booked} />
                    </td>
                    <td className={tdNum}>
                      <Hours value={p.pending} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border">
                  <th scope="row" className={`${td} text-left font-semibold`}>
                    {t('columns.totals')}
                  </th>
                  {columns.map((c) => (
                    <td key={c.id} className={tdNum}>
                      <Hours value={sum((p) => p.taken.get(c.id) ?? 0)} strong />
                    </td>
                  ))}
                  <td className={tdNum}>
                    <Hours value={sum((p) => p.total)} strong />
                  </td>
                  <td className={tdNum}>
                    <Hours value={sum((p) => p.booked)} strong />
                  </td>
                  <td className={tdNum}>
                    <Hours value={sum((p) => p.pending)} strong />
                  </td>
                </tr>
              </tfoot>
            </ReportTable>
            <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">{t('hint')}</p>
          </Panel>
        </Refreshing>
      )}
    </div>
  );
}
