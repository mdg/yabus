export type Position = [lng: number, lat: number];

export type RouteKind = 'loop' | 'point-to-point';

export interface Waypoint {
	id: string;
	coordinates: Position;
	name?: string;
}

/** The section of a path from one waypoint to the next. */
export interface Leg {
	meters: number;
	/** Driving time without stops or traffic. Missing on a straight section. */
	seconds?: number;
}

export interface PathProperties {
	kind: RouteKind;
	/** 0 = primary (A to B), 1 = return (B to A). Always 0 for loops. */
	direction: 0 | 1;
	/** Route number. Identifies the route within a user's collection. */
	number: string;
	name: string;
	color: string;
	/**
	 * Whether the line follows roads (the default when missing) or runs straight from waypoint to
	 * waypoint, for a rail line, say. Read it with `followsRoads`.
	 */
	followRoads?: boolean;
	waypoints: Waypoint[];
	/** One per section between waypoints, matching the line. Worked out along with the line. */
	legs?: Leg[];
}

/** One path of a route: a single line of travel in one direction. */
export interface PathFeature {
	type: 'Feature';
	id: string;
	geometry: { type: 'LineString'; coordinates: Position[] };
	properties: PathProperties;
}

/** A route: one or two paths. */
export interface RouteCollection {
	type: 'FeatureCollection';
	features: PathFeature[];
}

/** Points at one waypoint: the index of its path in the route, and the waypoint's id. */
export interface WaypointRef {
	path: number;
	id: string;
}
