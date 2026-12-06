.PHONY: install lint test test-e2e build

install:
	npm ci
	go -C agent mod download

lint:
	npm run typecheck
	go -C agent vet ./...

test:
	npm test
	go -C agent test -race ./...

test-e2e:
	npm run test:e2e

build:
	npm run build
	$(MAKE) -C agent build
