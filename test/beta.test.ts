import { lazy } from 'gunshi'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { commandMetadata } from '../scripts/export-docs.ts'
import { BETA_LABEL, beta, isBeta } from '../src/commands/beta.ts'
import { photonCommands } from '../src/commands/registry.ts'
import { CLI_NAME } from '../src/meta.ts'
import { printed } from './help-support.ts'

const BETA_COMMANDS = [
  'account delete',
  'account oauth connection edit',
  'account oauth connection view',
  'auth org',
  'event-type list',
  'event-type schema',
  'org 10dlc brand create',
  'org 10dlc brand delete',
  'org 10dlc brand edit',
  'org 10dlc brand list',
  'org 10dlc brand otp send',
  'org 10dlc brand otp verify',
  'org 10dlc brand otp view',
  'org 10dlc brand view',
  'org 10dlc campaign create',
  'org 10dlc campaign edit',
  'org 10dlc campaign fees view',
  'org 10dlc campaign list',
  'org 10dlc campaign resubmit',
  'org 10dlc campaign review-history list',
  'org 10dlc campaign use-case list',
  'org 10dlc campaign view',
  'org avatar reset',
  'org avatar upload',
  'org billing account view',
  'org billing contact set',
  'org billing contact view',
  'org billing credit activity list',
  'org billing credit view',
  'org billing current-period view',
  'org billing details edit',
  'org billing details view',
  'org billing invoice list',
  'org billing invoice payment-session create',
  'org billing invoice view',
  'org billing operation view',
  'org billing payment-action list',
  'org billing preview',
  'org billing subscription view',
  'org connection sync',
  'org connection view',
  'org create',
  'org delete',
  'org edit',
  'org invitation accept',
  'org invitation list',
  'org invitation preview',
  'org invitation resend',
  'org invitation revoke',
  'org leave',
  'org list',
  'org member edit',
  'org member invite',
  'org member list',
  'org member remove',
  'org oauth-client authorize',
  'org oauth-client list',
  'org oauth-client secret revoke-previous',
  'org oauth-client update',
  'org oauth-client view',
  'org service-identity create',
  'org service-identity credential api-key create',
  'org service-identity credential delete',
  'org service-identity credential list',
  'org service-identity credential m2m-client create',
  'org service-identity credential secret revoke-previous',
  'org service-identity credential secret rotate',
  'org service-identity credential view',
  'org service-identity edit',
  'org service-identity list',
  'org service-identity permission list',
  'org service-identity view',
  'org show',
  'org sso disable',
  'org sso edit',
  'org sso portal',
  'org sso refresh',
  'org sso subscribe',
  'org sso subscription',
  'org sso unsubscribe',
  'org sso view',
  'org transfer-ownership',
  'org use',
  'project api-key edit',
  'project api-key view',
  'project attachment download',
  'project attachment list',
  'project attachment upload',
  'project attachment view',
  'project billing plan list',
  'project billing plan view',
  'project billing preview',
  'project billing subscription list',
  'project billing subscription view',
  'project billing usage list',
  'project check-slug',
  'project closure view',
  'project events query',
  'project events schema',
  'project message count',
  'project message create',
  'project message delete',
  'project message edit',
  'project message list',
  'project message notify',
  'project message send',
  'project message view',
  'project platform email inbox create',
  'project platform email inbox delete',
  'project platform email inbox view',
  'project platform email metrics view',
  'project platform email operation view',
  'project platform email recommendation list',
  'project platform email reputation view',
  'project platform email sending-policy view',
  'project platform email view',
  'project platform filtered-otp count',
  'project platform filtered-otp list',
  'project platform imessage fallback-message set',
  'project platform imessage fallback-message view',
  'project platform imessage profile-sharing set',
  'project platform imessage profile-sharing view',
  'project platform imessage release',
  'project platform resource filtered-otp count',
  'project platform resource filtered-otp list',
  'project platform sms line campaign clear',
  'project platform sms line campaign set',
  'project platform sms line campaign view',
  'project platform sms number area-code list',
  'project platform sms number country list',
  'project platform whatsapp assignment create',
  'project platform whatsapp assignment list',
  'project platform whatsapp assignment release',
  'project platform whatsapp assignment view',
  'project platform whatsapp line profile picture remove',
  'project platform whatsapp line profile picture set',
  'project platform whatsapp line profile picture view',
  'project platform whatsapp line profile set',
  'project platform whatsapp line profile view',
  'project platform whatsapp purchase',
  'project platform whatsapp release',
  'project platform whatsapp view',
  'project platform whatsapp-business account disconnect',
  'project platform whatsapp-business account phone-number list',
  'project space count',
  'project space create',
  'project space edit',
  'project space list',
  'project space location list',
  'project space mark-read',
  'project space participant add',
  'project space participant remove',
  'project space participant view',
  'project space view',
  'project telemetry export-destination create',
  'project telemetry export-destination delete',
  'project telemetry export-destination edit',
  'project telemetry export-destination list',
  'project telemetry export-destination test',
  'project telemetry export-destination view',
  'project telemetry log list',
  'project telemetry query',
  'project telemetry schema',
  'project telemetry trace list',
  'project telemetry trace view',
  'project user count',
  'project user create',
  'project user list',
  'project user location view',
  'project user notification-status view',
  'project user view',
  'project webhook egress-address list',
  'project webhook event-type schema',
  'project webhook ping',
  'project webhook retry'
].map((command) => `${CLI_NAME} ${command}`)

const BETA_ENTRY = /list\s+List your organizations \(beta\)/
const STABLE_ENTRY = /clear\s+Clear the stored active organization\n/

const help = async (args: string[]) => {
  const lines: string[] = []
  lines.push(await printed(args))
  return lines.join('\n')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('beta label', () => {
  test('flags a lazy command and labels its description', () => {
    const command = beta(
      lazy(async () => () => undefined, {
        description: 'List widgets',
        name: 'list'
      })
    )

    expect(isBeta(command)).toBe(true)
    expect(command.description).toBe(`List widgets ${BETA_LABEL}`)
    expect(isBeta(lazy(async () => () => undefined, { name: 'list' }))).toBe(
      false
    )
  })

  test('shows beta commands in the parent help', async () => {
    const text = await help(['org', '--help', '--no-color'])

    expect(text).toMatch(BETA_ENTRY)
    expect(text).toMatch(STABLE_ENTRY)
  })

  test('shows the label in the command help', async () => {
    const text = await help(['org', 'member', 'invite', '--help', '--no-color'])

    expect(text.split('\n')[0]).toBe(
      'Invite a member to the current organization (beta)'
    )
  })

  test('prints help as JSON with beta set for beta commands only', async () => {
    const list = JSON.parse(await help(['org', 'list', '--help', '--json']))
    const clear = JSON.parse(await help(['org', 'clear', '--help', '--json']))

    expect(list).toEqual(
      expect.objectContaining({
        beta: true,
        description: 'List your organizations (beta)',
        path: [CLI_NAME, 'org', 'list']
      })
    )
    expect(list.options).toContainEqual(
      expect.objectContaining({ global: true, name: 'json' })
    )
    expect(clear).not.toHaveProperty('beta')
    expect(clear.path).toEqual([CLI_NAME, 'org', 'clear'])
  })

  test('keeps text help when --json is absent', async () => {
    const text = await help(['org', 'list', '--help'])

    expect(() => JSON.parse(text)).toThrow()
    expect(text).toContain('USAGE:')
  })

  test('marks exactly the reviewed beta commands in the docs metadata', async () => {
    const commands = await commandMetadata(photonCommands)

    expect(
      commands
        .filter((command) => command.beta)
        .map(({ path }) => path.join(' '))
    ).toEqual(BETA_COMMANDS)
    for (const command of commands) {
      expect(command.description.endsWith(BETA_LABEL)).toBe(
        command.beta === true
      )
    }
  })
})
