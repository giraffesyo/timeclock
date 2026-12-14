import { ChevronLeftIcon, ChevronRightIcon } from '@parallelworks/ui/icons';
import { createFileRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { Empty, ErrorNote, Loading, Page, Panel } from '@/components/page';
import { CalendarPage, type CalendarSearch, CalendarSwitch, calendarSearch } from '@/components/time-off/calendar';
import { UpcomingHolidays } from '@/components/time-off/holidays';
import { RequestForm } from '@/components/time-off/request-form';
import { TimeOffList } from '@/components/time-off/time-off-list';
import { type TimeOff, useRequestTimeOff, useTimeOff } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, decimalHours } from '@/lib/time';

interface Search extends CalendarSearch {
  /** The calendar year whose past time off to show; absent is this year. */
  year?: number;
}

export const Route = createFileRoute('/time-off')({
  component: TimeOffPage,
  validateSearch: (search: Record<string, unknown>): Search => {
    const year = Number(search.year);
    return {
      ...calendarSearch(search),
      year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined,
    };
  },
});

/** Hours of each type, by name, leaving out what was rejected: it wasn't taken. */
function totals(items: TimeOff[]) {
  const sums = new Map<string, number>();
  for (const item of items) {
    if (item.status !== 'rejected') sums.set(item.typeName, (sums.get(item.typeName) ?? 0) + item.hours);
  }
  return [...sums].sort(([a], [b]) => a.localeCompare(b));
}

function TimeOffPage() {
  const t = useTranslations('timeOff');
  const { view, month, year } = Route.useSearch();
  const navigate = Route.useNavigate();
  const views = (
    <CalendarSwitch
      label={t('calendar.mine')}
      view={view}
      onChange={(view) => navigate({ search: { year, view }, replace: true })}
    />
  );
  if (view === 'calendar') {
    return (
      <CalendarPage
        title={t('title')}
        views={views}
        month={month}
        onChange={(month) => navigate({ search: { year, view, month }, replace: true })}
      />
    );
  }
  return <MyTimeOff views={views} />;
}

function MyTimeOff({ views }: { views: ReactNode }) {
  const t = useTranslations('timeOff');
  const tc = useTranslations('common');
  const { today } = useSession();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  const thisYear = Number(today.slice(0, 4));
  const year = search.year && search.year < thisYear ? search.year : thisYear;
  const isThisYear = year === thisYear;
  const showYear = (y: number) => navigate({ search: { year: y === thisYear ? undefined : y }, replace: true });

  // What's planned, six months out whatever year it falls in; and one calendar
  // year's days before today, since that's what an allowance is counted against.
  const upcoming = useTimeOff(today, addDays(today, 183));
  const yearOff = useTimeOff(`${year}-01-01`, isThisYear ? today : `${year}-12-31`);
  const request = useRequestTimeOff();
  const onRemoved = (item: TimeOff) => {
    if (!request.isSuccess && !request.isError) return;
    const { typeId, from, to } = request.variables;
    if (item.typeId === typeId && item.day >= from && item.day <= to) request.reset();
  };

  const yearItems = (yearOff.data ?? []).filter((item) => item.day < today);
  const yearTotals = totals(yearItems);

  const yearNav = (
    <div className="flex items-center gap-1">
      {/* Before the arrows, so they stay put as it comes and goes. */}
      {!isThisYear && (
        <Button variant="outline" size="sm" onClick={() => showYear(thisYear)}>
          {t('list.thisYear')}
        </Button>
      )}
      <Button variant="ghost" size="sm" aria-label={t('list.previousYear')} onClick={() => showYear(year - 1)}>
        <ChevronLeftIcon aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t('list.nextYear')}
        disabled={isThisYear}
        onClick={() => showYear(year + 1)}
      >
        <ChevronRightIcon aria-hidden />
      </Button>
    </div>
  );

  return (
    <Page title={t('title')} description={t('description')} actions={views}>
      <div className="space-y-4">
        <Panel title={t('request.title')}>
          <RequestForm request={request} />
        </Panel>

        <Panel flush title={t('list.upcoming')}>
          {upcoming.isError ? (
            <ErrorNote className="m-4" context={t('list.loadFailed')} error={upcoming.error} />
          ) : upcoming.isPending ? (
            <Loading />
          ) : upcoming.data.length === 0 ? (
            <Empty>{t('list.emptyUpcoming')}</Empty>
          ) : (
            <TimeOffList items={upcoming.data} onRemoved={onRemoved} />
          )}
        </Panel>

        <UpcomingHolidays />

        <Panel
          flush
          title={<span className="tabular">{isThisYear ? t('list.soFar', { year }) : t('list.year', { year })}</span>}
          actions={yearNav}
        >
          {yearOff.isError ? (
            <ErrorNote className="m-4" context={t('list.loadFailed')} error={yearOff.error} />
          ) : yearOff.isPending ? (
            <Loading />
          ) : yearItems.length === 0 ? (
            <Empty>{isThisYear ? t('list.emptySoFar') : t('list.emptyYear', { year })}</Empty>
          ) : (
            <>
              {yearTotals.length > 0 && (
                <dl className="flex flex-wrap gap-x-6 gap-y-1 border-b border-border px-4 py-2.5 text-sm">
                  {yearTotals.map(([name, hours]) => (
                    <div key={name} className="flex gap-2">
                      <dt className="text-muted-foreground">{name}</dt>
                      <dd className="tabular font-medium">{tc('hours', { hours: decimalHours(hours) })}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <TimeOffList items={yearItems} newestFirst onRemoved={onRemoved} />
            </>
          )}
        </Panel>
      </div>
    </Page>
  );
}
