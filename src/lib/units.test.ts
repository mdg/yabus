import { expect, test } from 'bun:test';
import { loadDistanceUnit, saveDistanceUnit } from './units.ts';

test('miles by default, and the choice is remembered', () => {
	const data = new Map<string, string>();
	const storage = {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v)
	};
	expect(loadDistanceUnit(storage)).toBe('mi');
	saveDistanceUnit('km', storage);
	expect(loadDistanceUnit(storage)).toBe('km');
	saveDistanceUnit('mi', storage);
	expect(loadDistanceUnit(storage)).toBe('mi');
});

test('blocked storage falls back to miles', () => {
	const fail = () => {
		throw new Error('blocked');
	};
	const storage = { getItem: fail, setItem: fail };
	expect(() => saveDistanceUnit('km', storage)).not.toThrow();
	expect(loadDistanceUnit(storage)).toBe('mi');
});
