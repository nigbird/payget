import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, canAccessMerchant, isMerchantAccountAdmin } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { writeAuditLog } from "@/lib/audit-log"
import { actorOf, toProgramDto, UpdateProgramSchema, validateReward } from "@/lib/loyalty/service"

const AUDITED_FIELDS = [
  "name",
  "goalType",
  "targetVisits",
  "minAmount",
  "closedWeekdays",
  "rewardType",
  "discountPercent",
  "maxDiscount",
  "rewardAnyItem",
  "rewardItemIds",
  "notifyWhenRemaining",
  "rewardValidDays",
  "redemptionCountsAsVisit",
  "status",
] as const

/**
 * Account admins only. Edits settings, or pauses / resumes / ends the program.
 * The goal (type and number of visits) is fixed once any customer has
 * progress, so nobody's count changes meaning under them; end the program and
 * start a new one instead. An ended program can't be restarted, and rewards it
 * already gave out stay redeemable until they expire.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; programId: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId, programId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!(await isMerchantAccountAdmin(user, merchantId))) {
    return NextResponse.json({ error: "Only an account admin can change the loyalty program" }, { status: 403 })
  }

  const parsed = UpdateProgramSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid loyalty program" }, { status: 400 })
  }
  const changes = parsed.data

  // Scoped to the merchant in the URL, so one merchant can't touch another's program.
  const before = await prisma.loyaltyProgram.findFirst({ where: { id: programId, merchantId } })
  if (!before) return NextResponse.json({ error: "Loyalty program not found" }, { status: 404 })
  if (before.status === "ENDED") {
    return NextResponse.json({ error: "This loyalty program has ended" }, { status: 409 })
  }

  const goalChanged =
    (changes.goalType !== undefined && changes.goalType !== before.goalType) ||
    (changes.targetVisits !== undefined && changes.targetVisits !== before.targetVisits)
  if (goalChanged && (await prisma.loyaltyProgress.count({ where: { programId } })) > 0) {
    return NextResponse.json(
      { error: "Customers already have progress. End this program and start a new one to change the goal." },
      { status: 409 }
    )
  }

  // Only when the reward is being edited, so pausing or ending still works
  // after a reward item has been removed from the catalog.
  let reward = {}
  if (
    changes.rewardType !== undefined ||
    changes.discountPercent !== undefined ||
    changes.maxDiscount !== undefined ||
    changes.rewardAnyItem !== undefined ||
    changes.rewardItemIds !== undefined
  ) {
    const checked = await validateReward(merchantId, {
      rewardType: changes.rewardType ?? before.rewardType,
      discountPercent: changes.discountPercent !== undefined ? changes.discountPercent : before.discountPercent,
      maxDiscount: changes.maxDiscount !== undefined ? changes.maxDiscount : before.maxDiscount,
      rewardAnyItem: changes.rewardAnyItem ?? before.rewardAnyItem,
      rewardItemIds: changes.rewardItemIds ?? before.rewardItemIds,
    })
    if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 })
    // Free-item rewards already earned are chosen from this program's list,
    // so keep the list when the program moves to a percentage.
    reward =
      checked.reward.rewardType === "PERCENT_DISCOUNT"
        ? { ...checked.reward, rewardAnyItem: before.rewardAnyItem, rewardItemIds: before.rewardItemIds }
        : checked.reward
  }

  // Resuming is a new activation: a payment made during the pause but settled
  // after it must not count. Customers keep the progress they already had.
  const resumed = before.status === "PAUSED" && changes.status === "ACTIVE"

  const program = await prisma.loyaltyProgram.update({
    where: { id: before.id },
    data: { ...changes, ...reward, ...(resumed ? { activatedAt: new Date() } : {}) },
  })

  const pick = (p: typeof before) => Object.fromEntries(AUDITED_FIELDS.map((k) => [k, p[k]]))
  await writeAuditLog({
    request,
    userId: actorOf(user).auditUserId,
    action:
      changes.status && changes.status !== before.status
        ? `LOYALTY_PROGRAM_${changes.status === "ACTIVE" ? "RESUME" : changes.status === "PAUSED" ? "PAUSE" : "END"}`
        : "LOYALTY_PROGRAM_UPDATE",
    entityType: "LOYALTY_PROGRAM",
    entityId: program.id,
    oldValue: pick(before),
    newValue: { ...pick(program), byTeamMemberId: user.teamMemberId ?? undefined },
  })

  return NextResponse.json({ program: await toProgramDto(program) })
}
