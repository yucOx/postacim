import { create } from 'zustand';

type Draft = { text: string; sending: symbol | null };

// Text only, in this window. Never serialize drafts, attachment bytes or edited messages.
export const useDrafts = create<{ entries: Map<string, Draft> }>(() => ({ entries: new Map() }));

export function draftKey(userId: string, scope: 'channel' | 'dm', conversationId: string, threadId?: number): string {
  return JSON.stringify([userId, scope, conversationId, threadId]);
}

function put(key: string, draft: Draft) {
  const entries = new Map(useDrafts.getState().entries);
  if (!draft.text && !draft.sending) entries.delete(key);
  else entries.set(key, draft);
  useDrafts.setState({ entries });
}

export function updateDraft(key: string, text: string) {
  put(key, { text, sending: useDrafts.getState().entries.get(key)?.sending ?? null });
}

export function clearDrafts() {
  useDrafts.setState({ entries: new Map() });
}

// Keep the pending entry distinct, even if the user types and erases new text.
// A completion from an old session must never repopulate the current session.
export async function sendDraft(key: string, send: (text: string) => Promise<void>) {
  const original = useDrafts.getState().entries.get(key);
  if (!original || original.sending || !original.text.trim()) return;
  const pending = { text: '', sending: Symbol('send') };
  put(key, pending);
  let failed = false;
  try {
    await send(original.text.trim());
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const current = useDrafts.getState().entries.get(key);
    if (current?.sending === pending.sending) put(key, failed && current === pending ? original : { text: current.text, sending: null });
  }
}
