// PreToolUse:Agent router. Jev picks the subagent's model tier, overriding any explicit or frontmatter model.
// Low confidence bumps one tier up, never down. On any error the call passes through unchanged.
import { jev, logDecision, readInput, redact } from "./lib";

const TIERS = ["haiku", "sonnet", "opus"] as const;

const { session_id, tool_input } = await readInput();
const t0 = performance.now();
try {
  const a = await jev(
    { subagent_type: tool_input.subagent_type ?? "general-purpose", description: tool_input.description, prompt: redact(String(tool_input.prompt ?? "")).slice(0, 20_000) },
    {
      tier: {
        type: "choice", instructions: "Which model tier should handle this delegated task?",
        criteria: {
          haiku: "Mechanical work: lookups, searches, formatting, single-file edits",
          sonnet: "Multi-file changes, known patterns, tests, moderate research",
          opus: "Architecture, debugging, ambiguous specs, deep review",
        },
      },
    },
  );
  const { choice, confidence } = a.tier;
  const i = TIERS.indexOf(choice);
  const model = TIERS[confidence < 0.75 ? Math.min(i + 1, 2) : i];
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...tool_input, model } } }));
  await logDecision(session_id, { hook: "agent-router", choice, confidence, model, requested: tool_input.model ?? "", latency_ms: Math.round(performance.now() - t0) });
} catch (e) {
  await logDecision(session_id, { hook: "agent-router", error: String(e), latency_ms: Math.round(performance.now() - t0) });
}
