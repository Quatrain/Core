---
type: invariants
title: backend-postgres invariants
description: Properties of @quatrain/backend-postgres that every change must preserve - row isolation and session settings, pool and connection lifecycle, identifiers, deletes.
tags:
  - quatrain-core
  - backend-postgres
  - postgresql
  - invariants
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: quatrain-core
status: draft
---

# backend-postgres invariants

- **I1 - Session settings follow the current context, per statement.** `config.sessionSettings`
  is a provider evaluated for **each** statement by `_query`. Its settings are applied with
  `set_config(name, value, true)` inside a transaction that wraps that one statement, so they
  never outlive it. Setting names must match `namespace.name`, otherwise `BackendError` before
  any connection is used.
- **I2 - Pinned sessions are a snapshot.** `withSession` evaluates the provider once, before
  acquiring the connection, and applies it for the session. A query whose provider result
  differs from the snapshot is rejected (`session settings changed`) and not sent.
- **I3 - Nothing leaks into the pool.** A connection goes back to the pool only clean:
  - `_query` rolls back on error and destroys the connection (`release(true)`) when the rollback
    fails;
  - `withSession` runs `ROLLBACK` then `DISCARD ALL` (settings, temporary objects, advisory
    locks) and destroys the connection when cleanup fails or a client `error` was emitted.
  - A connection is released exactly once.
- **I4 - A dropped connection never crashes the process.** *Intended:* every checked-out client
  used across several statements has an `error` listener for the time it is checked out.
  - **Holds for `withSession`**: a scoped listener marks the session broken and the client is
    destroyed once.
  - **Known gap: `_query` does not hold it yet.** With session settings, it runs `BEGIN`,
    `set_config`, the statement and `COMMIT` on a checked-out client without any listener; a
    connection error between these round trips is an unhandled `error` event. Tracked in #138.
- **I5 - Row isolation.** `rowIsolationSql()` produces the row-level security policy of a table
  from the session settings, with `ENABLE` and `FORCE ROW LEVEL SECURITY` (so the table owner is
  bound too); a statement without the setting sees no row and cannot write.
  `assertRowSecurityRole()` throws a `BackendError` when the current role is a superuser or has
  `BYPASSRLS`.
- **I6 - Identifiers are never interpolated from input.** Property names that become SQL
  identifiers must match `^[A-Za-z_][A-Za-z0-9_]*$`; values always go through parameters
  (`$1`, `$2`, …), including record identifiers.
- **I7 - Deletes.** `delete()` soft-deletes (`status = deleted`) unless `hardDelete` is `true`;
  see the known gap on `softDelete` in the backend invariants (I4).
- **I8 - Timestamps** are stored and returned in UTC ISO 8601.
