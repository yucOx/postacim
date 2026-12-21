import { describe, expect, it } from 'vitest';
import { destinations, rankDestinations, type Destination } from './quickSwitch';

const rows: Destination[] = [
  { kind: 'dm', id: 'a', name: 'çağrı' },
  { kind: 'friend', id: 'b', name: 'Çağrıcan' },
  { kind: 'text', id: 'c', name: 'genel', parent: 'İzmir' },
  { kind: 'voice', id: 'd', name: 'genel', parent: 'Ankara' },
  { kind: 'community', id: 'e', name: 'Genel' },
];

describe('quick switcher', () => {
  it('finds people by Turkish name or ASCII equivalent', () => {
    expect(rankDestinations(rows, '@CAGRI').map(r => r.id)).toEqual(['a', 'b']);
  });
  it('distinguishes channels by community and ignores surrounding whitespace', () => {
    expect(rankDestinations(rows, ' #izmir genel ')).toEqual([rows[2]]);
    expect(rankDestinations(rows, '#genel')).toEqual(rows.slice(2, 4));
    expect(rankDestinations(rows, '@genel')).toEqual([]);
  });
  it('prioritizes exact matches without mutating the source', () => {
    const source = rows.slice().reverse();
    expect(rankDestinations(source, 'çağrı')[0]).toEqual(rows[0]);
    expect(rankDestinations(source, '')).toEqual(source);
  });
  it('keeps only one result for a friend with an existing chat', () => {
    const peer = { id: 'person', nick: 'Alex' };
    const result = destinations([{ ...peer, public_key: '' }], [
      { peer, id: 'chat', key_version: 1, last_message_at: null },
    ], [], []);
    expect(result).toEqual([{ kind: 'dm', id: 'chat', name: 'Alex' }]);
  });
});
