# Temporary response status

The Sender exposes `telegram_response_status` with the signed `receipt` and
an `action` of `begin`, `keep`, or `end`. Begin and keep accept an optional
`kind` of `draft` or `typing`. Use optional plain `text` only for a draft.
End requires `reason` of `waiting` or `finished`.

## Remaining status budget

Typing has a 5000 ms lease and a 4000 ms minimum refresh interval. If begin takes
4000 ms after reserving the lease, only 1000 ms remains when the native result is
constructed. Previously callers received only the nominal five-second lifetime;
waiting another four seconds misses the lease. Replayed begin also returned the
nominal lifetime without the remaining budget.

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
The native ⚡ reaction records queue admission. The 👀 reaction follows reading the event and starting its response indication.

