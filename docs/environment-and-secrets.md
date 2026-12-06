# Environment and secrets

## Print core

| Variable | Purpose |
| --- | --- |
| `LABEL_DATABASE` | Required SQLite database path. Use a persistent volume in production. |
| `LABEL_CREDENTIALS` | Required path to the printer credential digest file. |
| `PORT` | HTTP port, default 8080. |
| `TZ` | Service time zone for omitted Shortcut dates. |
| `LABEL_PWA_UPSTREAM` | Optional internal HTTP(S) origin for the separate static app. |
| `LABEL_MQTT_HOST`, `LABEL_MQTT_PORT` | Optional broker host and port. The default port is 1883. |
| `LABEL_MQTT_USER`, `LABEL_MQTT_PASSWORD_FILE` | Required when MQTT is enabled. |

Set `LABEL_API_ORIGIN` for Vite development and preview if the API uses an origin
other than `http://127.0.0.1:8080`. Production browser requests use the page's
origin. Vite needs no production credential.

See [agent configuration](siri-deployment.md#deploy-the-agent) for printer and
MQTT settings. Keep raw tokens and passwords in the site secret store or
service-readable files.
