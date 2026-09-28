---
name: bigquery
description: BigQuery conventions for Lottie's data warehouse. Use whenever
  querying BigQuery — via the BigQuery MCP tools, bq CLI commands, or when
  writing SQL against warehouse tables.
---

# BigQuery conventions

- **BigQuery project ID is `data-406513`** (not `lottie-data`)
- ALWAYS include a LIMIT clause on SELECT queries to avoid runaway results
- For BigQuery/bq commands, use `--max_rows` flag
- When tables have `_fivetran_deleted` or `_fivetran_active` columns, ALWAYS filter for active records (e.g., `WHERE _fivetran_deleted = FALSE` or `WHERE _fivetran_active = TRUE`)
- If a result contradicts strong code-side evidence or has an impossible shape (e.g. dupes on a unique column), re-check `_fivetran_deleted` / `deleted_at` filters before abandoning the hypothesis
- BigQuery is the only permitted data path: never connect directly to production databases (psql, Prisma, Doppler connection strings). If a column is not replicated to BQ, say it cannot be verified and let the user decide
