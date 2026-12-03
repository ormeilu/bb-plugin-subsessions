import { randomUUID } from "node:crypto";
import { cliCommand, defineCli, type BbPluginApi, type PluginAgentToolResult } from "@get-bb/plugin-sdk";
import {
  APPROVAL_FORM, MAX_MESSAGE, PLUGIN_ID, approvalValue, decisionSchema, messageSchema,
  permissionMode, proposalSchema, statusSchema, threadId, type Proposal,
} from "./protocol.ts";

const proposeTool = "subsessions_propose";
const statusTool = "subsessions_status";
const messageTool = "subsessions_message";
const decisionTool = "subsessions_decision";
const pageSize = 20;

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
type Execution = { providerId: string; model?: string; reasoningLevel?: string };
type Decision = { id: string; workerId: string; controllerId: string; message: string };

const input = (text: string) => [{ type: "text" as const, text, mentions: [] }];
const link = (id: string) => `@thread:${id}`;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const toolError = (text: string): PluginAgentToolResult => ({ content: [{ type: "text", text }], isError: true });

function bounded(text: string, limit = MAX_MESSAGE): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[Open the thread for the full text.]`;
}

function isWorker(thread: Pick<Thread, "originPluginId">): boolean {
  return thread.originPluginId === PLUGIN_ID;
}

function parseSessionOptions(assignments: readonly string[]) {
  return Object.fromEntries(assignments.map((assignment) => {
    const separator = assignment.indexOf("=");
    const key = assignment.slice(0, separator).trim();
    const value = assignment.slice(separator + 1);
    if (separator < 1 || !key || !value) throw new Error("Use --option <id>=<value>.");
    return [key, value === "true" ? true : value === "false" ? false : value];
  }));
}

function workerPrompt(controllerId: string, proposal: Proposal) {
  return [
    `You are a delegated BB subsession. Your controller is ${link(controllerId)}.`,
    "Work within this assignment. Ask the controller with subsessions_decision before an architectural choice, scope change, or other consequential action. End your turn and wait for its answer before acting on that decision.",
    "Use subsessions_message for coordination. In your final reply summarize what you did, evidence or test results, and remaining blockers. The controller reviews and integrates the result.",
    `Assignment: ${proposal.task}`,
    ...(proposal.context ? [`Context from the controller: ${proposal.context}`] : []),
  ].join("\n\n");
}

export default function plugin(bb: BbPluginApi) {
  const threads = bb.sdk.threads;
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE decisions (
      id TEXT PRIMARY KEY,
      workerId TEXT NOT NULL UNIQUE,
      controllerId TEXT NOT NULL,
      message TEXT NOT NULL
    )`,
    "CREATE INDEX decisions_controller ON decisions(controllerId)",
    "CREATE TABLE fork_reports (threadId TEXT PRIMARY KEY, completedSeq INTEGER NOT NULL)",
  ]);
  const findDecision = db.prepare<[string], Decision>("SELECT * FROM decisions WHERE id = ?");
  const workerDecision = db.prepare<[string], Decision>("SELECT * FROM decisions WHERE workerId = ?");
  const saveDecision = db.prepare<[Decision]>(
    "INSERT INTO decisions (id, workerId, controllerId, message) VALUES (@id, @workerId, @controllerId, @message)",
  );
  const deleteDecision = db.prepare<[string]>("DELETE FROM decisions WHERE id = ?");
  const deleteWorkerDecisions = db.prepare<[string]>("DELETE FROM decisions WHERE workerId = ?");
  const deleteControllerDecisions = db.prepare<[string]>("DELETE FROM decisions WHERE controllerId = ?");
  const deleteDetachedDecision = db.prepare<[string, string]>(
    "DELETE FROM decisions WHERE workerId = ? AND controllerId = ?",
  );
  const lastForkReport = db.prepare<[string], { completedSeq: number }>(
    "SELECT completedSeq FROM fork_reports WHERE threadId = ?",
  );
  const rememberForkReport = db.prepare<[string, number]>(
    `INSERT INTO fork_reports (threadId, completedSeq) VALUES (?, ?)
     ON CONFLICT(threadId) DO UPDATE SET completedSeq = max(completedSeq, excluded.completedSeq)`,
  );
  const deleteForkReport = db.prepare<[string]>("DELETE FROM fork_reports WHERE threadId = ?");
  const delivering = new Set<string>();
  const reporting = new Set<string>();

  async function liveThread(id: string, signal?: AbortSignal) {
    const thread = await threads.get({ threadId: id, signal });
    if (thread.archivedAt !== null || thread.deletedAt !== null) {
      throw new Error(`Thread ${id} is archived or deleted.`);
    }
    return thread;
  }

  function controllerOf(thread: Thread): string {
    if (!isWorker(thread)) return thread.id;
    if (thread.parentThreadId) return thread.parentThreadId;
    throw new Error("This subsession has no controller. Reattach it to its original BB parent to continue coordination.");
  }

  function belongsTo(thread: Pick<Thread, "originPluginId" | "id" | "parentThreadId" | "projectId">, controllerId: string, projectId: string) {
    return thread.projectId === projectId && (
      thread.id === controllerId || (isWorker(thread) && thread.parentThreadId === controllerId)
    );
  }

  function send(from: string, to: string, text: string, mode: "auto" | "queue-if-active" = "auto") {
    return threads.send({ threadId: to, senderThreadId: from, originPluginId: PLUGIN_ID, input: input(text), mode });
  }

  async function status(caller: Thread, options: { offset?: number; thread_id?: string }, signal?: AbortSignal) {
    const controllerId = controllerOf(caller);
    const list = await threads.list({
      projectId: caller.projectId, parentThreadId: controllerId, originPluginId: PLUGIN_ID,
      archived: false, includeHidden: true, limit: pageSize, offset: options.offset ?? 0, signal,
    });
    const subsessions = list.map((thread) => {
      const decision = workerDecision.get(thread.id);
      return {
        threadId: thread.id, title: thread.title ?? thread.titleFallback,
        provider: thread.providerId, status: thread.runtime.displayStatus,
        pendingDecision: decision ? { id: decision.id, message: bounded(decision.message, 800) } : null,
      };
    });
    let latestReply;
    if (options.thread_id !== undefined) {
      const target = await liveThread(options.thread_id, signal);
      if (!belongsTo(target, controllerId, caller.projectId)) throw new Error("That thread is outside this subsession team.");
      const { output } = await threads.output({ threadId: target.id, signal });
      latestReply = {
        threadId: target.id, text: output === null ? null : bounded(output),
        pendingDecision: workerDecision.get(target.id) ?? null,
      };
    }
    return {
      controllerId, callerId: caller.id, subsessions, latestReply,
      nextOffset: list.length === pageSize ? (options.offset ?? 0) + pageSize : null,
    };
  }

  async function launch(controller: Thread, proposal: Proposal, execution: Execution, signal?: AbortSignal) {
    if (controller.environmentId === null) throw new Error("The controller has no workspace.");
    const environment = proposal.workspace === "worktree"
      ? {
          type: "host" as const,
          hostId: (await bb.sdk.environments.get({ environmentId: controller.environmentId, signal })).hostId,
          workspace: {
            type: "managed-worktree" as const,
            baseBranch: proposal.base_ref ? { kind: "named" as const, name: proposal.base_ref } : { kind: "default" as const },
          },
        }
      : { type: "reuse" as const, environmentId: controller.environmentId };
    signal?.throwIfAborted();
    const child = await threads.spawn({
      projectId: controller.projectId, parentThreadId: controller.id, parentNotifications: "auto",
      title: proposal.title, visibility: "visible", environment,
      ...execution,
      ...(proposal.service_tier && { serviceTier: proposal.service_tier }),
      ...(proposal.permission_mode && { permissionMode: proposal.permission_mode }),
      ...(proposal.session_options && { sessionOptions: proposal.session_options }),
      input: input(workerPrompt(controller.id, proposal)), senderThreadId: controller.id,
    });
    return { threadId: child.id, link: link(child.id), status: child.status };
  }

  async function checkLaunch(controller: Thread, proposal: Proposal, signal?: AbortSignal) {
    if (isWorker(controller)) return { error: "A subsession cannot delegate. Ask the controller to add another subsession." };
    if (!controller.canSpawnChild || controller.environmentId === null) {
      return { error: "This thread needs a ready workspace and permission to add a child thread in BB." };
    }
    const providerId = proposal.provider ?? controller.providerId;
    const providers = await bb.sdk.providers.list({ environmentId: controller.environmentId, signal });
    const provider = providers.find((candidate) => candidate.id === providerId);
    if (!provider?.available) return { error: `BB provider ${providerId} is unavailable.` };
    const parentOptions = providerId === controller.providerId && (!proposal.model || !proposal.reasoning_level)
      ? await threads.defaultExecutionOptions({ threadId: controller.id, signal })
      : null;
    const model = proposal.model ?? parentOptions?.model;
    const reasoningLevel = proposal.reasoning_level ?? parentOptions?.reasoningLevel;
    return { execution: {
      providerId,
      ...(model && { model }),
      ...(reasoningLevel && { reasoningLevel }),
    } satisfies Execution };
  }

  bb.agents.registerTool({
    name: proposeTool,
    description: "Show the user a delegation proposal. If approved, start a new BB session linked to this controller, using the supplied assignment and context as its first message.",
    presentation: { label: { pending: "Proposing delegation", completed: "Reviewed delegation proposal" } },
    parameters: proposalSchema,
    async execute(proposal, ctx) {
      try {
        const controller = await liveThread(ctx.threadId, ctx.signal);
        const checked = await checkLaunch(controller, proposal, ctx.signal);
        if (checked.error !== undefined) return toolError(checked.error);
        const { execution } = checked;
        const answer = await bb.ui.requestInput({
          threadId: controller.id,
          rendererId: APPROVAL_FORM,
          title: "Delegate to a subsession",
          payload: { proposal, ...execution },
          timeoutMs: 30 * 60 * 1_000,
          describeSubmission(value) {
            const parsed = approvalValue.safeParse(value);
            return { title: parsed.success && parsed.data.approved ? "Delegation approved" : "Delegation declined" };
          },
        }, { signal: ctx.signal });
        if (answer.outcome === "cancelled") return json({ status: "cancelled", reason: answer.reason });
        if (!approvalValue.parse(answer.value).approved) return json({ status: "declined" });
        ctx.signal.throwIfAborted();
        const current = await liveThread(controller.id, ctx.signal);
        if (current.environmentId !== controller.environmentId || current.providerId !== controller.providerId || isWorker(current) || !current.canSpawnChild) {
          return json({ status: "stale proposal", reason: "The source workspace, provider, or ability to add a child changed. Propose again." });
        }
        ctx.signal.throwIfAborted();
        return json(await launch(current, proposal, execution, ctx.signal));
      } catch (error) {
        // After the form opens, a normal result reaches the controller even if its turn ended.
        return json({ status: "delegation failed", reason: errorText(error) });
      }
    },
  });

  bb.agents.registerTool({
    name: statusTool,
    description: "List this controller's subsessions, their BB statuses and outstanding decisions. Optionally read one latest reply.",
    parameters: statusSchema,
    async execute(options, ctx) {
      const caller = await liveThread(ctx.threadId, ctx.signal);
      return json(await status(caller, options, ctx.signal));
    },
  });

  bb.agents.registerTool({
    name: messageTool,
    description: "Send a coordination message to a subsession, its controller, or a sibling with the same controller. Starts or steers a BB turn.",
    parameters: messageSchema,
    async execute({ to, message }, ctx) {
      const sender = await liveThread(ctx.threadId, ctx.signal);
      const controllerId = controllerOf(sender);
      const recipient = await liveThread(to === "controller" ? controllerId : to, ctx.signal);
      if (recipient.id === sender.id || !belongsTo(recipient, controllerId, sender.projectId)) {
        return toolError("Choose a different member of your subsession team.");
      }
      ctx.signal.throwIfAborted();
      const role = sender.id === controllerId ? "controller" : "subsession";
      const response = await send(sender.id, recipient.id, `[Subsessions: ${role} ${link(sender.id)}]\n\n${message}`);
      return json({ threadId: recipient.id, delivery: response.delivery });
    },
  });

  async function resolveDecision(caller: Thread, action: "approve" | "revise", id: string | undefined, message: string, signal?: AbortSignal) {
    if (!id) throw new Error("Specify the decision ID to resolve.");
    const decision = findDecision.get(id);
    if (!decision || decision.controllerId !== caller.id) throw new Error("No pending decision with this ID belongs to this controller.");
    const worker = await liveThread(decision.workerId, signal);
    if (!belongsTo(worker, caller.id, caller.projectId) || !isWorker(worker)) {
      throw new Error("The requesting subsession is no longer attached to this controller.");
    }
    if (delivering.has(id) || !findDecision.get(id)) throw new Error("This decision is already being resolved or is no longer pending.");
    signal?.throwIfAborted();
    delivering.add(id);
    try {
      const verdict = action === "approve" ? "approved" : "revisions requested";
      const response = await send(caller.id, worker.id,
        `[Subsessions: ${verdict} by controller ${link(caller.id)}]\nDecision ID: ${id}\n\n${message}`, "queue-if-active");
      deleteDecision.run(id);
      return { decisionId: id, verdict, delivery: response.delivery };
    } finally {
      delivering.delete(id);
    }
  }

  bb.agents.registerTool({
    name: decisionTool,
    description: "A subsession requests a decision and pauses the affected work. Only its controller can approve or ask for revisions.",
    parameters: decisionSchema,
    async execute({ action, decision_id, message }, ctx) {
      const caller = await liveThread(ctx.threadId, ctx.signal);
      const controllerId = controllerOf(caller);
      if (action === "request") {
        if (controllerId === caller.id) return toolError("Only a subsession can request a controller decision.");
        const existing = workerDecision.get(caller.id);
        if (existing) return json({ decisionId: existing.id, status: "already waiting for controller" });
        const id = randomUUID();
        ctx.signal.throwIfAborted();
        saveDecision.run({ id, workerId: caller.id, controllerId, message });
        try {
          const response = await send(caller.id, controllerId,
            `[Subsessions: decision requested by ${link(caller.id)}]\nDecision ID: ${id}\n\n${message}\n\nReview the request and use ${decisionTool} to approve it or ask for revisions. Escalate to the user if the decision is outside your mandate.`);
          return json({ decisionId: id, status: "waiting for controller", delivery: response.delivery });
        } catch (error) {
          return json({ decisionId: id, status: "saved; notification failed", error: errorText(error), instruction: "The controller can read the request via subsessions_status. Pause this decision and send the controller a coordination message if available." });
        }
      }

      try {
        return json(await resolveDecision(caller, action, decision_id, message, ctx.signal));
      } catch (error) {
        return toolError(errorText(error));
      }
    },
  });

  bb.agents.configure((ctx) => ({
    tools: ctx.origin.pluginId === PLUGIN_ID ? [statusTool, messageTool, decisionTool] : [proposeTool, statusTool, messageTool, decisionTool],
    skills: [PLUGIN_ID],
  }));

  function isLinkedFork(thread: Thread): thread is Thread & { parentThreadId: string } {
    return isWorker(thread) && thread.originKind === "fork" && thread.parentThreadId !== null && thread.archivedAt === null;
  }

  async function relayFork(thread: Thread, note: string) {
    // BB relays lifecycle outcomes for new subsessions. Older subsessions created as forks still need this relay.
    if (!isLinkedFork(thread)) return false;
    try {
      await send(thread.id, thread.parentThreadId, `[Subsessions: ${link(thread.id)}]\n${note}`);
      return true;
    } catch (error) {
      bb.log.warn(`Could not relay fork status for ${thread.id}: ${errorText(error)}`);
      return false;
    }
  }

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    if (!isLinkedFork(thread) || lastAssistantText === null || workerDecision.get(thread.id) || reporting.has(thread.id)) return;
    reporting.add(thread.id);
    try {
      const [completed] = await threads.events.list({ threadId: thread.id, order: "desc", limit: "1", types: ["turn/completed"] });
      // Idle also fires when the fork finishes loading history, whose events retain their original timestamps.
      if (!completed || completed.createdAt < thread.createdAt || completed.seq <= (lastForkReport.get(thread.id)?.completedSeq ?? 0)) return;
      const relayed = await relayFork(thread, `The subsession finished a turn. Review its reply and follow up only if needed.\n\n${bounded(lastAssistantText)}`);
      if (relayed) rememberForkReport.run(thread.id, completed.seq);
    } finally {
      reporting.delete(thread.id);
    }
  });
  bb.events.on("thread.failed", async ({ thread, error }) => {
    await relayFork(thread, `The subsession failed. ${bounded(error ?? "Open its thread to see the failure.")}`);
  });
  bb.events.on("interaction.pending", async ({ thread }) => {
    await relayFork(thread, "The subsession is waiting on a BB interaction. Open its thread to inspect it.");
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    deleteWorkerDecisions.run(thread.id);
    deleteControllerDecisions.run(thread.id);
    deleteForkReport.run(thread.id);
  });
  bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }) => {
    if (previousParentThreadId) deleteDetachedDecision.run(thread.id, previousParentThreadId);
  });

  bb.cli.register(defineCli({
    name: PLUGIN_ID,
    summary: "Start, inspect, and coordinate subsessions for the current BB thread",
    commands: {
      decide: cliCommand({
        summary: "Resolve a subsession decision from its controller thread",
        positionals: [{ name: "id", description: "Pending decision ID", required: true }],
        options: {
          action: { type: "enum", values: ["approve", "revise"], description: "Approve the request or ask for revisions", required: true },
          message: { type: "string", description: "Decision and rationale", required: true },
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run({ positionals, options }, ctx) {
          const id = threadId.safeParse(ctx.threadId);
          if (!id.success) throw new Error("Run this command inside the controller's BB thread.");
          const { decision_id, message } = decisionSchema.parse({ action: options.action, decision_id: positionals.id, message: options.message });
          const caller = await liveThread(id.data, ctx.signal);
          const result = await resolveDecision(caller, options.action, decision_id, message, ctx.signal);
          return { exitCode: 0, stdout: options.json ? json(result) : `${result.decisionId}  ${result.verdict}  ${result.delivery}` };
        },
      }),
      start: cliCommand({
        summary: "Start a subsession when the user explicitly requests a launch",
        options: {
          thread: { type: "string", description: "Controller thread ID. Defaults to the current thread" },
          title: { type: "string", description: "Short title for the subsession", required: true },
          task: { type: "string", description: "Assignment and expected result, up to 4,000 characters", required: true },
          context: { type: "string", description: "Additional context, up to 4,000 characters" },
          workspace: { type: "enum", values: ["shared", "worktree"], default: "shared", description: "Share the checkout or start a separate Git worktree" },
          provider: { type: "string", description: "BB provider ID. Defaults to the controller's provider" },
          model: { type: "string", description: "Exact model ID. Defaults to the controller's model on the same provider" },
          "reasoning-level": { type: "string", aliases: ["effort"], description: "Effort ID (also --effort). Defaults to the controller's effort on the same provider" },
          "service-tier": { type: "string", description: "Service tier ID for the target model" },
          "permission-mode": { type: "enum", values: permissionMode.options, description: "BB permission mode for the subsession" },
          option: { type: "string", repeatable: true, placeholder: "id=value", description: "Set a provider session option. Use true or false for toggles" },
          "base-ref": { type: "string", description: "Base branch or ref for a separate worktree" },
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run({ options }, ctx) {
          const id = threadId.safeParse(options.thread ?? ctx.threadId);
          if (!id.success) throw new Error("Use a BB thread or supply --thread <thread-id>.");
          const proposal = proposalSchema.parse({
            title: options.title, task: options.task, context: options.context,
            workspace: options.workspace, provider: options.provider, model: options.model, base_ref: options["base-ref"],
            reasoning_level: options["reasoning-level"], service_tier: options["service-tier"],
            permission_mode: options["permission-mode"],
            session_options: options.option?.length ? parseSessionOptions(options.option) : undefined,
          });
          const controller = await liveThread(id.data, ctx.signal);
          const checked = await checkLaunch(controller, proposal, ctx.signal);
          if (checked.error !== undefined) throw new Error(checked.error);
          ctx.signal?.throwIfAborted();
          const result = await launch(controller, proposal, checked.execution, ctx.signal);
          return {
            exitCode: 0,
            stdout: options.json ? json(result) : `${result.link}  ${result.status}`,
          };
        },
      }),
      status: cliCommand({
        summary: "List linked subsessions for the current thread",
        options: {
          thread: { type: "string", description: "Inspect this BB thread instead of the current thread" },
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run({ options }, ctx) {
          const id = threadId.safeParse(options.thread ?? ctx.threadId);
          if (!id.success) return { exitCode: 1, stderr: "Use a BB thread or supply --thread <thread-id>." };
          const team = await status(await liveThread(id.data, ctx.signal), {}, ctx.signal);
          if (options.json) return { exitCode: 0, stdout: json(team) };
          const lines = [`Controller: ${link(team.controllerId)}`];
          for (const session of team.subsessions) {
            lines.push(`${link(session.threadId)}  ${session.status}  ${session.title ?? session.provider}`);
            if (session.pendingDecision) lines.push(`  Decision pending: ${session.pendingDecision.id}`);
          }
          if (team.subsessions.length === 0) lines.push("No linked subsessions.");
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),
    },
  }));
}
