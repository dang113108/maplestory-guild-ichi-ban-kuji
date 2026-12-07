import { Field } from './kit';

export interface EventForm {
  name: string;
  coverUrl: string;
  startAt: string; // datetime-local 的值
  endAt: string;
  description: string;
}

/** 活動名稱、時間、封面、說明 */
export function EventFields({ v, onChange }: { v: EventForm; onChange: (p: Partial<EventForm>) => void }) {
  return (
    <div className="form-grid">
      <Field label="活動名稱">
        <input value={v.name} maxLength={60} required onChange={(e) => onChange({ name: e.target.value })} />
      </Field>
      <Field label="封面圖網址" hint="選填，https 開頭">
        <input type="url" value={v.coverUrl} maxLength={500} placeholder="https://" onChange={(e) => onChange({ coverUrl: e.target.value })} />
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
