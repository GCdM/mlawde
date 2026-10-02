// Shared helpers for the PreToolUse hooks: Jev client, redaction, OTLP decision log.

export type HookInput = {
  session_id: string;
  cwd: string;
  tool_name: string;
  tool_input: Record<string, any>;
};

export const readInput = async (): Promise<HookInput> => JSON.parse(await Bun.stdin.text());

export function respond(decision: "ask" | "deny", reason: string) {
  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason },
  }));
}

const home = process.env.HOME ?? "";

// ponytail: best-effort pattern list, misses secrets without a recognisable shape (e.g. a bare positional password).
export function redact(s: string): string {
  let out = s
    .replace(/(\w+:\/\/)[^\s\/@]+@/g, "$1<redacted>@")
    .replace(/(^|\s)([A-Za-z_]\w*)=("[^"]*"|'[^']*'|\S+)/g, "$1$2=<redacted>")
    .replace(/(--?(?:password|passwd|token|secret|api[-_]?key|auth)[=\s]+)("[^"]*"|'[^']*'|\S+)/gi, "$1<redacted>")
    .replace(/(\s-p)(\S+)/g, "$1<redacted>")
    .replace(/\b(bearer|basic)\s+[^\s"']+/gi, "$1 <redacted>")
    .replace(/\b(sk-[\w-]{10,}|gh[pousr]_\w{20,}|xox[abprs]-[\w-]+|AKIA[0-9A-Z]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, "<redacted>")
    .replace(/[A-Za-z0-9+_=-]{32,}/g, "<redacted>");
  if (/\b(select|insert|update|delete|where)\b/i.test(out)) out = out.replace(/'[^']*'/g, "'<redacted>'");
  return home ? out.replaceAll(home, "~") : out;
}

let apiKey: string | undefined;
function jevKey(): string {
  apiKey ??= Bun.spawnSync(["security", "find-generic-password", "-s", "typesafe-jev", "-w"]).stdout.toString().trim();
  if (!apiKey) throw new Error("no typesafe-jev key in Keychain");
  return apiKey;
}

export async function jev(state: unknown, questions: Record<string, unknown>): Promise<Record<string, any>> {
  const res = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    headers: { Authorization: `Bearer ${jevKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "jev-latest", state, questions }),
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) throw new Error(`jev ${res.status}: ${await res.text()}`);
  return (await res.json()).answers;
}

// One OTLP log record per decision, into the same OpenObserve stream as Claude Code's own events.
export async function logDecision(sessionId: string, attrs: Record<string, string | number | boolean>) {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return;
  const headers: Record<string, string> = { "Content-Type": "application/json", "stream-name": "claude_code" };
  for (const kv of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",").filter(Boolean)) {
    const i = kv.indexOf("=");
    headers[kv.slice(0, i).trim()] = decodeURIComponent(kv.slice(i + 1).trim());
  }
  const attributes = Object.entries({ event_name: "jev_decision", session_id: sessionId, ...attrs })
    .map(([key, v]) => ({ key, value: typeof v === "number" ? { doubleValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: v } }));
  const body = {
    resourceLogs: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "jev-hooks" } }] },
      scopeLogs: [{ logRecords: [{ timeUnixNano: String(Date.now() * 1e6), body: { stringValue: "jev_decision" }, attributes }] }],
    }],
  };
  await fetch(`${endpoint}/v1/logs`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(1000) })
    .catch(() => {});
}
