// Which encoding the schedule builder writes new service in (F31). The builder
// never asks; it follows Settings › "New schedules", and with no setting it
// carries forward what the route (else the feed) already uses. A new feed gets
// individual trips.

import type { Frequency, Trip } from '../../types/gtfs';
import type { ScheduleEncoding } from '../../store/featuresSlice';

export interface ResolvedEncoding {
  encoding: ScheduleEncoding;
  fromSetting: boolean;
  /** Why, for the Settings panel ("this feed uses individual trips"). */
  feedUses: ScheduleEncoding;
}

/** What the trips use: frequency-based when templates outnumber plain trips. */
function majority(trips: readonly Trip[], freqIds: ReadonlySet<string>): ScheduleEncoding | null {
  if (trips.length === 0) return null;
  let f = 0;
  for (const t of trips) if (freqIds.has(t.trip_id)) f++;
  return f > trips.length - f ? 'frequency' : 'explicit';
}

export function resolveScheduleEncoding(
  setting: ScheduleEncoding | undefined,
  trips: readonly Trip[],
  frequencies: readonly Frequency[],
  routeId: string | null,
): ResolvedEncoding {
  const freqIds = new Set(frequencies.map((f) => f.trip_id));
  const feedUses = (routeId ? majority(trips.filter((t) => t.route_id === routeId), freqIds) : null)
    ?? majority(trips, freqIds) ?? 'explicit';
  return setting ? { encoding: setting, fromSetting: true, feedUses } : { encoding: feedUses, fromSetting: false, feedUses };
}
