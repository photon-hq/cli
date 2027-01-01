import { describe, test, vi } from 'vitest'
import type { OperationIntent } from '../src/operation/types.ts'
import { expectReplayRefused } from './operation-replay-support.ts'
import { asOrganizationScope } from './project-test-support.ts'

describe('current API contract migration', () => {
  const legacyIntents: OperationIntent[] = [
    { activate: false, kind: 'project.create', name: 'Legacy project' },
    {
      activate: false,
      kind: 'project.create',
      name: 'Project before organizations',
      slug: 'legacy-project'
    },
    {
      email: 'member@example.test',
      kind: 'member.invite',
      projectId: 'pho_prj_00000000000000000000000001',
      role: 'member'
    },
    { kind: 'project.leave', projectId: 'pho_prj_00000000000000000000000001' },
    {
      invitationId: 'pho_oinv_00000000000000000000000001',
      kind: 'invitation.revoke',
      projectId: 'pho_prj_00000000000000000000000001'
    },
    {
      kind: 'api-key.create',
      name: 'Legacy key',
      projectId: 'pho_prj_00000000000000000000000001'
    },
    {
      kind: 'sms-number.purchase',
      projectId: 'pho_prj_00000000000000000000000001'
    }
  ]

  const replayCases = legacyIntents.map((intent) => ({
    detail: undefined,
    intent
  }))

  test.each(replayCases)(
    'preserves $intent.kind records and blocks replay before any mutation',
    async ({ detail, intent }) => {
      const mutation = vi.fn()
      await expectReplayRefused({
        detail,
        intent,
        mutation,
        organizationScope: asOrganizationScope({
          createOrganizationInvitation: mutation,
          leaveOrganization: mutation,
          projects: { create: mutation },
          revokeOrganizationInvitation: mutation
        })
      })
    }
  )
})
