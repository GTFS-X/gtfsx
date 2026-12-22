import { describe, expect, it } from 'vitest';
import { defaultHeadsign, detectTripIdFamily, mintSchemeIds, resolveTripIdScheme } from '../tripIdPattern';

describe('trip-id pattern detection', () => {
  it('continues the feed family: PURPLE-A-1..12 → PURPLE-A-13', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `PURPLE-A-${i + 1}`);
    const scheme = resolveTripIdScheme(ids, ids, 'Purple');
    expect(scheme.source).toBe('feed');
    expect(mintSchemeIds(scheme, 2, new Set(ids))).toEqual(['PURPLE-A-13', 'PURPLE-A-14']);
  });

  it('keeps zero padding and a suffix', () => {
    const fam = detectTripIdFamily(['T007_wk', 'T008_wk', 'T010_wk']);
    expect(fam).toMatchObject({ prefix: 'T', suffix: '_wk', width: 3 });
    const scheme = resolveTripIdScheme(['T007_wk', 'T008_wk', 'T010_wk'], [], 'X');
    expect(mintSchemeIds(scheme, 1, new Set(['T007_wk', 'T008_wk', 'T010_wk']))).toEqual(['T011_wk']);
  });

  it('counts on from the highest number anywhere in the feed, skipping taken ids', () => {
    const scheme = resolveTripIdScheme(['R-1', 'R-2'], [], 'R');
    expect(mintSchemeIds(scheme, 2, new Set(['R-1', 'R-2', 'R-9']))).toEqual(['R-10', 'R-11']);
  });

  it('prefers the pattern family over the route family', () => {
    const scheme = resolveTripIdScheme(['G-1', 'G-2'], ['PURPLE-A-1', 'PURPLE-A-2', 'PURPLE-A-3', 'G-1', 'G-2'], 'Purple');
    expect(mintSchemeIds(scheme, 1, new Set(['G-1', 'G-2']))).toEqual(['G-3']);
  });

  it('falls back to <route>-<n> with no clear family', () => {
    const scheme = resolveTripIdScheme(['alpha', 'beta', 'x7'], ['alpha', 'beta', 'x7'], 'Purple');
    expect(scheme.source).toBe('fallback');
    expect(mintSchemeIds(scheme, 2, new Set(['Purple-4']))).toEqual(['Purple-5', 'Purple-6']);
    expect(resolveTripIdScheme([], [], 'Blue').source).toBe('fallback');
  });

  it('headsign: existing majority, else the last stop, never the route name', () => {
    expect(defaultHeadsign(['Mall', 'Mall', 'Downtown', undefined], 'Hospital')).toBe('Mall');
    expect(defaultHeadsign([], 'Gallatin Valley Mall')).toBe('Gallatin Valley Mall');
    expect(defaultHeadsign([''], undefined)).toBeUndefined();
  });
});
