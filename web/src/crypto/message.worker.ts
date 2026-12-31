import { decryptText, DecryptError, type DecryptRequest, type DecryptResponse } from './message';
import { sodiumReady } from './sodium';

async function handleDecrypt({ id, args, keys }: DecryptRequest): Promise<DecryptResponse> {
  await sodiumReady;
  if (keys) args[11] = candidate => keys.get(candidate) ?? null;
  try {
    return { id, opened: decryptText(...args) };
  } catch (error) {
    if (!(error instanceof DecryptError)) throw error;
    return { id, permanent: error.permanent };
  }
}

self.onmessage = async ({ data }: MessageEvent<DecryptRequest>) => {
  try {
    self.postMessage(await handleDecrypt(data));
  } catch {
    // Invalid base64 and unavailable WASM must not strand the caller.
    self.postMessage({ id: data.id, permanent: false } satisfies DecryptResponse);
  }
};
