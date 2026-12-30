.PHONY: setup dev lint test check build migrate migrate-status docker-build api-setup web-setup api-lint web-lint api-test web-test e2e-test api-build web-build openapi-check

setup: api-setup web-setup
api-setup:
	cd api && go mod download
web-setup:
	cd web && pnpm install --frozen-lockfile

dev:
	@echo "Jalankan API dan Web di dua terminal: (cd api && go run ./cmd/server) ; (cd web && pnpm dev)"

lint: api-lint web-lint
api-lint:
	cd api && go vet ./...
web-lint:
	cd web && pnpm lint

test: api-test web-test e2e-test
api-test:
	cd api && go test -count=1 ./...
web-test:
	cd web && pnpm test
e2e-test:
	cd web && pnpm test:e2e

check: lint test openapi-check
build: api-build web-build
api-build:
	cd api && go build ./...
web-build:
	cd web && pnpm build

openapi-check:
	cd api && go run ./cmd/openapicheck

migrate:
	cd api && go run ./cmd/migrate up
migrate-status:
	cd api && go run ./cmd/migrate status

docker-build:
	docker build -f Dockerfile -t peo-app:local .
