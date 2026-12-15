import type {
  GetTenDlcCampaignOutput,
  ListTenDlcCampaignsOutput,
  ListTenDlcCampaignUseCasesOutput
} from '#sdk-operations'
import type { CliOutput } from '../core/output.ts'
import { detail, inert, inertLine, table } from '../core/presenter.ts'

type RpcCampaign = NonNullable<GetTenDlcCampaignOutput>

export const selectTenDlcCampaign = (campaign: RpcCampaign) => ({
  brandId: campaign.brandId,
  campaignId: campaign.id,
  capabilities: {
    canResubmit: campaign.capabilities.canResubmit,
    editableFields: [...campaign.capabilities.editableFields]
  },
  createdAt: campaign.createdAt,
  currentStep: campaign.currentStep,
  description: campaign.description,
  etag: campaign.etag,
  failureReasons: campaign.failureReasons.map((reason) => ({
    message: reason.message
  })),
  hasUnsubmittedChanges: campaign.hasUnsubmittedChanges,
  helpKeywords: campaign.helpKeywords,
  helpMessage: campaign.helpMessage,
  optInKeywords: campaign.optInKeywords,
  optInMessage: campaign.optInMessage,
  optOutKeywords: campaign.optOutKeywords,
  optOutMessage: campaign.optOutMessage,
  privacyPolicyUrl: campaign.privacyPolicyUrl,
  reviewRevision: campaign.reviewRevision,
  revision: campaign.revision,
  statusMessage: campaign.statusMessage,
  submittedRevision: campaign.submittedRevision,
  termsAndConditionsUrl: campaign.termsAndConditionsUrl,
  ...(campaign.embeddedLinkSample === undefined
    ? {}
    : { embeddedLinkSample: campaign.embeddedLinkSample }),
  embeddedLinks: campaign.embeddedLinks,
  embeddedPhoneNumbers: campaign.embeddedPhoneNumbers,
  messageFlow: campaign.messageFlow,
  name: campaign.name,
  ...(campaign.readyAt === undefined ? {} : { readyAt: campaign.readyAt }),
  sampleMessages: [...campaign.sampleMessages],
  status: campaign.status,
  ...(campaign.statusReason === undefined
    ? {}
    : {
        statusReason: {
          code: campaign.statusReason.code,
          message: campaign.statusReason.message
        }
      }),
  ...(campaign.submittedAt === undefined
    ? {}
    : { submittedAt: campaign.submittedAt }),
  subscriberHelp: campaign.subscriberHelp,
  subscriberOptIn: campaign.subscriberOptIn,
  subscriberOptOut: campaign.subscriberOptOut,
  termsAndConditionsAccepted: campaign.termsAndConditionsAccepted,
  updatedAt: campaign.updatedAt,
  useCases: [...campaign.useCases]
})

export type TenDlcCampaignView = ReturnType<typeof selectTenDlcCampaign>

export const selectTenDlcCampaignUseCase = (
  useCase: NonNullable<ListTenDlcCampaignUseCasesOutput>['items'][number]
) => ({
  code: useCase.code,
  description: useCase.description,
  displayName: useCase.displayName
})

export type TenDlcCampaignUseCaseView = ReturnType<
  typeof selectTenDlcCampaignUseCase
>

const LINE_BREAK_PATTERN = /\r?\n/u

const displayCode = (value: string): string => value.replaceAll('_', ' ')

export const tenDlcCampaignTable = (
  output: CliOutput,
  campaigns: TenDlcCampaignView[]
): string[] =>
  table(
    output,
    ['NAME', 'CAMPAIGN ID', 'BRAND ID', 'USE CASES', 'STATUS', 'UPDATED'],
    campaigns.map((campaign) => [
      inertLine(campaign.name),
      { style: 'cyan', text: campaign.campaignId },
      campaign.brandId,
      campaign.useCases.map(displayCode).join(', '),
      displayCode(campaign.status),
      { style: 'dim', text: campaign.updatedAt }
    ])
  )

export const tenDlcCampaignDetails = (
  output: CliOutput,
  campaign: TenDlcCampaignView,
  heading = '10DLC campaign'
): string[] => {
  const lines = detail(output, heading, [
    { label: 'Name', value: campaign.name },
    { label: 'Campaign ID', value: campaign.campaignId },
    { label: 'Brand ID', value: campaign.brandId },
    { label: 'ETag', value: campaign.etag },
    { label: 'Status details', value: campaign.statusMessage },
    { label: 'Unsubmitted changes', value: campaign.hasUnsubmittedChanges },
    { label: 'Can resubmit', value: campaign.capabilities.canResubmit },
    {
      label: 'Editable fields',
      value: campaign.capabilities.editableFields.join(', ')
    },
    { label: 'Current step', value: campaign.currentStep },
    {
      label: 'Review feedback',
      value: campaign.failureReasons.map((reason) => reason.message).join('; ')
    },
    { label: 'Privacy policy', value: campaign.privacyPolicyUrl },
    { label: 'Terms and conditions', value: campaign.termsAndConditionsUrl },
    { label: 'Status', value: displayCode(campaign.status) },
    {
      label: 'Use cases',
      value: campaign.useCases.map(displayCode).join(', ')
    },
    { label: 'Description', value: campaign.description },
    { label: 'Message flow', value: campaign.messageFlow },
    { label: 'Embedded links', value: campaign.embeddedLinks },
    { label: 'Embedded link sample', value: campaign.embeddedLinkSample },
    { label: 'Embedded phone numbers', value: campaign.embeddedPhoneNumbers },
    { label: 'Subscriber opt-in attested', value: campaign.subscriberOptIn },
    { label: 'Subscriber opt-out attested', value: campaign.subscriberOptOut },
    { label: 'Subscriber HELP attested', value: campaign.subscriberHelp },
    {
      label: 'Terms accepted',
      value: campaign.termsAndConditionsAccepted
    },
    { label: 'Created', value: campaign.createdAt },
    { label: 'Updated', value: campaign.updatedAt },
    { label: 'Submitted', value: campaign.submittedAt },
    { label: 'Ready', value: campaign.readyAt }
  ])
  lines.push('', output.style('bold', 'Representative messages'))
  for (const [index, sample] of campaign.sampleMessages.entries()) {
    const number = `${(index + 1).toString()}. `
    lines.push(
      ...sample
        .split(LINE_BREAK_PATTERN)
        .map((line, row) =>
          inert(`${row === 0 ? number : ' '.repeat(number.length)}${line}`)
        )
    )
  }
  return lines
}

export const tenDlcCampaignUseCaseTable = (
  output: CliOutput,
  useCases: TenDlcCampaignUseCaseView[],
  minimumUseCases: number,
  maximumUseCases: number
): string[] => [
  output.style(
    'dim',
    `Select ${minimumUseCases.toString()}–${maximumUseCases.toString()} distinct use cases when registering a campaign.`
  ),
  '',
  ...table(
    output,
    ['CODE', 'NAME', 'DESCRIPTION'],
    useCases.map((useCase) => [
      { style: 'cyan', text: useCase.code },
      useCase.displayName,
      inertLine(useCase.description)
    ])
  )
]

export const selectTenDlcCampaignList = (
  output: NonNullable<ListTenDlcCampaignsOutput>
): TenDlcCampaignView[] => output.items.map(selectTenDlcCampaign)
