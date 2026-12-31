import type {
  RoleDefinition,
  RbacUserContext,
  RbacAction,
  HttpMethod,
  FieldAccessMode,
  FieldRule,
  FieldWriteOperation,
  EntityFieldRules,
  RouteRule,
  RouteEvaluationResult,
  SubjectType
} from '../types'
import { mapHttpMethodToAction } from '../types'
import { TarpitManager } from './TarpitManager'

/**
 * Accepted semantic action, HTTP verb or custom action string for route evaluation.
 */
export type RouteActionInput = RbacAction | HttpMethod | (string & Record<never, never>)

/**
 * Normalizes an action or HTTP method to unified semantic RbacAction.
 */
function normalizeAction(actionOrMethod: RouteActionInput): { semantic: RbacAction; raw: string } {
  const upper = (actionOrMethod || 'READ').toUpperCase()
  if (['READ', 'WRITE', 'CREATE', 'UPDATE', 'DELETE', 'EXECUTE', 'MANAGE', '*'].includes(upper)) {
    return { semantic: upper as RbacAction, raw: upper }
  }
  return { semantic: mapHttpMethodToAction(upper), raw: upper }
}

/**
 * Normalizes an URI string for consistent glob and segment comparison.
 */
function normalizeUri(uri: string): string {
  let clean = uri.trim()
  if (!clean.startsWith('/')) clean = `/${clean}`
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1)
  return clean
}

/**
 * Checks if a path matches a glob pattern (supporting `*` for single segment and `**` for recursive segments).
 */
function matchGlob(pattern: string, uri: string): boolean {
  const normPattern = normalizeUri(pattern)
  const normUri = normalizeUri(uri)

  if (normPattern === '/**' || normPattern === '*') return true
  if (normPattern === normUri) return true

  // Safely translate glob tokens (** and *) to regex
  const regexString =
    '^' +
    normPattern
      .split('**')
      .map((segment) =>
        segment
          .split('*')
          .map((sub) => sub.replace(/[-[\]{}()+?.,\\^$|#\s]/g, String.raw`\$&`))
          .join('[^/]+')
      )
      .join('.*') +
    '$'

  const regex = new RegExp(regexString)
  return regex.test(normUri)
}

/**
 * Isomorphic RBAC and Field-Level Security Engine for Quatrain.
 * Manages role hierarchies, route authorizations, payload sanitization, and M2M tarpitting.
 */
export class RbacPolicyEngine {
  private readonly roles = new Map<string, RoleDefinition>()
  private readonly baseEntityPolicies = new Map<string, EntityFieldRules>()
  /**
   * Dedicated manager handling rate-limiting, anomaly detection, and intentional tarpitting latency.
   */
  public readonly tarpitManager: TarpitManager

  constructor(
    rolesConfig: RoleDefinition[] = [],
    tarpitManager?: TarpitManager,
    baseEntityPolicies?: Record<string, EntityFieldRules>
  ) {
    rolesConfig.forEach((role) => {
      this.registerRole(role)
    })
    if (baseEntityPolicies) {
      this.registerEntityPolicies(baseEntityPolicies)
    }
    this.tarpitManager = tarpitManager || new TarpitManager()
  }

  /**
   * Registers or merges a layered base entity policy (e.g. core -> backend -> app overrides).
   * Later calls selectively override fields and defaultMode while preserving previously registered fields.
   */
  public registerEntityPolicy(entityName: string, rules: EntityFieldRules): void {
    const existing = this.baseEntityPolicies.get(entityName)
    if (!existing) {
      this.baseEntityPolicies.set(entityName, {
        entity: rules.entity || entityName,
        ...(rules.inherits && { inherits: [...rules.inherits] }),
        ...(rules.defaultMode !== undefined && { defaultMode: rules.defaultMode }),
        fields: { ...rules.fields }
      })
      return
    }

    const mergedInherits = Array.from(
      new Set([...(existing.inherits || []), ...(rules.inherits || [])])
    )

    this.baseEntityPolicies.set(entityName, {
      entity: rules.entity || existing.entity || entityName,
      ...(mergedInherits.length > 0 && { inherits: mergedInherits }),
      ...(rules.defaultMode !== undefined
        ? { defaultMode: rules.defaultMode }
        : existing.defaultMode !== undefined
          ? { defaultMode: existing.defaultMode }
          : {}),
      fields: {
        ...existing.fields,
        ...rules.fields
      }
    })
  }

  /**
   * Registers or merges a map of layered entity policies (e.g. coreRbacEntityPolicies, backendRbacEntityPolicies).
   */
  public registerEntityPolicies(policies: Record<string, EntityFieldRules>): void {
    for (const [entityName, rules] of Object.entries(policies)) {
      this.registerEntityPolicy(entityName, rules)
    }
  }

  /**
   * Registers a new role definition into the engine.
   *
   * @param role - The role definition to add.
   */
  public registerRole(role: RoleDefinition): void {
    this.roles.set(role.id, role)
  }

  /**
   * Resolves the full list of inherited and direct roles for a given set of role IDs.
   *
   * @param roleIds - Assigned role identifiers.
   * @param visited - Cycle detection tracker.
   * @returns Array of all active RoleDefinition instances.
   */
  public resolveRoles(roleIds: string[], visited: Set<string> = new Set()): RoleDefinition[] {
    const resolved: RoleDefinition[] = []

    for (const roleId of roleIds) {
      if (visited.has(roleId)) continue
      visited.add(roleId)

      const role = this.roles.get(roleId)
      if (role) {
        resolved.push(role)
        if (role.inherits && role.inherits.length > 0) {
          const parentRoles = this.resolveRoles(role.inherits, visited)
          resolved.push(...parentRoles)
        }
      }
    }

    return resolved
  }

  /**
   * Filters roles based on subject type compatibility (e.g. human vs agent vs service).
   */
  private getApplicableRoles(user: RbacUserContext): RoleDefinition[] {
    const allRoles = this.resolveRoles(user.roles || [])
    const userSubject: SubjectType = user.subjectType || 'human'

    return allRoles.filter((r) => {
      if (!r.subjectTypes || r.subjectTypes.length === 0) return true
      return r.subjectTypes.includes(userSubject)
    })
  }

  /**
   * Evaluates tarpit delays and potential block state across applicable roles.
   */
  private evaluateTarpitState(
    user: RbacUserContext,
    roles: RoleDefinition[]
  ): { tarpitDelayMs: number; isThrottled: boolean; isBlocked: boolean } {
    let tarpitDelayMs = 0
    let isThrottled = false

    for (const role of roles) {
      if (role.tarpit && role.tarpit.enabled !== false) {
        const subjectKey = `${user.subjectType || 'human'}:${user.id}`
        const tarpitRes = this.tarpitManager.evaluate(subjectKey, role.tarpit)
        if (tarpitRes.delayMs > tarpitDelayMs) {
          tarpitDelayMs = tarpitRes.delayMs
        }
        if (tarpitRes.isThrottled) {
          isThrottled = true
        }
        if (tarpitRes.isBlocked) {
          return { tarpitDelayMs, isThrottled: true, isBlocked: true }
        }
      }
    }

    return { tarpitDelayMs, isThrottled, isBlocked: false }
  }

  /**
   * Determines if a route rule matches the given semantic or HTTP action.
   */
  private isRuleActionMatch(
    rule: RouteRule,
    normalized: { semantic: RbacAction; raw: string }
  ): boolean {
    const declaredActions = rule.actions || rule.methods || []
    if (declaredActions.length === 0) return true
    if (declaredActions.includes('*') || declaredActions.includes('MANAGE')) return true
    if (declaredActions.includes(normalized.semantic)) return true
    if (declaredActions.includes(normalized.raw as any)) return true
    return normalized.semantic === 'WRITE' && declaredActions.includes('CREATE' as any)
  }

  /**
   * Scans applicable roles for the highest specificity matching route rule.
   */
  private findMatchingRouteRule(
    roles: RoleDefinition[],
    normUri: string,
    normalized: { semantic: RbacAction; raw: string }
  ): RouteRule | null {
    const matchingRules: { rule: RouteRule; score: number }[] = []

    for (const role of roles) {
      if (!role.routes) continue

      for (const rule of role.routes) {
        if (this.isRuleActionMatch(rule, normalized) && matchGlob(rule.pattern, normUri)) {
          const score = rule.pattern.replaceAll('*', '').length
          matchingRules.push({ rule, score })
        }
      }
    }

    if (matchingRules.length === 0) return null
    matchingRules.sort((a, b) => b.score - a.score)
    return matchingRules[0].rule
  }

  /**
   * Evaluates route access for a user context against a target URI and semantic action (or HTTP method).
   *
   * @param user - Authenticated user context.
   * @param uri - Requested URI path.
   * @param actionOrMethod - Semantic action ('READ', 'WRITE', 'UPDATE', 'DELETE') or HTTP method ("GET", "POST"...).
   * @returns Detailed evaluation result including allow/deny decision and tarpit latency.
   */
  public evaluateRoute(
    user: RbacUserContext,
    uri: string,
    actionOrMethod: RouteActionInput = 'READ'
  ): RouteEvaluationResult {
    const normUri = normalizeUri(uri)
    const normalized = normalizeAction(actionOrMethod)
    const applicableRoles = this.getApplicableRoles(user)

    // 1. Tarpit Evaluation for M2M Agents and suspicious traffic
    const tarpit = this.evaluateTarpitState(user, applicableRoles)
    if (tarpit.isBlocked) {
      return {
        allowed: false,
        decision: 'deny',
        tarpitDelayMs: tarpit.tarpitDelayMs,
        isThrottled: true,
        reason: 'Subject is temporarily blocked due to repeated rate limit violations (Tarpit Lock).'
      }
    }

    // 2. Gather all route rules from applicable roles
    const matchedRule = this.findMatchingRouteRule(applicableRoles, normUri, normalized)
    if (matchedRule) {
      return {
        allowed: matchedRule.access === 'allow',
        decision: matchedRule.access,
        matchedRule,
        tarpitDelayMs: tarpit.tarpitDelayMs,
        isThrottled: tarpit.isThrottled
      }
    }

    // Default Deny if no explicit rule matched
    return {
      allowed: false,
      decision: 'deny',
      tarpitDelayMs: tarpit.tarpitDelayMs,
      isThrottled: tarpit.isThrottled,
      reason: 'No matching route rule found (Default Deny).'
    }
  }

  /**
   * Fast boolean check for route access.
   */
  public canAccessRoute(
    user: RbacUserContext,
    uri: string,
    actionOrMethod: RouteActionInput = 'READ'
  ): boolean {
    return this.evaluateRoute(user, uri, actionOrMethod).allowed
  }

  /**
   * Normalizes a single field rule (string mode or detailed rule object) into per-operation booleans and base mode.
   */
  private resolveSingleFieldRule(rule: FieldRule): {
    mode: FieldAccessMode
    read: boolean
    create: boolean
    update: boolean
  } {
    if (typeof rule === 'string') {
      return {
        mode: rule,
        read: rule !== 'hidden',
        create: rule === 'protected' || rule === 'readwrite',
        update: rule === 'readwrite'
      }
    }

    const baseMode: FieldAccessMode =
      rule.mode ||
      (rule.update === 'allow'
        ? 'readwrite'
        : rule.create === 'allow'
          ? 'protected'
          : rule.read === 'deny'
            ? 'hidden'
            : 'readonly')

    const base = this.resolveSingleFieldRule(baseMode)
    const read = rule.read !== undefined ? rule.read === 'allow' : base.read
    const create = rule.create !== undefined ? rule.create === 'allow' : base.create
    const update = rule.update !== undefined ? rule.update === 'allow' : base.update

    return { mode: baseMode, read, create, update }
  }

  /**
   * Resolves the effective FieldRule for a given entity and property within a single role,
   * walking entity `inherits` chains (with cycle detection) across both role-scoped and layered base entity policies.
   */
  private resolveEntityRuleForRole(
    role: RoleDefinition,
    entityName: string,
    property: string,
    visited: Set<string> = new Set()
  ): { explicit?: FieldRule; fallback?: FieldAccessMode } {
    if (visited.has(entityName)) {
      return {}
    }
    visited.add(entityName)

    const roleEntity = role.entities?.[entityName]
    const baseEntity = this.baseEntityPolicies.get(entityName)

    if (!roleEntity && !baseEntity) {
      return {}
    }

    if (roleEntity?.fields?.[property] !== undefined) {
      return { explicit: roleEntity.fields[property] }
    }
    if (baseEntity?.fields?.[property] !== undefined) {
      return { explicit: baseEntity.fields[property] }
    }

    const parentNames = Array.from(
      new Set([...(roleEntity?.inherits || []), ...(baseEntity?.inherits || [])])
    )

    let inheritedFallback: FieldAccessMode | undefined
    for (const parentName of parentNames) {
      const parentResult = this.resolveEntityRuleForRole(role, parentName, property, visited)
      if (parentResult.explicit !== undefined) {
        return { explicit: parentResult.explicit }
      }
      if (inheritedFallback === undefined && parentResult.fallback !== undefined) {
        inheritedFallback = parentResult.fallback
      }
    }

    const directFallback = roleEntity?.defaultMode ?? baseEntity?.defaultMode
    return { fallback: directFallback ?? inheritedFallback }
  }

  /**
   * Resolves effective field mode and per-operation permissions across all assigned and inherited roles.
   *
   * Precedence: 'readwrite' (3) > 'protected' (2) > 'readonly' (1) > 'hidden' (0).
   */
  private resolveFieldPermissions(
    user: RbacUserContext,
    entity: string,
    property: string
  ): { mode: FieldAccessMode; read: boolean; create: boolean; update: boolean } {
    const applicableRoles = this.getApplicableRoles(user)
    if (applicableRoles.length === 0) {
      return { mode: 'hidden', read: false, create: false, update: false }
    }

    const rankMap: Record<FieldAccessMode, number> = {
      hidden: 0,
      readonly: 1,
      protected: 2,
      readwrite: 3
    }
    const modeMap: Record<number, FieldAccessMode> = {
      0: 'hidden',
      1: 'readonly',
      2: 'protected',
      3: 'readwrite'
    }

    let highestRank = -1
    let matchedAny = false
    let canRead = false
    let canCreate = false
    let canUpdate = false

    for (const role of applicableRoles) {
      const resolvedEntity = this.resolveEntityRuleForRole(role, entity, property)
      const effectiveRule: FieldRule | undefined =
        resolvedEntity.explicit !== undefined ? resolvedEntity.explicit : resolvedEntity.fallback

      if (effectiveRule === undefined) {
        continue
      }

      const resolved = this.resolveSingleFieldRule(effectiveRule)
      const rank = rankMap[resolved.mode]
      matchedAny = true

      if (rank > highestRank) {
        highestRank = rank
        canRead = resolved.read
        canCreate = resolved.create
        canUpdate = resolved.update
      } else if (rank === highestRank) {
        if (resolved.read) {
          canRead = true
        }
        if (resolved.create) {
          canCreate = true
        }
        if (resolved.update) {
          canUpdate = true
        }
      }
    }

    if (!matchedAny) {
      return { mode: 'readwrite', read: true, create: true, update: true }
    }

    return {
      mode: modeMap[highestRank],
      read: canRead,
      create: canCreate,
      update: canUpdate
    }
  }

  /**
   * Computes the effective Field Access Mode ('hidden' | 'readonly' | 'protected' | 'readwrite')
   * for a specific entity property across all assigned roles.
   *
   * Precedence: 'readwrite' (3) > 'protected' (2) > 'readonly' (1) > 'hidden' (0).
   *
   * @param user - Authenticated user context.
   * @param entity - Entity name (e.g. "okf-document").
   * @param property - Property/field name (e.g. "soa", "orgId", "internalNotes").
   * @returns FieldAccessMode.
   */
  public getFieldAccess(user: RbacUserContext, entity: string, property: string): FieldAccessMode {
    return this.resolveFieldPermissions(user, entity, property).mode
  }

  /**
   * Returns true if the property is visible to the user on read payloads.
   */
  public isFieldVisible(user: RbacUserContext, entity: string, property: string): boolean {
    return this.resolveFieldPermissions(user, entity, property).read
  }

  /**
   * Returns true if the property is writable for the given operation ('create' or 'update').
   */
  public isFieldWritable(
    user: RbacUserContext,
    entity: string,
    property: string,
    operation: FieldWriteOperation = 'update'
  ): boolean {
    const resolved = this.resolveFieldPermissions(user, entity, property)
    if (operation === 'create') {
      return resolved.create
    }
    return resolved.update
  }

  /**
   * Returns true if the property is write-once ('protected').
   */
  public isFieldProtected(user: RbacUserContext, entity: string, property: string): boolean {
    return this.getFieldAccess(user, entity, property) === 'protected'
  }

  /**
   * Sanitizes an outgoing read payload by removing all properties marked as 'hidden' or `read: 'deny'`.
   *
   * @param user - Authenticated user context.
   * @param entity - Entity name.
   * @param payload - Data object to sanitize.
   * @returns Filtered object.
   */
  public sanitizeRead<T extends Record<string, any>>(
    user: RbacUserContext,
    entity: string,
    payload: T
  ): Partial<T> {
    if (!payload || typeof payload !== 'object') {
      return payload
    }
    const result: Record<string, unknown> = {}

    for (const [key, value] of Object.entries(payload)) {
      if (this.isFieldVisible(user, entity, key)) {
        result[key] = value
      }
    }

    return result as Partial<T>
  }

  /**
   * Sanitizes an incoming write payload by stripping fields not writable for the target operation.
   * - On `'create'`: preserves `'readwrite'` and `'protected'` fields (and explicit `create: 'allow'`).
   * - On `'update'` (default): preserves only `'readwrite'` fields (and explicit `update: 'allow'`).
   *
   * @param user - Authenticated user context.
   * @param entity - Entity name.
   * @param payload - Incoming write data.
   * @param operation - Write operation kind ('create' | 'update'), defaults to 'update'.
   * @returns Safe object containing only writable fields.
   */
  public sanitizeWrite<T extends Record<string, any>>(
    user: RbacUserContext,
    entity: string,
    payload: T,
    operation: FieldWriteOperation = 'update'
  ): Partial<T> {
    if (!payload || typeof payload !== 'object') {
      return payload
    }
    const result: Record<string, unknown> = {}

    for (const [key, value] of Object.entries(payload)) {
      if (this.isFieldWritable(user, entity, key, operation)) {
        result[key] = value
      }
    }

    return result as Partial<T>
  }

  /**
   * Convenience helper sanitizing an incoming create payload (preserves 'protected' and 'readwrite' fields).
   */
  public sanitizeCreate<T extends Record<string, any>>(
    user: RbacUserContext,
    entity: string,
    payload: T
  ): Partial<T> {
    return this.sanitizeWrite(user, entity, payload, 'create')
  }

  /**
   * Convenience helper sanitizing an incoming update payload (strips 'protected', 'readonly', and 'hidden' fields).
   */
  public sanitizeUpdate<T extends Record<string, any>>(
    user: RbacUserContext,
    entity: string,
    payload: T
  ): Partial<T> {
    return this.sanitizeWrite(user, entity, payload, 'update')
  }

  /**
   * Generic sanitization helper for 'read', 'write', 'create', or 'update' operations.
   */
  public sanitizePayload<T extends Record<string, any>>(
    user: RbacUserContext,
    entity: string,
    payload: T,
    operation: 'read' | 'write' | 'create' | 'update'
  ): Partial<T> {
    if (operation === 'read') {
      return this.sanitizeRead(user, entity, payload)
    }
    if (operation === 'create') {
      return this.sanitizeCreate(user, entity, payload)
    }
    return this.sanitizeUpdate(user, entity, payload)
  }
}
