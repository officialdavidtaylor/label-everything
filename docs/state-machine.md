# Print job states

| State | Meaning |
| --- | --- |
| `queued` | The core persisted the job and its PDF. |
| `claimed` | One agent identity owns the job. The agent can resume the same claim after restart. |
| `printed` | CUPS confirmed output. The current agent supplies a receipt for each requested copy. |
| `failed` | The agent reported a terminal failure. Some copies may have completed. |
| `uncertain` | The agent could not establish the outcome for every copy. |

A job moves from `queued` to `claimed` and then to one terminal state. Identical
terminal reports are idempotent. The core declines an outcome from a different
agent or a retry that conflicts with the stored result. The PDF is deleted when
the terminal outcome is recorded. In the PWA, a queue or connection delay keeps
the job checkable without submitting a new job.
