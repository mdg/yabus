import { describe, expect, test } from 'bun:test';
import { appendWaypoint, deleteWaypoint, moveWaypoint, patchGeometry } from './edit.ts';
import { newRoute } from './factory.ts';
import type { Position, RouteCollection } from './types.ts';

const A: Position = [-74.1, 40.7];
const B: Position = [-74.2, 40.7];
const C: Position = [-74.3, 40.7];
const D: Position = [-74.4, 40.7];
const M: Position = [-74.3, 40.9];
// Bends that only a routed line has.
const ab: Position = [-74.15, 40.72];
const bc: Position = [-74.25, 40.72];
const cd: Position = [-74.35, 40.72];

const drawn = (...points: Position[]) => points.reduce((r, p) => appendWaypoint(r, p), newRoute('1'));
const withLine = (r: RouteCollection, coordinates: Position[]): RouteCollection => ({
	...r,
	features: r.features.map((f) => ({ ...f, geometry: { type: 'LineString', coordinates } }))
});
const line = (r: RouteCollection) => r.features[0].geometry.coordinates;
const idOf = (r: RouteCollection, i: number) => r.features[0].properties.waypoints[i].id;

const routed = withLine(drawn(A, B, C, D), [A, ab, B, bc, C, cd, D]);
const LEGS = [1, 2, 3].map((n) => ({ meters: n * 10_000, seconds: n * 600 }));
const withLegs: RouteCollection = {
	...routed,
	features: routed.features.map((f) => ({ ...f, properties: { ...f.properties, legs: LEGS } }))
};
const legs = (r: RouteCollection) => r.features[0].properties.legs;

describe('patchGeometry', () => {
	test('moving a waypoint only straightens the sections next to it', () => {
		expect(line(patchGeometry(routed, moveWaypoint(routed, 0, idOf(routed, 2), M)))).toEqual([A, ab, B, M, D]);
	});

	test('adding a waypoint keeps the whole existing line', () => {
		expect(line(patchGeometry(routed, appendWaypoint(routed, M)))).toEqual([A, ab, B, bc, C, cd, D, M]);
	});

	test('deleting a waypoint keeps the sections that did not touch it', () => {
		expect(line(patchGeometry(routed, deleteWaypoint(routed, 0, idOf(routed, 1))))).toEqual([A, C, cd, D]);
	});

	test('an unchanged route keeps its line', () => {
		expect(line(patchGeometry(routed, routed))).toEqual(line(routed));
	});

	test('sections that keep their line keep their leg; straight ones have no time', () => {
		expect(legs(patchGeometry(withLegs, withLegs))).toEqual(LEGS);
		const moved = legs(patchGeometry(withLegs, moveWaypoint(withLegs, 0, idOf(withLegs, 2), M)))!;
		expect(moved).toHaveLength(3);
		expect(moved[0]).toEqual(LEGS[0]);
		expect(moved[1]).toEqual({ meters: expect.any(Number) });
		expect(moved[2]).toEqual({ meters: expect.any(Number) });
	});

	test('a route saved without legs gets none, unless every section is new', () => {
		expect(legs(patchGeometry(routed, appendWaypoint(routed, M)))).toBeUndefined();
		expect(legs(patchGeometry(newRoute('1'), drawn(A, B)))).toHaveLength(1);
	});

	test('with nothing known the sections are straight, and one waypoint has no line', () => {
		const next = drawn(A, B);
		expect(line(patchGeometry(newRoute('1'), next))).toEqual([A, B]);
		expect(line(patchGeometry(routed, drawn(A)))).toEqual([]);
	});
});
