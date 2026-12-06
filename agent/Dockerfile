# syntax=docker/dockerfile:1.7
FROM --platform=$BUILDPLATFORM golang:1.23.5-alpine3.21 AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/label-agent ./cmd/label-agent
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/label-agent ./cmd/label-agent

FROM alpine:3.21
RUN apk add --no-cache ca-certificates cups-client ipptool
COPY --from=build /out/label-agent /usr/local/bin/label-agent
ENV STATE_DIRECTORY=/var/lib/label-agent LC_ALL=C
RUN mkdir -p /var/lib/label-agent
ENTRYPOINT ["/usr/local/bin/label-agent"]
