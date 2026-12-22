import { describe, expect, it } from 'vitest';
import { matchesMedia, mediaFile, validMediaHeader } from './mediaLibrary';

describe('offline media library', () => {
  const bytes = (value: string) => Uint8Array.from(value, (ch) => ch.charCodeAt(0));

  it('folds Turkish letters and searches multiple words', () => {
    expect(matchesMedia('YILDIZ  neseli', 'Neşeli yıldız')).toBe(true);
    expect(matchesMedia('angry cat', 'happy cat')).toBe(false);
  });

  it('rejects fake or mismatched image types', () => {
    expect(validMediaHeader('gif', 'image/gif', bytes('GIF89a'))).toBe(true);
    expect(validMediaHeader('emoji', 'image/webp', bytes('RIFF1234WEBP'))).toBe(true);
    expect(validMediaHeader('emoji', 'image/png', bytes('<html>'))).toBe(false);
    expect(validMediaHeader('sticker', 'image/svg+xml', bytes('<svg/>'))).toBe(false);
    expect(validMediaHeader('gif', 'image/jpeg', bytes('\xff\xd8\xff'))).toBe(false);
  });

  it('uses the media prefix and actual type without re-encoding', async () => {
    const blob = new Blob(['GIF89a'], { type: 'image/gif' });
    const file = mediaFile('emoji', 'silly face', blob);
    expect(file.name).toBe('postacim-emoji-silly-face.gif');
    expect(file.type).toBe(blob.type);
    expect(await file.text()).toBe('GIF89a');
  });
});
