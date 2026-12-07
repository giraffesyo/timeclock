import { matchingWork } from '@giraffesyo/timeclock';
import { useSuggestions } from '@giraffesyo/timeclock/react';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { Modal } from '@parallelworks/ui';
import { ArrowRightIcon, CloseIcon, CopyIcon, MoreIcon, StartIcon, TrashIcon } from '@parallelworks/ui/icons';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useFormatter, useTranslations } from 'use-intl';
import { Button, buttonClass } from '@/components/button';
import { clock, useContinue } from '@/components/clock-bar';
import { useEntrySecondaryActions } from '@/components/entry-action-menu';
import { ErrorNote } from '@/components/page';
import { ProjectSelect, useProjectName } from '@/components/project-select';
import { SplitEntryDialog } from '@/components/split-entry-dialog';
import { type Entry, useDeleteEntry, useSaveEntry } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { addDays, at, type Day, dayOf, daysApart, hoursMinutes, timeInput } from '@/lib/time';
import { useZone } from '@/lib/zone';

/** The day a stretch ends on when only its times say: an end at or before the start is the next day's. */
const endsOn = (day: Day, start: string, end: string): Day => (end <= start ? addDays(day, 1) : day);

/**
 * Adds or edits a stretch of time. Times are in the organization's time
 * zone. An end at or before the start is the next day, so a night shift is
 * one entry. An entry that ends on some other day, such as a clock left
 * running for longer than a day, keeps that day and shows it, to change.
 */
export function EntryDialog({
  open,
  onClose,
  entry,
  day,
  personId,
  start,
  end,
  note,
  anchor,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  /** The entry to edit; absent adds one. */
  entry?: Entry;
  /** The day a new entry starts on. */
  day: Day;
  /** Whose time a new entry is; absent is the caller's. */
  personId?: string;
  /** The HH:mm a new entry starts and ends at, when the caller already knows. */
  start?: string;
  end?: string;
  /** What a new entry is about, when the caller already knows. */
  note?: string;
  /** Calendar entries edit beside their block, without interrupting the page. */
  anchor?: HTMLElement | null;
  /** Told what was saved, before the dialog closes. */
  onSaved?: (saved: Entry) => void;
}) {
  const [splitting, setSplitting] = useState<Entry | null>(null);
  if (!open) return null;
  // Replace the editor: after splitting, its fields would describe the old span.
  if (splitting) {
    return (
      <SplitEntryDialog
        entry={splitting}
        onClose={() => {
          setSplitting(null);
          onClose();
        }}
      />
    );
  }
  // A fresh form per entry: remounting on the key resets every field.
  return (
    <Form
      key={entry?.id ?? `new-${day}-${start}-${end}`}
      onClose={onClose}
      entry={entry}
      day={day}
      personId={personId}
      from={start ?? '09:00'}
      to={end ?? '17:00'}
      about={note ?? ''}
      anchor={anchor}
      onSaved={onSaved}
      onSplit={() => setSplitting(entry ?? null)}
    />
  );
}

function Form({
  onClose,
  entry,
  day,
  personId,
  from,
  to,
  about,
  anchor,
  onSaved,
  onSplit,
}: {
  onClose: () => void;
  entry?: Entry;
  day: Day;
  personId?: string;
  from: string;
  to: string;
  about: string;
  anchor?: HTMLElement | null;
  onSaved?: (saved: Entry) => void;
  onSplit: () => void;
}) {
  const t = useTranslations('entry');
  const tc = useTranslations('common');
  const tclock = useTranslations('clock');
  const format = useFormatter();
  const projectName = useProjectName();
  const { settings, person: me } = useSession();
  const zone = useZone(entry?.personId ?? personId);
  const save = useSaveEntry();
  const duplicate = useSaveEntry();
  const remove = useDeleteEntry();
  const again = useContinue();

  const [date, setDate] = useState(entry ? dayOf(entry.startedAt, zone) : day);
  const [start, setStart] = useState(entry ? timeInput(entry.startedAt, zone) : from);
  const [end, setEnd] = useState(entry?.endedAt ? timeInput(entry.endedAt, zone) : entry ? '' : to);
  // The day the end is on, where the times alone would say another; absent follows the times.
  const [until, setUntil] = useState<Day | null>(() => {
    if (!entry?.endedAt) return null;
    const ends = dayOf(entry.endedAt, zone);
    return ends === endsOn(date, start, end) ? null : ends;
  });
  const [projectId, setProjectId] = useState(entry?.projectId ?? '');
  const [note, setNote] = useState(entry?.note ?? about);
  const [invalid, setInvalid] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  // Your own time offers what you tracked before, as the clock does.
  const known = useSyncExternalStore(clock.subscribe, clock.getState, clock.getState);
  const mine = (entry?.personId ?? personId ?? me.id) === me.id;
  const noteField = useRef<HTMLTextAreaElement>(null);
  const suggestions = useSuggestions({
    field: noteField,
    suggestions: mine && known.status === 'ready' ? matchingWork(known, note, projectId) : [],
    projects: known.projects,
    label: tclock('suggestions'),
    onTake: (work) => {
      setNote(work.note);
      setProjectId(work.projectId ?? '');
    },
  });
  useLayoutEffect(() => {
    if (deleting) cancelDelete.current?.focus({ preventScroll: true });
  }, [deleting]);
  // What you worked on comes first, as the field to type into. A frame
  // later, once the popover shows and the modal has noted what to return
  // focus to on close.
  useEffect(() => {
    const frame = requestAnimationFrame(() => noteField.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const time = (iso: string) => format.dateTime(new Date(iso), { hour: 'numeric', minute: '2-digit', timeZone: zone });
  const range = (e: Entry) =>
    e.endedAt
      ? t('range', { start: time(e.startedAt), end: time(e.endedAt) })
      : t('rangeRunning', { start: time(e.startedAt) });

  const running = !!entry && !entry.endedAt;
  // A field left as the entry has it keeps the entry's own instant: its
  // seconds, and which pass of an hour the clocks repeat.
  const kept = (iso: string | null | undefined, day: Day, time: string) =>
    iso && dayOf(iso, zone) === day && timeInput(iso, zone) === time ? iso : null;
  const startedAt = kept(entry?.startedAt, date, start) ?? at(date, start, zone);
  const endDay = until ?? endsOn(date, start, end);
  const endedAt = end === '' ? null : (kept(entry?.endedAt, endDay, end) ?? at(endDay, end, zone));
  // A clock running since an earlier day can stop on any day since, so its end day is asked for too.
  const showEndDay = end !== '' && (until !== null || (running && date < dayOf(new Date().toISOString(), zone)));
  const overnight = !showEndDay && end !== '' && end <= start;
  const backwards = !!startedAt && !!endedAt && Date.parse(endedAt) <= Date.parse(startedAt);
  const length = startedAt && endedAt && !backwards ? hoursMinutes(Date.parse(endedAt) - Date.parse(startedAt)) : null;

  const submit = async () => {
    if (!startedAt || (!endedAt && !running) || backwards) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    try {
      const saved = await save.mutateAsync({
        id: entry?.id,
        personId: entry ? undefined : personId,
        projectId: projectId || undefined,
        startedAt,
        endedAt: endedAt ?? undefined,
        note,
      });
      onSaved?.(saved);
      // What was just written is suggested next time, here and on the clock.
      void clock.refresh();
      onClose();
    } catch {
      // Shown below from save.error; the dialog stays open to fix it.
    }
  };

  const secondaryActions = useEntrySecondaryActions(entry, onSplit);
  const actions = entry && (
    <>
      {/* Starting again runs your clock, so only from your own time. */}
      {entry.endedAt && entry.personId === me.id && (
        <Button
          variant="primary"
          className="!size-9 !rounded-full !p-0"
          aria-label={t('continue')}
          title={t('continue')}
          icon={<StartIcon aria-hidden className="!size-5" />}
          disabled={deleting}
          onClick={() => {
            void again.start(entry);
            onClose();
          }}
        />
      )}
      {entry.endedAt && (
        <Button
          variant="ghost"
          className="!size-9 !p-0"
          aria-label={t('duplicate')}
          title={t('duplicate')}
          icon={<CopyIcon aria-hidden className="!size-5" />}
          loading={duplicate.isPending}
          disabled={deleting}
          onClick={async () => {
            if (!startedAt || !endedAt || backwards) {
              setInvalid(true);
              return;
            }
            try {
              await duplicate.mutateAsync({ projectId: projectId || undefined, startedAt, endedAt, note });
              onClose();
            } catch {
              /* The panel stays open and shows the error. */
            }
          }}
        />
      )}
      <Menu as="div" className="relative">
        <MenuButton
          ref={actionsButton}
          className={buttonClass('ghost', 'md', '!size-9 !p-0')}
          aria-label={t('actions')}
          title={t('actions')}
          disabled={deleting || save.isPending || duplicate.isPending}
        >
          <MoreIcon aria-hidden className="!size-5" />
        </MenuButton>
        <MenuItems modal={false} className="popover absolute left-0 top-full z-10 mt-1 min-w-40 p-1 focus:outline-none">
          {secondaryActions.map((action) => (
            <MenuItem key={action.label} disabled={action.disabled}>
              <button
                type="button"
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm data-focus:bg-muted disabled:opacity-50 [&>svg]:size-4"
                onClick={action.onClick}
              >
                {action.icon}
                {action.label}
              </button>
            </MenuItem>
          ))}
          <MenuItem>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-danger data-focus:bg-danger-subtle"
              onClick={() => setDeleting(true)}
            >
              <TrashIcon aria-hidden className="size-4" />
              {t('delete')}
            </button>
          </MenuItem>
        </MenuItems>
      </Menu>
    </>
  );

  const requireNote = settings.requireDescription && (!running || !!end);

  const content = (
    <>
      <div className="mb-2 flex min-h-8 items-center gap-1">
        {actions}
        <span className="flex-1" />
        <Button
          variant="ghost"
          className="!size-8 !p-0"
          aria-label={t('close')}
          title={t('close')}
          icon={<CloseIcon aria-hidden className="!size-4" />}
          onClick={onClose}
        />
      </div>
      {deleting && entry ? (
        <section aria-labelledby="entry-delete-title">
          <h2 id="entry-delete-title" className="text-base font-semibold">
            {t('deleteTitle')}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('deleteDescription', { range: range(entry), project: projectName(entry.projectId) })}
          </p>
          {remove.isError && <ErrorNote className="mt-3" context={t('deleteFailed')} error={remove.error} />}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              className={buttonClass()}
              ref={cancelDelete}
              disabled={remove.isPending}
              onClick={() => {
                setDeleting(false);
                remove.reset();
                requestAnimationFrame(() => actionsButton.current?.focus({ preventScroll: true }));
              }}
            >
              {tc('cancel')}
            </button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(entry.id);
                  onClose();
                } catch {
                  // Keep the confirmation open so deletion can be retried.
                }
              }}
            >
              {t('delete')}
            </Button>
          </div>
        </section>
      ) : (
        <form
          // The server's own reasons are shown, as on the clock, rather than the browser's.
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            ref={noteField}
            className="entry-note"
            {...suggestions.fieldProps}
            aria-label={tc('note')}
            rows={1}
            required={requireNote}
            maxLength={2000}
            value={note}
            placeholder={requireNote ? t('notePlaceholderRequired') : t('notePlaceholder')}
            onChange={(e) => {
              setNote(e.target.value);
              suggestions.open();
            }}
            // A new entry offers earlier work as soon as the note is chosen;
            // one already written waits until its note is changed.
            onFocus={entry ? undefined : suggestions.open}
            onBlur={suggestions.close}
            onKeyDown={(e) => {
              if (suggestions.keyDown(e)) return;
              // Enter saves, as in a one-line field; Shift+Enter breaks the line.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          {suggestions.list}
          <div className="mt-2 flex items-center gap-2">
            <ProjectSelect
              className="min-w-0 max-w-[65%]"
              value={projectId}
              onChange={setProjectId}
              required={settings.requireProject && (!running || !!end)}
            />
            <span className="flex-1" />
            <input
              type="date"
              className="entry-day"
              aria-label={t('day')}
              value={date}
              onChange={(e) => {
                // The end moves with the start, so the entry keeps its length on another day.
                if (until && date && e.target.value) setUntil(addDays(until, daysApart(date, e.target.value)));
                setDate(e.target.value);
              }}
            />
          </div>
          {showEndDay && (
            <label className="flex items-center justify-end gap-1 text-sm text-muted-foreground">
              {t('ends')}
              <input
                type="date"
                className="entry-day"
                aria-label={t('endDay')}
                value={endDay}
                min={date}
                onChange={(e) => setUntil(e.target.value || null)}
              />
            </label>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-3">
            <div className="flex items-center gap-2">
              <input
                type="time"
                className="entry-time"
                aria-label={t('start')}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
              <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <input
                type="time"
                className="entry-time"
                aria-label={running ? t('endRunning') : t('end')}
                title={running ? t('endRunning') : undefined}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </div>
            <span className="flex flex-1 flex-col px-1 leading-tight">
              <span className="text-sm font-medium whitespace-nowrap tabular-nums">
                {length ? t('length', length) : ''}
              </span>
              {overnight && <span className="text-xs text-muted-foreground">{t('nextDay')}</span>}
            </span>
            <Button type="submit" variant="primary" className="!h-10 !px-5" loading={save.isPending}>
              {tc('save')}
            </Button>
          </div>
          {invalid && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {backwards ? t('endBeforeStart') : t('invalid')}
            </p>
          )}
          {save.isError && <ErrorNote className="mt-3" context={t('saveFailed')} error={save.error} />}
          {duplicate.isError && <ErrorNote className="mt-3" context={t('saveFailed')} error={duplicate.error} />}
        </form>
      )}
    </>
  );

  const title = entry ? t('editTitle') : t('addTitle');
  if (anchor) {
    return (
      <EntryPopover anchor={anchor} onClose={onClose} title={title}>
        {content}
      </EntryPopover>
    );
  }
  return (
    <Modal
      open
      onClose={onClose}
      aria-label={title}
      dismissible={!save.isPending && !remove.isPending}
      className="w-[27rem] max-w-full px-4 pt-3 pb-4"
    >
      {content}
    </Modal>
  );
}

/** A panel beside a block on the calendar, which closes on a click elsewhere or Escape. */
export function EntryPopover({
  anchor,
  onClose,
  title,
  children,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.showPopover();
    // What scrolls the block: a block taller than the hours in view, as one
    // that runs on from the day before often is, starts above them.
    const scrollers: HTMLElement[] = [];
    for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY !== 'visible') scrollers.push(parent);
    }
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      // Beside the part of the block in view, not where it starts out of sight.
      const top = Math.max(rect.top, ...scrollers.map((s) => s.getBoundingClientRect().top));
      const left = rect.right + width + 12 < window.innerWidth ? rect.right + 8 : rect.left - width - 8;
      el.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
      el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    window.addEventListener('resize', position);
    const followScroll = (e: Event) => {
      if (e.target instanceof Node && !el.contains(e.target)) position();
    };
    window.addEventListener('scroll', followScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', followScroll, true);
      (anchor instanceof HTMLButtonElement ? anchor : anchor.querySelector('button'))?.focus({ preventScroll: true });
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={panel}
      popover="auto"
      role="dialog"
      aria-label={title}
      className="popover entry-popover"
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.newState === 'closed') onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
