/**
 * @quatrain/okf-content - OKF v0.1 to v0.2 conversion
 * @description Upgrades v0.1 concepts and root index to v0.2
 * @license AGPL-3.0-only
 */

import { OkfFormatError, parseOkfDocument, upgradeOkfDocument } from '@quatrain/okf'
import { baseName } from '../bundle/OkfBundle'
import {
   OkfActionContextInterface,
   OkfConversionInterface,
   OkfConvertOptionsInterface,
   OkfFindingInterface,
} from '../types'
import { okfV0_2 } from '../versions/v0_2'

const FRONTMATTER_START_RE = /^\ufeff?---[ \t]*\r?\n/
const FRONTMATTER_END_RE = /^---[ \t]*\r?$/
const VERSION_LINE_RE =
   /^((?:okf_version|"okf_version"|'okf_version')\s*:\s*)(?:["']0\.1["']|0\.1)(\s*(?:#.*)?\r?)$/
const MALFORMED_FRONTMATTER_MESSAGE =
   'frontmatter cannot be parsed: file left unchanged, fix it and convert again'
const UNUPDATABLE_VERSION_MESSAGE =
   'okf_version could not be updated; set it to "0.2" by hand and convert again'

function replaceRootVersionToV0_2(text: string): string | undefined {
   if (!FRONTMATTER_START_RE.test(text)) {
      return undefined
   }
   const lines = text.split('\n')
   for (let index = 1; index < lines.length; index += 1) {
      if (FRONTMATTER_END_RE.test(lines[index])) {
         break
      }
      if (VERSION_LINE_RE.test(lines[index])) {
         lines[index] = lines[index].replace(VERSION_LINE_RE, '$1"0.2"$2')
         return lines.join('\n')
      }
   }
   return undefined
}

/** Conversion step from OKF v0.1 to OKF v0.2. */
export const v0_1ToV0_2: OkfConversionInterface = {
   from: '0.1',
   to: '0.2',
   convert(
      files: Map<string, string>,
      _options: OkfConvertOptionsInterface,
      ctx: OkfActionContextInterface
   ): OkfFindingInterface[] {
      const findings: OkfFindingInterface[] = []
      for (const path of [...files.keys()].sort()) {
         if (!okfV0_2.isConceptFile(baseName(path))) {
            continue
         }
         const text = files.get(path)!
         let document
         try {
            document = okfV0_2.parse(text)
         } catch (error) {
            if (error instanceof OkfFormatError) {
               if (FRONTMATTER_START_RE.test(text)) {
                  findings.push({
                     code: 'C006',
                     level: 'error',
                     file: path,
                     message: MALFORMED_FRONTMATTER_MESSAGE,
                  })
               }
               continue
            }
            throw error
         }
         const result = upgradeOkfDocument(document, { by: ctx.by })
         if (result.changed) {
            files.set(path, okfV0_2.serialize(result.document))
         }
         for (const message of result.remaining) {
            findings.push({ code: 'C002', level: 'warning', file: path, message })
         }
      }

      const rootIndex = files.get('index.md')
      if (rootIndex !== undefined) {
         try {
            const declared = parseOkfDocument(rootIndex).frontmatter.okf_version
            const version =
               typeof declared === 'number'
                  ? declared.toFixed(1)
                  : typeof declared === 'string'
                    ? declared
                    : undefined
            if (version === '0.1') {
               const updated = replaceRootVersionToV0_2(rootIndex)
               if (updated === undefined) {
                  findings.push({
                     code: 'C010',
                     level: 'error',
                     file: 'index.md',
                     message: UNUPDATABLE_VERSION_MESSAGE,
                  })
               } else {
                  files.set('index.md', updated)
               }
            }
         } catch (error) {
            if (!(error instanceof OkfFormatError)) {
               throw error
            }
            if (FRONTMATTER_START_RE.test(rootIndex)) {
               findings.push({
                  code: 'C006',
                  level: 'error',
                  file: 'index.md',
                  message: MALFORMED_FRONTMATTER_MESSAGE,
               })
            }
         }
      }

      return findings
   },
}
