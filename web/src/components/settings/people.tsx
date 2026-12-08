import { useErrorMessage } from '@parallelworks/problem/react';
import { ConfirmModal, Loader, type MenuEntry, type OpenMenu, Table, toast } from '@parallelworks/ui';
import { AddIcon, RefreshIcon } from '@parallelworks/ui/icons';
import {
  ListColumns,
  ListDisplayMenu,
  ListFilterMenu,
  ListRow,
  ListRowActionsProvider,
  type ListView,
  listTableProps,
  RowSelectCheckbox,
  useListNavigate,
  useListView,
} from '@parallelworks/ui/list';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/button';
import { useEmploymentText } from '@/components/employment-fields';
import { FormerPersonDialog } from '@/components/former-person-dialog';
import { Empty, ErrorNote, Loading, Panel } from '@/components/page';
import { PersonIdentity } from '@/components/person-identity';
import { usePersonMenu } from '@/components/person-menu';
import { Invites } from '@/components/settings/invites';
import { Chip } from '@/components/status';
import {
  PartialFailure,
  type Person,
  type PersonUpdate,
  usePeople,
  useSetAdmins,
  useSyncPeople,
  useUpdatePeople,
} from '@/lib/queries';
import { useSession } from '@/lib/session';

/** Something to do to a group of people, shown in the menu and the selection bar. */
interface Action {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Why it is disabled. */
  tooltip?: string | undefined;
}

/** The actions on people: each has a label under bulk and a confirmation under confirm. */
type ActionKey =
  | 'exempt'
  | 'notExempt'
  | 'reportsOnly'
  | 'submits'
  | 'timesheetsDefault'
  | 'payHolidays'
  | 'noHolidayPay'
  | 'holidayPayDefault'
  | 'payTimeOff'
  | 'noTimeOffPay'
  | 'timeOffPayDefault'
  | 'makeAdmin'
  | 'removeAdmin'
  | 'activate'
  | 'deactivate';

/** An action waiting for the admin to confirm it. */
interface Pending {
  title: string;
  description: string;
  label: string;
  danger: boolean;
  run: () => void;
}

const toMenuItem = (a: Action): MenuEntry => ({
  label: a.label,
  onClick: a.onClick,
  destructive: a.danger,
  disabled: a.disabled,
  disabledReason: a.tooltip,
});

/** One person, on the UI package's list row: ⋯ and a right click open the people menu. */
function PersonRow({
  person,
  people,
  view,
  items,
  openMenu,
  selected,
  selectionActive,
  onSelect,
  onEdit,
}: {
  person: Person;
  people: Person[];
  view: ListView<Person>;
  /** The menu for this person alone; openMenu decides who it is for when it opens. */
  items: MenuEntry[];
  openMenu: OpenMenu;
  selected: boolean;
  /** While anyone is selected, a click on a row toggles it. */
  selectionActive: boolean;
  /** Toggles the row; with Shift, everything from the last row toggled. */
  onSelect: (range: boolean) => void;
  onEdit: () => void;
}) {
  const t = useTranslations('settings.people');
  const employmentText = useEmploymentText();
  const { settings, info } = useSession();
  const goTo = useListNavigate();
  const effectiveManagerId = person.managerOverrideId || person.directoryManagerId;
  const manager = people.find((p) => p.id === effectiveManagerId);

  const cells: Record<string, ReactNode> = {
    name: (
      <span className="flex items-center gap-2">
        <PersonIdentity person={person} people={people} menu={false} />
        {person.admin && (
          <Chip
            tone="info"
            className="!px-1.5 !py-0 text-[11px]"
            hint={
              person.hostAdmin
                ? `${t('adminHint')} ${
                    // On its own, Timeclock has account pages and no host: the grant came from an
                    // invitation or the server's settings. Embedded, the host decides.
                    info.accountsUrl
                      ? t('adminFromServer')
                      : t('adminFromHost', { host: info.homeLabel || t('theHost') })
                  }`
                : t('adminHint')
            }
          >
            {t('admin')}
          </Chip>
        )}
      </span>
    ),
    email: <span className="text-muted-foreground">{person.email}</span>,
    manager: (
      <span className="flex flex-wrap items-center gap-x-1.5">
        {/* Only where it stacks under the person's name (the column itself shows only when wide):
            there, a bare manager's name would read as theirs. */}
        <span className="text-xs text-muted-foreground @[36rem]:hidden">{t('columns.manager')}</span>
        {manager ? (
          <PersonIdentity person={manager} people={people} />
        ) : (
          <span>{effectiveManagerId || t('adminApproves')}</span>
        )}
      </span>
    ),
    timezone: person.timezone || settings.timezone,
    exempt: person.overtimeExempt ? t('yes') : t('no'),
    timesheets: (
      <>
        {person.submitsTimesheets ? t('submits') : t('reportsOnly')}
        {person.submitsTimesheetsOverride == null && <span className="text-muted-foreground"> · {t('byDefault')}</span>}
      </>
    ),
    holidayPay: (
      <>
        {person.holidayPay ? t('paid') : t('notPaid')}
        {person.holidayPayOverride == null && <span className="text-muted-foreground"> · {t('byDefault')}</span>}
      </>
    ),
    timeOffPay: (
      <>
        {person.timeOffPay ? t('paid') : t('notPaid')}
        {person.timeOffPayOverride == null && <span className="text-muted-foreground"> · {t('byDefault')}</span>}
      </>
    ),
    employment: employmentText(person.employment) ?? t('notSet'),
    expectedHours: (
      <>
        {person.expectedWeeklyHours > 0
          ? t('expectedHoursValue', { hours: person.expectedWeeklyHours })
          : t('expectedHoursNone')}
        {person.expectedWeeklyHoursOverride == null && (
          <span className="text-muted-foreground"> · {t('byDefault')}</span>
        )}
      </>
    ),
    payrollId: person.payrollId || t('notSet'),
    active: person.active ? t('active') : t('inactive'),
  };

  return (
    <ListRow
      href={null}
      onActivate={onEdit}
      items={items}
      goTo={goTo}
      openMenu={openMenu}
      selected={selected}
      selectionActive={selectionActive}
      onRowSelect={(e) => onSelect(e.shiftKey)}
      // Someone no longer here is dimmed, so the eye lands on who is.
      className={person.active ? undefined : 'opacity-60'}
      leading={
        <Table.Item className="w-8 py-1.5">
          <RowSelectCheckbox
            checked={selected}
            label={t('bulk.select', { name: person.name })}
            onToggle={(e) => onSelect(e instanceof MouseEvent || e instanceof KeyboardEvent ? e.shiftKey : false)}
          />
        </Table.Item>
      }
    >
      {view.visibleColumns.map((col) => (
        <Table.Item key={col.key} className="py-1.5">
          {cells[col.key]}
        </Table.Item>
      ))}
    </ListRow>
  );
}

/** Everyone who tracks time: who approves it, and how payroll treats them. */
export function People() {
  const t = useTranslations('settings.people');
  const tp = useTranslations('common.person');
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const people = usePeople();
  const sync = useSyncPeople();
  const bulk = useUpdatePeople();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<string | null>(null);
  const personMenu = usePersonMenu();
  const formerCount = (people.data ?? []).filter((p) => !p.active).length;
  const view = useListView<Person>({
    storageKey: 'timeclock.settings.people',
    columns: [
      { key: 'name', label: t('columns.name'), alwaysVisible: true },
      // The profile card shows the email; the column is there to turn on.
      { key: 'email', label: t('columns.email'), priority: 'low', defaultHidden: true },
      // No priority: on a phone it stacks under the name, labelled there (see the cell).
      { key: 'manager', label: t('columns.manager') },
      { key: 'timezone', label: t('columns.timezone'), priority: 'medium' },
      { key: 'exempt', label: t('columns.exempt'), priority: 'low' },
      { key: 'timesheets', label: t('columns.timesheets'), priority: 'medium' },
      // Off until shown from the Display menu, so the table fits without scrolling.
      { key: 'holidayPay', label: t('columns.holidayPay'), priority: 'low', defaultHidden: true },
      { key: 'timeOffPay', label: t('columns.timeOffPay'), priority: 'low', defaultHidden: true },
      { key: 'employment', label: t('columns.employment'), priority: 'low', defaultHidden: true },
      { key: 'expectedHours', label: t('columns.expectedHours'), priority: 'low', defaultHidden: true },
      { key: 'payrollId', label: t('columns.payrollId'), priority: 'low' },
      { key: 'active', label: t('columns.active'), priority: 'medium' },
    ],
    // Former employees are hidden until the filter asks for them, as archived projects are.
    facets: [
      {
        key: 'former',
        label: t('former.filter'),
        options: [{ value: 'show', label: t('former.show', { count: formerCount }) }],
        matches: () => true,
      },
    ],
    defaultShowColumnHeaders: true,
  });
  const showFormer = (view.filters.former?.length ?? 0) > 0;
  const admins = useSetAdmins();
  const me = useSession();
  // The action waiting to be confirmed.
  const [pending, setPending] = useState<Pending | null>(null);
  const [addingFormer, setAddingFormer] = useState(false);

  const list = (people.data ?? []).filter((p) => showFormer || p.active);
  // People who left the list, or are hidden from it, (a sync, another admin) drop out of the selection.
  const chosen = list.filter((p) => selected.has(p.id));

  const select = (id: string, range: boolean) => {
    const next = new Set(selected);
    const on = !next.has(id);
    const from = range && last ? list.findIndex((p) => p.id === last) : -1;
    const to = list.findIndex((p) => p.id === id);
    const ids = from >= 0 ? list.slice(Math.min(from, to), Math.max(from, to) + 1).map((p) => p.id) : [id];
    for (const x of ids) {
      if (on) next.add(x);
      else next.delete(x);
    }
    setSelected(next);
    setLast(id);
  };
  // A right click on a row outside the selection acts on that row alone, as in a file list,
  // and leaves the selection as it was: selecting would bring up the selection bar and move the rows.
  const openRowMenu =
    (person: Person): OpenMenu =>
    (at, _items, options) =>
      personMenu.open(at, menuFor(selected.has(person.id) ? chosen : [person]), options);

  /** Applies the patch to those in the group it would change. */
  const apply = (
    group: Person[],
    patch: Partial<PersonUpdate>,
    changes: (p: Person) => boolean,
    done: (count: number) => string,
  ) => {
    const targets = group.filter(changes);
    if (targets.length === 0) return;
    bulk.mutate(
      targets.map((p) => ({
        id: p.id,
        timezone: p.timezone,
        managerId: p.managerOverrideId,
        overtimeExempt: p.overtimeExempt,
        payrollId: p.payrollId,
        active: p.active,
        submitsTimesheets: p.submitsTimesheetsOverride,
        holidayPay: p.holidayPayOverride,
        timeOffPay: p.timeOffPayOverride,
        employment: p.employment,
        expectedWeeklyHours: p.expectedWeeklyHoursOverride,
        ...patch,
      })),
      {
        onSuccess: () => toast.success(done(targets.length)),
        onError: (err) => failed(err, targets.length),
      },
    );
  };
  const failed = (err: unknown, count: number) =>
    toast.error(errorMessage(err instanceof PartialFailure ? err.cause : err), {
      title:
        err instanceof PartialFailure
          ? t('bulk.failed', { count: err.failed, total: err.total })
          : t('bulk.failed', { count, total: count }),
    });
  const setAdmin = (group: Person[], admin: boolean) => {
    const ids = group.map((p) => p.id);
    admins.mutate(
      { ids, admin },
      {
        onSuccess: () =>
          toast.success(
            admin ? t('bulk.madeAdmin', { count: ids.length }) : t('bulk.removedAdmin', { count: ids.length }),
          ),
        onError: (err) => failed(err, ids.length),
      },
    );
  };

  // One item per setting, saying what it would do: a mixed group is brought
  // into line, everyone already alike is switched over. Deactivating, the
  // destructive one, comes last.
  // Every action is confirmed first, naming who it is for.
  const confirmed = (
    key: ActionKey,
    group: Person[],
    run: () => void,
    extra: { danger?: boolean; disabled?: boolean; tooltip?: string | undefined } = {},
  ): Action => {
    const who = group.length === 1 ? (group[0]?.name ?? '') : t('bulk.people', { count: group.length });
    return {
      label: t(`bulk.${key}`),
      ...extra,
      onClick: () =>
        setPending({
          title: t(`confirm.${key}.title`, { who }),
          description: t(`confirm.${key}.description`),
          label: t(`bulk.${key}`).replace(/…$/, ''),
          danger: extra.danger ?? false,
          run,
        }),
    };
  };

  // One item per setting, saying what it would do: a mixed group is brought
  // into line, everyone already alike is switched over. Deactivating, the
  // destructive one, comes last.
  const settingsFor = (group: Person[]): Action[] => {
    const exempt = group.filter((p) => p.overtimeExempt);
    const submitting = group.filter((p) => p.submitsTimesheets);
    const overridden = group.filter((p) => p.submitsTimesheetsOverride != null);
    const paid = group.filter((p) => p.holidayPay);
    const payOverridden = group.filter((p) => p.holidayPayOverride != null);
    const timeOffPaid = group.filter((p) => p.timeOffPay);
    const timeOffOverridden = group.filter((p) => p.timeOffPayOverride != null);
    const active = group.filter((p) => p.active);
    const admin = group.filter((p) => p.admin);
    // Only grants made here can be taken back here, and never your own.
    const revocable = admin.filter((p) => !p.hostAdmin && p.id !== me.person.id);
    const others = (part: Person[]) => group.filter((p) => !part.includes(p));
    return [
      exempt.length === group.length
        ? confirmed('notExempt', group, () =>
            apply(
              group,
              { overtimeExempt: false },
              () => true,
              (count) => t('bulk.unexempted', { count }),
            ),
          )
        : confirmed('exempt', others(exempt), () =>
            apply(
              others(exempt),
              { overtimeExempt: true },
              () => true,
              (count) => t('bulk.exempted', { count }),
            ),
          ),
      submitting.length === group.length
        ? confirmed('reportsOnly', group, () =>
            apply(
              group,
              { submitsTimesheets: false },
              () => true,
              (count) => t('bulk.madeReportsOnly', { count }),
            ),
          )
        : confirmed('submits', others(submitting), () =>
            apply(
              others(submitting),
              { submitsTimesheets: true },
              () => true,
              (count) => t('bulk.madeSubmit', { count }),
            ),
          ),
      ...(overridden.length > 0
        ? [
            confirmed('timesheetsDefault', overridden, () =>
              apply(
                overridden,
                { submitsTimesheets: null },
                () => true,
                (count) => t('bulk.followDefault', { count }),
              ),
            ),
          ]
        : []),
      paid.length === group.length
        ? confirmed('noHolidayPay', group, () =>
            apply(
              group,
              { holidayPay: false },
              () => true,
              (count) => t('bulk.madeNoHolidayPay', { count }),
            ),
          )
        : confirmed('payHolidays', others(paid), () =>
            apply(
              others(paid),
              { holidayPay: true },
              () => true,
              (count) => t('bulk.madePayHolidays', { count }),
            ),
          ),
      ...(payOverridden.length > 0
        ? [
            confirmed('holidayPayDefault', payOverridden, () =>
              apply(
                payOverridden,
                { holidayPay: null },
                () => true,
                (count) => t('bulk.followHolidayDefault', { count }),
              ),
            ),
          ]
        : []),
      timeOffPaid.length === group.length
        ? confirmed('noTimeOffPay', group, () =>
            apply(
              group,
              { timeOffPay: false },
              () => true,
              (count) => t('bulk.madeNoTimeOffPay', { count }),
            ),
          )
        : confirmed('payTimeOff', others(timeOffPaid), () =>
            apply(
              others(timeOffPaid),
              { timeOffPay: true },
              () => true,
              (count) => t('bulk.madePayTimeOff', { count }),
            ),
          ),
      ...(timeOffOverridden.length > 0
        ? [
            confirmed('timeOffPayDefault', timeOffOverridden, () =>
              apply(
                timeOffOverridden,
                { timeOffPay: null },
                () => true,
                (count) => t('bulk.followTimeOffDefault', { count }),
              ),
            ),
          ]
        : []),
      admin.length === group.length
        ? confirmed('removeAdmin', revocable, () => setAdmin(revocable, false), {
            disabled: revocable.length === 0,
            tooltip:
              revocable.length === 0
                ? group.some((p) => p.id === me.person.id)
                  ? t('bulk.ownAdmin')
                  : t('adminFromHost', { host: me.info.homeLabel || t('theHost') })
                : undefined,
          })
        : confirmed('makeAdmin', others(admin), () => setAdmin(others(admin), true)),
      active.length === group.length
        ? confirmed(
            'deactivate',
            group,
            () =>
              apply(
                group,
                { active: false },
                () => true,
                (count) => t('bulk.deactivated', { count }),
              ),
            { danger: true },
          )
        : confirmed('activate', others(active), () =>
            apply(
              others(active),
              { active: true },
              () => true,
              (count) => t('bulk.activated', { count }),
            ),
          ),
    ];
  };
  // One person's menu is everyone's person menu, with the settings in the middle.
  const menuFor = (group: Person[]): MenuEntry[] => {
    const settings = settingsFor(group).map(toMenuItem);
    const [only] = group;
    return only && group.length === 1 ? personMenu.items(only, { actions: settings }) : settings;
  };
  // The selection bar: for one person, their settings and pages first.
  const actionsFor = (group: Person[]): Action[] => {
    const [only] = group;
    return [
      ...(only && group.length === 1
        ? [
            { label: tp('edit'), onClick: () => personMenu.edit(only) },
            {
              label: tp('openSheet'),
              onClick: () => void navigate({ to: '/timesheet', search: { person: only.id } }),
            },
            { label: tp('openTimer'), onClick: () => void navigate({ to: '/', search: { person: only.id } }) },
          ]
        : []),
      ...settingsFor(group),
    ];
  };
  const busy = bulk.isPending || admins.isPending;

  return (
    <>
      <Invites />
      <Panel
        flush
        title={t('title')}
        actions={
          <>
            {formerCount > 0 && <ListFilterMenu view={view} />}
            <ListDisplayMenu view={view} />
            <Button size="sm" icon={<AddIcon aria-hidden />} onClick={() => setAddingFormer(true)}>
              {t('former.add')}
            </Button>
            <Button size="sm" loading={sync.isPending} icon={<RefreshIcon aria-hidden />} onClick={() => sync.mutate()}>
              {t('sync')}
            </Button>
          </>
        }
      >
        {addingFormer && (
          <FormerPersonDialog
            onClose={() => setAddingFormer(false)}
            onAdded={(p) => toast.success(t('former.added', { name: p.name }))}
          />
        )}
        {sync.isError && <ErrorNote className="m-3" context={t('syncFailed')} error={sync.error} />}
        {sync.isSuccess && (
          <p role="status" className="border-b border-border px-4 py-2 text-sm text-muted-foreground">
            {t('synced', { count: sync.data.people?.length ?? 0 })}
          </p>
        )}
        {people.isError ? (
          <ErrorNote className="m-4" context={t('loadFailed')} error={people.error} />
        ) : people.isPending ? (
          <Loading />
        ) : people.data.length === 0 ? (
          <Empty>{t('empty')}</Empty>
        ) : list.length === 0 ? (
          <Empty>{t('former.onlyFormer')}</Empty>
        ) : (
          // Not every browser turns the menu keys into a contextmenu event: send the row one.
          // biome-ignore lint/a11y/noStaticElementInteractions: forwards the menu keys to the focused row
          <div
            className="@container"
            onKeyDown={(e) => {
              if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
              const row = (e.target as HTMLElement).closest('tbody tr');
              if (!row) return;
              e.preventDefault();
              row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            }}
          >
            {chosen.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-4 py-2">
                <span className="mr-1 text-sm font-medium" role="status">
                  {t('bulk.selected', { count: chosen.length })}
                </span>
                {actionsFor(chosen).map((a) => (
                  <Button
                    key={a.label}
                    size="sm"
                    variant={a.danger ? 'danger' : 'outline'}
                    disabled={busy || a.disabled}
                    title={a.tooltip}
                    onClick={a.onClick}
                  >
                    {a.label}
                  </Button>
                ))}
                {busy && (
                  <span role="status" aria-label={t('saving')} className="inline-flex">
                    <Loader inline decorative size={14} color="var(--color-muted-foreground)" />
                  </span>
                )}
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
                  {t('bulk.clear')}
                </Button>
              </div>
            )}
            <ListRowActionsProvider view={view}>
              <Table {...listTableProps} wrapperClassName="overflow-x-auto" tbodyClassName="divide-y divide-border">
                {view.showColumnHeaders && (
                  <Table.Header className="w-8 py-2" caps={false}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer rounded border-(--theme-border) align-middle"
                      aria-label={t('bulk.selectAll')}
                      checked={chosen.length > 0 && chosen.length === list.length}
                      ref={(el) => {
                        if (el) el.indeterminate = chosen.length > 0 && chosen.length < list.length;
                      }}
                      onChange={(e) => setSelected(new Set(e.target.checked ? list.map((p) => p.id) : []))}
                    />
                  </Table.Header>
                )}
                {view.showColumnHeaders && <ListColumns view={view} />}
                {list.map((p) => (
                  <PersonRow
                    key={p.id}
                    person={p}
                    people={people.data}
                    view={view}
                    items={menuFor([p])}
                    openMenu={openRowMenu(p)}
                    selected={selected.has(p.id)}
                    selectionActive={chosen.length > 0}
                    onSelect={(range) => select(p.id, range)}
                    onEdit={() => personMenu.edit(p)}
                  />
                ))}
              </Table>
            </ListRowActionsProvider>
          </div>
        )}
      </Panel>
      {pending && (
        <ConfirmModal
          open
          onClose={() => setPending(null)}
          title={pending.title}
          description={pending.description}
          confirmLabel={pending.label}
          destructive={pending.danger}
          onConfirm={pending.run}
        />
      )}
      <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
        <li>{t('bulk.hint')}</li>
        <li>{t('notes.manager')}</li>
        <li>{t('notes.exempt')}</li>
        <li>{t('notes.payrollId')}</li>
        <li>{t('notes.timesheets')}</li>
        <li>{t('notes.holidayPay')}</li>
        <li>{t('notes.timeOffPay')}</li>
        <li>{t('notes.employment')}</li>
        <li>{t('notes.expectedHours')}</li>
        <li>{t('notes.active')}</li>
      </ul>
    </>
  );
}
