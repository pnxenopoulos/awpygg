PORT ?= 4174
JS ?= $(or $(shell command -v bun),$(wildcard $(HOME)/.bun/bin/bun),node)
CS2_DIR ?= /mnt/c/Program Files (x86)/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo
CS2_PORT ?= 4184
DOTNET ?= $(or $(wildcard wasm/target/dotnet/dotnet),dotnet)

.PHONY: build serve serve-cs2 check-cs2
build:
	wasm-pack build wasm --release --target web --out-dir ../site/pkg -- --locked
	$(JS) scripts/check-replay.mjs
	$(JS) scripts/check-tools.mjs
	$(JS) scripts/build-site.mjs
	$(JS) scripts/check-map-viewer.mjs
	$(JS) scripts/check-spatial-cache.mjs

serve: build
	python3 -m http.server $(PORT) --bind 127.0.0.1 --directory dist

serve-cs2: build
	NUGET_PACKAGES="$(CURDIR)/wasm/target/nuget" "$(DOTNET)" run --project scripts/local-cs2 -c Release -- "$(CS2_DIR)" "$(CURDIR)/dist" "$(CS2_PORT)"

check-cs2:
	$(JS) scripts/check-local-cs2.mjs "$(CS2_PORT)"
