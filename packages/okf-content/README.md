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

## Licence

AGPL-3.0-only. Rules ported from the upstream reference validator (Apache-2.0): see `NOTICE`.
