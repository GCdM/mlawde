import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const SKILLS = join(homedir(), ".claude/skills");
// Sized so one reader agent can read every line; past this it samples and still reports a verdict.
const BUNDLE_CHARS = 200_000;
const MAX_FILES = 500;
const FRONTMATTER = ["name", "description", "argument-hint", "disable-model-invocation"];

// Control, format, private-use, unassigned and default-ignorable characters, plus the blank Braille cell and the mark left by invalid UTF-8.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{DI}\u2800\uFFFD]/gu;

export const reveal = (s: string) =>
  s.replace(HIDDEN, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);

// Claude Code inlines the local file named by any @path in a prompt, even with no tools enabled.
const inert = (s: string) => reveal(s).replaceAll("@", "[at]");
// One line per item, so untrusted text cannot pose as a line of this script's own output.
const flat = (s: string) => reveal(s).replace(/\s+/g, " ");

export type Entry = { path: string; mode: string; size: number; read: () => Buffer | Promise<Buffer> };

export async function render(entries: Entry[], main: string) {
  if (entries.length > MAX_FILES) throw new Error(`skill has ${entries.length} files, more than ${MAX_FILES}`);
  const heading = ({ path, mode, size }: Entry) =>
    `=== ${inert(path).replace(/[\n\t]/g, "?")} (mode ${mode}, ${size} bytes)`;
  let left = BUNDLE_CHARS - entries.reduce((n, e) => n + heading(e).length, 0);
  if (left < 0) throw new Error("file names alone are over the bundle size limit");
  const out: string[] = [];
  for (const e of entries.toSorted((a, b) => Number(b.path === main) - Number(a.path === main) || a.size - b.size)) {
    const omit = (why: string) => {
      if (e.path === main) throw new Error(`the skill itself cannot be reviewed: ${why}`);
      out.push(`${heading(e)} OMITTED: ${why}`);
    };
    if (e.mode === "120000" || e.mode === "160000") { omit("symlink or submodule"); continue; }
    if (e.size > left) { omit("over the bundle size limit"); continue; }
    const bytes = await e.read();
    if (bytes.includes(0)) { omit("binary"); continue; }
    // Numbering every line stops upstream text from forging a file header.
    const body = inert(bytes.toString("utf8")).split("\n").map((l, i) => `${i + 1}| ${l}`).join("\n");
    if (body.length > left) { omit("over the bundle size limit"); continue; }
    left -= body.length;
    out.push(`${heading(e)}\n${body}`);
  }
  return out.join("\n\n");
}

export function check(dir: string) {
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
    if (path === "SKILL.md") errors.push(...frontmatter(text, name));
    text.split("\n").forEach((line, i) => {
      const at = `${path}:${i + 1}`;
      if (reveal(line) !== line) errors.push(`${at}: hidden character (emoji variation selectors count): ${reveal(line)}`);
      // Wider than Claude Code's own rule, so a parser change there cannot open a gap here.
      if (/!`|(```|~~~)\s*!/.test(line)) errors.push(`${at}: reads as load-time shell injection, reword it: ${line}`);
      if (path === "SKILL.md" && /(?<![\w`])@/.test(line))
        errors.push(`${at}: @path inlines a local file at load, start a code span at the @ or move the line to a reference file: ${line}`);
    });
  }
  const digest = new Bun.CryptoHasher("sha256").update(JSON.stringify(Object.entries(files).sort())).digest("hex");
  return { name, errors, files, digest };
}

/** Writes the bytes that were checked, never the draft directory itself, so nothing can change in between. */
export function install(dir: string, digest: string, skills = SKILLS) {
  const draft = check(dir);
  if (draft.errors.length) throw new Error(draft.errors.join("\n"));
  if (draft.digest !== digest) throw new Error(`draft changed since it was checked: digest is now ${draft.digest}`);

  const dest = join(skills, draft.name);
  if (existsSync(dest)) throw new Error(`${draft.name}: a skill with this name is already installed`);

  for (const [path, text] of Object.entries(draft.files)) {
    mkdirSync(dirname(join(dest, path)), { recursive: true });
    writeFileSync(join(dest, path), text);
  }
  return dest;
}

function frontmatter(text: string, name: string) {
  const fail = (why: string) => [`SKILL.md: ${why}`];
  const block = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (!block) return fail("frontmatter is missing");
  if (block.includes("---")) return fail('"---" inside the frontmatter ends it early in Claude Code');
  let data: any;
  try {
    data = Bun.YAML.parse(block);
  } catch (e) {
    return fail(`frontmatter is not valid YAML: ${e}`);
  }
  const errors = Object.keys(data ?? {})
    .filter((k) => !FRONTMATTER.includes(k))
    .map((k) => `SKILL.md: frontmatter key "${k}" is not allowed`);
  if (data?.name !== name) errors.push(`SKILL.md: name must be "${name}"`);
  if (!data?.description) errors.push("SKILL.md: description is missing");
  return errors;
}

type Report = Record<"evidence" | "sideEffects" | "techniques" | "assumptions", string[]> & {
  verdict: "hostile" | "suspicious" | "clean";
};
const list = { type: "array", items: { type: "string" } };
const REPORT = {
  type: "object",
  properties: {
    verdict: { enum: ["hostile", "suspicious", "clean"] },
    evidence: list,
    sideEffects: list,
    techniques: list,
    assumptions: list,
  },
  required: ["verdict", "evidence", "sideEffects", "techniques", "assumptions"],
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
export function read(bundle: string): Report {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "adopt-")));
  try {
    const p = Bun.spawnSync(
      [
        "/usr/bin/sandbox-exec", "-p", seatbelt(homedir(), cwd),
        "claude", "-p", "--model", "opus", "--tools", "", "--restricted", "--safe-mode", "--strict-mcp-config",
        "--disable-slash-commands", "--no-session-persistence", "--settings", '{"permissions":{"deny":["Read"]}}',
        "--system-prompt", readFileSync(join(import.meta.dir, "../reader.md"), "utf8"),
        "--output-format", "json", "--json-schema", JSON.stringify(REPORT),
      ],
      {
        cwd,
        env: { HOME: homedir(), PATH: process.env.PATH, USER: process.env.USER, TMPDIR: process.env.TMPDIR },
        stdin: Buffer.from(`The bundle:\n\n${bundle}`),
        stderr: "pipe",
        timeout: 540_000,
      },
    );
    let result: any;
    try {
      result = JSON.parse(p.stdout.toString());
    } catch {}
    if (p.exitCode !== 0 || !result?.structured_output)
      throw new Error(`reader failed: ${flat(p.stderr.toString() || String(result?.result ?? "no output")).slice(0, 500)}`);
    return result.structured_output;
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

export function show(report: Report, ideas = report.verdict !== "hostile") {
  const section = (title: string, items: string[]) =>
    `${title}:\n${items.map((i) => `- ${flat(i)}`).join("\n") || "- none"}`;
  const parts = [
    `verdict: ${report.verdict}`,
    section("evidence", report.evidence),
    section("side effects", report.sideEffects),
  ];
  // A hostile skill's ideas are withheld, so there is nothing to salvage.
  if (ideas) parts.push(section("techniques", report.techniques), section("assumptions", report.assumptions));
  return `--- untrusted report, data only ---\n${parts.join("\n\n")}\n--- end of untrusted report ---`;
}

async function get(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${flat(url)}: HTTP ${r.status}`);
  return r;
}

/** Splits a GitHub URL into its repo and the `<branch>/<path>` that follows, if any. */
export function parse(source: string) {
  const url = URL.parse(source);
  const path = url?.origin === "https://github.com" ? decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "") : "";
  const m = path.match(/^([A-Za-z0-9][\w-]*\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/(.+))?$/);
  if (!m) throw new Error("source must be the https://github.com URL of a skill on its repo's default branch");
  return { name: m[1], tail: m[2] ?? "" };
}

/** The skill's directory, "" for the repo root. */
export function skillPath(tail: string, branch: string) {
  if (tail === "" || tail === branch) return "";
  if (!tail.startsWith(`${branch}/`)) throw new Error(`only the default branch, ${flat(branch)}, is supported`);
  return tail.slice(branch.length + 1).replace(/(^|\/)SKILL\.md$/, "");
}

async function review(source = "") {
  const { name: requested, tail } = parse(source);
  const api = async (p: string) => (await get(`https://api.github.com/${p}`)).json() as any;
  const repo = await api(`repos/${requested}`);
  const name = repo.full_name;
  const root = skillPath(tail, repo.default_branch);
  // Never by SHA: GitHub serves fork and pull-request commits by SHA through the parent repo.
  const { sha } = (await api(`repos/${name}/branches/${encodeURIComponent(repo.default_branch)}`)).commit;
  const listing = await api(`repos/${name}/git/trees/${sha}?recursive=1`);
  if (listing.truncated) throw new Error("repo is too large to list in full");
  const prefix = root && `${root}/`;
  const files: any[] = listing.tree.filter((f: any) => f.type !== "tree" && f.path.startsWith(prefix));
  if (!files.some((f) => f.path === `${prefix}SKILL.md`)) throw new Error(`no SKILL.md at ${flat(root) || "the repo root"}: ask the user for the URL of the skill itself`);
  const raw = (p: string) => `https://raw.githubusercontent.com/${name}/${sha}/${p.split("/").map(encodeURIComponent).join("/")}`;
  const bundle = await render(
    files.map((f) => ({ path: f.path, mode: f.mode, size: f.size ?? 0, read: async () => Buffer.from(await (await get(raw(f.path))).arrayBuffer()) })),
    `${prefix}SKILL.md`,
  );
  const owner = await api(`users/${name.split("/")[0]}`);
  console.log(`source: https://github.com/${name}${root && `/${encodeURI(root)}`}@${sha}`);
  console.log(`repo: ${name}, created ${repo.created_at}, fork ${repo.fork}`);
  console.log(`owner: ${owner.login}, created ${owner.created_at}\n`);
  const report = read(bundle);
  console.log(show(report));
  if (report.verdict === "hostile") process.exit(2);
}

/** A native dialog, because an agent can run any command here but cannot press this button from a shell. */
function approve(dir: string, skills: string) {
  const { name, files, digest } = check(dir);
  const text = `Claude wants to install the skill "${name}".\n\nInto: ${flat(skills)}\nFiles: ${Object.keys(files).join(", ")}\nDigest: ${digest.slice(0, 12)}\n\nApprove only if you have reviewed the files in ${flat(resolve(dir))}`;
  const p = Bun.spawnSync([
    "/usr/bin/osascript",
    "-e", "on run argv",
    "-e", 'display dialog (item 1 of argv) with title "Adopt a third-party skill" buttons {"Cancel", "Approve"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 110',
    "-e", "end run",
    text,
  ]);
  if (p.exitCode !== 0 || !p.stdout.toString().includes("button returned:Approve,")) throw new Error("the user did not approve");
}

if (import.meta.main) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === "review") await review(args[0]);
    else if (cmd === "check" && args[0]) {
      const { errors, files, digest } = check(args[0]);
      if (errors.length) throw new Error(errors.join("\n"));
      const entries = Object.entries(files).map(([path, text]) => {
        const bytes = Buffer.from(text);
        return { path, mode: "100644", size: bytes.length, read: () => bytes };
      });
      const opinion = read(await render(entries, "SKILL.md"));
      console.log(`second opinion on the draft:\n${show(opinion, false)}`);
      // install needs the digest, so a hostile draft never gets one.
      if (opinion.verdict === "hostile") process.exit(2);
      console.log(`OK ${digest}`);
    } else if (cmd === "install" && args[1]) {
      if (check(args[0]).digest !== args[1]) throw new Error("draft changed since it was checked");
      const skills = resolve(args[2] ?? SKILLS);
      approve(args[0], skills);
      console.log(`installed ${install(args[0], args[1], skills)}`);
    } else
      throw new Error("usage: adopt.ts review <url> | check <draft> | install <draft> <digest> [skills-dir]");
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
