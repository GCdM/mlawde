---
name: linear
description: Defaults for working with Linear. Use when creating, updating, or
  searching Linear issues/tickets, starting work on a ticket, or making any
  Linear MCP tool calls.
---

**Starting work on a ticket**: assign it to `me` and move it to In Progress as your first action, before reading or writing code.

# Linear defaults

- Default team is **Bridge** (ID: `c18d6833-0eba-4fbf-87eb-1d2310da2313`)
- Put every ticket in a project, and in that project's milestone, whenever one fits.

## Creating a ticket

- Label it `agent-authored` when the team has that label.
- Label it `clickops` when the work needs an engineer by hand (UI-only settings, access grants, anything an agent cannot reach).
- Description is terse and states the _outcome_: the new functionality, the bug or limitation being fixed, or the behaviour being enabled. Leave the implementation open.
- When an implementation was agreed, or is small enough to be obvious, post it as a separate comment headed `## Proposed solution`.
