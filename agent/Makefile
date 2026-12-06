GO ?= go

.PHONY: install lint test build clean

install:
	$(GO) mod download

lint:
	$(GO) vet ./...

test:
	$(GO) test -race ./...

build:
	mkdir -p bin
	CGO_ENABLED=0 $(GO) build -trimpath -o bin/label-agent ./cmd/label-agent

clean:
	rm -f bin/label-agent
