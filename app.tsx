import { useState } from "react";
import { definePluginApp, type PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button.tsx";
import { APPROVAL_FORM, approvalPayload } from "./protocol.ts";
import { registerSubsessionSidebar } from "./subsession-sidebar.ts";

function DelegationForm({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const parsed = approvalPayload.safeParse(interaction.payload);

  async function respond(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not submit the response.");
      setBusy(false);
    }
  }

  if (!parsed.success) {
    return <div className="space-y-2 p-3">
      <p>The delegation proposal could not be read.</p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void respond(cancel)}>Dismiss</Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>;
  }

  const { proposal, providerId, model, reasoningLevel } = parsed.data;
  const workspace = proposal.workspace === "shared" ? "Current checkout" : "New Git worktree";
  const execution = [
    `Model: ${model ?? proposal.model ?? "BB default"}`,
    `Effort: ${reasoningLevel ?? proposal.reasoning_level ?? "BB default"}`,
    ...(proposal.service_tier ? [`Service tier: ${proposal.service_tier}`] : []),
    ...(proposal.permission_mode ? [`Permissions: ${proposal.permission_mode}`] : []),
    ...Object.entries(proposal.session_options ?? {}).map(([id, value]) => `${id}=${value}`),
  ];
  return (
    <section aria-label="Delegation proposal" className="space-y-3 px-3 py-2 text-sm">
      <div>
        <p className="font-medium [overflow-wrap:anywhere]">{proposal.title}</p>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {[providerId, workspace, proposal.base_ref].filter(Boolean).join(" · ")}
        </p>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {execution.join(" · ")}
        </p>
      </div>
      <div className="max-h-52 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0} aria-label="Assignment and context">
        <p>{proposal.task}</p>
        {proposal.context && <p className="mt-2 text-muted-foreground">{proposal.context}</p>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void respond(() => submit({ approved: false }))}>Decline</Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => void respond(() => submit({ approved: true }))}>Start subsession</Button>
      </div>
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.pendingInteraction({ id: APPROVAL_FORM, component: DelegationForm });
  registerSubsessionSidebar(app);
});
