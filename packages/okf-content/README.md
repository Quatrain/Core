# @quatrain/okf-content

Versioned formatting and validation of [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) (OKF) documents.

Design: [RFC-001](https://git.qtrn.io/quatrain/core/wiki/RFC-001-okf-content).

- **One module per specification version**, implementing `OkfContentVersionModuleInterface`
  (parse, serialize, validate, trust tier, index rendering) and pinned to an upstream commit
  (`specRef`). Modules are registered in the foundation (`Okf.registerVersion` from
  `@quatrain/okf`); a released module is frozen.
- **Version detection** from the `okf_version` of the root `index.md` (`OkfContent.detectVersion`).
- Built-in versions: `0.2` (upstream `56e30af`). `0.3`, conversions and content operations follow.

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

Importing `@quatrain/okf-content` registers its built-in version modules (today: `0.2`) in
the shared registry of the foundation (`Okf.versions`).

```typescript
const v = OkfContent.module('0.2')

const document = v.parse(text)               // frontmatter + body
const issues = v.validate(document, { required: ['title'] })
v.trustTier(document.frontmatter)            // 'unverified' | 'machine-confirmed' | 'human-reviewed'
v.serialize(document)
v.renderIndex([{ heading: 'Guides', entries: [{ title: 'Onboarding', href: 'onboarding.md' }] }],
              { okfVersion: true })          // root index with okf_version: "0.2"
v.isConceptFile('index.md')                  // false (reserved)
```

The v0.2 module normalises some forms when writing (for example a bare `verified` mapping
becomes a list). Lossless editing arrives with the v0.3 module.

## Licence

AGPL-3.0-only.
