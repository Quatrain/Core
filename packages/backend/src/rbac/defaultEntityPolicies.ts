import type { CoreRbacEntityPolicyInterface } from '@quatrain/core'

/**
 * Default RBAC field-level policies for persisted base models declared in @quatrain/backend.
 * Exported as pure data so consuming applications can compose core -> backend -> app layers
 * without creating any runtime dependency on @quatrain/auth-rbac.
 */
export const backendRbacEntityPolicies: Record<string, CoreRbacEntityPolicyInterface> = {
   PersistedBaseObject: {
      inherits: ['BaseObject'],
      fields: {
         uid: 'readonly',
         path: 'readonly',
      },
   },
   User: {
      inherits: ['PersistedBaseObject'],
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
