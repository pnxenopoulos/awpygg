PORT ?= 4174
JS ?= $(or $(shell command -v bun),$(wildcard $(HOME)/.bun/bin/bun),node)
CS2_DIR ?= /mnt/c/Program Files (x86)/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo
CS2_PORT ?= 4184
MAP ?= de_dust2
PACK_DIR ?= scripts/awpack/out/$(MAP)
PACK_PORT ?= 4185
DOTNET ?= $(or $(wildcard wasm/target/dotnet/dotnet),dotnet)

.PHONY: build serve serve-cs2 packs serve-packs check-cs2
build:
	# Keep absolute paths out of the panic locations embedded in the browser binary.
	RUSTFLAGS="$${RUSTFLAGS:-} --remap-path-prefix=$$HOME=~ --remap-path-prefix=$${CARGO_HOME:-$$HOME/.cargo}=cargo --remap-path-prefix=$(CURDIR)=." \
		wasm-pack build wasm --release --target web --out-dir ../site/pkg -- --locked
	$(JS) scripts/check-replay.mjs
	$(JS) scripts/check-tools.mjs
	$(JS) scripts/build-site.mjs
	$(JS) scripts/check-map-viewer.mjs
	$(JS) scripts/check-spatial-cache.mjs
	$(JS) scripts/check-packs.mjs
	python3 -m unittest discover -s scripts/awpack

serve: build
	python3 -m http.server $(PORT) --bind 127.0.0.1 --directory dist

packs:
	NUGET_PACKAGES="$(CURDIR)/wasm/target/nuget" "$(DOTNET)" build scripts/awpack -c Release
	@set -e; maps="$(MAP)"; \
	if [ "$$maps" = all ]; then maps="$$(cat scripts/awpack/maps.txt)"; fi; \
	for id in $$maps players; do \
		"$(DOTNET)" scripts/awpack/bin/Release/net10.0/Pack.dll "$(CS2_DIR)" "$$id" "$(PACK_DIR)"; \
	done
	python3 scripts/awpack/verify.py "$(PACK_DIR)" --map "$(MAP)"

serve-packs: export AWPY_PACK_MANIFEST =
serve-packs: build
	python3 scripts/serve-packs.py "$(PACK_DIR)" "$(PACK_PORT)"

serve-cs2: build
	NUGET_PACKAGES="$(CURDIR)/wasm/target/nuget" "$(DOTNET)" run --project scripts/local-cs2 -c Release -- "$(CS2_DIR)" "$(CURDIR)/dist" "$(CS2_PORT)"

check-cs2:
	$(JS) scripts/check-local-cs2.mjs "$(CS2_PORT)"
