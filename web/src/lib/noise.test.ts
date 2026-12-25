import { describe, expect, it, vi } from 'vitest';
import { nextNoiseBucket } from './noise';

describe('noise payload bucket selection', () => {
  it('selects only fixed buckets', () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.25).mockReturnValueOnce(0.5).mockReturnValueOnce(0.99);
    expect([nextNoiseBucket(), nextNoiseBucket(), nextNoiseBucket(), nextNoiseBucket()]).toEqual([256, 1024, 4096, 8192]);
    vi.restoreAllMocks();
  });
});
