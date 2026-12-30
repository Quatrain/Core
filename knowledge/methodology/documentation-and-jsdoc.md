---
type: standard
title: Documentation and JSDoc - Quatrain Core extension
description: Extends the generic documentation unit with where the README and the HowTo of a Core package live and when they must change.
tags:
  - quatrain-core
  - documentation
generated: { by: agent/carlos-pinos, at: "2026-12-16T17:00:00Z" }
category: methodology
status: draft
x-quatrain-override: extend
---

# Documentation and JSDoc - Quatrain Core extension

**Mode: extend** the generic unit `methodology/documentation-and-jsdoc`. JSDoc rules apply as
they are; this unit fixes where package guides live in Core.

## 1. Where

- **README**: `packages/<name>/README.md`, in the repository, shipped with the package. What the
  package is, how to install and configure it, a short example.
- **HowTo**: the wiki of `quatrain/core`, page `<name>-HowTo` (task-oriented recipes), listed in
  `_Sidebar.md`. An existing `packages/<name>/HOWTO.md` is kept in sync with the wiki page until it
  is removed.
- **Overview**: wiki page `<name>-Overview`, published from the package docs by the docs workflow.
- **RFC**: wiki page `RFC-<n>-<topic>`, linked from the issues it produces.

## 2. When

- A change that makes the README or the HowTo wrong (steps, commands, options, outputs) updates
  them in the same PR. The wiki is a separate repository: the PR description links the wiki commit.
- A new feature that a user must learn gets a HowTo entry.
- Examples use the neutral domain (`acme`, `widget`, `example.org`).
