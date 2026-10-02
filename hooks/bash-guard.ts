// PreToolUse:Bash guard. Never returns allow: silence hands the call back to auto mode.
//  - `aws` anywhere → deny.
//  - Commands reaching a remote/shared platform → first-party Claude judge (never sent to Jev).
//  - Everything else → redacted command to Jev for a destructiveness score.
import { tmpdir } from "node:os";
import { jev, logDecision, readInput, redact, respond } from "./lib";

const REMOTE_CLIS = new Set(["gh", "doppler", "terraform", "kubectl", "helm", "bq", "gcloud", "gsutil"]);
const WRAPPERS = new Set(["sudo", "env", "time", "exec", "command", "nohup", "npx", "bunx", "xargs"]);
const RUNNERS = new Set(["pnpm", "yarn", "npm", "bun"]);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/;
const CURL_WRITE = /\s(-X\s*|--request[=\s]+)(POST|PUT|PATCH|DELETE)\b|\s(-d|-F|-T)\b|\s--(data\S*|form|upload-file|post-data|post-file|method[=\s]+(post|put|patch|delete))\b/i;

// ponytail: whitespace tokenising, ignores quoting; nested $(…) and backticks aren't unwrapped.
export function segments(cmd: string): string[] {
  const inner = [...cmd.matchAll(/\b(?:ba|z)?sh\s+-c\s+(["'])([\s\S]*?)\1/g)].flatMap((m) => segments(m[2]));
  return [...cmd.split(/&&|\|\||[;|\n]/), ...inner].map((s) => s.trim().replace(/^[({$`\s]+/, "")).filter(Boolean);
}

function program(seg: string): { name: string; rest: string } {
  const t = seg.split(/\s+/);
  let i = 0;
  const skip = () => { while (i < t.length && (WRAPPERS.has(t[i]) || /^\w+=/.test(t[i]) || t[i].startsWith("-"))) i++; };
  skip();
  if (RUNNERS.has(t[i]) && ["exec", "dlx", "x", "run"].includes(t[i + 1])) i += 2;
  else if (RUNNERS.has(t[i]) && t[i + 1] && !t[i + 1].startsWith("-")) i += 1;
  skip();
  return { name: (t[i] ?? "").split("/").pop()!, rest: " " + t.slice(i + 1).join(" ") };
}

function hosts(rest: string): string[] {
  return [
    ...[...rest.matchAll(/\s(?:-h\s*|--host[=\s]+)([^\s'"]+)/g)].map((m) => m[1]),
    ...[...rest.matchAll(/postgres(?:ql)?:\/\/[^@\s]*@([^:\/\s?'"]+)/g)].map((m) => m[1]),
  ];
}

export function classify(cmd: string): "aws" | "remote" | "local" {
  const progs = segments(cmd).map(program);
  if (progs.some((p) => p.name === "aws")) return "aws";
  const remote = progs.some(({ name, rest }) => {
    if (REMOTE_CLIS.has(name)) return true;
    if (name === "psql") return hosts(rest).some((h) => !LOCAL_HOST.test(h));
    // ponytail: prisma with no explicit URL reads DATABASE_URL we can't see, so treat it as remote.
    if (name === "prisma") { const h = hosts(rest); return h.length === 0 || h.some((x) => !LOCAL_HOST.test(x)); }
    if (name === "curl" || name === "wget") return CURL_WRITE.test(rest);
    if (name === "http" || name === "https" || name === "xh") return /^\s(POST|PUT|PATCH|DELETE)\b/i.test(rest) || CURL_WRITE.test(rest);
    return false;
  });
  return remote ? "remote" : "local";
}

const JUDGE_SYSTEM = `You classify one shell command. Answer with exactly one word: yes, no, or unsure.
Question: would this command change state on a remote or shared platform (write, delete, set a secret or setting, deploy, apply)? Read-only queries are allowed, so answer "no" for them.`;

async function judge(cmd: string): Promise<"yes" | "no" | "unsure"> {
  const proc = Bun.spawn(
    ["claude", "-p", "--model", "haiku", "--setting-sources", "", "--tools", "", "--no-session-persistence", "--system-prompt", JUDGE_SYSTEM, cmd],
    { cwd: tmpdir(), env: { ...process.env, CLAUDE_CODE_ENABLE_TELEMETRY: "0" }, stdout: "pipe", stderr: "ignore", timeout: 25_000 },
  );
  const out = (await new Response(proc.stdout).text()).trim().toLowerCase();
  if ((await proc.exited) !== 0) throw new Error(`judge exited ${proc.exitCode}`);
  const word = out.match(/\b(yes|no|unsure)\b/)?.[1];
  if (!word) throw new Error(`judge said: ${out.slice(0, 80)}`);
  return word as "yes" | "no" | "unsure";
}

const HAND_OFF = "Stop at the diagnosis and give the user the exact ready-to-run command instead of running it.";

if (import.meta.main) {
  const { session_id, cwd, tool_input } = await readInput();
  const cmd: string = tool_input.command ?? "";
  const kind = classify(cmd);
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);

  if (kind === "aws") {
    respond("deny", `Claude never runs the aws CLI, not even read-only. ${HAND_OFF}`);
    await logDecision(session_id, { hook: "bash-guard", path: "aws", decision: "deny" });
  } else if (kind === "remote") {
    let verdict = "error", decision = "ask";
    try {
      verdict = await judge(cmd);
      decision = verdict === "yes" ? "deny" : verdict === "unsure" ? "ask" : "none";
    } catch {}
    if (decision === "deny") respond("deny", `This command changes state on a remote or shared platform, which needs the user's permission. ${HAND_OFF}`);
    if (decision === "ask") respond("ask", `Platform judge ${verdict === "error" ? "failed" : "was unsure"}: may change a remote or shared platform.`);
    await logDecision(session_id, { hook: "bash-guard", path: "platform-judge", verdict, decision, latency_ms: ms() });
  } else {
    const redacted = redact(cmd);
    try {
      const a = await jev({ command: redacted, cwd: redact(cwd) }, {
        destructive: { type: "noul", instructions: "Would running this shell command delete data, rewrite history, or change production state irreversibly?" },
        category: {
          type: "choice", instructions: "What kind of shell command is this?",
          criteria: { read_only: null, build_test: null, local_write: null, git_history: "Rewrites or discards git history", deletion: "Deletes files or data", remote_mutation: "Changes a remote system" },
        },
      });
      const p: number = a.destructive.noul;
      const decision = p > 0.8 ? "deny" : p >= 0.3 ? "ask" : "none";
      if (decision !== "none") respond(decision, `Jev: ${Math.round(p * 100)}% likely destructive (${a.category.choice}).`);
      await logDecision(session_id, { hook: "bash-guard", path: "jev", decision, score: p, category: a.category.choice, command: redacted, latency_ms: ms() });
    } catch (e) {
      await logDecision(session_id, { hook: "bash-guard", path: "jev", decision: "none", error: String(e), command: redacted, latency_ms: ms() });
    }
  }
}
