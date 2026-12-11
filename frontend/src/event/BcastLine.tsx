import { charUnits, graphemes, isEmoji } from '../lib/bcastText';

/**
 * 廣播框的一行字：每個字固定寬度（中文 1em、半形 0.6em 等寬字型），
 * 不受字型影響，畫出來的寬度跟 wrapMsg 算的一模一樣，不會超出格子。
 * emoji 字型本身比 1em 寬，另外縮小塞進 1em 的格子。
 */
export function BcastLine({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span className={`bline ${className}`}>
      {graphemes(text).map((ch, i) => (
        <i key={i} className={isEmoji(ch) ? 'is-wide is-emoji' : charUnits(ch) > 3 ? 'is-wide' : ''}>
          {ch}
        </i>
      ))}
    </span>
  );
}
