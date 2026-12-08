import { Field } from './kit';
import { coverPrompt, COVER_SPEC } from '../theme/spec';
import { usePromptStyle } from '../theme/promptStyle';
import { ImageToolButton } from '../ui/ImageTool';
import { useUI } from '../ui/AppUI';

export interface EventForm {
  name: string;
  coverUrl: string;
  startAt: string; // datetime-local 的值
  endAt: string;
  description: string;
}

/** 活動名稱、時間、封面、說明 */
/** datetime-local 的值 → 「2026/12/7–12/15」；跨年時兩邊都寫年份「2026/12/28–2027/1/3」 */
function periodText(a: string, b: string): string {
  const parse = (s: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    return m ? { y: m[1], md: `${Number(m[2])}/${Number(m[3])}` } : null;
  };
  const s = parse(a);
  const e = parse(b);
  if (!s || !e) return '';
  return `${s.y}/${s.md}–${s.y === e.y ? '' : e.y + '/'}${e.md}`;
}

export function EventFields({
  v,
  onChange,
  prizes = [],
  eventId = 'new',
}: {
  v: EventForm;
  onChange: (p: Partial<EventForm>) => void;
  prizes?: { tier: string; name: string }[];
  eventId?: string;
}) {
  const { toast } = useUI();
  const style = usePromptStyle(eventId);
  // 建立活動時還沒有獎品：提示詞等設好獎品後再複製
  const isNew = eventId === 'new';
  const copyPrompt = () =>
    navigator.clipboard
      .writeText(coverPrompt({ eventName: v.name, prizes, combo: style.combo, period: periodText(v.startAt, v.endAt) }))
      .then(() => toast(prizes.length ? '已複製海報的 AI 提示詞' : '已複製，但還沒有獎品，海報裡不會列出獎品', !prizes.length))
      .catch(() => toast('無法複製，請手動選取', true));
  return (
    <div className="form-grid">
      <Field label="活動名稱">
        <input value={v.name} maxLength={60} required onChange={(e) => onChange({ name: e.target.value })} />
      </Field>
      <Field
        label="活動海報"
        hint={
          isNew
            ? `選填。活動的主視覺海報，${COVER_SPEC.note}。建立活動、設好獎品後，再到「活動資訊」複製海報提示詞，海報才會列出獎品。`
            : prizes.length
              ? `選填。活動的主視覺海報，${COVER_SPEC.note}`
              : `選填。活動的主視覺海報，${COVER_SPEC.note}。建議先到「獎品」設好獎項再複製提示詞，海報才會列出獎品。`
        }
      >
        <input type="url" value={v.coverUrl} maxLength={500} placeholder="上傳後自動填入" onChange={(e) => onChange({ coverUrl: e.target.value })} />
        <span className="url-tools">
          <ImageToolButton
            target={{ width: COVER_SPEC.width, height: COVER_SPEC.height, label: '活動海報', kind: 'cover', eventId: eventId === 'new' ? '' : eventId }}
            currentUrl={v.coverUrl}
            onUrl={(u) => onChange({ coverUrl: u })}
          />
          {!isNew && (
            <button type="button" className="btn btn--small btn--ghost" onClick={copyPrompt}>
              複製海報提示詞
            </button>
          )}
        </span>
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
