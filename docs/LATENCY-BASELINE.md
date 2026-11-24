# Delivery and temporary-status baseline

Baseline: main `b910574`, local Codex Cloud, Node 24.22.3. No live Telegram
messages, production changes, subscription changes, or owner impersonation.

## What was measured

The existing authenticated entry point is exercised by
`sender/tests/serverless-e2e.test.mjs`: MCP `tools/call` with a synthetic signed
receipt → transport journal → current native project source → native endpoint →
synthetic Telegram API. Five new message keys use the active native route after
fixture bootstrap. Project reads, VM startup and SQLite work are real local work;
network and Telegram rendering are not. Injected API delays are getMe 10 ms,
reaction 30 ms, draft 20 ms. Reaction and draft overlap.

| Local stage, milliseconds | Before median (min–max) | After median (min–max) |
|---|---:|---:|
| MCP entry to identity API | 21.94 (11.00–25.57) | 19.83 (14.88–24.14) |
| Identity API to reaction launch | 11.40 (10.65–12.01) | 11.29 (11.23–11.92) |
| Reaction to draft launch gap | 0.03 (0.03–0.08) | 0.03 (0.03–0.11) |
| Reaction launch to MCP return | 31.31 (31.19–31.89) | 30.55 (30.30–31.07) |
| Entire begin tool | 64.98 (54.07–67.52) | 61.43 (56.57–66.46) |

These small samples establish a reproducible fixture baseline, **not a speedup**.
The change adds budget accounting, not faster networking. The measured status path
already overlaps reaction and draft; the identity check remains a prerequisite.
Each invocation reads current native sources after cutover (five reads for five
begins). Caching those sources or skipping identity checks is not part of this fix.

Reproduce the local sample, after generating the bundle:

```sh
node sender/scripts/build-serverless-bundle.mjs
node --experimental-vm-modules --disable-warning=ExperimentalWarning --test \
  --test-name-pattern='local stage baseline' sender/tests/serverless-e2e.test.mjs
```

Diagnostics contain only fixed stage names, durations and counts. No text, receipt,
chat, topic, URL, credential, or attachment is recorded by this benchmark.

## Confirmed defect and bounded fix

Typing has a 5000 ms lease and a 4000 ms minimum refresh interval. If begin takes
4000 ms after reserving the lease, only 1000 ms remains when the native result is
constructed. Previously callers received only the nominal five-second lifetime;
waiting another four seconds misses the lease. Replayed begin also returned the
nominal lifetime without the remaining budget. Two new tests failed on main for
missing remaining-budget fields before the fix.

Begin, replay, throttled keep and successful keep now report `expires_in_ms` and
`refresh_after_ms` from the existing timestamps. Both runtimes use the same bounded
calculation; the MCP transport accepts only integer expiry budgets 0–30000 ms.
No lease is restarted and no extra Telegram request is added. The fields describe
the runtime snapshot, not a new lifetime starting when the caller receives them.
`expires_after_seconds` remains the nominal kind lifetime for compatibility.
Transport and caller scheduling consume additional time: subtract elapsed time
conservatively (the whole tool duration is a safe overestimate). Do not refresh
when no budget remains. A zero refresh delay means eligible now, not permission to
refresh an expired lease or retry an ambiguous outcome.

`ok`, `thinking` and `read_indication` still describe recorded API outcomes. A late
acknowledgement may be successful with zero remaining lease. It must not be treated
as evidence of currently visible status. Expired begin/keep still cannot restart;
final response remains separate. Draft text updates inside the throttle window
remain unapplied and must not be described as displayed.

## Lifecycle and read semantics

Read the exact event through `read_bridge_message` first. For long work call begin
promptly after actually reading and verifying the event, before unrelated work.
For a ready short response, send the final response directly without a separate
reaction/draft. Never mark a callback acceptance as dot having read the message.

During active work, renew before expiry using the budget; no background animation
or automatic replay loop is added. While waiting for the owner, call end(waiting).
End is a terminal local fence and performs no Telegram call. It prevents future
refreshes but does not prove immediate visual removal. Existing drafts/typing
fade according to the client/API lifetime; actual disappearance requires a client
observation. The read reaction is separate from the temporary working indicator.
Final reservation fences late statuses before sending. A tool/API failure retains
its known or ambiguous outcome; neither end nor elapsed time bypasses that fence.
Choice receipts retain their existing exclusions from begin/keep/end.

## Read-only live observations supplied by the coordinating thread

On 2026-11-24 the coordinating thread reported the five latest Receiver callback
HTTP durations: 1190, 1122, 5341, 1214, 1196 ms (median 1196; range 1122–5341).
All were accepted on their first attempt. Repeated read-only reads of those same
events took 56, 59, 69, 67, 88 ms inside the server handler (median 67; range 56–88).
These are supplied live observations, not measurements generated by this local
benchmark. They are neither full read-tool durations nor the original moments
when the agent read those events. Two original events with replies were `sent`
with indication `finished`; three supplements had no reply. This does not by
itself identify a defect or authorize additional replies.

Five points do not establish p95 or the cause of the 5341 ms outlier. The callback
segment is larger than the repeated read-handler segment in this sample; the
unmeasured platform/agent gap prevents calling either the dominant end-to-end
bottleneck. No message contents, event identifiers or receipts are retained here.

## What remains unmeasured; minimum coordinated live check

This coding task did not generate live Telegram traffic. Beyond the supplied
callback and repeated-read samples above, Telegram ingress, relay network, platform
queue, agent wake/original read delay, real Telegram API RTT, and client rendering
or removal remain unmeasured. No live dominant component or end-to-end SLA is claimed.
Receiver's existing timing test injects a 725 ms callback and a 20000 ms wait to
read: it verifies attribution, not observed production performance. HTTP callback
acceptance and authenticated read-handler return are distinct; even the latter
alone does not prove when the model actually consumed the result.

With owner coordination, use two owner-authored messages in a chosen existing
verified topic: one requiring a ready short answer, then one requesting real work
lasting over 35 seconds and a clarification. After the waiting state, the owner
can provide one follow-up to complete it. Capture only timestamps and outcomes:

1. Owner send time; Receiver callback attempt/response/first acceptance timestamps.
2. Read-handler start/finish; agent-observed read completion and begin invocation.
3. First reaction/draft visible in the client; first renew and changed draft visible.
4. End(waiting) return and observed disappearance; follow-up read and final visible.
5. Sender tool duration and sent/ambiguous outcome for each actual call.

Keep clock domains explicit; Telegram message dates have second resolution and
client/server clock offsets can invalidate naive subtraction. Derive callback
latency within Receiver and tool latency within Sender; report cross-clock gaps
with that uncertainty. Collect multiple coordinated runs before making percentile
claims. Retries, late calls, tool failures, deduplication and ordering are tested
locally, not induced in the owner's private Telegram. Never send tests on the
owner's behalf or enable a scheduler to obtain these measurements.
