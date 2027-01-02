import { NextResponse } from "next/server"
import type { RewardPayoutStatus } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, userHasAnyPermission } from "@/lib/request-auth"
import { maskAccount } from "@/lib/utils"
import { REWARD_VIEW_PERMISSIONS } from "@/lib/rewards/campaigns"
import { needsStatementCheck, unconfirmedTransferWhere } from "@/lib/transfer-outcome"

const STATUSES = new Set<RewardPayoutStatus>(["PROCESSING", "COMPLETED", "FAILED", "SKIPPED"])
const LIMIT = 500

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasAnyPermission(user, REWARD_VIEW_PERMISSIONS)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const { id } = await params
    const statusParam = new URL(request.url).searchParams.get("status")
    const statusWhere =
      statusParam === "UNCONFIRMED"
        ? unconfirmedTransferWhere()
        : STATUSES.has(statusParam as RewardPayoutStatus)
          ? { status: statusParam as RewardPayoutStatus }
          : {}

    const payouts = await prisma.rewardPayout.findMany({
      where: { campaignId: id, ...statusWhere },
      orderBy: { createdAt: "desc" },
      take: LIMIT,
    })

    const merchantIds = [...new Set(payouts.map((p) => p.merchantId))]
    const merchants = await prisma.merchant.findMany({
      where: { id: { in: merchantIds } },
      select: { id: true, name: true },
    })
    const merchantName = new Map(merchants.map((m) => [m.id, m.name]))

    return NextResponse.json({
      limit: LIMIT,
      payouts: payouts.map((p) => ({
        id: p.id,
        createdAt: p.createdAt.toISOString(),
        transactionReference: p.transactionReference,
        merchantName: merchantName.get(p.merchantId) ?? p.merchantId,
        beneficiary: p.beneficiary,
        beneficiaryName: p.beneficiaryName,
        creditAccount: p.creditAccount ? maskAccount(p.creditAccount) : null,
        paymentAmount: p.paymentAmount,
        percent: p.percent,
        rewardAmount: p.rewardAmount,
        status: p.status,
        needsCheck: needsStatementCheck(p),
        failureReason: p.failureReason,
        providerRef: p.providerRef,
      })),
    })
  } catch (e) {
    console.error("Failed to load reward payouts:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
