---
type: checklist
title: Quatrain Core review checklist
description: The brief given verbatim to every reviewer of a Quatrain Core pull request (two votes besides the author), with the expected output format.
tags:
  - quatrain-core
  - review
  - checklist
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: quatrain-core
status: draft
---

# Quatrain Core review checklist

Give this unit verbatim to each reviewer, with the diff and the PR description. Reviewers work
independently and do not see each other's output. Cite the unit and rule behind each finding
(for example `rules R1.2`, `invariants/backend-postgres I3`, or a generic unit id).

## 1. Scope and shape

- [ ] The PR closes one issue and does only that (no unrelated reformatting or refactoring).
- [ ] The change fits the [principles](principles.md): socle class and registry, adapter in a
      sibling package, configuration through parameters, no I/O at import.
- [ ] No consumer name, vocabulary or data anywhere in the diff, commit messages or PR text.

## 2. Correctness

- [ ] Every new or changed behaviour has a test, and the PR states it was red before the change.
- [ ] Tests that talk to a backend use the real one where the CI provides it (PostgreSQL); mocks
      only for the failure paths a real backend cannot produce on demand.
- [ ] Error paths: nothing swallowed (rules R1.2), resources released exactly once on every path
      (connections, locks, files, listeners).
- [ ] Concurrency and lifecycle: what happens with two callers, with a dropped connection, with a
      callback that throws.
- [ ] The invariants of the touched package still hold ([invariants](index.md)).

## 3. Security

- [ ] No secret, password, token or connection string in code, tests, logs, error messages or
      fixtures.
- [ ] User input never reaches SQL, a shell or a path without parameters, quoting or validation.
- [ ] Row isolation and session settings are not bypassed (backend-postgres).

## 4. API and packaging

- [ ] Public symbols exported from the package root; breaking changes versioned and deprecated
      (rules R2).
- [ ] Manifest and dependencies follow rules R3 and R4 (no `latest`, no ESM-only dependency,
      no hand-written crypto).

## 5. Documentation

- [ ] README of the package and wiki HowTo updated when the change makes them wrong; the PR links
      the wiki commit.
- [ ] JSDoc on every new public symbol.

## 6. Evidence in the PR

- [ ] Exact commands and results: focused tests, `yarn build`, and the full CI command
      `yarn build && yarn test --testPathIgnorePatterns="firestore" --runInBand`, with
      pre-existing failures named.

## Output format

```text
VERDICT: APPROVE | REQUEST_CHANGES
BLOCKING:
- <file>:<line> - <finding> - <unit/rule> - Expected: <what would fix it>
NON_BLOCKING:
- <file>:<line> - <finding> - <unit/rule>
TESTS_MISSING:
- <case>
CONFIDENCE: high | medium | low - <what was read or run>
```
