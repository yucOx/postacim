import { useEffect } from 'react';
import { hasOpenModal } from '../components/Modal';
import { actions, chord, shortcutLabel } from '../lib/shortcuts';
import { useShortcutStore } from '../state/shortcutStore';
import { isTextEntryTarget, useVoiceStore } from '../state/voiceStore';

export function useKeyboardShortcuts(openSwitcher: () => void) {
  const bindings = useShortcutStore(s => s.bindings);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || event.isComposing) return;
      const key = chord(event);
      if (!key || hasOpenModal() || document.querySelector('[data-incoming-call], [role="menu"], dialog[open]')) return;
      const action = actions.find(id => bindings[id] === key);
      if (!action) return;
      // Composer auto-focuses after navigation. Keep explicit navigation chords
      // available there, but never toggle audio while writing a message.
      const focus = document.activeElement;
      const navigation = action === 'quick' || action === 'search';
      if (isTextEntryTarget(focus) && !(navigation && focus?.matches('textarea.compose-text'))) return;
      const voice = useVoiceStore.getState();
      if ((action === 'mic' || action === 'deafen') && !voice.room) return;
      if (action === 'search') {
        const search = new Event('posta:search-conversation', { cancelable: true });
        if (window.dispatchEvent(search)) return;
      }
      event.preventDefault();
      if (action === 'quick') openSwitcher();
      if (action === 'mic') void voice.toggleMic();
      if (action === 'deafen') void voice.toggleDeafen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bindings, openSwitcher]);
  const { quick } = bindings;
  return { quick: shortcutLabel(quick), quickAria: quick ? `Control+${quick} Meta+${quick}` : undefined };
}
