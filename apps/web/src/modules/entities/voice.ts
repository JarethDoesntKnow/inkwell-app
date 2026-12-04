import { projectDb } from '../../kernel/document/projectRecords.js';

export function projectCharacterVoiceTraits(projectId: string | null) {
  const db = projectDb(projectId);
  return (name: string) => {
    const character = db.characters().find((record) => record.name.toUpperCase() === name);
    return { gender: character?.gender?.toLowerCase(), age: character?.age?.toLowerCase() };
  };
}
