import { json } from '@sveltejs/kit';
import { clientKey, readJsonBody, toResponse } from '#lib/server/api.ts';
import { createRateLimiter } from '#lib/server/rateLimit.ts';
import { StorageError } from '#lib/server/storage.ts';
import { parseWaypoints, routeBus } from '#lib/server/valhalla.ts';
import type { RequestHandler } from './$types';

/** Far more than quick editing needs, but it stops one caller from tying up the service. */
const limiter = createRateLimiter({ limit: 240, windowMs: 60_000 });

/**
 * The best bus route through some waypoints: `POST { "waypoints": [[lng, lat], ...] }` responds
 * with `{ "coordinates": [[lng, lat], ...], "legs": [{ "meters", "seconds" }, ...] }`, with one leg
 * per section between waypoints. Needs no token: it reads and writes no user data.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	try {
		const key = clientKey(getClientAddress);
		if (limiter.isLimited(key)) {
			throw new StorageError(429, 'Too many routing requests. Try again shortly.', {
				'retry-after': String(limiter.retryAfterSeconds(key))
			});
		}
		limiter.hit(key);

		const waypoints = parseWaypoints(await readJsonBody(request, 16_384));
		const line = await routeBus(waypoints, { signal: request.signal });
		return json(line, { headers: { 'cache-control': 'no-store' } });
	} catch (e) {
		return toResponse(e);
	}
};
