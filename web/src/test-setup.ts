// libsodium WASM olarak sonradan yüklenir. Beklemeyen bir test hızlı makinede
// geçip CI'da arada bir "sodium.x is not a function" ile düşüyordu; her dosyada
// ayrı ayrı hatırlamak yerine bütün testlerden önce burada beklenir.
import { sodiumReady } from './crypto/sodium';

await sodiumReady;
