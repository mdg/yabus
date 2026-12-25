import type { Position } from '#lib/geo/types.ts';

/** Turns a path's waypoints into the line the bus follows. */
export interface Router {
	/**
	 * Returns the path as a list of positions, from the first waypoint to the last (or the
	 * nearest places on the road to them). `signal` cancels a request that is no longer needed.
	 */
	route(waypoints: Position[], signal?: AbortSignal): Promise<Position[]>;
}

/** Routing failed. The message can be shown to the user. */
export class RoutingError extends Error {}

/** Straight segments between waypoints. The fallback when no routing engine is available. */
export class StraightLineRouter implements Router {
	async route(waypoints: Position[]): Promise<Position[]> {
		return waypoints.map((p): Position => [p[0], p[1]]);
	}
}
