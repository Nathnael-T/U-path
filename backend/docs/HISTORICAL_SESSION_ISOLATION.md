# Historical consultation session isolation

## Current implementation boundary

`ConsultationSessions.operational_state` separates workflow status from whether a
row participates in current operations. The values are `operational`,
`historical`, and `unclassified`. The database migration defaults existing rows
to `unclassified`; it deliberately does not infer classification from status or
date. Normal booking and replacement creation explicitly set `operational`.

Historical and unclassified rows do not contribute to booking overlap,
conflict discovery, request workflow, reminder generation, or offer expiration.
Authorized history reads can retain the source status. Historical meeting links
are returned only to admins. Normal mutation paths require an operational row.

## Import infrastructure

The repository has approved-run authorization, staging, ledger, quarantine,
and independent operational-release tables. It does not contain a data import
execution process or source connection. This migration and the infrastructure
do not add an import-only schedule-validation bypass. The schedule trigger
continues to enforce current booking and eligibility rules for all writes.
Historical staging rows must remain in staging/quarantine until an explicitly
approved release process is implemented and integration-tested.

Do not release a row by changing its status or directly changing
`operational_state` through an ordinary API path. There is no release API in
this change.

## Safe rollback considerations

Before applying the migration in a future approved deployment, take and verify
a target backup and preserve a classification export. Roll back application
code before removing the new column. Do not drop the enum/column while any
historical or unclassified rows depend on their classification. Restore the
previous index/function definitions only after stopping API and worker writes
and verifying that no deployed code references the new field. No rollback SQL
has been created or executed here.

The checked-in generated Prisma client has not been regenerated because Prisma
commands are prohibited in this implementation stage.
Regenerate it in an authorized follow-up before running the application or
tests. Runtime compatibility has not been verified.

## Stage 7.3 race fixes

Email reminder delivery now uses a transaction-scoped advisory lock keyed to
the offer session (seed 642), the same lock acquired by student response and
offer expiry before those operations take the consultant scheduling lock. The
worker keeps the offer and reminder rows locked while it revalidates session
classification/status, deadline, processing status, attempt number, claim
timestamp, and lease, sends the email, and marks the job sent. If response or
expiry acquires the session lock first, the worker observes the ineligible row
and does not send. If delivery acquires it first, those operations wait until
SMTP finishes. The session-scoped lock does not serialize other appointments
for the consultant.

SMTP sends use a per-send transport with a 45-second total deadline, in
addition to the 10-second connect/greeting and 20-second socket inactivity
timeouts. The provider owns the per-send TCP/TLS socket and destroys it at the
deadline so the send promise settles before the transaction releases its
locks. The interactive transaction has a 60-second timeout, below the
120-second claim lease. The worker holds only the offer-scoped advisory lock,
not the consultant-wide lock, while SMTP runs. Holding the offer rows and lock
during external I/O delays a response or expiry for that offer, but does not
block other appointments. SMTP can still have an ambiguous acceptance outcome
if the server accepted a message just as the connection was destroyed; retries
remain at-least-once with the stable per-job message ID.

Schedule activation now locks every conflict and linked session row for the
request before checking blockers. Only `needs_replacement` conflicts whose
linked session is currently `operational` block activation. The row locks
serialize that decision against concurrent classification/status updates;
historical and unclassified conflict rows remain unchanged as evidence.

The admin workspace separates operational unresolved conflicts from historical
or unclassified evidence and labels the latter read-only. The admin API keeps
returning both categories; non-admin filtering is unchanged.

## Deferred PostgreSQL integration scenarios

The repository has no PostgreSQL integration harness, and these scenarios must
be exercised against PostgreSQL before deployment:

1. Pause an email provider send while its transaction holds the per-session
   advisory lock; concurrently submit a student accept/decline and verify the
   response waits, the reminder becomes sent, then the response proceeds.
2. Acquire the per-session lock through student response first, change the offer
   status and allow the skip trigger to run; then release the lock and verify a
   queued email claim is stale/skipped and sends nothing.
3. Expire the worker lease or replace the claim attempt before delivery and
   verify the job/session/claim fencing prevents send; verify an active fenced
   claim still sends and records sent before lease recovery is eligible.
4. Leave an unresolved conflict linked to a historical or unclassified session
   and verify schedule activation proceeds without changing that conflict row.
   Repeat with an operational unresolved conflict and verify activation stays
   pending.
5. Race activation with an operational-state update on a linked session and
   verify the row-lock ordering produces one serial outcome, never activation
   based on a stale classification snapshot.
