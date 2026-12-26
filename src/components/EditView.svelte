<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { LngLatBounds, type Map, type MapLayerMouseEvent, type MapLayerTouchEvent } from 'maplibre-gl';
	import ArrowUUpLeftIcon from 'phosphor-svelte/lib/ArrowUUpLeftIcon';
	import ArrowUUpRightIcon from 'phosphor-svelte/lib/ArrowUUpRightIcon';
	import PencilSimpleIcon from 'phosphor-svelte/lib/PencilSimpleIcon';
	import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
	import BackLink from '#components/BackLink.svelte';
	import MapView from '#components/Map.svelte';
	import RouteEditor from '#components/RouteEditor.svelte';
	import {
		appendWaypoint,
		canDeleteWaypoint,
		deleteWaypoint,
		deriveGeometry,
		insertWaypointOnRoute,
		mergeGeometry,
		mergeLegs,
		moveWaypoint,
		patchGeometry,
		straightGeometry
	} from '#lib/geo/edit.ts';
	import { newRoute } from '#lib/geo/factory.ts';
	import { createWaypointHistory } from '#lib/geo/history.ts';
	import { formatDistance, formatDuration, fromFirstWaypoint, routeTotal } from '#lib/geo/legs.ts';
	import { isClosed } from '#lib/geo/loop.ts';
	import { applyMetadata, type MetadataPatch } from '#lib/geo/meta.ts';
	import { followsRoads } from '#lib/geo/route.ts';
	import { validateRouteNumber } from '#lib/geo/numbering.ts';
	import type { Leg, Position, RouteCollection, RouteKind, WaypointRef } from '#lib/geo/types.ts';
	import { username } from '#lib/identity.ts';
	import {
		addRouteLayers,
		LINE_LAYER,
		setRouteData,
		WAYPOINT_LAYER
	} from '#lib/map/routeLayers.ts';
	import { getRouter, RoutingError } from '#lib/routing/index.ts';
	import { getLocalRoutes } from '#lib/store/localRoutes.ts';
	import { takenRouteNumbers } from '#lib/store/takenNumbers.ts';
	import { getReplicator } from '#lib/sync/index.ts';
	import type { SyncStatus } from '#lib/sync/replicator.ts';
	import {
		DISTANCE_UNITS,
		loadDistanceUnit,
		saveDistanceUnit,
		type DistanceUnit
	} from '#lib/units.ts';

	let { routeNumber }: { routeNumber: string } = $props();

	const router = getRouter();
	const store = getLocalRoutes();
	const replicator = getReplicator();

	// The route is replaced, never mutated, so a raw (non-proxied) state is enough. It also keeps
	// proxies away from MapLibre. The page load guarantees the route exists in localStorage.
	// svelte-ignore state_referenced_locally
	let route = $state.raw<RouteCollection>(store.get(routeNumber) ?? newRoute(routeNumber));
	let map = $state.raw<Map>();
	let message = $state<string | null>(null);
	let numberError = $state<string | null>(null);
	let syncStatus = $state<SyncStatus>('idle');
	let distanceUnit = $state(loadDistanceUnit());

	function setDistanceUnit(unit: DistanceUnit) {
		distanceUnit = unit;
		saveDistanceUnit(unit);
	}

	/** `4.2 mi, 19 min`, or only the distance when the time is not known. */
	function distanceAndTime({ meters, seconds }: Leg): string {
		const distance = formatDistance(meters, distanceUnit);
		return seconds === undefined ? distance : `${distance}, ${formatDuration(seconds)}`;
	}

	// Follow the replicator's status. The returned function unsubscribes when the view goes away.
	$effect(() => replicator.subscribe((s) => (syncStatus = s)));

	const meta = $derived(route.features[0].properties);
	const waypointCount = $derived(meta.waypoints.length);
	const total = $derived(routeTotal(route));

	// The selected waypoint, if any. It is dropped automatically once it no longer exists (after
	// a delete, a cancelled drag, or a kind change).
	let selected = $state.raw<WaypointRef | null>(null);
	const selection = $derived.by(() => {
		if (!selected) return null;
		const waypoints = route.features[selected.path]?.properties.waypoints ?? [];
		const index = waypoints.findIndex((w) => w.id === selected!.id);
		if (index === -1) return null;
		return {
			ref: selected,
			/** Its place along its path, counting from 1. */
			number: index + 1,
			/** How far it is from its path's first waypoint, if known. */
			fromFirst: fromFirstWaypoint(route.features[selected.path], index),
			canDelete: canDeleteWaypoint(route, selected.path, selected.id)
		};
	});

	// Keep the map in step with the route and the selection.
	$effect(() => {
		if (map) setRouteData(map, route, selection?.ref ?? null);
	});

	function persist(r: RouteCollection) {
		try {
			// While the router works, `r` still has the line of the old waypoints. Save one that
			// matches the new ones, in case the page closes before the router is done.
			const saved = rebuild ? mergeGeometry(r, patchGeometry(settled, r)) : r;
			store.save(saved, rebuild !== null); // localStorage first: it is the source of truth
			replicator.schedule(saved); // then copy it to the server shortly after the last change
			message = null;
		} catch (e) {
			message = e instanceof Error ? e.message : 'Could not save the route.';
		}
	}

	let latest = 0;
	let inflight: Promise<void> = Promise.resolve();
	let rebuild: AbortController | null = null; // the line rebuild in progress, if any
	// The last route whose line matched its waypoints.
	// svelte-ignore state_referenced_locally
	let settled = route;

	/** Drops the line rebuild in progress. Returns whether there was one. */
	function cancelRebuild(): boolean {
		latest++;
		const running = rebuild !== null;
		rebuild?.abort();
		rebuild = null;
		return running;
	}

	/** Applies a change: shows it and saves it now, then rebuilds the line if asked. */
	function update(next: RouteCollection, rebuildLine: boolean) {
		route = next;
		if (!rebuildLine) {
			persist(next);
			return;
		}

		cancelRebuild();
		if (!followsRoads(next)) {
			settled = route = straightGeometry(next);
			persist(route);
			return;
		}
		const seq = latest;
		const controller = (rebuild = new AbortController());
		// The old line stays until the new one is ready, but its distances must not.
		route = mergeLegs(next, patchGeometry(settled, next));
		persist(route);
		inflight = (async () => {
			let derived: RouteCollection;
			let problem: string | null = null;
			try {
				derived = await deriveGeometry(next, router, controller.signal);
			} catch (e) {
				derived = patchGeometry(settled, next);
				problem = e instanceof RoutingError ? e.message : 'Routing failed.';
			}
			if (seq !== latest) return; // a newer waypoint change replaced this one
			rebuild = null;

			// Apply only the line, so edits made while this ran (a new name, say) are kept.
			route = mergeGeometry(route, derived);
			settled = route;
			persist(route);
			if (problem) message = `${problem} Straight lines are shown where the road is not known.`;
		})();
	}

	// Finish the line if the page closed last time before the router was done.
	onMount(() => {
		if (store.isLinePending(routeNumber)) update(route, true);
	});

	// Undo/redo steps for this editing session. They are not saved.
	const history = createWaypointHistory();
	// The history is a plain object, so what the buttons need is copied here after each change.
	let canUndo = $state(false);
	let canRedo = $state(false);
	function syncHistory() {
		canUndo = history.canUndo;
		canRedo = history.canRedo;
	}

	/** Applies a change to the waypoints and makes it undoable. */
	function editWaypoints(next: RouteCollection, before: RouteCollection = route) {
		history.record(before, next);
		syncHistory();
		update(next, true);
	}

	function undo() {
		const previous = history.undo(route);
		syncHistory();
		if (previous) update(previous, true);
	}

	function redo() {
		const next = history.redo(route);
		syncHistory();
		if (next) update(next, true);
	}

	const addWaypoint = (position: Position) => editWaypoints(appendWaypoint(route, position));

	/**
	 * Selects a waypoint, and tells whether it was selected already. On a closed loop the closing
	 * waypoint is the start's twin, so selecting either selects the start.
	 */
	function select(path: number, id: string): boolean {
		const before = selection?.ref;
		const waypoints = route.features[path]?.properties.waypoints ?? [];
		const isLoop = route.features[path]?.properties.kind === 'loop';
		if (isLoop && isClosed(waypoints) && waypoints[waypoints.length - 1].id === id) {
			id = waypoints[0].id;
		}
		selected = { path, id };
		return before?.path === path && before.id === id;
	}

	function deleteSelected() {
		if (!selection?.canDelete) return;
		const { path, id } = selection.ref;
		selected = null;
		editWaypoints(deleteWaypoint(route, path, id));
	}

	function onKeydown(e: KeyboardEvent) {
		if (drag) return; // Esc during a drag is handled by the drag itself
		// Do not steal Delete/Backspace/Esc or undo/redo from the text fields in the panel.
		const target = e.target;
		if (target instanceof Element && target.closest('input[type=text], textarea, select, [contenteditable=true]')) {
			return;
		}
		// Cmd+Z / Ctrl+Z undoes; Shift+Cmd+Z / Shift+Ctrl+Z / Ctrl+Y redoes.
		const key = e.key.toLowerCase();
		if ((e.metaKey || e.ctrlKey) && !e.altKey && key === 'z') {
			e.preventDefault();
			if (e.shiftKey) redo();
			else undo();
		} else if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'y') {
			e.preventDefault();
			redo();
		} else if (e.key === 'Escape') {
			selected = null;
		} else if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
			e.preventDefault();
			deleteSelected();
		}
	}
	const setName = (name: string) => update(applyMetadata(route, { name }), false);
	const setColor = (color: string) => update(applyMetadata(route, { color }), false);

	function setKind(kind: RouteKind) {
		const patch: MetadataPatch = { kind };
		// Changing kind adds or removes the closing waypoint, so the line is rebuilt.
		update(applyMetadata(route, patch), true);
	}

	const setFollowRoads = (followRoads: boolean) =>
		update(applyMetadata(route, { followRoads }), true);

	async function rename(candidate: string) {
		const current = meta.number;
		numberError = null;
		if (candidate === current) return;

		// Cheap format check first, then check against local and server routes.
		let error = validateRouteNumber(candidate, current, []);
		if (!error) error = validateRouteNumber(candidate, current, await takenRouteNumbers());
		if (error) {
			numberError = error;
			return;
		}

		await inflight; // let a pending line rebuild land under the old number first
		let next = applyMetadata(route, { number: candidate });
		if (rebuild) next = mergeGeometry(next, patchGeometry(settled, next));
		try {
			store.save(next, rebuild !== null); // a line still in progress is finished on reopening
		} catch (e) {
			numberError = e instanceof Error ? e.message : 'Could not save the route.';
			return;
		}
		store.remove(current);
		void replicator.rename(current, next); // server: save the new number, then drop the old
		cancelRebuild(); // drop anything still in flight for the old number
		await goto(`/u/${username}/${candidate}/edit`, { replaceState: true });
	}

	// Dragging a waypoint. While dragging, the marker follows the pointer with straight lines
	// to its neighbours; the rest of the line stays on its roads. Nothing is saved or routed until
	// the pointer is released.
	interface Drag {
		path: number;
		id: string;
		start: RouteCollection; // the route as it was when the drag began, for cancelling
		moved: boolean;
		wasSelected: boolean; // before the press, so a plain click unselects it
		touch: boolean;
		interrupted: boolean; // the drag stopped a line rebuild, which must still happen
		origin: { x: number; y: number };
	}
	let drag: Drag | null = null;
	let ignoreClickUntil = 0;
	let ignoreMouseUntil = 0;

	type PointerEventLike = { point: { x: number; y: number }; lngLat: { lng: number; lat: number } };

	function wireInteractions(m: Map) {
		const canvas = m.getCanvas();

		const onMove = (e: PointerEventLike) => {
			if (!drag) return;
			if (!drag.moved) {
				// Ignore tiny movements, so a plain click on a waypoint is not a drag.
				if (Math.hypot(e.point.x - drag.origin.x, e.point.y - drag.origin.y) < 4) return;
				drag.moved = true;
			}
			route = patchGeometry(
				settled,
				moveWaypoint(drag.start, drag.path, drag.id, [e.lngLat.lng, e.lngLat.lat])
			);
		};

		const finish = () => {
			m.off('mousemove', onMove);
			m.off('touchmove', onMove);
			window.removeEventListener('mouseup', onUp);
			window.removeEventListener('touchend', onUp);
			window.removeEventListener('keydown', onKey);
			// The release produces a click; do not let it add a waypoint.
			ignoreClickUntil = performance.now() + 300;
			canvas.style.cursor = 'grab'; // the pointer is still over the marker
		};

		function onUp() {
			if (!drag) return;
			const d = drag;
			drag = null;
			finish();
			// After a tap, browsers also send a mouse press. It must not count as a second tap.
			if (d.touch) ignoreMouseUntil = performance.now() + 300;
			if (d.moved) {
				editWaypoints(route, d.start); // save, and rebuild the line with the router
				return;
			}
			if (d.wasSelected) selected = null;
			if (d.interrupted) update(route, true);
		}

		function onKey(e: KeyboardEvent) {
			if (e.key !== 'Escape' || !drag) return;
			const d = drag;
			drag = null;
			finish();
			route = d.start; // cancel: put everything back
			if (d.interrupted) update(route, true);
		}

		const begin = (e: MapLayerMouseEvent | MapLayerTouchEvent, touch: boolean) => {
			const feature = e.features?.[0];
			if (!feature) return;
			e.preventDefault(); // stops the map from panning
			const interrupted = cancelRebuild(); // it must not fight the drag
			const wasSelected = select(
				Number(feature.properties.path),
				String(feature.properties.id)
			);
			drag = {
				path: Number(feature.properties.path),
				id: String(feature.properties.id),
				start: route,
				moved: false,
				wasSelected,
				touch,
				interrupted,
				origin: { x: e.point.x, y: e.point.y }
			};
			canvas.style.cursor = 'grabbing';
			m.on('mousemove', onMove);
			m.on('touchmove', onMove);
			window.addEventListener('mouseup', onUp);
			window.addEventListener('touchend', onUp);
			window.addEventListener('keydown', onKey);
		};

		m.on('mousedown', WAYPOINT_LAYER, (e) => {
			if (performance.now() >= ignoreMouseUntil) begin(e, false);
		});
		m.on('touchstart', WAYPOINT_LAYER, (e) => {
			if (e.points.length === 1) begin(e, true);
		});
		m.on('mouseenter', WAYPOINT_LAYER, () => {
			if (!drag) canvas.style.cursor = 'grab';
		});
		m.on('mouseleave', WAYPOINT_LAYER, () => {
			if (!drag) canvas.style.cursor = 'crosshair';
		});

		m.on('click', (e) => {
			if (performance.now() < ignoreClickUntil) return;
			const { x, y } = e.point;
			const around = (r: number): [[number, number], [number, number]] => [
				[x - r, y - r],
				[x + r, y + r]
			];

			// 1. On a waypoint: select it, or unselect it if it was selected (never add a second one
			// on top of it). Presses right on the marker are handled by the drag code above.
			const onWaypoint = m.queryRenderedFeatures(around(8), { layers: [WAYPOINT_LAYER] })[0];
			if (onWaypoint) {
				const { path, id } = onWaypoint.properties;
				if (select(Number(path), String(id))) selected = null;
				return;
			}

			// 2. On the line: insert a waypoint there, between its neighbours.
			const lines = m.queryRenderedFeatures(around(6), { layers: [LINE_LAYER] });
			if (lines.length > 0) {
				const paths = [...new Set(lines.map((f) => Number(f.properties.path)))];
				const inserted = insertWaypointOnRoute(route, [e.lngLat.lng, e.lngLat.lat], paths);
				if (inserted) {
					selected = { path: inserted.path, id: inserted.waypointId };
					editWaypoints(inserted.route);
					return;
				}
			}

			// 3. Anywhere else: add a waypoint at the end.
			selected = null;
			addWaypoint([e.lngLat.lng, e.lngLat.lat]);
		});
	}

	function onready(m: Map) {
		addRouteLayers(m);
		m.doubleClickZoom.disable(); // two quick clicks should add two waypoints, not zoom
		m.getCanvas().style.cursor = 'crosshair';
		wireInteractions(m);

		const waypoints = route.features.flatMap((f) => f.properties.waypoints);
		if (waypoints.length > 0) {
			const bounds = new LngLatBounds();
			for (const w of waypoints) bounds.extend(w.coordinates);
			// Left padding keeps the route clear of the info panel.
			m.fitBounds(bounds, {
				padding: { top: 80, bottom: 80, left: 320, right: 80 },
				maxZoom: 16,
				duration: 0
			});
		}
		map = m;
	}
</script>

<svelte:window onkeydown={onKeydown} />

<div class="wrap">
	<MapView {onready} />
	<aside>
		<header>
			<BackLink href="/" label="All routes" />
			<h1><PencilSimpleIcon size={18} aria-hidden="true" />Route {meta.number}</h1>
		</header>
		<RouteEditor
			{route}
			{numberError}
			onname={setName}
			oncolor={setColor}
			onkind={setKind}
			onfollowroads={setFollowRoads}
			onrename={rename}
		/>
		<div class="waypoints">
			<p class="count">{waypointCount} {waypointCount === 1 ? 'waypoint' : 'waypoints'}</p>
			<button type="button" onclick={undo} disabled={!canUndo} aria-label="Undo" title="Undo">
				<ArrowUUpLeftIcon size={16} aria-hidden="true" />
			</button>
			<button type="button" onclick={redo} disabled={!canRedo} aria-label="Redo" title="Redo">
				<ArrowUUpRightIcon size={16} aria-hidden="true" />
			</button>
		</div>
		{#if total}
			<div class="total">
				<span>{distanceAndTime(total)} total</span>
				<div class="units" role="group" aria-label="Distance unit">
					{#each DISTANCE_UNITS as unit (unit)}
						<button
							type="button"
							aria-pressed={unit === distanceUnit}
							onclick={() => setDistanceUnit(unit)}>{unit}</button
						>
					{/each}
				</div>
			</div>
		{/if}
		{#if selection}
			<div class="selection">
				<strong>Waypoint {selection.number} selected</strong>
				<button
					type="button"
					onclick={deleteSelected}
					disabled={!selection.canDelete}
					aria-label="Delete waypoint"
					title="Delete waypoint"
				>
					<TrashIcon size={16} aria-hidden="true" />
				</button>
				{#if selection.fromFirst}
					<span class="from-first">{distanceAndTime(selection.fromFirst)} from start</span>
				{/if}
				{#if !selection.canDelete}
					<small>Endpoints can't be deleted while the route has a return path.</small>
				{/if}
			</div>
		{/if}
		<p class="hint">
			Click the map to add a waypoint{meta.kind === 'loop' ? ' (the loop closes automatically)' : ''}.
			Click the line to insert one. Click a waypoint to select or unselect it; Delete removes it. Drag a
			waypoint to move it (Esc cancels). Ctrl/⌘+Z undoes a waypoint change; add Shift to redo.
		</p>
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		{#if syncStatus === 'error'}
			<p class="error" role="status">
				Couldn't save to the server. Your changes are kept in this browser.
			</p>
		{:else if syncStatus === 'saving'}
			<p class="sync" role="status">Saving to the server…</p>
		{/if}
	</aside>
</div>

<style>
	.wrap {
		position: fixed;
		inset: 0;
	}
	aside {
		position: absolute;
		top: 12px;
		left: 12px;
		width: 240px;
		max-height: calc(100% - 24px);
		overflow: auto;
		padding: 12px 14px;
		background: rgba(255, 255, 255, 0.95);
		border-radius: 8px;
		box-shadow: 0 1px 6px rgba(0, 0, 0, 0.3);
		font: 14px/1.4 system-ui, sans-serif;
	}
	/* Equal outer columns keep the title centered in the panel, not in the space beside the button. */
	header {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		justify-items: start;
		gap: 8px;
		margin-bottom: 8px;
	}
	h1 {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-size: 18px;
	}
	p {
		margin: 2px 0;
	}
	.waypoints {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.count {
		margin-right: auto; /* pushes the undo and redo buttons to the right edge */
		font-weight: 600;
	}
	.waypoints button {
		display: flex;
		padding: 4px;
		border: 1px solid #aaa;
		border-radius: 5px;
		background: #fff;
		color: #333;
		cursor: pointer;
	}
	.waypoints button:disabled {
		color: #aaa;
		border-color: #ddd;
		cursor: default;
	}
	.hint {
		color: #555;
		font-size: 13px;
	}
	.selection {
		display: grid;
		grid-template-columns: 1fr auto; /* the text, then the delete button at the right edge */
		align-items: center;
		gap: 4px;
		margin: 6px 0;
		padding: 8px;
		border-radius: 6px;
		background: #fff8d6;
	}
	.selection button {
		display: flex;
		padding: 4px;
		border: 1px solid #c7a600;
		border-radius: 5px;
		background: #fff;
		color: #b00020;
		cursor: pointer;
	}
	.selection button:disabled {
		color: #888;
		border-color: #ccc;
		cursor: default;
	}
	.from-first {
		grid-column: 1 / -1;
	}
	.total {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
		margin: 4px 0;
	}
	.total span {
		font-weight: 600; /* like the waypoint count */
	}
	.units {
		display: flex;
		flex-shrink: 0;
		overflow: hidden;
		border: 1px solid #aaa;
		border-radius: 5px;
	}
	.units button {
		padding: 1px 6px;
		border: 0;
		background: #fff;
		color: #555;
		cursor: pointer;
		font: inherit;
		font-size: 12px;
	}
	.units button[aria-pressed='true'] {
		background: #555;
		color: #fff;
	}
	.units button:focus-visible {
		outline-offset: -2px; /* the rounded frame would cut off an outer outline */
	}
	.selection small {
		grid-column: 1 / -1;
		color: #666;
	}
	.error {
		color: #b00020;
	}
	.sync {
		color: #666;
		font-size: 12px;
	}
</style>
