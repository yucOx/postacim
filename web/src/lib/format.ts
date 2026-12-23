export const formatTime = (ms: number): string =>
  new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

export const formatDay = (ms: number): string =>
  new Date(ms).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });

// dosya eki boyutu — 1024'lük adım, tek ondalık (ek çipi + dosya kartı)
export const formatBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n;
  let u = -1;
  do {
    v /= 1024;
    u++;
  } while (v >= 1024 && u < units.length - 1);
  return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10} ${units[u]}`;
};

export const sameDay = (a: number, b: number): boolean => {
  const d1 = new Date(a);
  const d2 = new Date(b);
  return d1.toDateString() === d2.toDateString();
};

// stable nick tint — warm-muted, all ≥4.5:1 on the night ground
const PALETTE = [
  '#e8a33d', // lamba
  '#d98e73', // kiremit
  '#a3b86c', // adaçayı
  '#7fb0c4', // alacakaranık
  '#c99ac0', // gül kurusu
  '#c9a45c', // pirinç
  '#9db8a0', // nane
  '#d4b483', // vurn
  '#b8a0d4', // menekşe
  '#7fc4a3', // yosun
  '#d48f9f', // mercan
  '#8faed4', // gökyüzü
  '#c4b87f', // hardal
  '#a8c4b0', // adaçayı açık
  '#d0a6c8', // leylak
  '#9fc3c9', // deniz
];
export const nickColor = (nick: string): string => {
  let h = 0;
  for (let i = 0; i < nick.length; i++) h = (h * 31 + nick.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
};
