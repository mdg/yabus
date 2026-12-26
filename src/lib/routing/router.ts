import { straightLeg } from '#lib/geo/legs.ts';
import type { Leg, Position } from '#lib/geo/types.ts';

export interface RoutedLine {
	/** From the first waypoint to the last (or the nearest places on the road to them). */
	coordinates: Position[];
	/** One per section between waypoints, when the router knows them. */
	legs?: Leg[];
}

/** Turns a path's waypoints into the line the bus follows. */
export interface Router {
	/** `signal` cancels a request that is no longer needed. */
	route(waypoints: Position[], signal?: AbortSignal): Promise<RoutedLine>;
}

/** Routing failed. The message can be shown to the user. */
export class RoutingError extends Error {}

/** Straight segments between waypoints. The fallback when no routing engine is available. */
export class StraightLineRouter implements Router {
	async route(waypoints: Position[]): Promise<RoutedLine> {
		return {
			coordinates: waypoints.map((p): Position => [p[0], p[1]]),
			legs: waypoints.slice(1).map((p, i) => straightLeg(waypoints[i], p))
		};
	}
}
