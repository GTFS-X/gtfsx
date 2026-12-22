import { useMemo } from 'react';
import { useStore } from '../../store';
import { useStopTimesIndex } from '../../hooks/useStopTimesIndex';
import { buildRouteTripRows } from './routePanelHelpers';
import { WHEELCHAIR_ACCESSIBLE, directionName } from '../../utils/constants';
import { TripWheelchairBulk } from './TripWheelchairBulk';
import { tripWheelchairValue } from './tripWheelchair';

/** Short labels for the narrow per-trip picker (the header is ♿, titled
 *  "Wheelchair accessible"). */
const TRIP_WHEELCHAIR_SHORT: [0 | 1 | 2, string][] = [[0, 'Unknown'], [1, 'Yes'], [2, 'No']];

function fmtTime(t: string | undefined): string {
  if (!t) return '—';
  // GTFS times are HH:MM:SS, optionally H:MM:SS — display HH:MM.
  const parts = t.split(':');
  if (parts.length < 2) return t;
  const h = parts[0]?.padStart(2, '0') ?? '00';
  const m = parts[1] ?? '00';
  return `${h}:${m}`;
}

export function RouteTripsTab() {
  const route = useStore((s) => s.routes.find((r) => r.route_id === s.editingRouteId));
  const trips = useStore((s) => s.trips);
  const calendars = useStore((s) => s.calendars);
  const updateTrip = useStore((s) => s.updateTrip);
  const { byTrip } = useStopTimesIndex();

  const routeId = route?.route_id;
  const tripsWithMeta = useMemo(
    () => (routeId ? buildRouteTripRows(routeId, trips, byTrip, calendars) : []),
    [routeId, trips, byTrip, calendars],
  );

  if (!route) return null;

  // Open the timetable (bottom rail) focused on this route.
  const handleEditTimetable = () => {
    const st = useStore.getState();
    st.selectRoute(route.route_id);
    st.setBottomPanelOpen(true);
    st.setBottomPanelTab('timetable');
  };
  // Open the timetable's schedule builder for this route (it absorbs the old
  // "Generate service"). Re-runnable: on a route with trips it reads them back
  // and adds or replaces trips in a time window.
  const handleBuild = () => {
    handleEditTimetable();
    useStore.getState().requestTimetableTool('build');
  };

  return (
    <div>
      {tripsWithMeta.length === 0 ? (
        <div className="rounded-lg bg-cream p-4 mb-3">
          <p className="text-sm text-warm-gray mb-3">
            No trips yet. Build a schedule from a first departure and a headway; the run time
            comes from the road network and the return trips are laid out for you.
          </p>
          <button
            onClick={handleBuild}
            className="w-full px-4 py-2 bg-coral text-white rounded-lg font-heading font-bold text-sm hover:bg-[#d4603a] transition-colors"
          >
            ✨ Build schedule
          </button>
        </div>
      ) : (
        <>
        <button
          onClick={handleBuild}
          title="Add trips in a time window (e.g. a morning peak) or replace what runs in it"
          className="w-full mb-3 px-4 py-2 bg-coral text-white rounded-lg font-heading font-bold text-sm hover:bg-[#d4603a] transition-colors"
        >
          ✨ Build schedule… <span className="font-body font-normal text-[12px] opacity-90">add or replace trips</span>
        </button>
        <div className="rounded-lg border border-sand overflow-x-auto mb-3">
          <table className="w-full text-sm">
            <thead className="bg-cream text-[10px] uppercase tracking-wide text-warm-gray">
              <tr>
                <th className="text-left px-2.5 py-1.5 font-semibold">Direction</th>
                <th className="text-left px-2.5 py-1.5 font-semibold">Service</th>
                <th className="text-left px-2.5 py-1.5 font-semibold">Start</th>
                <th className="text-left px-2.5 py-1.5 font-semibold">End</th>
                <th className="text-left px-2.5 py-1.5 font-semibold" title="Vehicle blocking — group consecutive trips on the same vehicle">Block</th>
                <th className="text-left px-1 py-1.5 font-semibold" title="Can a rider using a wheelchair board the vehicle on this trip?">
                  <span aria-hidden="true">♿</span>
                  <span className="sr-only">Wheelchair accessible</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tripsWithMeta.slice(0, 50).map(({ trip, start, end, cal }) => (
                <tr key={trip.trip_id} className="border-t border-sand">
                  <td className="px-2.5 py-1.5 text-dark-brown truncate">
                    {trip.trip_headsign || directionName(route, trip.direction_id)}
                  </td>
                  <td className="px-2.5 py-1.5 text-warm-gray truncate">
                    {cal?.service_id || trip.service_id}
                  </td>
                  <td className="px-2.5 py-1.5 font-mono text-dark-brown tabular-nums">
                    {fmtTime(start)}
                  </td>
                  <td className="px-2.5 py-1.5 font-mono text-warm-gray tabular-nums">
                    {fmtTime(end)}
                  </td>
                  <td className="px-1.5 py-1">
                    <input
                      defaultValue={trip.block_id || ''}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (trip.block_id || '')) {
                          updateTrip(trip.trip_id, { block_id: v || undefined });
                        }
                      }}
                      placeholder="—"
                      className="w-20 px-1.5 py-0.5 text-xs border border-transparent hover:border-sand focus:border-coral focus:bg-white rounded bg-transparent font-mono"
                    />
                  </td>
                  <td className="px-1 py-1">
                    <select
                      value={tripWheelchairValue(trip)}
                      onChange={(e) => updateTrip(trip.trip_id, { wheelchair_accessible: Number(e.target.value) })}
                      aria-label={`Wheelchair access for trip ${trip.trip_id}`}
                      title={`Wheelchair accessible: ${WHEELCHAIR_ACCESSIBLE[tripWheelchairValue(trip)]}`}
                      className="w-[64px] px-0.5 py-0.5 text-xs border border-transparent hover:border-sand focus:border-coral focus:bg-white rounded bg-transparent"
                    >
                      {TRIP_WHEELCHAIR_SHORT.map(([v, label]) => (
                        <option key={v} value={v}>{label}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tripsWithMeta.length > 50 && (
            <div className="px-2.5 py-1.5 text-[11px] text-warm-gray bg-cream border-t border-sand">
              Showing 50 of {tripsWithMeta.length} trips. Open the timetable to edit. Wheelchair access
              above applies to all of them.
            </div>
          )}
        </div>
        <TripWheelchairBulk routeId={route.route_id} />
        </>
      )}
      <button
        onClick={handleEditTimetable}
        className="w-full px-4 py-2 bg-sand text-brown rounded-lg font-heading font-bold text-sm hover:bg-coral-light hover:text-coral transition-colors"
      >
        Open timetable editor →
      </button>
    </div>
  );
}
