import { Prisma, type RewardBeneficiary, type RewardCampaign } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/audit-log"
import { getCashbackTransferProvider } from "@/lib/cashback/transfer-provider"

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function digitsOnly(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "")
}

/** Campaign window and merchant scope check for one payment. */
export function campaignAppliesTo(
  campaign: Pick<RewardCampaign, "allMerchants" | "merchantIds" | "startsAt" | "endsAt" | "checkedAt">,
  payment: { merchantId: string; timestamp: Date }
): boolean {
  const at = payment.timestamp.getTime()
  // Nothing before the approval counts — a campaign is never retroactive,
  // including payments made while it was stopped and settled after a restart.
  if (!campaign.checkedAt || at < campaign.checkedAt.getTime()) return false
  if (campaign.startsAt && at < campaign.startsAt.getTime()) return false
  if (campaign.endsAt && at > campaign.endsAt.getTime()) return false
  return campaign.allMerchants || campaign.merchantIds.includes(payment.merchantId)
}

export function calculateReward(amount: number, percent: number, cap: number | null): number {
  if (!(percent > 0) || !(amount > 0)) return 0
  const raw = round2((amount * percent) / 100)
  return cap != null && cap > 0 ? Math.min(raw, cap) : raw
}

/**
 * Finds the team member who initiated the payment. Matches on the stored
 * initiator id only (team member id, or the `sales-<phone>` id older sales
 * sessions used) — never on name, since this decides who gets paid.
 */
async function findInitiatingTeamMember(merchantId: string, initiatedById: string | undefined) {
  if (!initiatedById) return null
  const members = await prisma.merchantTeamMember.findMany({
    where: { merchantId },
    select: { id: true, name: true, phone: true, accountNumber: true },
  })
  const byId = members.find((m) => m.id === initiatedById)
  if (byId) return byId
  if (initiatedById.startsWith("sales-")) {
    const phone = digitsOnly(initiatedById.slice("sales-".length))
    if (phone) return members.find((m) => m.phone && digitsOnly(m.phone) === phone) ?? null
  }
  return null
}

async function getFundingAccount(): Promise<string | null> {
  const config = await prisma.systemConfig.findFirst({ select: { rewardFundingAccount: true } })
  return config?.rewardFundingAccount?.trim() || null
}

/**
 * Called after a payment settles. Picks the earliest-approved active campaign
 * covering the payment (campaigns do not stack) and pays each beneficiary.
 * Never throws into the settlement path.
 */
export async function processRewardsForSettlement(paymentTransactionId: string) {
  const tx = await prisma.transaction.findUnique({
    where: { id: paymentTransactionId },
    select: {
      id: true,
      merchantId: true,
      amount: true,
      status: true,
      paymentMethod: true,
      timestamp: true,
      transactionReference: true,
      userCredentials: true,
      merchant: { select: { name: true, accountNumber: true } },
    },
  })
  if (!tx || tx.status !== "SUCCESS") return
  // Card (MPGS) payments may settle in USD; payouts are ETB transfers, so card
  // payments are left out — the same rule cashback follows.
  if (tx.paymentMethod === "MPGS") return

  const campaigns = await prisma.rewardCampaign.findMany({
    where: { status: "ACTIVE" },
    orderBy: { checkedAt: "asc" },
  })
  const campaign = campaigns.find((c) => campaignAppliesTo(c, tx))
  if (!campaign) return
  if (campaign.minTransactionAmount != null && tx.amount < campaign.minTransactionAmount) return

  const creds = (tx.userCredentials ?? {}) as Record<string, unknown>
  const initiatedById = typeof creds.initiatedById === "string" ? creds.initiatedById : undefined

  const beneficiaries: {
    type: RewardBeneficiary
    percent: number
    teamMemberId: string | null
    name: string | null
    account: string | null
    missingAccountReason: string
  }[] = []

  if (campaign.merchantPercent > 0) {
    beneficiaries.push({
      type: "MERCHANT",
      percent: campaign.merchantPercent,
      teamMemberId: null,
      name: tx.merchant.name,
      account: tx.merchant.accountNumber?.trim() || null,
      missingAccountReason: "Merchant has no account number.",
    })
  }

  if (campaign.salesPercent > 0) {
    const member = await findInitiatingTeamMember(tx.merchantId, initiatedById)
    // Payments without a salesperson (QR scans, payment links, API) earn the merchant share only.
    if (member) {
      beneficiaries.push({
        type: "SALES",
        percent: campaign.salesPercent,
        teamMemberId: member.id,
        name: member.name,
        account: member.accountNumber?.trim() || null,
        missingAccountReason: "Salesperson has no account number.",
      })
    }
  }

  for (const b of beneficiaries) {
    const rewardAmount = calculateReward(tx.amount, b.percent, campaign.maxRewardPerTransaction)
    if (rewardAmount <= 0) continue

    let payoutId: string
    try {
      const payout = await prisma.rewardPayout.create({
        data: {
          campaignId: campaign.id,
          paymentTransactionId: tx.id,
          transactionReference: tx.transactionReference,
          merchantId: tx.merchantId,
          beneficiary: b.type,
          teamMemberId: b.teamMemberId,
          beneficiaryName: b.name,
          creditAccount: b.account,
          paymentAmount: tx.amount,
          percent: b.percent,
          rewardAmount,
          status: b.account ? "PROCESSING" : "SKIPPED",
          failureReason: b.account ? null : b.missingAccountReason,
          processedAt: b.account ? null : new Date(),
        },
      })
      payoutId = payout.id
    } catch (err) {
      // Settlement fired twice for the same payment — the first run owns the payout.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue
      throw err
    }

    if (b.account) await executeRewardTransfer(payoutId)
  }
}

/**
 * Sends one payout to the bank. Used for the first attempt and for retries.
 * The caller must just have set the row to PROCESSING. When the bank doesn't
 * clearly pay or refuse, it stays PROCESSING (see lib/transfer-outcome.ts).
 */
export async function executeRewardTransfer(payoutId: string) {
  const payout = await prisma.rewardPayout.findUnique({ where: { id: payoutId } })
  if (!payout || payout.status !== "PROCESSING") return payout

  const fail = (reason: string) =>
    prisma.rewardPayout.update({
      where: { id: payout.id },
      data: { status: "FAILED", failureReason: reason, processedAt: new Date() },
    })

  const fundingAccount = await getFundingAccount()
  if (!fundingAccount) return fail("Reward funding account is not configured.")
  if (!payout.creditAccount) return fail("Beneficiary has no account number.")

  const result = await getCashbackTransferProvider().executeTransfer({
    merchantId: payout.merchantId,
    paymentTransactionId: payout.paymentTransactionId,
    subsidiaryAccountNumber: fundingAccount,
    customerAccount: payout.creditAccount,
    customerPhone: null,
    cashbackAmount: payout.rewardAmount,
  })

  const updated = result.success
    ? await prisma.rewardPayout.update({
        where: { id: payout.id },
        data: {
          status: "COMPLETED",
          failureReason: null,
          providerRef: result.creditRef ?? result.debitRef ?? null,
          processedAt: new Date(),
        },
      })
    : result.unconfirmed
      ? await prisma.rewardPayout.update({
          where: { id: payout.id },
          data: { failureReason: result.error ?? "The bank did not confirm the transfer." },
        })
      : await fail(result.error ?? "Transfer failed.")

  await writeAuditLog({
    request: new Request("http://localhost/internal/rewards"),
    userId: null,
    action: result.success
      ? "REWARD_PAYOUT_COMPLETED"
      : result.unconfirmed
        ? "REWARD_PAYOUT_UNCONFIRMED"
        : "REWARD_PAYOUT_FAILED",
    entityType: "REWARD_PAYOUT",
    entityId: payout.id,
    newValue: {
      campaignId: payout.campaignId,
      paymentTransactionId: payout.paymentTransactionId,
      beneficiary: payout.beneficiary,
      rewardAmount: payout.rewardAmount,
      ...(result.success ? {} : { failureReason: result.error }),
    },
  })

  return updated
}
