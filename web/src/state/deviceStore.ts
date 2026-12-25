// Faz 7 — cihaz listesi + linking durumu. Bootstrap'tan hidrate olur;
// linking/revoke/restoring event'leri appStore.wireEvents üzerinden WS'ten
// gelir (server-side hub.sendToUser push).
import { create } from 'zustand';
import { api } from '../api/client';

export interface DeviceInfo {
  id: string;
  user_id: string;
  name: string;
  x25519_public_key: string;
  ed25519_public_key: string | null;
  is_primary: number;
  linked_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
}

export interface QrInvite {
  version: 1;
  invite_token: string;
  user_id: string;
  primary_device_id: string;
  primary_x25519_public_key: string;
  primary_ed25519_public_key: string;
  expires_at: number;
  blob_version: 1;
}
export interface QrStatus {
  claimed: boolean;
  approved: boolean;
  claim_device_id: string | null;
  joinee_ephemeral_pub: string | null;
  envelope_nonce: string | null;
  envelope_ciphertext: string | null;
  envelope_aad: string | null;
}

/** /devices/link/qr/pending satırı — primary onay ekranı için */
export interface QrClaim {
  token_hash: string;
  primary_device_id: string;
  claim_device_id: string;
  joinee_ephemeral_pub: string;
}

export function parseQrInvitePayload(raw: string): QrInvite {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('invalid QR payload'); }
  const p = value as Partial<QrInvite> | null;
  if (!p || p.version !== 1 || p.blob_version !== 1 || typeof p.invite_token !== 'string' || typeof p.user_id !== 'string' || typeof p.primary_device_id !== 'string' || typeof p.primary_x25519_public_key !== 'string' || typeof p.primary_ed25519_public_key !== 'string' || typeof p.expires_at !== 'number' || p.expires_at <= Date.now()) throw new Error('invalid or expired QR invitation');
  return p as QrInvite;
}

interface BarcodeResult { rawValue?: string }
interface BarcodeDetectorLike { detect(source: HTMLVideoElement): Promise<BarcodeResult[]> }
interface BarcodeDetectorCtor { new (options?: { formats: string[] }): BarcodeDetectorLike }

interface DeviceState {
  devices: DeviceInfo[];
  /** primary cihazda: henüz yanıtlanmamış link isteği. Modal açar. */
  pendingLink: { device_id: string; device_name: string; ephemeral_pub: string; primary_device_id?: string; requested_device_id?: string } | null;
  /** joinee tarafında: henüz tamamlanmamış linking flow */
  ownLinkInProgress: boolean;
  qrInvite: QrInvite | null;
  qrStatus: QrStatus | null;
  loadDevices: () => Promise<void>;
  startLink: (name: string) => Promise<string>;
  approveLink: (linkToken: string, approval: string | Record<string, unknown>) => Promise<void>;
  declineLink: () => void;
  finishLink: (params: Record<string, unknown>) => Promise<{ device_id: string }>;
  revokeDevice: (deviceId: string) => Promise<void>;
  setPendingLink: (p: DeviceState['pendingLink']) => void;
  clearOwnLink: () => void;
  startQrInvite: () => Promise<QrInvite>;
  claimQrInvite: (inviteToken: string, deviceId: string, ephemeralPub: string) => Promise<void>;
  pollQrStatus: (inviteToken: string, until: number) => Promise<QrStatus>;
  fetchQrClaims: () => Promise<QrClaim[]>;
  approveQrInvite: (inviteToken: string, approval: Record<string, unknown>) => Promise<void>;
  scanWithCamera: (video: HTMLVideoElement, deviceId: string, ephemeralPub: string, signal?: AbortSignal) => Promise<QrInvite>;
  clearQr: () => void;
}

export const useDeviceStore = create<DeviceState>((set) => ({
  devices: [],
  pendingLink: null,
  ownLinkInProgress: false,
  qrInvite: null,
  qrStatus: null,

  loadDevices: async () => {
    const j = await api<{ devices: DeviceInfo[] }>('/devices');
    set({ devices: j.devices });
  },

  startLink: async (name: string) => {
    // 1) joinee: ephemeral X25519 keypair üret, sunucuya gönder → link_token
    //    NOT: ephemeral keypair bu fonksiyonu çağıran yerde üretilir
    //    (cihaz KEK + ephemeral private döner; burada yalnız public alınır).
    set({ ownLinkInProgress: true });
    return ''; // caller (linking UI) bunu kullanmaz — kendi flow'u
  },

  approveLink: async (linkToken: string, approval: string | Record<string, unknown>) => {
    await api('/devices/link/approve', { method: 'POST', body: { link_token: linkToken, approval } });
    set({ pendingLink: null });
  },

  declineLink: () => set({ pendingLink: null }),

  finishLink: async (params) => {
    const j = await api<{ device_id: string }>('/devices/link/finish', { method: 'POST', body: params });
    set({ ownLinkInProgress: false });
    return j;
  },

  revokeDevice: async (deviceId: string) => {
    await api(`/devices/${deviceId}/revoke`, { method: 'POST' });
    set((s) => ({ devices: s.devices.filter((d) => d.id !== deviceId) }));
  },

  setPendingLink: (p) => set({ pendingLink: p }),
  clearOwnLink: () => set({ ownLinkInProgress: false }),
  startQrInvite: async () => {
    const invite = await api<QrInvite>('/devices/link/qr/start', { method: 'POST' });
    set({ qrInvite: invite, qrStatus: null });
    return invite;
  },
  claimQrInvite: async (inviteToken, deviceId, ephemeralPub) => {
    await api('/devices/link/qr/claim', { method: 'POST', body: { invite_token: inviteToken, device_id: deviceId, ephemeral_pub: ephemeralPub } });
    set({ ownLinkInProgress: true });
  },
  pollQrStatus: async (inviteToken, until) => {
    let last: QrStatus | null = null;
    while (Date.now() < until) {
      last = await api<QrStatus>(`/devices/link/qr/status?invite_token=${encodeURIComponent(inviteToken)}`);
      set({ qrStatus: last });
      if (last.approved) return last;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    throw new Error('QR invitation expired');
  },
  fetchQrClaims: async () => {
    const j = await api<{ invites: QrClaim[] }>('/devices/link/qr/pending');
    return j.invites;
  },
  approveQrInvite: async (inviteToken, approval) => {
    await api('/devices/link/qr/approve', { method: 'POST', body: { invite_token: inviteToken, approval } });
  },
  scanWithCamera: async (video, deviceId, ephemeralPub, signal) => {
    const Detector = (globalThis as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (!Detector) throw new Error('camera QR scanning unavailable');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('camera unavailable');
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    video.srcObject = stream;
    try {
      await video.play();
      const detector = new Detector({ formats: ['qr_code'] });
      let found: QrInvite | null = null;
      let last = 0;
      while (!found && !signal?.aborted) {
        const now = performance.now();
        if (now - last >= 250) {
          last = now;
          const results = await detector.detect(video);
          for (const result of results) if (result.rawValue) {
            try { found = parseQrInvitePayload(result.rawValue); break; } catch { /* ignore unrelated QR */ }
          }
        }
        if (!found) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      if (!found) throw new Error('camera scan cancelled');
      await useDeviceStore.getState().claimQrInvite(found.invite_token, deviceId, ephemeralPub);
      return found;
    } finally {
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    }
  },
  clearQr: () => set({ qrInvite: null, qrStatus: null, ownLinkInProgress: false }),
}));
