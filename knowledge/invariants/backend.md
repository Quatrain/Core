---
type: invariants
title: backend invariants
description: Properties of @quatrain/backend that every change and every backend adapter must preserve - registry, middlewares, soft delete, errors.
tags:
  - quatrain-core
  - backend
  - invariants
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: quatrain-core
status: draft
---

# backend invariants

Each invariant names where it is enforced today. A change that breaks one is a breaking change.

- **I1 - Registry.** `Backend.getBackend(alias)` returns the adapter registered with
  `Backend.addBackend(adapter, alias, setDefault)` and throws a plain `Error`
  (`Unknown backend alias: '<alias>'`, not a `BackendError`) for an unknown alias; it never
  returns another adapter. (`Backend.ts`)
- **I2 - Middlewares.** An adapter holds at most one middleware per class name:
  `addMiddleware` throws a `BackendError` on a duplicate. Middlewares run `before` and `after`
  each action. (`AbstractBackendAdapter.ts`)
- **I3 - Deleted records are gone for readers.** A repository read of a record whose status is
  `deleted` throws `GoneError`, never returns it. (`BaseRepository.ts`)
- **I4 - Soft delete.** A soft delete sets `status = deleted` and keeps the row; a hard delete
  removes it.
  - **Known gap (2026-12-16):** adapters do not agree on the default.
    - `backend-firestore` soft-deletes only when `softDelete === true`;
    - `backend-sqlite` soft-deletes unless `softDelete === false`;
    - `backend-postgres` ignores `softDelete` and always soft-deletes unless `hardDelete` is passed.

    Until it is aligned, set `softDelete` explicitly and do not rely on the default.
- **I5 - Errors.** Backend failures surface as `BackendError` or typed errors from
  `@quatrain/types` (`NotFoundError`, `GoneError`, …), see `rules` R1. Exception: an unknown
  alias in `Backend.getBackend()` throws a plain `Error` (I1).
- **I6 - Uniqueness.** Unique properties are enforced by the adapter and reported as a typed
  unique-constraint error, not as a raw driver error. (`UniqueConstraintError.ts`)
