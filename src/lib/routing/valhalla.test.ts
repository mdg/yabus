import { describe, expect, test } from 'bun:test';
import type { Position } from '#lib/geo/types.ts';
import { RoutingError } from './router.ts';
import { ValhallaRouter } from './valhalla.ts';

const LINE: Position[] = [[-74.1, 40.7], [-74.15, 40.75], [-74.2, 40.8]];

const LEGS = [{ meters: 1200, seconds: 90 }];

describe('ValhallaRouter', () => {
	test('returns the line and legs from the server', async () => {
		const router = new ValhallaRouter(async () => Response.json({ coordinates: LINE, legs: LEGS }));
		expect(await router.route([LINE[0], LINE[2]])).toEqual({ coordinates: LINE, legs: LEGS });
	});

	test('passes on the reason the server gives', async () => {
		const router = new ValhallaRouter(async () => Response.json({ message: 'No road' }, { status: 422 }));
		expect(router.route(LINE)).rejects.toThrow(new RoutingError('No road'));
	});

	test('an unreachable server is a RoutingError too', async () => {
		const router = new ValhallaRouter(async () => {
			throw new TypeError('offline');
		});
		expect(router.route(LINE)).rejects.toBeInstanceOf(RoutingError);
	});
});
