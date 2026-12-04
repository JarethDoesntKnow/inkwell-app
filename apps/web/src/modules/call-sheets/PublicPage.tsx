import { useEffect, useState } from 'react';
import { type PublicCallSheet } from '@inkwell/shared/modules/call-sheets';
import { SheetPreview } from './Preview.js';
import './call-sheets.css';

export default function PublicPage({ token }: { token: string }) {
  const [view, setView] = useState<PublicCallSheet | null>();
  const path = '/api/public/callsheets/' + encodeURIComponent(token);
  useEffect(() => {
    document.title = 'Call sheet';
    document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    const directives = { robots: 'noindex, nofollow', referrer: 'no-referrer' };
    const metas = Object.entries(directives).map(([name, content]) => {
      const element = document.createElement('meta');
      element.name = name;
      element.content = content;
      document.head.appendChild(element);
      return element;
    });
    const controller = new AbortController();
    setView(undefined);
    fetch(path + '/view', { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Unavailable');
        const result = await response.json() as { data: PublicCallSheet };
        if (!controller.signal.aborted) setView(result.data);
      }).catch(() => { if (!controller.signal.aborted) setView(null); });
    return () => { controller.abort(); metas.forEach(element => element.remove()); };
  }, [path]);
  return <main className="cs-public">
    {view ? <><h1>{view.title}</h1><p>Release {view.revision}</p>
      <a className="btn" href={path + '/pdf'} rel="noreferrer">Download PDF</a>
      <SheetPreview view={view} />
    </> : <><h1>Call sheet</h1><p role="status">{view === undefined ? 'Loading call sheet…' : 'This call sheet link is unavailable.'}</p></>}
  </main>;
}
