interface Entry {
  body: string | null;
  sentAt: number;
  nick: string;
}

export function searchMessages<T extends Entry>(
  messages: T[], needle: string, sender: string, day: string, textOf: (message: T) => string,
): T[] {
  if (!needle && !sender && !day) return [];
  // Date inputs use local calendar days. Adding a calendar day handles DST.
  const start = new Date(day + 'T00:00:00');
  const end = new Date(start);
  end.setDate(start.getDate() + 1);
  const hits: T[] = [];
  for (let i = messages.length - 1; i >= 0 && hits.length < 100; i--) {
    const m = messages[i]!;
    if (m.body === null || (sender && m.nick !== sender)) continue;
    if (day && !(m.sentAt >= start.getTime() && m.sentAt < end.getTime())) continue;
    if (!needle || textOf(m).toLowerCase().includes(needle)) hits.push(m);
  }
  return hits;
}
