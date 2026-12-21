import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface PackageEntryInterface {
   dir: string;
   name: string;
   description: string;
   kind: 'socle' | 'adapter' | 'library';
   socle: string | null;
   dependencies: string[];
   hasTests: boolean;
   compliance: string[];
}

interface PackageMapModuleInterface {
   collect: (root?: string) => PackageEntryInterface[];
   render: (packages: PackageEntryInterface[]) => string;
   main: (argv?: string[]) => number;
}

const { collect, render, main }: PackageMapModuleInterface = require('./package_map.js');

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
});
