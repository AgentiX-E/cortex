---
type: Metric
title: Recognized Revenue
description: Revenue from delivered orders whose return window has closed.
tags: [finance, revenue]
generated: { by: reference-bundle/1.0, at: 2026-08-24T10:00:00Z }
verified: { by: process:reference-bundle-check, at: 2026-08-24T10:05:00Z }
status: stable
sources:
  - id: revenue-policy
    resource: /policies/revenue-recognition.md
    title: Revenue Recognition Policy
---

# Definition

Recognized revenue follows the [revenue recognition policy](/policies/revenue-recognition.md).[^revenue-policy]

# Computation

Use the sanctioned [revenue calculation](/computations/revenue-fiscal-year.md) instead of writing new SQL.

[^revenue-policy]: Revenue Recognition Policy
