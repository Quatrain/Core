/**
 * @quatrain/okf-content - OKF v0.2 module
 * @description Wraps the v0.2 document implementation of `@quatrain/okf`
 * @license AGPL-3.0-only
 */

import {
   isOkfConceptFile,
   okfTrustTier,
   parseOkfDocument,
   renderOkfIndex,
   serializeOkfDocument,
   validateOkfDocument,
} from '@quatrain/okf'
import { OkfContentVersionModuleInterface } from '../../types'
import { resolveBundleValue } from '../../common/paths'

/**
 * OKF v0.2, pinned to upstream commit `56e30af` (last v0.2 state of the specification).
 *
 * The implementation still lives in `@quatrain/okf` (`document/*`): moving it here would
 * make `@quatrain/okf` depend on this package for its compatibility re-exports, a cycle.
 * See RFC-001 §15.
 */
const v0_2: OkfContentVersionModuleInterface = {
   version: '0.2',
   specRef: {
      commit: '56e30af',
      url: 'https://github.com/open-knowledge-format/open-knowledge-format/blob/56e30af/SPEC.md',
   },
   isConceptFile: (fileName: string) => isOkfConceptFile(fileName),
   parse: (text: string) => parseOkfDocument(text),
   serialize: (document) => serializeOkfDocument(document),
   validate: (document, profile) =>
      validateOkfDocument(document, profile).map((issue) => ({
         code: issue.severity === 'error' ? 'E900' : 'W900',
         level: issue.severity,
         message: issue.message,
         key: issue.key,
      })),
   resolvePath: (_fromFile, value) => resolveBundleValue('', value),
   trustTier: (frontmatter) => okfTrustTier(frontmatter),
   renderIndex: (sections, options) =>
      renderOkfIndex(sections, {
         ...options,
         okfVersion: options?.okfVersion === true ? '0.2' : options?.okfVersion,
      }),
}

/** The frozen v0.2 module. */
export const okfV0_2: OkfContentVersionModuleInterface = Object.freeze(v0_2)
