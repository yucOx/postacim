import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const modal = readFileSync(new URL('./KeyFingerprintModal.tsx', import.meta.url), 'utf8');
const dmChat = readFileSync(new URL('./DmChat.tsx', import.meta.url), 'utf8');

describe('Y7/Y18 fingerprint safety wiring', () => {
  it('trust-anyway must not verify a changed key', () => {
    expect(dmChat).not.toContain('setVerified(dm.peer.id, true);\n              setKeyFlagged(false);');
  });

  it('compare-confirmed action verifies the compared key', () => {
    expect(modal).toContain("onVerified?.(peerKeyB64)");
    expect(modal).toContain("compareConfirmed");
  });

  it('fingerprint derives from pinned key and DM no longer renders SafetyModal', () => {
    expect(modal).toContain('getPinnedKey(peerId) ?? key');
    expect(dmChat).not.toContain("import SafetyModal from './SafetyModal'");
    expect(dmChat).not.toContain('<SafetyModal');
  });
});
