# MQTT contract versioning

[AsyncAPI](../contracts/asyncapi.yaml) describes the retained MQTT notification.
The deployed `label-everything/v1/printers/{id}/ready` topic and payload are
unchanged in the TypeScript rewrite. The retired dispatch and status topics
remain in Git history. Agent commands and outcomes travel over HTTPS.

Use semantic versioning for the contract. For an incompatible change, bump the
major version, provide a new versioned topic and document a migration period of
at least 90 days.
