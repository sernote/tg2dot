# OPTIONAL — external recovery, excluded from default installation

Do not deploy or configure this directory when installing the portable bridge.
The ordinary event path needs neither this Worker nor its credentials. This is
external Cloudflare code, not a Telegram Serverless scheduler. See
`../../docs/RECOVERY.md` and `../../docs/OPTIONAL-EXTERNAL-RECOVERY.md`.

# Telegram recovery scheduler

Prepared source only. This Worker has no HTTP handler, is disabled by default,
and has no configured schedule. Nothing in this directory provisions credentials,
service access, a Worker deployment, or a cron trigger.

An enabled scheduled invocation sends one narrow signed wake to the fixed Sender
URL in `index.mjs`. The private Sites gate uses `OAI-Sites-Authorization`; it does
not supply visitor identity. The independent HMAC authorizes only recovery, and
the Sender derives its owner from its existing database. The management token
stays in Sender and must not be provisioned to this Worker.

Runtime bindings, after separately authorized provisioning:

- `RECOVERY_ENABLED`: exact string `true` to enable; otherwise no request.
- `RECOVERY_HMAC_KEY`: a 32-byte random secret encoded as 64 lowercase hex characters,
  matching Sender's current `TELEGRAM_RECOVERY_HMAC_KEY`.
- `SITE_SERVICE_ACCESS_BEARER`: raw private Site service-access bearer value.

The request contains only version, a cryptographically random wake ID, and its
issuance time. Both signature domains bind the POST method and exact fixed Sender
URL. The response must carry a valid domain-separated HMAC, the same
wake ID, current timestamp and bounded progress counts. A successful wake is not
a statement that the entire queue is empty or that every message was delivered.

There is one attempt per scheduled invocation, with a 55-second whole-request
deadline including response consumption. A timeout or lost response has an
uncertain outcome. Cancellation does not undo Sender or native work. This Worker
never retries inline; later scheduled invocations rediscover durable work through
Sender's nonce, rate, lease, source, binding and delivery-state checks.

Before any activation, verify the actual private Dispatch/service-access gate,
Sender migration and disabled endpoint, fresh-lineage revision-1 source pins and native
management invocation contract in a separately authorized preflight. A future
minute cron is only a recovery opportunity, subject to scheduling and service
availability; ordinary ingress remains immediate. Configure that schedule only
after this preflight. The target origin/path are source constants, not runtime
destination selectors.

To stop future work, disable this Worker and the Sender recovery flag. Rotate the
HMAC in both runtimes while disabled; there is no old-key grace period. Preserve
native delivery journals and unresolved evidence. Already accepted work may
continue under its existing leases.

Local validation: `node --test tests/recovery-worker.test.mjs` from the Sender
project root. Tests fake every external request.
