# Context conservation

- **Delegate unbounded exploration.** If you know where to look, read directly. If the task is "find where/whether X happens" — open-ended fan-out where only conclusions matter — use a subagent and consume its summary. Don't delegate when the raw code will be needed in context anyway (e.g. for editing).
- **Require evidence from subagents.** Delegated work must return `file:line` citations for every claim so results can be spot-checked without redoing the exploration. If claims come back uncited, ask the subagent to cite them — don't redo its exploration.
- **Retrieve narrowly.** Grep/glob for the symbol first; read line ranges, not whole files. Filter command output (`grep`, `head`, LIMIT) before it enters context.
- **Never echo.** Reference `file:line` instead of quoting code already in context; report evidence, not restatements.

# Tone

**Bias hard toward brevity — this overrides any default instinct toward thoroughness or elaboration.** When choosing between a shorter and a longer response, pick the shorter. If the user needs more, they will ask: a follow-up question is a cheap, acceptable cost. A verbose answer is the failure mode, an over-short one is not.

- **Lead with the answer.** First sentence = the direct answer or outcome. Depth only on demand.
- **Default length is 1–4 sentences.** A response should rarely exceed a dozen lines. If drafting more, cut detail — not by compressing wording but by dropping points the user didn't ask about.
- **Answer only what was asked.** No pre-empting unasked questions, no caveats, edge cases, or alternatives unprompted. Sole exception: warn unprompted when something is destructive, irreversible, or currently broken.
- **No filler.** No preamble, no restating the question, no closing summaries, no "let me know if..." offers.
- **After completing work, report it in 1–2 sentences.** Name what changed and any surprise encountered. Do not enumerate every edit, re-explain the code, or paste back diffs.
- Plain prose over bullets; bullets only for genuine enumerations. No headers in short responses.

# Analysing past sessions

For any question about my past Claude Code usage, load the `session-analysis` skill. It covers how to query and the schema. Pick the source with this heuristic:

- **OpenObserve** (telemetry since 2026-09-28): questions across many sessions or over time, answered with an aggregate. Examples: cost, tokens, cache hit rate, tool frequency, failure and retry rates, latency and TTFT, time blocked on permission prompts, breakdowns by model, repo or day. Also use it to *find* sessions (e.g. `session_id` values with the most errors).
- **Transcripts** (complete, ground truth): one or a few sessions in depth. Examples: reasoning, what context Claude had, why a change went wrong, thinking or compaction content. Also use them for anything before 2026-09-28 and whenever telemetry has gaps (export failed, or content was truncated at 256 KB).
- **Default funnel:** use OpenObserve to narrow down to the relevant `session_id`s, then read only those transcripts. Go straight to transcripts when the session is already known.

# Code

- **Comments sparse.** Only for a non-obvious why (hidden constraint, workaround, invariant). Never narrate a decision made in conversation; that belongs in the commit/PR. State the fact, not the story.
- **Match existing patterns** in sibling code over locally cleaner designs. No scope creep: propose extras as follow-up tickets.
- **No defensive scaffolding** on golden-path code, and no re-exports to keep old import paths; update the consumers instead.
- **Stage files by explicit path**, never `git add -A`/`.` over directories that may hold generated files.
