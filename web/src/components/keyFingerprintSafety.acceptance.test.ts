import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const modal = readFileSync(new URL('./KeyFingerprintModal.tsx', import.meta.url), 'utf8');
const dmChat = readFileSync(new URL('./DmChat.tsx', import.meta.url), 'utf8');

describe('Y7/Y18 fingerprint safety wiring', () => {
  it('trust-anyway drops the verified mark everywhere the dialog is used', () => {
    for (const file of ['DmChat', 'ChatView', 'DmHome', 'MemberList', 'UserCard']) {
      const source = readFileSync(new URL(`./${file}.tsx`, import.meta.url), 'utf8');
      const handler = /onTrust=\{([\s\S]*?)onClose=/.exec(source)?.[1];
      expect(handler, file).toMatch(/setVerified\([^)]*, false\)/);
      expect(handler, file).not.toMatch(/setVerified\([^)]*, true\)/);
    }
  });

  it('compare-confirmed action verifies the compared key', () => {
    expect(modal).toContain("onVerified?.(peerKeyB64)");
    expect(modal).toContain("compareConfirmed");
  });

  it('the number on screen belongs to the key the buttons accept, and DM no longer renders SafetyModal', () => {
    // showing the old pinned key here let a substituted key get verified: the
    // numbers matched on both phones, then the button accepted the new key
    expect(modal).toContain('const peerBytes = unb64(key);');
    expect(modal).toContain('setPeerKeyB64(key);');
    expect(modal).not.toContain('getPinnedKey');
    expect(dmChat).not.toContain("import SafetyModal from './SafetyModal'");
    expect(dmChat).not.toContain('<SafetyModal');
  });
});
