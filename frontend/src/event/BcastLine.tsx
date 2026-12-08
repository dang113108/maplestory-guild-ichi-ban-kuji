import { charUnits } from '../lib/bcastText';

/**
 * 廣播框的一行字：每個字固定寬度（中文 1em、半形 0.6em 等寬字型），
 * 不受字型影響，畫出來的寬度跟 wrapMsg 算的一模一樣，不會超出格子。
 */
export function BcastLine({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span className={`bline ${className}`}>
      {Array.from(text).map((ch, i) => (
        <i key={i} className={charUnits(ch) > 3 ? 'is-wide' : ''}>
          {ch}
        </i>
      ))}
    </span>
  );
}
