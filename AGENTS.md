# AGENTS.md

Scope: repo-wide. Deeper `AGENTS.md` overrides.

- `printcore/` is the TypeScript API, durable SQLite queue, and MQTT publisher.
- `frontend/` is the Vite PWA. Build it as a separate static deployable.
- `agent/` is the Go CUPS pull agent.
- `contracts/` holds the canonical HTTP and MQTT contracts.

Defaults:
- Use Linear MCP for issue lifecycle updates (`In Progress` at start, `Done` and a summary comment after merge).
- Use `gh` CLI for PR creation and updates.
- Use conventional commits and keep history linear for review and rollback.
- Use Zod for JS/TS runtime schemas and validation.
- Keep interface changes contract-first with contract tests in the same change:
  - `contracts/openapi.yaml`
  - `contracts/asyncapi.yaml`
