# Checks and images

CI installs the locked npm dependencies, type-checks both TypeScript services,
tests the HTTP and MQTT contracts, and runs the Go agent's race tests. It exercises
the built PWA in Chromium and WebKit against the core with a simulated agent.
It also renders the Kubernetes manifests and builds both production images for
amd64 and arm64.

On `main`, successful jobs publish each image to GHCR with its commit SHA and
the `main` tag. The site overlay can pin the paired commit tags or digests.
