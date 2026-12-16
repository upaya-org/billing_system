API = apps/api
WEB = frontend

.PHONY: install build dev start migrate typecheck test

install:
	npm install
	npm --prefix $(WEB) install

build:
	npm run build --workspace $(API)
	npm --prefix $(WEB) run build

# Both dev servers at once; Ctrl+C stops both.
dev:
	@trap 'kill 0' INT TERM EXIT; \
	npm run dev --workspace $(API) & \
	npm --prefix $(WEB) run dev & \
	wait

# Built API + vite preview of built frontend. Run `make build` first.
start:
	@trap 'kill 0' INT TERM EXIT; \
	npm start --workspace $(API) & \
	npm --prefix $(WEB) run preview & \
	wait

migrate:
	npm run migrate --workspace $(API)

typecheck:
	npm run typecheck --workspace $(API)
	npm --prefix $(WEB) run typecheck

test:
	npm --prefix $(WEB) test
