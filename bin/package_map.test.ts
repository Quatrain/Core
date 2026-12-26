import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface KindOverrideInterface {
   kind: 'library' | 'socle' | 'adapter';
   socle?: string;
   reason: string;
}

interface PackageEntryInterface {
   dir: string;
   name: string;
   description: string;
   kind: 'socle' | 'adapter' | 'library';
   socle: string | null;
   kindOverrideReason: string | null;
   dependencies: string[];
   hasTests: boolean;
   compliance: string[];
}

interface PackageMapModuleInterface {
   collect: (root?: string, overrides?: Record<string, KindOverrideInterface>) => PackageEntryInterface[];
   render: (packages: PackageEntryInterface[]) => string;
   main: (argv?: string[]) => number;
   KIND_OVERRIDES: Record<string, KindOverrideInterface>;
}

const { collect, render, main, KIND_OVERRIDES }: PackageMapModuleInterface = require('./package_map.js');

function writeJson(filePath: string, data: Record<string, unknown>): void {
   fs.mkdirSync(path.dirname(filePath), { recursive: true });
   fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function createFakeMonorepo(): string {
   const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quatrain-package-map-'));

   writeJson(path.join(root, 'packages', 'alpha', 'package.json'), {
      name: '@quatrain/alpha',
      version: '1.0.0',
      license: 'AGPL-3.0-only',
      description: 'Alpha socle | core capability. Second sentence should be dropped.',
      files: ['dist/', 'src/', 'README.md'],
      repository: {
         type: 'git',
         url: 'git+https://git.qtrn.io/Quatrain/Core.git',
         directory: 'packages/alpha',
      },
      dependencies: {},
   });
   fs.mkdirSync(path.join(root, 'packages', 'alpha', 'src'), { recursive: true });
   fs.writeFileSync(path.join(root, 'packages', 'alpha', 'src', 'index.ts'), 'export {};\n', 'utf8');

   writeJson(path.join(root, 'packages', 'alpha-one', 'package.json'), {
      name: '@quatrain/alpha-one',
      version: '1.1.0',
      license: 'AGPL-3.0-only',
      description: 'Adapter one for alpha',
      files: ['dist/', 'src/', 'README.md'],
      repository: {
         type: 'git',
         url: 'git+https://git.qtrn.io/Quatrain/Core.git',
         directory: 'packages/alpha-one',
      },
      dependencies: {
         '@quatrain/alpha': 'workspace:*',
         'third-party-lib': '^1.0.0',
      },
   });
   fs.mkdirSync(path.join(root, 'packages', 'alpha-one', 'src'), { recursive: true });
   fs.writeFileSync(
      path.join(root, 'packages', 'alpha-one', 'src', 'Adapter.test.ts'),
      'test("ok", () => {});\n',
      'utf8'
   );

   writeJson(path.join(root, 'packages', 'beta-lib', 'package.json'), {
      name: '@quatrain/beta-lib',
      version: '0.2.0',
      license: 'MIT',
      description: 'Standalone utility library',
      repository: {
         type: 'git',
         url: 'git+https://github.com/Quatrain/Core.git',
         directory: 'packages/beta-lib',
      },
      dependencies: {},
   });

   return root;
}

describe('bin/package_map.js', () => {
   let tmpRoot: string;

   beforeEach(() => {
      tmpRoot = createFakeMonorepo();
   });

   afterEach(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
   });

   test('collects kinds, socle, internal dependencies, test presence, compliance flags and escaped descriptions', () => {
      const packages = collect(tmpRoot);
      expect(packages.map((pkg) => pkg.dir)).toEqual(['alpha', 'alpha-one', 'beta-lib']);

      const alpha = packages[0];
      expect(alpha.name).toBe('@quatrain/alpha');
      expect('version' in alpha).toBe(false);
      expect(alpha.kind).toBe('socle');
      expect(alpha.socle).toBeNull();
      expect(alpha.dependencies).toEqual([]);
      expect(alpha.hasTests).toBe(false);
      expect(alpha.compliance).toEqual([]);
      expect(alpha.description).toBe('Alpha socle \\| core capability.');

      const alphaOne = packages[1];
      expect(alphaOne.name).toBe('@quatrain/alpha-one');
      expect('version' in alphaOne).toBe(false);
      expect(alphaOne.kind).toBe('adapter');
      expect(alphaOne.socle).toBe('alpha');
      expect(alphaOne.dependencies).toEqual(['alpha']);
      expect(alphaOne.hasTests).toBe(true);
      expect(alphaOne.compliance).toEqual([]);

      const betaLib = packages[2];
      expect(betaLib.name).toBe('@quatrain/beta-lib');
      expect('version' in betaLib).toBe(false);
      expect(betaLib.kind).toBe('library');
      expect(betaLib.socle).toBeNull();
      expect(betaLib.dependencies).toEqual([]);
      expect(betaLib.hasTests).toBe(false);
      expect(betaLib.compliance).toEqual([
         'license: MIT',
         'missing files whitelist',
         'repository not on git.qtrn.io',
      ]);
   });

   test('renders deterministic OKF v0.3 markdown grouped by socle then libraries with no date', () => {
      const packages = collect(tmpRoot);
      const firstRender = render(packages);
      const secondRender = render(packages);

      expect(firstRender).toBe(secondRender);
      expect(firstRender).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(firstRender).toContain('type: reference');
      expect(firstRender).toContain('title: Quatrain Core package map');
      expect(firstRender).toContain('category: quatrain-core');
      expect(firstRender).toContain('status: stable');
      expect(firstRender).toContain('generated: { by: tool/package_map.js }');
      expect(firstRender).toContain('<socle>-<implementation>');
      expect(firstRender).toContain('unless');
      expect(firstRender).toContain(
         'Summary: 3 packages (1 socles, 1 adapters, 1 libraries) — 2 without tests, 3 compliance issues.'
      );
      expect(firstRender).toContain('| Package | Kind | Tests | Depends on | Notes |');
      expect(firstRender).not.toContain('| Version |');
      expect(firstRender).toContain('| `@quatrain/alpha` | socle | no | — |  |');
      expect(firstRender).toContain('| `@quatrain/alpha-one` | adapter (alpha) | yes | alpha |  |');
      expect(firstRender).toContain(
         '| `@quatrain/beta-lib` | library | no | — | license: MIT, missing files whitelist, repository not on git.qtrn.io |'
      );

      const alphaIndex = firstRender.indexOf('@quatrain/alpha`');
      const alphaOneIndex = firstRender.indexOf('@quatrain/alpha-one`');
      const betaLibIndex = firstRender.indexOf('@quatrain/beta-lib`');
      expect(alphaIndex).toBeGreaterThan(-1);
      expect(alphaOneIndex).toBeGreaterThan(alphaIndex);
      expect(betaLibIndex).toBeGreaterThan(alphaOneIndex);

      expect(firstRender).toContain('license: MIT');
      expect(firstRender).toContain('missing files whitelist');
      expect(firstRender).toContain('repository not on git.qtrn.io');
   });

   test('bumping a package version or adding a second test file leaves render() output unchanged', () => {
      const baseline = render(collect(tmpRoot));

      const alphaManifestPath = path.join(tmpRoot, 'packages', 'alpha', 'package.json');
      const alphaManifest: Record<string, unknown> = JSON.parse(fs.readFileSync(alphaManifestPath, 'utf8'));
      alphaManifest.version = '2.0.0';
      writeJson(alphaManifestPath, alphaManifest);

      expect(render(collect(tmpRoot))).toBe(baseline);

      fs.writeFileSync(
         path.join(tmpRoot, 'packages', 'alpha-one', 'src', 'Extra.spec.ts'),
         'test("extra", () => {});\n',
         'utf8'
      );

      expect(render(collect(tmpRoot))).toBe(baseline);
   });

   test('escapes pipe characters in rendered table cells and descriptions', () => {
      const packages = collect(tmpRoot);
      const alpha = packages[0];
      expect(alpha.description).not.toMatch(/(?<!\\)\|/);
      expect(alpha.description).toContain('\\|');

      const rendered = render([
         {
            ...alpha,
            compliance: ['custom | flag'],
         },
      ]);
      expect(rendered).toContain('custom \\| flag');
   });

   test('main --check returns 1 before writing and 0 after writing', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
         expect(main(['--check', '--root', tmpRoot])).toBe(1);
         expect(errorSpy).toHaveBeenCalledWith(
            'knowledge/package-map.md is out of date: run node bin/package_map.js'
         );

         expect(main(['--root', tmpRoot])).toBe(0);
         const writtenPath = path.join(tmpRoot, 'knowledge', 'package-map.md');
         expect(fs.existsSync(writtenPath)).toBe(true);

         expect(main(['--check', '--root', tmpRoot])).toBe(0);
      } finally {
         errorSpy.mockRestore();
      }
   });

   test('validates repository host using parsed URL hostname', () => {
      writeJson(path.join(tmpRoot, 'packages', 'spoof-path', 'package.json'), {
         name: '@quatrain/spoof-path',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'https://example.org/git.qtrn.io/x',
         },
      });
      writeJson(path.join(tmpRoot, 'packages', 'spoof-host', 'package.json'), {
         name: '@quatrain/spoof-host',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'git+https://git.qtrn.io.example.org/Quatrain/Core.git',
         },
      });
      writeJson(path.join(tmpRoot, 'packages', 'unparsable-repo', 'package.json'), {
         name: '@quatrain/unparsable-repo',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'git+not a valid url',
         },
      });
      writeJson(path.join(tmpRoot, 'packages', 'valid-https', 'package.json'), {
         name: '@quatrain/valid-https',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'https://git.qtrn.io/Quatrain/Core.git',
         },
      });

      const byDir = new Map(collect(tmpRoot).map((pkg) => [pkg.dir, pkg]));
      expect(byDir.get('spoof-path')?.compliance).toEqual(['repository not on git.qtrn.io']);
      expect(byDir.get('spoof-host')?.compliance).toEqual(['repository not on git.qtrn.io']);
      expect(byDir.get('unparsable-repo')?.compliance).toEqual(['repository not on git.qtrn.io']);
      expect(byDir.get('valid-https')?.compliance).toEqual([]);
   });

   test('throws in collect and returns 1 in main when package.json is missing a string name', () => {
      writeJson(path.join(tmpRoot, 'packages', 'nameless-pkg', 'package.json'), {
         version: '1.0.0',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'git+https://git.qtrn.io/Quatrain/Core.git',
         },
      });

      expect(() => collect(tmpRoot)).toThrow(/nameless-pkg/);

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
         expect(main(['--root', tmpRoot])).toBe(1);
         expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('nameless-pkg'));
      } finally {
         errorSpy.mockRestore();
      }
   });

   test('throws in collect when package.json name is not a non-empty string', () => {
      writeJson(path.join(tmpRoot, 'packages', 'bad-name-pkg', 'package.json'), {
         name: 42,
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: {
            type: 'git',
            url: 'git+https://git.qtrn.io/Quatrain/Core.git',
         },
      });

      expect(() => collect(tmpRoot)).toThrow(/bad-name-pkg/);
   });

   test('applies explicit KIND_OVERRIDES over naming heuristic and renders override reason in Notes', () => {
      expect(KIND_OVERRIDES['okf-content']).toEqual({
         kind: 'library',
         reason: 'content operations over the okf foundation, not an implementation of its contract',
      });
      expect(KIND_OVERRIDES['backend-migrations']).toEqual({
         kind: 'library',
         reason: 'migration engine using backends, not a backend implementation',
      });

      writeJson(path.join(tmpRoot, 'packages', 'okf', 'package.json'), {
         name: '@quatrain/okf',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });
      writeJson(path.join(tmpRoot, 'packages', 'okf-ingest', 'package.json'), {
         name: '@quatrain/okf-ingest',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });
      writeJson(path.join(tmpRoot, 'packages', 'okf-content', 'package.json'), {
         name: '@quatrain/okf-content',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });
      writeJson(path.join(tmpRoot, 'packages', 'backend', 'package.json'), {
         name: '@quatrain/backend',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });
      writeJson(path.join(tmpRoot, 'packages', 'backend-postgres', 'package.json'), {
         name: '@quatrain/backend-postgres',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });
      writeJson(path.join(tmpRoot, 'packages', 'backend-migrations', 'package.json'), {
         name: '@quatrain/backend-migrations',
         license: 'AGPL-3.0-only',
         files: ['dist/'],
         repository: { type: 'git', url: 'git+https://git.qtrn.io/Quatrain/Core.git' },
      });

      const packages = collect(tmpRoot);
      const byDir = new Map(packages.map((pkg) => [pkg.dir, pkg]));

      expect(byDir.get('okf-content')?.kind).toBe('library');
      expect(byDir.get('okf-content')?.socle).toBeNull();
      expect(byDir.get('okf-content')?.kindOverrideReason).toBe(
         'content operations over the okf foundation, not an implementation of its contract'
      );

      expect(byDir.get('backend-migrations')?.kind).toBe('library');
      expect(byDir.get('backend-migrations')?.socle).toBeNull();
      expect(byDir.get('backend-migrations')?.kindOverrideReason).toBe(
         'migration engine using backends, not a backend implementation'
      );

      const rendered = render(packages);
      expect(rendered).toContain(
         '| `@quatrain/okf-content` | library | no | — | kind overridden: content operations over the okf foundation, not an implementation of its contract |'
      );
      expect(rendered).toContain(
         '| `@quatrain/backend-migrations` | library | no | — | kind overridden: migration engine using backends, not a backend implementation |'
      );
      expect(rendered).toContain('3 compliance issues.');

      const customPackages = collect(tmpRoot, {
         'beta-lib': {
            kind: 'adapter',
            socle: 'alpha',
            reason: 'custom adapter override',
         },
      });
      const customBeta = customPackages.find((pkg) => pkg.dir === 'beta-lib');
      expect(customBeta?.kind).toBe('adapter');
      expect(customBeta?.socle).toBe('alpha');
      expect(customBeta?.kindOverrideReason).toBe('custom adapter override');

      const customRendered = render(customPackages);
      expect(customRendered).toContain(
         '| `@quatrain/beta-lib` | adapter (alpha) | no | — | license: MIT, missing files whitelist, repository not on git.qtrn.io, kind overridden: custom adapter override |'
      );
   });

   describe('drift detection with main --check', () => {
      function writeBaselineMap(): string {
         expect(main(['--root', tmpRoot])).toBe(0);
         expect(main(['--check', '--root', tmpRoot])).toBe(0);
         return path.join(tmpRoot, 'knowledge', 'package-map.md');
      }

      test('returns 1 when one character of the generated file is edited', () => {
         const mapPath = writeBaselineMap();
         const content = fs.readFileSync(mapPath, 'utf8');
         fs.writeFileSync(mapPath, content.replace('# Quatrain', '# quatrain'), 'utf8');

         const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
         try {
            expect(main(['--check', '--root', tmpRoot])).toBe(1);
         } finally {
            errorSpy.mockRestore();
         }
      });

      test('returns 1 when an internal dependency changes', () => {
         writeBaselineMap();
         const manifestPath = path.join(tmpRoot, 'packages', 'alpha-one', 'package.json');
         const manifest: Record<string, unknown> = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
         manifest.dependencies = {
            '@quatrain/alpha': 'workspace:*',
            '@quatrain/beta-lib': 'workspace:*',
            'third-party-lib': '^1.0.0',
         };
         writeJson(manifestPath, manifest);

         const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
         try {
            expect(main(['--check', '--root', tmpRoot])).toBe(1);
         } finally {
            errorSpy.mockRestore();
         }
      });

      test('returns 1 when the last test file of a package is removed', () => {
         writeBaselineMap();
         fs.unlinkSync(path.join(tmpRoot, 'packages', 'alpha-one', 'src', 'Adapter.test.ts'));

         const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
         try {
            expect(main(['--check', '--root', tmpRoot])).toBe(1);
         } finally {
            errorSpy.mockRestore();
         }
      });

      test('returns 1 when a package licence becomes non-compliant', () => {
         writeBaselineMap();
         const manifestPath = path.join(tmpRoot, 'packages', 'alpha', 'package.json');
         const manifest: Record<string, unknown> = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
         manifest.license = 'MIT';
         writeJson(manifestPath, manifest);

         const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
         try {
            expect(main(['--check', '--root', tmpRoot])).toBe(1);
         } finally {
            errorSpy.mockRestore();
         }
      });

      test('returns 1 when a new package is added', () => {
         writeBaselineMap();
         writeJson(path.join(tmpRoot, 'packages', 'gamma', 'package.json'), {
            name: '@quatrain/gamma',
            version: '1.0.0',
            license: 'AGPL-3.0-only',
            files: ['dist/'],
            repository: {
               type: 'git',
               url: 'git+https://git.qtrn.io/Quatrain/Core.git',
               directory: 'packages/gamma',
            },
            dependencies: {},
         });

         const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
         try {
            expect(main(['--check', '--root', tmpRoot])).toBe(1);
         } finally {
            errorSpy.mockRestore();
         }
      });
   });
});
