/**
 * Pure-data field access mode aligned with @quatrain/auth-rbac without introducing any runtime dependency.
 */
export type CoreRbacFieldAccessMode = 'hidden' | 'readonly' | 'protected' | 'readwrite'

/**
 * Pure-data per-operation field override aligned with @quatrain/auth-rbac.
 */
export interface CoreRbacFieldRuleObjectInterface {
   mode?: CoreRbacFieldAccessMode
   read?: 'allow' | 'deny'
   create?: 'allow' | 'deny'
   update?: 'allow' | 'deny'
   allowedValues?: unknown[]
   description?: string
}

export type CoreRbacFieldRule = CoreRbacFieldAccessMode | CoreRbacFieldRuleObjectInterface

/**
 * Pure-data entity field policy definition exported by @quatrain/core.
 */
export interface CoreRbacEntityPolicyInterface {
   inherits?: string[]
   defaultMode?: CoreRbacFieldAccessMode
   fields: Record<string, CoreRbacFieldRule>
}

/**
 * Default RBAC field-level policies for base models declared in @quatrain/core.
 * Exported as pure data so consuming applications can register and selectively override them
 * in @quatrain/auth-rbac without creating cross-package dependencies.
 */
export const coreRbacEntityPolicies: Record<string, CoreRbacEntityPolicyInterface> = {
   BaseObject: {
      defaultMode: 'readwrite',
      fields: {
         createdBy: 'readonly',
         createdAt: 'readonly',
         updatedBy: 'readonly',
         updatedAt: 'readonly',
         deletedBy: 'readonly',
         deletedAt: 'readonly',
      },
   },
   Entity: {
      inherits: ['BaseObject'],
      fields: {
         users: 'readonly',
      },
   },
   User: {
      inherits: ['BaseObject'],
      fields: {
         name: 'readonly',
         password: {
            mode: 'readwrite',
            read: 'deny',
            description: 'Write-only credential hash; never exposed on read payloads.',
         },
      },
   },
}
