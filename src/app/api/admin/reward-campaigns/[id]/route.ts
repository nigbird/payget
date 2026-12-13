import { NextResponse } from "next/server"
import type { RewardCampaignStatus } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasAnyPermission, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { campaignUserInclude, parseCampaignInput, toCampaignDto } from "@/lib/rewards/campaigns"

type Action = "update" | "restart" | "approve" | "reject" | "stop"

/** Statuses each action may start from. Updates are atomic on this, so two admins can't race. */
const FROM: Record<Action, RewardCampaignStatus[]> = {
  update: ["PENDING_APPROVAL", "REJECTED", "STOPPED"],
  restart: ["REJECTED", "STOPPED"],
  approve: ["PENDING_APPROVAL"],
  reject: ["PENDING_APPROVAL"],
  stop: ["ACTIVE", "PENDING_APPROVAL"],
}

const AUDIT_ACTION: Record<Action, string> = {
  update: "REWARD_CAMPAIGN_UPDATE",
  restart: "REWARD_CAMPAIGN_RESTART_REQUEST",
  approve: "REWARD_CAMPAIGN_APPROVE",
  reject: "REWARD_CAMPAIGN_REJECT",
  stop: "REWARD_CAMPAIGN_STOP",
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  try {
    const { id } = await params
    const body = await request.json().catch(() => ({}))
    const action = body?.action as Action
    if (!(action in FROM)) return NextResponse.json({ error: "Invalid action" }, { status: 400 })

    const allowed =
      action === "approve" || action === "reject"
        ? userHasPermission(user, "reward.campaign.approve")
        : action === "stop"
          ? userHasAnyPermission(user, ["reward.campaign.manage", "reward.campaign.approve"])
          : userHasPermission(user, "reward.campaign.manage")
    if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

    const campaign = await prisma.rewardCampaign.findUnique({ where: { id } })
    if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 })
    if (!FROM[action].includes(campaign.status)) {
      return NextResponse.json({ error: "This action is not available for the campaign's current status." }, { status: 409 })
    }

    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : ""
    let data: Parameters<typeof prisma.rewardCampaign.updateMany>[0]["data"]

    switch (action) {
      case "update": {
        const { input, errors } = await parseCampaignInput(body)
        if (!input) return NextResponse.json({ error: "Validation failed", errors }, { status: 400 })
        // Any change goes back to a checker, and the editor becomes its maker.
        data = { ...input, status: "PENDING_APPROVAL", makerId: user.id, checkerId: null, checkedAt: null, rejectionReason: null }
        break
      }
      case "restart":
        data = { status: "PENDING_APPROVAL", makerId: user.id, checkerId: null, checkedAt: null, rejectionReason: null }
        break
      case "approve": {
        if (campaign.makerId === user.id) {
          return NextResponse.json({ error: "You cannot approve a campaign you submitted." }, { status: 400 })
        }
        const config = await prisma.systemConfig.findFirst({ select: { rewardFundingAccount: true } })
        if (!config?.rewardFundingAccount?.trim()) {
          return NextResponse.json({ error: "Set the reward funding account before approving a campaign." }, { status: 400 })
        }
        if (campaign.endsAt && campaign.endsAt.getTime() < Date.now()) {
          return NextResponse.json({ error: "The campaign's end date has passed. Ask the maker to update it." }, { status: 400 })
        }
        data = { status: "ACTIVE", checkerId: user.id, checkedAt: new Date(), stoppedAt: null, stopReason: null }
        break
      }
      case "reject":
        if (campaign.makerId === user.id) {
          return NextResponse.json({ error: "You cannot review a campaign you submitted." }, { status: 400 })
        }
        if (!reason) return NextResponse.json({ error: "A reason is required." }, { status: 400 })
        data = { status: "REJECTED", checkerId: user.id, checkedAt: new Date(), rejectionReason: reason }
        break
      case "stop":
        if (!reason) return NextResponse.json({ error: "A reason is required." }, { status: 400 })
        data = { status: "STOPPED", stoppedAt: new Date(), stopReason: reason }
        break
    }

    const { count } = await prisma.rewardCampaign.updateMany({
      where: { id, status: { in: FROM[action] } },
      data,
    })
    if (count === 0) {
      return NextResponse.json({ error: "The campaign changed in the meantime. Refresh and try again." }, { status: 409 })
    }

    const updated = await prisma.rewardCampaign.findUniqueOrThrow({ where: { id }, include: campaignUserInclude })

    await writeAuditLog({
      request,
      userId: user.id,
      action: AUDIT_ACTION[action],
      entityType: "REWARD_CAMPAIGN",
      entityId: id,
      oldValue: { status: campaign.status },
      newValue: action === "update" ? { ...data, status: "PENDING_APPROVAL" } : { status: updated.status, ...(reason ? { reason } : {}) },
    })

    return NextResponse.json({ campaign: toCampaignDto(updated) })
  } catch (e) {
    console.error("Failed to update reward campaign:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
