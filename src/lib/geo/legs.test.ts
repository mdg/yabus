import { describe, expect, test } from 'bun:test';
import { appendWaypoint, mergeGeometry, mergeLegs, straightGeometry } from './edit.ts';
import { newRoute } from './factory.ts';
import { formatDistance, formatDuration, fromFirstWaypoint, routeTotal, straightLeg } from './legs.ts';
import { parseRoute } from './route.ts';
import type { Leg, Position, RouteCollection } from './types.ts';

const POINTS: Position[] = [[-74.1, 40.7], [-74.2, 40.7], [-74.3, 40.7]];
const drawn = straightGeometry(POINTS.reduce((r, p) => appendWaypoint(r, p), newRoute('1')));
const withLegs = (legs: unknown): RouteCollection => ({
	...drawn,
	features: drawn.features.map((f) => ({ ...f, properties: { ...f.properties, legs: legs as Leg[] } }))
});
const LEGS = [{ meters: 4494, seconds: 750 }, { meters: 2210, seconds: 412 }];

describe('fromFirstWaypoint', () => {
	const at = (legs: unknown, index: number) => fromFirstWaypoint(withLegs(legs).features[0], index);

	test('adds up the sections from the first waypoint', () => {
		expect(at(LEGS, 1)).toEqual(LEGS[0]);
		expect(at(LEGS, 2)).toEqual({ meters: 6704, seconds: 1162 });
	});

	test('has no time once any section on the way has none', () => {
		const legs = [LEGS[0], { meters: 100 }];
		expect(at(legs, 1)).toEqual(LEGS[0]);
		expect(at(legs, 2)).toEqual({ meters: 4594 });
	});

	test('is null for the first waypoint and when the legs do not fit', () => {
		expect(at(LEGS, 0)).toBeNull();
		expect(at(undefined, 1)).toBeNull();
		expect(at([LEGS[0]], 1)).toBeNull();
	});
});

test('routeTotal covers every section of every path', () => {
	const one = withLegs(LEGS);
	expect(routeTotal(one)).toEqual({ meters: 6704, seconds: 1162 });
	expect(routeTotal({ ...one, features: [...one.features, ...one.features] })).toEqual({ meters: 13_408, seconds: 2324 });
	expect(routeTotal(withLegs([LEGS[0], { meters: 100 }]))).toEqual({ meters: 4594 });
	expect(routeTotal(withLegs(undefined))).toBeNull();
	expect(routeTotal(newRoute('1'))).toBeNull();
	expect(routeTotal(straightGeometry(appendWaypoint(newRoute('1'), POINTS[0])))).toBeNull();
});

test('straight lines have a distance and no time', () => {
	const leg = straightLeg([-74, 40], [-74, 41]);
	expect(leg.meters).toBeWithin(111_000, 111_400);
	expect(leg.seconds).toBeUndefined();
	expect(drawn.features[0].properties.legs).toHaveLength(2);
});

test('merging takes the legs of the derived route, and drops old ones it lacks', () => {
	const legsOf = (r: RouteCollection) => r.features[0].properties.legs;
	expect(legsOf(mergeGeometry(drawn, withLegs(LEGS)))).toEqual(LEGS);
	expect(legsOf(mergeLegs(drawn, withLegs(LEGS)))).toEqual(LEGS);
	expect(legsOf(mergeGeometry(withLegs(LEGS), withLegs(undefined)))).toBeUndefined();
});

test('saving keeps sound legs and drops bad ones without refusing the route', () => {
	const parsed = (legs: unknown) => {
		const result = parseRoute(withLegs(legs));
		if (!result.ok) throw new Error(result.errors.join());
		return result.route.features[0].properties.legs;
	};
	expect(parsed(LEGS)).toEqual(LEGS);
	expect(parsed([{ meters: 5 }, LEGS[1]])).toEqual([{ meters: 5 }, LEGS[1]]);
	for (const bad of ['x', [LEGS[0]], [LEGS[0], { meters: -1 }], [LEGS[0], { meters: 1, seconds: 'x' }], [LEGS[0], null]]) {
		expect(parsed(bad)).toBeUndefined();
	}
});

test('formats', () => {
	expect([0, 852, 994, 996, 4494, 12_040].map((m) => formatDistance(m, 'km'))).toEqual(['0 m', '850 m', '990 m', '1.0 km', '4.5 km', '12.0 km']);
	expect([0, 137, 161, 4494, 12_040].map((m) => formatDistance(m, 'mi'))).toEqual(['0 ft', '450 ft', '0.1 mi', '2.8 mi', '7.5 mi']);
	expect([20, 750, 3599, 3600, 3900].map(formatDuration)).toEqual(['under 1 min', '13 min', '1 h', '1 h', '1 h 5 min']);
});
