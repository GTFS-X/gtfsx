import type { Route, Shape, Trip } from '../../../types/gtfs';
import type { LineEditTarget } from '../../../types/lineEdit';
import { shapeEditLabel } from '../shapeEditLabel';

/** Banner label for the target: "{route} · {shape}" (+ direction when the
 *  shape has neither a name nor a headsign to tell the directions apart). */
export function lineEditTargetLabel(
  target: LineEditTarget,
  shapes: Shape[],
  trips: Trip[],
  routes: Route[],
): string {
  const base = shapeEditLabel(target.shapeId, shapes, trips, routes) ?? 'Shape';
  const shape = shapes.find((s) => s.shape_id === target.shapeId);
  const trip = trips.find((t) => t.shape_id === target.shapeId);
  const named = !!(shape?._name || trip?.trip_headsign);
  return !named && target.directionId !== null ? `${base} (direction ${target.directionId})` : base;
}
