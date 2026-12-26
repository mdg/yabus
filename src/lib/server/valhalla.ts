import { decodePolyline6 } from '#lib/geo/polyline.ts';
import { isPosition } from '#lib/geo/route.ts';
import type { Leg, Position } from '#lib/geo/types.ts';
import type { RoutedLine } from '#lib/routing/router.ts';
import { StorageError } from './storage.ts';

const DEFAULT_URL = 'http://127.0.0.1:8002';
const TIMEOUT_MS = 10_000;

/** Valhalla's own default limit for the `bus` costing. */
export const MAX_ROUTED_WAYPOINTS = 50;

/**
 * How far from a waypoint, in meters, to look for a road. Valhalla's default is 35 km, which
 * would quietly move a waypoint outside the map data to a road miles away.
 */
const SEARCH_CUTOFF_M = 250;

/** Valhalla error codes that mean "no usable road near a location" and "no path between them". */
const NO_ROAD_NEARBY = 171;
const NO_PATH = 442;

/** One stretch of the answer. Lengths are in kilometers, Valhalla's default unit. */
interface ValhallaLeg {
	shape: string;
	summary?: { length?: number; time?: number };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Checks a `{ waypoints: [[lng, lat], ...] }` request body. Throws a 400 if it is not usable. */
export function parseWaypoints(body: unknown): Position[] {
	const waypoints = (body as { waypoints?: unknown } | null)?.waypoints;
	if (!Array.isArray(waypoints) || waypoints.length < 2 || !waypoints.every(isPosition)) {
		throw new StorageError(400, 'waypoints must be 2 or more [lng, lat] positions');
	}
	if (waypoints.length > MAX_ROUTED_WAYPOINTS) {
		throw new StorageError(
			422,
			`Only paths of up to ${MAX_ROUTED_WAYPOINTS} waypoints can follow roads.`
		);
	}
	return waypoints;
}

/**
 * Asks Valhalla for the best bus route through the waypoints, in order, and returns its line,
 * with the distance and driving time of each section between waypoints. The path passes through the
 * waypoints in between without making a U-turn at them.
 *
 * Errors (all `StorageError`): 422 when no bus route exists, 503 when Valhalla cannot be reached
 * or fails. The service is at `YABUS_VALHALLA_URL`, by default the local Docker container.
 */
export async function routeBus(
	waypoints: Position[],
	opts: { fetchFn?: Fetch; signal?: AbortSignal } = {}
): Promise<RoutedLine> {
	const base = (process.env.YABUS_VALHALLA_URL || DEFAULT_URL).replace(/\/+$/, '');
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const last = waypoints.length - 1;

	let status: number;
	let data: { error_code?: number; trip?: { legs?: ValhallaLeg[] } };
	try {
		const res = await (opts.fetchFn ?? fetch)(`${base}/route`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				costing: 'bus',
				directions_type: 'none', // only the line and its totals are needed
				locations: waypoints.map(([lon, lat], i) => ({
					lon,
					lat,
					type: i === 0 || i === last ? 'break' : 'break_through', // each one starts a new leg
					search_cutoff: SEARCH_CUTOFF_M
				}))
			}),
			signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout
		});
		status = res.status;
		data = await res.json();
	} catch {
		throw new StorageError(503, 'The routing service is not available.');
	}

	if (data?.error_code === NO_ROAD_NEARBY) {
		throw new StorageError(422, 'A waypoint is not near a road that buses can use.');
	}
	if (data?.error_code === NO_PATH) {
		throw new StorageError(422, 'No bus route was found through these waypoints.');
	}

	const line: Position[] = [];
	try {
		// Each leg starts where the one before it ended, so that shared position is dropped.
		for (const leg of data?.trip?.legs ?? []) {
			line.push(...decodePolyline6(leg.shape).slice(line.length > 0 ? 1 : 0));
		}
	} catch {
		line.length = 0;
	}
	if (status !== 200 || line.length < 2) {
		console.error('Valhalla request failed', status, data?.error_code);
		throw new StorageError(503, 'The routing service could not route this path.');
	}
	const legs = (data.trip?.legs ?? []).map(({ summary }): Leg | null =>
		Number.isFinite(summary?.length) && Number.isFinite(summary?.time)
			? { meters: Math.round(summary!.length! * 1000), seconds: Math.round(summary!.time!) }
			: null
	);
	const complete = legs.length === last && legs.every((leg) => leg !== null);
	return { coordinates: line, ...(complete ? { legs } : {}) };
}
