import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { executeRewardTransfer } from "@/lib/rewards/processor"

/**
 * Retries a FAILED or SKIPPED payout. The credit account is re-read from the
 * merchant / salesperson first, so adding a missing account and retrying works.
 */
export async function POST(request: Request, { params }: { params: Promise<{ payoutId: string }> }) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "reward.campaign.manage")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const { payoutId } = await params
    const payout = await prisma.rewardPayout.findUnique({ where: { id: payoutId } })
    if (!payout) return NextResponse.json({ error: "Payout not found" }, { status: 404 })

    let creditAccount: string | null = null
    if (payout.beneficiary === "MERCHANT") {
      const merchant = await prisma.merchant.findUnique({ where: { id: payout.merchantId }, select: { accountNumber: true } })
      creditAccount = merchant?.accountNumber?.trim() || null
    } else if (payout.teamMemberId) {
      const member = await prisma.merchantTeamMember.findUnique({ where: { id: payout.teamMemberId }, select: { accountNumber: true } })
      creditAccount = member?.accountNumber?.trim() || null
    }
    if (!creditAccount) {
      return NextResponse.json({ error: "The beneficiary still has no account number." }, { status: 400 })
    }

    // Claim the row so two clicks can't send the transfer twice.
    const { count } = await prisma.rewardPayout.updateMany({
      where: { id: payoutId, status: { in: ["FAILED", "SKIPPED"] } },
      data: { status: "PROCESSING", creditAccount, failureReason: null },
    })
    if (count === 0) {
      return NextResponse.json({ error: "Only failed or skipped payouts can be retried." }, { status: 409 })
    }

    await writeAuditLog({
      request,
      userId: user.id,
      action: "REWARD_PAYOUT_RETRY",
      entityType: "REWARD_PAYOUT",
      entityId: payoutId,
      oldValue: { status: payout.status, failureReason: payout.failureReason },
    })

    const result = await executeRewardTransfer(payoutId)
    return NextResponse.json({ status: result?.status, failureReason: result?.failureReason ?? null })
  } catch (e) {
    console.error("Failed to retry reward payout:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
