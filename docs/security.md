# Security

- Use HTTPS at the ingress for browser, Shortcut and agent access.
- Keep distinct printer-scoped tokens for submitting and claiming print jobs.
- Store only token digests in the core's credentials file. The PWA stores its
  submitted token in the browser for the same origin.
- Limit MQTT access to the intended publisher and printer-specific subscribers.
  MQTT carries only a retained job ID. Downloads and outcomes require HTTPS credentials.
- Mount credential files read-only. Keep the core database volume and agent
  journal private. Keep diagnostics and backups under the same access controls.
