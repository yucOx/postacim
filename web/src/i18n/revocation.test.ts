import { expect, it } from 'vitest';
import { messages } from './store';

it.each([
  ['tr', /oturumunu kapatır/, /kilidi açıkken/, /hesap anahtarını da ele geçirilmiş/],
  ['en', /closes the revoked device’s session/, /while unlocked/, /account key as compromised/],
  ['de', /beendet die Sitzung/, /entsperrten Zustand/, /Kontoschlüssel als kompromittiert/],
  ['fr', /ferme la session/, /déverrouillé/, /clé de ton compte comme compromise/],
  ['es', /cierra la sesión/, /desbloqueado/, /comprometida también la clave de tu cuenta/],
] as const)('%s revocation confirmation explains session closure and account risk', (locale, session, unlocked, account) => {
  const copy = messages(locale).settings.devices.revokeMsg;
  expect(copy).toMatch(session);
  expect(copy).toMatch(unlocked);
  expect(copy).toMatch(account);
});
