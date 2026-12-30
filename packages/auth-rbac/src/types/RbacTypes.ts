/**
 * Semantic CRUD and management actions for business-level authorization.
 * Decoupled from transport-level HTTP methods for maximum readability and business alignment.
 */
export type RbacAction = 'READ' | 'WRITE' | 'CREATE' | 'UPDATE' | 'DELETE' | 'EXECUTE' | 'MANAGE' | '*'

/**
 * Standard HTTP methods supported as transport-level representations.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD' | '*'

/**
 * Helper translating standard HTTP transport methods to high-level semantic RBAC actions.
 *
 * @param method - The HTTP method string (e.g. "GET", "POST", "PUT", "DELETE").
 * @returns The corresponding high-level semantic RbacAction.
 */
export function mapHttpMethodToAction(method: string): RbacAction {
  const m = (method || '').toUpperCase()
  switch (m) {
    case 'GET':
    case 'HEAD':
    case 'OPTIONS':
      return 'READ'
    case 'POST':
      return 'WRITE'
    case 'PUT':
    case 'PATCH':
      return 'UPDATE'
    case 'DELETE':
      return 'DELETE'
    default:
      return 'READ'
  }
}

/**
 * Access decision outcome for a route evaluation.
 */
export type AccessDecision = 'allow' | 'deny'

/**
 * Field-level access mode for entity properties.
 * - 'hidden': Property is stripped from read payloads and forbidden in create/update payloads.
 * - 'readonly': Property is returned in read payloads but forbidden in create/update payloads (backend-managed).
 * - 'protected': Property is returned in read payloads and allowed on create (write-once), but forbidden on update.
 * - 'readwrite': Property can be freely read, created, and updated.
 */
export type FieldAccessMode = 'hidden' | 'readonly' | 'protected' | 'readwrite'

/**
 * Write operation kind used for field-level write sanitization.
 */
export type FieldWriteOperation = 'create' | 'update'

/**
 * Explicit allow/deny decision for an individual field operation.
 */
export type FieldDecision = 'allow' | 'deny'

/**
 * Detailed field-level rule supporting a base access mode and/or per-operation overrides.
 */
export interface FieldRuleObject {
  /** Base field access mode. */
  mode?: FieldAccessMode
  /** Explicit read visibility override (e.g. 'deny' for write-only secrets). */
  read?: FieldDecision
  /** Explicit create permission override. */
  create?: FieldDecision
  /** Explicit update permission override. */
  update?: FieldDecision
  /** Optional whitelist of permitted values for enum-like fields. */
  allowedValues?: unknown[]
  /** Optional human-readable explanation. */
  description?: string
}

/**
 * Shorthand string mode or detailed object rule for an entity property.
 */
export type FieldRule = FieldAccessMode | FieldRuleObject

/**
 * Subject category executing the request.
 * Useful for differentiating human interactions from automated AI agents or M2M services.
 */
export type SubjectType = 'human' | 'agent' | 'service'

/**
 * Rule governing access to a specific URI route pattern and semantic actions (READ, WRITE, UPDATE, DELETE).
 */
export interface RouteRule {
  /** Glob-like URI pattern (e.g. "/api/curate/**", "/admin/*", "/**") */
  pattern: string
  /**
   * Targeted semantic actions (e.g. ['READ'], ['WRITE', 'UPDATE'], ['*']).
   * Also accepts transport HTTP methods for seamless backward compatibility.
   */
  actions?: (RbacAction | HttpMethod)[]
  /** Alias for `actions` */
  methods?: (RbacAction | HttpMethod)[]
  /** Explicit authorization decision. */
  access: AccessDecision
  /** Optional human-readable rationale or description. */
  description?: string
}

/**
 * Field-level security rules for a specific entity schema.
 */
export interface EntityFieldRules {
  /** Target entity or schema name (e.g. "okf-document", "user", "customer-profile") */
  entity?: string
  /** Optional parent entity names whose defaultMode and field rules are inherited (e.g. ["PersistedBaseObject"]) */
  inherits?: string[]
  /** Default mode applied when a property is not explicitly defined in `fields` */
  defaultMode?: FieldAccessMode
  /** Property-to-rule mapping (e.g. { "soa": "readonly", "orgId": "protected", "internalNotes": "hidden" }) */
  fields: Record<string, FieldRule>
}

/**
 * Multi-tenant scope boundary for declarative role endpoint rules.
 */
export type TenantScope = 'own' | 'company' | 'managed_companies' | 'all'

/**
 * Declarative endpoint permission entry inside a namespace block (one-file-per-role JSON format).
 */
export interface RoleEndpointRuleConfigInterface {
  /** Path relative to the namespace (e.g. "/", "/:uid", "/**"). */
  path: string
  /** Allowed semantic actions or HTTP verbs. */
  verbs: (RbacAction | HttpMethod)[]
  /** Explicit allow/deny decision (defaults to 'allow'). */
  access?: AccessDecision
  /** Optional tenant scope override. */
  scope?: TenantScope
  /** Optional human-readable rationale. */
  description?: string
}

/**
 * Declarative namespace block grouping endpoint rules (one-file-per-role JSON format).
 */
export interface RoleNamespaceConfigInterface {
  /** API domain namespace (e.g. "users", "widgets", or "*"). */
  namespace: string
  /** Default tenant scope applied to endpoints in this namespace. */
  defaultScope?: TenantScope
  /** Endpoint permission rules within this namespace. */
  endpoints: RoleEndpointRuleConfigInterface[]
}

/**
 * One-file-per-role JSON document contract compiled into a RoleDefinition.
 */
export interface RoleFileConfigInterface {
  /** Optional schema version. */
  version?: string
  /** Optional URL prefix prepended to namespaces (defaults to '/api'). */
  apiPrefix?: string
  /** Unique role identifier. */
  id: string
  /** Human-readable role label. */
  name: string
  /** Optional description. */
  description?: string
  /** Optional parent role IDs whose permissions are inherited. */
  inherits?: string[]
  /** Optional subject category restrictions. */
  subjectTypes?: SubjectType[]
  /** Accessible namespaces and endpoints. */
  namespaces: RoleNamespaceConfigInterface[]
  /** Optional tarpitting configuration. */
  tarpit?: TarpitRuleConfig
}

/**
 * One-file-per-role entity field rights JSON document contract.
 */
export interface EntityRightsFileConfigInterface {
  /** Optional schema version. */
  version?: string
  /** Target role identifier matching a RoleFileConfigInterface. */
  roleId: string
  /** Whether role hierarchy inheritance applies to entity field rules (defaults to true). */
  inheritRoleHierarchy?: boolean
  /** Map of entity names to field-level security policies. */
  entities: Record<string, EntityFieldRules>
}

/**
 * Role definition encapsulating route rules, entity field security, inheritance and M2M tarpitting.
 */
export interface RoleDefinition {
  /** Unique role identifier (e.g. "reader", "curator", "admin", "ai-agent") */
  id: string
  /** Human-readable role name */
  name: string
  /** Role description and scope */
  description?: string
  /** Inherited role IDs whose permissions are automatically merged */
  inherits?: string[]
  /** Allowed subject types for this role (e.g. ['agent', 'service'] or ['human']) */
  subjectTypes?: SubjectType[]
  /** Route-level access rules with semantic actions */
  routes?: RouteRule[]
  /** Entity field-level security rules */
  entities?: Record<string, EntityFieldRules>
  /** Role-specific rate limiting and tarpitting policy */
  tarpit?: TarpitRuleConfig
}

/**
 * Tarpitting and rate limiting configuration applied to roles or subjects.
 */
export interface TarpitRuleConfig {
  /** Whether tarpitting is active */
  enabled?: boolean
  /** Intentional latency (in milliseconds) injected into suspicious or rate-limited requests */
  delayMs?: number
  /** Maximum allowable requests per sliding minute window */
  maxRequestsPerMinute?: number
  /** Maximum burst capacity before throttling */
  burst?: number
  /** Temporary block duration (in milliseconds) when severe rate violations occur */
  blockDurationMs?: number
}

/**
 * Authenticated user or M2M agent security context passed into the RBAC engine.
 */
export interface RbacUserContext {
  /** Unique user, service account, or agent identifier */
  id: string
  /** Optional email address */
  email?: string
  /** Assigned role identifiers */
  roles: string[]
  /** Subject kind (defaults to 'human' if not specified) */
  subjectType?: SubjectType
  /** Optional fine-grained permission claims */
  permissions?: string[]
  /** Dynamic context attributes (e.g. tenantId, siteId, ipAddress) */
  attributes?: Record<string, any>
}

/**
 * Outcome of evaluating a route request against RBAC policies.
 */
export interface RouteEvaluationResult {
  /** Whether access is granted */
  allowed: boolean
  /** Final decision ('allow' or 'deny') */
  decision: AccessDecision
  /** Matching route rule that determined the outcome, if any */
  matchedRule?: RouteRule
  /** Delay (in ms) to be injected via tarpitting */
  tarpitDelayMs: number
  /** Whether the subject is currently throttled / rate-limited */
  isThrottled: boolean
  /** Human-readable explanation */
  reason?: string
}

/**
 * Scoped helper context exposed to controllers and request handlers.
 */
export interface RbacRequestContext {
  /** Current authenticated user context (null if unauthenticated) */
  user: RbacUserContext | null
  /** Evaluates route permission for a given URI and action/method */
  canAccessRoute: (uri: string, action?: RbacAction | HttpMethod) => boolean
  /** Returns the calculated field access mode ('hidden' | 'readonly' | 'protected' | 'readwrite') */
  getFieldMode: (entity: string, property: string) => FieldAccessMode
  /** Returns true if the field is writable for the given operation (defaults to 'update') */
  isFieldEditable: (entity: string, property: string, operation?: FieldWriteOperation) => boolean
  /** Returns true if the field is write-once ('protected') */
  isFieldProtected: (entity: string, property: string) => boolean
  /** Returns true if the field is visible on read */
  isFieldVisible: (entity: string, property: string) => boolean
  /** Strips hidden / non-readable fields from outgoing read payloads */
  sanitizeRead: <T extends Record<string, any>>(entity: string, data: T) => Partial<T>
  /** Strips non-writable fields from incoming write payloads (defaults to 'update') */
  sanitizeWrite: <T extends Record<string, any>>(
    entity: string,
    data: T,
    operation?: FieldWriteOperation
  ) => Partial<T>
  /** Strips fields forbidden on creation (preserves 'protected' and 'readwrite' fields) */
  sanitizeCreate: <T extends Record<string, any>>(entity: string, data: T) => Partial<T>
  /** Strips fields forbidden on update (preserves only 'readwrite' fields) */
  sanitizeUpdate: <T extends Record<string, any>>(entity: string, data: T) => Partial<T>
}
