import type { Position } from './types.ts';

/** Decodes an encoded polyline with 6 digits of precision, the format Valhalla returns. */
export function decodePolyline6(encoded: string): Position[] {
	const out: Position[] = [];
	let i = 0;
	let lat = 0;
	let lng = 0;

	function next(): number {
		let result = 0;
		let shift = 0;
		let byte: number;
		do {
			if (i >= encoded.length) throw new Error('Truncated polyline');
			byte = encoded.charCodeAt(i++) - 63;
			result |= (byte & 0x1f) << shift;
			shift += 5;
		} while (byte >= 0x20);
		return result & 1 ? ~(result >> 1) : result >> 1;
	}

	while (i < encoded.length) {
		lat += next();
		lng += next();
		out.push([lng / 1e6, lat / 1e6]);
	}
	return out;
}
