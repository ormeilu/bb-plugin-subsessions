## Delegate from a thread

Give an agent a focused assignment and keep the rest of the task in the parent thread. When the parent proposes a subsession, its approval card shows the task, provider, and workspace. An explicit launch can also use `bb subsessions start`.

## Pick the context and workspace

Forking carries over conversation history with the same provider and model. A fresh session starts from a brief and can use another configured BB provider or model. Share the current checkout for work that needs its files or choose a separate Git worktree for isolated changes.

## Coordinate the work

Subsessions appear under their parent in BB's thread list, with a count beside the disclosure control. The parent and its subsessions can exchange updates. A subsession can pause a decision and ask its parent to approve the proposal or request a revision. The parent receives the results and decides how to integrate them.

## Requirements

Use BB 0.50 or later and a provider with BB plugin tools. Forking also requires provider support for session forking. Provider accounts and usage limits apply. The plugin uses BB's threads, agent tools, and local plugin storage.
