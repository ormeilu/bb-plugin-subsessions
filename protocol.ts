import { z } from "zod";

export const PLUGIN_ID = "subsessions";
export const APPROVAL_FORM = "delegate";
export const MAX_MESSAGE = 4_000;

export const threadId = z.string().regex(/^thr_[a-zA-Z0-9_-]+$/).max(100);
const text = (max: number) => z.string().trim().min(1).max(max);
const modelId = z.string().trim().min(1).max(150);
export const permissionMode = z.enum(["accept-edits", "auto", "full"]);

export const proposalSchema = z.object({
  title: text(120).describe("A short title for one independently actionable assignment"),
  task: text(MAX_MESSAGE).describe("The assignment, boundaries, expected result and checkpoints"),
  context: text(MAX_MESSAGE).optional().describe("Relevant facts from the parent that the worker needs to carry out the assignment"),
  provider: modelId.optional().describe("BB provider ID. Defaults to the controller's provider"),
  model: modelId.optional().describe("Exact model ID. Defaults to the controller's model on the same provider"),
  reasoning_level: modelId.optional().describe("Effort ID for the model. Defaults to the controller's effort on the same provider"),
  service_tier: modelId.optional().describe("Service tier ID for the model, for example default or fast"),
  permission_mode: permissionMode.optional().describe("BB permission mode. Omit to use BB's inherited setting"),
  session_options: z.record(modelId, z.union([z.string().min(1), z.boolean()])).optional()
    .describe("Provider session options keyed by option ID, using the value IDs or booleans listed by bb provider models"),
  workspace: z.enum(["shared", "worktree"]).describe("Use the same checkout or create a separate Git worktree"),
  base_ref: text(255).optional().describe("Base branch or ref for a separate worktree. Defaults to the project default"),
}).superRefine((proposal, ctx) => {
  if (proposal.workspace === "shared" && proposal.base_ref) {
    ctx.addIssue({ code: "custom", path: ["base_ref"], message: "A base ref only applies to a new worktree." });
  }
});

export type Proposal = z.infer<typeof proposalSchema>;

export const approvalPayload = z.object({
  proposal: proposalSchema,
  providerId: modelId,
  model: modelId.optional(),
  reasoningLevel: modelId.optional(),
});
export const approvalValue = z.object({ approved: z.boolean() }).strict();

export const messageSchema = z.object({
  to: z.union([z.literal("controller"), threadId]),
  message: text(MAX_MESSAGE).describe("A finding, question, update, or follow-up instruction"),
});

export const decisionSchema = z.object({
  action: z.enum(["request", "approve", "revise"]),
  decision_id: z.uuid().optional().describe("Required for approve or revise. Use the ID from the request or subsessions_status"),
  message: text(MAX_MESSAGE).describe("Proposed course of action or the controller's decision and rationale"),
}).superRefine((decision, ctx) => {
  if ((decision.action === "request") === (decision.decision_id !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["decision_id"], message: "Supply a decision ID only when approving or requesting revisions." });
  }
});

export const statusSchema = z.object({
  thread_id: threadId.optional().describe("Include the latest reply from this member of the team"),
  offset: z.number().int().min(0).optional().describe("Skip this many child sessions in the list"),
});
