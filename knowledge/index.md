---
okf_version: "0.3"
title: Quatrain Core knowledge base
description: Rules specific to the Quatrain Core monorepo, layered over the generic engineering rules of AGENTS.okf.
license: AGPL-3.0-only
---

# Quatrain Core knowledge base

This folder holds **only what is specific to Quatrain Core**. It is an overlay: the effective rule
set is the generic base (AGENTS.okf, pinned in `.tycho/knowledge.yaml`) composed with these units,
which add rules or override base units with a declared mode.

Read them in this order:

* [Principles](principles.md) - How Core is built: base classes, registries, adapter packages.
* [Rules](rules.md) - Testable rules for any change to a Core package.
* [Review checklist](review-checklist.md) - The brief given verbatim to every reviewer.

# Overrides of the generic base

* [Structured logging (extend)](architecture/structured-logging.md) - The Core loggers, and what a log line must never contain.
* [Documentation and JSDoc (extend)](methodology/documentation-and-jsdoc.md) - Where the README and the HowTo of a package live.
* [TDD and test co-location (extend)](methodology/tdd-and-test-co-location.md) - How tests run in the monorepo and which backends are real.

# Package invariants

* [backend](invariants/backend.md) - Data objects, queries, soft delete, adapter registry.
* [backend-postgres](invariants/backend-postgres.md) - Row isolation, session settings, pool and connection lifecycle.

# Package map

* [Package map](package-map.md) - Every package, its kind, socle, dependencies, tests and compliance (generated).
