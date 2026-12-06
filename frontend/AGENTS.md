# Frontend AGENTS

Scope: `frontend/` (Vite PWA).

- Use Zod at external boundaries. Share HTTP schemas from `contracts/print.ts`.
- API shape changes must update `contracts/openapi.yaml` and matching tests.
- Keep theme choices in semantic CSS tokens.
- Build the PWA to `dist` and keep its artifacts out of the central server image.
