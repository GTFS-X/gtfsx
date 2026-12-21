import { useMemo } from 'react';
import { Layer, Source, type LayerProps } from 'react-map-gl/mapbox';
import { useStore } from '../../../store';
import { buildLineEditPreview } from '../../../services/lineEdit';

export const LINE_EDIT_PREVIEW_SOURCE_ID = 'line-edit-preview';
/** RouteLayer's topmost layer (always mounted while the map is). */
const ROUTE_LABELS_LAYER_ID = 'route-labels';

const role = (r: string): LayerProps['filter'] => ['==', ['get', 'role'], r];

/**
 * Draws a line-edit session's preview: the draft geometry (what Done will
 * write) in the target's route color over a white halo, the parts the commit
 * would remove as a muted dashed line, the picked handle, and labelled
 * Start / End markers. RouteLayer hides the target's own line while a draft
 * exists, so what's on screen is exactly the result.
 */
export function LineEditPreviewLayer() {
  const session = useStore((s) => s.lineEdit);
  const routes = useStore((s) => s.routes);

  const data = useMemo(() => (session ? buildLineEditPreview(session) : null), [session]);
  const color = useMemo(() => {
    const r = session?.target.routeId ? routes.find((x) => x.route_id === session.target.routeId) : undefined;
    return r?.route_color ? `#${r.route_color}` : '#E8734A';
  }, [session, routes]);

  if (!session || !data) return null;

  const removed: LayerProps = {
    id: 'line-edit-removed',
    type: 'line',
    filter: role('removed'),
    paint: { 'line-color': '#8B7E74', 'line-width': 4, 'line-opacity': 0.9, 'line-dasharray': [1.5, 1.5] },
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
  };
  const draftCasing: LayerProps = {
    id: 'line-edit-draft-casing',
    type: 'line',
    filter: role('draft'),
    paint: { 'line-color': '#FFFFFF', 'line-width': 13, 'line-opacity': 0.95, 'line-blur': 1 },
    layout: { 'line-join': 'round', 'line-cap': 'round' },
  };
  const draft: LayerProps = {
    id: 'line-edit-draft',
    type: 'line',
    filter: role('draft'),
    paint: { 'line-color': color, 'line-width': 7 },
    layout: { 'line-join': 'round', 'line-cap': 'round' },
  };
  const endpoints: LayerProps = {
    id: 'line-edit-endpoints',
    type: 'circle',
    filter: role('endpoint'),
    paint: { 'circle-radius': 5, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#3D2E22', 'circle-stroke-width': 2 },
  };
  const endpointLabels: LayerProps = {
    id: 'line-edit-endpoint-labels',
    type: 'symbol',
    filter: role('endpoint'),
    layout: {
      'text-field': ['get', 'label'],
      'text-size': 12,
      'text-offset': [0, -1.3],
      'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#3D2E22', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 },
  };
  const handle: LayerProps = {
    id: 'line-edit-handle',
    type: 'circle',
    filter: role('handle'),
    paint: { 'circle-radius': 7, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#E8734A', 'circle-stroke-width': 3 },
  };

  return (
    <Source id={LINE_EDIT_PREVIEW_SOURCE_ID} type="geojson" data={data}>
      {/* Lines slot in under RouteLayer's labels — i.e. below the stop
          layers — so the target's stops stay visible on the draft. The
          handle and endpoint markers go on top of everything. */}
      <Layer {...removed} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...draftCasing} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...draft} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...endpoints} />
      <Layer {...endpointLabels} />
      <Layer {...handle} />
    </Source>
  );
}
