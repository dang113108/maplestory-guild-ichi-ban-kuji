import { type MouseEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export type ZoomItem = { src: string; caption?: string };

/**
 * 可以點開看大圖的圖片：點圖片放大，點任何地方或按 Esc 關閉。
 * caption：大圖下方的名字。gallery＋index：一組圖片（例如一張籤抽到多個款式），可以用 ← → 或兩側按鈕切換。
 */
export function ZoomImg({ src, alt = '', className, loading, caption, gallery, index = 0 }: { src: string; alt?: string; className?: string; loading?: 'lazy' | 'eager'; caption?: string; gallery?: ZoomItem[]; index?: number }) {
  const [open, setOpen] = useState<number | null>(null);
  const items = gallery?.length ? gallery : [{ src, caption }];
  const many = items.length > 1;

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
      else if (many && e.key === 'ArrowRight') setOpen((i) => ((i ?? 0) + 1) % items.length);
      else if (many && e.key === 'ArrowLeft') setOpen((i) => ((i ?? 0) - 1 + items.length) % items.length);
      else return;
      e.stopPropagation();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, many, items.length]);

  const step = (d: number) => (e: MouseEvent) => {
    e.stopPropagation();
    setOpen((i) => ((i ?? 0) + d + items.length) % items.length);
  };
  const cur = open === null ? null : items[open];
  return (
    <>
      <img
        src={src}
        alt={alt}
        className={`zoomable ${className || ''}`}
        loading={loading}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(gallery?.length ? index : 0);
        }}
        title={caption ? `${caption}（點一下放大）` : '點一下放大'}
      />
      {cur &&
        createPortal(
          <div className="zoom" role="dialog" aria-label="放大圖片" onClick={() => setOpen(null)}>
            <figure className="zoom__fig">
              <img src={cur.src} alt={cur.caption || alt} />
              {(cur.caption || many) && (
                <figcaption>
                  {cur.caption}
                  {many && <span className="zoom__count">{(open ?? 0) + 1} / {items.length}</span>}
                </figcaption>
              )}
            </figure>
            {many && (
              <>
                <button className="zoom__nav zoom__nav--prev" aria-label="上一張" onClick={step(-1)}>
                  ‹
                </button>
                <button className="zoom__nav zoom__nav--next" aria-label="下一張" onClick={step(1)}>
                  ›
                </button>
              </>
            )}
            <button className="zoom__close" aria-label="關閉">
              ✕
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}