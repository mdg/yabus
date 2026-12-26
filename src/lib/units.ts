export type DistanceUnit = 'mi' | 'km';
export const DISTANCE_UNITS: DistanceUnit[] = ['mi', 'km'];

/** A display preference for this browser. Routes always store meters. */
const KEY = 'yabus:distance-unit:v1';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** The unit chosen last time, or miles. */
export function loadDistanceUnit(storage?: StorageLike): DistanceUnit {
	try {
		return (storage ?? localStorage).getItem(KEY) === 'km' ? 'km' : 'mi';
	} catch {
		return 'mi'; // storage is blocked
	}
}

export function saveDistanceUnit(unit: DistanceUnit, storage?: StorageLike): void {
	try {
		(storage ?? localStorage).setItem(KEY, unit);
	} catch {
		// Storage is blocked or full: the choice lasts until the page closes.
	}
}
