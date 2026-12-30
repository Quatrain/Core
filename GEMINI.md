# Quatrain Core - Gemini agent pointer

This repository's agent instructions live in **[AGENTS.md](./AGENTS.md)**: read it first and
follow it. It routes to the generic rules (AGENTS.okf, pinned in `.tycho/knowledge.lock.json`) and
to the Core rules in [`knowledge/`](./knowledge/index.md).

- Building an application **with** Quatrain: [guidelines/AGENTS.md](./guidelines/AGENTS.md).
- Changing the Core monorepo itself: [AGENTS.md](./AGENTS.md), then
  [guidelines/CONTRIBUTING_AGENTS.md](./guidelines/CONTRIBUTING_AGENTS.md) for compilation,
  SonarQube rules, publication and release tags.
- Branches start from `develop`; pull requests target `develop` on `git.qtrn.io/Quatrain/Core`.
  `github.com/Quatrain/Core` is a read-only mirror: never open issues or pull requests there.
- Forge work (issues, pull requests, CI) goes through `tycho forge`, never `curl` against the forge
  API and never `gh` (see AGENTS.md).

## Strict TypeScript

- No `as any`, `@ts-ignore`, `@ts-nocheck` or assertion shortcuts to silence TypeScript errors:
  build objects that satisfy the target interfaces.
