# Runs the local Valhalla routing service and builds its map. See infra/valhalla/README.md.
# The app's own commands are in package.json.
#
#   make routing-update       build a new map while the current one stays in use
#   make routing-restart      start using it
#
# Needs only make, curl, openssl and Docker. Maps are kept in these folders in infra/valhalla:
#   data             the map in use
#   data.new         a finished map, waiting for a restart
#   data.building    a map being built
#   data.old-<time>, data.failed-<time>, data.unfinished-<time>    not used any more
# Only routing-clean and routing-clean-all delete maps.

# The states to cover, by their Geofabrik names. Each is included in full.
STATES := new-jersey new-york pennsylvania
GEOFABRIK := https://download.geofabrik.de/north-america/us

DIR := infra/valhalla
COMPOSE := docker compose -f $(DIR)/docker-compose.yml
OSMIUM_IMAGE := yabus-osmium
OSMIUM := docker run --rm -v "$(CURDIR)/$(DIR)/downloads:/maps" $(OSMIUM_IMAGE) osmium
BUILD_CONTAINER := yabus-valhalla-build
CURL := curl --fail --location --silent --show-error --retry 5 --retry-all-errors --connect-timeout 20

PBFS := $(STATES:%=%-latest.osm.pbf)
STAMP := $(shell date +%Y%m%d-%H%M%S)

# Valhalla answers even when its map is unusable, so "ready" means that it can really find a
# route through every state: from Philadelphia by way of Jersey City to Manhattan.
CHECK_URL := http://127.0.0.1:8002/route
CHECK_TRIP := {"costing":"bus","locations":[{"lat":39.9526,"lon":-75.1652},{"lat":40.7335,"lon":-74.0633},{"lat":40.7569,"lon":-73.9903}]}

.DEFAULT_GOAL := help
.PHONY: help routing-update routing-download routing-combine routing-build routing-up \
	routing-restart routing-down routing-logs routing-clean routing-clean-all \
	valhalla-start osmium-image $(STATES:%=routing-download-%)

# "##" marks an everyday command, and "#-" a step of routing-update.
help: ## List the commands
	@awk -F ':.*## ' '/^[a-z-]+:.*## /{printf "  make %-17s %s\n", $$1, $$2}' Makefile
	@echo; echo "Steps of routing-update:"
	@awk -F ':.*#- ' '/^[a-z-]+:.*#- /{printf "  make %-17s %s\n", $$1, $$2}' Makefile

routing-update: ## Build a new map from the latest data (does not restart Valhalla)
	@$(MAKE) --no-print-directory -j4 routing-download osmium-image
	@$(MAKE) --no-print-directory routing-combine
	@$(MAKE) --no-print-directory routing-build

routing-download: $(STATES:%=routing-download-%) #- Download the latest state maps (skips ones that have not changed)

# The download goes to a .part file and is checked against the published checksum before it
# replaces the last good copy.
$(STATES:%=routing-download-%): routing-download-%:
	@mkdir -p $(DIR)/downloads
	@cd $(DIR)/downloads && f=$*-latest.osm.pbf && \
	$(CURL) --speed-limit 1 --speed-time 20 -o $$f.md5 $(GEOFABRIK)/$$f.md5 && \
	want=$$(cut -d ' ' -f 1 $$f.md5) && \
	if [ -f $$f ] && [ "$$(openssl md5 -r $$f | cut -d ' ' -f 1)" = "$$want" ]; then \
		echo "$$f is up to date"; \
	else \
		echo "Downloading $$f" && \
		$(CURL) --speed-limit 10000 --speed-time 60 -o $$f.part $(GEOFABRIK)/$$f && \
		if [ "$$(openssl md5 -r $$f.part | cut -d ' ' -f 1)" != "$$want" ]; then \
			echo "$$f does not match its checksum. Try again." >&2; exit 1; \
		fi && \
		mv $$f.part $$f && echo "Downloaded $$f"; \
	fi

osmium-image:
	@docker build --quiet -t $(OSMIUM_IMAGE) $(DIR)/osmium >/dev/null

# The states overlap at the border. Merging drops the duplicates, but only if the files are
# from the same moment, so that is checked first.
routing-combine: osmium-image #- Combine the downloaded maps
	@times=$$(for f in $(PBFS); do \
		$(OSMIUM) fileinfo -g header.option.osmosis_replication_timestamp $$f || exit 1; \
	done) || exit 1; \
	echo "Map data from:" $$times; \
	if [ "$$(echo "$$times" | sort -u | wc -l | tr -d ' ')" != 1 ]; then \
		echo "The state maps are from different days. Try again later." >&2; exit 1; \
	fi
	@$(OSMIUM) merge --no-progress --overwrite -o merged.osm.pbf $(PBFS)
	@mv $(DIR)/downloads/merged.osm.pbf $(DIR)/downloads/yabus.osm.pbf
	@ls -lh $(DIR)/downloads/yabus.osm.pbf | awk '{print "Combined map: " $$5}'

# Built in data.building, which becomes data.new only once it is complete.
routing-build: #- Build routing tiles from the combined map
	@test -s $(DIR)/downloads/yabus.osm.pbf || { echo "Run 'make routing-download routing-combine' first." >&2; exit 1; }
	@if [ -n "$$(docker ps -q --filter name=$(BUILD_CONTAINER))" ]; then \
		echo "A map is already being built. Wait for it to finish." >&2; exit 1; fi
	@if [ -d $(DIR)/data.building ]; then mv $(DIR)/data.building $(DIR)/data.unfinished-$(STAMP); fi
	@mkdir $(DIR)/data.building && cp $(DIR)/downloads/yabus.osm.pbf $(DIR)/data.building/
	@echo "Building routing tiles (log: $(DIR)/build.log)"
	@$(COMPOSE) run --rm --name $(BUILD_CONTAINER) -v "$(CURDIR)/$(DIR)/data.building:/custom_files" \
		-e serve_tiles=False valhalla > $(DIR)/build.log 2>&1 || { tail -20 $(DIR)/build.log >&2; exit 1; }
	@test -s $(DIR)/data.building/valhalla_tiles.tar || { echo "No tiles were built. See $(DIR)/build.log." >&2; exit 1; }
	@if [ -d $(DIR)/data.new ]; then mv $(DIR)/data.new $(DIR)/data.old-$(STAMP); fi
	@mv $(DIR)/data.building $(DIR)/data.new
	@echo "The new map is ready. Run 'make routing-restart' to start using it."

routing-up: ## Start Valhalla if it is not running
	@if [ -z "$$($(COMPOSE) ps --status running -q valhalla)" ]; then \
		$(MAKE) --no-print-directory routing-restart; \
	else \
		echo "Valhalla is already running"; \
		if [ -d $(DIR)/data.new ]; then echo "A new map is waiting. Run 'make routing-restart' to start using it."; fi; \
	fi

# If Valhalla cannot find routes with a new map, the previous one is put back.
routing-restart: ## Restart Valhalla, using the new map if there is one
	@test -s $(DIR)/data.new/valhalla_tiles.tar || test -s $(DIR)/data/valhalla_tiles.tar || \
		{ echo "No map yet. Run 'make routing-update' first." >&2; exit 1; }
	@$(COMPOSE) stop 2>/dev/null
	@if [ ! -d $(DIR)/data.new ]; then $(MAKE) --no-print-directory valhalla-start; exit; fi; \
	if [ -d $(DIR)/data ]; then mv $(DIR)/data $(DIR)/data.old-$(STAMP) || exit 1; fi; \
	mv $(DIR)/data.new $(DIR)/data || exit 1; \
	if $(MAKE) --no-print-directory valhalla-start; then \
		echo "Now using the new map."; \
		if [ -d $(DIR)/data.old-$(STAMP) ]; then \
			echo "The previous one is in $(DIR)/data.old-$(STAMP). 'make routing-clean' deletes it."; \
		fi; \
	else \
		$(COMPOSE) stop; mv $(DIR)/data $(DIR)/data.failed-$(STAMP); \
		if [ -d $(DIR)/data.old-$(STAMP) ]; then \
			mv $(DIR)/data.old-$(STAMP) $(DIR)/data; $(MAKE) --no-print-directory valhalla-start; \
		fi; \
		echo "The new map does not work, so it was set aside in $(DIR)/data.failed-$(STAMP)." >&2; exit 1; \
	fi

# Recreating the container makes it pick up the data folder that is there now.
valhalla-start:
	@$(COMPOSE) up -d --force-recreate 2>/dev/null
	@for i in $$(seq 40); do \
		if curl -sf -m 5 -d '$(CHECK_TRIP)' $(CHECK_URL) >/dev/null; then echo "Valhalla is ready"; exit 0; fi; sleep 0.5; \
	done; echo "Valhalla cannot find routes. See 'make routing-logs'." >&2; exit 1

routing-down: ## Stop Valhalla
	@$(COMPOSE) stop

routing-logs: ## Follow Valhalla's log
	@$(COMPOSE) logs -f

# Maps that are not used any more, and all maps, including the downloaded ones.
OLD_MAPS = $(wildcard $(DIR)/data.old-* $(DIR)/data.failed-* $(DIR)/data.unfinished-*)
ALL_MAPS = $(wildcard $(DIR)/data $(DIR)/data.new $(DIR)/data.building $(DIR)/downloads) $(OLD_MAPS)

# Keeps the map in use, a new one that is waiting for a restart, and the downloads, which save time
# on the next update.
routing-clean: ## Delete old maps, keeping the latest one
	@test -s $(DIR)/data/valhalla_tiles.tar || test -s $(DIR)/data.new/valhalla_tiles.tar || \
		{ echo "There is no current map, so nothing was deleted." >&2; exit 1; }
	@if [ -z "$(strip $(OLD_MAPS))" ]; then echo "There are no old maps to delete."; exit; fi; \
	for map in $(OLD_MAPS); do echo "Deleting $$map"; rm -r "$$map" || exit 1; done

# make keeps options such as -y for itself, so skipping the question is a setting: YES=1.
routing-clean-all: ## Delete every map and download, even the map in use (YES=1 skips the question)
	@if [ -z "$(strip $(ALL_MAPS))" ]; then echo "There are no maps to delete."; exit; fi; \
	if [ -n "$$(docker ps -q --filter name=$(BUILD_CONTAINER))" ]; then \
		echo "A map is being built. Wait for it to finish." >&2; exit 1; fi; \
	if [ "$(YES)" != 1 ]; then \
		echo "This stops Valhalla and permanently deletes:"; \
		for map in $(ALL_MAPS); do echo "  $$map"; done; \
		printf "Delete all of these? [y/N] "; read -r answer || echo; \
		case "$$answer" in y|Y|yes|Yes|YES) ;; *) echo "Nothing was deleted."; exit 1;; esac; \
	fi; \
	$(COMPOSE) stop 2>/dev/null || exit 1; \
	for map in $(ALL_MAPS); do echo "Deleting $$map"; rm -r "$$map" || exit 1; done; \
	echo "To use Valhalla again, run 'make routing-update' and then 'make routing-up'."
