import { Field } from './kit';
import { buildPrompt, COVER_SPEC } from '../theme/spec';
import { useUI } from '../ui/AppUI';

export interface EventForm {
  name: string;
  coverUrl: string;
  startAt: string; // datetime-local 的值
  endAt: string;
  description: string;
}

/** 活動名稱、時間、封面、說明 */
export function EventFields({ v, onChange, prizes = [] }: { v: EventForm; onChange: (p: Partial<EventForm>) => void; prizes?: { tier: string; name: string }[] }) {
  const { toast } = useUI();
  const copyPrompt = () =>
    navigator.clipboard
      .writeText(buildPrompt(COVER_SPEC.prompt, v.name, prizes))
      .then(() => toast('已複製封面的 AI 提示詞'))
      .catch(() => toast('無法複製，請手動選取', true));
  return (
    <div className="form-grid">
      <Field label="活動名稱">
        <input value={v.name} maxLength={60} required onChange={(e) => onChange({ name: e.target.value })} />
      </Field>
      <Field label="封面圖網址" hint={`選填，https 開頭。${COVER_SPEC.note}`}>
        <input type="url" value={v.coverUrl} maxLength={500} placeholder="https://" onChange={(e) => onChange({ coverUrl: e.target.value })} />
        <button type="button" className="btn btn--small btn--ghost cover-prompt" onClick={copyPrompt}>
          複製封面 AI 提示詞
        </button>
      </Field>
      <Field label="開始時間">
        <input type="datetime-local" value={v.startAt} required onChange={(e) => onChange({ startAt: e.target.value })} />
      </Field>
      <Field label="結束時間">
        <input type="datetime-local" value={v.endAt} required onChange={(e) => onChange({ endAt: e.target.value })} />
      </Field>
      <Field label="活動說明" hint="選填" full>
        <textarea rows={4} value={v.description} maxLength={1000} onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
    </div>
  );
}
