import { Okf } from '@quatrain/okf'
import { OkfContent, okfV0_3, OkfFindingInterface } from '../../../index'

const NOW = new Date('2026-07-01T00:00:00Z')

const CONCEPT = [
   '---',
   '# A comment the producer wrote',
   'type: Metric',
   'title: "Revenue"',
   'description: Recognized revenue for a fiscal year.',
   'tags: [finance, revenue]',
   'generated: { by: agent/model-1, at: "2026-06-20T22:53:05Z" }',
   'verified: { by: "human:ada", at: "2026-06-25T09:00:00Z" }',
   'x-acme-owner: team:finance',
   '---',
   '',
   '# Definition',
   '',
   'Revenue per policy.',
   '',
].join('\n')

const codes = (findings: OkfFindingInterface[]) => findings.map((f) => f.code).sort()

const check = (frontmatter: string, body = '\nBody.\n') =>
   okfV0_3.validate(okfV0_3.parse(`---\n${frontmatter}\n---\n${body}`), undefined, { now: NOW })

describe('OKF v0.3 module', () => {
   it('is registered and becomes the latest version', () => {
      expect(OkfContent.module('0.3')).toBe(okfV0_3)
      expect(Okf.latestVersion).toBe('0.3')
      expect(okfV0_3.specRef.commit).toBe('527e81a')
   })

   describe('lossless parse and serialize (section 4)', () => {
      it('gives back the exact text when nothing changed', () => {
         expect(okfV0_3.serialize(okfV0_3.parse(CONCEPT))).toBe(CONCEPT)
      })

      it('keeps a byte order mark and CRLF line endings when nothing changed', () => {
         const text = '\ufeff' + CONCEPT.replace(/\n/g, '\r\n')
         expect(okfV0_3.serialize(okfV0_3.parse(text))).toBe(text)
      })

      it('rewrites only the changed key, keeping comments, quoting and flow style', () => {
         const document = okfV0_3.parse(CONCEPT)
         document.frontmatter.description = 'Recognized revenue, per Finance.'
         const lines = okfV0_3.serialize(document).split('\n')
         const before = CONCEPT.split('\n')
         const changed = lines.filter((line, index) => line !== before[index])
         expect(changed).toEqual(['description: Recognized revenue, per Finance.'])
      })

      it('appends new keys and removes deleted keys without touching the others', () => {
         const document = okfV0_3.parse(CONCEPT)
         delete document.frontmatter.tags
         document.frontmatter.status = 'deprecated'
         const text = okfV0_3.serialize(document)
         expect(text).not.toContain('tags:')
         expect(text).toContain('status: deprecated\n---')
         expect(text).toContain('# A comment the producer wrote')
         expect(text).toContain('generated: { by: agent/model-1, at: "2026-06-20T22:53:05Z" }')
      })

      it('writes a new document with okf key order when there is no original text', () => {
         const text = okfV0_3.serialize({
            frontmatter: { title: 'Orders', type: 'Table', 'x-acme-owner': 'team:sales' },
            body: '\n# Schema\n',
         })
         expect(text).toBe('---\ntype: Table\ntitle: Orders\nx-acme-owner: team:sales\n---\n\n# Schema\n')
      })

      it('keeps timestamps as written text (YAML 1.2 core schema)', () => {
         const document = okfV0_3.parse('---\ntype: Note\nstale_after: 2026-09-23\n---\n')
         expect(document.frontmatter.stale_after).toBe('2026-09-23')
      })

      it('refuses duplicate keys with E007 and invalid YAML with E002', () => {
         expect(() => okfV0_3.parse('---\ntype: A\ntype: B\n---\n')).toThrow(/E007/)
         expect(() => okfV0_3.parse('---\ntype: [unclosed\n---\n')).toThrow(/E002/)
         expect(() => okfV0_3.parse('---\n- a list\n---\n')).toThrow(/E002/)
      })

      it('refuses a text without frontmatter', () => {
         expect(() => okfV0_3.parse('# Just markdown\n')).toThrow(/no frontmatter/)
      })
   })

   describe('validate (upstream finding codes)', () => {
      it('finds nothing in a conformant concept', () => {
         expect(okfV0_3.validate(okfV0_3.parse(CONCEPT), undefined, { now: NOW })).toEqual([])
      })

      it('W120 when there is no type', () => {
         expect(codes(check('title: Orphan'))).toEqual(['W120'])
      })

      it('W117 for non-string scalars and W110 for scalar tags', () => {
         expect(codes(check('type: Note\ntitle: 2026\ntags: a, b'))).toEqual(['W110', 'W117'])
      })

      it('W105 for an unknown status and W123 for superseded_by without deprecated', () => {
         expect(codes(check('type: Note\nstatus: retired\nsuperseded_by: /other.md'))).toEqual([
            'W105',
            'W123',
         ])
      })

      it('W102, W103, W101 and W122 on generated', () => {
         expect(codes(check('type: Note\ngenerated: agent'))).toEqual(['W102'])
         expect(codes(check('type: Note\ngenerated: { by: "someone", at: "2026-06-20T22:53:05Z" }'))).toEqual(['W103'])
         expect(codes(check('type: Note\ngenerated: { by: "human:ada", at: "2026-06-20 22:53" }'))).toEqual(['W101'])
         expect(codes(check('type: Note\ngenerated: { by: "human:ada", at: "2026-06-20" }'))).toEqual(['W122'])
      })

      it('W104 for an incomplete verification and I204 when no verification is current', () => {
         expect(codes(check('type: Note\nverified: { by: "human:ada" }'))).toEqual(['W104'])
         expect(
            codes(
               check(
                  'type: Note\ngenerated: { by: "agent/m", at: "2026-06-20T00:00:00Z" }\nverified: { by: "human:ada", at: "2026-06-01T00:00:00Z" }'
               )
            )
         ).toEqual(['I204'])
      })

      it('W106, W107 and W109 on sources', () => {
         const frontmatter = [
            'type: Note',
            'sources:',
            '  - { title: no resource }',
            '  - { id: a, resource: https://example.org/1, usage_count: 3 }',
            '  - { id: a, resource: https://example.org/2 }',
         ].join('\n')
         expect(codes(check(frontmatter))).toEqual(['W106', 'W107', 'W109'])
      })

      it('W101 for an unparsable stale_after and I201 when it has passed', () => {
         expect(codes(check('type: Note\nstale_after: soon'))).toEqual(['W101'])
         expect(codes(check('type: Note\nstale_after: "2026-01-01"'))).toEqual(['I201'])
         expect(codes(check('type: Note\nstale_after: "2027-01-01"'))).toEqual([])
      })

      it('W108 for a footnote without a source entry, ignoring code', () => {
         const body = '\nClaim.[^missing]\n\n`[^ignored]`\n\n```\n[^fenced]\n```\n'
         expect(codes(check('type: Note', body))).toEqual(['W108'])
      })

      it('I203 for unprefixed extension keys', () => {
         expect(codes(check('type: Note\nowner: ada\nx-acme-team: core'))).toEqual(['I203'])
      })

      it('checks attested computations (W111, W112, W126, W113, W114, I205)', () => {
         expect(codes(check('type: Attested Computation'))).toEqual(['I205', 'W111', 'W112'])
         const two = '\n# Computation\n\n```sql\nSELECT 1\n```\n\n```sql\nSELECT 2\n```\n'
         expect(
            codes(
               check(
                  'type: Attested Computation\nruntime: postgres\nparameters: [{ name: year }]\nexecutor: { resource: /run.md }\nattester: /check.py',
                  two
               )
            )
         ).toEqual(['W113', 'W114', 'W114', 'W126'])
      })

      it('applies the profile after the specification', () => {
         const findings = okfV0_3.validate(okfV0_3.parse(CONCEPT), { required: ['stale_after'] }, { now: NOW })
         expect(findings).toEqual([expect.objectContaining({ code: 'P001', level: 'error', key: 'stale_after' })])
      })
   })

   describe('trust tier (section 5.3)', () => {
      const fm = (generatedAt: string | undefined, ...events: [string, string][]) => ({
         ...(generatedAt ? { generated: { by: 'agent/m', at: generatedAt } } : {}),
         verified: events.map(([by, at]) => ({ by, at })),
      })

      it('counts only current verifications', () => {
         expect(okfV0_3.trustTier(fm('2026-06-20T00:00:00Z', ['human:ada', '2026-06-25T00:00:00Z']))).toBe('human-reviewed')
         expect(okfV0_3.trustTier(fm('2026-06-20T00:00:00Z', ['human:ada', '2026-06-01T00:00:00Z']))).toBe('unverified')
         expect(okfV0_3.trustTier(fm(undefined, ['human:ada', '2026-06-01T00:00:00Z']))).toBe('human-reviewed')
      })

      it('treats team and other schemes as non-human, and date-only as start of day UTC', () => {
         expect(okfV0_3.trustTier(fm('2026-06-20', ['team:fpa', '2026-06-20']))).toBe('machine-confirmed')
         expect(okfV0_3.trustTier(fm('2026-06-20T10:00:00Z', ['human:ada', '2026-06-20']))).toBe('unverified')
      })

      it('reads a bare verified mapping and ignores incomplete events', () => {
         expect(okfV0_3.trustTier({ verified: { by: 'human:ada', at: '2026-06-01T00:00:00Z' } as any })).toBe('human-reviewed')
         expect(okfV0_3.trustTier({ verified: [{ by: 'human:ada' }] as any })).toBe('unverified')
      })
   })

   describe('resolvePath (section 6)', () => {
      it('resolves both in-bundle forms and URLs', () => {
         expect(okfV0_3.resolvePath('metrics/revenue.md', '../tables/orders.md')).toEqual({ kind: 'bundle', path: 'tables/orders.md' })
         expect(okfV0_3.resolvePath('metrics/revenue.md', '/tables/orders.md')).toEqual({ kind: 'bundle', path: 'tables/orders.md' })
         expect(okfV0_3.resolvePath('metrics/revenue.md', 'https://example.org/x')).toEqual({ kind: 'external' })
      })

      it('treats a location outside the root as external and decodes percent-encoding', () => {
         expect(okfV0_3.resolvePath('a.md', '../../etc/passwd')).toEqual({ kind: 'external' })
         expect(okfV0_3.resolvePath('docs/a.md', 'my%20concept.md#part')).toEqual({ kind: 'bundle', path: 'docs/my concept.md' })
      })
   })

   describe('renderIndex (section 8)', () => {
      it('keeps existing root metadata and writes okf_version "0.3" as a quoted string', () => {
         const text = okfV0_3.renderIndex([{ heading: 'Metrics', entries: [{ title: 'Revenue', href: 'revenue.md', description: 'Recognized revenue.' }] }], {
            okfVersion: true,
            rootFrontmatter: { okf_version: '0.2', title: 'Acme finance', license: 'CC-BY-4.0', 'x-acme-owner': 'team:fpa' },
         })
         expect(text).toBe(
            '---\nokf_version: "0.3"\ntitle: Acme finance\nlicense: CC-BY-4.0\nx-acme-owner: team:fpa\n---\n\n# Metrics\n\n* [Revenue](revenue.md) - Recognized revenue.\n'
         )
      })

      it('writes no frontmatter below the root', () => {
         const text = okfV0_3.renderIndex([{ heading: 'Guides', entries: [{ title: 'A', href: 'a.md' }] }])
         expect(text.startsWith('---')).toBe(false)
      })
   })

   it('tells concept files from reserved and dot files', () => {
      expect(okfV0_3.isConceptFile('guide.md')).toBe(true)
      expect(okfV0_3.isConceptFile('INDEX.md')).toBe(true)
      expect(okfV0_3.isConceptFile('index.md')).toBe(false)
      expect(okfV0_3.isConceptFile('.draft.md')).toBe(false)
      expect(okfV0_3.isConceptFile('image.png')).toBe(false)
   })
})
