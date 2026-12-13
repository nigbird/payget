import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { validateSubsidiaryAccountNumberField } from "@/lib/account-number"

/**
 * The bank account every reward payout is debited from. Changing it is
 * maker/checker: a CONFIGURATION_MANAGE holder requests the new account, and a
 * different user with reward.campaign.approve approves or rejects it. Payouts
 * keep using the current account until then.
 */

/** Maker: request a new funding account. */
export async function PUT(request: Request) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "CONFIGURATION_MANAGE")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const errors: Record<string, string> = {}
    const account = validateSubsidiaryAccountNumberField(body.fundingAccount, errors, {
      required: true,
      fieldKey: "fundingAccount",
    })
    if (!account) {
      return NextResponse.json({ error: errors.fundingAccount ?? "Invalid account", errors }, { status: 400 })
    }

    const existing = await prisma.systemConfig.findFirst({
      select: { id: true, rewardFundingAccount: true, rewardFundingAccountPending: true },
    })
    if (existing?.rewardFundingAccountPending) {
      return NextResponse.json({ error: "A funding account change is already waiting for approval." }, { status: 409 })
    }
    if (existing?.rewardFundingAccount === account) {
      return NextResponse.json({ error: "This is already the funding account." }, { status: 400 })
    }

    const pending = { rewardFundingAccountPending: account, rewardFundingAccountRequestedBy: user.id, rewardFundingAccountRequestedAt: new Date() }
    if (existing) {
      await prisma.systemConfig.update({ where: { id: existing.id }, data: pending })
    } else {
      await prisma.systemConfig.create({ data: { allowedFileTypes: [], ...pending } })
    }

    await writeAuditLog({
      request,
      userId: user.id,
      action: "REWARD_FUNDING_ACCOUNT_CHANGE_REQUEST",
      entityType: "SYSTEM_CONFIG",
      entityId: existing?.id ?? "1",
      oldValue: { rewardFundingAccount: existing?.rewardFundingAccount ?? null },
      newValue: { requestedAccount: account },
    })

    return NextResponse.json({ pendingAccount: account })
  } catch (e) {
    console.error("Failed to request reward funding account change:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

/** Checker: approve or reject the waiting change. */
export async function POST(request: Request) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "reward.campaign.approve")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const action = body?.action
    if (action !== "approve" && action !== "reject") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 })
    }

    const config = await prisma.systemConfig.findFirst({
      select: {
        id: true,
        rewardFundingAccount: true,
        rewardFundingAccountPending: true,
        rewardFundingAccountRequestedBy: true,
      },
    })
    const pendingAccount = config?.rewardFundingAccountPending
    if (!config || !pendingAccount) {
      return NextResponse.json({ error: "No funding account change is waiting for approval." }, { status: 404 })
    }
    if (config.rewardFundingAccountRequestedBy === user.id) {
      return NextResponse.json({ error: "You cannot review a change you requested." }, { status: 400 })
    }

    const clearPending = {
      rewardFundingAccountPending: null,
      rewardFundingAccountRequestedBy: null,
      rewardFundingAccountRequestedAt: null,
    }
    // Conditional on the same pending value, so two checkers can't both act on it.
    const { count } = await prisma.systemConfig.updateMany({
      where: { id: config.id, rewardFundingAccountPending: pendingAccount },
      data: action === "approve" ? { rewardFundingAccount: pendingAccount, ...clearPending } : clearPending,
    })
    if (count === 0) {
      return NextResponse.json({ error: "The request changed in the meantime. Refresh and try again." }, { status: 409 })
    }

    await writeAuditLog({
      request,
      userId: user.id,
      action: action === "approve" ? "REWARD_FUNDING_ACCOUNT_CHANGE_APPROVE" : "REWARD_FUNDING_ACCOUNT_CHANGE_REJECT",
      entityType: "SYSTEM_CONFIG",
      entityId: config.id,
      oldValue: { rewardFundingAccount: config.rewardFundingAccount },
      newValue: { requestedAccount: pendingAccount, requestedBy: config.rewardFundingAccountRequestedBy },
    })

    return NextResponse.json({
      fundingAccount: action === "approve" ? pendingAccount : config.rewardFundingAccount,
    })
  } catch (e) {
    console.error("Failed to review reward funding account change:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
