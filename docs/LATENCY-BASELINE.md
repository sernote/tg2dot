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

## Coordinated live canary before deployment of this PR

The coordinating thread supplied one agreed canary on 2026-11-24. No traffic was
created by the repository task. Durations in milliseconds:

| Segment | Observed duration | Scope |
|---|---:|---|
| Callback HTTP | 852 | Receiver HTTP |
| First callback acceptance → read handler start | 12438 | Cross-stage gap, not isolated wake time |
| Read handler | 228 | Server processing |
| Read tool wall | 671 | Tool invocation through return |
| Separate request_status preflight | 3946 | Tool wall |
| Read return → begin invocation | 10545 | Includes preflight and orchestration |
| Begin | 9008 / 3647 | Wall / Sender processing |
| Keep | 4975 / 1867 | Wall / Sender processing |
| Final reply | 8678 / 3131 | Wall / Sender processing |

Telegram accepted reaction, draft, keep and final; actual client visibility was
not confirmed. Wall minus Sender processing is 5361 ms for begin, 3108 ms for
keep and 5547 ms for final. These residuals are not an identified network or
platform defect; the intervening components were not instrumented.

### Remove the redundant caller preflight, retain internal checks

No production state-machine optimization is necessary for a normal first begin.
The public MCP description and agent handoff now explicitly allow direct begin
after the exact event is read and verified. Do not call request_status routinely
just to authorize begin. Known ambiguous outcomes still require diagnosis and
must not be blindly retried. Internal transport reconciliation is retained; this
is not removal of getMe, route admission, signature checks or ownership locks.

Code audit and MCP → native tests establish the relevant boundaries:

- Sender authenticates the owner and checks the active binding and HMAC receipt;
  choice sources are excluded. The caller cannot supply an arbitrary destination.
- The Sender event lock serializes mutations. Native-owned keys retain their
  transport journal and cannot fall through to legacy. Unknown transport outcomes
  remain fenced; internal status reconciliation is not send authority.
- Native validates the management binding and proof, admits the signed route from
  the inbox and topic registry, and acquires its own event lock. Under that lock,
  reply attempts, terminal/expired indications and progress outcomes are checked
  before identity verification and indication calls. Identity/config and lease
  ownership are rechecked before effects. Legacy performs corresponding event
  checks; v2 topics cannot fall through to legacy.
- New MCP cases cover fresh direct begin, existing final, lost reply ACK, waiting,
  finished, local/native locks, lost begin ACK, tampered signature, wrong signed
  owner/topic, closed topic, choice rejection, and a concurrent in-flight final.
  Rejected cases issue no additional Telegram API call; fresh cases run begin
  without an extra status operation. Existing legacy and native lifecycle tests
  cover the equivalent fences and failed/ambiguous progress.

The atomic guarantee is serialization of same-event operations and durable
outcome checks, not a distributed transaction across topic configuration and
Telegram. Route admission and remote API delivery cannot be made one ACID
transaction by adding a preceding read-only status. No global atomicity or
cancellation of an already in-flight API is claimed.

### Isolated saving, not a post-change measurement

Removing the separate preflight eliminates one serial tool invocation. Its
observed cost in this canary was 3946 ms. Holding every other duration constant,
the read-to-begin interval would be 10545 − 3946 = 6599 ms. This is a counterfactual
for this single run, not a measured after-result, guaranteed saving, or percentile.
The remaining 6599 ms is uninstrumented orchestration, not proven platform delay.
The 12438 ms callback-to-read gap is untouched and must not be counted as saved.
No change to begin/keep/final execution speed is claimed. A coordinated follow-up
canary with direct begin and client observations is needed to verify the saving.

## Follow-up: delay before first read

The canary's 12438 ms gap was further observed as 6663 ms to an automation last-run
marker and 5775 ms from that marker to read-handler start. This is not a model-start
or queue trace. The handler's 228 ms excludes Receiver MCP parsing and its outer
owner lookup, so the entire gap cannot yet be assigned outside this repository.
A real MCP test confirms read does not await callback settlement; a synthetic slow
outer lookup demonstrates the timing blind spot. An offline strict-whitelist CLI
analyzes the existing timing projection without creating traffic or storing first
reads. See [pre-read diagnosis and escalation plan](PRE-READ-DIAGNOSTICS.md).

The next additive step is now implemented in this PR: successful authorized reads
include receiver_mcp_invocation_v1 timing at handleMcp entry plus monotonic
pre-handler, outer-owner and read-call intervals. This is not gateway ingress and
has not been deployed. Existing timing remains unchanged, and the analyzer accepts
the optional new block. See PRE-READ-DIAGNOSTICS.md and UPGRADE.md for precise scopes
and the unverified installation-specific update prerequisites.
