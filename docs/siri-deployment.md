# Siri printing

Use the central service’s private HTTPS origin in place of `https://labels.example.test`. The kitchen CM4 subscribes to its own job-ready topic. The notification contains a job ID. One authenticated HTTPS request claims that job and returns its PDF and copy count. The agent reports the result after CUPS completes. Print jobs survive an offline Pi and server restarts.

## Connect a Shortcut

Before the print request, add **Ask for Input** with input type **Date** and the prompt “What date should go on the label?” Select the **Current Date** variable as the default answer. Add **Format Date**, using the answer from the date prompt as its input. Use the custom format `yyyy-MM-dd` with the device’s time zone and no time component.

Use **Get Contents of URL** with `POST https://labels.example.test/api/v1/print-leftover-label`. Set the Authorization header to `Bearer <submission token>`. Add a text field named `date` to the JSON request body and set its value to **Formatted Date**. Clients that omit `date` use the current day in the service’s configured time zone.

```json
{"labelText":"Chicken soup","quantity":1,"dateDescriptor":"made:","date":"2026-12-06"}
```

A successful request returns HTTP 202 with a job ID and its current state. A Shortcut can say “Label queued” immediately or fetch `GET /v1/jobs/{id}` with the same credential. Use a stable `Idempotency-Key` when retrying a request. The status includes the confirmed copy count and CUPS job IDs. `printed` means CUPS confirmed output for every requested copy. A roll inspection can verify the physical output.

## Connect a different preparer

Render a PDF sized for the assigned printer and POST it as `application/pdf` to `/v1/documents` with a submitter token, a stable `Idempotency-Key`, and an optional `X-Copies` header. The core assigns the printer from the credential. To onboard a second household, give the preparer and agent separate credentials scoped to its printer ID and provide a private network path to the central HTTPS listener. The first deployment serves the kitchen LAN. [HTTP contract](../contracts/print-core.openapi.yaml)

## Deploy the core

The Flux application source pins a commit from this repository and builds the `printcore/` Kustomization. The pod uses a digest-pinned Python runtime and a persistent SQLite volume. The site repository supplies the namespace, ingress, TLS, LAN DNS, time zone, and Flux registration. Run `kubectl kustomize printcore` to inspect the release.

For MQTT, put the dependency from `printcore/requirements.txt` on the runtime Python path. The site deployment can mount the hash-verified wheel and add its full path to `PYTHONPATH`. The Dockerfile installs the same dependency when building a standalone image. Set `LABEL_MQTT_HOST`, `LABEL_MQTT_PORT` (default 1883), `LABEL_MQTT_USER`, and `LABEL_MQTT_PASSWORD_FILE`. Use a cluster-private connection restricted to the broker. Grant the publisher write access to `label-everything/v1/printers/+/ready`. The broker delivers the retained head when a printer subscribes. The core rebuilds retained hints from SQLite on reconnect. [MQTT contract](../contracts/asyncapi.yaml)

The `label-core-credentials` Secret contains `printers.json`, a list of objects with `printer`, `role` (`submit` or `agent`) and the lowercase SHA-256 digest of a random bearer token. Give the original token only to its caller. Apply the secret through the site’s secret-management workflow. Roll the deployment after changing credentials. The queue stores PDFs until it records a terminal outcome. Preserve the SQLite volume and use SQLite’s online backup API for a consistent backup. Restore with the deployment stopped. Restoring an older queue requires reconciliation with agent journals and CUPS history before resuming printing.

## Deploy the agent

Build a native binary with `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -C agent -o /tmp/label-agent ./cmd/label-agent`. The Pi requires `lp`, `ipptool`, the CUPS `get-job-attributes.test` file, and a configured Dymo queue. Install the binary at `/usr/local/lib/label-everything/label-agent` and the [systemd unit](../agent/deploy/label-agent.service) at `/etc/systemd/system/label-agent.service`. Create the `label-agent` system user and group. Put the agent token in a service-readable mode-0640 file owned by root and group `label-agent`. Configure `/etc/label-agent/agent.env` with:

```sh
LABEL_SERVER=https://labels.example.test
LABEL_AGENT_TOKEN_FILE=/etc/label-agent/token
CUPS_PRINTER_NAME=dymo
CUPS_MEDIA=w72h154
LABEL_PRINTER_ID=kitchen-dymo
LABEL_MQTT_URL=ssl://mqtt.example.test:443
LABEL_MQTT_USER=label-kitchen-dymo
LABEL_MQTT_PASSWORD_FILE=/etc/label-agent/mqtt-password
```

Store the MQTT password in a root-owned, mode-0640 file readable by the agent group. Give each agent read access to its own `label-everything/v1/printers/<printer ID>/ready` topic. Run `systemctl daemon-reload` and `systemctl enable --now label-agent`. Verify the subscription in `journalctl -u label-agent` and the job status endpoint.

The agent submits each copy as a separate one-copy CUPS job. It checkpoints the document and copy progress under `/var/lib/label-agent`, so it can resume between copies. Preserve that directory across upgrades. If a submission was interrupted before its CUPS ID was saved or CUPS can't confirm output, the agent reports `uncertain` with the confirmed count so far. Inspect the CUPS title `label-<job ID>-copy-<number>` before manually issuing another copy.

For rollback, stop the pull agent, keep its state and the server volume, and point the kitchen Shortcut at the legacy service. Queued jobs resume when their original agent reconnects.

## Verify changes

Run `python3 -m unittest discover -s printcore`, `go test -C agent -race ./cmd/label-agent` (or `cd agent && go test -race ./cmd/label-agent`), and validate the OpenAPI document. Use one identifiable label and one idempotency key for a hardware acceptance run. Check server state, the CUPS ID, and the physical label.
