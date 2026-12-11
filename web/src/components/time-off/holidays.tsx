import { Link } from '@tanstack/react-router';
import { useFormatter, useTranslations } from 'use-intl';
import { buttonClass } from '@/components/button';
import { Empty, ErrorNote, Loading, Panel } from '@/components/page';
import { useHolidays } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { dayToDate } from '@/lib/time';

/** What a holiday day pays when its admin didn't say. */
const FULL_DAY = 8;

/**
 * The company holidays still to come, soonest first: the days off everyone
 * shares. They change only in Settings, where an admin manages them.
 */
export function UpcomingHolidays() {
  const t = useTranslations('timeOff.holidays');
  const th = useTranslations('settings.holidays');
  const format = useFormatter();
  const { today, admin } = useSession();
  const list = useHolidays();

  // A holiday is still coming while any of its days is ahead, and it stands by its first.
  const upcoming = [...(list.data ?? [])]
    .filter((h) => (h.days?.at(-1)?.day ?? '') >= today)
    .sort((a, b) => (a.days?.[0]?.day ?? '').localeCompare(b.days?.[0]?.day ?? ''));

  const dayLabel = (day: string, hours: number) => {
    const date = format.dateTime(dayToDate(day), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    return hours === FULL_DAY ? date : th('dayWithHours', { date, hours });
  };

  return (
    <Panel
      flush
      title={t('title')}
      actions={
        admin ? (
          <Link to="/settings" className={buttonClass('outline', 'sm')}>
            {t('manage')}
          </Link>
        ) : undefined
      }
    >
      <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{t('hint')}</p>
      {list.isError ? (
        <ErrorNote className="m-4" context={t('loadFailed')} error={list.error} />
      ) : list.isPending ? (
        <Loading />
      ) : upcoming.length === 0 ? (
        <Empty>{t('empty')}</Empty>
      ) : (
        <ul className="divide-y divide-border">
          {upcoming.map((h) => (
            <li key={h.id} className="px-4 py-2.5 text-sm">
              <p className="font-medium">{h.name}</p>
              <p className="tabular text-xs text-muted-foreground">
                {(h.days ?? []).map((d) => dayLabel(d.day, d.hours)).join(' · ')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
