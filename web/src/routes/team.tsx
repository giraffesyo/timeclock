import { ListDisplayMenu, ListFilterMenu } from '@parallelworks/ui/list';
import { createFileRoute, Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Button, buttonClass } from '@/components/button';
import { Empty, ErrorNote, Loading, Page, Panel, Refreshing } from '@/components/page';
import { PeriodNav, usePeriod, usePeriodLabel } from '@/components/period-nav';
import { PendingTimeOff, pendingRuns } from '@/components/team/pending-time-off';
import { TeamTable, useTeamView } from '@/components/team/team-table';
import { CalendarPage, type CalendarSearch, CalendarSwitch, calendarSearch } from '@/components/time-off/calendar';
import {
  type PeriodSummary,
  type Person,
  usePendingTimeOff,
  usePeople,
  useTeam,
  useUnapprovedTimeOff,
} from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, type Day, dayToDate } from '@/lib/time';

export const Route = createFileRoute('/team')({
  component: TeamPage,
  validateSearch: (search: Record<string, unknown>): CalendarSearch & { day?: Day } => ({
    ...calendarSearch(search),
    day: typeof search.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.day) ? search.day : undefined,
  }),
});

function Stat({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-36">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="tabular mt-0.5 text-lg font-semibold">{children}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** A count that asks for attention only when there is something to do. */
function Count({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="text-muted-foreground/60">–</span>;
  return <span className={value === 0 ? 'text-muted-foreground/60' : undefined}>{value}</span>;
}

function TeamPage() {
  const t = useTranslations('team');
  const { admin, manager } = useSession();
  const { view, month, day } = Route.useSearch();
  const navigate = Route.useNavigate();
  if (!admin && !manager) {
    return (
      <Page title={t('title')}>
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{t('notApprover')}</p>
            <Link to="/timesheet" className={buttonClass('outline', 'sm')}>
              {t('ownTimesheet')}
            </Link>
          </div>
        </Panel>
      </Page>
    );
  }
  const views = (
    <CalendarSwitch
      label={t('approvals')}
      view={view}
      onChange={(view) =>
        navigate({ search: { day, view, month: view ? day?.slice(0, 7) : undefined }, replace: true })
      }
    />
  );
  if (view === 'calendar') {
    return (
      <CalendarPage
        title={t('title')}
        views={views}
        month={month}
        onChange={(month) => navigate({ search: { day, view, month }, replace: true })}
      />
    );
  }
  return <Approvals views={views} />;
}

function Approvals({ views }: { views: ReactNode }) {
  const t = useTranslations('team');
  const format = useFormatter();
  const periodLabel = usePeriodLabel();
  const { person: me, admin, today, settings } = useSession();
  const { day } = Route.useSearch();
  const navigate = Route.useNavigate();
  const team = useTeam(day, true, true);
  const pending = usePendingTimeOff();
  const unapproved = useUnapprovedTimeOff();
  const people = usePeople();
  const view = useTeamView();

  const show = (next: Day | undefined) => navigate({ search: (prev) => ({ ...prev, day: next }), replace: true });

  const period = usePeriod(day);
  // The last period's team stays, dimmed, while this one loads.
  const stale = team.isPlaceholderData;
  const shown = stale ? undefined : team.data;
  const members = team.data?.members ?? [];
  const ended = period.end < today;
  const current = !ended && period.start <= today;
  const previous = useTeam(addDays(period.start, -1), current);

  // What waits for the caller: everyone's below them, or everyone's for an admin. A manager's own waits for someone else.
  const mine = (m: PeriodSummary) => admin || m.person.id !== me.id;
  const waitingIn = (list: PeriodSummary[]) =>
    list.filter((m) => m.timesheet?.status === 'submitted' && mine(m)).length;
  const missingIn = (list: PeriodSummary[]) =>
    list.filter((m) => m.person.submitsTimesheets && (!m.timesheet || m.timesheet.status === 'rejected')).length;

  const runs = pendingRuns(pending.data ?? []);
  const recordedRuns = pendingRuns(unapproved.data ?? []);
  // Where time off needs approval, what waits is what matters; what was recorded before that shows only if there is some.
  const showRecorded = !settings.approveTimeOff || recordedRuns.length > 0;
  // Everyone the page names: the directory where the caller may read it, and the team either way.
  const directory = new Map<string, Person>();
  for (const p of people.data ?? []) directory.set(p.id, p);
  for (const m of members) directory.set(m.person.id, m.person);
  const everyone = [...directory.values()];

  const shortDay = (d: Day) => format.dateTime(dayToDate(d), { month: 'short', day: 'numeric' });
  const previousMembers = previous.data?.members ?? [];
  const previousWaiting = waitingIn(previousMembers);
  const previousMissing = missingIn(previousMembers);

  return (
    <Page
      wide
      title={t('title')}
      actions={
        <>
          {views}
          <PeriodNav ahead period={period} today={today} onChange={show} />
        </>
      }
    >
      <div className="space-y-4">
        <Panel>
          <div className="flex flex-wrap gap-x-10 gap-y-3">
            <Stat label={t('needs.sheets')} hint={t('needs.sheetsHint')}>
              <Count value={shown ? waitingIn(members) : undefined} />
            </Stat>
            <Stat
              label={t('needs.timeOff')}
              hint={pending.data ? t('needs.timeOffHint', { count: pending.data.length }) : undefined}
            >
              <Count value={pending.data ? runs.length : undefined} />
            </Stat>
            <Stat
              label={t('needs.missing')}
              hint={
                ended
                  ? t('needs.missingEnded', { date: shortDay(period.end) })
                  : t('needs.missingOpen', { date: shortDay(period.end) })
              }
            >
              <Count value={shown && ended ? missingIn(members) : undefined} />
            </Stat>
          </div>
          {current && previous.data && (previousWaiting > 0 || previousMissing > 0) && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <p className="text-sm">
                {t('needs.previous', {
                  period: periodLabel(previous.data.period),
                  waiting: previousWaiting,
                  missing: previousMissing,
                })}
              </p>
              <Button size="sm" onClick={() => show(previous.data.period.start)}>
                {t('needs.openPrevious')}
              </Button>
            </div>
          )}
        </Panel>

        {(settings.approveTimeOff || runs.length > 0) && (
          <Panel flush title={t('timeOff.title')}>
            {pending.isError ? (
              <ErrorNote className="m-4" context={t('timeOff.loadFailed')} error={pending.error} />
            ) : pending.isPending ? (
              <Loading />
            ) : runs.length === 0 ? (
              <Empty>{t('timeOff.empty')}</Empty>
            ) : (
              <PendingTimeOff runs={runs} people={everyone} />
            )}
          </Panel>
        )}

        {showRecorded && (
          <Panel flush title={t('recorded.title')}>
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{t('recorded.hint')}</p>
            {unapproved.isError ? (
              <ErrorNote className="m-4" context={t('recorded.loadFailed')} error={unapproved.error} />
            ) : unapproved.isPending ? (
              <Loading />
            ) : recordedRuns.length === 0 ? (
              <Empty>{t('recorded.empty')}</Empty>
            ) : (
              <PendingTimeOff runs={recordedRuns} people={everyone} approveOnly />
            )}
          </Panel>
        )}

        <Panel
          flush
          title={periodLabel(period)}
          actions={
            <>
              <ListFilterMenu view={view} />
              <ListDisplayMenu view={view} />
            </>
          }
        >
          {team.isError ? (
            <ErrorNote className="m-4" context={t('loadFailed')} error={team.error} />
          ) : team.isPending ? (
            <Loading />
          ) : members.length === 0 ? (
            <Empty>{t('table.empty')}</Empty>
          ) : (
            <Refreshing stale={stale}>
              <TeamTable members={members} people={everyone} view={view} />
            </Refreshing>
          )}
        </Panel>
      </div>
    </Page>
  );
}
