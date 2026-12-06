# Deploy Label Everything

Use your label service's existing HTTPS origin in place of
`https://labels.example.test`. The iPhone PWA opens at
`https://labels.example.test/app`. The same origin serves both the Shortcut and
the printer-agent API.

## Connect a Shortcut

To prompt for the date, add **Ask for Input** of type **Date** with **Current Date**
as the default. Format the result as `yyyy-MM-dd` in the device's time zone.

Use **Get Contents of URL** with `POST https://labels.example.test/api/v1/print-leftover-label`.
Set the Authorization header to `Bearer <submission token>` and send JSON:

```json
{"labelText":"Chicken soup","quantity":1,"dateDescriptor":"made:","date":"2026-12-06"}
```

Omitting `date` uses today in the service's configured time zone. A 202 response
includes the job ID and state. Fetch `GET /v1/jobs/{id}` with the same credential
to check the result. Use the same `Idempotency-Key` to retry the same request.
`printed` means the agent confirmed output through CUPS. The status also carries
the confirmed copy count and CUPS job IDs when reported by the agent.

A different preparer can submit a printer-sized PDF to `POST /v1/documents`
as `application/pdf` with the submission token, a stable `Idempotency-Key`,
and optional `X-Copies`. [HTTP contract](../contracts/openapi.yaml)

## Deploy the API and PWA

CI publishes `label-everything-core` and `label-everything-pwa` to the repository's
GHCR namespace after checks pass on `main`. Use matching commit tags or digests
in the site overlay. Configure an image pull secret if the packages are private.

The site can point Flux at this repository's `printcore/` Kustomization. It keeps
the existing `label-core` service on port 8080. The TypeScript core reads the
SQLite PVC and proxies `/app/` to the separate Nginx container on port 8081.
Nginx serves `frontend/dist`. The site repository supplies the namespace, DNS,
ingress, TLS and Flux registration. Allow `/app` and `/app/` through the existing
HTTPS ingress along with the API paths. For an API-only deployment, omit the PWA
container and `LABEL_PWA_UPSTREAM`; a site ingress can also route the app directly
to an independently deployed static server on the same origin.

### Upgrade an existing installation

Preserve the `label-core-data` claim, `/data/jobs.sqlite`, the credential secret,
and all agent journals. Take a consistent SQLite backup before upgrading. Update
the Flux source and remove any site overrides for the previous source ConfigMap,
startup command, MQTT wheel, or runtime. Keep the environment settings for
credentials, broker access and time zone. The migration uses the existing job
tables and idempotency data. Keep one writer deployment with the `Recreate`
strategy. Verify `/healthz`, load `/app/`, and print one identifiable test label
through the PWA. Compare the confirmed count, CUPS ID and physical output.

The `label-core-credentials` Secret supplies `printers.json`, an array of entries
containing `printer`, `role` (`submit` or `agent`), and `sha256` (lowercase SHA-256
of a randomly generated bearer token). An original submission token is given to
the Shortcut or entered in the PWA's Settings. Assign a separate agent token.
Roll the deployment when credentials change.

Configure `LABEL_MQTT_HOST`, `LABEL_MQTT_PORT` (default 1883), `LABEL_MQTT_USER`
and `LABEL_MQTT_PASSWORD_FILE` for the existing cluster-private broker. Grant the
core publish access to `label-everything/v1/printers/+/ready`. Each agent subscribes
only to its own topic. SQLite remains the queue of record and the core rebuilds
retained hints on reconnect. [MQTT contract](../contracts/asyncapi.yaml)

## Deploy the agent

Build for Raspberry Pi with
`CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -C agent -o /tmp/label-agent ./cmd/label-agent`.
The Pi requires `lp`, `ipptool`, the CUPS `get-job-attributes.test` file, and a
configured Dymo queue. Install the binary at
`/usr/local/lib/label-everything/label-agent` and the
[systemd unit](../agent/deploy/label-agent.service) at
`/etc/systemd/system/label-agent.service`. Create the `label-agent` system user
and group. Configure `/etc/label-agent/agent.env`:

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

Give the agent readable, mode-0640 token and broker password files owned by root
and group `label-agent`. Run `systemctl daemon-reload` and
`systemctl enable --now label-agent`. Check the subscription with
`journalctl -u label-agent`.

Preserve the agent journal under `/var/lib/label-agent`. CUPS receives a separate
job for each copy. If an outcome is uncertain, inspect the CUPS title
`label-<job ID>-copy-<number>` and the roll before sending another copy.

For rollback, stop the new core before running the previous server against the
same PVC. Keep agent journals. Restoring an older SQLite backup requires
reconciling its active jobs with the agents and CUPS before resuming printing.
