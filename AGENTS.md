# AGENTS.md - Quatrain Core

> **Written by hand** from `.tycho/knowledge.yaml`. It will be replaced by the version that
> `tycho knowledge compose` generates (tycho/modules#150). Until then, keep it in sync with the
> manifest; edit the units in `knowledge/`, not the rules restated here.

**System role: generic provider.** Quatrain Core is a public AGPL monorepo of building blocks
(socle classes and adapters) for code, low-code and no-code applications. Its code, tests,
examples, commits and pull requests use a neutral vocabulary (`acme`, `widget`, `example.org`) and
never name a consumer (*Generic Systems & Integrators*).

## Rule set = generic base + Core overlay

This file is an **overlay over AGENTS.okf**:

1. **Generic base**: [AGENTS.okf `v1.3.0-preview.1`](https://git.qtrn.io/crapougnax/AGENTS.okf/src/tag/v1.3.0-preview.1/content/index.md)
   (pinned, resolved commit in `.tycho/knowledge.lock.json`). Load the unit matching your task
   from its index.
2. **Core overlay**: [`knowledge/`](knowledge/index.md). Core units win over the base:

| Unit | Mode | Read it when |
|---|---|---|
| [Principles](knowledge/principles.md) | new | before any change: how Core is shaped |
| [Rules](knowledge/rules.md) | new | before any change: errors, API, manifests, dependencies, runtime targets |
| [Review checklist](knowledge/review-checklist.md) | new | reviewing a pull request (given verbatim to reviewers) |
| [Structured logging](knowledge/architecture/structured-logging.md) | extends `architecture/structured-logging` | adding or changing a log line |
| [Documentation and JSDoc](knowledge/methodology/documentation-and-jsdoc.md) | extends `methodology/documentation-and-jsdoc` | changing behaviour a README or HowTo describes |
| [TDD and test co-location](knowledge/methodology/tdd-and-test-co-location.md) | extends `methodology/tdd-and-test-co-location` | writing or running tests |
| [backend invariants](knowledge/invariants/backend.md) | new | touching `@quatrain/backend` or a backend adapter |
| [backend-postgres invariants](knowledge/invariants/backend-postgres.md) | new | touching `@quatrain/backend-postgres` |

Further Core-specific guides:
- Building an **application** with Quatrain (models, repositories) rather than changing Core:
  [`guidelines/AGENTS.md`](guidelines/AGENTS.md) and the base unit
  `backend-workers/quatrain-repository-pattern`.
- Monorepo compilation, SonarQube rules, publication and release tags:
  [`guidelines/CONTRIBUTING_AGENTS.md`](guidelines/CONTRIBUTING_AGENTS.md).

## `.tycho/` and the `tycho` CLI

- `.tycho/` holds declarations for [Tycho](https://git.qtrn.io/Tycho/tycho), the workstation and
  forge tool of the Quatrain projects: `knowledge.yaml` (composition manifest of this rule set)
  and `knowledge.lock.json` (pinned base). Nothing in it is needed to build, test or use Core.
  See [`.tycho/README.md`](.tycho/README.md).
- **Agents never install tooling.** If `tycho` is not on `PATH`, stop and ask the maintainer; do
  not download or run an installer yourself. The installation procedure for humans (pinned
  checksums, no pipe to a shell) is in [`.tycho/README.md`](.tycho/README.md). Check forge access
  with `tycho forge auth status`.

## Forge: everything goes through `tycho forge`

The forge `git.qtrn.io/Quatrain/Core` is the source of authority; `github.com/Quatrain/Core` is a
read-only mirror (no push, issue or PR there). Never call the forge API with `curl`, never use `gh`.

| Task | Command |
|---|---|
| Branch from `develop` | `tycho forge checkout develop && tycho forge pull origin develop && tycho forge checkout -b feat/<issue>-<topic>` |
| Commit and push | `tycho forge commit -m "<conventional commit>"`, `tycho forge push -u origin <branch>` |
| Issue | `tycho forge issue create --title "<title>" --body-file <file>` |
| Pull request | `tycho forge pr create --base develop --title "WIP: <title>" --body "Closes #<issue> …"` |
| Read an issue or PR with its comments | `tycho forge issue view <n> --comments` |
| CI runs | `tycho forge run list` |

**Draft convention (single):** a pull request that is not ready for review has a title starting
with `WIP: `. Removing the prefix asks for review. Do not rely on any other draft marker.

## Commands

| Task | Command (from the repository root) |
|---|---|
| Install | `yarn install` |
| Build everything | `yarn build` |
| Build one package | `cd packages/<name> && yarn build` |
| Tests of one package | `yarn jest packages/<name>` |
| CI suite (run before every PR) | `yarn build && yarn test --testPathIgnorePatterns="firestore" --runInBand` |

PostgreSQL tests need a server: `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB=quatrain_test`,
`POSTGRES_USER`, `POSTGRES_PASSWORD`.

## A pull request contains

- One issue, `Closes #n`, base `develop`.
- Tests: red before the change, green after, with counts from a real run; the CI suite result
  with pre-existing failures named.
- README of the package and wiki HowTo updated when they became wrong, with the wiki commit link.
