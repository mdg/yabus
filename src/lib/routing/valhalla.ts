import type { Position } from '#lib/geo/types.ts';
import { RoutingError, type RoutedLine, type Router } from './router.ts';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Follows roads a bus can use, by asking Valhalla through the app's own server. */
export class ValhallaRouter implements Router {
	constructor(private fetchFn: Fetch = (url, init) => fetch(url, init)) {}

	async route(waypoints: Position[], signal?: AbortSignal): Promise<RoutedLine> {
		let res: Response;
		let data: { coordinates?: Position[]; legs?: RoutedLine['legs']; message?: string } | null;
		try {
			res = await this.fetchFn('/api/valhalla/route', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ waypoints }),
				signal
			});
			data = await res.json();
		} catch {
			throw new RoutingError('The routing service is not available.');
		}
		if (!res.ok || !Array.isArray(data?.coordinates)) {
			throw new RoutingError(data?.message ?? 'The routing service is not available.');
		}
		return { coordinates: data.coordinates, legs: data.legs };
	}
}
