---
name: session-analysis
description: Analyse my past Claude Code sessions (usage, cost, tokens, tool use, errors, latency, prompts, behaviour patterns) via transcript files. Use when asked to review, audit, or improve how I use Claude Code across sessions.
---

# Session analysis

## Transcripts
- Live: `~/.claude/projects/<cwd-slug>/<session_id>.jsonl`, pruned after `cleanupPeriodDays`.
- Frozen snapshot from 2026-09-28 (no longer updated): `~/.local/share/cc-telemetry/transcripts/`. Use it only for sessions deleted from the live tree.
- Read with `jq`/`grep` over narrow line ranges. Never cat a whole transcript.
