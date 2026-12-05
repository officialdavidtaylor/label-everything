# Siri printing

Use the central service’s private HTTPS origin in place of `https://labels.example.test`. The kitchen CM4 makes outbound HTTPS requests, submits each assigned PDF to its local CUPS queue, and reports the CUPS job ID and outcome. Print jobs survive an offline Pi and server restarts. The existing port-4000 Shortcut can keep operating during cutover.

## Connect a Shortcut

Use **Get Contents of URL** with `POST https://labels.example.test/api/v1/print-leftover-label`. Set the Authorization header to `Bearer <submission token>`. Use the JSON request body below. The service uses the household date when it accepts the request.

```json
{"labelText":"Chicken soup","quantity":1,"dateDescriptor":"made:"}
```

A successful request returns HTTP 202 with a job ID and its current state. A Shortcut can say “Label queued” immediately or fetch `GET /v1/jobs/{id}` with the same credential. Supply an `Idempotency-Key` for callers that retry automatically and keep that key until the submission is acknowledged. Requests without a key create a new label each time. `printed` records CUPS reporting completion. A roll inspection can verify the output itself.

## Connect a different preparer

Render a PDF sized for the assigned printer and POST it as `application/pdf` to `/v1/documents` with a submitter token, a stable `Idempotency-Key`, and an optional `X-Copies` header. The core assigns the printer from the credential. To onboard a second household, give the preparer and agent separate credentials scoped to its printer ID and provide a private network path to the central HTTPS listener. The first deployment serves the kitchen LAN. [HTTP contract](../contracts/print-core.openapi.yaml)

## Deploy the core

The Flux application source pins a commit from this repository and builds the `printcore/` Kustomization. Kustomize generates a versioned ConfigMap from the two Python modules. The pod uses a digest-pinned official Python runtime, one replica, and a persistent SQLite volume. The site repository owns the namespace, ingress, TLS, LAN DNS, time zone, and Flux registration. Run `kubectl kustomize printcore` to inspect the release.

The `label-core-credentials` Secret contains `printers.json`, a list of objects with `printer`, `role` (`submit` or `agent`) and the lowercase SHA-256 digest of a random bearer token. Give the original token only to its caller. Apply the secret through the site’s secret-management workflow. Roll the deployment after changing credentials. The queue stores PDFs until it records a terminal outcome. Preserve the SQLite volume and use SQLite’s online backup API for a consistent backup. Restore with the deployment stopped. Restoring an older queue requires reconciliation with agent journals and CUPS history before resuming printing.

## Deploy the agent

Build a native binary with `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -C agent -o /tmp/label-agent ./cmd/label-agent`. The Pi requires `lp`, `ipptool`, the CUPS `get-job-attributes.test` file, and a configured Dymo queue. Install the binary at `/usr/local/lib/label-everything/label-agent` and the [systemd unit](../agent/deploy/label-agent.service) at `/etc/systemd/system/label-agent.service`. Create the `label-agent` system user and group. Put the agent token in a service-readable mode-0640 file owned by root and group `label-agent`. Configure `/etc/label-agent/agent.env` with:

```sh
LABEL_SERVER=https://labels.example.test
LABEL_AGENT_TOKEN_FILE=/etc/label-agent/token
CUPS_PRINTER_NAME=dymo
CUPS_MEDIA=w72h154
```

Run `systemctl daemon-reload` and `systemctl enable --now label-agent`. Verify `journalctl -u label-agent` and the job status endpoint. The media setting applies to this agent’s jobs. The service manager creates `/var/lib/label-agent` for its identity and delivery journal. Preserve this directory across upgrades. If a submission was interrupted before its CUPS ID was saved, the agent reports `uncertain`. Inspect the CUPS title `label-<job ID>` before manually issuing another label.

For rollback, stop the pull agent, keep its state and the server volume, and point the kitchen Shortcut at the legacy service. Queued jobs resume when their original agent reconnects.

## Verify changes

Run `python3 -m unittest discover -s printcore`, `go test -C agent -race ./cmd/label-agent` (or `cd agent && go test -race ./cmd/label-agent`), and validate the OpenAPI document. Use one identifiable label and one idempotency key for a hardware acceptance run. Check server state, the CUPS ID, and the physical label.
