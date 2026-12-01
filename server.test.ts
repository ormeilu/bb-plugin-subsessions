import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.ts";

const controller = makeThreadResponse({
  id: "thr_controller", projectId: "proj_team", environmentId: "env_shared",
  providerId: "codex", canSpawnChild: true,
});
const worker = makeThreadResponse({
  ...controller, id: "thr_worker", parentThreadId: controller.id, originPluginId: "subsessions",
});
const sibling = makeThreadResponse({ ...worker, id: "thr_sibling" });
const unrelated = makeThreadResponse({ ...controller, id: "thr_unrelated" });
const nativeFork = makeThreadResponse({
  ...worker, parentThreadId: null, id: "thr_fork", originKind: "fork", sourceThreadId: controller.id,
});
const proposal = { title: "Review the parser", task: "Inspect the parser and report defects.", mode: "fork", workspace: "shared" };
const provider = { available: true, capabilities: { supportsFork: true } };

type Thread = typeof controller;

function setup(t: TestContext) {
  const threads = new Map([controller, worker, sibling, unrelated].map((thread) => [thread.id, thread]));
  let latestCompletion = { createdAt: nativeFork.createdAt - 1, seq: 1 };
  let host = createFakePluginHost({
    pluginId: "subsessions",
    agentSkillIds: ["subsessions"],
    sdk: {
      providers: { list: async () => [{ id: "codex", ...provider }, { id: "claude-code", ...provider }] },
      threads: {
        get: async ({ threadId }) => {
          const thread = threads.get(threadId);
          assert.ok(thread);
          return thread;
        },
        list: async (args) => [...threads.values()].filter((thread) => thread.parentThreadId === args?.parentThreadId),
        fork: async () => {
          threads.set(nativeFork.id, nativeFork);
          return nativeFork;
        },
        spawn: async () => worker,
        update: async ({ threadId, parentThreadId }) => {
          const before = threads.get(threadId);
          assert.ok(before);
          const updated = { ...before, parentThreadId: parentThreadId ?? null };
          threads.set(threadId, updated);
          return updated;
        },
        send: async () => ({ ok: true, delivery: "sent", messageSequence: 1 }),
        wait: async () => ({ matched: true }),
        events: { list: async () => [latestCompletion] },
      },
    },
  });
  plugin(host.bb);
  t.after(() => host.harness.lifecycle.dispose());
  const call = (name: string, args: unknown, thread: Thread = controller) =>
    host.harness.behavior.callAgentTool(`subsessions_${name}`, args, { threadId: thread.id, projectId: thread.projectId });
  const callsTo = (path: string) => host.harness.inspection.sdk.callsTo(`threads.${path}`);
  async function reload() {
    host = await host.harness.lifecycle.reload(plugin);
  }
  function completeForkTurn() {
    latestCompletion = { createdAt: nativeFork.createdAt + 1, seq: latestCompletion.seq + 1 };
  }
  return { harness: host.harness, threads, call, callsTo, reload, completeForkTurn };
}

function parseResult(result: unknown) {
  assert.equal(typeof result, "string");
  return JSON.parse(result as string);
}

function assertToolError(result: unknown) {
  assert.ok(result && typeof result === "object" && "isError" in result);
  assert.equal(result.isError, true);
}

test("a declined proposal cannot launch a session", async (t) => {
  const { harness, call, callsTo } = setup(t);
  const pending = call("propose", proposal);
  await setImmediate();
  const [form] = harness.inspection.pendingInteractions;
  assert.equal(form.threadId, controller.id);
  assert.deepEqual(form.payload, { providerId: "codex", proposal });
  assert.equal(callsTo("fork").length, 0);
  harness.behavior.submitInteraction(form.id, { approved: false });
  assert.equal(parseResult(await pending).status, "declined");
  assert.equal(callsTo("fork").length, 0);
  assertToolError(await call("propose", proposal, worker));
});

test("a fresh session carries the brief to the chosen provider and uses the selected ref", async (t) => {
  const { harness, call, callsTo } = setup(t);
  const pending = call("propose", {
    ...proposal, mode: "fresh", provider: "claude-code", model: "sonnet", workspace: "worktree",
    base_ref: "refs/heads/topic", context: "The grammar is in src/grammar.ts.",
  });
  await setImmediate();
  harness.behavior.submitInteraction(harness.inspection.pendingInteractions[0].id, { approved: true });
  assert.equal(parseResult(await pending).threadId, worker.id);
  const [[request]] = callsTo("spawn") as Array<[{
    providerId: string; model: string; parentThreadId: string; originPluginId: string;
    environment: unknown; input: Array<{ text: string }>;
  }]>;
  assert.equal(request.providerId, "claude-code");
  assert.equal(request.model, "sonnet");
  assert.equal(request.parentThreadId, controller.id);
  assert.equal(request.originPluginId, "subsessions");
  assert.deepEqual(request.environment, {
    type: "host", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "refs/heads/topic" } },
  });
  assert.match(request.input[0].text, /src\/grammar\.ts/);
  await harness.behavior.emitThreadEvent("thread.idle", { thread: worker, lastAssistantText: "Fresh child results are relayed by BB." });
  assert.equal(callsTo("send").length, 0);
});

test("the native fork is linked before dispatch and its result is routed to the controller", async (t) => {
  const { harness, threads, call, callsTo, completeForkTurn } = setup(t);
  const pending = call("propose", proposal);
  await setImmediate();
  harness.behavior.submitInteraction(harness.inspection.pendingInteractions[0].id, { approved: true });
  assert.equal(parseResult(await pending).threadId, nativeFork.id);
  const calls = harness.inspection.sdk.calls;
  assert.deepEqual(calls.map((call) => call.path).filter((path) => /^threads\.(fork|update|wait|send)$/.test(path)),
    ["threads.fork", "threads.update", "threads.wait", "threads.send"]);
  assert.match(JSON.stringify(callsTo("fork")), /"sourceThreadId":"thr_controller"/);
  assert.match(JSON.stringify(callsTo("send")), /Inspect the parser/);
  const linkedFork = threads.get(nativeFork.id);
  assert.ok(linkedFork);
  assert.equal(linkedFork.parentThreadId, controller.id);
  await harness.behavior.emitThreadEvent("thread.idle", { thread: linkedFork, lastAssistantText: "Inherited reply." });
  assert.equal(callsTo("send").length, 1);
  completeForkTurn();
  await harness.behavior.emitThreadEvent("thread.idle", { thread: linkedFork, lastAssistantText: "Found one defect." });
  assert.match(JSON.stringify(callsTo("send").at(-1)), /Found one defect/);
  assert.match(JSON.stringify(callsTo("send").at(-1)), /"threadId":"thr_controller"/);
  await harness.behavior.emitThreadEvent("thread.idle", { thread: linkedFork, lastAssistantText: "Found one defect." });
  assert.equal(callsTo("send").length, 2);
});

test("the controller and siblings can message their team; unrelated threads cannot", async (t) => {
  const { call, callsTo } = setup(t);
  assert.equal(parseResult(await call("message", { to: sibling.id, message: "Check the grammar." }, worker)).threadId, sibling.id);
  assert.equal(parseResult(await call("message", { to: "controller", message: "The grammar checks out." }, worker)).threadId, controller.id);
  assertToolError(await call("message", { to: unrelated.id, message: "Out of scope" }, worker));
  assertToolError(await call("message", { to: worker.id, message: "Out of scope" }, unrelated));
  assert.equal(callsTo("send").length, 2);
});

test("decisions survive reload and only their controller can resolve them", async (t) => {
  const { reload, call, callsTo } = setup(t);
  const request = { action: "request", message: "May I remove the obsolete grammar rule?" };
  const { decisionId } = parseResult(await call("decision", request, worker));
  assert.equal(parseResult(await call("decision", request, worker)).decisionId, decisionId);
  await reload();
  const status = parseResult(await call("status", {}));
  assert.equal(status.subsessions.find((child: { threadId: string }) => child.threadId === worker.id).pendingDecision.id, decisionId);
  const resolution = { action: "revise", decision_id: decisionId, message: "Keep the rule and document its deprecated status." };
  assertToolError(await call("decision", resolution, sibling));
  assertToolError(await call("decision", resolution, unrelated));
  assert.equal(parseResult(await call("decision", resolution)).verdict, "revisions requested");
  assert.match(JSON.stringify(callsTo("send").at(-1)), /queue-if-active/);
  assertToolError(await call("decision", resolution));
});

test("a workspace change invalidates a proposal awaiting user approval", async (t) => {
  const { harness, threads, call, callsTo } = setup(t);
  const pending = call("propose", proposal);
  await setImmediate();
  threads.set(controller.id, { ...controller, environmentId: "env_changed" });
  harness.behavior.submitInteraction(harness.inspection.pendingInteractions[0].id, { approved: true });
  assert.equal(parseResult(await pending).status, "stale proposal");
  assert.equal(callsTo("fork").length, 0);
});

test("an explicit CLI launch forks and attaches to the invoking BB thread", async (t) => {
  const { harness, threads, callsTo } = setup(t);
  const result = await harness.behavior.runCli([
    "start", "--title", proposal.title, "--task", proposal.task, "--json",
  ], { threadId: controller.id });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(parseResult(result.stdout).threadId, nativeFork.id);
  assert.equal(threads.get(nativeFork.id)?.parentThreadId, controller.id);
  assert.equal(callsTo("send").length, 1);
  assert.equal(harness.inspection.pendingInteractions.length, 0);
});
