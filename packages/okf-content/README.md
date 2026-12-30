# @quatrain/okf-content

Versioned formatting and validation of [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) (OKF) documents.

Design: [RFC-001](https://git.qtrn.io/quatrain/core/wiki/RFC-001-okf-content).

- **One module per specification version**, implementing `OkfContentVersionModuleInterface`
  (parse, serialize, validate, trust tier, index rendering) and pinned to an upstream commit
  (`specRef`). Modules are registered in the foundation (`Okf.registerVersion` from
  `@quatrain/okf`); a released module is frozen.
- **Version detection** from the `okf_version` of the root `index.md` (`OkfContent.detectVersion`).
- Built-in versions: `0.2` (upstream `56e30af`) and `0.3` (upstream `527e81a`, latest). Conversions and content operations follow.

## Detect the version of a bundle

```typescript
import { Okf, NodeBundleFileSystem } from '@quatrain/okf'
import { OkfContent } from '@quatrain/okf-content'

const bundle = new NodeBundleFileSystem('/path/to/bundle')
await OkfContent.detectVersion(bundle)
// { version: '0.2', declared: true }  — from `okf_version` in the root index.md
// { version: '0.2', declared: false } — no root index or no okf_version: v0.2 is assumed
// throws OkfUnsupportedVersionError    — declared version not registered
```

## Use the module of a version

Importing `@quatrain/okf-content` registers its built-in version modules (`0.2` and `0.3`) in
the shared registry of the foundation (`Okf.versions`).

```typescript
const v = OkfContent.module('0.2')

const document = v.parse(text)               // frontmatter + body
const findings = v.validate(document, { required: ['title'] })   // [{ code, level, key, message }]
v.trustTier(document.frontmatter)            // 'unverified' | 'machine-confirmed' | 'human-reviewed'
v.serialize(document)
v.renderIndex([{ heading: 'Guides', entries: [{ title: 'Onboarding', href: 'onboarding.md' }] }],
              { okfVersion: true })          // root index with okf_version: "0.2"
v.isConceptFile('index.md')                  // false (reserved)
```

The v0.2 module normalises some forms when writing (for example a bare `verified` mapping
becomes a list). The v0.3 module edits losslessly.

## Work with OKF v0.3 documents

`0.3` is the latest built-in version (`Okf.latestVersion`).

```typescript
const v = OkfContent.module('0.3')

const document = v.parse(text)               // throws OkfFrontmatterError E002 / E007
document.frontmatter.description = 'New summary.'
v.serialize(document)                        // only the description line changes:
                                             // comments, quoting and flow style are kept

v.validate(document, profile, { now })       // findings with the upstream codes
// [{ code: 'W122', level: 'warning', key: 'generated.at', line: 1, message: '…' }]

v.trustTier(document.frontmatter)            // only verifications at or after generated.at count
v.resolvePath('metrics/revenue.md', '../tables/orders.md') // { kind: 'bundle', path: 'tables/orders.md' }
v.resolvePath('a.md', '../../outside.md')                  // { kind: 'external' }

v.renderIndex(sections, { okfVersion: true, rootFrontmatter: existing })
// keeps title, description, license and extension keys of the root index (section 8.1)
```

- Timestamps stay as written (YAML 1.2 core schema); date-only values mean the start of the day in UTC.
- Document-level checks follow the upstream validator (`E002`, `E007`, `W101`–`W126`, `I201`–`I205`).
  Checks that need the whole bundle (link and path targets, index and log files) come with bundle validation.
- Profile findings use `P001` (required key), `P002` (empty value), `P003` (v0.1 form), `P100` (custom rule).
- The v0.2 module reports its findings as `E900` / `W900`.

## Open a bundle and validate it

```typescript
import { NodeBundleFileSystem } from '@quatrain/okf'
import { OkfContent, MemoryBundleFileSystem } from '@quatrain/okf-content'

const bundle = await OkfContent.openBundle(new NodeBundleFileSystem('/path/to/bundle'))
bundle.version                      // '0.3' (from okf_version), '0.2' when undeclared
bundle.meta                         // root index frontmatter: title, description, license…

for await (const concept of bundle.concepts({ current: true, unverified: true })) {
   console.log(concept.id, concept.trustTier())   // 'tables/orders', 'unverified'
}

const findings = await OkfContent.validate(bundle, { profile, now: new Date() })
// [{ file: 'tables/index.md', code: 'E004', level: 'error', line: 1, message: '…' }, …]
```

- v0.3 bundles get the bundle-level checks of the upstream validator: root index (`W125`, `W117`, `W116`),
  directory indexes (`E004`), logs (`E005`, `E006`, `W118`), non-concept files (`W120`), unreadable
  frontmatter (`E002`, `E007`), path fields (`W116`) and body links (`W115`), then each concept.
- A bundle that does not declare `okf_version` gets `W125`.
- `MemoryBundleFileSystem` holds a bundle in memory (tests, browsers, previews).

## Change concepts with plans

Every operation returns a plan `{ changes, findings }`; nothing is written until `applyPlan`.
The actor and the clock are always given, never guessed.

```typescript
const ctx = { by: 'agent/model-1', now: new Date() }

const plan = await OkfContent.createConcept(bundle,
   { path: 'metrics/revenue', type: 'Metric', title: 'Revenue', description: 'Recognized revenue.' }, ctx)
plan.changes   // [{ path: 'metrics/revenue.md', before: null, after: '---\ntype: Metric\n…' }]
await OkfContent.applyPlan(bundle.fs, plan)

await OkfContent.touchConcept(bundle, 'metrics/revenue', ctx)          // new generated: { by, at }
await OkfContent.verifyConcept(bundle, 'metrics/revenue', { by: 'human:ada', now: new Date() })
await OkfContent.deprecateConcept(bundle, 'tables/orders', { supersededBy: 'tables/sales' }, ctx)
```

- `createConcept` refuses reserved names, dot-paths, existing paths and case-only collisions.
- `touchConcept` reports `I204` when the change makes earlier verifications stop being current.
- `verifyConcept` refuses the actor that generated the content.
- `deprecateConcept` writes `superseded_by` in root form (`/tables/sales.md`) and keeps `generated`.
- `applyPlan` refuses a plan whose files changed since it was made.
- Changes keep the original text of v0.3 documents except the keys that changed.

## Move, index, scan and compose

```typescript
// Move: references are rebased, generated/verified kept, a deprecated stub stays at the old path
await OkfContent.moveConcept(bundle, 'tables/orders', 'sales/orders', ctx)

// Indexes: every directory holding concepts gets an index.md
const plan = await OkfContent.regenerateIndexes(bundle)
plan.changes.length === 0          // indexes are up to date (use it as a CI check)

// Scan: one row per concept
await OkfContent.scan(bundle, { current: true, now: new Date() })
// [{ id: 'tables/orders', type: 'Table', title: 'Orders', status: 'stable',
//    trustTier: 'human-reviewed', stale: false }, …]

// Compose: a new bundle from seed concepts and everything they reach
const pack = await OkfContent.compose(bundle, { seeds: ['guides/start'], title: 'Onboarding pack' })
await OkfContent.applyPlan(new NodeBundleFileSystem('/path/to/pack'), pack)
```

- `regenerateIndexes` keeps the frontmatter, headings, prose and external entries of an existing index. Entries to concepts are rewritten from `title` and `description`, entries to vanished files are removed, and missing children are appended. A new index below the root has no frontmatter.
- `compose` follows body links and path fields (section 6.4), copies concepts and assets unchanged and writes a root index with `okf_version`, `title`, `description` and `license`. Missing targets are reported as `W115`.

## Content hash

Every concept written by the operations carries a hash of its Markdown body
(RFC-001 §16), ready for a later signature:

```yaml
x-quatrain-content-hash: sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
```

- Only the body is hashed, with `CRLF`/`CR` turned into `LF`. The frontmatter is not, so recording a verification never changes the hash.
- `createConcept`, `touchConcept` and `moveConcept` (moved concept and stub) write it. Turn it off with `contentHash: false` in the action context, or change the producer with `contentHash: { producer: 'acme' }` (`x-acme-content-hash`).
- `verifyConcept` refuses a concept whose hash does not match its body: record the change with `touchConcept` first.
- `OkfContent.validate` checks it:
  - `X001`: the hash does not match. It is a warning, or an error with `strict: true` or a profile with `contentHash.required`.
  - `X002`: the value is malformed or uses an unknown algorithm.
  - `X003`: the hash is missing. Reported only when the profile has `contentHash.required`.

```typescript
await OkfContent.validate(bundle, { strict: true, profile: { contentHash: { producer: 'acme', required: true } } })
contentHash('\nBody.\n')       // 'sha256:…', via @noble/hashes: same result in Node and browsers
```

The `core okf` command options (`--strict`, producer) come with the CLI.

## Convert a bundle to a newer version

`OkfContent.convert` brings a bundle to a newer OKF version through adjacent steps (`0.1→0.2→0.3`). It returns a plan, so a dry run costs nothing; nothing is written until `applyPlan`. Version 0.1 is read through conversion only.

```typescript
const fs = new MemoryBundleFileSystem(files)          // or any BundleFileSystemInterface
const plan = await OkfContent.convert(fs, {
   to: '0.3',                                         // default: the latest supported version
   root: { title: 'Acme knowledge', license: 'CC-BY-4.0' },
}, { by: 'agent/converter-1', now: new Date() })
for (const finding of plan.findings) {
   OkfContent.info(finding.code, finding.file, finding.message)
}
await OkfContent.applyPlan(fs, plan)
```

- **0.1 → 0.2:** `timestamp` becomes `generated: { by, at }`. Leftovers (a body `# Citations` list, a timestamp that is not a date) are reported as `C002`. A bundle that does not declare `okf_version: "0.1"` is converted from 0.1 with `from: '0.1'`.
- **0.2 → 0.3:**
  - conversions never re-serialise files: they only splice the converted values, keeping comments, quoting, formatting and custom keys byte for byte; anything that cannot be rewritten in place is left unchanged and reported;
  - path fields and link targets (including images `![alt](path)` and reference definitions `[ref]: path` on prose lines) now resolve from the file's directory. A value that only resolves from the bundle root becomes `/value`; a value that resolves to two different existing files from the directory and from the root is kept and reported (`C012`); a value that escapes the bundle is kept and reported (`C007`); a value that resolves nowhere is kept and reported (`C001`); a path field that cannot be spliced in place (such as a flow mapping or multi-line scalar) leaves the file unchanged and is reported (`C013`);
  - concepts whose verifications are no longer current are listed (`I204`), for a person to verify again;
  - frontmatter leaves sub-directory `index.md` files (its title and description move to the parent index entry, `C003`) and `log.md` files (`C005`);
  - the root `index.md` gets `okf_version: "0.3"` spliced in place (or inserted when absent); existing `title`, `description` and `license` are kept, values passed in `root` replace them in place or append before the closing fence, and each one still missing is reported (`C004`). Nothing is invented.
- Concepts changed by the conversion get a new content hash spliced in place (unless `contentHash: false`).
- `applyPlan` refuses a plan that contains `C006` or `C010` findings without writing any file.
- `C008` and `C009` leave the sub-directory index unchanged: merge its metadata into the parent entry by hand; `validate` reports the leftover frontmatter (`E004`) until then.
- Converting again gives an empty plan.

| Code | Level | Meaning |
|---|---|---|
| C001 | warning | path or link resolves nowhere: fix by hand |
| C002 | warning | 0.1 → 0.2 left something for a person |
| C003 | info | sub-directory index frontmatter moved to the parent entry |
| C004 | warning | root metadata not provided |
| C005 | info | `log.md` frontmatter removed |
| C006 | error | frontmatter cannot be parsed: file left unchanged, fix it and convert again |
| C007 | warning | path or link escapes the bundle: fix by hand |
| C008 | warning | parent index entry has content the converter would overwrite: move title and description by hand |
| C009 | warning | sub-directory `index.md` has metadata the converter cannot move to the parent entry: move it by hand |
| C010 | error | root `okf_version`, root metadata, or content hash could not be updated in place: update it by hand and convert again |
| C011 | warning | several parent index entries point to this directory; merge them by hand |
| C012 | warning | path or link is ambiguous between the file's directory (v0.3) and the bundle root (v0.2): choose one by hand |
| C013 | warning | path field could not be rewritten in place: fix it by hand |

## Licence

AGPL-3.0-only. Rules ported from the upstream reference validator (Apache-2.0): see `NOTICE`.
