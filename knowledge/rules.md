---
type: standard
title: Quatrain Core contribution rules
description: Testable rules for any change to a Quatrain Core package - errors, public API, package manifests, dependencies, runtime targets, security - beyond the generic AGENTS.okf rules.
tags:
  - quatrain-core
  - rules
  - packages
  - review
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: quatrain-core
status: draft
---

# Quatrain Core contribution rules

Each rule is checkable on a diff. The generic rules (strict typing, braces, JSDoc, SonarQube,
TDD, fail fast, GitFlow, conventional commits) apply as they are and are not repeated here; the
units under `architecture/` and `methodology/` in this folder extend some of them.

## R1. Errors

- R1.1: Failures of a backend operation throw `BackendError` (from `@quatrain/types`, re-exported
  by `@quatrain/backend`) or one of the typed errors (`NotFoundError`, `GoneError`,
  `ValidationError`, `ConflictError`, …); never a bare string, never `undefined` returned in place
  of an error.
- R1.2: An error is never swallowed to return a default value. A `catch` that returns `[]`,
  `null` or `false` must be limited to one identified, expected case (tested), and rethrow
  everything else.
- R1.3: Error messages carry the identifier that failed (alias, collection, uid, setting name),
  never a secret, a password or a connection string.
  Reference implementation: the allow-list of error details of `@quatrain/backend-migrations`
  (RFC-002 §3.9): findings and logs show the class and code of an external error, never its
  message.

## R2. Public API

- R2.1: Everything a consumer may use is exported from the package root (`src/index.ts`). No deep
  import of another package (`@quatrain/x/src/...` or `@quatrain/x/dist/...`).
- R2.2: Interfaces end with `Interface` (`PostgresSessionInterface`); types and classes do not.
- R2.3: A breaking change of an exported symbol is a new major version of the package. The old
  symbol stays one minor cycle with `@deprecated` (JSDoc, with the replacement) when it can.
- R2.4: Adapters keep the socle contract: a capability specific to one adapter is an explicit,
  documented method (for example `PostgresAdapter.withSession`), never a behaviour change of a
  contract method.

## R3. Package manifests

- R3.1: Internal dependencies use `"workspace:*"`.
- R3.2: Every `package.json` has `"license": "AGPL-3.0-only"`, `"main": "dist/index.js"`,
  `"types": "dist/index.d.ts"`, a `files` whitelist, and a `repository` block pointing to the
  forge with its `directory`:
  ```json
  "repository": { "type": "git", "url": "git+https://git.qtrn.io/Quatrain/Core.git", "directory": "packages/<name>" }
  ```
- R3.3: Every runtime import of the package is listed in `dependencies` (not only hoisted by the
  workspace).
- The generated [package map](package-map.md) (Notes column) checks only part of R3.2: the
  licence, the `files` whitelist and the repository hostname. `main`, `types`, the `repository`
  directory, R3.1 and R3.3 are not checked by it; reviewers check them. New and touched packages
  comply; the rest is debt.

## R4. Third-party dependencies

- R4.1: Versions are caret ranges on the major the code is written for (`^1.8.0`); never `latest`
  or `*`. A major bump is its own change.
- R4.2: Core compiles to CommonJS and its tests run under ts-jest in CommonJS. A dependency
  published as ESM only (`"type": "module"` without a CommonJS export) is not accepted; use the
  maintained CommonJS-compatible major and say why in the PR.
- R4.3: Cryptographic primitives (hashes, signatures, random identifiers beyond `node:crypto`'s
  `randomUUID`) come from audited libraries (`@noble/hashes`, `@noble/curves`); never written by
  hand.
- R4.4: No new dependency when the standard library or an existing Core package covers the need.

## R5. Runtime targets

- R5.1: Packages meant to run in browsers and desktop shells as well as Node (format and content
  libraries such as `okf-content`, `types`, `core`) use no Node built-ins in `src` (`node:fs`,
  `node:crypto`, `Buffer`, `process`). Node-only code goes in a Node-specific package or adapter.
- R5.2: Child processes are started with `{ shell: false }` and an argument array, never a
  command string built from input.

## R6. Packages without tests

- R6.1: A change to a package that has no tests adds tests for the code it changes. The
  [package map](package-map.md) shows which packages have none (Tests column).

## R7. Documentation

- R7.1: See [Documentation and JSDoc (extend)](methodology/documentation-and-jsdoc.md): package
  README in the repository, HowTo in the wiki, both updated by the change that makes them wrong.

## R8. Source of authority

- R8.1: The forge `git.qtrn.io/quatrain/core` is the source of authority for code, issues, pull
  requests and the wiki. `github.com/Quatrain/Core` is a read-only mirror: no issue, no PR, no
  push there.
- R8.2: Pull requests target `develop`, close their issue (`Closes #n`), and state the exact test
  commands run with their results (see the [review checklist](review-checklist.md)).
