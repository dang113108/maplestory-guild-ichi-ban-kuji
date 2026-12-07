import type { SectionProps } from '../ManagePage';
import { Panel, SaveBar, useDraft } from '../kit';
import { EventFields, type EventForm } from '../EventFields';
import { fromLocalInput, toLocalInput } from '../../lib/format';
import { useBusy } from '../../ui/controls';

export function InfoSection({ data, call }: SectionProps) {
  const ev = data.event;
  const server: EventForm = { name: ev.name, coverUrl: ev.coverUrl || '', startAt: toLocalInput(ev.startAt), endAt: toLocalInput(ev.endAt), description: ev.description || '' };
  const { draft, patch, isDirty, reset } = useDraft(server, 'info', '活動資訊');
  const [busy, run] = useBusy();

  const save = () =>
    run(() =>
      call('event.update', { ...draft, startAt: fromLocalInput(draft.startAt), endAt: fromLocalInput(draft.endAt) }, '已儲存活動資訊', 'info'),
    );

  return (
    <Panel title="活動資訊" desc="名稱、時間與說明的修改會記錄在公開變更紀錄。">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <EventFields v={draft} onChange={patch} prizes={data.prizes} eventId={data.event.id} />
      </form>
      <SaveBar show={isDirty} busy={busy} onSave={save} onDiscard={reset} />
    </Panel>
  );
}
