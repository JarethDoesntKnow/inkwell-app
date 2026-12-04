import { compareImageChoices } from '../../production/registers.js';
import type { Doc } from 'yjs';
import {
  compareBytewise, plainProductionText, productionTextVersion, recoverProductionText, productionLimits, registerHasConflict, registerHeads, tupleKey, type FieldVersion,
} from '@inkwell/shared/kernel';
import { sceneChanges, type SceneChangeKind, type SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import { maxBoardCards, moodText, parseMoodText, readMoodRegisters, type MoodCrop, type MoodPlacement, type MoodTarget } from './schema.js';

type Fields = Map<string, FieldVersion[]>;
type Row = { id: string; exists: boolean; fields: Fields; conflicts: string[]; incomplete: boolean };
type Ordered = Row & { placement: MoodPlacement | undefined };
export type MoodCard = Ordered & {
  boardId: string | undefined; kind: 'image' | 'section' | undefined; title: string; caption: string; captionVersion?: ReturnType<typeof productionTextVersion>; unattachedUpload?: boolean;
  assetId: string | null; assetOperation?: string; alt: string; decorative: boolean; attribution: string; sourceUrl: string;
  crop: MoodCrop | null; recovery: boolean;
};
export type MoodLink = Row & {
  boardId: string | undefined; target: MoodTarget | undefined; labelSnapshot: string; label: string;
  review: SceneSnapshot | null; status: 'ready' | 'loading' | 'deleted'; changes: SceneChangeKind[];
};
export type MoodBoard = Ordered & { name: string; description: string; cards: MoodCard[]; links: MoodLink[]; overflow: boolean };
export type MoodSource = { label: string; snapshot?: SceneSnapshot } | null | undefined;
export type MoodHiddenConflict = {
  map: 'mbBoards' | 'mbCards' | 'mbLinks';
  id: string;
  boardId?: string;
  label: string;
  fields: Fields;
  conflicts: string[];
};

export const moodTargetKey = (target: MoodTarget) => target.kind === 'scene'
  ? tupleKey([target.kind, target.docId, target.sceneId]) : tupleKey([target.kind, target.id]);

const field = <T>(fields: Fields, key: string) => fields.get(key)?.[0]?.v as T | undefined;
function row(id: string, fields: Fields, required: string[]): Row {
  return {
    id, fields, exists: field(fields, 'exists') === true,
    incomplete: required.some(key => !fields.has(key)),
    conflicts: [...fields].filter(([, versions]) => registerHasConflict(versions)).map(([key]) => key).sort(compareBytewise),
  };
}

export function compareMoodOrder(a: Ordered, b: Ordered) {
  return compareBytewise(a.placement?.rank ?? '', b.placement?.rank ?? '') || compareBytewise(a.id, b.id);
}

export function projectMoodBoards(doc: Doc, resolve: (target: MoodTarget) => MoodSource = () => undefined) {
  const regs = readMoodRegisters(doc);
  let invalid = regs.invalid;
  let oversizedText = false;
  function note(id: string, field: 'description' | 'caption') {
    const root = moodText(id, field);
    const text = plainProductionText(doc, root);
    if (!text) {
      if (doc.share.has(root)) invalid++;
      return '';
    }
    if (text.length > productionLimits.localNote) oversizedText = true;
    if (text.length > productionLimits.hardStoredNote) { invalid++; return ''; }
    return text.toString();
  }

  const byBoard = new Map<string, MoodBoard>();
  const byCard = new Map<string, MoodCard>();
  const byLink = new Map<string, MoodLink>();
  for (const [id, fields] of regs.maps.get('mbBoards')!) {
    byBoard.set(id, {
      ...row(id, fields, ['name', 'placement']), name: field(fields, 'name') ?? '',
      description: note(id, 'description'), placement: field(fields, 'placement'), cards: [], links: [], overflow: false,
    });
  }
  for (const [id, fields] of regs.maps.get('mbCards')!) {
    const attachments = registerHeads(fields.get('assetId') ?? []);
    // The upload can commit locally while disconnected. An explicit concurrent edit takes precedence on merge.
    const attachment = attachments.find(version => !version.conditional) ?? attachments.reduce<FieldVersion | undefined>(
      (winner, version) => !winner || compareImageChoices(version, version.operationId, winner, winner.operationId) > 0 ? version : winner, undefined);
    const card: MoodCard = {
      ...row(id, fields, ['boardId', 'kind', 'placement']), boardId: field(fields, 'boardId'), kind: field(fields, 'kind'),
      placement: field(fields, 'placement'), title: field(fields, 'title') ?? '', caption: note(id, 'caption'),
      unattachedUpload: attachments.some(version => version.conditional && version.v !== attachment?.v),
      captionVersion: productionTextVersion(plainProductionText(doc, moodText(id, 'caption'))),
      assetOperation: attachment?.operationId, assetId: attachment?.v as string | null | undefined ?? null, alt: field(fields, 'alt') ?? '', decorative: field(fields, 'decorative') ?? false,
      attribution: field(fields, 'attribution') ?? '', sourceUrl: field(fields, 'sourceUrl') ?? '', crop: field(fields, 'crop') ?? null,
      recovery: false,
    };
    byCard.set(id, card);
  }
  const recoveryText = recoverProductionText(doc, root => {
    const parsed = parseMoodText(root);
    return !!parsed && !(parsed.field === 'description' ? byBoard : byCard).get(parsed.id)?.fields.has('exists');
  });
  for (const { root, text } of recoveryText) {
    const { id, field } = parseMoodText(root)!;
    if (field === 'description' || byCard.has(id)) continue;
    byCard.set(id, {
      ...row(id, new Map(), ['kind']), boardId: undefined, kind: undefined, placement: undefined,
      title: '', caption: text, assetId: null, alt: '', decorative: false, attribution: '', sourceUrl: '',
      crop: null, recovery: true,
    });
  }
  const sections = new Map<MoodCard, MoodCard[]>();
  const orphans: MoodCard[] = [];
  for (const card of byCard.values()) {
    const board = card.boardId === undefined ? undefined : byBoard.get(card.boardId);
    const parent = card.placement?.parentId;
    const section = parent == null || parent === card.boardId ? undefined : byCard.get(parent);
    const direct = parent != null && parent === card.boardId;
    const inSection = card.kind === 'image' && section?.kind === 'section' && section.exists &&
      !section.incomplete && section.boardId === card.boardId && section.placement?.parentId === card.boardId;
    card.recovery = card.incomplete || !board?.exists || (!direct && !inSection);
    if (!card.exists) {
      if (!card.fields.has('exists') && (card.fields.size || card.caption)) { card.recovery = true; orphans.push(card); }
      continue;
    }
    if (!board?.exists) {
      orphans.push(card);
      continue;
    }
    if (inSection && section) {
      let children = sections.get(section);
      if (!children) sections.set(section, children = []);
      children.push(card);
    } else board.cards.push(card);
  }
  orphans.sort(compareMoodOrder);
  for (const [id, fields] of regs.maps.get('mbLinks')!) {
    const target = field<MoodTarget>(fields, 'target');
    const source = target && resolve(target);
    const labelSnapshot = field<string>(fields, 'labelSnapshot') ?? '';
    const review = field<SceneSnapshot | null>(fields, 'review') ?? null;
    const link: MoodLink = {
      ...row(id, fields, ['boardId', 'target', 'labelSnapshot']),
      boardId: field(fields, 'boardId'), target, labelSnapshot, review,
      label: source?.label ?? labelSnapshot,
      status: source === undefined ? 'loading' : source === null ? 'deleted' : 'ready',
      changes: target?.kind === 'scene' && source !== undefined ? sceneChanges(review, source?.snapshot ?? null) : [],
    };
    byLink.set(id, link);
  }
  const recoveredLinks: MoodLink[] = [];
  const linkKeys = new Map<MoodBoard, Set<string>>();
  const shownLinks = new Set<string>();
  for (const link of [...byLink.values()].sort((a, b) => compareBytewise(a.id, b.id))) {
    const board = link.boardId === undefined ? undefined : byBoard.get(link.boardId);
    if (link.fields.get('exists')?.[0]?.v === false) continue;
    if (!link.exists || !board?.exists || link.incomplete) {
      recoveredLinks.push(link);
      continue;
    }
    const key = link.target ? moodTargetKey(link.target) : tupleKey([link.id]);
    let seen = linkKeys.get(board);
    if (!seen) linkKeys.set(board, seen = new Set());
    if (seen.has(key)) continue;
    seen.add(key);
    board.links.push(link);
    shownLinks.add(link.id);
  }
  for (const board of byBoard.values()) {
    board.cards.sort((a, b) => Number(a.recovery) - Number(b.recovery) || compareMoodOrder(a, b));
    board.cards = board.cards.flatMap(card => [card, ...(sections.get(card)?.sort(compareMoodOrder) ?? [])]);
    board.overflow = board.cards.length > maxBoardCards;
  }
  const hiddenConflicts: MoodHiddenConflict[] = [];
  for (const board of [...byBoard.values()].sort((a, b) => compareBytewise(a.id, b.id))) {
    if (!board.exists && board.conflicts.length) {
      hiddenConflicts.push({
        map: 'mbBoards', id: board.id, label: board.name || 'Deleted mood board',
        fields: board.fields, conflicts: board.conflicts,
      });
    }
  }
  for (const card of [...byCard.values()].sort((a, b) => compareBytewise(a.id, b.id))) {
    const onLiveBoard = card.exists && card.boardId !== undefined && byBoard.get(card.boardId)?.exists === true;
    if (!onLiveBoard && card.conflicts.length) {
      hiddenConflicts.push({
        map: 'mbCards', id: card.id, boardId: card.boardId,
        label: card.title || (card.kind === 'section' ? 'Deleted section' : 'Deleted card'),
        fields: card.fields, conflicts: card.conflicts,
      });
    }
  }
  for (const link of [...byLink.values()].sort((a, b) => compareBytewise(a.id, b.id))) {
    const onLiveBoard = shownLinks.has(link.id) && link.boardId !== undefined && byBoard.get(link.boardId)?.exists === true;
    if (!onLiveBoard && link.conflicts.length) {
      hiddenConflicts.push({
        map: 'mbLinks', id: link.id, boardId: link.boardId,
        label: link.label || 'Unavailable link',
        fields: link.fields, conflicts: link.conflicts,
      });
    }
  }
  const boards = [...byBoard.values()].filter(board => board.exists).sort(compareMoodOrder);
  return { recoveredDescriptions: recoveryText.filter(({ root }) => parseMoodText(root)?.field === 'description'), boards, byBoard, byCard, byLink, orphans, recoveredLinks, hiddenConflicts, blocked: regs.blocked, invalid, oversizedText };
}
