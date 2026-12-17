import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Copy, Download, EyeOff, Fingerprint, Info, KeyRound, ServerOff, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../state/authStore';
import { generateMnemonic, quizPositions, validateMnemonic } from '../crypto/bip39';
import { hasDeviceUnlock } from '../crypto/devicekey';
import { useT } from '../i18n/I18nProvider';
import PasswordInput, { passwordScore } from './PasswordInput';
import Turnstile, { turnstileEnabled } from './Turnstile';
import { PigeonMark, Postmark, SealMark } from './Brand';
import { SponsorNote } from './SponsorNote';
import LocalePicker from './LocalePicker';
import { HOW_IT_WORKS_ROUTE } from '../router';

type Step = 'login' | 'register' | 'phrase' | 'forgot';

export default function Login() {
  const { t } = useT();
  const [step, setStep] = useState<Step>('login');
  const [nick, setNick] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [ack, setAck] = useState(false);
  const [ackReady, setAckReady] = useState(false); // 3s anti-reflex timer
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "nasıl çalışır?" App katmanında hash slug'ından açılır (#/nasil-calisir) —
  // buradaki buton yalnız slug'a yönlendirir
  // Turnstile tokens are single-use: a failed attempt burns the token, so the
  // widget is remounted (key=attempt) to mint a fresh one for the next try.
  const [tsToken, setTsToken] = useState<string | null>(null);
  const [tsAttempt, setTsAttempt] = useState(0);
  // kayıt 2. adımının fazı (göster → doğrula → kaydedildi) rota göstergesi
  // için yukarı kalkar — sol sütun hangi durakta olduğunu bilmeli
  const [phrasePhase, setPhrasePhase] = useState<'show' | 'quiz' | 'saved'>('show');
  const tsNeeded = turnstileEnabled() && !tsToken;
  const status = useAuthStore((s) => s.status);
  const sessionNick = useAuthStore((s) => s.user?.nick ?? '');
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const unlockWithDevice = useAuthStore((s) => s.unlockWithDevice);
  // cihaz kilidi kaydı varsa nick/şifre yerine passkey ile açma butonu görünür
  const [pkAvailable, setPkAvailable] = useState(false);
  useEffect(() => {
    void hasDeviceUnlock().then(setPkAvailable);
  }, []);

  const passkeyLogin = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const ok = await unlockWithDevice(tsToken ?? undefined);
      if (!ok) throw new Error(t('auth.passkeyFail'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.genericError'));
      setTsToken(null); // token tek kullanımlık — yeniden bas
      setTsAttempt((a) => a + 1);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!ack) return;
    setAckReady(false);
    const t = setTimeout(() => setAckReady(true), 3000);
    return () => clearTimeout(t);
  }, [ack]);

  // reload with a live session: password-only card, the nick is already known.
  // MUST sit below the hooks — an early return before useEffect makes the
  // hook count change across renders (needs_password → anonymous) and React
  // throws into a blank screen.
  if (status === 'needs_password') return <ReauthStep nick={sessionNick} />;

  const pwScore = passwordScore(password);
  const canRegister =
    nick.trim().length >= 3 &&
    password.length >= 6 &&
    password === password2 &&
    pwScore >= 2 &&
    ack &&
    ackReady;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (step === 'login') await login(nick.trim(), password, tsToken ?? undefined);
      else {
        setPhrasePhase('show'); // geri dönüp tekrar gelirse ritüel baştan
        setStep('phrase'); // phrase screen finishes registration
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.genericError'));
      setTsToken(null); // token consumed server-side — force a fresh challenge
      setTsAttempt((a) => a + 1);
    } finally {
      setBusy(false);
    }
  };

  // kayıt rotası — senet → ifade → damga; adım göstergesi sol sütunda
  const railState = (n: 1 | 2 | 3): 'done' | 'current' | 'future' => {
    if (step === 'register') return n === 1 ? 'current' : 'future';
    if (phrasePhase === 'saved') return 'done';
    return n === 1 ? 'done' : n === 2 ? 'current' : 'future';
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-night-950 px-4 py-10 text-paper-100">
      {/* dil seçici — giriş ekranında daima erişilebilir (sağ üst köşe) */}
      <div className="absolute right-3 top-3 z-20">
        <LocalePicker variant="full" />
      </div>

      <div className="flex w-full max-w-4xl flex-1 flex-col items-center justify-center gap-10 lg:flex-row lg:items-center lg:gap-16">
        {/* vagon kapısı — marka yüzü; kayıt akışının HER adımında kalır */}
        <div className="flex max-w-md flex-col items-center text-center lg:items-start lg:text-left">
          <div className="text-brass-400">
            <SealMark size={128} />
          </div>
          <h1 className="mt-4 font-display text-6xl font-bold uppercase tracking-[0.08em] text-paper-50">
            postacim
          </h1>
          <p className="mt-2 max-w-xs text-sm text-paper-400">
            {t('auth.tagline')}
          </p>
          <ul className="mt-7 flex flex-col gap-3 text-sm text-paper-300">
            <li className="flex items-center gap-2.5">
              <ShieldCheck size={16} className="shrink-0 text-lamp-500" />
              {t('auth.featureE2ee')}
            </li>
            <li className="flex items-center gap-2.5">
              <ServerOff size={16} className="shrink-0 text-lamp-500" />
              {t('auth.featureNoServer')}
            </li>
            <li className="flex items-center gap-2.5">
              <EyeOff size={16} className="shrink-0 text-lamp-500" />
              {t('auth.featureNoRead')}
            </li>
          </ul>

          {/* kayıt rotası — delgili hat üzerinde üç durak */}
          {(step === 'register' || step === 'phrase') && (
            <ol
              className="mt-7 flex w-full max-w-xs items-center gap-2 font-display text-[10px] font-semibold uppercase tracking-[0.14em]"
              aria-label={t('auth.stepsAria')}
            >
              {([1, 2, 3] as const).map((n) => {
                const label = n === 1 ? t('auth.stepAccount') : n === 2 ? t('auth.stepPhrase') : t('auth.stepVerify');
                const state = railState(n);
                return (
                  <li key={n} className="contents">
                    {n > 1 && (
                      <span
                        className={`h-px flex-1 border-t border-dashed ${state === 'future' ? 'border-night-600' : 'border-brass-700'}`}
                        aria-hidden
                      />
                    )}
                    <span
                      className={`flex items-center gap-1 ${state === 'current' ? 'text-lamp-300' : state === 'done' ? 'text-brass-400' : 'text-paper-500'}`}
                      aria-current={state === 'current' ? 'step' : undefined}
                    >
                      <span
                        className={`flex h-4 w-4 items-center justify-center rounded-full border text-[9px] tabular-nums ${
                          state === 'current'
                            ? 'border-lamp-500 text-lamp-300'
                            : state === 'done'
                              ? 'border-brass-500 text-brass-400'
                              : 'border-night-600 text-paper-500'
                        }`}
                      >
                        {n}
                      </span>
                      {label}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}

          <button
            type="button"
            onClick={() => {
              location.hash = HOW_IT_WORKS_ROUTE;
            }}
            className="mt-7 flex w-full max-w-xs items-center justify-center gap-2 rounded border border-brass-600/70 bg-night-800/60 px-4 py-2.5 text-sm font-semibold text-lamp-300 transition-colors hover:border-lamp-500/70 hover:bg-lamp-100/40"
          >
            <Info size={15} />
            {t('how.title')}
          </button>
        </div>

        {/* posta senedi — adım kartı; içerik adıma göre değişir, kompozisyon sabit */}
        <div className="flex w-full max-w-105 justify-center">
          {step === 'phrase' ? (
            <PhraseStep
              nick={nick.trim()}
              password={password}
              tsToken={tsToken}
              clearTsToken={() => setTsToken(null)}
              onBack={() => setStep('register')}
              phase={phrasePhase}
              setPhase={setPhrasePhase}
            />
          ) : step === 'forgot' ? (
            <ForgotStep onBack={() => setStep('login')} />
          ) : (
          <form
            onSubmit={submit}
            className="relative w-full rounded-lg border border-brass-700/70 bg-night-900 p-6 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)]"
          >
            <div className="animate-stamp absolute -right-3 -top-4 rotate-12 text-lamp-500" aria-hidden>
              <Postmark size={34} />
            </div>
            <div className="mb-5 flex items-center gap-2.5 border-b border-night-700 pb-4">
              <PigeonMark size={22} className="text-lamp-500" />
              <div>
                <div className="plate !text-sm !tracking-[0.2em] text-paper-100">
                  {step === 'login' ? t('auth.headerLogin') : t('auth.headerRegister')}
                </div>
                <p className="mt-0.5 text-[11px] text-paper-500">
                  {t('auth.headerSubtitle')}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-paper-300">{t('auth.labelNick')}</span>
                <input
                  value={nick}
                  onChange={(e) => setNick(e.target.value)}
                  placeholder={t('auth.nickPlaceholder')}
                  autoComplete="username"
                  required
                  minLength={3}
                  maxLength={24}
                  className="input"
                />
              </label>

              <div className="flex flex-col gap-1 text-sm">
                <span className="text-paper-300">{t('auth.labelPassword')}</span>
                <PasswordInput
                  value={password}
                  onChange={setPassword}
                  placeholder="••••••••"
                  showStrength={step === 'register'}
                />
              </div>

              {step === 'register' && (
                <>
                  <div className="flex flex-col gap-1 text-sm">
                    <span className="text-paper-300">{t('auth.labelPasswordRepeat')}</span>
                    <PasswordInput value={password2} onChange={setPassword2} placeholder="••••••••" showStrength={false} />
                    {password2.length > 0 && password !== password2 && (
                      <span className="text-[11px] text-stamp-400">{t('auth.passwordMismatch')}</span>
                    )}
                  </div>

                  <label className="flex items-start gap-2.5 rounded-md border border-lamp-600/50 bg-lamp-100/60 p-3 text-xs text-lamp-300">
                    <input
                      type="checkbox"
                      checked={ack}
                      onChange={(e) => setAck(e.target.checked)}
                      className="mt-0.5 accent-lamp-500"
                    />
                    <span>
                      {(() => {
                        const txt = t('auth.ackLabel');
                        const m = txt.match(/^(.*?)\{bold\}(.*?)\{\/bold\}(.*)$/);
                        if (!m) return txt;
                        return <>{m[1]}<b className="text-paper-100">{m[2]}</b>{m[3]}</>;
                      })()}
                    </span>
                  </label>
                  {ack && !ackReady && <p className="text-center text-[11px] text-paper-500">{t('auth.ackWait')}</p>}
                </>
              )}

              {error && (
                <p role="alert" className="rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
              )}

              {turnstileEnabled() && <Turnstile key={tsAttempt} onToken={setTsToken} />}

              <button
                type="submit"
                disabled={busy || tsNeeded || (step === 'register' && !canRegister)}
                className="btn-lamp w-full"
              >
                {busy
                  ? t('auth.keyDeriving')
                  : step === 'login'
                    ? t('auth.loginBtn')
                    : t('auth.registerNextBtn')}
              </button>

              {step === 'login' && pkAvailable && (
                <button
                  type="button"
                  onClick={() => void passkeyLogin()}
                  disabled={busy || tsNeeded}
                  className="btn-ghost w-full"
                >
                  <span className="flex items-center justify-center gap-1.5">
                    <Fingerprint size={14} />
                    {t('auth.passkeyBtn')}
                  </span>
                </button>
              )}

              <div className="flex items-center justify-between text-sm">
                <button
                  type="button"
                  onClick={() => {
                    setStep(step === 'login' ? 'register' : 'login');
                    setError(null);
                  }}
                  className={
                    step === 'login'
                      ? 'font-semibold text-lamp-300 transition-colors hover:text-lamp-100'
                      : 'text-paper-400 transition-colors hover:text-paper-100'
                  }
                >
                  {step === 'login' ? t('auth.switchToRegister') : t('auth.switchToLogin')}
                </button>
                {step === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep('forgot');
                      setError(null);
                    }}
                    className="flex items-center gap-1 text-xs text-paper-400 transition-colors hover:text-paper-200"
                  >
                    <KeyRound size={12} />
                    {t('auth.forgotBtn')}
                  </button>
                )}
              </div>
            </div>
          </form>
          )}
        </div>
      </div>

      {/* ray ağı — gizlilik sözleşmesi ve sponsor; kompozisyonu itmez */}
      <footer className="mt-8 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-paper-500">
        <a
          href="/PRIVACY.md"
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-brass-700 underline-offset-2 transition-colors hover:text-paper-100"
        >
          {t('auth.footerPrivacy')}
        </a>
        <span aria-hidden>·</span>
        <SponsorNote />
      </footer>
    </div>
  );
}

// --- reload re-auth: session cookie alive, KEK gone with the old tab ---

function ReauthStep({ nick }: { nick: string }) {
  const { t } = useT();
  const reauthenticate = useAuthStore((s) => s.reauthenticate);
  const logout = useAuthStore((s) => s.logout);
  const unlockWithDevice = useAuthStore((s) => s.unlockWithDevice);
  const [password, setPassword] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // restore zaten otomatik passkey dener; buradaki buton vazgeçme /
  // tarayıcının jest şartı gibi durumlarda tekrar denemek için
  const [pkAvailable, setPkAvailable] = useState(false);
  useEffect(() => {
    void hasDeviceUnlock().then(setPkAvailable);
  }, []);

  const passkeyRetry = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const ok = await unlockWithDevice();
      if (!ok) setError(t('auth.passkeyFail'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.genericError'));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await reauthenticate(password);
    } catch (err) {
      // wrong password only fails locally — the session stays valid, so the
      // user stays here and can retry
      setError(err instanceof Error ? err.message : t('auth.genericError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-10 bg-night-950 px-4 py-10 text-paper-100">
      {/* yeniden kimlik doğrulama ekranında da dil değiştirilebilsin */}
      <div className="absolute right-3 top-3 z-20">
        <LocalePicker variant="full" />
      </div>
      <div className="text-brass-400">
        <SealMark size={96} />
      </div>
      <form
        onSubmit={submit}
        className="w-full max-w-88 rounded-lg border border-brass-700/70 bg-night-900 p-6 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)]"
      >
        <div className="mb-5 flex items-center gap-2.5 border-b border-night-700 pb-4">
          <PigeonMark size={22} className="text-lamp-500" />
          <div>
            <div className="plate !text-sm !tracking-[0.2em] text-paper-100">{t('auth.headerReauth')}</div>
            <p className="mt-0.5 text-[11px] text-paper-500">
              {t('auth.reauthSubtitle')}
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-paper-300">{t('auth.labelNick')}</span>
            <div className="input select-all">{nick}</div>
          </div>
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-paper-300">{t('auth.labelPassword')}</span>
            <PasswordInput
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              showStrength={false}
              autoComplete="current-password"
              autoFocus
            />
          </div>
          {error && (
            <p className="rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
          )}
          <button type="submit" disabled={busy || !password} className="btn-lamp w-full">
            {busy ? t('auth.keyDeriving') : t('auth.loginBtn')}
          </button>
          {pkAvailable && (
            <button type="button" onClick={() => void passkeyRetry()} disabled={busy} className="btn-ghost w-full">
              <span className="flex items-center justify-center gap-1.5">
                <Fingerprint size={14} />
                {t('auth.passkeyBtn')}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void logout()}
            disabled={busy}
            className="w-full text-center text-xs text-paper-500 transition-colors hover:text-paper-300"
          >
            {t('auth.notYouBtn')}
          </button>
        </div>
      </form>
    </div>
  );
}

// --- registration step 2: the recovery phrase ritual ---

function PhraseStep({
  nick,
  password,
  tsToken,
  clearTsToken,
  onBack,
  phase,
  setPhase,
}: {
  nick: string;
  password: string;
  tsToken: string | null;
  clearTsToken: () => void;
  onBack: () => void;
  phase: 'show' | 'quiz' | 'saved';
  setPhase: (p: 'show' | 'quiz' | 'saved') => void;
}) {
  const { t } = useT();
  const register = useAuthStore((s) => s.register);
  // generated once, lives only in memory — the phrase never regenerates mid-ritual
  const [words, setWords] = useState<string[] | null>(null);
  useEffect(() => {
    void generateMnemonic().then(setWords);
  }, []);
  const [quiz] = useState(() => quizPositions());
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [downloaded, setDownloaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const copyWords = (): void => {
    if (!words) return;
    try {
      void navigator.clipboard.writeText(words.join(' '));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // http (localhost dışı) gibi güvenli olmayan bağlamda yok
    }
  };

  const quizOk =
    !!words &&
    quiz.every((i) => (answers[i] ?? '').trim().toLowerCase() === words[i]?.toLowerCase());

  const download = (): void => {
    if (!words) return;
    const txt =
      `postacim kurtarma ifadesi\n\n${words.join(' ')}\n\n` +
      `Bu 12 kelime hesabını geri getiren tek şeydir. Şifreni unuttuğunda\n` +
      `'şifremi unuttum' ekranından bu kelimeleri girerek yeni şifre kurarsın.\n` +
      `Kimselerle paylaşma. Ekran görüntüsü alma. Kağıda yaz, kilitli bir yerde sakla.\n`;
    const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'postacim-kurtarma.txt';
    a.click();
    URL.revokeObjectURL(url);
    setDownloaded(true);
  };

  const finish = async (): Promise<void> => {
    if (!words) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await validateMnemonic(words);
      if (!ok) throw new Error(t('auth.phraseInvalid'));
      await register(nick, password, words, tsToken ?? undefined);
    } catch (err) {
      // a burned Turnstile token (or any failure) → main form remints one
      setError(err instanceof Error ? err.message : t('auth.registerFail'));
      clearTsToken();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full rounded-lg border border-brass-700/70 bg-night-900 p-6 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)]">
      <div className="mb-5 flex items-center gap-2.5 border-b border-night-700 pb-4">
        <KeyRound size={18} className="text-lamp-500" aria-hidden />
        <div>
          <div className="plate !text-sm !tracking-[0.2em] text-paper-100">{t('auth.phraseTitle')}</div>
          <p className="mt-0.5 text-[11px] text-paper-500">
            {t('auth.phraseSubtitle')}
          </p>
        </div>
      </div>

      {phase === 'show' && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {(words ?? Array.from({ length: 12 }, () => '…')).map((w, i) => (
              <div
                key={i}
                className="flex items-baseline gap-1.5 rounded-sm border border-brass-700/40 bg-paper-50 px-2 py-1.5 text-night-950"
              >
                <span className="font-display text-[10px] font-semibold text-brass-700">{i + 1}</span>
                <span className="select-all font-mono text-[13px] font-medium">{w}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-paper-400">
            <EyeOff size={12} className="shrink-0 text-stamp-400" aria-hidden />
            {t('auth.phraseWarn')}
          </p>
          <div className="mt-4 flex gap-2">
            <button onClick={copyWords} className="btn-ghost shrink-0 !px-3">
              <span className="flex items-center gap-1.5">
                <Copy size={13} />
                {copied ? t('auth.phraseCopied') : t('auth.phraseCopy')}
              </span>
            </button>
            <button onClick={download} className="btn-ghost shrink-0 !px-3">
              <span className="flex items-center gap-1.5">
                <Download size={13} />
                {t('auth.phraseDownload')}
              </span>
            </button>
            <button onClick={() => setPhase('quiz')} disabled={!words} className="btn-lamp min-w-0 flex-1">
              {t('auth.phraseSavedContinue')}
            </button>
          </div>
        </>
      )}

      {phase === 'quiz' && (
        <>
          <p className="text-center text-sm text-paper-300">
            {(() => {
              const txt = t('auth.phraseIntro', { positions: quiz.map((i) => i + 1).join(', ') });
              const m = txt.match(/^(.*?)\{bold\}(.*?)\{\/bold\}(.*)$/);
              if (!m) return txt;
              return <>{m[1]}<b className="text-paper-100">{m[2]}</b>{m[3]}</>;
            })()}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            {quiz.map((i) => (
              <label key={i} className="flex items-center gap-2 text-sm">
                <span className="w-16 shrink-0 text-paper-500">{t('auth.phraseWordLabel', { n: i + 1 })}</span>
                <input
                  value={answers[i] ?? ''}
                  onChange={(e) => setAnswers((a) => ({ ...a, [i]: e.target.value }))}
                  className="input font-mono"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            ))}
          </div>
          <button onClick={() => setPhase('saved')} disabled={!quizOk} className="btn-lamp mt-4 w-full">
            {t('auth.phraseConfirmBtn')}
          </button>
          <button
            onClick={() => setPhase('show')}
            className="mt-3 w-full text-center text-xs text-paper-500 transition-colors hover:text-paper-300"
          >
            {t('auth.phraseBackToWords')}
          </button>
        </>
      )}

      {phase === 'saved' && (
        <>
          <div className="rounded-md border border-lamp-600/60 bg-lamp-100/60 p-3 text-sm text-lamp-300">
            {t('auth.phraseSavedPrefix')}{' '}
            <b className="text-paper-100">{downloaded ? t('auth.phraseSavedFile') : t('auth.phraseSavedTyped')}</b>.
          </div>
          {error && (
            <p className="mt-3 rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
          )}
          <button onClick={() => void finish()} disabled={busy} className="btn-lamp mt-4 w-full">
            {busy ? t('auth.phraseKeyDeriving') : t('auth.phraseStart')}
          </button>
        </>
      )}

      {error && phase !== 'saved' && (
        <p className="rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
      )}
      {phase !== 'saved' && (
        <button
          onClick={onBack}
          className="mt-4 w-full text-center text-xs text-paper-500 transition-colors hover:text-paper-300"
        >
          {t('auth.phraseBack')}
        </button>
      )}
    </div>
  );
}

// --- "forgot password" flow ---

function ForgotStep({ onBack }: { onBack: () => void }) {
  const { t } = useT();
  const recoverLogin = useAuthStore((s) => s.recoverLogin);
  const [nick, setNick] = useState('');
  const [wordsText, setWordsText] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const words = useMemo(
    () => wordsText.trim().split(/[\s,]+/).filter(Boolean),
    [wordsText],
  );
  const canGo =
    nick.trim().length >= 3 &&
    words.length === 12 &&
    newPassword.length >= 6 &&
    newPassword === newPassword2 &&
    passwordScore(newPassword) >= 2;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await recoverLogin(nick.trim(), words, newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.recoveryFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full rounded-lg border border-brass-700/70 bg-night-900 p-6 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)]">
      <div className="mb-5 flex items-center gap-2.5 border-b border-night-700 pb-4">
        <KeyRound size={18} className="text-lamp-500" aria-hidden />
        <div>
          <div className="plate !text-sm !tracking-[0.2em] text-paper-100">{t('auth.headerForgot')}</div>
          <p className="mt-0.5 text-[11px] text-paper-500">
            {t('auth.forgotSubtitle')}
          </p>
        </div>
      </div>
      {/* form: parola alanında Enter göndersin */}
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && canGo) void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-paper-300">{t('auth.labelNick')}</span>
          <input value={nick} onChange={(e) => setNick(e.target.value)} autoComplete="username" className="input" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-paper-300">{t('auth.labelPhrase')}</span>
          <textarea
            value={wordsText}
            onChange={(e) => setWordsText(e.target.value)}
            rows={2}
            placeholder={t('auth.phrasePlaceholder')}
            className="input font-mono"
            spellCheck={false}
          />
          {wordsText.trim().length > 0 && words.length !== 12 && (
            <span className="text-[11px] text-lamp-500">{t('auth.wordCount', { count: words.length })}</span>
          )}
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-paper-300">{t('auth.labelNewPassword')}</span>
          <PasswordInput value={newPassword} onChange={setNewPassword} />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-paper-300">{t('auth.labelNewPasswordRepeat')}</span>
          <PasswordInput value={newPassword2} onChange={setNewPassword2} showStrength={false} />
        </div>
        {error && (
          <p className="rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
        )}
        <button type="submit" disabled={busy || !canGo} className="btn-lamp w-full">
          {busy ? t('auth.restoring') : t('auth.resetBtn')}
        </button>
        <button
          type="button"
          onClick={onBack}
          className="w-full text-center text-xs text-paper-500 transition-colors hover:text-paper-300"
        >
          {t('auth.backToLogin')}
        </button>
      </form>
    </div>
  );
}
