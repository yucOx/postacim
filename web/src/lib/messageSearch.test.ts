import { expect, test } from 'vitest';
import { searchMessages } from './messageSearch';

const start = new Date(2026, 2, 29).getTime();
const end = new Date(2026, 2, 30).getTime();
const rows = [
  { nick: 'A', body: 'Hello', sentAt: start - 1 },
  { nick: 'A', body: 'Hello', sentAt: start },
  { nick: 'A', body: null, sentAt: start + 1 },
  { nick: 'B', body: 'Hello', sentAt: start + 2 },
  { nick: 'A', body: 'bye', sentAt: end - 1 },
  { nick: 'A', body: 'Hello', sentAt: end },
];
const textOf = (m: typeof rows[number]) => m.body ?? '';
test('filters by local calendar day, exact sender and optional query', () => {
  expect(searchMessages(rows, '', 'A', '2026-03-29', textOf)).toEqual([rows[4], rows[1]]);
  expect(searchMessages(rows, 'hello', 'A', '2026-03-29', textOf)).toEqual([rows[1]]);
  expect(searchMessages(rows, '', 'B', '', textOf)).toEqual([rows[3]]);
  expect(searchMessages(rows, '', '', '', textOf)).toEqual([]);
});
test('caps results at latest hundred matches and respects file labels', () => {
  const files = Array.from({ length: 110 }, (_, sentAt) => ({ nick: 'A', body: 'hidden', sentAt }));
  expect(searchMessages(files, 'hidden', '', '', () => 'file.pdf')).toEqual([]);
  expect(searchMessages(files, 'pdf', '', '', () => 'file.pdf')).toEqual(files.slice(-100).reverse());
});
