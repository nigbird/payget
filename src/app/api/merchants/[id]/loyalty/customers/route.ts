import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, canAccessMerchant } from "@/lib/request-auth"
import { addisDateKey, addisDayStart } from "@/lib/addis-time"
import { maskCustomer } from "@/lib/loyalty/customer"
import { effectiveCount, LOYALTY_CLOSE_THRESHOLD } from "@/lib/loyalty/rules"
import { expireLoyaltyRewards, findCurrentProgram } from "@/lib/loyalty/service"

const LIST_LIMIT = 50

/**
 * Dashboard panel: customers close to a reward and rewards waiting to be used.
 * Read-only, and customers are always masked (last 4 digits): staff redeem by
 * typing the customer's phone, never by picking from this list.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  await expireLoyaltyRewards(merchantId)
  const program = await findCurrentProgram(merchantId)
  const today = addisDateKey(Date.now())

  const [candidates, available, redeemedToday] = await Promise.all([
    program
      ? prisma.loyaltyProgress.findMany({
          where: {
            programId: program.id,
            currentCount: { gte: Math.max(1, program.targetVisits - LOYALTY_CLOSE_THRESHOLD) },
          },
          orderBy: [{ currentCount: "desc" }, { updatedAt: "desc" }],
          take: LIST_LIMIT * 2,
          select: { customerPhone: true, customerAccount: true, currentCount: true, lastVisitDate: true },
        })
      : Promise.resolve([]),
    prisma.loyaltyReward.findMany({
      where: { merchantId, status: "AVAILABLE" },
      orderBy: { earnedAt: "asc" },
      take: LIST_LIMIT,
      select: {
        earnedAt: true,
        expiresAt: true,
        progress: { select: { customerPhone: true, customerAccount: true } },
      },
    }),
    prisma.loyaltyReward.count({
      where: { merchantId, status: "REDEEMED", redeemedAt: { gte: addisDayStart(today) } },
    }),
  ])

  const close = program
    ? candidates
        .map((p) => ({
          customer: maskCustomer(p.customerPhone, p.customerAccount),
          count: effectiveCount(program.goalType, p.currentCount, p.lastVisitDate, today, program.closedWeekdays),
          lastVisitDate: p.lastVisitDate,
          visitedToday: p.lastVisitDate === today,
        }))
        // A broken run drops off the list.
        .filter((p) => p.count >= program.targetVisits - LOYALTY_CLOSE_THRESHOLD && p.count > 0)
        .slice(0, LIST_LIMIT)
        .map((p) => ({ ...p, remaining: program.targetVisits - p.count }))
    : []

  return NextResponse.json({
    program: program
      ? { id: program.id, name: program.name, status: program.status, goalType: program.goalType, targetVisits: program.targetVisits }
      : null,
    close,
    rewards: available.map((r) => ({
      customer: maskCustomer(r.progress.customerPhone, r.progress.customerAccount),
      earnedAt: r.earnedAt.toISOString(),
      expiresAt: r.expiresAt?.toISOString() ?? null,
    })),
    redeemedToday,
  })
}
