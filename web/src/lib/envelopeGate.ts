import { epochSignKeys } from './rotation';
// K11 — bir sohbet anahtarının kabul edilip edilmeyeceğine tek yerde karar
// verilir. Karar bellekteki anahtarlara değil kalıcı kayda bakar: yoksa sayfayı
// yenilemek korumayı sıfırlar ve sunucu imzasız bir anahtarı "ilk kez görülen"
// diye kabul ettirebilir.
//
// Kayıt zarfın baytlarını değil içinden çıkan anahtarın özetini tutar. Aynı
// anahtar yeniden paketlenebilir (her cihaz girişte kendi DM kopyasını tazeler);
// zarf değişir, anahtar değişmez.
import { b64 } from '../crypto/bytes';
import { sodium } from '../crypto/sodium';
import { verifyWrappedKey } from './keyenvelopes';

const STORAGE_KEY = 'postacim.key-epochs.v1';

interface AccountRecord {
  /** sohbet → dönem sürümü → anahtar özeti */
  epochs: Record<string, Record<string, string>>;
  /** bu hesabın şimdiye dek üye/karşı taraf olarak gördüğü kişiler */
  people: string[];
}

const load = (): Record<string, AccountRecord> => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, AccountRecord>;
  } catch {
    return {};
  }
};

/** anahtarın kendisi asla yazılmaz; özet yalnız "aynı mı" sorusuna yeter */
const keyDigest = (channelId: string, version: number, key: Uint8Array): string =>
  b64(sodium.crypto_generichash(16, new TextEncoder().encode(`pgv-epoch-pin:v1|${channelId}|${version}`), key));

const highest = (epochs: Record<string, unknown> | undefined): number | null =>
  epochs && Object.keys(epochs).length ? Math.max(...Object.keys(epochs).map(Number)) : null;

export interface GateEnvelope {
  wrapped_key: string;
  signer_id?: string | null;
  signature?: string | null;
}

export interface GateInput {
  channelId: string;
  version: number;
  envelope: GateEnvelope;
  /** zarftan çıkan anahtar */
  key: Uint8Array;
  /** bu oturumda bellekte olan dönemler */
  held?: Record<number, Uint8Array>;
  /** sunucunun bildirdiği güncel üyeler */
  memberIds: string[];
  dmPeerId?: string;
  /** imzalayanın defterden doğrulanmış imza anahtarları */
  signerKeys: Uint8Array[] | null;
  /** geçmiş dönem: güncel sürüm değil, yalnız eski mesajları açar */
  history?: boolean;
}

export type GateResult =
  | { ok: true; advanced: boolean; unknownSigner: boolean }
  | { ok: false; reason: 'signature' | 'unsigned' | 'downgrade' | 'changed' };

const accepted: GateResult = { ok: true, advanced: false, unknownSigner: false };

export interface EnvelopeGate {
  /** bu cihazın sohbette bildiği en yeni sürüm (kalıcı kayıt + bellek) */
  latest: (channelId: string, held?: Record<number, Uint8Array>) => number | null;
  judge: (i: GateInput) => GateResult;
  /** kabul edilen (ya da bu cihazın kendi ürettiği) dönem; ilk kayıt kalıcıdır */
  remember: (channelId: string, version: number, key: Uint8Array) => void;
  /** üye listesi işlendikten SONRA çağrılır — yeni imzalayan uyarısı bozulmasın */
  rememberPeople: (ids: Iterable<string>) => void;
  commit: () => void;
}

/** Bir bootstrap boyunca kullanılır: kayıt bir kez okunur, sonunda bir kez yazılır. */
export function openGate(accountId: string): EnvelopeGate {
  const record = load()[accountId] ?? { epochs: {}, people: [] };
  const people = new Set(record.people);
  let dirty = false;
  const latestOf: EnvelopeGate['latest'] = (channelId, held) => {
    const seen = [highest(record.epochs[channelId]), highest(held)].filter((v): v is number => v !== null);
    return seen.length ? Math.max(...seen) : null;
  };

  return {
    latest: latestOf,

    judge: (i) => {
      const known = record.epochs[i.channelId];
      const latest = latestOf(i.channelId, i.held);
      if (!i.history && latest !== null && i.version < latest) return { ok: false, reason: 'downgrade' };

      // Bu cihazın bildiği dönem: aynı anahtarsa zarfı kimin yenilediği önemsiz,
      // başka anahtarsa kim imzalamış olursa olsun kabul edilmez.
      const allowed = epochSignKeys(i.signerKeys,i.channelId,i.version);
      const restricted = allowed?.length !== i.signerKeys?.length;
      const pinned = known?.[i.version];
      if (pinned !== undefined) {
        if (pinned !== keyDigest(i.channelId,i.version,i.key)) return {ok:false,reason:'changed'};
        if (!restricted) return accepted;
      }

      // "Geçmiş" diye gelen ileri sürüm de yenilemedir: imzasız kabul edilseydi
      // sunucu sonraki yanıtta onu güncel sürüm yapardı.
      const advanced = latest !== null && i.version > latest;
      if (!i.envelope.signer_id && !i.envelope.signature) {
        // İmzasız anahtar yalnız bu cihazın hiç bilmediği bir sohbette (eski
        // istemcinin açtığı) ya da eski dönemde kabul edilir; yeni sürüm imzasız gelemez.
        return advanced ? { ok: false, reason: 'unsigned' } : accepted;
      }

      const signer = i.envelope.signer_id ?? '';
      // Yeni sürümü üye olan (ya da bu cihazın üye olarak gördüğü, sonradan
      // ayrılmış) biri imzalamalı. Geçmişte ve ilk görüşte üyelik aranmaz:
      // imzalayan ayrılmış olabilir, bu yüzden eski mesajlar kaybolmamalı.
      const memberIds = i.dmPeerId
        ? [accountId, i.dmPeerId]
        : advanced
          ? [accountId, ...i.memberIds, ...people]
          : [signer];
      const verdict = verifyWrappedKey(
        {
          channel_id: i.channelId,
          key_version: i.version,
          recipient_user_id: accountId,
          wrapped_key: i.envelope.wrapped_key,
          signer_id: i.envelope.signer_id,
          signature: i.envelope.signature,
        },
        { selfUserId: accountId, memberIds, dmPeerId: i.dmPeerId, verifiedSignKeys: allowed },
      );
      if (verdict !== 'valid') return { ok: false, reason: 'signature' };
      return { ok: true, advanced, unknownSigner: advanced && signer !== accountId && !people.has(signer) };
    },

    remember: (channelId, version, key) => {
      if (record.epochs[channelId]?.[version] !== undefined) return;
      record.epochs[channelId] = { ...record.epochs[channelId], [version]: keyDigest(channelId, version, key) };
      dirty = true;
    },

    rememberPeople: (ids) => {
      const before = people.size;
      for (const id of ids) people.add(id);
      if (people.size !== before) dirty = true;
    },

    commit: () => {
      if (!dirty) return;
      dirty = false;
      record.people = [...people];
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...load(), [accountId]: record }));
      } catch {
        // depolama kapalı — bu cihaz sürüm geçmişini hatırlayamaz, imza denetimi sürer
      }
    },
  };
}
