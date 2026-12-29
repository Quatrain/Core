import { backendRbacEntityPolicies } from './defaultEntityPolicies'

describe('backendRbacEntityPolicies', () => {
   it('defines PersistedBaseObject inheriting BaseObject with readonly persistence identifiers', () => {
      expect(backendRbacEntityPolicies.PersistedBaseObject).toEqual({
         inherits: ['BaseObject'],
         fields: {
            uid: 'readonly',
            path: 'readonly',
         },
      })
   })

   it('defines persisted User inheriting PersistedBaseObject with write-only password', () => {
      expect(backendRbacEntityPolicies.User.inherits).toEqual(['PersistedBaseObject'])
      expect(backendRbacEntityPolicies.User.fields.name).toBe('readonly')
      expect(backendRbacEntityPolicies.User.fields.password).toMatchObject({
         mode: 'readwrite',
         read: 'deny',
      })
   })
})
