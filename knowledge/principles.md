---
type: architecture
title: Quatrain Core principles
description: How Quatrain Core is built - socle classes with registries, adapter packages beside them, configuration through parameters - so that any change fits the existing shape.
tags:
  - quatrain-core
  - adapter-pattern
  - architecture
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: quatrain-core
status: draft
---

# Quatrain Core principles

Core lets any application plug any backend, storage, queue, identity provider or AI service
through one shape: a **socle class** that holds a registry of adapters, and **adapter packages**
that implement its contract. A change that does not fit this shape needs an RFC.

## 1. Socle class, then adapters

- Each capability has a socle package exporting a class that `extends Core`:
  `Backend` (`@quatrain/backend`), `Storage` (`@quatrain/storage`), `Okf` (`@quatrain/okf`), …
- The socle class holds:
  - **a logger**: `static readonly logger = this.addLogger('<Name>')`, used through the static
    helpers (`Backend.debug|info|warn|error`);
  - **a registry of adapters by alias**: for example `Backend.addBackend(adapter, alias, setDefault)` /
    `Backend.getBackend(alias)`, `Storage.addStorage(…)`. An unknown alias **throws**, naming the
    alias; nothing falls back silently;
  - **shared static helpers** for the capability.
- Adapters live in **sibling packages named `<socle>-<implementation>`**: `backend-postgres`,
  `backend-sqlite`, `storage-s3`, `queue-amqp`, `auth-oidc`, `ai-gemini`, `okf-content`…
  An adapter implements the socle contract (`AbstractBackendAdapter`, …) and adds nothing to it
  that callers must know about, except through an explicit, documented extension (for example
  `PostgresAdapter.withSession`).
- `@quatrain/core` holds what every package shares: `Core` (class registry `addClass`/`getClass`,
  logger, `definition()`), base objects and properties. `@quatrain/types` holds the shared error
  types (`BackendError`, …). `@quatrain/log` holds the logger adapters.

## 2. Configuration through parameters

- An adapter receives its configuration in its constructor parameters (`params.config`, `alias`,
  `middlewares`, `softDelete`, …). New adapter code does not read environment variables itself:
  reading the environment belongs to `@quatrain/config`, `@quatrain/log` (`LOGLEVEL`), the CLI,
  the application and container entry points.
- Known debt (measured on 2026-12-16): about fifteen packages read `process.env` in `src`,
  including some adapters (git, queue, ingestion families). Do not add new cases; move a read to
  the parameters when you touch the code anyway.
- Defaults are explicit and documented; a missing mandatory parameter fails at construction
  (*Fail-Fast Contracts*).

## 3. No I/O at import

- Importing a package registers static loggers and classes, nothing else: no connection, no file
  access, no network call at import time. Connections are opened lazily on first use and closed
  by an explicit `disconnect()` (or equivalent).

## 4. Generic provider

- Core is a public, generic provider (AGPL). Its code, tests, fixtures, examples, commits and PRs
  use a neutral vocabulary (`acme`, `widget`, `example.org`) and never name a consumer
  (*Generic Systems & Integrators*).
- A capability needed by one consumer is designed for any consumer: each variable axis becomes an
  adapter or a declarative profile, never a special case.

## 5. Evolving the shape

- New socle or new family of adapters: RFC in the wiki of `quatrain/core` (`RFC-<n>-<topic>`),
  then one issue per task.
- Before adding a package, check whether one already covers the capability
  (see the package map) and extend it rather than adding a second one.
