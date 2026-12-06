# HTTP contract versioning

[OpenAPI](../contracts/openapi.yaml) describes the active print core API.
The previous core contract continues here, including the Shortcut endpoint,
PDF submissions and the pull agent's claim and outcome routes. The retired
OIDC/MQTT backend contract remains in Git history.

Use semantic versioning for HTTP changes. Preserve compatible clients for additive
changes. For a breaking change, bump the major version, document the migration
and provide a deprecation window of at least 90 days.
