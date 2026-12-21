import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../../core/photon-id.ts'
import { CLI_NAME } from '../../../../meta.ts'
import { yesArg } from '../../../args.ts'
import { beta } from '../../../beta.ts'
import { skip, tested } from '../../../production-test.ts'
import type { PhotonCommandParams } from '../../../types.ts'

type WhatsappParams = PhotonCommandParams

// The line comes before the file, as in gh release upload <tag> <files>.
// biome-ignore assist/source/useSortedKeys: Gunshi reads positionals in the order they are declared.
const pictureSetArgs = {
  'resource-id': {
    description: 'Dedicated WhatsApp line resource ID',
    parse: idArgument('resource', 'WhatsApp line resource ID'),
    type: 'positional'
  },
  file: {
    description: 'JPEG, PNG, or WebP picture file, up to 5 MiB',
    type: 'positional'
  },
  yes: yesArg
} as const

export type LineProfilePictureSetParams = PhotonCommandParams<
  typeof pictureSetArgs
>

const pictureSetDefinition = defineWithTypes<LineProfilePictureSetParams>()({
  args: pictureSetArgs,
  description: "Set a WhatsApp line's custom profile picture",
  examples: [
    '# The line shows its own name first, then the picture:',
    `$ ${CLI_NAME} project platform whatsapp line profile picture set <resource-id> logo.png`,
    '# A line that shows the agent profile or nothing gets its own name first:',
    `$ ${CLI_NAME} project platform whatsapp line profile set <resource-id> --name "Acme Support"`
  ].join('\n'),
  name: 'set'
})

// The picture's view and remove, and the profile's view and set, are
// generated from the API contract and join these groups.
const pictureCommand = defineWithTypes<WhatsappParams>()({
  description: "View, set and remove a WhatsApp line's custom profile picture",
  name: 'picture',
  subCommands: {
    set: tested(
      skip('needs a dedicated WhatsApp line, and set asks before it runs'),
      beta(
        lazyWithTypes<LineProfilePictureSetParams>()(
          async () => (await import('./run.ts')).runLineProfilePictureSet,
          pictureSetDefinition
        )
      )
    )
  }
})

const profileCommand = defineWithTypes<WhatsappParams>()({
  description: 'View and set what a dedicated WhatsApp line shows people',
  name: 'profile',
  subCommands: {
    picture: pictureCommand
  }
})

const lineCommand = defineWithTypes<WhatsappParams>()({
  description: 'Manage one dedicated WhatsApp line',
  name: 'line',
  subCommands: {
    profile: profileCommand
  }
})

// The project's WhatsApp view, purchase, release and shared-line
// assignments are generated from the API contract and join this group.
export const whatsappCommand = defineWithTypes<WhatsappParams>()({
  description: 'Inspect and manage project WhatsApp',
  name: 'whatsapp',
  subCommands: {
    line: lineCommand
  }
})
