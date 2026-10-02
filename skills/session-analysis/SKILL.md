---
name: session-analysis
description: Analyse my past Claude Code sessions (usage, cost, tokens, tool use, errors, latency, prompts, behaviour patterns) via local OpenObserve telemetry and/or transcript files. Use when asked to review, audit, or improve how I use Claude Code across sessions.
---

# Session analysis

Setup, ops and uninstall: `~/.config/cc-telemetry/README.md`. Read it only when something is broken.

## Query OpenObserve
`~/.config/cc-telemetry/oq "<SQL>" [logs|metrics|traces] [hours_back=24]` prints a JSON array of hits (max 1000 rows).
Push the aggregation into SQL (`GROUP BY`, `COUNT`, `SUM`, `LIMIT`); don't pull raw rows into context.
If the call fails, check `curl -s http://127.0.0.1:5080/healthz`, then run `cd ~/.config/cc-telemetry && docker compose up -d`.

Field names are lowercased and `.` becomes `_`. All values are strings, so cast them (`CAST(cost_usd AS DOUBLE)`). Timestamps are µs (`_timestamp`).

| Stream (type) | What | Key fields |
|---|---|---|
| `claude_code` (logs) | one row per event; `event_name` = `user_prompt`, `assistant_response`, `api_request`, `api_error`, `tool_result`, `tool_decision`, `compaction`, `subagent_completed`, `hook_execution_complete`, ... | `session_id`, `prompt_id`, `prompt`, `tool_name`, `success`, `tool_input`, `tool_parameters`, `model`, `cost_usd`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `duration_ms`, `ttft_ms`, `query_source` |
| `claude_code` (traces) | spans: `claude_code.interaction` > `llm_request` / `tool` > `tool.execution` / `tool.blocked_on_user` | `trace_id`, `span_id`, `reference_parent_span_id`, `operation_name`, `duration`, `session_id`, `model`, `gen_ai_usage_*`, `events` (holds `tool.output`) |
| `claude_code_<metric>` (metrics) | `session_count`, `cost_usage`, `token_usage`, `active_time_total`, `lines_of_code_count`, `commit_count`, `pull_request_count`, `code_edit_tool_decision` | `value` (delta), `session_id`, `model`, `type`, `vcs_*` (repo) |

Discover new fields with `SELECT * FROM <stream> LIMIT 1`, and list streams with `GET /api/default/streams?type=<t>`.

## Transcripts
- Live: `~/.claude/projects/<cwd-slug>/<session_id>.jsonl`, pruned after `cleanupPeriodDays`.
- Frozen snapshot from 2026-09-28 (no longer updated): `~/.local/share/cc-telemetry/transcripts/`. Use it only for sessions deleted from the live tree.
- Read with `jq`/`grep` over narrow line ranges. Never cat a whole transcript.
