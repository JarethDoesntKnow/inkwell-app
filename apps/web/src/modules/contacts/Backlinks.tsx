import { useMemo } from 'react';
import type { Doc } from 'yjs';
import { canonicalName } from '@inkwell/shared/kernel';
import { projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import type { Contacts } from '@inkwell/shared/modules/contacts';
import { openEntity } from '../../core/graph/navigation.js';
import { openView } from '../../core/modules/navigation.js';

export function ContactBacklinks({ doc, directory, id }: { doc: Doc; directory: Contacts; id: string }) {
  const sheets = useMemo(() => projectCallSheets(doc).sheets.filter(sheet =>
    sheet.recipients.some(row => row.contactId && directory.resolution.get(row.contactId) === id)), [doc, directory, id]);
  const characters = [...new Set(directory.casting.filter(row => row.personId === id).map(row => row.characterId))].flatMap(id => {
    const character = id && directory.characters.get(id);
    return character ? [character] : [];
  });
  return <section>
    <h3>Backlinks</h3>
    {!sheets.length && !characters.length && <p>No character or call sheet links yet.</p>}
    <ul className="contacts-list">
      {characters.map(character => <li key={character.id}><button className="btn" onClick={() => openEntity('character:' + canonicalName(character.name))}>
        Character · {character.name}
      </button></li>)}
      {sheets.map(sheet => <li key={sheet.id}>
        <div className="row wrap contacts-actions">
          <button className="btn" onClick={() => openView({ kind: 'callsheets.sheet', payload: { sheetId: sheet.id } })}>
            Call sheet · {sheet.title || 'Untitled call sheet'}
          </button>
          <button className="btn" onClick={() => openView({ kind: 'schedule.day', payload: { dayId: sheet.dayId, ref: sheet.dayId } })}>
            Shoot day · {sheet.source.dayLabel}
          </button>
        </div>
      </li>)}
    </ul>
  </section>;
}
