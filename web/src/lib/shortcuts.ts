export const defaults = { quick: 'K', search: 'F', mic: 'Shift+M', deafen: 'Shift+D' };
export type Shortcut = keyof typeof defaults;
export type Bindings = typeof defaults;
export const actions = Object.keys(defaults) as Shortcut[];

// Store the key without the platform modifier. Control and Command are aliases.
type Press = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
export function chord(e: Press): string {
  if (e.ctrlKey === e.metaKey || e.altKey || !/^[a-z]$/i.test(e.key)) return '';
  return (e.shiftKey ? 'Shift+' : '') + e.key.toUpperCase();
}

export function reserved(key: string) {
  // Preserve common editing, browser and app lifecycle controls.
  return !/^(?:Shift\+)?[A-Z]$/.test(key) ||
    /^(?:[ACJLNOPQRSTUVWXZ]|Shift\+[CIJNPRTVWZ])$/.test(key);
}

export function validBindings(value: unknown): Bindings {
  if (!value || typeof value !== 'object') return defaults;
  const result = { ...defaults };
  const seen = new Set<string>();
  for (const action of actions) {
    const key = (value as Record<string, unknown>)[action];
    if (typeof key !== 'string' || (key && (reserved(key) || seen.has(key)))) return defaults;
    result[action] = key;
    seen.add(key);
  }
  return result;
}

export const primary = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
export const shortcutLabel = (key: string) => key ? primary + '+' + key : '';
