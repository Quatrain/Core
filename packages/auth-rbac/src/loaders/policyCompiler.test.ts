import { RbacPolicyEngine } from '../engine/RbacPolicyEngine'
import type { EntityRightsFileConfigInterface, RoleFileConfigInterface } from '../types'
import { compilePolicyFiles } from './policyCompiler'

describe('policyCompiler (one-file-per-role JSON compilation)', () => {
  const viewerRoleFile: RoleFileConfigInterface = {
    id: 'viewer',
    name: 'Viewer',
    apiPrefix: '/api',
    namespaces: [
      {
        namespace: 'widgets',
        defaultScope: 'company',
        endpoints: [{ path: '/**', verbs: ['READ'] }]
      }
    ]
  }

  const editorRoleFile: RoleFileConfigInterface = {
    id: 'editor',
    name: 'Editor',
    inherits: ['viewer'],
    namespaces: [
      {
        namespace: 'widgets',
        defaultScope: 'company',
        endpoints: [
          { path: '/', verbs: ['CREATE'] },
          { path: '/:uid', verbs: ['UPDATE', 'DELETE'] }
        ]
      }
    ]
  }

  const editorRightsFile: EntityRightsFileConfigInterface = {
    roleId: 'editor',
    entities: {
      widget: {
        inherits: ['PersistedBaseObject'],
        defaultMode: 'readwrite',
        fields: {
          orgId: 'protected'
        }
      }
    }
  }

  it('compiles role and entity-rights files into an executable RbacPolicyEngine', () => {
    const roles = compilePolicyFiles([viewerRoleFile, editorRoleFile], [editorRightsFile])
    const engine = new RbacPolicyEngine(roles)

    engine.registerEntityPolicies({
      BaseObject: {
        defaultMode: 'readwrite',
        fields: {
          createdAt: 'readonly',
          createdBy: 'readonly'
        }
      },
      PersistedBaseObject: {
        inherits: ['BaseObject'],
        fields: {
          uid: 'readonly'
        }
      }
    })

    const editor = { id: 'u1', roles: ['editor'], subjectType: 'human' as const }

    expect(engine.canAccessRoute(editor, '/api/widgets', 'POST')).toBe(true)
    expect(engine.canAccessRoute(editor, '/api/widgets/abc-123', 'PATCH')).toBe(true)
    expect(engine.canAccessRoute(editor, '/api/widgets/abc-123', 'GET')).toBe(true)
    expect(engine.canAccessRoute(editor, '/api/admin/settings', 'GET')).toBe(false)

    const payload = {
      uid: 'spoofed-id',
      createdAt: 123,
      orgId: 'orgs/acme',
      title: 'Widget A'
    }

    expect(engine.sanitizeCreate(editor, 'widget', payload)).toEqual({
      orgId: 'orgs/acme',
      title: 'Widget A'
    })
    expect(engine.sanitizeUpdate(editor, 'widget', payload)).toEqual({
      title: 'Widget A'
    })
  })
})
