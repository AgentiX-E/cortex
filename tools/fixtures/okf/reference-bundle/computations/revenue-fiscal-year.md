---
type: Attested Computation
title: Revenue for Fiscal Year
description: Example sanctioned SQL contract for calculating recognized revenue by fiscal year.
tags: [finance, revenue, computation]
runtime: bigquery
parameters:
  - { name: year, type: integer, required: true }
executor:
  resource: /references/run-bigquery.md
  receipt: [job_id, executed_sql, result]
attester:
  resource: /references/check-sql.md
generated: { by: reference-bundle/1.0, at: 2026-08-24T10:00:00Z }
verified: { by: human:finance-reviewer, at: 2026-08-24T10:30:00Z }
status: stable
stale_after: 2027-01-01T00:00:00Z
sources:
  - id: revenue-policy
    resource: /policies/revenue-recognition.md
    title: Revenue Recognition Policy
---

# Computation

```sql
select sum(net_amount) as recognized_revenue
from finance.orders
where order_status = 'delivered'
  and extract(year from order_date) = @year
```

The contract follows the [revenue recognition policy](/policies/revenue-recognition.md).[^revenue-policy]

[^revenue-policy]: Revenue Recognition Policy
