# Receiver timing reference

Successful authorized reads expose `timing` and optionally `mcp_timing`.
These are diagnostic boundaries, not proof that the model consumed the response
or that Telegram displayed a status. Repeated reads have new timestamps and
cannot reconstruct the original read.

## Platform dispatch limitation

The connector does not control the platform dispatch delay between acceptance of
an MCP event and the first read invocation. No fast-start setting is exposed by
the currently available supported interfaces; the exact internal stage responsible
for that delay has not been established. Immediate read/working status is therefore
not guaranteed: status must follow actual reading, not callback acceptance.
Delay before the callback begins and time spent sending replies are separate
segments and must be measured independently.

## MCP invocation scope

`mcp_timing.scope` is `receiver_mcp_invocation_v1`:

| Field | Boundary |
| --- | --- |
| `entry_at_ms` | Wall-clock milliseconds at handleMcp entry, before parsing/auth, after synchronous URL routing |
| `entry_to_read_start_ms` | Monotonic interval from entry to read-helper invocation |
| `outer_owner_lookup_ms` | Monotonic interval around the outer owner DB lookup only |
| `read_handler_call_ms` | Monotonic interval around the read-helper await |
| `entry_to_read_return_ms` | Monotonic interval from entry to helper return, before result serialization |

Intervals include time awaiting dependencies; they are not DB CPU measurements.
They are rounded to milliseconds, with up to 1 ms sum discrepancy. Coarse clocks
can produce zero. Entry is not edge arrival or platform dispatch. The read helper
performs its own independent authorization and subscription checks.

The old `timing` contract is unchanged. The optional block appears only on
successful authorized reads, including their normal text representation. Failures
and other tools do not expose it. Invalid clock samples omit the block. Choice
remains disabled in the public lite MCP endpoint. No diagnostic logs or state
writes are added.

## Offline analysis

```sh
node tools/analyze-pre-read-timing.mjs < /local/private-timing-only.json
```

Provide only the following projection, never a full tool result, message body,
receipt, attachment or credential. Input is limited to 8192 bytes. Unknown fields
and malformed values produce a fixed error without echoing input. The tool has no
network access and emits durations/qualifiers rather than absolute timestamps.

Required fields:

- `timing`: the six fields `scope`, `callback_attempt_started_at_ms`,
  `callback_response_at_ms`, `first_callback_accepted_at_ms`, `read_started_at_ms`,
  `read_finished_at_ms`; scope must be `receiver_delivery_and_read_handler`.
  Callback fields may be null when unavailable; timestamps are nonnegative safe
  integer milliseconds.
- `read_observation`: `original`, `repeat` or `unknown`. Use original only with
  independent provenance; the tool cannot verify that assertion.

Optional fields:

- `mcp_timing`: the complete block described above. Interval consistency is checked.
- `automation_last_run_at_ms` with `marker_event_match` (`confirmed` or
  `unconfirmed`): only a confirmed marker within an original observed read window
  can split that window. Last-run metadata is not model-start time and may have
  been replaced by another event.
- `platform_receiver_clock_bound_ms`: independently established nonnegative clock
  difference bound, at most 86400000; null/omitted means unknown, not zero.
- `telegram_message_date_s`: nonnegative safe integer Unix seconds. Produces a
  separate message-date-to-callback-start interval and reports 1000 ms resolution.
  Telegram clock uncertainty is separate from the platform/Receiver clock bound.

Missing callback timestamps yield unavailable intervals. Negative wall-clock
changes remain visible. Cross-invocation wall-clock differences are not a
monotonic distributed trace. The analyzer never attributes a gap to queue time,
model startup or client visibility. Callback start precedes signed-request
preflight, rather than marking socket start.

Compare callback acceptance to MCP entry separately from the monotonic in-Receiver
intervals. A large outer-owner interval motivates profiling that lookup; a large
entry-to-read remainder includes body arrival/parsing/checks. A pre-entry gap
requires supported platform dispatch/transport observations to attribute it.
Do not skip owner checks, recreate subscriptions or move conversations to diagnose
latency. Preserve event order, deduplication and signed routes during any approved
live validation. See [UPGRADE.md](UPGRADE.md) before changing an existing installation.
