import { describe, expect, it, vi } from 'vitest';
import { apiMultipart } from './client';

describe('Y19 encrypted file uploads', () => {
  it.each(['/channels/ch-1/messages', '/dms/dm-1/messages'])('uses blob as plaintext multipart filename for %s', async (path) => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as FormData;
      const file = form.get('file') as File;
      const encryptedEnvelope = JSON.parse(String(form.get('ciphertext')));
      expect(file.name).toBe('blob');
      expect(encryptedEnvelope.meta.name).toBe('secret-report.pdf');
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    await apiMultipart(path, { ciphertext: JSON.stringify({ meta: { name: 'secret-report.pdf' } }) }, {
      name: 'secret-report.pdf', bytes: new Uint8Array([1, 2, 3]),
    });
    vi.unstubAllGlobals();
  });
});
