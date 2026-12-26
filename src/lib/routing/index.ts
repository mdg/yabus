import type { Router } from './router.ts';
import { ValhallaRouter } from './valhalla.ts';

export { RoutingError, type Router } from './router.ts';

/** The router the app uses: bus routes along real roads, from Valhalla. */
export function getRouter(): Router {
	return new ValhallaRouter();
}
