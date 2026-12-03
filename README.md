# BB Subsessions

A BB agent can propose handing off a focused assignment to a visible child thread. The user approves the proposal in the composer's **Start subsession** card. The parent stays in charge of the overall task and decisions that affect it.

## Use it

Ask an agent something like “Propose a subsession to review this design in Claude Code. Keep implementation and integration here.” Open a child from BB's thread sidebar or by its `@thread:…` link. You can steer it directly from its conversation.

For an explicit launch, use `bb subsessions start --title "Review the design" --task "Read the design and report gaps."` from a BB thread. It starts a new child session in the same checkout by default. Run `bb subsessions start --help` for launch options.

A subsession uses the controller's provider, model and effort by default. On another provider, BB resolves omitted values for that provider. An agent can set `provider`, `model`, `reasoning_level`, `service_tier`, `permission_mode` and `session_options` in `subsessions_propose`. The approval card shows the chosen settings. The CLI has `--provider`, `--model`, `--reasoning-level` (also `--effort`), `--service-tier`, `--permission-mode` and repeatable `--option id=value`. Use `bb provider models` to check the model's available values.

| Capability | How it works |
| --- | --- |
| Context | Each subsession starts with an empty conversation. Its first message contains the assignment and any context the controller supplies. |
| Workspace | A shared checkout sees current files, including uncommitted edits. A separate managed Git worktree starts from the specified ref or the project's default branch. |
| Coordination | `subsessions_message` uses BB's message delivery. Controller, children and siblings in the same team can pass updates while work runs and reopen an idle session. |
| Decisions | A worker calls `subsessions_decision` to ask about a consequential choice. The controller alone can resolve that request through the plugin. The response is queued for the worker. Decision requests survive plugin reloads in BB's plugin database. A decision controls the delegated workflow. Provider permissions and workspace access continue to follow BB settings. |
| Results | BB relays turn outcomes for new subsessions. The plugin still relays replies, errors and pending interactions for previously created forks. `subsessions_status` can also read a team member's latest reply. The parent reviews and integrates the work. |

Use `bb subsessions status --thread <thread-id>` to see the team and its open decisions. Omit `--thread` inside BB. The plugin needs providers that can use BB's plugin tools.

## Implementation references

Claude Code's agent teams use separate agent sessions with a lead, peer messaging and plan approval. This plugin uses BB's native child threads, agent messaging and Git worktrees to support that workflow in BB.

- [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams)
- [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)
- [BB agent orchestration](https://getbb.app/guides/orchestrate-coding-agents)

## Install

Search for **Subsessions** in BB Community, or install the release directly.

```sh
bb plugin install git:https://github.com/ormeilu/bb-plugin-subsessions.git@v0.3.0
```

In v0.2.0, remove `--mode` from existing `bb subsessions start` commands. Each launch starts a new session.

## Develop from a checkout

```sh
npm ci --include=dev
npm run check
npm test
bb plugin build .
bb plugin install . --yes
```

MIT license. The BB scaffold license is retained in `THIRD_PARTY_NOTICES.md`.
