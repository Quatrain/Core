# .tycho/

Declarations read by [Tycho](https://git.qtrn.io/Tycho/tycho), the workstation and forge tool of
the Quatrain projects. Nothing here is needed to build, test or use Quatrain Core.

| File | Kind | Purpose |
|---|---|---|
| `knowledge.yaml` | declaration | Composes the agent rule set: generic base (AGENTS.okf, pinned) + the units in `../knowledge` |
| `knowledge.lock.json` | state | Resolved commit and content hashes of the pinned base |
| `build/` | build output | Composed rule tree (generated, not committed) |

The root `AGENTS.md` is the composed router read by coding agents.

## Installing `tycho` (humans only)

Coding agents never install tooling: when `tycho` is missing they stop and ask. A maintainer
installs it once per workstation, verifies the checksum, and reads what runs before running it.

Tycho publishes no versioned release yet: the only release is the pre-release `next`, which moves.
The checksums below are therefore **pinned here**, for the `next` build of commit `6354212`
(published 2026-12-14). If the download does not match, `next` has moved: stop, and update this
table from a reviewed change, never by skipping the check.

| Platform | SHA-256 of `tycho-<platform>` |
|---|---|
| `darwin-arm64` | `a7ebafcbbdbe35f864efe53e60ba09f68d6c22fc075e85012a09be5854881dcf` |
| `darwin-amd64` | `385eb2d81b3f29ec7080368a910d84be3bb10d032ebe56f62ba31a3056277bfe` |
| `linux-amd64` | `7b0721cdf08ddfdf2f1ef7a70ffa2db3a733dfe3403278716ac3b9c68c85de3b` |
| `linux-arm64` | `dbc6380a0904c11a7e4100a638aa57217090505e06ef27c4b8af7c79caee0074` |

**Binary, no installer script:**

```bash
PLATFORM=darwin-arm64
EXPECTED=a7ebafcbbdbe35f864efe53e60ba09f68d6c22fc075e85012a09be5854881dcf   # from the table
curl -fsSLO "https://git.qtrn.io/Tycho/tycho/releases/download/next/tycho-${PLATFORM}"
echo "${EXPECTED}  tycho-${PLATFORM}" | shasum -a 256 -c -    # must print: OK
install -m 0755 "tycho-${PLATFORM}" ~/.local/bin/tycho
tycho --version
```

**Installer script** (also installs the modules): download it, read it, then run it. Never pipe
it into a shell.

```bash
curl -fsSLo install.sh "https://git.qtrn.io/Tycho/tycho/releases/download/next/install.sh"
less install.sh
bash install.sh
```

Then check forge access with `tycho forge auth status` (the token comes from your secret store,
never from the chat or the repository).
