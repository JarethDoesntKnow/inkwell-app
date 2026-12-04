import { useEffect, useState } from 'react';

export function useImageRetry(src: string | undefined) {
  const [failedSource, setFailedSource] = useState<string>();
  const failed = !!src && failedSource === src;
  const retry = () => setFailedSource(undefined);
  useEffect(() => {
    if (!failed) return;
    function onVisibility() {
      if (document.visibilityState === 'visible') retry();
    }
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [failed]);
  return { failed, retry, fail: () => setFailedSource(src) };
}
