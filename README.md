# BB Subsessions

A BB agent can propose handing off a focused assignment to a visible child thread. The user approves the proposal in the composer's **Start subsession** card. The parent stays in charge of the overall task and decisions that affect it.

## Use it

Ask an agent something like “Propose a subsession to review this design in Claude Code. Keep implementation and integration here.” For a conversation branch, ask it to fork the current session and assign one part of the task to the fork. Open a child from BB's thread sidebar or by its `@thread:…` link. You can steer it directly from its conversation.

For an explicit launch, use `bb subsessions start --title "Review the design" --task "Read the design and report gaps."` from a BB thread. By default it forks that thread in the same checkout. Run `bb subsessions start --help` for provider and workspace options.

| Capability | How it works |
| --- | --- |
| Context | A native fork inherits the provider and model. A fresh session accepts a different provider or model and starts with the brief shown in the approval card. Context from the controller's current turn belongs in that brief, since the inherited BB timeline ends with completed turns. |
| Workspace | A shared checkout sees current files, including uncommitted edits. A separate managed Git worktree starts from the specified ref or the project's default branch. |
| Coordination | `subsessions_message` uses BB's message delivery. Controller, children and siblings in the same team can pass updates while work runs and reopen an idle session. |
| Decisions | A worker calls `subsessions_decision` to ask about a consequential choice. The controller alone can resolve that request through the plugin. The response is queued for the worker. Decision requests survive plugin reloads in BB's plugin database. A decision controls the delegated workflow. Provider permissions and workspace access continue to follow BB settings. |
| Results | BB relays turn outcomes for fresh children. The plugin relays replies, errors and pending interactions for forks. `subsessions_status` can also read a team member's latest reply. The parent reviews and integrates the work. |

Use `bb subsessions status --thread <thread-id>` to see the team and its open decisions. Omit `--thread` inside BB. The plugin needs providers that can use BB's plugin tools. Native history forks also depend on the source provider's fork support.

## Implementation references

Claude Code's `/branch` creates an independent conversation from the existing history. Its agent teams add a lead, peer messaging and plan approval. BB already provides persistent threads, native forks, agent messaging and Git worktrees. This plugin adds a delegation proposal and an explicit decision exchange to those primitives, using native BB threads for the transcript and sidebar.

- [Claude Code session branching](https://code.claude.com/docs/en/sessions#branch-a-session)
- [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams)
- [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)
- [BB agent orchestration](https://getbb.app/guides/orchestrate-coding-agents)

## Install

Search for **Subsessions** in BB Community, or install the release directly.

```sh
bb plugin install git:https://github.com/ormeilu/bb-plugin-subsessions.git@v0.1.0
```

## Develop from a checkout

```sh
npm ci --include=dev
npm run check
npm test
bb plugin build .
bb plugin install . --yes
```

MIT license. The BB scaffold license is retained in `THIRD_PARTY_NOTICES.md`.
