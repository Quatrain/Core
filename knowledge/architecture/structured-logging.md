---
type: standard
title: Structured logging - Quatrain Core extension
description: Extends the generic structured logging unit with the Core loggers, the deprecated Backend.log, and what a Core log line must never contain.
tags:
  - quatrain-core
  - logging
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: architecture
status: draft
x-quatrain-override: extend
---

# Structured logging - Quatrain Core extension

**Mode: extend** the generic unit `architecture/structured-logging`. Everything in it applies;
this unit adds the Core specifics.

## 1. Which logger

- Use the static helpers of the socle class of the package: `Backend.debug|info|warn|error`,
  `Storage.…`, `Okf.…`, or `Core.…` in `@quatrain/core`. A new socle class declares its logger
  with `static readonly logger = this.addLogger('<Name>')`.
- `Backend.log()` (and `Core.log()`) is **deprecated**: do not add calls.
- Levels honour `LOGLEVEL` through `getEnvLogLevel()` from `@quatrain/log`; never hard-code a level.
- `console.*` is not used in `src` (measured on 2026-12-16: about 30 files in 16 packages still
  do, mostly `core`, `cli` and `backend`; do not add new ones, replace them when you touch the
  code). CLI output meant for the user is not logging and may use the CLI's own output helper.

## 2. What a log line never contains

- Secrets, passwords, tokens, connection strings or URLs with credentials. A connection target is
  logged as `host:port/database` at most, and only at `debug` level when it identifies an
  environment.
- SQL text with parameter values, request bodies, or personal data.
- Error objects from drivers logged whole: log a stable message and the error code (for example the
  SQLSTATE), not the driver's message, which can echo parameters.

## 3. Prefix

- Adapter messages start with the short adapter tag already used in the package (for example
  `[PGA]` in `backend-postgres`) so that a line can be traced to its package.
