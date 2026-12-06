# Label Everything

Print kitchen labels from an iPhone Home Screen app or Siri Shortcut. A single
TypeScript service persists the queue in SQLite and notifies the Go agent beside
the printer. The agent confirms the outcome of each copy with CUPS.

## Use it

Open `/app` on the label service's HTTPS origin. In **Settings**, save a
printer-scoped submission token. On iPhone, open the page in Safari, tap
**Share → Add to Home Screen**, then open the installed app. If prompted, enable
**Open as Web App**. Enter the token in the installed app if needed.

On **Print**, enter the label text, quantity and date prefix. The date starts on
the device's current day. The dialog reports the printer's final result and
**Print more labels** resets the form.

The [Siri and deployment guide](docs/siri-deployment.md) covers the same API,
the separate PWA and core images, and the Raspberry Pi setup.

## Develop

Install Node and Go using the versions in `.tool-versions`, then run `make install`.
To run the core and Vite dev server without a broker or printer, create a
throwaway submission credential from the repository root:

```sh
LABEL_DEV_DIR=$(mktemp -d)
node --input-type=module -e '
  import { createHash } from "node:crypto";
  console.log(JSON.stringify([{
    printer: "development",
    role: "submit",
    sha256: createHash("sha256").update("local-labels").digest("hex")
  }]));
' > "$LABEL_DEV_DIR/printers.json"
LABEL_DATABASE="$LABEL_DEV_DIR/jobs.sqlite" \
LABEL_CREDENTIALS="$LABEL_DEV_DIR/printers.json" npm start
```

In a second terminal, run `npm run dev` and open `http://localhost:5173/app/`.
Use `local-labels` as the submission token. Jobs stay queued until an agent
reports an outcome. The browser tests use a simulated agent and a real local
print core to exercise completion without using physical labels.

```sh
make lint
make test
npx playwright install chromium webkit
make test-e2e
```

`npm run build` writes the independent PWA to `frontend/dist`. The
[HTTP contract](contracts/openapi.yaml) and [MQTT contract](contracts/asyncapi.yaml)
describe the device and Shortcut interfaces.
