import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasAnyPermission, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import {
  REWARD_VIEW_PERMISSIONS,
  campaignUserInclude,
  parseCampaignInput,
  toCampaignDto,
} from "@/lib/rewards/campaigns"
import { unconfirmedTransferWhere } from "@/lib/transfer-outcome"

export async function GET(request: Request) {
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasAnyPermission(user, REWARD_VIEW_PERMISSIONS)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const [campaigns, totals, unconfirmed, config] = await Promise.all([
      prisma.rewardCampaign.findMany({ include: campaignUserInclude, orderBy: { createdAt: "desc" } }),
      prisma.rewardPayout.groupBy({
        by: ["campaignId", "status"],
        _sum: { rewardAmount: true },
        _count: { _all: true },
      }),
      prisma.rewardPayout.groupBy({
        by: ["campaignId"],
        where: unconfirmedTransferWhere(),
        _count: { _all: true },
      }),
      prisma.systemConfig.findFirst({
        select: {
          rewardFundingAccount: true,
          rewardFundingAccountPending: true,
          rewardFundingAccountRequestedBy: true,
          rewardFundingAccountRequestedAt: true,
        },
      }),
    ])

    const byCampaign = new Map<string, { paidAmount: number; paidCount: number; failedCount: number }>()
    for (const t of totals) {
      const entry = byCampaign.get(t.campaignId) ?? { paidAmount: 0, paidCount: 0, failedCount: 0 }
      if (t.status === "COMPLETED") {
        entry.paidAmount += t._sum.rewardAmount ?? 0
        entry.paidCount += t._count._all
      } else if (t.status === "FAILED" || t.status === "SKIPPED") {
        entry.failedCount += t._count._all
      }
      byCampaign.set(t.campaignId, entry)
    }

    const unconfirmedByCampaign = new Map(unconfirmed.map((u) => [u.campaignId, u._count._all]))

    let pendingFunding: { account: string; requestedById: string | null; requestedByName: string | null; requestedAt: string | null } | null = null
    if (config?.rewardFundingAccountPending) {
      const requester = config.rewardFundingAccountRequestedBy
        ? await prisma.user.findUnique({ where: { id: config.rewardFundingAccountRequestedBy }, select: { name: true, email: true } })
        : null
      pendingFunding = {
        account: config.rewardFundingAccountPending,
        requestedById: config.rewardFundingAccountRequestedBy,
        requestedByName: requester?.name || requester?.email || null,
        requestedAt: config.rewardFundingAccountRequestedAt?.toISOString() ?? null,
      }
    }

    return NextResponse.json({
      fundingAccount: config?.rewardFundingAccount ?? null,
      pendingFunding,
      campaigns: campaigns.map((c) => ({
        ...toCampaignDto(c, byCampaign.get(c.id)),
        unconfirmedCount: unconfirmedByCampaign.get(c.id) ?? 0,
      })),
    })
  } catch (e) {
    console.error("Failed to load reward campaigns:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

/** Creates a campaign. It waits for a checker's approval before paying anything. */
export async function POST(request: Request) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "reward.campaign.manage")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const { input, errors } = await parseCampaignInput(body)
    if (!input) return NextResponse.json({ error: "Validation failed", errors }, { status: 400 })

    const campaign = await prisma.rewardCampaign.create({
      data: { ...input, status: "PENDING_APPROVAL", makerId: user.id },
      include: campaignUserInclude,
    })

    await writeAuditLog({
      request,
      userId: user.id,
      action: "REWARD_CAMPAIGN_CREATE",
      entityType: "REWARD_CAMPAIGN",
      entityId: campaign.id,
      newValue: input,
    })

    return NextResponse.json({ campaign: toCampaignDto(campaign) }, { status: 201 })
  } catch (e) {
    console.error("Failed to create reward campaign:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
