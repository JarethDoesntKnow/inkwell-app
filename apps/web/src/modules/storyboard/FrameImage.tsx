import { useImageRetry } from '../../kernel/ui/useImageRetry.js';
import { useLocalPreview } from './media.js';

export function FrameImage({ src, alt, className = 'sb-image', onUnavailable, onAvailable }: { src: string; alt: string; className?: string; onUnavailable?: () => void; onAvailable?: () => void }) {
  const { failed, retry, fail } = useImageRetry(src);
  return failed
    ? <div className="sb-missing">
        <span>Image unavailable</span>
        {alt && <small>{alt}</small>}
        <button type="button" onClick={retry}>Retry</button>
      </div>
    : <img className={className} src={src} alt={alt} loading="lazy" onLoad={onAvailable} onError={() => { fail(); onUnavailable?.(); }} />;
}


export function UploadPreview({ file, className = 'sb-image' }: { file: File; className?: string }) {
  const url = useLocalPreview(file);
  return url && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
    ? <img className={className} src={url} alt="" />
    : <div className="sb-pending">Pending image</div>;
}
