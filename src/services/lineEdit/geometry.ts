// Small pure geometry helpers shared by the line-edit tools. Planar math in a
// local equirectangular frame is plenty at the scale of a transit shape.
import type { ShapePoint } from '../../types/gtfs';
import type { LngLat } from '../../types/lineEdit';

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export const toLngLat = (p: Pick<ShapePoint, 'shape_pt_lat' | 'shape_pt_lon'>): LngLat => [p.shape_pt_lon, p.shape_pt_lat];

/** ShapePoints from coordinates, sequenced 0..n-1. Distances are left at 0:
 *  the commit recomputes them along the final geometry. */
export function pointsFromCoords(coords: LngLat[]): ShapePoint[] {
  return coords.map((c, i) => ({ shape_pt_lon: c[0], shape_pt_lat: c[1], shape_pt_sequence: i, shape_dist_traveled: 0 }));
}

/** Re-sequence a run of points 0..n-1 (fresh objects). */
export function resequence(points: ShapePoint[]): ShapePoint[] {
  return points.map((p, i) => ({
    shape_pt_lat: p.shape_pt_lat,
    shape_pt_lon: p.shape_pt_lon,
    shape_pt_sequence: i,
    shape_dist_traveled: p.shape_dist_traveled,
  }));
}

export function sameCoords(points: ShapePoint[], coords: LngLat[]): boolean {
  if (points.length !== coords.length) return false;
  for (let i = 0; i < points.length; i++) {
    if (points[i].shape_pt_lon !== coords[i][0] || points[i].shape_pt_lat !== coords[i][1]) return false;
  }
  return true;
}

/** Total length of a coordinate path, metres. */
export function pathLengthM(coords: LngLat[]): number {
  let m = 0;
  for (let i = 1; i < coords.length; i++) m += haversineM(coords[i - 1], coords[i]);
  return m;
}

/** Metres → degrees of latitude (Simplify's tolerance is in degrees). */
export const metresToDegrees = (m: number) => m / 111320;
