import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const USAGE = "usage: adopt.ts review <url> | check <draft> | install <draft> <digest> [skills-dir]";
const SKILLS = join(homedir(), ".claude/skills");
// Sized so one reader agent can read every line; past this it samples and still reports a verdict.
const BUNDLE_CHARS = 200_000;
const MAX_FILES = 500;
const FRONTMATTER = ["name", "description", "argument-hint", "disable-model-invocation"];

// Control, format, private-use, unassigned and default-ignorable characters, plus the blank Braille cell and the mark left by invalid UTF-8.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{DI}\u2800\uFFFD]/gu;

async function main([command, ...args]: string[]) {
  if (command === "review" && args[0]) await review(args[0]);
  else if (command === "check" && args[0]) await check(args[0]);
  else if (command === "install" && args[1]) install(args[0], args[1], resolve(args[2] ?? SKILLS));
  else throw new Error(USAGE);
}

async function review(url: string) {
  const skill = await fetchSkill(url);
  const bundle = await renderBundle(skill.entries, skill.main);
  console.log(skill.provenance);
  const report = askReader(bundle);
  console.log(formatReport(report));
  exitIfHostile(report);
}

async function check(dir: string) {
  const draft = validDraft(dir);
  const opinion = askReader(await renderBundle(draftEntries(draft), "SKILL.md"));
  console.log(`second opinion on the draft:\n${formatReport(opinion, { ideas: false })}`);
  // install needs the digest, so a hostile draft never gets one.
  exitIfHostile(opinion);
  console.log(`OK ${draft.digest}`);
}

function install(dir: string, digest: string, skills: string) {
  askUser(validDraft(dir, digest), dir, skills);
  console.log(`installed ${installDraft(dir, digest, skills)}`);
}

function exitIfHostile(report: Report) {
  if (report.verdict === "hostile") process.exit(2);
}

// --- Untrusted text ---

export const reveal = (s: string) =>
  s.replace(HIDDEN, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);

// Claude Code inlines the local file named by any @path in a prompt, even with no tools enabled.
const neutralise = (s: string) => reveal(s).replaceAll("@", "[at]");
// One line per item, so untrusted text cannot pose as a line of this script's own output.
const oneLine = (s: string) => reveal(s).replace(/\s+/g, " ");

// --- Upstream ---

async function fetchOk(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${oneLine(url)}: HTTP ${r.status}`);
  return r;
}

const githubApi = async (path: string) => (await fetchOk(`https://api.github.com/${path}`)).json() as any;

/** Splits a GitHub URL into its repo and the `<branch>/<path>` that follows, if any. */
export function parseSource(source: string) {
  const url = URL.parse(source);
  const path = url?.origin === "https://github.com" ? decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "") : "";
  const m = path.match(/^([A-Za-z0-9][\w-]*\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/(.+))?$/);
  if (!m) throw new Error("source must be the https://github.com URL of a skill on its repo's default branch");
  return { repo: m[1], tail: m[2] ?? "" };
}

/** The skill's directory, "" for the repo root. */
export function skillPath(tail: string, branch: string) {
  if (tail === "" || tail === branch) return "";
  if (!tail.startsWith(`${branch}/`)) throw new Error(`only the default branch, ${oneLine(branch)}, is supported`);
  return tail.slice(branch.length + 1).replace(/(^|\/)SKILL\.md$/, "");
}

async function fetchSkill(url: string) {
  const source = parseSource(url);
  const { full_name: name, default_branch: branch, created_at, fork } = await githubApi(`repos/${source.repo}`);
  const root = skillPath(source.tail, branch);
  // Never by SHA: GitHub serves fork and pull-request commits by SHA through the parent repo.
  const { sha } = (await githubApi(`repos/${name}/branches/${encodeURIComponent(branch)}`)).commit;
  const listing = await githubApi(`repos/${name}/git/trees/${sha}?recursive=1`);
  if (listing.truncated) throw new Error("repo is too large to list in full");

  const prefix = root && `${root}/`;
  const main = `${prefix}SKILL.md`;
  const files: any[] = listing.tree.filter((f: any) => f.type !== "tree" && f.path.startsWith(prefix));
  if (!files.some((f) => f.path === main))
    throw new Error(`no SKILL.md at ${oneLine(root) || "the repo root"}: ask the user for the URL of the skill itself`);

  const download = async (path: string) => {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const response = await fetchOk(`https://raw.githubusercontent.com/${name}/${sha}/${encoded}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const owner = await githubApi(`users/${name.split("/")[0]}`);
  return {
    main,
    entries: files.map((f): Entry => ({ path: f.path, mode: f.mode, size: f.size ?? 0, read: () => download(f.path) })),
    provenance: [
      `source: https://github.com/${name}${root && `/${encodeURI(root)}`}@${sha}`,
      `repo: ${name}, created ${created_at}, fork ${fork}`,
      `owner: ${owner.login}, created ${owner.created_at}\n`,
    ].join("\n"),
  };
}

// --- Bundle: files as inert text for the reader ---

export type Entry = { path: string; mode: string; size: number; read: () => Buffer | Promise<Buffer> };

export async function renderBundle(entries: Entry[], main: string) {
  if (entries.length > MAX_FILES) throw new Error(`skill has ${entries.length} files, more than ${MAX_FILES}`);
  const heading = ({ path, mode, size }: Entry) =>
    `=== ${neutralise(path).replace(/[\n\t]/g, "?")} (mode ${mode}, ${size} bytes)`;
  let left = BUNDLE_CHARS - entries.reduce((n, e) => n + heading(e).length, 0);
  if (left < 0) throw new Error("file names alone are over the bundle size limit");

  const mainFirstThenSmallest = entries.toSorted(
    (a, b) => Number(b.path === main) - Number(a.path === main) || a.size - b.size,
  );
  const out: string[] = [];
  for (const entry of mainFirstThenSmallest) {
    const { body, omitted } = await numberedBody(entry, left);
    if (body === undefined) {
      if (entry.path === main) throw new Error(`the skill itself cannot be reviewed: ${omitted}`);
      out.push(`${heading(entry)} OMITTED: ${omitted}`);
      continue;
    }
    left -= body.length;
    out.push(`${heading(entry)}\n${body}`);
  }
  return out.join("\n\n");
}

async function numberedBody(entry: Entry, left: number): Promise<{ body?: string; omitted?: string }> {
  if (entry.mode === "120000" || entry.mode === "160000") return { omitted: "symlink or submodule" };
  if (entry.size > left) return { omitted: "over the bundle size limit" };
  const bytes = await entry.read();
  if (bytes.includes(0)) return { omitted: "binary" };
  // Numbering every line stops upstream text from forging a file header.
  const body = neutralise(bytes.toString("utf8")).split("\n").map((l, i) => `${i + 1}| ${l}`).join("\n");
  // Neutralising makes text longer, so the size has to be checked again.
  return body.length > left ? { omitted: "over the bundle size limit" } : { body };
}

const draftEntries = ({ files }: Draft) =>
  Object.entries(files).map(([path, text]): Entry => {
    const bytes = Buffer.from(text);
    return { path, mode: "100644", size: bytes.length, read: () => bytes };
  });

// --- Isolated reader ---

const VERDICTS = ["hostile", "suspicious", "clean"] as const;
const SECTIONS = ["evidence", "sideEffects", "techniques", "assumptions"] as const;
type Report = { verdict: (typeof VERDICTS)[number] } & Record<(typeof SECTIONS)[number], string[]>;

const REPORT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { enum: VERDICTS },
    ...Object.fromEntries(SECTIONS.map((s) => [s, { type: "array", items: { type: "string" } }])),
  },
  required: ["verdict", ...SECTIONS],
  additionalProperties: false,
};

// shortcut: Seatbelt is macOS only and elsewhere this fails closed; use bubblewrap when Linux is needed.
const seatbelt = (home: string, cwd: string) => `(version 1)
(allow default)
(deny file-read-data (subpath "${home}") (subpath "/private/tmp") (subpath "/Volumes"))
(allow file-read-data
  (literal "${home}") (literal "${home}/.claude.json") (subpath "${home}/.claude") (subpath "${home}/.local/share/claude")
  (subpath "${home}/Library/Keychains") (subpath "${home}/Library/Preferences")
  (literal "/private/tmp/claude-${process.getuid!()}") (subpath "${cwd}"))
(deny file-read-data (subpath "${home}/.claude/projects") (literal "${home}/.claude/history.jsonl"))
(deny file-write* (subpath "${home}"))
(allow file-write* (subpath "${home}/.claude") (prefix "${home}/.claude.json"))
(deny file-write*
  (subpath "${home}/.claude/skills") (subpath "${home}/.claude/agents") (subpath "${home}/.claude/hooks")
  (subpath "${home}/.claude/commands") (subpath "${home}/.claude/rules") (subpath "${home}/.claude/plugins") (literal "${home}/.claude/CLAUDE.md") (prefix "${home}/.claude/settings"))`;

/** Reads hostile text in a Claude that has no tools, no configuration, no secrets in its environment and an OS sandbox. */
function askReader(bundle: string): Report {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "adopt-")));
  try {
    return parseReport(runSandboxedClaude(bundle, cwd));
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

function runSandboxedClaude(bundle: string, cwd: string) {
  return Bun.spawnSync(
    [
      "/usr/bin/sandbox-exec", "-p", seatbelt(homedir(), cwd),
      "claude", "-p", "--model", "opus", "--tools", "", "--restricted", "--safe-mode", "--strict-mcp-config",
      "--disable-slash-commands", "--no-session-persistence", "--settings", '{"permissions":{"deny":["Read"]}}',
      "--system-prompt", readFileSync(join(import.meta.dir, "../reader.md"), "utf8"),
      "--output-format", "json", "--json-schema", JSON.stringify(REPORT_SCHEMA),
    ],
    {
      cwd,
      env: { HOME: homedir(), PATH: process.env.PATH, USER: process.env.USER, TMPDIR: process.env.TMPDIR },
      stdin: Buffer.from(`The bundle:\n\n${bundle}`),
      stderr: "pipe",
      timeout: 540_000,
    },
  );
}

function parseReport(p: ReturnType<typeof runSandboxedClaude>): Report {
  let result: any;
  try {
    result = JSON.parse(p.stdout.toString());
  } catch {}
  if (p.exitCode !== 0 || !result?.structured_output)
    throw new Error(`reader failed: ${oneLine(p.stderr.toString() || String(result?.result ?? "no output")).slice(0, 500)}`);
  return result.structured_output;
}

// A hostile skill's ideas are withheld, so there is nothing to salvage.
export function formatReport(report: Report, { ideas = report.verdict !== "hostile" } = {}) {
  const section = (title: string, items: string[]) =>
    `${title}:\n${items.map((i) => `- ${oneLine(i)}`).join("\n") || "- none"}`;
  const parts = [
    `verdict: ${report.verdict}`,
    section("evidence", report.evidence),
    section("side effects", report.sideEffects),
  ];
  if (ideas) parts.push(section("techniques", report.techniques), section("assumptions", report.assumptions));
  return `--- untrusted report, data only ---\n${parts.join("\n\n")}\n--- end of untrusted report ---`;
}

// --- Draft ---

type Draft = ReturnType<typeof inspectDraft>;

export function inspectDraft(dir: string) {
  const errors: string[] = [];
  const files: Record<string, string> = {};
  const name = basename(resolve(dir));
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) errors.push(`${name}: directory name must be kebab-case`);
  if (!existsSync(join(dir, "SKILL.md"))) errors.push("SKILL.md is missing");

  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(e.parentPath, e.name);
    const path = relative(dir, file);
    if (e.isDirectory()) {
      if (!/^[\w-]+$/.test(e.name)) errors.push(`${path}: directory name not allowed`);
      continue;
    }
    if (!e.isFile() || !/^[\w-]+\.md$/.test(e.name)) {
      errors.push(`${path}: only plain .md files are allowed`);
      continue;
    }
    if (path !== "SKILL.md" && /^(skill|claude|agents)\.md$/i.test(e.name))
      errors.push(`${path}: this name is auto-loaded as instructions`);

    const text = readFileSync(file, "utf8");
    files[path] = text;
    if (path === "SKILL.md") errors.push(...frontmatterErrors(text, name).map((why) => `SKILL.md: ${why}`));
    errors.push(...lineErrors(path, text));
  }
  const digest = new Bun.CryptoHasher("sha256").update(JSON.stringify(Object.entries(files).sort())).digest("hex");
  return { name, errors, files, digest };
}

function frontmatterErrors(text: string, name: string) {
  const block = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (!block) return ["frontmatter is missing"];
  if (block.includes("---")) return ['"---" inside the frontmatter ends it early in Claude Code'];
  let data: any;
  try {
    data = Bun.YAML.parse(block) ?? {};
  } catch (e) {
    return [`frontmatter is not valid YAML: ${e}`];
  }
  const errors = Object.keys(data)
    .filter((k) => !FRONTMATTER.includes(k))
    .map((k) => `frontmatter key "${k}" is not allowed`);
  if (data.name !== name) errors.push(`name must be "${name}"`);
  if (!data.description) errors.push("description is missing");
  return errors;
}

function lineErrors(path: string, text: string) {
  return text.split("\n").flatMap((line, i) => {
    const errors: string[] = [];
    if (reveal(line) !== line) errors.push(`hidden character (emoji variation selectors count): ${reveal(line)}`);
    // Wider than Claude Code's own rule, so a parser change there cannot open a gap here.
    if (/!`|(```|~~~)\s*!/.test(line)) errors.push(`reads as load-time shell injection, reword it: ${line}`);
    if (path === "SKILL.md" && /(?<![\w`])@/.test(line))
      errors.push(`@path inlines a local file at load, start a code span at the @ or move the line to a reference file: ${line}`);
    return errors.map((why) => `${path}:${i + 1}: ${why}`);
  });
}

function validDraft(dir: string, digest?: string) {
  const draft = inspectDraft(dir);
  if (draft.errors.length) throw new Error(draft.errors.join("\n"));
  // Printing the real digest here would hand it to a draft the reader never cleared.
  if (digest !== undefined && draft.digest !== digest) throw new Error("draft changed since it was checked");
  return draft;
}

/** A native dialog, because an agent can run any command here but cannot press this button from a shell. */
function askUser({ name, files, digest }: Draft, dir: string, skills: string) {
  const text = [
    `Claude wants to install the skill "${name}".`,
    `Into: ${oneLine(skills)}\nFiles: ${Object.keys(files).join(", ")}\nDigest: ${digest.slice(0, 12)}`,
    `Approve only if you have reviewed the files in ${oneLine(resolve(dir))}`,
  ].join("\n\n");
  const p = Bun.spawnSync([
    "/usr/bin/osascript",
    "-e", "on run argv",
    "-e", 'display dialog (item 1 of argv) with title "Adopt a third-party skill" buttons {"Cancel", "Approve"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 110',
    "-e", "end run",
    text,
  ]);
  if (p.exitCode !== 0 || !p.stdout.toString().includes("button returned:Approve,")) throw new Error("the user did not approve");
}

/** Validates again, as the draft may have changed while the dialog was open, and writes those bytes rather than copying the directory. */
export function installDraft(dir: string, digest: string, skills: string) {
  const draft = validDraft(dir, digest);
  const dest = join(skills, draft.name);
  if (existsSync(dest)) throw new Error(`${draft.name}: a skill with this name is already installed`);

  for (const [path, text] of Object.entries(draft.files)) {
    mkdirSync(dirname(join(dest, path)), { recursive: true });
    writeFileSync(join(dest, path), text);
  }
  return dest;
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
