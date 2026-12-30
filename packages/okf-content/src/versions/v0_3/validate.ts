/**
 * @quatrain/okf-content - OKF v0.3 validation
 * @description Document-level checks with the upstream finding codes
 * @license AGPL-3.0-only
 *
 * Rules and finding codes ported from the upstream reference validator
 * (open-knowledge-format, skills/okf-generate/scripts/validate.py @ 527e81a),
 * Copyright the Open Knowledge Format authors, Apache-2.0. See NOTICE.
 */

import { OkfDocumentInterface, OkfProfileInterface } from '@quatrain/okf'
import { OkfFindingInterface, OkfValidateOptionsInterface } from '../../types'
import { asList, isBlank, isMapping } from '../../common/values'
import { bodyLineOf } from './document'
import { ACTOR_RE, DATE_RE, parseTimestamp } from './rules'

const STATUSES = ['draft', 'stable', 'deprecated']
const KNOWN_KEYS = new Set([
   'type', 'title', 'description', 'resource', 'tags', 'sources', 'usage_window',
   'generated', 'verified', 'status', 'superseded_by', 'stale_after', 'runtime',
   'parameters', 'computation', 'executor', 'attester', 'timestamp',
])
const FOOTNOTE_RE = /\[\^([^\]\s]+)\]/g
const INLINE_CODE_RE = /`[^`]*`/g
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const CITATIONS_RE = /^#{1,6}[ \t]+Citations[ \t]*$/im

type Report = (code: string, level: OkfFindingInterface['level'], message: string, key?: string, line?: number) => void

function show(value: unknown): string {
   return typeof value === 'string' ? `'${value}'` : JSON.stringify(value)
}

/** Body lines outside fenced and indented code, inline code removed. */
export function* proseLines(body: string): Generator<[number, string]> {
   let fence: string | undefined
   const lines = body.split(/\r?\n/)
   for (let offset = 0; offset < lines.length; offset += 1) {
      const line = lines[offset]
      const stripped = line.trimStart()
      if (fence === undefined && (stripped.startsWith('```') || stripped.startsWith('~~~'))) {
         fence = stripped.slice(0, 3)
         continue
      }
      if (fence !== undefined) {
         if (stripped.startsWith(fence)) {
            fence = undefined
         }
         continue
      }
      if (line.startsWith('    ') || line.startsWith('\t')) {
         continue
      }
      yield [offset, line.replace(INLINE_CODE_RE, '')]
   }
}

function computationFences(body: string): number {
   let level: number | undefined
   let count = 0
   let fence: string | undefined
   for (const line of body.split(/\r?\n/)) {
      const stripped = line.trimStart()
      if (fence !== undefined) {
         if (stripped.startsWith(fence)) {
            fence = undefined
         }
         continue
      }
      if (stripped.startsWith('```') || stripped.startsWith('~~~')) {
         fence = stripped.slice(0, 3)
         if (level !== undefined) {
            count += 1
         }
         continue
      }
      const match = HEADING_RE.exec(line)
      if (match) {
         const depth = match[1].length
         if (level !== undefined && depth <= level) {
            break
         }
         if (level === undefined && match[2].trim().toLowerCase() === 'computation') {
            level = depth
         }
      }
   }
   return count
}

function checkActor(report: Report, field: string, value: unknown): void {
   if (typeof value !== 'string' || !ACTOR_RE.test(value)) {
      report('W103', 'warning', `${field} is an actor: <producer>/<version> or <scheme>:<id>, such as human:<id> (section 7); found ${show(value)}`, field)
   }
}

function checkTimestamp(report: Report, field: string, value: unknown): Date | undefined {
   const instant = parseTimestamp(value)
   if (instant === undefined) {
      report('W101', 'warning', `${field} is an RFC 3339 date-time with an offset, such as 2026-06-30T14:00:00Z, or a date such as 2026-06-30 (section 5); found ${show(value)}`, field)
   }
   return instant
}

function checkWindow(report: Report, field: string, window: unknown): void {
   if (!isMapping(window) || isBlank(window.from) || isBlank(window.to)) {
      report('W101', 'warning', `${field} is a { from, to } mapping of timestamps (section 5.1)`, field)
      return
   }
   checkTimestamp(report, `${field}.from`, window.from)
   checkTimestamp(report, `${field}.to`, window.to)
}

function checkProfile(report: Report, document: OkfDocumentInterface, profile: OkfProfileInterface): void {
   const meta = document.frontmatter as Record<string, unknown>
   for (const key of profile.required ?? []) {
      if (isBlank(meta[key])) {
         report('P001', 'error', `${key} is required by the profile`, key)
      }
   }
   if (profile.forbidEmpty) {
      for (const [key, value] of Object.entries(meta)) {
         if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
            report('P002', 'error', `${key} is empty; the profile refuses empty values`, key)
         }
      }
   }
   if (profile.forbidLegacy) {
      if ('timestamp' in meta) {
         report('P003', 'error', 'timestamp is a v0.1 key; use generated: { by, at }', 'timestamp')
      }
      if (CITATIONS_RE.test(document.body)) {
         report('P003', 'error', 'a # Citations list is a v0.1 form; use sources and footnotes', 'body')
      }
   }
   for (const rule of profile.rules ?? []) {
      for (const issue of rule(document)) {
         report('P100', issue.severity, issue.message, issue.key)
      }
   }
}

/**
 * Checks one v0.3 concept: the frontmatter families, body footnotes and attested
 * computations, with the codes of the upstream validator, then the profile.
 *
 * Checks that need the whole bundle (link and path field targets `W115`, `W116`,
 * `W119`, index and log files) belong to bundle validation.
 */
export function validateV0_3(
   document: OkfDocumentInterface,
   profile?: OkfProfileInterface,
   options: OkfValidateOptionsInterface = {}
): OkfFindingInterface[] {
   const findings: OkfFindingInterface[] = []
   const report: Report = (code, level, message, key, line = 1) => {
      findings.push({ code, level, message, ...(key !== undefined ? { key } : {}), line })
   }
   const meta = document.frontmatter as Record<string, unknown>
   const now = options.now ?? new Date()

   const type = meta.type
   if (typeof type !== 'string' || type.trim() === '') {
      report('W120', 'warning', 'not a concept: the frontmatter has no non-empty type (section 3.2)', 'type')
      return findings
   }

   for (const key of ['type', 'title', 'description', 'status']) {
      const value = meta[key]
      if (value !== undefined && value !== null && typeof value !== 'string') {
         report('W117', 'warning', `quote ${key}: it parses as ${Array.isArray(value) ? 'list' : typeof value}, not a string (section 4)`, key)
      }
   }

   const tags = meta.tags
   if (typeof tags === 'string' && tags.trim()) {
      const hint = tags.includes(',') ? `; consumers read it as the single tag ${show(tags)}` : ''
      report('W110', 'warning', `write tags as a YAML list (sections 4.1 and 11.2)${hint}`, 'tags')
   } else if (tags !== undefined && tags !== null && !Array.isArray(tags) && typeof tags !== 'string') {
      report('W110', 'warning', 'write tags as a YAML list of strings (section 4.1)', 'tags')
   }

   const status = meta.status
   if (!isBlank(status) && !STATUSES.includes(status as string)) {
      report('W105', 'warning', `status is draft, stable, or deprecated; consumers treat ${show(status)} as not current (section 5.4)`, 'status')
   }
   if (!isBlank(meta.superseded_by) && status !== 'deprecated') {
      report('W123', 'warning', 'superseded_by has a meaning only with status: deprecated (section 5.4)', 'superseded_by')
   }

   let generatedAt: Date | undefined
   const generated = meta.generated
   if (!isBlank(generated)) {
      if (!isMapping(generated) || isBlank(generated.by)) {
         report('W102', 'warning', 'generated is a mapping with a by field (section 5.2)', 'generated')
      } else {
         checkActor(report, 'generated.by', generated.by)
         if (!isBlank(generated.at)) {
            generatedAt = checkTimestamp(report, 'generated.at', generated.at)
            if (generatedAt && DATE_RE.test(String(generated.at))) {
               report('W122', 'warning', 'write generated.at as a date-time, because consumers compare it with verified[].at (section 5)', 'generated.at')
            }
         }
      }
   }

   const times: Date[] = []
   asList(meta.verified).forEach((event, index) => {
      const field = `verified[${index}]`
      if (!isMapping(event) || isBlank(event.by) || isBlank(event.at)) {
         report('W104', 'warning', `${field} needs by and at; consumers ignore it (section 5.2)`, field)
         return
      }
      checkActor(report, `${field}.by`, event.by)
      const instant = checkTimestamp(report, `${field}.at`, event.at)
      if (instant) {
         times.push(instant)
         if (DATE_RE.test(String(event.at))) {
            report('W122', 'warning', `write ${field}.at as a date-time, because consumers compare it with generated.at (section 5)`, `${field}.at`)
         }
      }
   })
   if (times.length > 0 && generatedAt && times.every((time) => time.getTime() < generatedAt!.getTime())) {
      report('I204', 'info', 'no verification is current: each verified event is older than generated.at, so consumers read the concept as unverified (section 5.3)', 'verified')
   }

   const sourceIds = new Set<string>()
   const sharedWindow = meta.usage_window
   if (!isBlank(sharedWindow)) {
      checkWindow(report, 'usage_window', sharedWindow)
   }
   asList(meta.sources).forEach((entry, index) => {
      const field = `sources[${index}]`
      if (!isMapping(entry) || isBlank(entry.resource)) {
         report('W106', 'warning', `${field} needs a resource; consumers ignore it (section 5.1)`, field)
         return
      }
      if (!isBlank(entry.id)) {
         const id = String(entry.id)
         if (sourceIds.has(id)) {
            report('W107', 'warning', `${field}.id ${show(id)} is not unique (section 5.1)`, `${field}.id`)
         }
         sourceIds.add(id)
      }
      if (!isBlank(entry.author)) {
         checkActor(report, `${field}.author`, entry.author)
      }
      if (!isBlank(entry.last_modified)) {
         checkTimestamp(report, `${field}.last_modified`, entry.last_modified)
      }
      if (!isBlank(entry.usage_window)) {
         checkWindow(report, `${field}.usage_window`, entry.usage_window)
      }
      if (!isBlank(entry.usage_count) && isBlank(sharedWindow) && isBlank(entry.usage_window)) {
         report('W109', 'warning', `${field}.usage_count needs a usage_window that gives its period (section 5.1)`, `${field}.usage_count`)
      }
   })

   const staleAfter = meta.stale_after
   if (!isBlank(staleAfter)) {
      const instant = parseTimestamp(staleAfter)
      if (instant === undefined) {
         report('W101', 'warning', `stale_after does not parse, so consumers never treat the concept as fresh (section 5.5); found ${show(staleAfter)}`, 'stale_after')
      } else if (now.getTime() >= instant.getTime()) {
         report('I201', 'info', `the concept is stale: stale_after ${staleAfter} has passed (section 5.5)`, 'stale_after')
      }
   }

   const bodyLine = bodyLineOf(document)
   const reported = new Set<string>()
   for (const [offset, line] of proseLines(document.body)) {
      for (const match of line.matchAll(FOOTNOTE_RE)) {
         const label = match[1]
         if (!sourceIds.has(label) && !reported.has(label)) {
            reported.add(label)
            report('W108', 'warning', `footnote [^${label}] has no sources entry with that id (section 5.1)`, undefined, bodyLine !== undefined ? bodyLine + offset : undefined)
         }
      }
   }

   if (type === 'Attested Computation') {
      if (isBlank(meta.runtime)) {
         report('W111', 'warning', 'an Attested Computation needs runtime (section 10.2)', 'runtime')
      }
      const fences = computationFences(document.body)
      if (!isBlank(meta.computation)) {
         if (fences > 0) {
            report('W112', 'warning', 'with a computation field, do not also put a fenced block in the Computation section (section 10.3)', 'computation')
         }
      } else if (fences === 0) {
         report('W112', 'warning', 'no computation: no computation field and no fenced block in a Computation section, so the concept is not attestable (section 10.3)', 'computation')
      } else if (fences > 1) {
         report('W126', 'warning', `put exactly one fenced block in the Computation section; consumers use the first of ${fences} (section 10.3)`, 'computation')
      }
      asList(meta.parameters).forEach((entry, index) => {
         if (!isMapping(entry) || isBlank(entry.name) || isBlank(entry.type)) {
            report('W113', 'warning', `parameters[${index}] needs name and type (section 10.2)`, `parameters[${index}]`)
         }
      })
      for (const key of ['executor', 'attester']) {
         const value = meta[key]
         if (isBlank(value)) {
            continue
         }
         if (!isMapping(value) || isBlank(value.resource)) {
            report('W114', 'warning', `${key} is a mapping with a resource field (section 10.2)`, key)
            continue
         }
         if (key === 'executor' && !Array.isArray(value.receipt)) {
            report('W114', 'warning', 'executor.receipt lists the fields that a run returns (section 10.2)', 'executor.receipt')
         }
      }
      if (isBlank(meta.attester)) {
         report('I205', 'info', 'without an attester, consumers cannot show values from this computation as attested (section 10.2)', 'attester')
      }
   }

   const unknown = Object.keys(meta).filter((key) => !KNOWN_KEYS.has(key) && !key.startsWith('x-')).sort()
   if (unknown.length > 0) {
      report('I203', 'info', `extension keys without the x- prefix: ${unknown.join(', ')} (section 4.1)`)
   }

   if (profile) {
      checkProfile(report, document, profile)
   }
   return findings
}
