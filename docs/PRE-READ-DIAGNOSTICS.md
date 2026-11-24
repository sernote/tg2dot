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
It also injects 5775 ms into the outer owner lookup: this produces 5775 ms before
the recorded read start and zero handler time. That is a coverage demonstration,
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
4. If platform traces are unavailable, propose a separately reviewed additive
   ingress timestamp/monotonic duration on successful authenticated read responses.
   No such production instrumentation or deployment is included here. Measure
   outer-owner DB time before proposing a query optimization; retain all checks.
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
