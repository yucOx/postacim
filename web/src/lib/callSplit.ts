export type CallMedia = 'audio' | 'video' | 'screen';
export type ChatSide = 'bottom' | 'right';

export function callSplit(width: number, height: number, media: CallMedia, preferred?: ChatSide) {
  const wide = width >= 740;
  const tall = height >= 460;
  const right = preferred === 'bottom' ? false : wide && (!tall || (preferred ? preferred === 'right' : media === 'screen'));
  const overlay = !wide && !tall;
  const axis = right ? width : height;
  const min = right ? 320 : 190;
  const max = Math.max(min, axis - (right ? 400 : 248) - 12);
  const initial = right ? Math.min(420, width * .36)
    : media === 'audio' ? height - 12 - Math.min(330, height * .38) : height * .45;
  const clamp = (size = initial) => Math.round(Math.max(min, Math.min(max, size)));
  return { right, overlay, switchable: wide && tall, min, max, clamp };
}
