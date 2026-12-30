/**
 * Generates the Quatrain Core package map (`knowledge/package-map.md`) from `packages/*\/package.json`.
 *
 * Scans every workspace package under `packages/`, classifies each as `socle`, `adapter` or
 * `library`, checks for test files under `src/`, extracts internal `@quatrain/*` dependencies and
 * checks manifest compliance (AGPL-3.0-only licence, `files` whitelist, `git.qtrn.io` repository).
 *
 * Usage:
 *   node bin/package_map.js                  write `knowledge/package-map.md`
 *   node bin/package_map.js --check          exit 1 if `knowledge/package-map.md` is out of date
 *   node bin/package_map.js --root <dir>     override the repository root directory
 */
const fs = require('node:fs');
const path = require('node:path');

const repositoryRoot = path.join(__dirname, '..');
const SCOPE_PREFIX = '@quatrain/';
const REQUIRED_LICENSE = 'AGPL-3.0-only';
const TEST_FILE_PATTERN = /\.(test|spec)\.ts$/;
const FORGE_HOST = 'git.qtrn.io';
const MAX_DESCRIPTION_LENGTH = 120;
const KIND_OVERRIDES = {
   'okf-content': {
      kind: 'library',
      reason: 'content operations over the okf foundation, not an implementation of its contract',
   },
   'backend-migrations': {
      kind: 'library',
      reason: 'migration engine using backends, not a backend implementation',
   },
};

/** Locale-independent lexicographical string comparator. */
function compareStrings(a, b) {
   if (a < b) {
      return -1;
   }
   if (a > b) {
      return 1;
   }
   return 0;
}

/** Escapes Markdown table pipe characters. */
function escapeCell(value) {
   return String(value).replace(/\|/g, '\\|');
}

/** Extracts the first sentence (max 120 chars) and escapes pipe characters. */
function formatDescription(raw) {
   if (typeof raw !== 'string') {
      return '';
   }
   const normalized = raw.replace(/\s+/g, ' ').trim();
   if (normalized === '') {
      return '';
   }
   const match = normalized.match(/^(.*?[.!?])(?:\s|$)/);
   let sentence = match ? match[1] : normalized;
   if (sentence.length > MAX_DESCRIPTION_LENGTH) {
      sentence = `${sentence.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
   }
   return escapeCell(sentence);
}

/** Checks whether at least one `*.test.ts` or `*.spec.ts` file exists recursively under `dir`. */
function hasTestFiles(dir) {
   if (!fs.existsSync(dir)) {
      return false;
   }
   for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
         if (hasTestFiles(fullPath)) {
            return true;
         }
      } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
         return true;
      }
   }
   return false;
}

/** Extracts sorted internal `@quatrain/*` dependencies without the scope prefix. */
function collectInternalDependencies(manifest) {
   if (!manifest.dependencies || typeof manifest.dependencies !== 'object') {
      return [];
   }
   return Object.keys(manifest.dependencies)
      .filter((dep) => dep.startsWith(SCOPE_PREFIX))
      .map((dep) => dep.slice(SCOPE_PREFIX.length))
      .sort(compareStrings);
}

/** Checks whether a repository URL resolves to the `git.qtrn.io` host. */
function isForgeRepositoryUrl(repoUrl) {
   if (typeof repoUrl !== 'string') {
      return false;
   }
   const normalized = repoUrl.trim().replace(/^git\+/i, '');
   if (normalized === '') {
      return false;
   }
   try {
      return new URL(normalized).hostname.toLowerCase() === FORGE_HOST;
   } catch {
      return false;
   }
}

/** Checks whether `overrides` defines an own entry for `dir`. */
function hasOverride(overrides, dir) {
   return Boolean(overrides) && Object.prototype.hasOwnProperty.call(overrides, dir);
}

/** Computes manifest compliance flags for a package. */
function collectComplianceFlags(manifest) {
   const flags = [];
   if (!manifest.license) {
      flags.push('missing license');
   } else if (manifest.license !== REQUIRED_LICENSE) {
      flags.push(`license: ${manifest.license}`);
   }

   if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      flags.push('missing files whitelist');
   }

   let repoUrl = '';
   if (typeof manifest.repository === 'string') {
      repoUrl = manifest.repository;
   } else if (manifest.repository && typeof manifest.repository.url === 'string') {
      repoUrl = manifest.repository.url;
   }
   if (!isForgeRepositoryUrl(repoUrl)) {
      flags.push('repository not on git.qtrn.io');
   }

   return flags;
}

/** Collects metadata for every package under `<root>/packages/*`. */
function collect(root = repositoryRoot, overrides = KIND_OVERRIDES) {
   const packagesDir = path.join(root, 'packages');
   if (!fs.existsSync(packagesDir)) {
      return [];
   }

   const dirs = fs
      .readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(packagesDir, entry.name, 'package.json')))
      .map((entry) => entry.name)
      .sort(compareStrings);

   return dirs.map((dir) => {
      const packageDir = path.join(packagesDir, dir);
      const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));

      if (typeof manifest.name !== 'string' || manifest.name.trim() === '') {
         throw new Error(`Missing or invalid "name" in packages/${dir}/package.json`);
      }

      const override = hasOverride(overrides, dir) ? overrides[dir] : null;
      const parentSocle = dirs.find((other) => other !== dir && dir.startsWith(`${other}-`)) || null;
      const hasAdapters = dirs.some((other) => {
         if (other === dir) {
            return false;
         }
         if (hasOverride(overrides, other)) {
            return overrides[other].kind === 'adapter' && overrides[other].socle === dir;
         }
         return other.startsWith(`${dir}-`);
      });

      let kind = 'library';
      let socle = null;
      let kindOverrideReason = null;
      if (override !== null) {
         kind = override.kind;
         socle = typeof override.socle === 'string' ? override.socle : null;
         kindOverrideReason = override.reason;
      } else if (parentSocle !== null) {
         kind = 'adapter';
         socle = parentSocle;
      } else if (hasAdapters) {
         kind = 'socle';
      }

      return {
         dir,
         name: manifest.name,
         description: formatDescription(manifest.description),
         kind,
         socle,
         kindOverrideReason,
         dependencies: collectInternalDependencies(manifest),
         hasTests: hasTestFiles(path.join(packageDir, 'src')),
         compliance: collectComplianceFlags(manifest),
      };
   });
}

/** Orders packages: socles first with their adapters right after, then libraries. */
function orderPackages(packages) {
   const socles = packages.filter((pkg) => pkg.kind === 'socle').sort((a, b) => compareStrings(a.dir, b.dir));
   const adapters = packages.filter((pkg) => pkg.kind === 'adapter').sort((a, b) => compareStrings(a.dir, b.dir));
   const libraries = packages.filter((pkg) => pkg.kind === 'library').sort((a, b) => compareStrings(a.dir, b.dir));

   const adaptersBySocle = new Map();
   for (const adapter of adapters) {
      const key = adapter.socle || '';
      if (!adaptersBySocle.has(key)) {
         adaptersBySocle.set(key, []);
      }
      adaptersBySocle.get(key).push(adapter);
   }

   const ordered = [];
   const placedSocles = new Set();
   for (const socle of socles) {
      ordered.push(socle);
      placedSocles.add(socle.dir);
      const children = adaptersBySocle.get(socle.dir) || [];
      for (const child of children) {
         ordered.push(child);
      }
   }

   for (const [key, children] of adaptersBySocle.entries()) {
      if (!placedSocles.has(key)) {
         for (const child of children) {
            ordered.push(child);
         }
      }
   }

   for (const library of libraries) {
      ordered.push(library);
   }

   return ordered;
}

/** Renders the package list as a deterministic OKF v0.3 Markdown document. */
function render(packages) {
   const ordered = orderPackages(packages);
   const total = ordered.length;
   const socleCount = ordered.filter((pkg) => pkg.kind === 'socle').length;
   const adapterCount = ordered.filter((pkg) => pkg.kind === 'adapter').length;
   const libraryCount = ordered.filter((pkg) => pkg.kind === 'library').length;
   const withoutTestsCount = ordered.filter((pkg) => !pkg.hasTests).length;
   const complianceIssuesCount = ordered.reduce((sum, pkg) => sum + pkg.compliance.length, 0);

   const lines = [
      '---',
      'okf_version: "0.3"',
      'type: reference',
      'title: Quatrain Core package map',
      'description: Generated inventory of every package in the Quatrain Core monorepo, grouped by socle with dependencies, test presence and compliance flags.',
      'tags: [quatrain-core, packages]',
      'category: quatrain-core',
      'status: stable',
      'generated: { by: tool/package_map.js }',
      '---',
      '',
      '# Quatrain Core package map',
      '',
      'Generated by `node bin/package_map.js` and checked in CI (`node bin/package_map.js --check`). Do not edit by hand. Package kinds are inferred from the `<socle>-<implementation>` naming convention unless explicitly overridden in `KIND_OVERRIDES` (noted as `kind overridden: <reason>` in the Notes column).',
      '',
      `Summary: ${total} packages (${socleCount} socles, ${adapterCount} adapters, ${libraryCount} libraries) — ${withoutTestsCount} without tests, ${complianceIssuesCount} compliance issues.`,
      '',
      '| Package | Kind | Tests | Depends on | Notes |',
      '| --- | --- | --- | --- | --- |',
   ];

   for (const pkg of ordered) {
      const pkgCell = `\`${escapeCell(pkg.name)}\``;
      const kindCell = pkg.kind === 'adapter' && pkg.socle ? `adapter (${escapeCell(pkg.socle)})` : pkg.kind;
      const testsCell = pkg.hasTests ? 'yes' : 'no';
      const depsCell = pkg.dependencies.length > 0 ? escapeCell(pkg.dependencies.join(', ')) : '—';
      const notes = [...pkg.compliance];
      if (pkg.kindOverrideReason) {
         notes.push(`kind overridden: ${pkg.kindOverrideReason}`);
      }
      const notesCell = notes.length > 0 ? escapeCell(notes.join(', ')) : '';
      lines.push(`| ${pkgCell} | ${kindCell} | ${testsCell} | ${depsCell} | ${notesCell} |`);
   }

   return `${lines.join('\n')}\n`;
}

/** Parses CLI arguments for `main`. */
function parseArgs(argv) {
   let check = false;
   let root = process.env.PACKAGE_MAP_ROOT || repositoryRoot;

   for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === '--check') {
         check = true;
      } else if (arg === '--root') {
         const value = argv[i + 1];
         if (value === undefined || value.startsWith('--')) {
            throw new Error('Option --root requires a directory path.');
         }
         root = path.resolve(value);
         i += 1;
      } else {
         throw new Error(`Unknown argument: ${arg}`);
      }
   }

   return { check, root };
}

/** CLI entry point; returns 0 on success and 1 on error or when `--check` detects drift. */
function main(argv = []) {
   try {
      const { check, root } = parseArgs(argv);
      const outputPath = path.join(root, 'knowledge', 'package-map.md');
      const packages = collect(root);
      const expected = render(packages);

      if (check) {
         const current = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : null;
         if (current !== expected) {
            console.error('knowledge/package-map.md is out of date: run node bin/package_map.js');
            return 1;
         }
         return 0;
      }

      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, expected, 'utf8');
      return 0;
   } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
   }
}

module.exports = { collect, render, main, KIND_OVERRIDES };

if (require.main === module) {
   process.exit(main(process.argv.slice(2)));
}
