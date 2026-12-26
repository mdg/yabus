import { describe, expect, test } from 'bun:test';
import type { Position } from '#lib/geo/types.ts';
import { StorageError } from './storage.ts';
import { MAX_ROUTED_WAYPOINTS, parseWaypoints, routeBus } from './valhalla.ts';

const A: Position = [-74.0633, 40.7335];
const B: Position = [-74.05, 40.727];
const C: Position = [-74.0435, 40.7195];

/** The reference encoder, so decoding is checked against an independent implementation. */
function encode(line: Position[]): string {
	let out = '';
	let prev = [0, 0];
	for (const [lng, lat] of line) {
		const now = [Math.round(lat * 1e6), Math.round(lng * 1e6)];
		for (const k of [0, 1]) {
			let v = (now[k] - prev[k]) * 2;
			if (v < 0) v = -v - 1;
			while (v >= 32) {
				out += String.fromCharCode((v % 32) + 32 + 63);
				v = Math.floor(v / 32);
			}
			out += String.fromCharCode(v + 63);
		}
		prev = now;
	}
	return out;
}

const answer = (body: unknown, status = 200) => async () => Response.json(body, { status });

async function failure(p: Promise<unknown>): Promise<StorageError> {
	try {
		await p;
	} catch (e) {
		if (e instanceof StorageError) return e;
		throw e;
	}
	throw new Error('expected a StorageError');
}

describe('parseWaypoints', () => {
	test('accepts positions and refuses anything else', () => {
		expect(parseWaypoints({ waypoints: [A, B] })).toEqual([A, B]);
		for (const bad of [null, [], {}, { waypoints: [A] }, { waypoints: [A, ['x', 1]] }, { waypoints: [A, [0, 91]] }]) {
			expect(() => parseWaypoints(bad)).toThrow(StorageError);
		}
	});

	test('refuses more waypoints than Valhalla allows', () => {
		expect(() => parseWaypoints({ waypoints: Array(MAX_ROUTED_WAYPOINTS).fill(A) })).not.toThrow();
		expect(() => parseWaypoints({ waypoints: Array(MAX_ROUTED_WAYPOINTS + 1).fill(A) })).toThrow('up to');
	});
});

describe('routeBus', () => {
	test('asks for a bus route that passes through the middle waypoints', async () => {
		let sent: any;
		await routeBus([A, B, C], {
			fetchFn: async (url, init) => {
				sent = { url, body: JSON.parse(String(init.body)) };
				return Response.json({ trip: { legs: [{ shape: encode([A, C]) }] } });
			}
		});
		expect(sent.url).toEndWith('/route');
		expect(sent.body.costing).toBe('bus');
		expect(sent.body.locations.map((l: any) => l.type)).toEqual(['break', 'break_through', 'break']);
		expect(sent.body.locations[0]).toMatchObject({ lon: A[0], lat: A[1] });
	});

	test('decodes the line and joins legs without repeating the shared position', async () => {
		const legs = [{ shape: encode([A, B]) }, { shape: encode([B, C]) }];
		const { coordinates } = await routeBus([A, B, C], { fetchFn: answer({ trip: { legs } }) });
		expect(coordinates).toEqual([A, B, C]);
	});

	test('gives the distance and time of each section, or none if any is missing', async () => {
		const first = { shape: encode([A, B]), summary: { length: 4.494, time: 749.683 } };
		const second = { shape: encode([B, C]), summary: { length: 2.21, time: 411.924 } };
		const legsOf = async (legs: unknown[]) =>
			(await routeBus([A, B, C], { fetchFn: answer({ trip: { legs } }) })).legs;
		expect(await legsOf([first, second])).toEqual([
			{ meters: 4494, seconds: 750 },
			{ meters: 2210, seconds: 412 }
		]);
		expect(await legsOf([first, { shape: second.shape }])).toBeUndefined();
		expect(await legsOf([first])).toBeUndefined();
	});

	test('no road and no path are the caller\'s problem (422)', async () => {
		for (const error_code of [171, 442]) {
			const e = await failure(routeBus([A, B], { fetchFn: answer({ error_code }, 400) }));
			expect(e.status).toBe(422);
		}
	});

	test('an unreachable, broken or nonsensical service is a 503', async () => {
		const down = async () => {
			throw new TypeError('connection refused');
		};
		for (const fetchFn of [down, answer({}, 500), answer({ trip: { legs: [] } }), async () => new Response('<html>')]) {
			expect((await failure(routeBus([A, B], { fetchFn }))).status).toBe(503);
		}
	});
});
