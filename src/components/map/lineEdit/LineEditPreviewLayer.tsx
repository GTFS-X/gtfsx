import { useMemo } from 'react';
import { Layer, Source, type LayerProps } from 'react-map-gl/mapbox';
import { useStore } from '../../../store';
import { buildLineEditPreview } from '../../../services/lineEdit';

export const LINE_EDIT_PREVIEW_SOURCE_ID = 'line-edit-preview';
/** RouteLayer's topmost layer (always mounted while the map is). */
const ROUTE_LABELS_LAYER_ID = 'route-labels';

const role = (r: string): LayerProps['filter'] => ['==', ['get', 'role'], r];
const roles = (...r: string[]): LayerProps['filter'] => ['in', ['get', 'role'], ['literal', r]];

/** Second-shape colour (split's other part, a copy): distinct from any route
 *  colour so two results never read as one line. */
const CREATED_COLOR = '#7B5EA7';

/**
 * Draws a line-edit session's preview: the draft geometry (what Done will
 * write) in the target's route color over a white halo, shapes the commit
 * creates in a second colour, the parts it would remove muted and dashed, the
 * untouched original thin and dashed (before/after), gap connectors, the
 * picked handle, vertex dots, direction arrows and labelled Start / End.
 * RouteLayer hides the target's own line while a draft exists, so what's on
 * screen is exactly the result.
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

  const original: LayerProps = {
    id: 'line-edit-original',
    type: 'line',
    filter: role('original'),
    paint: { 'line-color': '#3D2E22', 'line-width': 2, 'line-opacity': 0.55, 'line-dasharray': [2, 2] },
    layout: { 'line-join': 'round' },
  };
  const removed: LayerProps = {
    id: 'line-edit-removed',
    type: 'line',
    filter: role('removed'),
    paint: { 'line-color': '#8B7E74', 'line-width': 4, 'line-opacity': 0.9, 'line-dasharray': [1.5, 1.5] },
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
  };
  const casing: LayerProps = {
    id: 'line-edit-draft-casing',
    type: 'line',
    filter: roles('draft', 'created'),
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
  const created: LayerProps = {
    id: 'line-edit-created',
    type: 'line',
    filter: role('created'),
    paint: { 'line-color': CREATED_COLOR, 'line-width': 7 },
    layout: { 'line-join': 'round', 'line-cap': 'round' },
  };
  const added: LayerProps = {
    id: 'line-edit-added',
    type: 'line',
    filter: role('added'),
    paint: { 'line-color': '#3D2E22', 'line-width': 2, 'line-dasharray': [2, 1.5] },
    layout: { 'line-join': 'round' },
  };
  const connector: LayerProps = {
    id: 'line-edit-connector',
    type: 'line',
    filter: role('connector'),
    paint: { 'line-color': '#B45309', 'line-width': 4, 'line-dasharray': [1, 1] },
    layout: { 'line-join': 'round' },
  };
  // Direction along the result lines, so Reverse / Split order / a reversed
  // copy can be read off the map.
  const arrows: LayerProps = {
    id: 'line-edit-arrows',
    type: 'symbol',
    filter: roles('draft', 'created'),
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 60,
      'text-field': '▶',
      'text-size': 13,
      'text-keep-upright': false,
      'text-allow-overlap': true,
      'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'],
    },
    paint: { 'text-color': '#FFFFFF', 'text-halo-color': '#3D2E22', 'text-halo-width': 1.5 },
  };
  const vertices: LayerProps = {
    id: 'line-edit-vertices',
    type: 'circle',
    filter: role('vertex'),
    paint: { 'circle-radius': 3.5, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#3D2E22', 'circle-stroke-width': 1.5 },
  };
  const endpoints: LayerProps = {
    id: 'line-edit-endpoints',
    type: 'circle',
    filter: role('endpoint'),
    paint: { 'circle-radius': 5, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#3D2E22', 'circle-stroke-width': 2 },
  };
  const labels: LayerProps = {
    id: 'line-edit-endpoint-labels',
    type: 'symbol',
    filter: roles('endpoint', 'label'),
    layout: {
      'text-field': ['get', 'label'],
      'text-size': 12,
      'text-offset': ['case', ['==', ['get', 'role'], 'endpoint'], ['literal', [0, -1.3]], ['literal', [0, 0]]],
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
          layers — so the target's stops stay visible on the draft. Markers
          and labels go on top of everything. */}
      <Layer {...original} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...removed} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...casing} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...draft} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...created} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...added} beforeId={ROUTE_LABELS_LAYER_ID} />
      <Layer {...arrows} />
      {/* Over the draft: the bridge across a gap must read as a connector. */}
      <Layer {...connector} beforeId="line-edit-arrows" />
      <Layer {...vertices} />
      <Layer {...endpoints} />
      <Layer {...labels} />
      <Layer {...handle} />
    </Source>
  );
}
