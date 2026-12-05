# Incident severity levels

SEV1: robots in the field cannot receive missions, or customer data is exposed. Page the
primary and secondary on-call, open an incident channel, and post a status update every 30
minutes. A written postmortem is due within 5 working days.

SEV2: a major feature is degraded for many customers, for example the fleet dashboard is
unavailable or telemetry is delayed by more than 15 minutes. Page the primary on-call and post
updates every hour. A postmortem is due within 10 working days.

SEV3: a minor feature is broken or a single customer is affected, with a workaround available.
Handle during working hours through the normal ticket queue. No postmortem is required unless
the same issue happens three times in a quarter.

Postmortems are blameless. They describe what happened, the impact, and the follow-up actions
with an owner and a due date for each.
