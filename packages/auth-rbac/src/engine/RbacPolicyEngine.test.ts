import { RbacPolicyEngine } from './RbacPolicyEngine'
import type { RoleDefinition, RbacUserContext } from '../types'

describe('RbacPolicyEngine', () => {
  const roles: RoleDefinition[] = [
    {
      id: 'reader',
      name: 'Reader',
      routes: [
        { pattern: '/api/curate', actions: ['READ'], access: 'allow' },
        { pattern: '/api/taxonomies', actions: ['READ'], access: 'allow' },
        { pattern: '/public/**', actions: ['*'], access: 'allow' },
        { pattern: '/**', actions: ['*'], access: 'deny' }
      ],
      entities: {
        'okf-document': {
          defaultMode: 'readonly',
          fields: {
            internalReviewerNotes: 'hidden',
            telemetryWeights: 'hidden',
            title: 'readonly',
            soa: 'readonly'
          }
        }
      }
    },
    {
      id: 'curator',
      name: 'Curator',
      inherits: ['reader'],
      routes: [
        { pattern: '/api/curate', actions: ['WRITE', 'UPDATE'], access: 'allow' },
        { pattern: '/api/upload', actions: ['WRITE'], access: 'allow' }
      ],
      entities: {
        'okf-document': {
          defaultMode: 'readwrite',
          fields: {
            soa: 'readonly',
            revision: 'readonly',
            internalReviewerNotes: 'hidden'
          }
        }
      }
    },
    {
      id: 'admin',
      name: 'Administrator',
      inherits: ['curator'],
      routes: [{ pattern: '/**', actions: ['MANAGE'], access: 'allow' }],
      entities: {
        'okf-document': {
          defaultMode: 'readwrite',
          fields: {
            soa: 'readwrite',
            revision: 'readwrite',
            internalReviewerNotes: 'readwrite'
          }
        }
      }
    },
    {
      id: 'ai-agent',
      name: 'AI Agent Bot',
      subjectTypes: ['agent'],
      routes: [{ pattern: '/api/agent/**', actions: ['WRITE', 'EXECUTE'], access: 'allow' }],
      tarpit: {
        enabled: true,
        burst: 2,
        maxRequestsPerMinute: 5,
        delayMs: 100
      }
    }
  ]

  let engine: RbacPolicyEngine

  beforeEach(() => {
    engine = new RbacPolicyEngine(roles)
  })

  describe('Route Access Control', () => {
    const readerUser: RbacUserContext = { id: 'u1', roles: ['reader'], subjectType: 'human' }
    const curatorUser: RbacUserContext = { id: 'u2', roles: ['curator'], subjectType: 'human' }
    const adminUser: RbacUserContext = { id: 'u3', roles: ['admin'], subjectType: 'human' }

    it('allows reader to READ /api/curate but denies WRITE /api/curate', () => {
      // Direct semantic action checks
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'READ')).toBe(true)
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'WRITE')).toBe(false)
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'UPDATE')).toBe(false)
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'DELETE')).toBe(false)

      // HTTP method mapped checks
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'GET')).toBe(true)
      expect(engine.canAccessRoute(readerUser, '/api/curate', 'POST')).toBe(false)
    })

    it('allows curator to READ, WRITE and UPDATE /api/curate via inherited permissions', () => {
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'READ')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'WRITE')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'UPDATE')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'DELETE')).toBe(false)

      // With HTTP verbs
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'GET')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'POST')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/curate', 'PUT')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/api/upload', 'POST')).toBe(true)
      expect(engine.canAccessRoute(curatorUser, '/admin/settings', 'GET')).toBe(false)
    })

    it('allows admin full access to any route and method', () => {
      expect(engine.canAccessRoute(adminUser, '/admin/settings', 'GET')).toBe(true)
      expect(engine.canAccessRoute(adminUser, '/api/documents/123', 'DELETE')).toBe(true)
    })

    it('applies default deny for unmapped routes or missing roles', () => {
      const anon: RbacUserContext = { id: 'anon', roles: [] }
      expect(engine.canAccessRoute(anon, '/api/curate', 'GET')).toBe(false)
    })
  })

  describe('Field-Level Security (FLS) Calculation', () => {
    const readerUser: RbacUserContext = { id: 'u1', roles: ['reader'] }
    const curatorUser: RbacUserContext = { id: 'u2', roles: ['curator'] }
    const adminUser: RbacUserContext = { id: 'u3', roles: ['admin'] }

    it('resolves field modes accurately per role level', () => {
      // Reader
      expect(engine.getFieldAccess(readerUser, 'okf-document', 'internalReviewerNotes')).toBe('hidden')
      expect(engine.getFieldAccess(readerUser, 'okf-document', 'title')).toBe('readonly')
      expect(engine.getFieldAccess(readerUser, 'okf-document', 'soa')).toBe('readonly')

      // Curator (inherits reader, overrides default to readwrite, but keeps soa readonly and notes hidden)
      expect(engine.getFieldAccess(curatorUser, 'okf-document', 'title')).toBe('readwrite')
      expect(engine.getFieldAccess(curatorUser, 'okf-document', 'soa')).toBe('readonly')
      expect(engine.getFieldAccess(curatorUser, 'okf-document', 'internalReviewerNotes')).toBe('hidden')

      // Admin (full readwrite on all fields)
      expect(engine.getFieldAccess(adminUser, 'okf-document', 'internalReviewerNotes')).toBe('readwrite')
      expect(engine.getFieldAccess(adminUser, 'okf-document', 'soa')).toBe('readwrite')
    })
  })

  describe('Payload Sanitization (sanitizeRead & sanitizeWrite)', () => {
    const rawDocument = {
      title: 'Guide de diagnostic',
      soa: 'acme/knowledge-base',
      revision: 'rev-1.0.0',
      description: 'Analyse terrain',
      internalReviewerNotes: 'Confidential peer review remarks',
      telemetryWeights: { score: 98 }
    }

    it('strips hidden fields on sanitizeRead for readers', () => {
      const readerUser: RbacUserContext = { id: 'u1', roles: ['reader'] }
      const readResult = engine.sanitizeRead(readerUser, 'okf-document', rawDocument)

      expect(readResult.title).toBe('Guide de diagnostic')
      expect(readResult.soa).toBe('acme/knowledge-base')
      expect((readResult as any).internalReviewerNotes).toBeUndefined()
      expect((readResult as any).telemetryWeights).toBeUndefined()
    })

    it('filters out readonly and hidden fields on sanitizeWrite for curators', () => {
      const curatorUser: RbacUserContext = { id: 'u2', roles: ['curator'] }
      const inputUpdate = {
        title: 'Updated Title',
        description: 'New Description',
        soa: 'hacked/malicious-soa', // Readonly -> MUST be stripped
        revision: 'rev-999.0.0', // Readonly -> MUST be stripped
        internalReviewerNotes: 'Injected notes' // Hidden -> MUST be stripped
      }

      const writeResult = engine.sanitizeWrite(curatorUser, 'okf-document', inputUpdate)

      expect(writeResult.title).toBe('Updated Title')
      expect(writeResult.description).toBe('New Description')
      expect((writeResult as any).soa).toBeUndefined()
      expect((writeResult as any).revision).toBeUndefined()
      expect((writeResult as any).internalReviewerNotes).toBeUndefined()
    })

    it('preserves all writable fields on sanitizeWrite for admins', () => {
      const adminUser: RbacUserContext = { id: 'u3', roles: ['admin'] }
      const adminInput = {
        title: 'Admin Override Title',
        soa: 'acme/official-authority',
        revision: 'rev-2.0.0',
        internalReviewerNotes: 'Approved by Dr. Dupont'
      }

      const writeResult = engine.sanitizeWrite(adminUser, 'okf-document', adminInput)
      expect(writeResult.title).toBe('Admin Override Title')
      expect(writeResult.soa).toBe('acme/official-authority')
      expect(writeResult.revision).toBe('rev-2.0.0')
      expect((writeResult as any).internalReviewerNotes).toBe('Approved by Dr. Dupont')
    })
  })

  describe('Subject Type & Tarpitting for AI Agents', () => {
    it('enforces subjectType matching so human cannot assume agent-only role', () => {
      const humanUser: RbacUserContext = { id: 'h1', roles: ['ai-agent'], subjectType: 'human' }
      expect(engine.canAccessRoute(humanUser, '/api/agent/task', 'POST')).toBe(false)

      const agentUser: RbacUserContext = { id: 'bot-1', roles: ['ai-agent'], subjectType: 'agent' }
      expect(engine.canAccessRoute(agentUser, '/api/agent/task', 'POST')).toBe(true)
    })

    it('injects tarpit delay when an agent exceeds burst limit', () => {
      const agentUser: RbacUserContext = { id: 'bot-fast', roles: ['ai-agent'], subjectType: 'agent' }

      // 1st & 2nd request (burst = 2)
      const res1 = engine.evaluateRoute(agentUser, '/api/agent/task', 'POST')
      expect(res1.allowed).toBe(true)
      expect(res1.tarpitDelayMs).toBe(0)

      const res2 = engine.evaluateRoute(agentUser, '/api/agent/task', 'POST')
      expect(res2.allowed).toBe(true)
      expect(res2.tarpitDelayMs).toBe(0)

      // 3rd request -> burst exceeded -> Tarpit latency injected!
      const res3 = engine.evaluateRoute(agentUser, '/api/agent/task', 'POST')
      expect(res3.allowed).toBe(true)
      expect(res3.tarpitDelayMs).toBeGreaterThan(0)
      expect(res3.isThrottled).toBe(true)
    })
  })

  describe('Protected (write-once) Mode & Create/Update Sanitization', () => {
    const protectedRoles: RoleDefinition[] = [
      {
        id: 'viewer',
        name: 'Viewer',
        entities: {
          widget: {
            defaultMode: 'readonly',
            fields: {
              internalSecret: 'hidden'
            }
          }
        }
      },
      {
        id: 'editor',
        name: 'Editor',
        inherits: ['viewer'],
        entities: {
          widget: {
            defaultMode: 'readwrite',
            fields: {
              orgId: 'protected',
              createdAt: 'readonly',
              createdBy: 'readonly',
              internalSecret: 'hidden',
              apiToken: { mode: 'readwrite', read: 'deny' }
            }
          }
        }
      },
      {
        id: 'admin',
        name: 'Admin',
        inherits: ['editor'],
        entities: {
          widget: {
            defaultMode: 'readwrite',
            fields: {
              orgId: 'readwrite',
              createdAt: 'readonly'
            }
          }
        }
      }
    ]

    let protectedEngine: RbacPolicyEngine

    beforeEach(() => {
      protectedEngine = new RbacPolicyEngine(protectedRoles)
    })

    it('resolves protected mode with precedence readwrite > protected > readonly > hidden', () => {
      const viewer: RbacUserContext = { id: 'u1', roles: ['viewer'] }
      const editor: RbacUserContext = { id: 'u2', roles: ['editor'] }
      const admin: RbacUserContext = { id: 'u3', roles: ['admin'] }

      expect(protectedEngine.getFieldAccess(viewer, 'widget', 'orgId')).toBe('readonly')
      expect(protectedEngine.getFieldAccess(editor, 'widget', 'orgId')).toBe('protected')
      expect(protectedEngine.isFieldProtected(editor, 'widget', 'orgId')).toBe(true)
      expect(protectedEngine.getFieldAccess(admin, 'widget', 'orgId')).toBe('readwrite')
      expect(protectedEngine.isFieldProtected(admin, 'widget', 'orgId')).toBe(false)
    })

    it('allows protected fields on create but strips them on update while always stripping readonly and hidden', () => {
      const editor: RbacUserContext = { id: 'u2', roles: ['editor'] }
      const payload = {
        title: 'Acme Widget',
        orgId: 'orgs/acme',
        createdAt: 1700000000000,
        createdBy: 'users/spoofed',
        internalSecret: 'top-secret',
        apiToken: 'tok_live_123'
      }

      const created = protectedEngine.sanitizeCreate(editor, 'widget', payload)
      expect(created).toEqual({
        title: 'Acme Widget',
        orgId: 'orgs/acme',
        apiToken: 'tok_live_123'
      })

      const updated = protectedEngine.sanitizeUpdate(editor, 'widget', payload)
      expect(updated).toEqual({
        title: 'Acme Widget',
        apiToken: 'tok_live_123'
      })

      // Default sanitizeWrite behaves safely as update
      const defaultWrite = protectedEngine.sanitizeWrite(editor, 'widget', payload)
      expect(defaultWrite).toEqual(updated)

      const explicitCreate = protectedEngine.sanitizeWrite(editor, 'widget', payload, 'create')
      expect(explicitCreate).toEqual(created)
    })

    it('strips write-only fields (read: deny) on sanitizeRead while keeping them writable', () => {
      const editor: RbacUserContext = { id: 'u2', roles: ['editor'] }
      const record = {
        title: 'Acme Widget',
        orgId: 'orgs/acme',
        createdAt: 1700000000000,
        internalSecret: 'top-secret',
        apiToken: 'tok_live_123'
      }

      expect(protectedEngine.isFieldVisible(editor, 'widget', 'apiToken')).toBe(false)
      expect(protectedEngine.isFieldWritable(editor, 'widget', 'apiToken', 'create')).toBe(true)
      expect(protectedEngine.isFieldWritable(editor, 'widget', 'apiToken', 'update')).toBe(true)

      const readable = protectedEngine.sanitizeRead(editor, 'widget', record)
      expect(readable).toEqual({
        title: 'Acme Widget',
        orgId: 'orgs/acme',
        createdAt: 1700000000000
      })
    })
  })

  describe('Entity Policy Inheritance & Layered Registration', () => {
    it('resolves transitive entity inheritance and allows layered application overrides', () => {
      const layeredEngine = new RbacPolicyEngine([
        {
          id: 'editor',
          name: 'Editor',
          entities: {
            widget: {
              inherits: ['PersistedBaseObject'],
              fields: {
                orgId: 'protected'
              }
            }
          }
        }
      ])

      // Layer 1: core defaults
      layeredEngine.registerEntityPolicies({
        BaseObject: {
          defaultMode: 'readwrite',
          fields: {
            createdAt: 'readonly',
            createdBy: 'readonly'
          }
        }
      })

      // Layer 2: backend defaults
      layeredEngine.registerEntityPolicies({
        PersistedBaseObject: {
          inherits: ['BaseObject'],
          fields: {
            uid: 'readonly',
            path: 'readonly'
          }
        }
      })

      const editor: RbacUserContext = { id: 'u1', roles: ['editor'] }

      expect(layeredEngine.getFieldAccess(editor, 'widget', 'createdAt')).toBe('readonly')
      expect(layeredEngine.getFieldAccess(editor, 'widget', 'uid')).toBe('readonly')
      expect(layeredEngine.getFieldAccess(editor, 'widget', 'orgId')).toBe('protected')
      expect(layeredEngine.getFieldAccess(editor, 'widget', 'title')).toBe('readwrite')

      // Layer 3: selective override on BaseObject preserves other fields
      layeredEngine.registerEntityPolicy('BaseObject', {
        fields: {
          createdBy: 'hidden'
        }
      })

      expect(layeredEngine.getFieldAccess(editor, 'widget', 'createdBy')).toBe('hidden')
      expect(layeredEngine.getFieldAccess(editor, 'widget', 'createdAt')).toBe('readonly')
    })

    it('handles cyclic entity inheritance without infinite recursion', () => {
      const cyclicEngine = new RbacPolicyEngine([
        {
          id: 'editor',
          name: 'Editor',
          entities: {
            nodeA: { inherits: ['nodeB'], fields: { a: 'readonly' } },
            nodeB: { inherits: ['nodeA'], fields: { b: 'protected' } }
          }
        }
      ])

      const editor: RbacUserContext = { id: 'u1', roles: ['editor'] }
      expect(cyclicEngine.getFieldAccess(editor, 'nodeA', 'b')).toBe('protected')
      expect(cyclicEngine.getFieldAccess(editor, 'nodeA', 'unknown')).toBe('readwrite')
    })
  })
})
