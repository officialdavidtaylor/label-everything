# Architecture

```mermaid
flowchart LR
    Shortcut["Siri Shortcut"] -->|HTTPS submission and status| Core["TypeScript print core"]
    iPhone["iPhone or browser"] -->|"/app" and HTTPS API| Core
    Core -->|"Proxy /app/ requests"| Static["Nginx serving Vite dist"]
    Core -->|"Persist jobs and outcomes"| DB[("SQLite PVC")]
    Core -->|"Publish retained queue head"| Broker["MQTT broker"]
    Broker -->|"Job ID notification"| Agent["Go pull agent"]
    Agent -->|"HTTPS claim and outcome"| Core
    Agent -->|"Submit and verify each copy"| CUPS["CUPS and label printer"]
```

The API and static PWA build and deploy independently. The API can proxy static
requests on the same HTTPS origin. The Vite app calls the same Shortcut and job
status routes as other clients.

The core assigns each job to the printer associated with its submission
credential. It stores the PDF and job state transactionally and publishes only
the current job ID to MQTT. The agent pulls the PDF when available. Agent
claims and terminal reports use authenticated HTTPS. SQLite is the source
of truth after restart or broker interruption.
