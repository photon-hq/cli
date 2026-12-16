import type { GetTenDlcCampaignFeesOutput } from '#sdk-operations'
import { formatMoney } from '../core/money.ts'

type TenDlcCampaignFees = NonNullable<GetTenDlcCampaignFeesOutput>
type TenDlcCampaignFee = TenDlcCampaignFees['campaignRegistration']

const feeOf = ({ amountCentsDecimal, currency }: TenDlcCampaignFee): string =>
  formatMoney(amountCentsDecimal, currency)

/** What registering a campaign costs, said before campaign create asks. */
export const campaignCreateFeeConsequence = (
  fees: TenDlcCampaignFees
): string =>
  `Registering it charges a non-refundable ${feeOf(fees.campaignRegistration)} registration fee, and the campaign then costs ${feeOf(fees.campaignMonthly)} a month from carrier approval. Amounts exclude tax.`

/** What resubmitting a campaign costs, said before campaign resubmit asks. */
export const campaignResubmitFeeConsequence = (
  fees: TenDlcCampaignFees
): string =>
  `Resubmitting it charges the non-refundable ${feeOf(fees.campaignRegistration)} registration fee again, and the campaign then costs ${feeOf(fees.campaignMonthly)} a month from carrier approval. Amounts exclude tax.`
