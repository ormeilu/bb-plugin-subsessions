---
name: subsessions
description: Propose and coordinate a delegated BB thread, forked from the current conversation or started with a different agent. Use when delegating follow-up work or acting as the controller or worker of a linked subsession.
---

# BB Subsessions

## Controller

When a separate agent would help with an independently actionable part of the task, propose one assignment through `subsessions_propose`. The user sees the assignment, its context, provider and workspace in the composer. The tool returns a waiting notice and later delivers the decision and child thread ID. Wait for that result before proposing the same assignment again. If the user declines, continue within the original request.

When the user explicitly asks to launch a subsession now, use `bb subsessions start --title <title> --task <assignment>`. It creates a linked BB thread immediately and defaults to a native fork in the same checkout. Check `bb subsessions start --help` for provider, context and workspace options.

- Use `mode: "fork"` for the controller's existing provider session. BB handles the native transcript fork. Put facts from the in-progress turn that the worker needs in `context`.
- Use `mode: "fresh"` to choose another provider or model, or to start without conversation history. Include a self-contained brief. Use `bb provider list` and `bb provider models` to find valid IDs when needed.
- Pick `workspace: "shared"` for read-only work or work with explicitly disjoint write scopes. Use `"worktree"` for isolated Git edits. A separate worktree starts from commits and does not include uncommitted changes. Provide `base_ref` when the work needs a particular committed ref.

Define expected output and which choices need review. Continue independent work. Use `subsessions_status` to inspect child status and outstanding decisions. Workers can finish more than one turn. Check the actual result and integrate the work in this thread. When a worker requests a decision, read its argument, decide within the user's mandate, and send `subsessions_decision` with `action: "approve"` or `"revise"` and the request's `decision_id`. Ask the user about choices outside that mandate.

## Worker

Keep work within the assignment. Use `subsessions_message` addressed to `controller` for a finding, blocker, or follow-up, or to a sibling's thread ID from `subsessions_status` for work coordination. A coordination message can start a turn, so only reply when there is new information or a question to answer.

Before acting on a consequential change to the agreed scope or design, call `subsessions_decision` with `action: "request"`. Include the proposal, alternatives and impact. Yield while waiting. The controller's decision arrives in a BB message and can resume your session. Respect the decision and continue with the agreed scope. BB provider permissions still apply.

In your final reply summarize what changed, how you verified it, and any remaining blockers. The controller receives turn results from BB or this plugin. Use the thread ID to reopen a finished session for follow-up.

`bb subsessions status` lists the current team. From a terminal outside a BB thread, pass `--thread <id>`.
