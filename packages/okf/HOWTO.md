# HOWTO - Using the @quatrain/okf Adapter

This guide presents the most common usage scenarios for the OKF backend storage adapter.

---

## 1. Registering the OKF Adapter

To tell the Quatrain framework to persist models into local JSON files, register the `OKFBackendAdapter` in your application setup:

```typescript
import { Backend } from '@quatrain/backend';
import { OKFBackendAdapter } from '@quatrain/okf';

const okfAdapter = new OKFBackendAdapter({
   config: {
      database: '/path/to/my/data/okf' // Root folder for JSON files
   }
});

// Set as default database backend
Backend.addBackend(okfAdapter, 'default', true);
```

---

## 2. Declaring Models and Saving Data

Define models inheriting from `PersistedBaseObject`:

```typescript
import { PersistedBaseObject } from '@quatrain/backend';
import { StringProperty } from '@quatrain/core';

class Note extends PersistedBaseObject {
   static COLLECTION = 'notes';
   static PROPS_DEFINITION = [
      { name: 'name', type: StringProperty.TYPE }
   ];
}
```

To save files, instantiate your model and save it:

```typescript
const note = await Note.factory();
note.set('name', 'Note 4');
note.set('createdBy', 'user@example.com'); // Written with the record

await note.save(); // Generates /path/to/my/data/okf/notes/{uid}.md
```

---

## 3. Querying Local Files

Use the repository interface to search the flat-file structure:

```typescript
const query = Note.query().filter('name', 'eq', 'Note 4');
const results = await Note.repository().query(query);

results.items.forEach((item) => {
   console.log(item.val('name'));
});
```

---

## 4. Using the OKF Foundation (`Okf`)

`Okf` is the base class of the OKF packages. It holds the bundle file system adapters, the
registry of specification version modules, the `Okf` logger scope and helpers shared by
every version.

### Register a bundle file system

```typescript
import { Okf, NodeBundleFileSystem } from '@quatrain/okf';

Okf.addAdapter(new NodeBundleFileSystem('/path/to/bundle'), 'docs', true);

const bundle = Okf.getAdapter();          // default adapter
await bundle.write('topics/acme.md', '# Acme\n');
await bundle.list();                      // ['topics/acme.md']
```

Paths are POSIX and relative to the bundle root; a leading `/` also means the root.
Any path leaving the root, including through a symbolic link, throws `OkfPathEscapeError`.

### Register and select version modules

Content packages register one module per OKF specification version:

```typescript
Okf.registerVersion({ version: '0.3', specRef: { commit: '<upstream commit>', url: '<spec url>' } });

Okf.versions;            // ['0.2', '0.3'] — ascending
Okf.latestVersion;       // '0.3' — default target for writing
Okf.getVersion('0.9');   // throws OkfUnsupportedVersionError (lists supported versions)
```

A released module is frozen: registering a different module for an existing version throws.

### Shared helpers

```typescript
Okf.parseActor('human:alice');          // { kind: 'human', id: 'alice' }
Okf.datetime(new Date());               // '2026-01-02T03:04:05Z'
Okf.isDatetime('2026-01-02');           // false (an explicit offset is required)
Okf.normalizeBundlePath('/a/./b/../c.md'); // 'a/c.md'
```
