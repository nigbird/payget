import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { executeRewardTransfer } from "@/lib/rewards/processor"
import { STATEMENT_CHECK_REQUIRED_ERROR, needsStatementCheck } from "@/lib/transfer-outcome"

/**
 * Retries a FAILED or SKIPPED payout. The credit account is re-read from the
 * merchant / salesperson first, so adding a missing account and retrying works.
 *
 * An unconfirmed payout may already have been paid, so it is only sent again
 * with `statementChecked: true` — the user's confirmation that the bank
 * statement doesn't show it.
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

    const unconfirmed = needsStatementCheck(payout)
    if (!unconfirmed && payout.status !== "FAILED" && payout.status !== "SKIPPED") {
      return NextResponse.json({ error: "Only failed, skipped or unconfirmed payouts can be retried." }, { status: 409 })
    }
    const body = await request.json().catch(() => null)
    const statementChecked = body?.statementChecked === true
    if (unconfirmed && !statementChecked) {
      return NextResponse.json({ error: STATEMENT_CHECK_REQUIRED_ERROR, needsCheck: true }, { status: 409 })
    }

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
      where: { id: payoutId, status: payout.status, updatedAt: payout.updatedAt },
      data: { status: "PROCESSING", creditAccount, failureReason: null, processedAt: null },
    })
    if (count === 0) {
      return NextResponse.json({ error: "This payout just changed. Refresh and try again." }, { status: 409 })
    }

    await writeAuditLog({
      request,
      userId: user.id,
      action: "REWARD_PAYOUT_RETRY",
      entityType: "REWARD_PAYOUT",
      entityId: payoutId,
      oldValue: { status: payout.status, failureReason: payout.failureReason },
      newValue: { unconfirmed, statementChecked },
    })

    const result = await executeRewardTransfer(payoutId)
    return NextResponse.json({ status: result?.status, failureReason: result?.failureReason ?? null })
  } catch (e) {
    console.error("Failed to retry reward payout:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
