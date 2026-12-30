/**
 * @quatrain/okf-content - OKF v0.3 module
 * @license AGPL-3.0-only
 */

import { renderOkfIndex } from '@quatrain/okf'
import { stringify } from 'yaml'
import { OkfContentVersionModuleInterface } from '../../types'
import { bundleDirname, resolveBundleValue } from '../../common/paths'
import { parseV0_3, serializeV0_3 } from './document'
import { trustTierV0_3 } from './rules'
import { validateV0_3 } from './validate'
import { validateBundleV0_3 } from './bundle'

export { OkfFrontmatterError } from './document'
export { parseTimestamp } from './rules'

const RESERVED = ['index.md', 'log.md']

const v0_3: OkfContentVersionModuleInterface = {
   version: '0.3',
   specRef: {
      commit: '527e81a',
      url: 'https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md',
   },
   isConceptFile: (fileName: string) =>
      fileName.endsWith('.md') && !fileName.startsWith('.') && !RESERVED.includes(fileName),
   parse: parseV0_3,
   serialize: serializeV0_3,
   validate: validateV0_3,
   validateBundle: validateBundleV0_3,
   trustTier: (frontmatter) => trustTierV0_3(frontmatter),
   resolvePath: (fromFile, value) => resolveBundleValue(bundleDirname(fromFile), value),
   renderIndex: (sections, options = {}) => {
      const body = renderOkfIndex(sections, { title: options.title, preamble: options.preamble })
      const metadata: Record<string, unknown> = { ...(options.rootFrontmatter ?? {}) }
      if (options.okfVersion) {
         metadata.okf_version = options.okfVersion === true ? '0.3' : options.okfVersion
      }
      if (Object.keys(metadata).length === 0) {
         return body
      }
      const { okf_version, ...rest } = metadata
      const ordered = okf_version !== undefined ? { okf_version, ...rest } : rest
      return `---\n${stringify(ordered, { lineWidth: 0 })}---\n\n${body}`
   },
}

/** OKF v0.3, pinned to upstream commit `527e81a`. Frozen. */
export const okfV0_3: OkfContentVersionModuleInterface = Object.freeze(v0_3)
