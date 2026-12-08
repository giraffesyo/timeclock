import { ConfirmModal } from '@parallelworks/ui';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { controlClass, Field } from '@/components/field';
import { ErrorNote } from '@/components/page';
import { type Person, useAddFormerPerson } from '@/lib/queries';

/**
 * Adds someone who has left, to keep the time and time off they recorded:
 * inactive from the start. Mount it only while it is open; `initial` fills
 * it in, such as from their Toggl account.
 */
export function FormerPersonDialog({
  initial,
  onClose,
  onAdded,
}: {
  initial?: { name?: string; email?: string };
  onClose: () => void;
  onAdded?: (person: Person) => void;
}) {
  const t = useTranslations('settings.people.former');
  const tc = useTranslations('common');
  const add = useAddFormerPerson();
  const [name, setName] = useState(initial?.name ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [startDate, setStartDate] = useState('');

  return (
    <ConfirmModal
      open
      onClose={onClose}
      title={t('title')}
      description={t('description')}
      confirmLabel={tc('save')}
      confirmDisabled={!name.trim() || !email.trim()}
      closeOnConfirm={false}
      onConfirm={async () => {
        try {
          const person = await add.mutateAsync({
            name: name.trim(),
            email: email.trim(),
            startDate: startDate || null,
          });
          onAdded?.(person);
          onClose();
        } catch {
          // Shown below from add.error; the dialog stays open to fix it.
        }
      }}
    >
      <div className="space-y-3">
        <Field label={t('name')}>
          <input
            className={controlClass}
            value={name}
            maxLength={120}
            // biome-ignore lint/a11y/noAutofocus: the dialog's first field
            autoFocus
            onChange={(e) => {
              setName(e.target.value);
              add.reset();
            }}
          />
        </Field>
        <Field label={t('email')} hint={t('emailHint')}>
          <input
            className={controlClass}
            type="email"
            value={email}
            maxLength={254}
            onChange={(e) => {
              setEmail(e.target.value);
              add.reset();
            }}
          />
        </Field>
        <Field label={t('startDate')}>
          <input
            type="date"
            className={controlClass}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
        </Field>
      </div>
      {add.isError && <ErrorNote className="mt-3" context={t('failed')} error={add.error} />}
    </ConfirmModal>
  );
}
