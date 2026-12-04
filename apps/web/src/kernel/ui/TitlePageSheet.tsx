import type React from 'react';
import type { TitlePage } from '@inkwell/shared/kernel';

/** Exact title page layout (8.5×11in, 12pt Courier), shared by print preview and the title page editor. */
export function TitlePageSheet({ tp, watermark = '', ariaLabel = 'Title page', showPlaceholder = false, style }: { tp: TitlePage; watermark?: string; ariaLabel?: string; showPlaceholder?: boolean; style?: React.CSSProperties }) {
  return (
    <div className="ppage" aria-label={ariaLabel} style={style}>
      <div style={{ position: 'absolute', top: '3.5in', left: 0, right: 0, textAlign: 'center', whiteSpace: 'pre-wrap' }}>
        <div style={{ textTransform: 'uppercase' }}>{tp.title || (showPlaceholder ? 'TITLE' : '')}</div>
        <div style={{ marginTop: '4em' }}>{tp.credit}</div>
        <div style={{ marginTop: '1em' }}>{tp.authors}</div>
        {tp.source && <div style={{ marginTop: '3em' }}>{tp.source}</div>}
        {tp.notes && <div style={{ marginTop: '3em' }}>{tp.notes}</div>}
      </div>
      <div style={{ position: 'absolute', bottom: '1in', left: '1.5in', whiteSpace: 'pre-wrap' }}>{[tp.contact, tp.copyright].filter(Boolean).join('\n')}</div>
      <div style={{ position: 'absolute', bottom: '1in', right: '1in' }}>{tp.draftDate}</div>
      {watermark && <div className="wm">{watermark.toUpperCase()}</div>}
    </div>
  );
}
