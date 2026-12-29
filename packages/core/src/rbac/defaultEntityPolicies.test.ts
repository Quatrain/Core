import { coreRbacEntityPolicies } from './defaultEntityPolicies'

describe('coreRbacEntityPolicies', () => {
   it('marks BaseObject audit metadata fields as readonly', () => {
      expect(coreRbacEntityPolicies.BaseObject.defaultMode).toBe('readwrite')
      expect(coreRbacEntityPolicies.BaseObject.fields).toEqual({
         createdBy: 'readonly',
         createdAt: 'readonly',
         updatedBy: 'readonly',
         updatedAt: 'readonly',
         deletedBy: 'readonly',
         deletedAt: 'readonly',
      })
   })

   it('defines Entity and User inheriting from BaseObject with expected field rules', () => {
      expect(coreRbacEntityPolicies.Entity.inherits).toEqual(['BaseObject'])
      expect(coreRbacEntityPolicies.Entity.fields.users).toBe('readonly')

      expect(coreRbacEntityPolicies.User.inherits).toEqual(['BaseObject'])
      expect(coreRbacEntityPolicies.User.fields.name).toBe('readonly')
      expect(coreRbacEntityPolicies.User.fields.password).toMatchObject({
         mode: 'readwrite',
         read: 'deny',
      })
   })
})
