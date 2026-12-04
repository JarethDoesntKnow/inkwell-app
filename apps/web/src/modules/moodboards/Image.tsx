import { useImageRetry } from '../../kernel/ui/useImageRetry.js';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { MoodCrop } from '@inkwell/shared/modules/moodboards';

export function usePreview(file?: File) {
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return preview?.file === file ? preview?.url : undefined;
}

export function MoodImage({ src, alt, crop, eager = false, recovery, wrap = image => image }: {
  src?: string; alt: string; crop?: MoodCrop | null; eager?: boolean; recovery?: string; wrap?: (image: ReactNode) => ReactNode;
}) {
  const { failed, retry, fail } = useImageRetry(src);
  const [size, setSize] = useState<{ src: string; w: number; h: number }>();
  if (!src || failed) return <>
    {wrap(<div className="mb-image-status">Image unavailable</div>)}
    {failed && <button type="button" className="btn" onClick={retry}>Retry</button>}
    {failed && recovery && <p className="mb-image-status">{recovery}</p>}
  </>;
  const framed = crop && size?.src === src;
  const style: CSSProperties | undefined = framed ? {
    aspectRatio: (crop.w * size.w) / (crop.h * size.h),
  } : undefined;
  return wrap(<div className={framed ? 'mb-image-crop' : undefined} style={style}>
    <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} referrerPolicy="no-referrer"
      style={framed ? { width: `${100 / crop.w}%`, left: `${-crop.x / crop.w * 100}%`, top: `${-crop.y / crop.h * 100}%` } : undefined}
      onLoad={e => setSize({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
      onError={() => fail()} />
  </div>);
}
