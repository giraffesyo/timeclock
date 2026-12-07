import { useErrorMessage } from '@parallelworks/problem/react';
import { toast } from '@parallelworks/ui';
import { useTranslations } from 'use-intl';
import { type Entry, useFavorites, usePinFavorite, useUnpinFavorite } from '@/lib/queries';

export function useEntryFavorite(entry: Pick<Entry, 'note' | 'projectId'>, enabled = true) {
  const t = useTranslations('clock');
  const message = useErrorMessage();
  const note = entry.note.trim();
  const projectId = entry.projectId || undefined;
  const canPin = enabled && !!(note || projectId);
  const { data } = useFavorites(canPin);
  const pin = usePinFavorite();
  const unpin = useUnpinFavorite();
  const favorite = data?.find((item) => item.note === note && item.projectId === projectId);
  const pending = !canPin || !data || pin.isPending || unpin.isPending;

  return {
    pinned: !!favorite,
    pending,
    toggle: () => {
      if (pending) return;
      if (favorite) {
        unpin.mutate(favorite.id, { onError: (err) => toast.error(message(err), { title: t('unpinFailed') }) });
      } else {
        pin.mutate({ note, projectId }, { onError: (err) => toast.error(message(err), { title: t('pinFailed') }) });
      }
    },
  };
}
