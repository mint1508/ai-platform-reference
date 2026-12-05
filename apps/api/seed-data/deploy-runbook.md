# Fleet API deploy runbook

The Fleet API is deployed from the main branch through the release pipeline. Deploys run
Monday to Thursday between 09:00 and 16:00. Friday deploys need approval from the on-call
engineer and the team lead.

Each release goes to the canary slot first and serves 5% of traffic for 20 minutes. Promote it
only if the error rate stays below 1% and p95 latency stays under 400 ms on the canary dashboard.

To roll back, re-run the pipeline for the previous release tag. Database migrations must be
backwards compatible with the previous release, so a rollback never needs a schema change.

Credentials for the ingest workers rotate every 90 days. Run the rotation job from the ops
console, then restart the ingest workers one at a time so the telemetry queue keeps draining.
