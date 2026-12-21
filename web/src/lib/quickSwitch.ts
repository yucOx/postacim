import type { Community, DmInfo, FriendInfo, GdmInfo } from '../state/appStore';

export interface Destination {
  kind: 'friend' | 'dm' | 'group' | 'community' | 'text' | 'voice';
  id: string;
  name: string;
  parent?: string;
}

export function destinations(
  friends: FriendInfo[], dms: DmInfo[], groups: GdmInfo[], communities: Community[],
): Destination[] {
  const withDm = new Set(dms.map((dm) => dm.peer.id));
  const result: Destination[] = [];
  for (const dm of dms) result.push({ kind: 'dm', id: dm.id, name: dm.peer.nick });
  for (const group of groups) result.push({ kind: 'group', id: group.id, name: group.name });
  for (const friend of friends) {
    if (!withDm.has(friend.id)) result.push({ kind: 'friend', id: friend.id, name: friend.nick });
  }
  for (const community of communities) {
    result.push({ kind: 'community', id: community.id, name: community.name });
    for (const channel of community.channels) {
      result.push({ kind: channel.type, id: channel.id, name: channel.name, parent: community.name });
    }
  }
  return result;
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i');

export function rankDestinations(rows: Destination[], query: string): Destination[] {
  const raw = query.trim();
  const prefix = raw.startsWith('@') || raw.startsWith('#') ? raw[0] : '';
  const term = fold(raw.slice(prefix.length).trim());
  const words = term.split(/\s+/);
  const hits: { row: Destination; score: number }[] = [];
  for (const row of rows) {
    if (prefix === '@' && row.kind !== 'friend' && row.kind !== 'dm') continue;
    if (prefix === '#' && !row.parent) continue;
    const name = fold(row.name);
    const haystack = row.parent ? name + ' ' + fold(row.parent) : name;
    if (!words.every((word) => haystack.includes(word))) continue;
    const score = name === term ? 0 : name.startsWith(term) ? 1 : name.includes(term) ? 2 : 3;
    hits.push({ row, score });
  }
  return hits.sort((a, b) => a.score - b.score).map(({ row }) => row);
}
