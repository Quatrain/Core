/**
 * @quatrain/okf-content - Splice verification unit tests
 * @description Direct tests for verifyTopLevelSplice and verifyPathFieldSplice
 * @license AGPL-3.0-only
 */

import { verifyPathFieldSplice, verifyTopLevelSplice } from '../v0_2ToV0_3'

const TOP_LEVEL_ORIGINAL = [
   'okf_version: "0.2"',
   'title: Original title',
   'description: Kept description',
   '',
].join('\n')

const SOURCES_ORIGINAL = [
   'type: guide',
   'title: Guide',
   'sources:',
   '  - resource: old/source.md',
   '    role: primary',
   '  - resource: other/source.md',
   '    role: secondary',
   '',
].join('\n')

const EXECUTOR_ORIGINAL = [
   'type: guide',
   'title: Guide',
   'executor:',
   '  resource: old/runner.md',
   '  kind: script',
   '',
].join('\n')

describe('verifyTopLevelSplice', () => {
   it('returns true for a correct plain scalar edit', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: Updated title',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(true)
   })

   it('returns true for a correct single-quoted scalar edit', () => {
      const edited = [
         'okf_version: "0.2"',
         "title: 'Updated title'",
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(true)
   })

   it('returns true for a correct double-quoted scalar edit', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: "Updated title"',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(true)
   })

   it('returns false when the edited value reads back as a number', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: .5',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', '.5')).toBe(false)
   })

   it('returns false when the edited value reads back as a boolean', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: true',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'true')).toBe(false)
   })

   it('returns false when the edited value reads back as null', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: null',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'null')).toBe(false)
   })

   it('returns false when another key changed value', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: Updated title',
         'description: Altered description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(false)
   })

   it('returns false when another key disappeared', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: Updated title',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(false)
   })

   it('returns false when a new key appeared', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: Updated title',
         'description: Kept description',
         'extra: injected',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'Updated title')).toBe(false)
   })

   it('returns false when the edited block no longer parses', () => {
      const edited = [
         'okf_version: "0.2"',
         'title: "unterminated',
         'description: Kept description',
         '',
      ].join('\n')
      expect(verifyTopLevelSplice(TOP_LEVEL_ORIGINAL, edited, 'title', 'unterminated')).toBe(false)
   })
})

describe('verifyPathFieldSplice', () => {
   it('returns true for a correct plain scalar edit', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: /old/source.md',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(true)
   })

   it('returns true for a correct single-quoted scalar edit', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         "  - resource: '/old/source.md'",
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(true)
   })

   it('returns true for a correct double-quoted scalar edit', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: "/old/source.md"',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(true)
   })

   it('returns true for a correct nested map field edit', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'executor:',
         '  resource: /old/runner.md',
         '  kind: script',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(EXECUTOR_ORIGINAL, edited, 'executor.resource', '/old/runner.md')
      ).toBe(true)
   })

   it('returns false when the edited value reads back as a number', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: .5',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '.5')).toBe(
         false
      )
   })

   it('returns false when the edited value reads back as a boolean', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: true',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', 'true')).toBe(
         false
      )
   })

   it('returns false when the edited value reads back as null', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: null',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', 'null')).toBe(
         false
      )
   })

   it('returns false when another top-level key changed value', () => {
      const edited = [
         'type: guide',
         'title: Altered',
         'sources:',
         '  - resource: /old/source.md',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when another nested key changed value', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: /old/source.md',
         '    role: altered',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when another top-level key disappeared', () => {
      const edited = [
         'type: guide',
         'sources:',
         '  - resource: /old/source.md',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when another nested key disappeared', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: /old/source.md',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when a new top-level key appeared', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'extra: injected',
         'sources:',
         '  - resource: /old/source.md',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when a new nested key appeared', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: /old/source.md',
         '    role: primary',
         '    extra: injected',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', '/old/source.md')
      ).toBe(false)
   })

   it('returns false when the edited block no longer parses', () => {
      const edited = [
         'type: guide',
         'title: Guide',
         'sources:',
         '  - resource: "unterminated',
         '    role: primary',
         '  - resource: other/source.md',
         '    role: secondary',
         '',
      ].join('\n')
      expect(
         verifyPathFieldSplice(SOURCES_ORIGINAL, edited, 'sources[0].resource', 'unterminated')
      ).toBe(false)
   })
})
