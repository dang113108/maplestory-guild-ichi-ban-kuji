import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/** 可以點開看大圖的圖片：點圖片放大，點任何地方或按 Esc 關閉 */
export function ZoomImg({ src, alt = '', className, loading }: { src: string; alt?: string; className?: string; loading?: 'lazy' | 'eager' }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <img src={src} alt={alt} className={`zoomable ${className || ''}`} loading={loading} onClick={() => setOpen(true)} title="點一下放大" />
      {open &&
        createPortal(
          <div className="zoom" role="dialog" aria-label="放大圖片" onClick={() => setOpen(false)}>
            <img src={src} alt={alt} />
            <button className="zoom__close" aria-label="關閉">
              ✕
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
