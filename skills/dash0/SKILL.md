---
name: dash0
description: Dash0 query conventions. Use whenever querying Dash0 logs, spans or metrics, or sharing a Dash0 view.
---

- The `default` dataset mixes `stg` and `prd`, and staging carries real partner data. Always filter `deployment.environment.name`, and pull one full record (`req.referer`, `req.ip`) before blaming code.
- Never hand-build filtered Dash0 links: filters live in an opaque `s=` param, and MCP `goto/logs?filter=` links don't apply them. Give a manual recipe (time range + filters) or ask the user to use the Share button.
