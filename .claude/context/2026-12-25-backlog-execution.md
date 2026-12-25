# BACKLOG EXECUTION ROADMAP — 25 Aralık 2026 (kaynaksız devralınabilir)

## ANCHOR — kayıt noktaları
- **codex session (postacim):** `codex exec --sandbox workspace-write resume 01a2aa05-968a-74a3-9447-21d8b351cf2d -` (tüm geçmiş bu oturumda)
- **postacim-cli:** codex FRESH session her seferinde (cd ~/Desktop/postacim-cli && codex exec -) — geçmiş taşınmaz, görev self-contained verilmeli
- **Ana repo son push:** `98b3a5e` (PQ-W2) — 762/762 test
- **Desktop son push:** `7f29214` (0.12.2, desktop-v0.12.2 tag) — 19 test (updateGuard + hardening)
- **Tag'ler:** v1.7.0 (web, CI release SUCCESS), desktop-v0.12.1
- **Codex çalışan görev olabilir mi:** kontrol → Bash: `git log --oneline -2` + `git status --short`

## DURUM (bu günün toplamı) — DEPLOY TAMAMLANDI 25 Aralık akşam
- **PROD CANLI:** VPS root2 (5.231.31.108:31623, /root/postacimgit) 1e11dad'ta; health OK, migration v26-v30 koştu, kullanıcılar re-login yaptıysa normal
- **KT ZİNCİRİ UÇTAN UCA DOĞRULANDI:** checkpoints branch'imizde imzalı checkpoint (VALID ✓, fresh timestamp); keypair rotasyonu (1e11dad — secret+PEM atomik); checkpoint workflow 5. koşumda yazdı; client URL'ler checkpoints branch'ini gösterir; main koruması ruleset'te (kişisel repoda GITHUB_TOKEN bypass yok — checkpoint dosyası makine-artifact olarak korumasız branch'te)
- VPS nginx access_log off yamalandı (backup'lı); 
- 36+ commit, 632→744 test; v1 roadmap 6/7 (Tor erteleme) + v2 6/6 TAMAMLANDI
- Mock audit (auditor rolü) must-fix'ler KAPALI (117592d, ae6f229, 81433d0)
- Anonimlik/Electron persona denetimi: fail-closed pinned (desktop), log retention (51f68b4), Tor kill switch (2b434be)
- README: showcase + Security FAQ + Protocol deep dive + Documentation tablosu tepe
- Checkpoint anahtarı: CHECKPOINT_SIGNING_KEY secret set, public key repo'da (imza canlıya girmez — VPS deploy bekler)

## BACKLOG (SECURITY-ROADMAP.md "Backlog" bölümü — formal tablo)
| # | Madde | Durum | Gate |
|---|---|---|---|
| 1 | Sealed sender (XL) | ✅ B+limited-A KAPANDI (7605e90 v6 zarf + fd1d487 delivery + 4ab0b capability); W3-4+ credentials = ayrı kapı | W3-4+ için ayrı onay |
| 2 | Sosyal grafik gizleme (XL) | KISMİ: DB sender arşivi kapandı; canlı istek katmanı W3-6 | W3-4+ kapısı |
| 3 | Key-change state machine (L/XL) | ✅ KAPANDI — Wave 2b (5dbfdfc): key_log kaynak, DM kilidi, grup bandı G1, queue hold Q2, call blok; multi-device ayrı kapı | — |
| 4 | Electron update zinciri (L) | ✅ KAPANDI — desktop 0.12.2 (7f29214) | — |
| 5 | Tor voice kill switch (M) | ✅ 2b434be | — |
| 6 | Fingerprint minimizasyon (M) | ✅ 2b434be (kalanı platform sınırı) | — |
| 7 | Profil değişim coalesce (L) | SIRADA — Wave 4 | — |
| 8 | CLI onion endpoint/profile (M) | ✅ KAPANDI — normalizeServer zaten .onion kabul ediyordu; startup log eklendi | — |
| 10 | PQ ratchet (L/XL) | ✅ araştırma KAPANDI (PCS tablosu: PQ epoch-granüler, Signal per-message PQ henüz üretimde yok); PQ-W1 + W2 KAPANDI (c21f437 + 98b3a5e — compromise-trigger + spam rate-limit, 762 test). Kod-tarafı backlog TÜKENDİ; kalanlar: #14 SPQR (kapı), W3-4+ (kapı), tetikleyiciler | — |
| 11 | MLS | tetikleyici: openmls-wasm 1.0 | — |
| 12 | SQLCipher | koşullar: benchmark + restore tatbikatı | — |
| 13 | Witness ağı | tetikleyici: çok instance talebi | — |

## DALGA PLANI
- **Wave 1 (desktop, fresh codex session):** #8 CLI onion endpoint + #4 update zinciri (signing key + downgrade reddi + imza doğrulama testi). desktop-v0.12.2 tag sonrası CI.
- **Wave 2 (postacim session):** #3 key-change state machine — ÖNCE design brief (protocol-level: GDM/grup, offline queue, multi-device) → LEAD + KULLANICI onayı → sonra implement.
- **Wave 3 (postacim session):** #1 sealed sender — ÖNCE design brief (envelope, rollout, abuse) → onay → fazlı implement (server zarf → client → rollout flag).
- **Wave 4:** #7 profil coalesce + #10 PQ ratchet araştırma brief.
- **Paralel lead işleri:** backlog tablo güncelleme, README senkron, memory.

## KURALLAR (bozma)
1. İddia = diff kanıtı — pazarlama iddiası YOK; dürüst sınırlar bölümü asla silinmez.
2. codex COMMIT ATMAM — lead diff review eder, test koşar, commit eder.
3. Test-kanıt kuralı: her fix için reproducing test; davranışı testle kanıtlanamayan düzeltme yazılmaz, "test-edilemedi" rapora.
4. Kripto semantiği değişimi = tasarım brief + kullanıcı onayı şart (state machine/UI düzeyi serbest).
5. Minimum diff; dil senkron (EN/TR + 5 locale voice metinleri); server plaintext invariant korunur.
6. Yanlış pozitif filtresi: lead her bulguyu kodda doğrular (geçmişte 2/10 yanlış pozitif çıktı).
7. Full test suite commit öncesi: `npm test` (744+); desktop: `npm test` (16+).

## KULLANICIYA KALAN (kod değil)
- VPS v1.7.0 deploy (ssh kendi) → checkpoint imzası + PQ otomatik canlıya girer
- OPSEC-CHECKLIST.md 9 madde (MFA, branch protection, secret envanter...)
- Dış audit başvurusu (paket hazır: docs/SECURITY-REVIEW.md + AUDIT-FUNDING.md)
- Deploy sonrası: `gh workflow run keylog-checkpoint` tetikle (imzalı checkpoint ilk yazım)

## MEMORY DOSYALARI (gözden geçir)
- postacim-cli-desktop-repo.md, release-flow-canliya-al.md, codex-driving-workflow.md, signal-privacy-audit-session.md
