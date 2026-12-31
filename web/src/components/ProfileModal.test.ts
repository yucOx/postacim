import { expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, ApiError } from '../api/client';
import { deriveKeys, newKdfSaltHex } from '../crypto/argon2';
import { b64 } from '../crypto/bytes';
import { useI18nStore } from '../i18n/store';
import { DeleteAccountDialog } from './ProfileModal';

vi.mock('../api/client', async (original) => ({
  ...await original<typeof import('../api/client')>(), api: vi.fn(),
}));
vi.mock('../state/authStore', () => ({ useAuthStore: vi.fn() }));
vi.mock('../state/securityStore', () => ({ useSecurityStore: vi.fn() }));

// Node suite has no DOM. Capture the form passed to Modal and retain hook
// values across static renders so the real input and submit handlers run.
const dialog = vi.hoisted(() => ({ values: [] as unknown[], index: 0, form: null as React.ReactElement<any> | null }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState(initial: unknown) {
    const i = dialog.index++;
    if (!(i in dialog.values)) dialog.values[i] = initial;
    return [dialog.values[i], (value: unknown) => { dialog.values[i] = value; }];
  },
}));
vi.mock('./Modal', () => ({
  default: ({ children }: { children: React.ReactElement }) => {
    dialog.form = children;
    return children;
  },
}));

it('derives deletion proof, separates password and PIN failures, and closes only on success', async () => {
  useI18nStore.setState({ locale: 'tr' });
  const onDeleted = vi.fn(async () => {});
  const render = () => {
    dialog.index = 0;
    return renderToStaticMarkup(React.createElement(DeleteAccountDialog, { nick: 'a+b', onCancel: vi.fn(), onDeleted }));
  };
  const enter = (value: string, field = 0) => {
    const labels = React.Children.toArray(dialog.form!.props.children).filter(
      (child): child is React.ReactElement<any> => React.isValidElement(child) && child.type === 'label',
    );
    labels[field]!.props.children[1].props.onChange({ target: { value } });
    render();
  };
  const submit = async () => {
    await dialog.form!.props.onSubmit({ preventDefault: vi.fn() });
    return render();
  };
  const request = vi.mocked(api);
  const kdf_salt = newKdfSaltHex();
  const fail = (message: string) => request.mockResolvedValueOnce({ kdf_salt }).mockRejectedValueOnce(new ApiError(403, message));
  expect(render()).toMatch(/type="submit"[^>]*disabled/);
  await submit();
  expect(request).not.toHaveBeenCalled();

  enter(crypto.randomUUID());
  fail('erişim reddedildi');
  const denied = await submit();
  expect(denied).toContain('erişim reddedildi');
  expect(denied).not.toContain('devam etmek için hesap PINini gir');

  enter('incorrect');
  fail('kimlik bilgisi hatalı');
  const error = await submit();
  expect(error).toContain('şifre doğrulanamadı');
  expect(error).not.toContain('inputMode="numeric"');
  expect(error).not.toContain('devam etmek için hesap PINini gir');
  expect(request).toHaveBeenCalledWith('/auth/kdf-params?nick=a%2Bb');

  const password = crypto.randomUUID();
  enter(password);
  fail('PIN gerekli');
  const challenge = await submit();
  expect(challenge).toContain('devam etmek için hesap PINini gir');
  expect(challenge).not.toContain('PIN hatalı');
  expect(challenge).toMatch(/type="submit"[^>]*disabled/);
  const auth_material = b64((await deriveKeys(password, kdf_salt)).authMaterial);
  expect(request).toHaveBeenLastCalledWith('/users/me', { method: 'DELETE', body: { auth_material } });
  enter('123456', 1);
  fail('PIN gerekli');
  const retry = await submit();
  expect(retry).toContain('PIN hatalı');
  expect(retry).not.toContain('şifre doğrulanamadı');
  expect(retry).toMatch(/type="submit"[^>]*disabled/);
  expect(onDeleted).not.toHaveBeenCalled();

  enter('654321', 1);
  request.mockResolvedValueOnce({ kdf_salt }).mockResolvedValueOnce({ ok: true });
  await submit();
  expect(request).toHaveBeenLastCalledWith('/users/me', { method: 'DELETE', body: { auth_material, pin: '654321' } });
  expect(onDeleted).toHaveBeenCalledOnce();
});
