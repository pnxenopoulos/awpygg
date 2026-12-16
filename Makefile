PORT ?= 4174
JS ?= $(if $(shell command -v bun),bun,node)

.PHONY: build serve
build:
	wasm-pack build wasm --release --target web --out-dir ../site/pkg -- --locked
	$(JS) scripts/check-replay.mjs
	$(JS) scripts/check-tools.mjs
	$(JS) scripts/build-site.mjs
	python3 scripts/build-spatial.py
	$(JS) scripts/check-map-viewer.mjs

serve: build
	python3 -m http.server $(PORT) --bind 127.0.0.1 --directory dist
