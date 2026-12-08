import { Avatar } from '@parallelworks/ui';
import { DownloadIcon } from '@parallelworks/ui/icons';
import { Fragment } from 'react';
import { useTranslations } from 'use-intl';
import { apiUrl } from '@/api/client';
import { Button, buttonClass } from '@/components/button';
import { controlClass, Field } from '@/components/field';
import { Hours } from '@/components/hours';
import { Empty, ErrorNote, Loading, Panel } from '@/components/page';
import { PersonIdentity } from '@/components/person-identity';
import { Segmented } from '@/components/segmented';
import { cn } from '@/lib/cn';
import { type ProjectHours, usePeople, useProjectReport } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, type Day, daysBetween } from '@/lib/time';
import { FormerChip, FormerSwitch, formerRow, ReportTable, rowLine, td, tdNum, th, thNum } from './shared';

interface ProjectGroup {
  id: string;
  name: string;
  code: string;
  billable: boolean;
  hours: number;
  people: ProjectHours[];
}

interface CustomerGroup {
  /** Time with no project is its own group, apart from any customer. */
  noProject: boolean;
  name: string;
  hours: number;
  projects: ProjectGroup[];
}

/** Customer, then project, then person, in the order the API sends; time with no project goes last. */
function group(rows: ProjectHours[]): CustomerGroup[] {
  const customers = new Map<string, CustomerGroup>();
  for (const r of rows) {
    const noProject = r.projectId === '';
    const key = noProject ? '' : `c:${r.customerName}`;
    let c = customers.get(key);
    if (!c) {
      c = { noProject, name: r.customerName, hours: 0, projects: [] };
      customers.set(key, c);
    }
    let p = c.projects.find((x) => x.id === r.projectId);
    if (!p) {
      p = { id: r.projectId, name: r.projectName, code: r.projectCode, billable: r.billable, hours: 0, people: [] };
      c.projects.push(p);
    }
    p.people.push(r);
    p.hours += r.hours;
    c.hours += r.hours;
  }
  return [...customers.values()].sort((a, b) => Number(a.noProject) - Number(b.noProject));
}

interface PersonGroup {
  id: string;
  name: string;
  active: boolean;
  hours: number;
  projects: ProjectHours[];
}

/** Person, then their projects in the order the API sends; time with no project goes last. */
function groupByPerson(rows: ProjectHours[]): PersonGroup[] {
  const people = new Map<string, PersonGroup>();
  for (const r of rows) {
    let p = people.get(r.personId);
    if (!p) {
      p = { id: r.personId, name: r.personName, active: r.active, hours: 0, projects: [] };
      people.set(r.personId, p);
    }
    p.projects.push(r);
    p.hours += r.hours;
  }
  for (const p of people.values()) p.projects.sort((a, b) => Number(a.projectId === '') - Number(b.projectId === ''));
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const monthStart = (day: Day): Day => `${day.slice(0, 7)}-01`;

/**
 * Hours by customer, project and person over a range of days, or by person
 * and then project. People no longer active are left out unless asked for,
 * and dimmed when shown.
 */
export function ProjectsReport({
  from,
  to,
  byPerson,
  onRange,
  onByPerson,
  former,
  onFormer,
}: {
  from: Day;
  to: Day;
  byPerson: boolean;
  onRange: (from: Day, to: Day) => void;
  onByPerson: (on: boolean) => void;
  former: boolean;
  onFormer: (on: boolean) => void;
}) {
  const t = useTranslations('reports.projects');
  const tc = useTranslations('common');
  const { today, period, admin, manager } = useSession();
  const report = useProjectReport(from, to);
  const people = usePeople(admin || manager);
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

  const length = daysBetween(period.start, period.end).length;
  const thisMonth = monthStart(today);
  const lastMonthEnd = addDays(thisMonth, -1);
  const quick: { label: string; from: Day; to: Day }[] = [
    { label: t('quick.thisPeriod'), from: period.start, to: period.end },
    // The same number of days, right before this period.
    { label: t('quick.lastPeriod'), from: addDays(period.start, -length), to: addDays(period.start, -1) },
    { label: t('quick.thisMonth'), from: thisMonth, to: addDays(monthStart(addDays(thisMonth, 32)), -1) },
    { label: t('quick.lastMonth'), from: monthStart(lastMonthEnd), to: lastMonthEnd },
  ];

  const all = report.data ?? [];
  const formerCount = new Set(all.filter((r) => !r.active).map((r) => r.personId)).size;
  // Their hours go with them, from every total.
  const rows = former ? all : all.filter((r) => r.active);
  const groups = group(rows);
  const total = rows.reduce((n, r) => n + r.hours, 0);
  const billable = rows.reduce((n, r) => n + (r.billable ? r.hours : 0), 0);

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <Field label={t('from')}>
            <input
              type="date"
              className={controlClass}
              value={from}
              // A range never runs backwards: moving one end past the other brings the other along.
              onChange={(e) => e.target.value && onRange(e.target.value, e.target.value > to ? e.target.value : to)}
            />
          </Field>
          <Field label={t('to')}>
            <input
              type="date"
              className={controlClass}
              value={to}
              onChange={(e) => e.target.value && onRange(e.target.value < from ? e.target.value : from, e.target.value)}
            />
          </Field>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset's legend can't sit in this wrapping row */}
          <div role="group" aria-label={t('quick.label')} className="flex flex-wrap gap-1.5">
            {quick.map((q) => (
              <Button
                key={q.label}
                aria-pressed={q.from === from && q.to === to}
                className="aria-pressed:bg-muted"
                onClick={() => onRange(q.from, q.to)}
              >
                {q.label}
              </Button>
            ))}
          </div>
          <FormerSwitch count={formerCount} value={former} onChange={onFormer} />
          <a
            href={apiUrl('/reports/projects.csv', { from, to, former: former ? undefined : 'false' })}
            download
            className={buttonClass('outline', 'md', 'ml-auto')}
          >
            <DownloadIcon aria-hidden />
            {t('export')}
          </a>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {admin ? t('scopeAll') : manager ? t('scopeReports') : t('scopeOwn')}
        </p>
      </Panel>

      {report.isError ? (
        <ErrorNote context={t('loadFailed')} error={report.error} />
      ) : report.isPending ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Panel flush>
          <Empty>{formerCount > 0 ? t('emptyActive') : t('empty')}</Empty>
        </Panel>
      ) : (
        <Panel flush>
          <div className="flex flex-wrap gap-x-8 gap-y-2 border-b border-border px-4 py-3">
            <Stat label={t('total')} value={total} />
            <Stat label={t('billable')} value={billable} />
            <Stat label={t('notBillable')} value={total - billable} />
            <div className="ml-auto self-center">
              <Segmented<'project' | 'person'>
                label={t('groupBy.label')}
                value={byPerson ? 'person' : 'project'}
                onChange={(v) => onByPerson(v === 'person')}
                options={[
                  { value: 'project', label: t('groupBy.project') },
                  { value: 'person', label: t('groupBy.person') },
                ]}
              />
            </div>
          </div>
          <ReportTable>
            <thead>
              <tr>
                <th scope="col" className={th}>
                  {byPerson ? t('columns.personName') : t('columns.name')}
                </th>
                <th scope="col" className={th}>
                  {t('columns.billable')}
                </th>
                <th scope="col" className={thNum}>
                  {t('columns.hours')}
                </th>
              </tr>
            </thead>
            {byPerson
              ? groupByPerson(rows).map((p) => (
                  <tbody key={p.id}>
                    {/* Centered: the name's profile button is taller than a line of text. */}
                    <tr className={cn('border-t border-border bg-muted/50 [&>*]:align-middle', !p.active && formerRow)}>
                      <th scope="rowgroup" colSpan={2} className={`${td} text-left font-semibold`}>
                        <span className="flex flex-wrap items-center gap-2">
                          {who(p.id, p.name)}
                          {!p.active && <FormerChip />}
                        </span>
                      </th>
                      <td className={tdNum}>
                        <Hours value={p.hours} strong />
                      </td>
                    </tr>
                    {p.projects.map((r) => (
                      <tr key={r.projectId} className={cn(rowLine, !p.active && formerRow)}>
                        <th scope="row" className={`${td} pl-8 text-left font-normal`}>
                          {r.projectId === '' ? (
                            tc('project.none')
                          ) : (
                            <>
                              <span className="font-medium">{r.projectName}</span>
                              {r.projectCode && (
                                <span className="ml-2 text-xs text-muted-foreground">{r.projectCode}</span>
                              )}
                              <span className="ml-2 text-xs text-muted-foreground">
                                {r.customerName || t('noCustomer')}
                              </span>
                            </>
                          )}
                        </th>
                        <td className={`${td} whitespace-nowrap text-muted-foreground`}>
                          {r.billable ? t('billable') : t('notBillable')}
                        </td>
                        <td className={tdNum}>
                          <Hours value={r.hours} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                ))
              : groups.map((c) => (
                  <tbody key={c.noProject ? '' : `c:${c.name}`}>
                    <tr className="border-t border-border bg-muted/50">
                      <th scope="rowgroup" colSpan={2} className={`${td} text-left font-semibold`}>
                        {c.noProject ? tc('project.none') : c.name || t('noCustomer')}
                      </th>
                      <td className={tdNum}>
                        <Hours value={c.hours} strong />
                      </td>
                    </tr>
                    {c.projects.map((p) => (
                      <Fragment key={p.id}>
                        {!c.noProject && (
                          <tr className={rowLine}>
                            <th scope="row" className={`${td} pl-8 text-left font-medium`}>
                              {p.name}
                              {p.code && (
                                <span className="ml-2 text-xs font-normal text-muted-foreground">{p.code}</span>
                              )}
                            </th>
                            <td className={`${td} whitespace-nowrap text-muted-foreground`}>
                              {p.billable ? t('billable') : t('notBillable')}
                            </td>
                            <td className={tdNum}>
                              <Hours value={p.hours} strong />
                            </td>
                          </tr>
                        )}
                        {p.people.map((r) => (
                          <tr key={r.personId} className={cn(rowLine, '[&>*]:align-middle', !r.active && formerRow)}>
                            <td className={`${td} ${c.noProject ? 'pl-8' : 'pl-12'}`}>
                              <span className="flex flex-wrap items-center gap-2">
                                {who(r.personId, r.personName)}
                                {!r.active && <FormerChip />}
                              </span>
                            </td>
                            <td className={`${td} whitespace-nowrap text-muted-foreground`}>
                              {c.noProject ? t('notBillable') : null}
                            </td>
                            <td className={tdNum}>
                              <Hours value={r.hours} />
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                ))}
            <tfoot>
              <tr className="border-t border-border font-medium">
                <th scope="row" colSpan={2} className={`${td} text-left font-semibold`}>
                  {t('total')}
                </th>
                <td className={tdNum}>
                  <Hours value={total} strong />
                </td>
              </tr>
            </tfoot>
          </ReportTable>
        </Panel>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-24">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg">
        <Hours value={value} strong />
      </div>
    </div>
  );
}
