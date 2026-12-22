// Small pure geometry helpers shared by the line-edit tools. Planar math in a
// local equirectangular frame is plenty at the scale of a transit shape.
import type { ShapePoint } from '../../types/gtfs';
import type { LinePosition, LngLat } from '../../types/lineEdit';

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

/** Nearest position on the polyline to (lng, lat). Snaps to a vertex when the
 *  projection lands within `vertexSnapM` of one, so a click "on" a vertex
 *  cuts exactly there instead of inserting a near-duplicate point. */
export function nearestPositionOnLine(
  points: ShapePoint[],
  lng: number,
  lat: number,
  vertexSnapM = 1,
): (LinePosition & { distM: number }) | null {
  if (points.length < 2) return null;
  const kx = Math.cos(rad(lat));
  let best: (LinePosition & { distM: number }) | null = null;
  let bestSq = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i].shape_pt_lon * kx, ay = points[i].shape_pt_lat;
    const bx = points[i + 1].shape_pt_lon * kx, by = points[i + 1].shape_pt_lat;
    const px = lng * kx, py = lat;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    const sq = (px - qx) ** 2 + (py - qy) ** 2;
    if (sq < bestSq) {
      bestSq = sq;
      best = { seg: i, t, point: [qx / kx, qy], distM: 0 };
    }
  }
  if (!best) return null;
  best.distM = haversineM([lng, lat], best.point);
  // Snap to a vertex when close (t=1 on seg i is vertex i+1 → seg i+1, t 0).
  const a = toLngLat(points[best.seg]);
  const b = toLngLat(points[best.seg + 1]);
  if (haversineM(best.point, a) <= vertexSnapM) return { ...best, t: 0, point: a };
  if (haversineM(best.point, b) <= vertexSnapM) return { ...best, seg: best.seg + 1, t: 0, point: b };
  return best;
}

/** Split a line at a position into [first, second], both including the cut
 *  point. Null when either side would have fewer than 2 points. */
export function splitAt(points: ShapePoint[], at: LinePosition): [ShapePoint[], ShapePoint[]] | null {
  const n = points.length;
  if (at.seg < 0 || at.seg >= n) return null;
  const cut: ShapePoint = { shape_pt_lon: at.point[0], shape_pt_lat: at.point[1], shape_pt_sequence: 0, shape_dist_traveled: 0 };
  let first: ShapePoint[];
  let second: ShapePoint[];
  if (at.t === 0) {
    // On vertex `seg`.
    first = points.slice(0, at.seg + 1);
    second = points.slice(at.seg);
  } else {
    if (at.seg >= n - 1) return null;
    first = [...points.slice(0, at.seg + 1), cut];
    second = [cut, ...points.slice(at.seg + 1)];
  }
  if (first.length < 2 || second.length < 2) return null;
  return [resequence(first), resequence(second)];
}

/** Total length of a coordinate path, metres. */
export function pathLengthM(coords: LngLat[]): number {
  let m = 0;
  for (let i = 1; i < coords.length; i++) m += haversineM(coords[i - 1], coords[i]);
  return m;
}

/** Minimum distance from (lng, lat) to a polyline, metres. */
export function distanceToLineM(points: ShapePoint[], lng: number, lat: number): number {
  if (points.length === 1) return haversineM([lng, lat], toLngLat(points[0]));
  return nearestPositionOnLine(points, lng, lat, 0)?.distM ?? Infinity;
}

/** Point at the middle (by vertex count, good enough for a label). */
export function midPoint(points: ShapePoint[]): LngLat {
  if (points.length === 2) {
    return [(points[0].shape_pt_lon + points[1].shape_pt_lon) / 2, (points[0].shape_pt_lat + points[1].shape_pt_lat) / 2];
  }
  return toLngLat(points[Math.floor(points.length / 2)]);
}

/** Metres → degrees of latitude (Simplify's tolerance is in degrees). */
export const metresToDegrees = (m: number) => m / 111320;
