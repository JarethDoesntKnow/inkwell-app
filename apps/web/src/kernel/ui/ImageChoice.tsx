import { useEffect, useState } from 'react';

export function ImageChoice({ projectId, assetId }: { projectId: string; assetId: string }) {
  const url = '/api/projects/' + encodeURIComponent(projectId) + '/production-media/' + encodeURIComponent(assetId);
  const [metadata, setMetadata] = useState<{ url: string; filename: string | null }>();
  useEffect(() => {
    const request = new AbortController();
    fetch(url + '/metadata', { signal: request.signal }).then(async response => {
      if (!response.ok) return;
      const { filename } = await response.json() as { filename: string | null };
      if (!request.signal.aborted) setMetadata({ url, filename });
    }).catch(() => {});
    return () => request.abort();
  }, [url]);

  return <span className="conflict-image-choice">
    <img src={url + '?variant=thumb'} alt="Image choice thumbnail" width={48} height={48} loading="lazy" />
    {metadata?.url === url && metadata.filename ? metadata.filename : 'Image'}
  </span>;
}
