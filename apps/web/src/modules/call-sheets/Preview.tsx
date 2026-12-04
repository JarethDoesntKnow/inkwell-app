import { callSheetLines, type PublicCallSheet } from '@inkwell/shared/modules/call-sheets';

export function SheetPreview({ view }: { view: PublicCallSheet }) {
  return <section className="cs-preview" aria-label="Call sheet content">
    {view.recipient && <h2>{view.recipient.name}</h2>}
    {callSheetLines(view).map((line, index) => <p key={index}>{line}</p>)}
  </section>;
}
