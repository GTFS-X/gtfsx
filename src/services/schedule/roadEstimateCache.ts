// One road-network estimate per pattern (F21): the builder, the run-time tool
// and a re-opened drawer all read the same cumulative car seconds instead of
// asking Map Matching again. Keyed by the ordered stop coordinates, so editing
// the stop order or moving a stop is a new key. Session memory only; failures
// are not cached (a retry asks again).

import { estimateStopTravelByRoad, type LngLat } from '../travelTime';

const cache = new Map<string, Promise<number[] | null>>();

const keyOf = (coords: readonly LngLat[]) => coords.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');

export function cachedRoadEstimate(coords: readonly LngLat[]): Promise<number[] | null> {
  const key = keyOf(coords);
  const hit = cache.get(key);
  if (hit) return hit;
  const p = estimateStopTravelByRoad([...coords]).then(
    (cum) => { if (!cum) cache.delete(key); return cum; },
    (e) => { cache.delete(key); throw e; },
  );
  cache.set(key, p);
  return p;
}

/** Test hook. */
export function clearRoadEstimateCache(): void { cache.clear(); }
