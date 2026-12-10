/**
 * @quatrain/okf-content - value helpers shared by version modules
 * @license AGPL-3.0-only
 */

/** Section 11.2 (v0.3): null, an empty string and an empty list mean an absent key. */
export function isBlank(value: unknown): boolean {
   return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)
}

/** Section 11.2 (v0.3): one item stands for a list with one item. */
export function asList(value: unknown): unknown[] {
   if (isBlank(value)) {
      return []
   }
   return Array.isArray(value) ? value : [value]
}

/** Tells whether a value is a plain mapping. */
export function isMapping(value: unknown): value is Record<string, unknown> {
   return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Deep equality of parsed YAML values (scalars, lists, mappings). */
export function sameValue(a: unknown, b: unknown): boolean {
   if (a === b) {
      return true
   }
   if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((item, index) => sameValue(item, b[index]))
   }
   if (isMapping(a) && isMapping(b)) {
      const keys = Object.keys(a)
      return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]))
   }
   return false
}

/** Deep copy of parsed YAML values. */
export function cloneValue<T>(value: T): T {
   if (Array.isArray(value)) {
      return value.map(cloneValue) as unknown as T
   }
   if (isMapping(value)) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneValue(v)])) as T
   }
   return value
}
