import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.hoisted(() => { (globalThis as Record<string, unknown>).AudioWorkletNode = class {}; });
vi.mock('../lib/noise', () => ({ startNoise: () => () => {} }));
import { KeylogStatus as ShellKeylogStatus } from './Shell';
import { KeylogStatus as SettingsKeylogStatus } from './SettingsModal';
import { IdentityRecoveryApproval } from './IdentityRecoveryApproval';

const t = () => 'bağımsız doğrulama şu an yapılamıyor';
describe('K16 neutral verification status display', () => {
  it('Shell shows visible neutral status only when unavailable and suppresses red band otherwise', () => {
    const unavailable = renderToStaticMarkup(React.createElement(ShellKeylogStatus, { unavailable: true, warning: null, t }));
    expect(unavailable).toContain('role="status"');
    expect(unavailable).toContain('bağımsız doğrulama şu an yapılamıyor');
    expect(unavailable).not.toContain('text-stamp');
    const warning = renderToStaticMarkup(React.createElement(ShellKeylogStatus, { unavailable: true, warning: 'ledger contradiction', t }));
    expect(warning).toContain('role="alert"');
    expect(warning).toContain('ledger contradiction');
    expect(renderToStaticMarkup(React.createElement(ShellKeylogStatus, { unavailable: false, warning: null, t }))).toBe('');
  });

  it('SettingsModal follows same precedence and keeps unavailable note visible', () => {
    const unavailable = renderToStaticMarkup(React.createElement(SettingsKeylogStatus, { unavailable: true, warning: null, text: t() }));
    expect(unavailable).toContain('role="status"');
    expect(unavailable).toContain('bağımsız doğrulama şu an yapılamıyor');
    const warning = renderToStaticMarkup(React.createElement(SettingsKeylogStatus, { unavailable: true, warning: 'ledger contradiction', text: t() }));
    expect(warning).toContain('role="alert"');
    expect(warning).toContain('ledger contradiction');
  });

  it('renders prior-recovery approval question with changed date', () => {
    const html = renderToStaticMarkup(React.createElement(IdentityRecoveryApproval, {
      changedAt: '28.12.2026', onApprove: () => {}, onReject: () => {},
    }));
    expect(html).toContain('28.12.2026');
    expect(html).toMatch(/changed on|değişmiş|geändert|cambió|changé/);
  });
});
