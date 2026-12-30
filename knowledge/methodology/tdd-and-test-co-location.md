---
type: standard
title: TDD and test co-location - Quatrain Core extension
description: Extends the generic TDD unit with how tests run in the Core monorepo, where they live, and which backends are real in tests.
tags:
  - quatrain-core
  - testing
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: methodology
status: draft
x-quatrain-override: extend
---

# TDD and test co-location - Quatrain Core extension

**Mode: extend** the generic unit `methodology/tdd-and-test-co-location`.

## 1. Running tests

- Tests run **from the repository root** with jest: `yarn jest packages/<name>` for one package,
  `yarn test --testPathIgnorePatterns="firestore" --runInBand` for the CI suite. The root
  `jest.config.ts` holds the ts-jest transform (CommonJS) and maps `@quatrain/<pkg>` to
  `packages/<pkg>/src`, so tests use the sources of sibling packages, not their `dist`.
- Package-level test scripts may lack that configuration; do not rely on them.

## 2. Where tests live

- Both layouts exist and are accepted: co-located `src/<File>.test.ts` (about 97 files) and
  `src/__test__/<Topic>.test.ts` (about 37 files) for suites that span several files or need a
  real backend. Follow the layout already used by the package.
- Test files are excluded from the published package (`files` whitelist).

## 3. Real backends

- PostgreSQL tests use a real server: `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`
  (`quatrain_test`), `POSTGRES_USER`, `POSTGRES_PASSWORD`. The CI starts one per run.
- Mocks are for failure paths a real backend cannot produce on demand (cleanup failure, dropped
  connection), injected around the real client rather than replacing it.
- Firestore tests need the emulator and are excluded from the default CI command.

## 4. Evidence

- A PR states the failing run before the change and the passing run after, with the counts from a
  real run, and the full CI command result with pre-existing failures named.
