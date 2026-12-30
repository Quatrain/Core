/**
 * @quatrain/okf-content - OKF v0.3 bundle validation
 * @description Reserved files, links and path fields (sections 3, 6, 8, 9)
 * @license AGPL-3.0-only
 *
 * Rules and finding codes ported from the upstream reference validator
 * (open-knowledge-format, skills/okf-generate/scripts/validate.py @ 527e81a),
 * Copyright the Open Knowledge Format authors, Apache-2.0. See NOTICE.
 */

import { OkfFormatError, OkfProfileInterface } from '@quatrain/okf'
import { asList, isBlank, isMapping } from '../../common/values'
import { bundleDirname, resolveBundleValue } from '../../common/paths'
import { OkfBundleViewInterface, OkfFindingInterface, OkfValidateOptionsInterface } from '../../types'
import { bodyLineOf, OkfFrontmatterError, parseV0_3 } from './document'
import { DATE_RE } from './rules'
import { proseLines, validateV0_3 } from './validate'

const SPDX_RE = /^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$/
const LINK_RE = /(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
const PATH_FIELDS = ['resource', 'superseded_by', 'computation']

function startsWithFrontmatter(text: string): boolean {
   return /^\ufeff?---\r?(\n|$)/.test(text)
}

async function targetExists(bundle: OkfBundleViewInterface, fromFile: string, value: string): Promise<boolean | 'external'> {
   const resolved = resolveBundleValue(bundleDirname(fromFile), value)
   if (resolved.kind === 'external') {
      return 'external'
   }
   return resolved.path === '' || bundle.fs.exists(resolved.path)
}

/**
 * Checks a v0.3 bundle like the upstream validator: root and directory indexes, logs,
 * non-concept markdown files, then each concept with its path fields and body links.
 */
export async function validateBundleV0_3(
   bundle: OkfBundleViewInterface,
   profile?: OkfProfileInterface,
   options: OkfValidateOptionsInterface = {}
): Promise<OkfFindingInterface[]> {
   const findings: OkfFindingInterface[] = []
   const add = (file: string, finding: OkfFindingInterface) => findings.push({ ...finding, file })

   for (const file of bundle.files.filter((path) => path.endsWith('.md'))) {
      const text = await bundle.fs.read(file)
      const name = file.slice(file.lastIndexOf('/') + 1)

      if (name === 'index.md') {
         if (file !== 'index.md') {
            if (startsWithFrontmatter(text)) {
               add(file, { code: 'E004', level: 'error', line: 1, message: 'an index.md below the bundle root has no frontmatter (section 8)' })
            }
            continue
         }
         if (!startsWithFrontmatter(text)) {
            add(file, { code: 'W125', level: 'warning', line: 1, message: 'give the root index.md frontmatter with okf_version: "0.3" (section 8.1)' })
            continue
         }
         let meta: Record<string, unknown>
         try {
            meta = parseV0_3(text).frontmatter as Record<string, unknown>
         } catch (error) {
            if (error instanceof OkfFrontmatterError) {
               add(file, { code: error.code, level: 'error', line: error.line, message: error.message })
               continue
            }
            throw error
         }
         const version = meta.okf_version
         if (isBlank(version)) {
            add(file, { code: 'W125', level: 'warning', line: 1, message: 'add okf_version: "0.3" to the root index.md (section 8.1)' })
         } else if (typeof version !== 'string') {
            add(file, { code: 'W117', level: 'warning', line: 1, message: `quote okf_version as a string, for example "0.3" (section 8.1); found ${version}` })
         }
         const license = meta.license
         if (typeof license === 'string' && !SPDX_RE.test(license) && (await targetExists(bundle, file, license)) === false) {
            add(file, { code: 'W116', level: 'warning', line: 1, key: 'license', message: `license '${license}' is not an SPDX expression or a file in the bundle (section 8.1)` })
         }
         continue
      }

      if (name === 'log.md') {
         if (startsWithFrontmatter(text)) {
            add(file, { code: 'E006', level: 'error', line: 1, message: 'log.md has no frontmatter (section 9)' })
         }
         const dates: [number, string][] = []
         text.split(/\r?\n/).forEach((line, index) => {
            if (line.startsWith('## ')) {
               const heading = line.slice(3).trim()
               if (DATE_RE.test(heading)) {
                  dates.push([index + 1, heading])
               } else {
                  add(file, { code: 'E005', level: 'error', line: index + 1, message: `a log.md date heading must be YYYY-MM-DD (section 9); found '${heading}'` })
               }
            }
         })
         for (let index = 1; index < dates.length; index += 1) {
            const [, newer] = dates[index - 1]
            const [line, older] = dates[index]
            if (older > newer) {
               add(file, { code: 'W118', level: 'warning', line, message: `log.md puts the newest date first (section 9); ${older} follows ${newer}` })
            }
         }
         continue
      }

      let document
      try {
         document = parseV0_3(text)
      } catch (error) {
         if (error instanceof OkfFrontmatterError) {
            add(file, { code: error.code, level: 'error', line: error.line, message: error.message })
            continue
         }
         if (error instanceof OkfFormatError) {
            add(file, { code: 'W120', level: 'warning', line: 1, message: 'not a concept: the file has no frontmatter (section 3.2)' })
            continue
         }
         throw error
      }
      const conceptFindings = validateV0_3(document, profile, options)
      conceptFindings.forEach((finding) => add(file, finding))
      if (conceptFindings.some((finding) => finding.code === 'W120')) {
         continue
      }

      const meta = document.frontmatter as Record<string, unknown>
      const fields: [string, unknown][] = PATH_FIELDS.map((key) => [key, meta[key]])
      for (const key of ['executor', 'attester']) {
         const value = meta[key]
         if (isMapping(value)) {
            fields.push([`${key}.resource`, value.resource])
         }
      }
      asList(meta.sources).forEach((entry, index) => {
         if (isMapping(entry) && typeof entry.resource === 'string' && !/\s/.test(entry.resource)) {
            fields.push([`sources[${index}].resource`, entry.resource])
         }
      })
      for (const [field, value] of fields) {
         if (typeof value === 'string' && value !== '' && (await targetExists(bundle, file, value)) === false) {
            add(file, { code: 'W116', level: 'warning', line: 1, key: field, message: `${field} '${value}' does not resolve to a file in the bundle (section 6.2)` })
         }
      }

      const bodyLine = bodyLineOf(document) ?? 1
      for (const [offset, line] of proseLines(document.body)) {
         for (const match of line.matchAll(LINK_RE)) {
            const target = match[1]
            if (target.startsWith('#')) {
               continue
            }
            if ((await targetExists(bundle, file, target)) === false) {
               add(file, { code: 'W115', level: 'warning', line: bodyLine + offset, message: `link target '${target}' is not in the bundle (section 6.1)` })
            }
         }
      }
   }
   return findings
}
