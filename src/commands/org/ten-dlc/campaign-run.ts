import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { presentList } from '../../../core/presenter.ts'
import { invalidInput, validateFilePath } from '../../../core/validation.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import {
  selectTenDlcCampaign,
  selectTenDlcCampaignList,
  selectTenDlcCampaignUseCase,
  tenDlcCampaignDetails,
  tenDlcCampaignTable,
  tenDlcCampaignUseCaseTable
} from '../../../organization/ten-dlc-campaign-presenter.ts'
import {
  MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
  MAXIMUM_TEN_DLC_CAMPAIGN_USE_CASES,
  MINIMUM_TEN_DLC_CAMPAIGN_USE_CASES,
  parseTenDlcCampaign,
  parseTenDlcCampaignPatch,
  parseTenDlcCampaignResubmit,
  TEN_DLC_CAMPAIGN_USE_CASES,
  type TenDlcCampaignInput,
  type TenDlcCampaignResubmission,
  type TenDlcCampaignUpdateInput,
  tenDlcCampaignInputDigest,
  validateTenDlcCampaignEtag,
  validateTenDlcCampaignIdempotencyKey,
  validateTenDlcCampaignPagination,
  validateTenDlcCampaignUpdate
} from '../../../organization/ten-dlc-campaign-validation.ts'
import {
  campaignCreateFeeConsequence,
  campaignResubmitFeeConsequence
} from '../../../organization/ten-dlc-fee-presenter.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type { PhotonCommandParams } from '../../types.ts'
import type {
  TenDlcCampaignCreateParams,
  TenDlcCampaignEditParams,
  TenDlcCampaignListParams,
  TenDlcCampaignResubmitParams,
  TenDlcCampaignViewParams
} from './definition.ts'

const MINIMUM_REPRESENTATIVE_MESSAGES = 2
const MAXIMUM_REPRESENTATIVE_MESSAGES = 5

const requiredOperationKey = (value: string | undefined): string => {
  if (value === undefined) {
    throw new Error('A campaign operation requires an idempotency key.')
  }
  return value
}

const suppliedCampaignKey = (value: string | undefined): string | undefined =>
  value === undefined ? undefined : validateTenDlcCampaignIdempotencyKey(value)

// Registering and resubmitting charge the registration fee, so the question
// names the fees, which it reads only when it's going to ask, as otp send
// reads the phone it texts. Where Photon can't ask, the refusal says them.
const feesForQuestion = async (
  photon: PhotonCommandServices,
  organizationId: string,
  yes: boolean | undefined
) =>
  yes === true
    ? undefined
    : await photon.tenDlc.getTenDlcCampaignFees(organizationId)

const requiredCampaignEtag = (value: string | undefined): string => {
  if (value === undefined) {
    throw invalidInput(
      "Pass the campaign's etag with --etag. Run campaign view to read it."
    )
  }
  return validateTenDlcCampaignEtag(value)
}

const campaignInputFile = (
  value: string | undefined,
  label: string
): string | undefined =>
  value === undefined ? undefined : validateFilePath(value, label)

const requireAttestation = async (
  photon: PhotonCommandServices,
  message: string
): Promise<true> => {
  if (!(await photon.input.confirm(message))) {
    throw invalidInput('All campaign compliance attestations must be accepted.')
  }
  return true
}

const parseWizardUseCases = (
  value: string,
  availableUseCases: readonly TenDlcCampaignInput['useCases'][number][]
): TenDlcCampaignInput['useCases'] => {
  const requestedUseCases = value
    .split(',')
    .map((useCase) => useCase.trim().toUpperCase())
  if (
    requestedUseCases.length < MINIMUM_TEN_DLC_CAMPAIGN_USE_CASES ||
    requestedUseCases.length > MAXIMUM_TEN_DLC_CAMPAIGN_USE_CASES
  ) {
    throw invalidInput(
      `Select ${MINIMUM_TEN_DLC_CAMPAIGN_USE_CASES.toString()}–${MAXIMUM_TEN_DLC_CAMPAIGN_USE_CASES.toString()} campaign use cases.`
    )
  }
  const selectedUseCases: TenDlcCampaignInput['useCases'] = []
  for (const requestedUseCase of requestedUseCases) {
    const selected = availableUseCases.find(
      (useCase) => useCase === requestedUseCase
    )
    if (selected === undefined) {
      throw invalidInput(
        `Use cases must be selected from: ${availableUseCases.join(', ')}.`
      )
    }
    selectedUseCases.push(selected)
  }
  if (new Set(selectedUseCases).size !== selectedUseCases.length) {
    throw invalidInput('Campaign use cases must be unique.')
  }
  return selectedUseCases.sort()
}

const promptWizardUseCases = async (
  photon: PhotonCommandServices
): Promise<TenDlcCampaignInput['useCases']> => {
  photon.output.progress(
    `Available use cases: ${TEN_DLC_CAMPAIGN_USE_CASES.join(', ')}`
  )
  return parseWizardUseCases(
    await photon.input.prompt('1–5 campaign use cases (comma-separated)'),
    TEN_DLC_CAMPAIGN_USE_CASES
  )
}

const promptRepresentativeMessage = async (
  photon: PhotonCommandServices,
  index: number
): Promise<string> =>
  await photon.input.prompt(
    `Representative message ${index.toString()} of ${MAXIMUM_REPRESENTATIVE_MESSAGES.toString()} (include the sender and realistic content)`
  )

const promptOptionalSampleMessages = async (
  photon: PhotonCommandServices,
  sampleMessages: string[]
): Promise<string[]> => {
  if (sampleMessages.length >= MAXIMUM_REPRESENTATIVE_MESSAGES) {
    return sampleMessages
  }
  if (
    !(await photon.input.confirm(
      `Add another representative message? (${sampleMessages.length.toString()}/${MAXIMUM_REPRESENTATIVE_MESSAGES.toString()} collected)`
    ))
  ) {
    return sampleMessages
  }
  sampleMessages.push(
    await promptRepresentativeMessage(photon, sampleMessages.length + 1)
  )
  return await promptOptionalSampleMessages(photon, sampleMessages)
}

const promptRequiredSampleMessages = async (
  photon: PhotonCommandServices,
  minimumMessages: number,
  sampleMessages: string[] = []
): Promise<string[]> => {
  if (sampleMessages.length >= minimumMessages) {
    return sampleMessages
  }
  sampleMessages.push(
    await promptRepresentativeMessage(photon, sampleMessages.length + 1)
  )
  return await promptRequiredSampleMessages(
    photon,
    minimumMessages,
    sampleMessages
  )
}

const promptSampleMessages = async (
  photon: PhotonCommandServices,
  minimumMessages: number
): Promise<string[]> => {
  photon.output.progress(
    `Enter at least ${minimumMessages.toString()} representative messages: two total, and at least one for every selected use case.`
  )
  const sampleMessages = await promptRequiredSampleMessages(
    photon,
    minimumMessages
  )
  return await promptOptionalSampleMessages(photon, sampleMessages)
}

export const readInteractiveTenDlcCampaign = async (
  photon: PhotonCommandServices
): Promise<TenDlcCampaignInput> => {
  photon.output.progress(
    'Describe the real consent flow and representative messages. Include sender identification and explain HELP and STOP; this guidance does not guarantee carrier approval.'
  )
  const name = await photon.input.prompt(
    'Campaign name (your own label; not submitted to carriers)'
  )
  const description = await photon.input.prompt(
    'Campaign description (sender, audience, and messaging purpose)'
  )
  const messageFlow = await photon.input.prompt(
    'Consent and message flow (opt-in source, brand identification, HELP, and STOP)'
  )
  const privacyPolicyUrl = await photon.input.prompt(
    'Public privacy policy URL (HTTP or HTTPS)'
  )
  const termsAndConditionsUrl = await photon.input.prompt(
    'Public terms and conditions URL (HTTP or HTTPS)'
  )
  const useCases = await promptWizardUseCases(photon)
  const sampleMessages = await promptSampleMessages(
    photon,
    Math.max(MINIMUM_REPRESENTATIVE_MESSAGES, useCases.length)
  )
  const embeddedLinks = await photon.input.confirm(
    'Will campaign messages contain embedded links?'
  )
  const embeddedLinkSample = embeddedLinks
    ? await photon.input.prompt('Representative embedded HTTP(S) URL')
    : undefined
  const embeddedPhoneNumbers = await photon.input.confirm(
    'Will campaign messages contain embedded phone numbers?'
  )
  const subscriberOptIn = await requireAttestation(
    photon,
    'Attest that every subscriber gives appropriate consent before receiving messages?'
  )
  const subscriberOptOut = await requireAttestation(
    photon,
    'Attest that STOP and equivalent opt-out requests are honored?'
  )
  const subscriberHelp = await requireAttestation(
    photon,
    'Attest that HELP requests receive sender and support information?'
  )
  const termsAndConditionsAccepted = await requireAttestation(
    photon,
    'Attest that the applicable messaging terms and compliance requirements are accepted?'
  )
  return parseTenDlcCampaign(
    JSON.stringify({
      description,
      ...(embeddedLinkSample === undefined ? {} : { embeddedLinkSample }),
      embeddedLinks,
      embeddedPhoneNumbers,
      messageFlow,
      name,
      privacyPolicyUrl,
      sampleMessages,
      subscriberHelp,
      subscriberOptIn,
      subscriberOptOut,
      termsAndConditionsAccepted,
      termsAndConditionsUrl,
      useCases
    })
  )
}

const readCampaignCreateInput = async (
  context: Parameters<CommandRunner<TenDlcCampaignCreateParams>>[0]
): Promise<TenDlcCampaignInput> => {
  const { photon } = context.extensions
  if (context.values.campaignFile === undefined && photon.input.interactive) {
    return await readInteractiveTenDlcCampaign(photon)
  }
  const file = campaignInputFile(
    context.values.campaignFile,
    'Campaign file path'
  )
  return parseTenDlcCampaign(
    await photon.input.readText(file, {
      fileDescription: '10DLC campaign file',
      label: '10DLC campaign input',
      maximumBytes: MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
      option: '--campaign-file'
    })
  )
}

const readCampaignResubmitInput = async (
  context: Parameters<CommandRunner<TenDlcCampaignResubmitParams>>[0]
): Promise<TenDlcCampaignResubmission> => {
  const { photon } = context.extensions
  const file = campaignInputFile(
    context.values.resubmitFile,
    'Resubmission file path'
  )
  if (file === undefined) {
    return {}
  }
  return parseTenDlcCampaignResubmit(
    await photon.input.readText(file, {
      fileDescription: '10DLC campaign resubmission file',
      label: '10DLC campaign resubmission input',
      maximumBytes: MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
      option: '--resubmit-file'
    })
  )
}

export const runCampaignList: CommandRunner<TenDlcCampaignListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const options = validateTenDlcCampaignPagination({
    ...(context.values.brandId === undefined
      ? {}
      : { brandId: context.values.brandId }),
    limit: context.values.limit,
    ...(context.values.pageToken === undefined
      ? {}
      : { pageToken: context.values.pageToken }),
    ...(context.values.status === undefined
      ? {}
      : { status: context.values.status }),
    ...(context.values.useCase === undefined
      ? {}
      : { useCases: context.values.useCase })
  })
  const organizationId = await resolveOrganizationId(photon)
  const result = await photon.tenDlc.listTenDlcCampaigns(
    organizationId,
    options
  )
  const campaigns = selectTenDlcCampaignList(result)
  presentList(photon.output, {
    document: { campaigns },
    emptyMessage: 'No 10DLC campaigns found.',
    items: campaigns,
    lines: tenDlcCampaignTable(photon.output, campaigns),
    page: {
      command: context,
      scope: { org: organizationId },
      token: result.nextPageToken
    }
  })
}

export const runCampaignView: CommandRunner<TenDlcCampaignViewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const campaign = selectTenDlcCampaign(
    await photon.tenDlc.getTenDlcCampaign(
      await resolveOrganizationId(photon),
      context.values['campaign-id']
    )
  )
  photon.output.success(
    { campaign },
    tenDlcCampaignDetails(photon.output, campaign)
  )
}

export const runCampaignCreate: CommandRunner<
  TenDlcCampaignCreateParams
> = async (context) => {
  const { photon } = context.extensions
  const brandId = context.values['brand-id']
  const organizationId = await resolveOrganizationId(photon)
  photon.input.requireSource(context.values.campaignFile, '--campaign-file')
  const fees = await feesForQuestion(photon, organizationId, context.values.yes)
  const confirmed = await confirmRiskyAction(context, {
    action: `register a 10DLC campaign for ${brandId}`,
    ...(fees === undefined
      ? {}
      : {
          consequence: `The selected use cases are immutable after submission. ${campaignCreateFeeConsequence(fees)}`
        }),
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const campaignInput = await readCampaignCreateInput(context)
  const execution = await photon.output.withLoading(
    'Registering the 10DLC campaign and waiting for billing confirmation…',
    async () =>
      await photon.operations.execute(
        {
          brandId,
          input: campaignInput,
          inputDigest: tenDlcCampaignInputDigest(campaignInput),
          kind: 'ten-dlc-campaign.create',
          organizationId
        },
        suppliedCampaignKey(context.values.idempotencyKey),
        async ({ idempotencyKey }) => {
          const result = await photon.tenDlc.createTenDlcCampaign(
            organizationId,
            brandId,
            campaignInput,
            requiredOperationKey(idempotencyKey)
          )
          return { campaign: selectTenDlcCampaign(result) }
        }
      ),
    { nonInteractive: 'silent' }
  )
  photon.output.success(execution.result, [
    photon.output.style('green', 'Registered the 10DLC campaign.'),
    ...tenDlcCampaignDetails(photon.output, execution.result.campaign)
  ])
}

export const runCampaignEdit: CommandRunner<TenDlcCampaignEditParams> = async (
  context
) => {
  const { photon } = context.extensions
  const campaignId = context.values['campaign-id']
  const etag = requiredCampaignEtag(context.values.etag)
  const update: TenDlcCampaignUpdateInput =
    context.values.updateFile === undefined
      ? validateTenDlcCampaignUpdate({
          etag,
          ...(context.values.name === undefined
            ? {}
            : { name: context.values.name }),
          ...(context.values.sampleMessage === undefined
            ? {}
            : { sampleMessages: context.values.sampleMessage })
        })
      : {
          ...parseTenDlcCampaignPatch(
            await photon.input.readText(
              validateFilePath(
                context.values.updateFile,
                'Campaign update file'
              ),
              {
                fileDescription: 'Campaign update JSON',
                label: 'Campaign update',
                maximumBytes: MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
                option: '--update-file'
              }
            )
          ),
          etag
        }
  const organizationId = await resolveOrganizationId(photon)
  const updatesRepresentativeMessages = update.sampleMessages !== undefined
  const confirmed = await confirmRiskyAction(context, {
    action: `update 10DLC campaign ${campaignId}`,
    ...(updatesRepresentativeMessages
      ? { consequence: 'The new sample messages go to the registry.' }
      : {}),
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const execution = await photon.output.withLoading(
    updatesRepresentativeMessages
      ? 'Submitting the representative-message update…'
      : 'Updating the 10DLC campaign…',
    async () =>
      await photon.operations.execute(
        {
          campaignId,
          input: update,
          inputDigest: tenDlcCampaignInputDigest(update),
          kind: 'ten-dlc-campaign.update',
          organizationId
        },
        suppliedCampaignKey(context.values.idempotencyKey),
        async ({ idempotencyKey }) => {
          const result = await photon.tenDlc.updateTenDlcCampaign(
            organizationId,
            campaignId,
            update,
            requiredOperationKey(idempotencyKey)
          )
          return { campaign: selectTenDlcCampaign(result) }
        }
      ),
    { nonInteractive: 'silent' }
  )
  const summary = updatesRepresentativeMessages
    ? 'Updated the 10DLC campaign. Inspect its status and capabilities before resubmitting.'
    : 'Updated the 10DLC campaign.'
  photon.output.success(execution.result, [
    photon.output.style('green', summary),
    ...tenDlcCampaignDetails(photon.output, execution.result.campaign)
  ])
}

export const runCampaignResubmit: CommandRunner<
  TenDlcCampaignResubmitParams
> = async (context) => {
  const { photon } = context.extensions
  const campaignId = context.values['campaign-id']
  const etag = requiredCampaignEtag(context.values.etag)
  const organizationId = await resolveOrganizationId(photon)
  const fees = await feesForQuestion(photon, organizationId, context.values.yes)
  const confirmed = await confirmRiskyAction(context, {
    action: `resubmit 10DLC campaign ${campaignId}`,
    ...(fees === undefined
      ? {}
      : { consequence: campaignResubmitFeeConsequence(fees) }),
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const resubmission = {
    ...(await readCampaignResubmitInput(context)),
    etag
  }
  const execution = await photon.output.withLoading(
    'Submitting the 10DLC campaign resubmission and waiting for confirmation…',
    async () =>
      await photon.operations.execute(
        {
          campaignId,
          input: resubmission,
          inputDigest: tenDlcCampaignInputDigest(resubmission),
          kind: 'ten-dlc-campaign.resubmit',
          organizationId
        },
        suppliedCampaignKey(context.values.idempotencyKey),
        async ({ idempotencyKey }) => {
          const result = await photon.tenDlc.resubmitTenDlcCampaign(
            organizationId,
            campaignId,
            resubmission,
            requiredOperationKey(idempotencyKey)
          )
          return { campaign: selectTenDlcCampaign(result) }
        }
      ),
    { nonInteractive: 'silent' }
  )
  photon.output.success(execution.result, [
    photon.output.style('green', 'Submitted the 10DLC campaign resubmission.'),
    ...tenDlcCampaignDetails(photon.output, execution.result.campaign)
  ])
}

export const runCampaignUseCaseList: CommandRunner<
  PhotonCommandParams
> = async (context) => {
  const { photon } = context.extensions
  const result = await photon.tenDlc.listTenDlcCampaignUseCases(
    await resolveOrganizationId(photon)
  )
  const useCases = result.items.map(selectTenDlcCampaignUseCase)
  presentList(photon.output, {
    document: {
      maximumUseCases: result.maximumUseCases,
      minimumUseCases: result.minimumUseCases,
      useCases
    },
    emptyMessage: 'No 10DLC campaign use cases found.',
    items: useCases,
    lines:
      useCases.length === 0
        ? []
        : tenDlcCampaignUseCaseTable(
            photon.output,
            useCases,
            result.minimumUseCases,
            result.maximumUseCases
          )
  })
}
