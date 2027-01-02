import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { needsStatementCheck } from "@/lib/transfer-outcome"

/**
 * Closes an unconfirmed payout that the bank statement shows was sent. The FT
 * from the statement is the evidence; the bank is not called.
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
    const body = await request.json().catch(() => null)
    const ftNumber = typeof body?.ftNumber === "string" ? body.ftNumber.trim() : ""
    if (!ftNumber || ftNumber.length > 100) {
      return NextResponse.json({ error: "Enter the FT number from the bank statement." }, { status: 400 })
    }

    const payout = await prisma.rewardPayout.findUnique({ where: { id: payoutId } })
    if (!payout) return NextResponse.json({ error: "Payout not found" }, { status: 404 })
    if (!needsStatementCheck(payout)) {
      return NextResponse.json({ error: "Only unconfirmed payouts can be marked as paid." }, { status: 409 })
    }

    // One statement line can't close two payouts.
    const holder = await prisma.rewardPayout.findFirst({
      where: { providerRef: ftNumber, id: { not: payoutId } },
      select: { transactionReference: true },
    })
    if (holder) {
      return NextResponse.json(
        { error: `This FT is already recorded on the payout for ${holder.transactionReference}.` },
        { status: 409 }
      )
    }

    // Only if nobody has retried or closed it since it was read.
    const { count } = await prisma.rewardPayout.updateMany({
      where: { id: payoutId, status: payout.status, updatedAt: payout.updatedAt },
      data: { status: "COMPLETED", providerRef: ftNumber, failureReason: null, processedAt: new Date() },
    })
    if (count === 0) {
      return NextResponse.json({ error: "This payout just changed. Refresh and try again." }, { status: 409 })
    }

    await writeAuditLog({
      request,
      userId: user.id,
      action: "REWARD_PAYOUT_MARK_PAID",
      entityType: "REWARD_PAYOUT",
      entityId: payoutId,
      oldValue: { status: payout.status, failureReason: payout.failureReason },
      newValue: { status: "COMPLETED", ftNumber },
    })

    return NextResponse.json({ status: "COMPLETED" })
  } catch (e) {
    console.error("Failed to mark reward payout paid:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
