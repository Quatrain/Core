# .tycho/

Declarations read by [Tycho](https://git.qtrn.io/tycho/tycho), the workstation and forge tool of
the Quatrain projects. Nothing here is needed to build, test or use Quatrain Core.

| File | Kind | Purpose |
|---|---|---|
| `knowledge.yaml` | declaration | Composes the agent rule set: generic base (AGENTS.okf, pinned) + the units in `../knowledge` |
| `knowledge.lock.json` | state | Resolved commit and content hashes of the pinned base |
| `build/` | build output | Composed rule tree (generated, not committed) |

The root `AGENTS.md` is the composed router read by coding agents.
