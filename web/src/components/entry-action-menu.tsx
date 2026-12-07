import { useErrorMessage } from '@parallelworks/problem/react';
import { type MenuAction, type MenuEntry, toast, useMenuOpenedBy, useOpenMenu } from '@parallelworks/ui';
import { CopyIcon, EditIcon, MoreIcon, PinFilledIcon, PinIcon, SplitIcon } from '@parallelworks/ui/icons';
import { type CSSProperties, type ReactNode, useId } from 'react';
import { useTranslations } from 'use-intl';
import { useEntryFavorite } from '@/components/favorites';
import { type Entry, useSaveEntry } from '@/lib/queries';
import { useSession } from '@/lib/session';

/** These actions apply to the saved entry, not to unsaved changes in the editor. */
export function useEntrySecondaryActions(entry: Entry | undefined, onSplit: () => void): MenuAction[] {
  const t = useTranslations('entryActions');
  const { person } = useSession();
  const canPin = !!entry && !entry.locked && entry.personId === person.id && !!(entry.note.trim() || entry.projectId);
  const { pinned, pending, toggle } = useEntryFavorite(entry ?? { note: '' }, canPin);
  if (!entry || entry.locked) return [];
  const actions: MenuAction[] = [];
  if (entry.endedAt) actions.push({ label: t('split'), icon: <SplitIcon />, onClick: onSplit });
  if (canPin) {
    actions.push({
      label: t(pinned ? 'unpin' : 'pin'),
      icon: pinned ? <PinFilledIcon /> : <PinIcon />,
      disabled: pending,
      onClick: toggle,
    });
  }
  return actions;
}

/** Share actions between editable calendar blocks and list rows. */
export function EntryActionMenu({
  as: Row = 'div',
  entry,
  title,
  onEdit,
  onSplit,
  triggerClassName = 'tl-entry-menu',
  children,
  ...rowProps
}: {
  as?: 'div' | 'li';
  className?: string;
  style?: CSSProperties;
  'data-entry'?: string;
  'data-tooltip-id'?: string;
  'data-tooltip-content'?: string;
  children: ReactNode;
  entry: Entry;
  title: string;
  triggerClassName?: string;
  onEdit: () => void;
  onSplit: () => void;
}) {
  const t = useTranslations('entryActions');
  const te = useTranslations('entry');
  const openMenu = useOpenMenu();
  const openedBy = useMenuOpenedBy();
  const triggerId = useId();
  const duplicate = useSaveEntry();
  const errorMessage = useErrorMessage();
  const secondary = useEntrySecondaryActions(entry, onSplit);
  const items: MenuEntry[] = [{ label: te('edit'), icon: <EditIcon />, onClick: onEdit }];
  const { projectId, note, startedAt, endedAt } = entry;
  if (endedAt) {
    items.push({
      label: te('duplicate'),
      icon: <CopyIcon />,
      disabled: duplicate.isPending,
      // Copy to the caller, as in the editor, but use the exact saved instants.
      onClick: () =>
        duplicate.mutate(
          { projectId, note, startedAt, endedAt },
          { onError: (err) => toast.error(errorMessage(err), { title: te('saveFailed') }) },
        ),
    });
  }
  items.push(...secondary);
  const options = { closeOn: ['wheel', 'resize', 'blur'] } as const;
  const more = t('more', { title });

  return (
    <Row
      {...rowProps}
      onContextMenu={(e) => {
        if (e.shiftKey) return;
        e.stopPropagation();
        if (!e.clientX && !e.clientY && e.target instanceof Element) {
          e.preventDefault();
          openMenu(e.target, items, options);
        } else openMenu(e, items, options);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.target instanceof Element) openMenu(e.target, items, options);
      }}
    >
      {children}
      <button
        id={triggerId}
        type="button"
        className={triggerClassName}
        aria-label={more}
        aria-haspopup="menu"
        aria-expanded={openedBy?.id === triggerId}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          openMenu(e.currentTarget, items, options);
        }}
      >
        <MoreIcon aria-hidden />
      </button>
    </Row>
  );
}
