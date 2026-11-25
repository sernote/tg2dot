# Pre-Receiver dispatch: unsent diagnostic brief

Reviewed 2026-11-25. This brief is prepared for private platform support; it has
not been sent. It contains no owner identifiers, message bodies or credentials.

## Observation and unanswered question

Four operator-reported original reads measured 10290, 11315, 9935 and 13445 ms
from callback acceptance to Receiver handleMcp entry. Reported in-Receiver times
were 76, 60, 42 and 89 ms. One observed split was 4529 ms to the automation
last-run marker, 5346 ms onward to the read invocation, and approximately 415 ms
to MCP entry. Cross-clock differences are approximate. Last-run is not model
start. These samples cannot establish p95 or identify queue time.

Which platform phase accounts for the pre-entry interval, and is there a supported
way to reduce that phase within the existing dot conversation and subscription?

## Repository and supported-interface evidence

- Callback payload contains event references/type, not message text, attachments
  or conversation history. Reducing attachment processing cannot remove this gap.
- The callback retry backoff only applies to eligible failed deliveries, not a
  successful first callback followed by delayed MCP read.
- Actual MCP regression holds callback settlement open while authorized read
  succeeds. No delivery lock, outgoing fetch or callback-completion prerequisite
  exists in that read path. This excludes that dependency, not platform waiting.
- Current automation already says to read the event as its first work action.
  Reinspection still returns no detailed last-run/result trace and unknown
  delivery status. Those missing fields do not establish success or failure.
- The available subscribe/update/peek interfaces expose no effective batch window,
  dispatch priority, model-start trace or context-preparation duration.

## Minimal correlated platform trace requested

For one existing original event, return phase durations and their definitions,
using a single monotonic trace where possible. Mark absent phases unavailable:

| Boundary / span | What it distinguishes | Compatible action if confirmed |
| --- | --- | --- |
| Webhook receipt → batch release | Effective grouping/debounce delay | Supported smaller window, only with preserved serialization/order |
| Batch release → run admitted | Capacity or concurrency waiting | Platform scheduling remedy preserving the same conversation |
| Run admitted → context ready | Context loading/compaction/setup | Platform reuse/cache optimization without dropping context |
| Context ready → read-tool invocation | Model/tool selection or intervening actions | Identify actual extra steps; remove only proven redundant work |
| Tool invocation → MCP entry | Tool dispatch, policy/auth/network/gateway phases | Fix the demonstrated transport phase, retaining authorization |

Also state whether another turn was active and whether events were coalesced;
boolean/count metadata is sufficient. Do not request hidden reasoning, message
content, token text, receipts, credentials or complete prompts. If private
correlation requires an identifier, use an existing supported handle through the
authorized support channel, not the public repository. Ask for the exact scope of
invocation timing (before/after action review and transport). Do not assume any
of these phases occurred merely because they are listed here.

## Validation before accepting a proposed speed change

Keep the existing thread, subscription, signed owner/topic checks and immutable
event IDs. Use local synthetic tests for order, duplicate/retry, delayed earlier
event and terminal fences. If a supported platform setting is offered, document
its semantics and obtain separate authorization to change production settings.
Then compare naturally occurring, coordinated original events with known idle/busy
state; do not fabricate owner traffic. Observe whether one run groups multiple
events. Compare like states and report individual samples before claiming savings.
Verify context continuity, no overtaking or duplicate replies, and status only
after actual read. A separate thread with copied instructions is not proof that
the same context was preserved.

## Sources and limits

[OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
documents asynchronous receipt, possible batching and potentially out-of-order
events. It does not specify an available low-latency setting for this automation.
The linked [MCP draft](https://github.com/modelcontextprotocol/ext-events/blob/main/docs/design-sketch-proposal.md)
also discusses other transports, but a draft transport is not evidence that the
installed ChatGPT integration supports it or that it removes scheduling delay.

[Tasks and memory](https://learn.chatgpt.com/docs/dots/tasks-and-memory)
explains that a new task receives selected context and its own conversation,
not automatically every dot conversation. Thus creating an independent fast
worker is not a verified context-preserving substitution.

[Controls](https://learn.chatgpt.com/docs/dots/controls) documents Activity review
and action checks. It does not expose their duration in the current peek result.
Neither action review nor context loading is a confirmed cause here. No checks
were disabled. No runtime change or speedup is claimed by this investigation.
