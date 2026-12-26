import type { DistanceUnit } from '#lib/units.ts';
import type { Leg, PathFeature, Position, RouteCollection } from './types.ts';

const EARTH_RADIUS_M = 6_371_000;
const METERS_PER_MILE = 1609.344;
const METERS_PER_FOOT = 0.3048;

/** The straight section between two waypoints. It has no time: no vehicle's speed is known. */
export function straightLeg(a: Position, b: Position): Leg {
	const rad = Math.PI / 180;
	const h =
		Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 +
		Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
	return { meters: Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))) };
}

/** Adds up sections. There is no time if any of them has none. */
function sum(legs: Leg[]): Leg {
	let meters = 0;
	let seconds: number | undefined = 0;
	for (const leg of legs) {
		meters += leg.meters;
		seconds = seconds === undefined || leg.seconds === undefined ? undefined : seconds + leg.seconds;
	}
	return { meters, ...(seconds !== undefined ? { seconds } : {}) };
}

/**
 * How far along the path a waypoint is, from the path's first waypoint. There is no time if any
 * section on the way has none. Returns null for the first waypoint, and when the path's sections
 * are not known (a route saved before they were recorded).
 */
export function fromFirstWaypoint(path: PathFeature, index: number): Leg | null {
	const { legs, waypoints } = path.properties;
	if (index < 1 || index >= waypoints.length || legs?.length !== waypoints.length - 1) return null;
	return sum(legs.slice(0, index));
}

/**
 * The length of the whole route: every path from its first waypoint to its last, which on a loop
 * is back at the start. Returns null when there is no line yet or its sections are not known.
 */
export function routeTotal(route: RouteCollection): Leg | null {
	const paths = route.features
		.filter((f) => f.properties.waypoints.length >= 2)
		.map((f) => fromFirstWaypoint(f, f.properties.waypoints.length - 1));
	return paths.length > 0 && paths.every((p) => p !== null) ? sum(paths) : null;
}

/** `450 ft`, `2.8 mi`, or `850 m`, `4.5 km` */
export function formatDistance(meters: number, unit: DistanceUnit): string {
	if (unit === 'mi') {
		const miles = meters / METERS_PER_MILE;
		if (miles >= 0.1) return `${miles.toFixed(1)} mi`;
		return `${Math.round(meters / METERS_PER_FOOT / 10) * 10} ft`;
	}
	const rounded = Math.round(meters / 10) * 10;
	return rounded < 1000 ? `${rounded} m` : `${(meters / 1000).toFixed(1)} km`;
}

/** `under 1 min`, `12 min`, `1 h 5 min` */
export function formatDuration(seconds: number): string {
	const minutes = Math.round(seconds / 60);
	if (minutes < 1) return 'under 1 min';
	if (minutes < 60) return `${minutes} min`;
	const rest = minutes % 60;
	return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}
