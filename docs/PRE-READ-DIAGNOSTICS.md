# Diagnose the interval before read without inventing queue time

## Confirmed boundaries

The coordinated pre-deploy canary supplied these observations:

- Callback HTTP: 852 ms.
- Callback acceptance → automation last-run marker: 6663 ms.
- Last-run marker → Receiver read-handler start: 5775 ms.
- Their sum: 12438 ms; read handler: 228 ms; read tool wall: 671 ms.

The automation marker is a last-run metadata value, **not a model-start trace**.
Neither subinterval isolates queue time. No post-change live canary or client
visibility measurement was performed by this repository task.

Repository ownership ends at the outbound signed callback request and resumes
when a request reaches the Receiver MCP endpoint. Event dispatch, automation
scheduling, model execution and the decision to invoke read are not implemented
here. But the existing `read_started_at_ms` is recorded *inside* readBridgeMessage:
it excludes MCP request parsing, authentication/argument checks and the outer
owner DB lookup. Thus callback acceptance → read-handler start cannot all be
assigned to the platform from current timing alone. The 671 − 228 = 443 ms
read-tool residual includes uninstrumented components and clock/measurement
boundaries; it is not a measured network RTT or a bound on automation delay.

`read_bridge_message` uses local DB reads and receipt construction, no outbound
fetch, sleep, polling or delivery-lock acquisition. It admits stored events in
pending/sending/accepted states after authorization. The MCP regression test holds
callback response-body settlement indefinitely after HTTP headers while reading
the same event successfully. This rules out that particular connector wait as a
necessary prerequisite for read, not as a general explanation of production time.
It also injects 5775 ms into the outer owner lookup, 120 ms into request-body
reading and 228 ms into the inner read. The new invocation timing attributes these
separately even when the wall clock moves backwards. That is a coverage demonstration,
not evidence that the live DB lookup took 5775 ms. Authorization must not be skipped.

Repeated reads produce new read-handler timestamps and do not persist a first-read
marker. They cannot reconstruct when dot originally read the event. The tests
verify unchanged rows/receipts and no extra outbound requests across repeated reads.
Timing of read-handler execution is not proof the model consumed its response.

## Offline tool using existing supported timing

`tools/analyze-pre-read-timing.mjs` accepts only a projection of the existing
`read_bridge_message` result's `timing` object plus explicitly labelled provenance.
It does not call connectors, alter subscriptions, create events, store data, or
read environment credentials. Input is at most 8192 bytes; unknown fields, whole
MCP payloads and malformed values are refused with a fixed error without echoing
input. Output contains durations/qualifiers, not absolute timestamps or IDs.

```sh
node tools/analyze-pre-read-timing.mjs < /local/private-timing-only.json
```

The file is operator-provided; the tool does not create it. Do not feed message
text, receipt, attachment or a full MCP result. A synthetic offset example follows
(the absolute dates below are arbitrary, not the live canary):

```json
{
  "read_observation": "original",
  "timing": {
    "scope": "receiver_delivery_and_read_handler",
    "callback_attempt_started_at_ms": 1700000000000,
    "callback_response_at_ms": 1700000000852,
    "first_callback_accepted_at_ms": 1700000000852,
    "read_started_at_ms": 1700000013290,
    "read_finished_at_ms": 1700000013518
  },
  "automation_last_run_at_ms": 1700000007515,
  "marker_event_match": "confirmed",
  "platform_receiver_clock_bound_ms": null
}
```

For actual use copy only the six existing timing fields from the **original** read
response. Set read_observation to `repeat` or `unknown` unless its provenance is
known; the tool cannot verify this assertion. If first acceptance is null (for
example read during callback settlement), it reports the gap unavailable.

The marker is optional. Supply it only with `marker_event_match` set to confirmed
or unconfirmed. Confirm association separately: a last-run value can be replaced
by another event. An unconfirmed marker or non-original read is not used to split
the gap. If no marker exists, omit both marker fields. Never derive a marker from
the duration you are trying to measure.

The tool reports observed wall-clock differences. Receiver invocations themselves
are not guaranteed to be one monotonic clock. Negative differences are retained,
not clamped into zero latency. The optional clock bound must be an independently
known maximum platform-minus-Receiver clock difference (including timestamp
resolution); absent knowledge leave it null. With a bound, the tool gives widened
intervals around the two marker differences. It never infers a clock bound, queue
time, model start, original read provenance, or client visibility.

Reproduce through the CLI and actual Receiver MCP path:

```sh
node --test tools/tests/pre-read-timing.test.mjs receiver/tests/receiver.test.mjs
```

The complete portable verification also runs the diagnostic CLI tests. All tests
use synthetic timing/content and intercepted callbacks.

## Next measurement and ready escalation brief

Do not change the subscription, OAuth, routing, callback acknowledgement rules or
send an early status to make the measured gap look smaller. Do not poll read or
manufacture an owner message. Use the next explicitly agreed owner-authored event
or a permitted naturally occurring event, preserving order and deduplication.

1. Retain the original read result's timing projection in the active diagnostic
   session; record read invocation and return wall times. The already agreed
   direct read → begin path avoids optional diagnostic calls in the critical path.
   Do not substitute a later re-read for this observation.
2. Capture the automation last-run metadata separately and label whether it can
   actually be associated with that event. Record clock source, precision and any
   known offset; if unknown, say so. It remains metadata, never model-start proof.
3. Request platform-side trace boundaries for callback ingestion/dispatch,
   automation scheduling/turn start, first tool dispatch and Receiver request
   arrival. These are requests for evidence, not assumed available capabilities.
   Receiver edge/request ingress plus handler-start is the missing split that can
   distinguish pre-Receiver delay from parsing/auth/DB work inside the repository.
4. Use the additive MCP-entry timestamp/monotonic durations on successful
   authenticated reads only after a separately reviewed compatible update.
   The additive instrumentation below is now implemented and locally tested, but
   has not been deployed. Measure outer-owner DB time before proposing a query
   optimization; retain all checks.
5. Compare multiple coordinated observations with matching provenance before
   attributing a cause or publishing percentiles. If delay precedes Receiver
   ingress, escalate that exact external segment; if it follows ingress, profile
   the wrapper and DB path. Original model-consumption time remains separate.

Escalation text: “One agreed event's callback was accepted on first attempt.
Observed callback→last-run marker 6663 ms; marker→read-handler 5775 ms;
read-handler 228 ms; tool wall 671 ms. Marker is last-run metadata, not model-start
trace; cross-service clock offset is unknown. Please locate callback ingest,
automation dispatch/turn start, tool dispatch and Receiver ingress in your trace.
We need to separate scheduling/tool transport from pre-handler Receiver work.
Local MCP tests confirm that callback settlement does not gate read and existing
handler timing excludes the outer owner lookup.”

Supply the original absolute timing projection, UTC window, code revision and
clock/provenance qualifiers privately to authorized support. Add an opaque request
correlation handle only if support needs it and one is already available, through
the private support channel. Public/repository reports need only the durations
and qualifiers above. Never attach message content, chat IDs, tokens, URLs with
credentials, receipts, attachments or whole tool responses. This task prepares
that brief; it does not send it or claim a platform defect.

## Additive MCP invocation timing (2026-11-25)

Successful authorized read responses now additionally include `mcp_timing`:

```json
{
  "scope": "receiver_mcp_invocation_v1",
  "entry_at_ms": 1700000012852,
  "entry_to_read_start_ms": 438,
  "outer_owner_lookup_ms": 400,
  "read_handler_call_ms": 228,
  "entry_to_read_return_ms": 666
}
```

This is a synthetic illustration. `entry_at_ms` is Date.now sampled at the first
line of handleMcp, before body parsing/authentication, after synchronous Worker
URL routing. It is not edge arrival, gateway admission, or platform tool dispatch.
The four intervals use performance.now from that same invocation, rounded to
milliseconds. Outer-owner time surrounds only the awaited outer owner DB lookup;
it excludes the read helper's independent authorization/subscription checks.
Entry-to-read measures until the helper is invoked; read-handler-call surrounds
its await; entry-to-read-return ends before tool-result serialization/response
transport. These boundaries include scheduler time while awaits are pending.
They do not identify physical DB CPU time. Durations remain meaningful if the wall
clock changes. Coarse/frozen runtime clocks can yield zero; zero is not proof of
zero cost. Differences of rounded intervals have up to 1 ms rounding discrepancy.

The old `timing` object is unchanged. `mcp_timing` is a sibling in structuredContent
(and its usual authorized text representation), only after a successful read.
Authentication failure, wrong owner, malformed input, unavailable event, storage
failure and other tools expose no new block. Invalid/unavailable clock samples
omit the block without breaking successful reads. No input fields, identity,
receipts or keys are added to metrics and no logs/state writes are added.
Choice remains disabled at public MCP in this lite build; it still rejects before
read and receives no timing. The common success wrapper does not enable it.

The offline analyzer accepts this optional sibling at top level alongside timing.
Old six-field timing input still works unchanged. Project only those blocks and
provenance; never feed a full read response. It validates exact names, numeric
bounds and interval consistency, and outputs the monotonic subintervals plus
`pre_read_other_ms` (entry-to-read minus outer-owner lookup). It also reports
callback acceptance→MCP entry as an **observed wall-clock difference**, without
inventing cross-invocation clock alignment. Absolute entry timestamps are not
printed. No wall-clock difference is subtracted from a monotonic interval to
manufacture a queue estimate.

After an explicitly reviewed compatible update and an agreed original read:
compare callback→MCP-entry (cross-invocation wall clocks, qualify uncertainty) with
entry→read, outer owner and read-call (one monotonic invocation). A large outer
lookup is evidence to profile that query; a large entry→read remainder includes
body arrival/parsing/checks. A large pre-entry gap still requires platform/tool
transport trace boundaries before assigning queue/model-start time. No current
live value for this new block exists; no blind latency optimization was made.

## Follow-up with deployed minimal timing (2026-11-25)

The operator subsequently reported four original reads after installing minimal
Receiver instrumentation. This supersedes the earlier absence of live boundary
values; it does not verify that the full PR was deployed:

| Sample | Callback accepted → MCP entry, observed ms | Reported in-Receiver ms |
| --- | ---: | ---: |
| 1 | 10290 | 76 |
| 2 | 11315 | 60 |
| 3 | 9935 | 42 |
| 4 | 13445 | 89 |

One observation split the external interval into 4529 ms before the automation
last-run marker, 5346 ms from that marker to the read invocation, and approximately
415 ms from invocation to MCP entry. These are approximate wall-clock comparisons,
not queue/model-start/network traces. Four samples do not establish a percentile
or a cause. The measured large interval precedes handleMcp; optimizing its owner
lookup cannot directly remove that interval.

Read-only inspection of the existing automation through supported peek found
that its instructions already require read as the first work action and preserve
shared conversation context and event order. The detailed run/result were absent
and delivery status unknown; that does not mean no run occurred. Accessible
subscription/automation schemas expose no batching window, execution profile or
priority control. The run-in-current-thread option is not documented as a latency
control. No configuration was changed.

The [official MCP Events documentation](https://developers.openai.com/plugins/build/mcp-events)
describes asynchronous processing after HTTP 2xx and possible grouping of events
by task batching settings. It does not establish that batching caused these
observations or document a fast-dispatch control available through these tools.
Changing thread/context or using an unrelated API service tier would not be a
verified compatible optimization. No runtime speed fix is justified by this trace.

### Separate message-date interval

The reported roughly four seconds from Telegram message.date to callback start
belongs to an earlier segment. The analyzer now accepts optional
`telegram_message_date_s`, a nonnegative safe integer in Unix seconds, alongside
the existing projection. It reports `message_date_to_callback_start_observed_ms`,
`message_date_resolution_ms: 1000` and `pre_callback_components_measured: false`.
Missing callback start yields null. Negative differences remain visible; no clock
alignment is assumed. The Telegram clock is separate from the Receiver clock;
second precision alone is not a complete error bound. The platform/Receiver clock
bound supplied for marker comparisons does not bound this Telegram comparison.

Source review shows ingress persists an admitted native inbox item and immediately
calls delivery continuation. Continuation's time budget limits additional work;
it is not a fixed sleep. Relay checks, terminal repairs/reconciliation, per-scope
FIFO, leases and retry eligibility precede delivery. Their contribution has not
been measured. Removing these protections would risk order and correctness.
Receiver callback-start timing is before signedPost, so it includes callback
preflight rather than measuring socket start. Stored received_at has second
precision and is after admission; native created_at is also not an ingress trace.
Existing exposed timestamps cannot isolate Telegram transport, runtime activation,
admission, queue wait and signed Receiver ingress within this earlier segment.

### Minimal next diagnostic / unsent escalation

Use one next naturally occurring, explicitly coordinated original event; create
no synthetic owner traffic. Preserve only numeric projected timing, original-read
provenance and clock-bound qualifications. Request through an authorized private
support path a correlated trace of callback receipt, effective batching/rate
admission, dispatch/run start, read-tool invocation and tool transport ingress.
Ask whether a supported configurable dispatch mode preserves the same conversation
context, FIFO/deduplication and authenticated owner/topic routing. The last-run
marker alone cannot answer this. This repository task sends no escalation.

Investigate the earlier segment separately: first determine whether supported
runtime observability exposes arrival/admission and first relay-attempt boundaries.
If unavailable, propose a separately reviewed numeric-only monotonic measurement
for that invocation, returned only through an authorized diagnostic path, before
adding it. Do not scrape raw pending payloads or infer those boundaries from
created_at. Keep Telegram date precision and cross-clock uncertainty explicit.
Until those boundaries exist, neither the four-second interval nor the larger
pre-MCP interval supports attributing a specific delay to repository code.
