import { createFileRoute, Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { Page } from '@/components/page';
import { ExceptionsReport } from '@/components/reports/exceptions';
import { PayrollReport } from '@/components/reports/payroll';
import { ProjectsReport } from '@/components/reports/projects';
import { TimeOffReport } from '@/components/reports/time-off';
import { Segmented } from '@/components/segmented';
import { History } from '@/components/settings/history';
import { cn } from '@/lib/cn';
import { type HoursFormat, HoursFormatContext, setHoursFormat, useHoursFormat } from '@/lib/hours-format';
import { useSession } from '@/lib/session';
import type { Day } from '@/lib/time';

// History is last: a record to look back on now and then, not a report run every period.
const tabs = ['payroll', 'exceptions', 'projects', 'timeOff', 'history'] as const;
type Tab = (typeof tabs)[number];

interface Search {
  tab?: Tab;
  /** Any day in the pay period the payroll and exceptions reports show. */
  day?: Day;
  /** The project report's range. */
  from?: Day;
  to?: Day;
  /** The project report shows people first instead of projects. */
  by?: 'person';
  /** The calendar year the time off report shows; absent is this year. */
  year?: number;
  /** The project and time off reports show people who are no longer active. */
  former?: boolean;
}

const day = (v: unknown): Day | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export const Route = createFileRoute('/reports')({
  component: ReportsPage,
  validateSearch: (s: Record<string, unknown>): Search => {
    const year = Number(s.year);
    return {
      tab: tabs.find((t) => t === s.tab),
      day: day(s.day),
      from: day(s.from),
      to: day(s.to),
      by: s.by === 'person' ? 'person' : undefined,
      year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined,
      former: s.former === true || s.former === 'true' ? true : undefined,
    };
  },
});

function ReportsPage() {
  const t = useTranslations('reports');
  const { admin, auditor, manager, period } = useSession();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const hoursFormat = useHoursFormat();

  // The server scopes every report; the tabs only leave out what the caller can't open.
  const reports: Tab[] = admin
    ? ['payroll', 'exceptions', 'projects', 'timeOff']
    : manager
      ? ['exceptions', 'projects', 'timeOff']
      : ['projects'];
  // History is for whoever the host makes an auditor, admin or not.
  const allowed: Tab[] = auditor ? [...reports, 'history'] : reports;
  const tab = search.tab && allowed.includes(search.tab) ? search.tab : (allowed[0] ?? 'projects');

  const setDay = (next: Day | undefined) => navigate({ search: (prev) => ({ ...prev, day: next }), replace: true });
  // Shown or not, former employees stay that way from one report to the next.
  const setFormer = (on: boolean) =>
    navigate({ search: (prev) => ({ ...prev, former: on || undefined }), replace: true });

  // Exceptions and History are sentences, not columns of hours.
  const hourColumns = tab === 'payroll' || tab === 'projects' || tab === 'timeOff';

  return (
    <Page
      wide
      title={t('title')}
      actions={
        hourColumns && (
          <Segmented<HoursFormat>
            label={t('hoursFormat.label')}
            value={hoursFormat}
            onChange={setHoursFormat}
            options={[
              { value: 'decimal', label: t('hoursFormat.decimal') },
              { value: 'clock', label: t('hoursFormat.clock') },
            ]}
          />
        )
      }
    >
      {allowed.length > 1 && (
        <nav
          aria-label={t('tabs.label')}
          className="mb-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-border"
        >
          {allowed.map((name) => (
            <Link
              key={name}
              from="/reports"
              to="/reports"
              search={(prev) => ({ ...prev, tab: name })}
              aria-current={name === tab ? 'page' : undefined}
              className={cn(
                '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                name === tab
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`tabs.${name}`)}
            </Link>
          ))}
        </nav>
      )}

      <HoursFormatContext value={hoursFormat}>
        {tab === 'payroll' && <PayrollReport day={search.day} onDay={setDay} />}
        {tab === 'exceptions' && <ExceptionsReport day={search.day} onDay={setDay} />}
        {tab === 'projects' && (
          <ProjectsReport
            from={search.from ?? period.start}
            to={search.to ?? period.end}
            byPerson={search.by === 'person'}
            onRange={(from, to) => navigate({ search: (prev) => ({ ...prev, from, to }), replace: true })}
            onByPerson={(on) =>
              navigate({ search: (prev) => ({ ...prev, by: on ? 'person' : undefined }), replace: true })
            }
            former={!!search.former}
            onFormer={setFormer}
          />
        )}
        {tab === 'timeOff' && (
          <TimeOffReport
            year={search.year}
            onYear={(year) => navigate({ search: (prev) => ({ ...prev, year }), replace: true })}
            former={!!search.former}
            onFormer={setFormer}
          />
        )}
      </HoursFormatContext>
      {tab === 'history' && <History />}
    </Page>
  );
}
