# Valhalla (road routing)

The route editor asks [Valhalla](https://github.com/valhalla/valhalla) for the best bus route
between waypoints. It runs in Docker, and the browser reaches it through the app's own
`/api/valhalla/route` endpoint.

Run these commands from the project root, where the `Makefile` is.

## Set up, or update to the latest map

```bash
make routing-update
make routing-restart
```

`routing-update` downloads the latest New Jersey, New York and Pennsylvania maps from Geofabrik (about
1 GB), combines them and builds the routing tiles. Run it again whenever you want newer roads. A
state map that has not changed is not downloaded again. It does not restart Valhalla, which keeps
using the current map.

`routing-restart` switches to the new map. If Valhalla cannot find routes with it, the previous map is
put back.

The map that was replaced (about 4.6 GB) is kept in `infra/valhalla/data.old-<time>` until you
run `make routing-clean`.

## Day to day

| Command | What it does |
|---|---|
| `make routing-up` | Start Valhalla if it is not running |
| `make routing-restart` | Restart it, using the new map if there is one |
| `make routing-down` | Stop it |
| `make routing-logs` | Follow its log |
| `make routing-clean` | Delete old maps, keeping the one in use and a new one that is waiting |
| `make routing-clean-all` | Stop Valhalla and delete every map, including the one in use, and the downloads |
| `make` | List all the commands |

`routing-clean-all` asks first. To skip the question, use `make routing-clean-all YES=1`. The next
`make routing-update` then downloads every state again. `routing-clean` keeps the downloads.

While Valhalla is stopped, the editor keeps the road lines it already has and draws new sections
straight.

- **Area:** all of New Jersey, New York State and Pennsylvania. Change `STATES` in the `Makefile`
  to cover more.
- **Another server:** set `YABUS_VALHALLA_URL` for the app (default `http://127.0.0.1:8002`).

Map data is © OpenStreetMap contributors.
