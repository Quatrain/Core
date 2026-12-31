import type {
  EntityRightsFileConfigInterface,
  RoleDefinition,
  RoleFileConfigInterface,
  RouteRule
} from '../types'

const normalizeSegment = (segment: string): string => {
  return segment.trim().replace(/^\/+/, '').replace(/\/+$/, '')
}

/**
 * Joins an API prefix, namespace, and endpoint path into a normalized glob pattern for RbacPolicyEngine.
 */
const buildRoutePattern = (apiPrefix: string, namespace: string, endpointPath: string): string => {
  const cleanPrefix = normalizeSegment(apiPrefix)
  const cleanNamespace = normalizeSegment(namespace)
  const cleanPath = normalizeSegment(endpointPath)

  if (cleanNamespace === '*') {
    return cleanPrefix ? `/${cleanPrefix}/**` : '/**'
  }

  const parts = [cleanPrefix, cleanNamespace, cleanPath].filter((part) => part.length > 0)
  if (parts.length === 0) {
    return '/'
  }

  // Normalize Express-style :param segments into single-segment glob wildcards (*)
  const normalizedParts = parts.map((part) =>
    part
      .split('/')
      .map((seg) => (seg.startsWith(':') ? '*' : seg))
      .join('/')
  )

  return `/${normalizedParts.join('/')}`
}

/**
 * Compiles a one-file-per-role JSON document (and optional matching entity-rights file)
 * into a native RoleDefinition consumable by RbacPolicyEngine.
 */
export function compileRoleFile(
  roleFile: RoleFileConfigInterface,
  entityRightsFile?: EntityRightsFileConfigInterface
): RoleDefinition {
  const apiPrefix = roleFile.apiPrefix ?? '/api'
  const routes: RouteRule[] = []

  for (const ns of roleFile.namespaces) {
    for (const endpoint of ns.endpoints) {
      routes.push({
        pattern: buildRoutePattern(apiPrefix, ns.namespace, endpoint.path),
        actions: [...endpoint.verbs],
        access: endpoint.access ?? 'allow',
        ...(endpoint.description !== undefined && { description: endpoint.description })
      })
    }
  }

  const role: RoleDefinition = {
    id: roleFile.id,
    name: roleFile.name,
    ...(roleFile.description !== undefined && { description: roleFile.description }),
    ...(roleFile.inherits && roleFile.inherits.length > 0 && { inherits: [...roleFile.inherits] }),
    ...(roleFile.subjectTypes &&
      roleFile.subjectTypes.length > 0 && { subjectTypes: [...roleFile.subjectTypes] }),
    routes,
    ...(roleFile.tarpit !== undefined && { tarpit: { ...roleFile.tarpit } })
  }

  if (entityRightsFile && entityRightsFile.roleId === roleFile.id) {
    role.entities = { ...entityRightsFile.entities }
  }

  return role
}

/**
 * Compiles arrays of per-role JSON files and per-role entity-rights files into RoleDefinition[].
 */
export function compilePolicyFiles(
  roleFiles: RoleFileConfigInterface[],
  entityRightsFiles: EntityRightsFileConfigInterface[] = []
): RoleDefinition[] {
  const rightsByRole = new Map<string, EntityRightsFileConfigInterface>()
  for (const rightsFile of entityRightsFiles) {
    rightsByRole.set(rightsFile.roleId, rightsFile)
  }

  return roleFiles.map((roleFile) => compileRoleFile(roleFile, rightsByRole.get(roleFile.id)))
}
