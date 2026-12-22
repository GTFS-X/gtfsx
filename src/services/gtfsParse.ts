// Pure GTFS parsing — no Zustand store, no browser-only globals — so it can
// run inside a Web Worker (see gtfsImport.worker.ts). Store-mutating helpers
// (loadImportIntoStore / mergeImportIntoStore) live in gtfsImport.ts, which
// re-exports everything here for existing import sites.
import JSZip from 'jszip';
import Papa from 'papaparse';
import type {
  Agency, Calendar, CalendarDate, Route, Shape, ShapePoint, Stop, Trip, StopTime, FeedInfo, RouteStop,
  FareAttribute, FareRule, Transfer, Frequency, Pathway, Level,
  FareArea, StopArea, FareNetwork, RouteNetwork, Timeframe, RiderCategory, FareMedia,
  FareProduct, FareLegRule, FareTransferRule, Translation,
} from '../types/gtfs';
import type { FlexZone, BookingRule } from '../store/flexSlice';
import { alignStopTimesToPatterns, backfillMissingRouteStops } from './routeStopMigration';
import { parseTranslationRows } from './translations';
import { fillShapeDistances } from './shapeDistance';
import {
  encodePassthroughFile, isJunkZipEntry, extraColumnsOf, EXTRA_COLUMN_FILES, PASSTHROUGH_MAX_BYTES,
  type PassthroughFile,
} from './feedPassthrough';


type CsvRow = Record<string, string>;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ZIP entries whose whole file name is `name` (in any folder), never a
 *  suffix match, and never inside a macOS `__MACOSX/` resource-fork folder. */
function findNested(zip: JSZip, name: string): JSZip.JSZipObject[] {
  const re = new RegExp(`(^|/)${escapeRegExp(name)}$`);
  return zip.file(re).filter((e) => !/(^|\/)__MACOSX\//.test(e.name));
}

/**
 * The columns the importer reads, per file. Anything else in one of the
 * EXTRA_COLUMN_FILES is kept per row and re-emitted on export (feedPassthrough);
 * in any other file it is dropped on export, and the import reports which.
 */
const FLEX_STOP_TIME_FIELDS = [
  'location_id', 'location_group_id', 'start_pickup_drop_off_window', 'end_pickup_drop_off_window',
  'pickup_booking_rule_id', 'drop_off_booking_rule_id', 'mean_duration_factor', 'mean_duration_offset',
  'safe_duration_factor', 'safe_duration_offset',
];
export const KNOWN_FIELDS: Record<string, readonly string[]> = {
  'agency.txt': ['agency_id', 'agency_name', 'agency_url', 'agency_timezone', 'agency_lang', 'agency_phone', 'agency_fare_url', 'agency_email', 'external_id'],
  'calendar.txt': ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
  'calendar_dates.txt': ['service_id', 'date', 'exception_type'],
  'routes.txt': ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_desc', 'route_type', 'route_url', 'route_color', 'route_text_color', 'continuous_pickup', 'continuous_drop_off'],
  'shapes.txt': ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence', 'shape_dist_traveled'],
  'stops.txt': ['stop_id', 'stop_code', 'stop_name', 'stop_desc', 'stop_lat', 'stop_lon', 'zone_id', 'stop_url', 'location_type', 'parent_station', 'stop_timezone', 'wheelchair_boarding', 'level_id', 'platform_code'],
  'trips.txt': ['trip_id', 'route_id', 'service_id', 'trip_headsign', 'trip_short_name', 'direction_id', 'block_id', 'shape_id', 'wheelchair_accessible', 'safe_duration_factor', 'safe_duration_offset'],
  'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'stop_headsign', 'pickup_type', 'drop_off_type', 'shape_dist_traveled', 'timepoint', 'continuous_pickup', 'continuous_drop_off', ...FLEX_STOP_TIME_FIELDS],
  'feed_info.txt': ['feed_publisher_name', 'feed_publisher_url', 'feed_lang', 'default_lang', 'feed_start_date', 'feed_end_date', 'feed_version', 'feed_contact_email', 'feed_contact_url'],
  'fare_attributes.txt': ['fare_id', 'price', 'currency_type', 'payment_method', 'transfers', 'transfer_duration', 'agency_id'],
  'fare_rules.txt': ['fare_id', 'route_id', 'origin_id', 'destination_id', 'contains_id'],
  'transfers.txt': ['from_stop_id', 'to_stop_id', 'from_route_id', 'to_route_id', 'from_trip_id', 'to_trip_id', 'transfer_type', 'min_transfer_time'],
  'frequencies.txt': ['trip_id', 'start_time', 'end_time', 'headway_secs', 'exact_times'],
  'levels.txt': ['level_id', 'level_index', 'level_name'],
  'pathways.txt': ['pathway_id', 'from_stop_id', 'to_stop_id', 'pathway_mode', 'is_bidirectional', 'length', 'traversal_time', 'stair_count', 'max_slope', 'min_width', 'signposted_as', 'reversed_signposted_as'],
  'areas.txt': ['area_id', 'area_name'],
  'stop_areas.txt': ['area_id', 'stop_id'],
  'networks.txt': ['network_id', 'network_name'],
  'route_networks.txt': ['network_id', 'route_id'],
  'timeframes.txt': ['timeframe_group_id', 'start_time', 'end_time', 'service_id'],
  'rider_categories.txt': ['rider_category_id', 'rider_category_name', 'is_default_fare_category', 'eligibility_url'],
  'fare_media.txt': ['fare_media_id', 'fare_media_name', 'fare_media_type'],
  'fare_products.txt': ['fare_product_id', 'fare_product_name', 'rider_category_id', 'fare_media_id', 'amount', 'currency'],
  'fare_leg_rules.txt': ['leg_group_id', 'network_id', 'from_area_id', 'to_area_id', 'from_timeframe_group_id', 'to_timeframe_group_id', 'fare_product_id', 'rule_priority'],
  'fare_transfer_rules.txt': ['from_leg_group_id', 'to_leg_group_id', 'transfer_count', 'duration_limit', 'duration_limit_type', 'fare_transfer_type', 'fare_product_id'],
  'directions.txt': ['route_id', 'direction_id', 'direction'],
  'booking_rules.txt': ['booking_rule_id', 'booking_type', 'prior_notice_duration_min', 'prior_notice_duration_max', 'prior_notice_last_day', 'prior_notice_last_time', 'prior_notice_start_day', 'prior_notice_start_time', 'prior_notice_service_id', 'message', 'pickup_message', 'drop_off_message', 'phone_number', 'info_url', 'booking_url'],
  'location_groups.txt': ['location_group_id', 'location_group_name'],
  'location_group_stops.txt': ['location_group_id', 'stop_id'],
  'translations.txt': ['table_name', 'field_name', 'language', 'translation', 'record_id', 'record_sub_id', 'field_value'],
};

/** KNOWN_FIELDS as sets, for the per-row extra-column split. */
export const KNOWN_FIELD_SETS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries(KNOWN_FIELDS).map(([file, cols]) => [file, new Set(cols)]),
);

/** Every file the editor reads and writes. A passthrough file with one of
 *  these names is never kept or written: the modeled data wins. */
export const MODELED_FILES: ReadonlySet<string> = new Set([
  ...Object.keys(KNOWN_FIELDS),
  'locations.geojson',
]);

/** Unmodelled columns of a row in one of the EXTRA_COLUMN_FILES, to spread into
 *  the entity built from it. */
function extra(file: string, row: Record<string, unknown>): { _extra?: Record<string, string> } {
  return extraColumnsOf(row, KNOWN_FIELD_SETS[file]);
}

/** Most parse-error warnings reported per file before summarizing the rest. */
const MAX_PARSE_WARNINGS_PER_FILE = 5;

/**
 * Parse a CSV file. With `warnings`, PapaParse errors are reported per file
 * (deduped, capped) instead of discarded: one unbalanced quote can swallow the
 * rest of a file, and the user needs to know. With `knownFields`, columns the
 * editor does not model are reported once per file (they are dropped on
 * export).
 */
function parseCSV<T = CsvRow>(
  text: string,
  fileName?: string,
  warnings?: string[],
  knownFields?: readonly string[],
): T[] {
  const result = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: false });
  if (warnings && fileName) {
    const seen = new Set<string>();
    let extra = 0;
    let quoteError = false;
    for (const e of result.errors) {
      if (e.type === 'Quotes') quoteError = true;
      // PapaParse's own row index is 0-based over data rows; +2 → 1-based line
      // in the file counting the header.
      const where = typeof e.row === 'number' ? ` at row ${e.row + 2}` : '';
      const text = `${fileName}: ${e.code}${where}`;
      if (seen.has(text)) continue;
      if (seen.size >= MAX_PARSE_WARNINGS_PER_FILE) { extra++; continue; }
      seen.add(text);
    }
    if (quoteError) {
      warnings.push(`${fileName} has an unbalanced quote (") — everything after it may have been read as one value. Check the file in a text editor; rows after that point may be missing or merged.`);
    }
    for (const w of seen) warnings.push(`CSV parse problem in ${w}.`);
    if (extra > 0) warnings.push(`${fileName}: ${extra} more CSV parse problem${extra === 1 ? '' : 's'} not shown.`);
    if (knownFields && result.meta.fields) {
      const known = new Set(knownFields);
      const dropped = result.meta.fields.map((f) => f.trim()).filter((f) => f && !known.has(f));
      if (dropped.length > 0) {
        const cols = `${fileName}: column${dropped.length === 1 ? '' : 's'} ${dropped.join(', ')}`;
        const isAre = dropped.length === 1 ? 'is' : 'are';
        warnings.push(EXTRA_COLUMN_FILES.has(fileName)
          ? `${cols} ${isAre} not editable in GTFS·X but will be kept unchanged in exports.`
          : `${cols} ${isAre} not supported by the editor and will not be included when the feed is exported.`);
      }
    }
  }
  return result.data as T[];
}

function num(v: unknown): number {
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

function describeService(...days: number[]): string {
  const [m, t, w, th, f, sa, su] = days;
  if (m && t && w && th && f && !sa && !su) return 'Weekdays';
  if (!m && !t && !w && !th && !f && sa && su) return 'Weekends';
  if (m && t && w && th && f && sa && su) return 'Daily';
  if (!m && !t && !w && !th && !f && sa && !su) return 'Saturday Only';
  if (!m && !t && !w && !th && !f && !sa && su) return 'Sunday Only';
  return 'Custom';
}

/** Combined uncompressed size of the heavy tables (stop_times + shapes) above
 * which the in-browser editor is likely to be slow or crash the tab. The whole
 * feed is held in memory (Zustand store) and rendered un-virtualized, and
 * stop_times + shapes are by far the largest tables. A typical single-agency
 * feed stays well under this; RTD-Denver-class regional feeds (≈35 MB
 * stop_times + ≈26 MB shapes) blow past it. Tuned so RTD trips it with margin
 * while ordinary feeds don't. */
export const LARGE_FEED_BYTES = 25 * 1024 * 1024; // ~25 MB of stop_times + shapes

/** Cheap pre-flight: read the *uncompressed* sizes of stop_times.txt and
 * shapes.txt straight from the ZIP's central directory WITHOUT decompressing
 * or parsing them, so the UI can warn before the expensive parse + in-memory
 * load that hangs/crashes the tab. Falls back to a scaled compressed-archive
 * estimate if the per-entry metadata isn't available. */
export async function inspectGtfsZip(file: File): Promise<{
  stopTimesBytes: number;
  shapesBytes: number;
  estimatedRows: number;
  isLarge: boolean;
}> {
  const zip = await JSZip.loadAsync(file);
  // JSZip records each entry's uncompressed size on the internal `_data`
  // record; it isn't part of the public type, hence the cast.
  const uncompressedSize = (name: string): number => {
    const entry = zip.file(name) ?? findNested(zip, name)[0] ?? null;
    const meta = entry as unknown as { _data?: { uncompressedSize?: number } } | null;
    return meta?._data?.uncompressedSize ?? 0;
  };
  const stopTimesBytes = uncompressedSize('stop_times.txt');
  const shapesBytes = uncompressedSize('shapes.txt');
  // If stop_times metadata is somehow missing, fall back to ~4× the compressed
  // archive size as a rough proxy for the heavy-table footprint.
  const heavyBytes = stopTimesBytes > 0 ? stopTimesBytes + shapesBytes : Math.round(file.size * 4);
  // GTFS stop_times rows average roughly 55 bytes uncompressed; good enough
  // to put an order-of-magnitude row count in front of the user.
  const estimatedRows = Math.round(stopTimesBytes / 55);
  return {
    stopTimesBytes,
    shapesBytes,
    estimatedRows,
    isLarge: heavyBytes > LARGE_FEED_BYTES,
  };
}

/** Coarse progress callback for the import. Phases are reported as they start
 * so the UI can show motion through a large feed instead of a frozen spinner.
 * `rows` is set during stop_times parsing — the long pole on big feeds. */
export type ImportProgress = (p: { phase: string; rows?: number }) => void;

export async function importGtfsZip(file: File, onProgress?: ImportProgress): Promise<{
  agencies: Agency[];
  calendars: Calendar[];
  calendarDates: CalendarDate[];
  routes: Route[];
  shapes: Shape[];
  stops: Stop[];
  trips: Trip[];
  stopTimes: StopTime[];
  feedInfo: FeedInfo | null;
  routeStops: RouteStop[];
  fareAttributes: FareAttribute[];
  fareRules: FareRule[];
  transfers: Transfer[];
  frequencies: Frequency[];
  levels: Level[];
  pathways: Pathway[];
  fareAreas: FareArea[];
  stopAreas: StopArea[];
  fareNetworks: FareNetwork[];
  routeNetworks: RouteNetwork[];
  timeframes: Timeframe[];
  riderCategories: RiderCategory[];
  fareMedia: FareMedia[];
  fareProducts: FareProduct[];
  fareLegRules: FareLegRule[];
  fareTransferRules: FareTransferRule[];
  flexZones: FlexZone[];
  translations: Translation[];
  passthroughFiles: PassthroughFile[];
  warnings: string[];
}> {
  const report: ImportProgress = onProgress ?? (() => {});
  report({ phase: 'Reading archive…' });
  const zip = await JSZip.loadAsync(file);

  // Detect if files are nested inside a subfolder
  const warnings: string[] = [];
  const hasRootAgency = !!zip.file('agency.txt');
  const hasRootRoutes = !!zip.file('routes.txt');
  let subfolder = '';
  if (!hasRootAgency && !hasRootRoutes) {
    const nestedAgency = findNested(zip, 'agency.txt');
    const nestedRoutes = findNested(zip, 'routes.txt');
    if (nestedAgency.length > 0 || nestedRoutes.length > 0) {
      const path = (nestedAgency[0] || nestedRoutes[0]).name;
      const folder = path.split('/').slice(0, -1).join('/');
      subfolder = folder;
      warnings.push(`Feed files are inside a subfolder "${folder}/" in the ZIP. GTFS files should be at the root of the archive. This has been handled automatically and will be corrected on export.`);
    }
  }

  const readNames = new Set<string>();
  const readFile = async (name: string): Promise<string | null> => {
    readNames.add(name);
    // Exact root name, then the detected feed subfolder, then any folder — but
    // always the WHOLE file name: a suffix match read route_networks.txt as
    // networks.txt and stop_areas.txt as areas.txt. macOS resource forks
    // (__MACOSX/) are never feed files.
    let entry = zip.file(name);
    if (!entry && subfolder) entry = zip.file(`${subfolder}/${name}`);
    if (!entry) entry = findNested(zip, name)[0] ?? null;
    if (!entry) return null;
    return await entry.async('string');
  };

  // Agency. `external_id` is a custom column (the agency's NTD ID, in the US) —
  // read per-row so each agency keeps its OWN value across a round-trip. It is a
  // STRING with significant leading zeros ("01234"): parseCSV runs with
  // dynamicTyping:false, so the value arrives as a string and must stay one —
  // never Number()-coerce it. Blank cells normalize to undefined so a feed whose
  // column is entirely empty doesn't re-export an empty column.
  const agencyText = await readFile('agency.txt');
  const agencies: Agency[] = agencyText
    ? parseCSV(agencyText, 'agency.txt', warnings, KNOWN_FIELDS['agency.txt']).map((row) => ({
        agency_id: row.agency_id || '',
        agency_name: row.agency_name || '',
        agency_url: row.agency_url || '',
        agency_timezone: row.agency_timezone || 'America/New_York',
        agency_lang: row.agency_lang,
        agency_phone: row.agency_phone,
        // Blank → undefined, so an all-empty column isn't re-exported (export
        // omits the column when no agency has a fare URL).
        agency_fare_url: String(row.agency_fare_url ?? '').trim() || undefined,
        agency_email: row.agency_email,
        external_id: String(row.external_id ?? '').trim() || undefined,
        ...extra('agency.txt', row),
      }))
    : [];

  // Calendar
  const calendarText = await readFile('calendar.txt');
  const calendars: Calendar[] = calendarText
    ? parseCSV(calendarText, 'calendar.txt', warnings, KNOWN_FIELDS['calendar.txt']).map((row) => ({
        service_id: String(row.service_id),
        monday: (num(row.monday) as 0 | 1),
        tuesday: (num(row.tuesday) as 0 | 1),
        wednesday: (num(row.wednesday) as 0 | 1),
        thursday: (num(row.thursday) as 0 | 1),
        friday: (num(row.friday) as 0 | 1),
        saturday: (num(row.saturday) as 0 | 1),
        sunday: (num(row.sunday) as 0 | 1),
        start_date: String(row.start_date),
        end_date: String(row.end_date),
        _description: describeService(num(row.monday), num(row.tuesday), num(row.wednesday), num(row.thursday), num(row.friday), num(row.saturday), num(row.sunday)),
        ...extra('calendar.txt', row),
      }))
    : [];

  // Calendar dates
  const calDatesText = await readFile('calendar_dates.txt');
  const calendarDates: CalendarDate[] = calDatesText
    ? parseCSV(calDatesText, 'calendar_dates.txt', warnings, KNOWN_FIELDS['calendar_dates.txt']).map((row) => ({
        service_id: String(row.service_id),
        date: String(row.date),
        exception_type: num(row.exception_type) as 1 | 2,
        ...extra('calendar_dates.txt', row),
      }))
    : [];

  // Routes
  const routesText = await readFile('routes.txt');
  const routes: Route[] = routesText
    ? parseCSV(routesText, 'routes.txt', warnings, KNOWN_FIELDS['routes.txt']).map((row) => ({
        route_id: String(row.route_id),
        agency_id: String(row.agency_id || agencies[0]?.agency_id || ''),
        route_short_name: row.route_short_name || '',
        route_long_name: row.route_long_name || '',
        route_desc: row.route_desc,
        route_type: num(row.route_type),
        route_url: row.route_url,
        route_color: (row.route_color || '888888').replace('#', ''),
        route_text_color: (row.route_text_color || 'FFFFFF').replace('#', ''),
        continuous_pickup: row.continuous_pickup !== undefined && row.continuous_pickup !== ''
          ? (num(row.continuous_pickup) as 0 | 1 | 2 | 3) : undefined,
        continuous_drop_off: row.continuous_drop_off !== undefined && row.continuous_drop_off !== ''
          ? (num(row.continuous_drop_off) as 0 | 1 | 2 | 3) : undefined,
        ...extra('routes.txt', row),
      }))
    : [];

  // Shapes
  const shapesText = await readFile('shapes.txt');
  const shapesMap = new Map<string, ShapePoint[]>();
  if (shapesText) {
    const rows = parseCSV(shapesText, 'shapes.txt', warnings, KNOWN_FIELDS['shapes.txt']);
    for (const row of rows) {
      const id = String(row.shape_id);
      if (!shapesMap.has(id)) shapesMap.set(id, []);
      shapesMap.get(id)!.push({
        shape_pt_lat: num(row.shape_pt_lat),
        shape_pt_lon: num(row.shape_pt_lon),
        shape_pt_sequence: num(row.shape_pt_sequence),
        shape_dist_traveled: num(row.shape_dist_traveled),
      });
    }
  }
  // If the source feed omitted shape_dist_traveled (or provided all zeros),
  // compute it from the geometry on import. Otherwise an export of the same
  // feed emits 2013x `equal_shape_distance_diff_coordinates` validator errors
  // because consecutive points share a zero cumulative distance.
  const shapes: Shape[] = Array.from(shapesMap.entries()).map(([id, rawPoints]) => {
    const points = rawPoints.sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
    const hasRealDistances = points.some((p) => p.shape_dist_traveled !== 0);
    return {
      shape_id: id,
      points: hasRealDistances ? points : fillShapeDistances(points),
    };
  });

  // Stops
  report({ phase: 'Parsing stops…' });
  const stopsText = await readFile('stops.txt');
  const stops: Stop[] = stopsText
    ? parseCSV(stopsText, 'stops.txt', warnings, KNOWN_FIELDS['stops.txt']).map((row) => ({
        stop_id: String(row.stop_id),
        stop_code: row.stop_code || undefined,
        stop_name: row.stop_name || '',
        stop_desc: row.stop_desc || undefined,
        // A blank coordinate (legal for generic nodes and boarding areas,
        // location_type 3/4) is held as 0 so every map/geometry consumer keeps
        // a finite number; the exporter writes 0,0 on those types back as
        // blank cells and the validator doesn't require them.
        stop_lat: num(row.stop_lat),
        stop_lon: num(row.stop_lon),
        zone_id: row.zone_id || undefined,
        stop_url: row.stop_url || undefined,
        location_type: num(row.location_type),
        parent_station: row.parent_station || undefined,
        stop_timezone: row.stop_timezone || undefined,
        wheelchair_boarding: num(row.wheelchair_boarding),
        level_id: row.level_id || undefined,
        platform_code: row.platform_code || undefined,
        ...extra('stops.txt', row),
      }))
    : [];

  // Trips
  report({ phase: 'Parsing trips…' });
  const tripsText = await readFile('trips.txt');
  const tripRows = tripsText ? parseCSV(tripsText, 'trips.txt', warnings, KNOWN_FIELDS['trips.txt']) : [];
  const trips: Trip[] = tripRows.map((row) => ({
    trip_id: String(row.trip_id),
    route_id: String(row.route_id),
    service_id: String(row.service_id),
    trip_headsign: row.trip_headsign || undefined,
    trip_short_name: row.trip_short_name || undefined,
    direction_id: (num(row.direction_id) as 0 | 1),
    block_id: row.block_id ? String(row.block_id) : undefined,
    shape_id: row.shape_id ? String(row.shape_id) : undefined,
    wheelchair_accessible: row.wheelchair_accessible !== undefined ? num(row.wheelchair_accessible) : undefined,
    ...extra('trips.txt', row),
  }));

  // GTFS-Flex puts safe_duration_factor / safe_duration_offset on trips.txt.
  // Keep only the trips that carry them; the flex zones read them back below.
  const tripSafeDuration = new Map<string, { factor?: number; offset?: number }>();
  for (const row of tripRows) {
    const hasFactor = row.safe_duration_factor !== undefined && row.safe_duration_factor !== '';
    const hasOffset = row.safe_duration_offset !== undefined && row.safe_duration_offset !== '';
    if (!hasFactor && !hasOffset) continue;
    tripSafeDuration.set(String(row.trip_id), {
      factor: hasFactor ? num(row.safe_duration_factor) : undefined,
      offset: hasOffset ? num(row.safe_duration_offset) : undefined,
    });
  }

  // Stop times. A flex stop_time has a location_id (polygon) or
  // location_group_id (stop group) instead of stop_id; we split those out
  // so they can feed back into FlexZone metadata (and don't pollute the
  // fixed-route stop_times table).
  report({ phase: 'Parsing stop times…' });
  const stopTimesText = await readFile('stop_times.txt');
  const stopTimesAll = stopTimesText ? parseCSV(stopTimesText, 'stop_times.txt', warnings, KNOWN_FIELDS['stop_times.txt']) : [];
  const flexStopTimeRows: CsvRow[] = [];
  const stopTimes: StopTime[] = [];
  for (let i = 0; i < stopTimesAll.length; i++) {
    const row = stopTimesAll[i];
    // Report every 250k rows so the UI advances on a multi-million-row feed.
    if (i > 0 && i % 250_000 === 0) report({ phase: 'Parsing stop times…', rows: i });
    const isFlex = (row.location_id && !row.stop_id) ||
                   (row.location_group_id && !row.stop_id);
    if (isFlex) {
      flexStopTimeRows.push(row);
      continue;
    }
    stopTimes.push({
      trip_id: String(row.trip_id),
      arrival_time: row.arrival_time || '',
      departure_time: row.departure_time || '',
      stop_id: String(row.stop_id),
      stop_sequence: num(row.stop_sequence),
      stop_headsign: row.stop_headsign || undefined,
      pickup_type: row.pickup_type !== undefined ? num(row.pickup_type) : undefined,
      drop_off_type: row.drop_off_type !== undefined ? num(row.drop_off_type) : undefined,
      shape_dist_traveled: row.shape_dist_traveled ? num(row.shape_dist_traveled) : undefined,
      // Blank = "times are exact" by default per spec; keep it blank rather than
      // coercing to 0 (approximate) and re-exporting 0 on every row.
      timepoint: row.timepoint !== undefined && row.timepoint !== '' ? (num(row.timepoint) as 0 | 1) : undefined,
      continuous_pickup: row.continuous_pickup !== undefined && row.continuous_pickup !== ''
        ? (num(row.continuous_pickup) as 0 | 1 | 2 | 3) : undefined,
      continuous_drop_off: row.continuous_drop_off !== undefined && row.continuous_drop_off !== ''
        ? (num(row.continuous_drop_off) as 0 | 1 | 2 | 3) : undefined,
      ...extra('stop_times.txt', row),
    });
  }
  const flexTripIds = new Set<string>(flexStopTimeRows.map((r) => String(r.trip_id)));

  // Feed info
  const feedInfoText = await readFile('feed_info.txt');
  let feedInfo: FeedInfo | null = null;
  if (feedInfoText) {
    const rows = parseCSV(feedInfoText, 'feed_info.txt', warnings, KNOWN_FIELDS['feed_info.txt']);
    if (rows[0]) {
      const r = rows[0];
      feedInfo = {
        feed_publisher_name: r.feed_publisher_name || '',
        feed_publisher_url: r.feed_publisher_url || '',
        feed_lang: r.feed_lang || 'en-US',
        default_lang: r.default_lang,
        feed_start_date: r.feed_start_date,
        feed_end_date: r.feed_end_date,
        feed_version: r.feed_version,
        feed_contact_email: r.feed_contact_email,
        feed_contact_url: r.feed_contact_url,
      };
    }
  }

  // Fare attributes
  const fareAttrText = await readFile('fare_attributes.txt');
  const fareAttributes: FareAttribute[] = fareAttrText
    ? parseCSV(fareAttrText, 'fare_attributes.txt', warnings, KNOWN_FIELDS['fare_attributes.txt']).map((row) => ({
        fare_id: String(row.fare_id),
        price: String(row.price),
        currency_type: String(row.currency_type || 'USD'),
        payment_method: num(row.payment_method) as 0 | 1,
        transfers: row.transfers === '' || row.transfers === undefined ? '' : (num(row.transfers) as 0 | 1 | 2),
        transfer_duration: row.transfer_duration ? num(row.transfer_duration) : undefined,
        agency_id: row.agency_id || undefined,
      }))
    : [];

  // Fare rules
  const fareRulesText = await readFile('fare_rules.txt');
  const fareRules: FareRule[] = fareRulesText
    ? parseCSV(fareRulesText, 'fare_rules.txt', warnings, KNOWN_FIELDS['fare_rules.txt']).map((row) => ({
        fare_id: String(row.fare_id),
        route_id: row.route_id || undefined,
        origin_id: row.origin_id || undefined,
        destination_id: row.destination_id || undefined,
        contains_id: row.contains_id || undefined,
      }))
    : [];

  // Transfers
  const transfersText = await readFile('transfers.txt');
  const transfers: Transfer[] = transfersText
    ? parseCSV(transfersText, 'transfers.txt', warnings, KNOWN_FIELDS['transfers.txt'])
        // Stop-keyed rows need both stop ids; in-seat transfers (types 4/5)
        // are keyed by trip ids instead and may leave the stops blank.
        .filter((row) => {
          const type = num(row.transfer_type);
          return type === 4 || type === 5
            ? !!(row.from_trip_id && row.to_trip_id)
            : !!(row.from_stop_id && row.to_stop_id);
        })
        .map((row) => {
          const t: Transfer = {
            from_stop_id: row.from_stop_id ? String(row.from_stop_id) : '',
            to_stop_id: row.to_stop_id ? String(row.to_stop_id) : '',
            transfer_type: (num(row.transfer_type) as Transfer['transfer_type']),
            min_transfer_time: row.min_transfer_time !== undefined && row.min_transfer_time !== ''
              ? num(row.min_transfer_time) : undefined,
          };
          if (row.from_route_id) t.from_route_id = String(row.from_route_id);
          if (row.to_route_id) t.to_route_id = String(row.to_route_id);
          if (row.from_trip_id) t.from_trip_id = String(row.from_trip_id);
          if (row.to_trip_id) t.to_trip_id = String(row.to_trip_id);
          return t;
        })
    : [];

  // Frequencies — headway-based service per trip. Times may exceed 24:00:00.
  const frequenciesText = await readFile('frequencies.txt');
  const frequencies: Frequency[] = frequenciesText
    ? parseCSV(frequenciesText, 'frequencies.txt', warnings, KNOWN_FIELDS['frequencies.txt'])
        .filter((row) => row.trip_id && row.start_time && row.end_time)
        .map((row) => ({
          trip_id: String(row.trip_id),
          start_time: String(row.start_time),
          end_time: String(row.end_time),
          headway_secs: num(row.headway_secs),
          exact_times: row.exact_times !== undefined && row.exact_times !== ''
            ? (num(row.exact_times) as 0 | 1) : undefined,
        }))
    : [];

  // Levels — station floors referenced by stops.level_id and pathways.
  const levelsText = await readFile('levels.txt');
  const levels: Level[] = levelsText
    ? parseCSV(levelsText, 'levels.txt', warnings, KNOWN_FIELDS['levels.txt'])
        .filter((row) => row.level_id)
        .map((row) => ({
          level_id: String(row.level_id),
          level_index: num(row.level_index),
          level_name: row.level_name || undefined,
        }))
    : [];

  // Pathways — directed in-station connections. Every optional column is typed
  // so an imported feed round-trips without dropping data.
  const pathwaysText = await readFile('pathways.txt');
  const pathways: Pathway[] = pathwaysText
    ? parseCSV(pathwaysText, 'pathways.txt', warnings, KNOWN_FIELDS['pathways.txt'])
        .filter((row) => row.pathway_id && row.from_stop_id && row.to_stop_id)
        .map((row) => ({
          pathway_id: String(row.pathway_id),
          from_stop_id: String(row.from_stop_id),
          to_stop_id: String(row.to_stop_id),
          pathway_mode: (num(row.pathway_mode) as Pathway['pathway_mode']),
          is_bidirectional: (num(row.is_bidirectional) as 0 | 1),
          length: row.length !== undefined && row.length !== '' ? num(row.length) : undefined,
          traversal_time: row.traversal_time !== undefined && row.traversal_time !== '' ? num(row.traversal_time) : undefined,
          stair_count: row.stair_count !== undefined && row.stair_count !== '' ? num(row.stair_count) : undefined,
          max_slope: row.max_slope !== undefined && row.max_slope !== '' ? num(row.max_slope) : undefined,
          min_width: row.min_width !== undefined && row.min_width !== '' ? num(row.min_width) : undefined,
          signposted_as: row.signposted_as || undefined,
          reversed_signposted_as: row.reversed_signposted_as || undefined,
        }))
    : [];

  // GTFS-Fares v2 (round-trip only — no editor UI in Phase 1).
  // Each file is optional. We preserve the rows as-is so a v2-aware consumer
  // sees exactly what the publisher uploaded.
  const fareAreas: FareArea[] = await readFile('areas.txt').then((t) =>
    t
      ? parseCSV(t, 'areas.txt', warnings, KNOWN_FIELDS['areas.txt'])
          .filter((r) => r.area_id)
          .map((r) => ({ area_id: String(r.area_id), area_name: r.area_name || undefined }))
      : []
  );
  const stopAreas: StopArea[] = await readFile('stop_areas.txt').then((t) =>
    t
      ? parseCSV(t, 'stop_areas.txt', warnings, KNOWN_FIELDS['stop_areas.txt'])
          .filter((r) => r.area_id && r.stop_id)
          .map((r) => ({ area_id: String(r.area_id), stop_id: String(r.stop_id) }))
      : []
  );
  const fareNetworks: FareNetwork[] = await readFile('networks.txt').then((t) =>
    t
      ? parseCSV(t, 'networks.txt', warnings, KNOWN_FIELDS['networks.txt'])
          .filter((r) => r.network_id)
          .map((r) => ({ network_id: String(r.network_id), network_name: r.network_name || undefined }))
      : []
  );
  const routeNetworks: RouteNetwork[] = await readFile('route_networks.txt').then((t) =>
    t
      ? parseCSV(t, 'route_networks.txt', warnings, KNOWN_FIELDS['route_networks.txt'])
          .filter((r) => r.network_id && r.route_id)
          .map((r) => ({ network_id: String(r.network_id), route_id: String(r.route_id) }))
      : []
  );
  const timeframes: Timeframe[] = await readFile('timeframes.txt').then((t) =>
    t
      ? parseCSV(t, 'timeframes.txt', warnings, KNOWN_FIELDS['timeframes.txt'])
          .filter((r) => r.timeframe_group_id && r.service_id)
          .map((r) => ({
            timeframe_group_id: String(r.timeframe_group_id),
            start_time: r.start_time || undefined,
            end_time: r.end_time || undefined,
            service_id: String(r.service_id),
          }))
      : []
  );
  const riderCategories: RiderCategory[] = await readFile('rider_categories.txt').then((t) =>
    t
      ? parseCSV(t, 'rider_categories.txt', warnings, KNOWN_FIELDS['rider_categories.txt'])
          .filter((r) => r.rider_category_id && r.rider_category_name)
          .map((r) => ({
            rider_category_id: String(r.rider_category_id),
            rider_category_name: String(r.rider_category_name),
            is_default_fare_category: r.is_default_fare_category !== undefined && r.is_default_fare_category !== ''
              ? (num(r.is_default_fare_category) as 0 | 1)
              : undefined,
            eligibility_url: r.eligibility_url || undefined,
          }))
      : []
  );
  const fareMedia: FareMedia[] = await readFile('fare_media.txt').then((t) =>
    t
      ? parseCSV(t, 'fare_media.txt', warnings, KNOWN_FIELDS['fare_media.txt'])
          .filter((r) => r.fare_media_id)
          .map((r) => ({
            fare_media_id: String(r.fare_media_id),
            fare_media_name: r.fare_media_name || undefined,
            fare_media_type: (num(r.fare_media_type) as 0 | 1 | 2 | 3 | 4),
          }))
      : []
  );
  const fareProducts: FareProduct[] = await readFile('fare_products.txt').then((t) =>
    t
      ? parseCSV(t, 'fare_products.txt', warnings, KNOWN_FIELDS['fare_products.txt'])
          .filter((r) => r.fare_product_id)
          .map((r) => ({
            fare_product_id: String(r.fare_product_id),
            fare_product_name: r.fare_product_name || undefined,
            rider_category_id: r.rider_category_id || undefined,
            fare_media_id: r.fare_media_id || undefined,
            amount: String(r.amount ?? ''),
            currency: String(r.currency || 'USD'),
          }))
      : []
  );
  const fareLegRules: FareLegRule[] = await readFile('fare_leg_rules.txt').then((t) =>
    t
      ? parseCSV(t, 'fare_leg_rules.txt', warnings, KNOWN_FIELDS['fare_leg_rules.txt'])
          .filter((r) => r.fare_product_id)
          .map((r) => ({
            leg_group_id: r.leg_group_id || undefined,
            network_id: r.network_id || undefined,
            from_area_id: r.from_area_id || undefined,
            to_area_id: r.to_area_id || undefined,
            from_timeframe_group_id: r.from_timeframe_group_id || undefined,
            to_timeframe_group_id: r.to_timeframe_group_id || undefined,
            fare_product_id: String(r.fare_product_id),
            rule_priority: r.rule_priority !== undefined && r.rule_priority !== ''
              ? num(r.rule_priority)
              : undefined,
          }))
      : []
  );
  const fareTransferRules: FareTransferRule[] = await readFile('fare_transfer_rules.txt').then((t) =>
    t
      ? parseCSV(t, 'fare_transfer_rules.txt', warnings, KNOWN_FIELDS['fare_transfer_rules.txt'])
          .filter((r) => r.fare_transfer_type !== undefined && r.fare_transfer_type !== '')
          .map((r) => ({
            from_leg_group_id: r.from_leg_group_id || undefined,
            to_leg_group_id: r.to_leg_group_id || undefined,
            transfer_count: r.transfer_count !== undefined && r.transfer_count !== ''
              ? num(r.transfer_count)
              : undefined,
            duration_limit: r.duration_limit !== undefined && r.duration_limit !== ''
              ? num(r.duration_limit)
              : undefined,
            duration_limit_type: r.duration_limit_type !== undefined && r.duration_limit_type !== ''
              ? (num(r.duration_limit_type) as 0 | 1 | 2 | 3)
              : undefined,
            fare_transfer_type: (num(r.fare_transfer_type) as 0 | 1 | 2),
            fare_product_id: r.fare_product_id || undefined,
          }))
      : []
  );

  // Build routeStops from stop_times: for each route, find unique stops in order
  const routeStops: RouteStop[] = [];
  const routeStopSet = new Set<string>();
  const stopTimesByTripId = new Map<string, StopTime[]>();
  for (const st of stopTimes) {
    const arr = stopTimesByTripId.get(st.trip_id);
    if (arr) arr.push(st); else stopTimesByTripId.set(st.trip_id, [st]);
  }
  const tripsByRoute = new Map<string, Trip[]>();
  for (const t of trips) {
    const arr = tripsByRoute.get(t.route_id);
    if (arr) arr.push(t); else tripsByRoute.set(t.route_id, [t]);
  }
  for (const route of routes) {
    const routeTrips = tripsByRoute.get(route.route_id) ?? [];
    for (const dir of [0, 1] as const) {
      const dirTrips = routeTrips.filter((t) => t.direction_id === dir);
      if (dirTrips.length === 0) continue;
      // One pattern per (route, direction, shape): the editor keys a route's
      // stops per shape, so a branch or short-turn on its own shape needs its
      // own route_stops (a single pattern per direction left the other shapes'
      // timetables empty).
      // Within each shape, the first trip's stop_times give the canonical
      // order. One route_stop per stop_time of that trip — including a stop the
      // trip visits more than once (a loop returning to its start). The dedup
      // key includes stop_sequence so a repeated stop_id at distinct sequences
      // is preserved as two route_stops, not collapsed into one.
      // NOTE: only the canonical trip contributes here. Trips on the same
      // pattern that serve MORE stops are covered by the backfill below —
      // without it their extra stop_times get no route_stop, and so no
      // timetable column (see backfillMissingRouteStops).
      const firstTripByShape = new Map<string, Trip>();
      for (const t of dirTrips) {
        const k = t.shape_id ?? '';
        if (!firstTripByShape.has(k)) firstTripByShape.set(k, t);
      }
      // Shapeless trips alongside shaped ones don't get a pattern of their own
      // (the backfill extends the direction's pattern for them, as before).
      if (firstTripByShape.size > 1) firstTripByShape.delete('');
      for (const [shapeKey, firstTrip] of firstTripByShape) {
        const tripStopTimes = [...(stopTimesByTripId.get(firstTrip.trip_id) ?? [])]
          .sort((a, b) => a.stop_sequence - b.stop_sequence);
        for (const st of tripStopTimes) {
          const key = `${route.route_id}-${st.stop_id}-${dir}-${st.stop_sequence}-${shapeKey}`;
          if (!routeStopSet.has(key)) {
            routeStopSet.add(key);
            routeStops.push({
              route_id: route.route_id,
              stop_id: st.stop_id,
              direction_id: dir,
              stop_sequence: st.stop_sequence,
              _snapped: true,
              shape_id: firstTrip.shape_id,
            });
          }
        }
      }
    }
  }

  // GTFS numbers each trip's stops on its own, but the editor uses
  // stop_sequence as the column id shared by every trip on a pattern. Line each
  // trip's rows up under their own stop's column (a short-turn numbered from 0
  // otherwise sits under the long trip's first columns), adding a column, in
  // place, for a stop the canonical trip doesn't serve.
  const aligned = alignStopTimesToPatterns(routeStops, trips, stopTimes);
  // Then cover anything alignment can't place (a shapeless trip beside shaped
  // patterns): every stored row needs a column, or it can't be seen or edited
  // and a pattern re-time silently desynchronizes it.
  const coveredRouteStops = backfillMissingRouteStops(aligned.routeStops, trips, aligned.stopTimes);

  // directions.txt (non-standard but widely supported)
  const directionsText = await readFile('directions.txt');
  if (directionsText) {
    const dirRows = parseCSV(directionsText, 'directions.txt', warnings, KNOWN_FIELDS['directions.txt']);
    for (const row of dirRows) {
      const route = routes.find((r) => r.route_id === String(row.route_id));
      if (!route) continue;
      const dir = num(row.direction_id);
      if (dir === 0) route._direction_0_name = row.direction || undefined;
      else if (dir === 1) route._direction_1_name = row.direction || undefined;
    }
  } else {
    // Fallback: populate direction names from trip_headsign values. Prefer the
    // route's fixed trips: a flex trip on a mixed route is stripped below and
    // regenerated from its zone, and the export fills blank fixed-trip
    // headsigns from these names, so a flex headsign here would be stamped onto
    // the fixed trips. A flex-only route still takes its flex trip's headsign.
    for (const route of routes) {
      const allRouteTrips = trips.filter((t) => t.route_id === route.route_id);
      const fixedRouteTrips = allRouteTrips.filter((t) => !flexTripIds.has(t.trip_id));
      const routeTrips = fixedRouteTrips.length > 0 ? fixedRouteTrips : allRouteTrips;
      const dir0Trip = routeTrips.find((t) => t.direction_id === 0 && t.trip_headsign);
      const dir1Trip = routeTrips.find((t) => t.direction_id === 1 && t.trip_headsign);
      if (dir0Trip?.trip_headsign) route._direction_0_name = dir0Trip.trip_headsign;
      if (dir1Trip?.trip_headsign) route._direction_1_name = dir1Trip.trip_headsign;
    }
  }

  // ─── GTFS-Flex: locations.geojson + booking_rules.txt ────────────────────

  /**
   * Extract a flex location_id from a GeoJSON feature. The spec puts it in the
   * top-level `id` field (which is what we now export); feeds we exported
   * earlier carried it in `properties.stop_id`, so both are accepted.
   */
  const locationIdOf = (f: GeoJSON.Feature): string => {
    const p = (f.properties || {}) as Record<string, unknown>;
    return String(f.id ?? p.id ?? p.stop_id ?? '');
  };

  /**
   * Feeds we exported before the one-zone-one-location fix wrote each polygon of
   * a zone as its own feature — ids `${zoneId}-0`, `${zoneId}-1`, … carried in
   * `properties.stop_id`, never at the top level. Only features with exactly
   * that legacy shape (and a `-0` sibling) get the trailing `-N` stripped so
   * their polygons regroup into one zone. Everything else — our current export
   * and third-party flex feeds, which both carry a top-level `id` — maps 1:1, so
   * a zone whose own id ends in `-1` survives a round-trip unmangled.
   */
  const isLegacyFeatureId = (f: GeoJSON.Feature): boolean => {
    const p = (f.properties || {}) as Record<string, unknown>;
    return f.id == null && p.id == null && p.stop_id != null;
  };
  const zoneIdFromLocationId = (f: GeoJSON.Feature, loc: string, allIds: Set<string>): string => {
    if (!isLegacyFeatureId(f)) return loc;
    const base = loc.replace(/-\d+$/, '');
    return base !== loc && allIds.has(`${base}-0`) ? base : loc;
  };

  // booking_rules.txt → id → BookingRule
  const bookingRulesText = await readFile('booking_rules.txt');
  const bookingRuleMap = new Map<string, BookingRule>();
  if (bookingRulesText) {
    for (const row of parseCSV(bookingRulesText, 'booking_rules.txt', warnings, KNOWN_FIELDS['booking_rules.txt'])) {
      const id = String(row.booking_rule_id || '');
      if (!id) continue;
      bookingRuleMap.set(id, {
        // booking_rules.txt has no name column, so the id doubles as the
        // library label until the user renames it.
        id,
        name: id,
        bookingType: (num(row.booking_type) as 0 | 1 | 2),
        priorNoticeDurationMin: row.prior_notice_duration_min ? num(row.prior_notice_duration_min) : undefined,
        priorNoticeDurationMax: row.prior_notice_duration_max ? num(row.prior_notice_duration_max) : undefined,
        priorNoticeLastDay: row.prior_notice_last_day ? num(row.prior_notice_last_day) : undefined,
        priorNoticeLastTime: row.prior_notice_last_time || undefined,
        priorNoticeStartDay: row.prior_notice_start_day ? num(row.prior_notice_start_day) : undefined,
        priorNoticeStartTime: row.prior_notice_start_time || undefined,
        priorNoticeServiceId: row.prior_notice_service_id || undefined,
        message: row.message || undefined,
        pickupMessage: row.pickup_message || undefined,
        dropOffMessage: row.drop_off_message || undefined,
        phoneNumber: row.phone_number || undefined,
        infoUrl: row.info_url || undefined,
        bookingUrl: row.booking_url || undefined,
      });
    }
  }

  /**
   * Five zones run off one call centre → ONE booking rule in the library, not
   * five. Feeds we exported before the library existed wrote a separate but
   * identical row per zone (`${zoneId}-booking`), and third-party feeds do the
   * same, so rules with identical content collapse onto the first id they
   * appeared under. Every zone that referenced any of them resolves to that one
   * rule, and the next export writes a single row for all of them. Rules that
   * differ anywhere — even just the phone number — stay separate.
   */
  const bookingFingerprint = (r: BookingRule) => JSON.stringify([
    r.bookingType, r.priorNoticeDurationMin, r.priorNoticeDurationMax,
    r.priorNoticeLastDay, r.priorNoticeLastTime, r.priorNoticeStartDay,
    r.priorNoticeStartTime, r.priorNoticeServiceId, r.message, r.pickupMessage,
    r.dropOffMessage, r.phoneNumber, r.infoUrl, r.bookingUrl,
  ]);
  const canonicalBookingRule = new Map<string, BookingRule>();
  const bookingRuleByFingerprint = new Map<string, BookingRule>();
  for (const [id, rule] of bookingRuleMap) {
    const existing = bookingRuleByFingerprint.get(bookingFingerprint(rule));
    if (existing) {
      canonicalBookingRule.set(id, existing);
      continue;
    }
    bookingRuleByFingerprint.set(bookingFingerprint(rule), rule);
    canonicalBookingRule.set(id, rule);
  }
  /** The library rule a zone's pickup/drop_off_booking_rule_id resolves to. */
  const resolveBookingRule = (id: unknown): BookingRule | undefined => {
    const rule = id ? canonicalBookingRule.get(String(id)) : undefined;
    return rule ? { ...rule } : undefined;
  };

  // location_groups.txt + location_group_stops.txt → group flex zones.
  // Each group becomes a FlexZone with stopIds (no polygon geometry).
  const locationGroupsText = await readFile('location_groups.txt');
  const locationGroupStopsText = await readFile('location_group_stops.txt');
  const groupNameById = new Map<string, string>();
  const groupStopsById = new Map<string, string[]>();
  if (locationGroupsText) {
    for (const row of parseCSV(locationGroupsText, 'location_groups.txt', warnings, KNOWN_FIELDS['location_groups.txt'])) {
      const id = String(row.location_group_id || '');
      if (!id) continue;
      groupNameById.set(id, row.location_group_name || id);
    }
  }
  if (locationGroupStopsText) {
    for (const row of parseCSV(locationGroupStopsText, 'location_group_stops.txt', warnings, KNOWN_FIELDS['location_group_stops.txt'])) {
      const id = String(row.location_group_id || '');
      const sid = String(row.stop_id || '');
      if (!id || !sid) continue;
      const list = groupStopsById.get(id) || [];
      list.push(sid);
      groupStopsById.set(id, list);
    }
  }

  // locations.geojson → FlexZone[]
  const locationsText = await readFile('locations.geojson');
  const flexZones: FlexZone[] = [];

  const numOrU = (v: unknown) => (v === '' || v == null ? undefined : Number(v));

  /** stop_times pickup_type / drop_off_type on a flex row, when the feed sets one. */
  const flexTypeOrU = (v: unknown): 0 | 1 | 2 | 3 | undefined => {
    const n = numOrU(v);
    return n === 0 || n === 1 || n === 2 || n === 3 ? n : undefined;
  };

  /**
   * Travel within a single location or location group takes TWO stop_times
   * records on the same trip (same id, stop_sequence 1 and 2), so collapse a
   * zone's rows to one per trip before reading windows off them — otherwise the
   * second record would look like an extra service window.
   */
  const oneRowPerTrip = (rows: CsvRow[]): CsvRow[] => {
    const seen = new Set<string>();
    return rows.filter((r) => {
      const tid = String(r.trip_id || '');
      if (seen.has(tid)) return false;
      seen.add(tid);
      return true;
    });
  };

  /**
   * safe_duration_factor / safe_duration_offset are trips.txt fields. Feeds we
   * exported earlier wrote them on the flex stop_times row instead, so fall back
   * to that rather than silently dropping a user's values.
   */
  const safeDurationOf = (flexRow: CsvRow | undefined) => {
    const fromTrip = flexRow ? tripSafeDuration.get(String(flexRow.trip_id || '')) : undefined;
    return {
      factor: fromTrip?.factor ?? numOrU(flexRow?.safe_duration_factor),
      offset: fromTrip?.offset ?? numOrU(flexRow?.safe_duration_offset),
    };
  };

  // Track the set of trip_ids each emitted group zone references, so a
  // polygon zone whose flex stop_times row shares the same trip can be merged
  // into it (= a "mixed" polygon + group zone). Our exporter puts both rows on
  // the same trip; third-party mixed feeds do the same per the spec (one trip,
  // two stop_times rows: one location_id, one location_group_id).
  const groupZoneByTrip = new Map<string, FlexZone>();
  const groupZoneById = new Map<string, FlexZone>();

  // ── Group-based zones ─────────────────────────────────────────────
  for (const [groupId, stopIds] of groupStopsById) {
    const groupName = groupNameById.get(groupId) || groupId;
    const myGroupRows = flexStopTimeRows.filter(
      (r) => String(r.location_group_id) === groupId,
    );
    const flexRow = myGroupRows[0];
    const bookingRule = resolveBookingRule(
      flexRow?.pickup_booking_rule_id || flexRow?.drop_off_booking_rule_id,
    );
    const pickupStart = flexRow?.start_pickup_drop_off_window;
    const pickupEnd = flexRow?.end_pickup_drop_off_window;

    let routeId: string | undefined;
    let serviceId: string | undefined;
    if (flexRow) {
      const trip = trips.find((t) => t.trip_id === String(flexRow.trip_id));
      if (trip) {
        routeId = trip.route_id;
        serviceId = trip.service_id;
      }
    }

    const safeDuration = safeDurationOf(flexRow);
    const zone: FlexZone = {
      // Mirror our own export's naming so a round-trip is stable.
      id: groupId.replace(/-group$/, ''),
      name: groupName,
      bufferMiles: 0,
      geojson: { type: 'FeatureCollection', features: [] },
      stopIds,
      bookingRule,
      pickupWindowStart: pickupStart || undefined,
      pickupWindowEnd: pickupEnd || undefined,
      pickupType: flexTypeOrU(flexRow?.pickup_type),
      dropOffType: flexTypeOrU(flexRow?.drop_off_type),
      serviceId,
      routeId,
      meanDurationFactor: numOrU(flexRow?.mean_duration_factor),
      meanDurationOffset: numOrU(flexRow?.mean_duration_offset),
      safeDurationFactor: safeDuration.factor,
      safeDurationOffset: safeDuration.offset,
    };
    flexZones.push(zone);
    groupZoneById.set(zone.id, zone);
    for (const r of myGroupRows) {
      const tid = String(r.trip_id || '');
      if (tid) groupZoneByTrip.set(tid, zone);
    }
  }
  if (locationsText) {
    try {
      const geo = JSON.parse(locationsText) as GeoJSON.FeatureCollection;
      // Group features by zone id (1:1 today; legacy exports split a zone's
      // polygons across `${zoneId}-N` features that regroup into one zone).
      const geoFeatures = (geo.features || []).filter((f) => locationIdOf(f));
      const allLocIds = new Set(geoFeatures.map((f) => locationIdOf(f)));
      const byZone = new Map<string, GeoJSON.Feature[]>();
      for (const f of geoFeatures) {
        const zoneId = zoneIdFromLocationId(f, locationIdOf(f), allLocIds);
        const list = byZone.get(zoneId) || [];
        list.push(f);
        byZone.set(zoneId, list);
      }
      // Build one FlexZone per group.
      for (const [zoneId, features] of byZone) {
        const first = features[0];
        const props = (first.properties || {}) as Record<string, unknown>;

        // Collect this zone's location_ids and all flex stop_times rows
        // that reference any of them. The first row sets the primary
        // window; subsequent rows become additionalWindows entries so a
        // zone with morning + evening shuttles round-trips faithfully.
        const myLocIds = new Set(features.map((f) => locationIdOf(f)));
        const myFlexRows = oneRowPerTrip(
          flexStopTimeRows.filter((r) => myLocIds.has(String(r.location_id))),
        );
        const flexRow = myFlexRows[0];
        const extraRows = myFlexRows.slice(1);

        const bookingRule = resolveBookingRule(
          flexRow?.pickup_booking_rule_id ||
          flexRow?.drop_off_booking_rule_id ||
          props.pickup_booking_rule_id ||
          props.drop_off_booking_rule_id,
        );

        const pickupStart = flexRow?.start_pickup_drop_off_window || props.start_pickup_drop_off_window;
        const pickupEnd = flexRow?.end_pickup_drop_off_window || props.end_pickup_drop_off_window;

        // Figure out this zone's trip and route (via stop_times.trip_id →
        // trips.route_id) and its service_id — so re-export preserves the
        // same route association and service pattern.
        let routeId: string | undefined;
        let serviceId: string | undefined;
        if (flexRow) {
          const trip = trips.find((t) => t.trip_id === String(flexRow.trip_id));
          if (trip) {
            routeId = trip.route_id;
            serviceId = trip.service_id;
          }
        }

        const additionalWindows = extraRows.map((r) => {
          const t = trips.find((t) => t.trip_id === String(r.trip_id));
          return {
            serviceId: t?.service_id || serviceId || '',
            pickupWindowStart: String(r.start_pickup_drop_off_window || ''),
            pickupWindowEnd: String(r.end_pickup_drop_off_window || ''),
          };
        }).filter((w) => w.pickupWindowStart && w.pickupWindowEnd && w.serviceId);

        // ── Mixed-zone merge ────────────────────────────────────────────
        // If these polygons belong to a flex trip that already produced a
        // group zone (or share its zone id), this is a single mixed zone:
        // fold the polygon geometry into the existing group zone rather than
        // creating a duplicate. The group zone keeps its stopIds; we add the
        // polygon features (and the polygon side's richer window data).
        const myTripIds = new Set(myFlexRows.map((r) => String(r.trip_id || '')));
        let mergeTarget: FlexZone | undefined = groupZoneById.get(zoneId);
        if (!mergeTarget) {
          for (const tid of myTripIds) {
            const z = groupZoneByTrip.get(tid);
            if (z) { mergeTarget = z; break; }
          }
        }
        if (mergeTarget) {
          mergeTarget.geojson = {
            type: 'FeatureCollection',
            features: [...(mergeTarget.geojson.features || []), ...features],
          };
          // Prefer concrete polygon-side window/route/service data when the
          // group side left them blank (e.g. third-party feed where the group
          // row omits the window but the polygon row carries it).
          mergeTarget.pickupWindowStart ||= pickupStart ? String(pickupStart) : undefined;
          mergeTarget.pickupWindowEnd ||= pickupEnd ? String(pickupEnd) : undefined;
          mergeTarget.serviceId ||= serviceId;
          mergeTarget.routeId ||= routeId;
          mergeTarget.bookingRule ||= bookingRule;
          mergeTarget.pickupType ??= flexTypeOrU(flexRow?.pickup_type);
          mergeTarget.dropOffType ??= flexTypeOrU(flexRow?.drop_off_type);
          mergeTarget.meanDurationFactor ??= numOrU(flexRow?.mean_duration_factor);
          mergeTarget.meanDurationOffset ??= numOrU(flexRow?.mean_duration_offset);
          mergeTarget.safeDurationFactor ??= safeDurationOf(flexRow).factor;
          mergeTarget.safeDurationOffset ??= safeDurationOf(flexRow).offset;
          if (additionalWindows.length > 0 && !mergeTarget.additionalWindows) {
            mergeTarget.additionalWindows = additionalWindows;
          }
          continue;
        }

        const safeDuration = safeDurationOf(flexRow);
        flexZones.push({
          id: zoneId,
          name: String(props.stop_name || props.name || zoneId),
          bufferMiles: 0,
          geojson: { type: 'FeatureCollection', features },
          bookingRule,
          pickupWindowStart: pickupStart ? String(pickupStart) : undefined,
          pickupWindowEnd: pickupEnd ? String(pickupEnd) : undefined,
          pickupType: flexTypeOrU(flexRow?.pickup_type),
          dropOffType: flexTypeOrU(flexRow?.drop_off_type),
          serviceId,
          routeId,
          meanDurationFactor: numOrU(flexRow?.mean_duration_factor),
          meanDurationOffset: numOrU(flexRow?.mean_duration_offset),
          safeDurationFactor: safeDuration.factor,
          safeDurationOffset: safeDuration.offset,
          additionalWindows: additionalWindows.length > 0 ? additionalWindows : undefined,
        });
      }
    } catch (e) {
      warnings.push(`Could not parse locations.geojson: ${(e as Error).message}`);
    }
  }

  report({ phase: 'Finalizing…' });
  // booking_rules.txt has no name column, so a rule arrives labelled with its
  // own id. Where that id is one we generated (`<zone id>-booking`), it is a
  // slug no reader can make sense of, so name the rule after the zones using it
  // now that those are known. A meaningful id from a third-party feed is left
  // alone: it is the best label the feed gave us.
  const zonesByBookingRule = new Map<string, FlexZone[]>();
  for (const zone of flexZones) {
    const ruleId = zone.bookingRule?.id;
    if (!ruleId) continue;
    zonesByBookingRule.set(ruleId, [...(zonesByBookingRule.get(ruleId) ?? []), zone]);
  }
  for (const [ruleId, zones] of zonesByBookingRule) {
    const unnamed = zones[0].bookingRule!.name === ruleId;
    const derivedFromZone = zones.some((z) => ruleId.startsWith(z.id));
    if (!unnamed || !derivedFromZone) continue;
    const name = zones.length === 1
      ? `${zones[0].name} booking`
      : `Shared booking rule (${zones.length} zones)`;
    for (const zone of zones) zone.bookingRule = { ...zone.bookingRule!, name };
  }

  // Strip the synthetic flex trips from trips[] so re-exporting doesn't
  // create a duplicate (materializeFlex regenerates them from the zones).
  const flexZoneRouteIds = new Set(flexZones.map((z) => z.routeId).filter(Boolean) as string[]);
  const tripsWithoutFlex = trips.filter((t) => !flexTripIds.has(t.trip_id));
  // Drop only the routes our own exporter SYNTHESIZED for a zone
  // (`${zone.id}-route`, default flex styling, no fixed trips): materializeFlex
  // re-creates those identically. Any other route a flex trip rides on is the
  // publisher's — its id, colour, URL and translations must survive the round
  // trip, so it stays and the zone keeps pointing at it.
  const syntheticFlexRouteIds = new Set(flexZones.map((z) => `${z.id}-route`));
  const isSyntheticFlexRoute = (r: Route) =>
    syntheticFlexRouteIds.has(r.route_id)
    && flexZoneRouteIds.has(r.route_id)
    && (r.route_color || '').toUpperCase() === '7C3AED'
    && !r.route_url && !r.route_desc
    && !tripsWithoutFlex.some((t) => t.route_id === r.route_id);
  const routesWithoutFlex = routes.filter((r) => !isSyntheticFlexRoute(r));
  // A zone's fare rides on its synthesized route, so dropping that route would
  // strand the fare_rules row pointing at it. Absorb the fare back onto the
  // zone and drop the row; materializeFlex re-emits both on the next export.
  // translations.txt — kept row-for-row, including rows the editor can't
  // resolve (an unofficial table, a record that doesn't exist): validation
  // explains them and the exporter leaves out the ones that would be invalid,
  // but nothing the feed shipped is discarded on the way in.
  const translationsText = await readFile('translations.txt');
  const translations: Translation[] = translationsText
    ? parseTranslationRows(parseCSV<Record<string, string>>(translationsText))
    : [];

  // Flex-only routes (no fixed trips left) — whether dropped as synthetic or
  // kept as the publisher's: a fare_rules row on one is the zone's fare, so it
  // moves onto the zone and materializeFlex re-emits it against the zone's
  // route. A route that also carries fixed trips keeps its fare_rules row.
  const flexOnlyRouteIds = new Set(
    routes
      .filter((r) => flexZoneRouteIds.has(r.route_id))
      .filter((r) => !tripsWithoutFlex.some((t) => t.route_id === r.route_id))
      .map((r) => r.route_id),
  );
  for (const zone of flexZones) {
    if (!zone.routeId || !flexOnlyRouteIds.has(zone.routeId)) continue;
    const rule = fareRules.find((f) => f.route_id === zone.routeId && f.fare_id);
    if (rule) zone.fareId = rule.fare_id;
  }
  let fareRulesWithoutFlex = fareRules.filter(
    (f) => !(f.route_id && flexOnlyRouteIds.has(f.route_id)),
  );
  // A zone fare that applies to all routes is exported with one row per fixed
  // route (buildFareRuleRows), because a zone's own row would otherwise narrow
  // it to the zone. When a zone fare's remaining rows are route-only and list
  // exactly every fixed route, fold them back into "All routes" (no rules), so
  // the editor shows the same scope it exported and new routes keep the fare.
  const fixedRouteIds = new Set(
    routesWithoutFlex.map((r) => r.route_id).filter((id) => !flexOnlyRouteIds.has(id)),
  );
  const zoneFareIds = new Set(flexZones.map((z) => z.fareId).filter(Boolean) as string[]);
  for (const fareId of zoneFareIds) {
    const own = fareRulesWithoutFlex.filter((f) => f.fare_id === fareId);
    if (own.length === 0 || fixedRouteIds.size === 0) continue;
    const routeOnly = own.every((f) => f.route_id && !f.origin_id && !f.destination_id && !f.contains_id);
    if (!routeOnly) continue;
    const listed = new Set(own.map((f) => f.route_id!));
    if (listed.size !== fixedRouteIds.size || [...fixedRouteIds].some((id) => !listed.has(id))) continue;
    fareRulesWithoutFlex = fareRulesWithoutFlex.filter((f) => f.fare_id !== fareId);
  }

  // Re-point flex zones that lost their route to the kept route (if any).
  for (const zone of flexZones) {
    if (zone.routeId && !routesWithoutFlex.some((r) => r.route_id === zone.routeId)) {
      zone.routeId = undefined;
    }
  }

  // Files in the archive the editor doesn't model are kept verbatim and written
  // back, byte for byte, on every export (feedPassthrough). Paths are taken
  // relative to the feed's folder, so a feed nested in a subfolder (flattened
  // to the root on export) keeps its extra files beside the standard ones.
  // A file named like one the editor models is never kept — a nested duplicate
  // of stops.txt would collide with the stops.txt the exporter writes.
  report({ phase: 'Keeping other files…' });
  const candidates: { name: string; entry: JSZip.JSZipObject }[] = [];
  zip.forEach((path, entry) => {
    if (entry.dir || isJunkZipEntry(path)) return;
    const base = path.split('/').pop() ?? path;
    if (readNames.has(base) || MODELED_FILES.has(base)) return;
    const name = subfolder && path.startsWith(`${subfolder}/`) ? path.slice(subfolder.length + 1) : path;
    candidates.push({ name, entry });
  });
  candidates.sort((a, b) => a.name.localeCompare(b.name));
  const passthroughFiles: PassthroughFile[] = [];
  const tooLarge: string[] = [];
  let keptBytes = 0;
  for (const { name, entry } of candidates) {
    const bytes = await entry.async('uint8array');
    if (keptBytes + bytes.byteLength > PASSTHROUGH_MAX_BYTES) { tooLarge.push(name); continue; }
    keptBytes += bytes.byteLength;
    passthroughFiles.push(encodePassthroughFile(name, bytes));
  }
  if (passthroughFiles.length > 0) {
    const list = passthroughFiles.map((f) => f.name);
    warnings.push(`${list.join(', ')} ${list.length === 1 ? 'is' : 'are'} not editable in GTFS·X but will be kept unchanged in exports.`);
  }
  if (tooLarge.length > 0) {
    warnings.push(`${tooLarge.join(', ')} ${tooLarge.length === 1 ? 'is' : 'are'} too large to keep (other files are limited to ${PASSTHROUGH_MAX_BYTES / (1024 * 1024)} MB in total) and will not be included when the feed is exported.`);
  }

  return {
    agencies, calendars, calendarDates,
    routes: routesWithoutFlex, shapes, stops,
    trips: tripsWithoutFlex, stopTimes: aligned.stopTimes, feedInfo,
    routeStops: coveredRouteStops, fareAttributes, fareRules: fareRulesWithoutFlex, transfers,
    frequencies, levels, pathways,
    fareAreas, stopAreas, fareNetworks, routeNetworks,
    timeframes, riderCategories, fareMedia,
    fareProducts, fareLegRules, fareTransferRules,
    flexZones, translations, passthroughFiles, warnings,
  };
}


/** The fully-parsed feed returned by importGtfsZip — the shape that flows into
 * loadImportIntoStore / mergeImportIntoStore. */
export type ImportData = Awaited<ReturnType<typeof importGtfsZip>>;

// ── Web Worker message protocol ───────────────────────────────────────────
// Shared by gtfsImport.worker.ts and the parseGtfsInWorker client in
// gtfsImport.ts. Kept here (store-free module) so the worker never pulls in
// the Zustand store.
export type ImportWorkerRequest = { file: File };
export type ImportWorkerResponse =
  | { type: 'progress'; phase: string; rows?: number }
  | { type: 'result'; data: ImportData }
  | { type: 'error'; message: string };
