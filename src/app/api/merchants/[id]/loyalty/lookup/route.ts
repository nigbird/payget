import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { requireAuthUser } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { hitRateLimits } from "@/lib/memory-rate-limit"
import { addisDateKey } from "@/lib/addis-time"
import { customerKeyForPhone, maskCustomer } from "@/lib/loyalty/customer"
import { effectiveCount } from "@/lib/loyalty/rules"
import { claimableItems, expireLoyaltyRewards, findCurrentProgram, isMerchantOwnUser } from "@/lib/loyalty/service"

const BodySchema = z.object({ phone: z.string().trim().min(9).max(20) }).strict()

/**
 * Till lookup: a customer's progress and the rewards they can redeem now.
 *
 * POST (not GET) so the phone number never lands in URLs or access logs.
 * The merchant's own users only, and rate-limited per user and per merchant,
 * so the endpoint can't be used to sweep phone numbers for who visits here.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!isMerchantOwnUser(user, merchantId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const limit = hitRateLimits([
    { key: `loyalty-lookup:user:${user.id}`, limit: 30, windowMs: 5 * 60 * 1000 },
    { key: `loyalty-lookup:merchant:${merchantId}`, limit: 300, windowMs: 10 * 60 * 1000 },
  ])
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many lookups. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const parsed = BodySchema.safeParse(await request.json().catch(() => null))
  const customerKey = parsed.success ? customerKeyForPhone(parsed.data.phone) : null
  if (!customerKey) return NextResponse.json({ error: "Enter a valid phone number" }, { status: 400 })

  await expireLoyaltyRewards(merchantId)

  const [program, rewards] = await Promise.all([
    findCurrentProgram(merchantId),
    prisma.loyaltyReward.findMany({
      where: { merchantId, customerKey, status: "AVAILABLE" },
      orderBy: { earnedAt: "asc" },
      include: { program: { select: { name: true, rewardAnyItem: true, rewardItemIds: true } } },
    }),
  ])

  const progress = program
    ? await prisma.loyaltyProgress.findUnique({
        where: { programId_customerKey: { programId: program.id, customerKey } },
      })
    : null

  const today = addisDateKey(Date.now())
  const rewardDtos = await Promise.all(
    rewards.map(async (r) => ({
      id: r.id,
      programName: r.program.name,
      rewardType: r.rewardType,
      discountPercent: r.discountPercent,
      maxDiscount: r.maxDiscount,
      earnedAt: r.earnedAt.toISOString(),
      expiresAt: r.expiresAt?.toISOString() ?? null,
      items: (r.rewardType === "FREE_ITEM" ? await claimableItems(merchantId, r.program) : [])
        .map((i) => ({ id: i.id, name: i.name, price: i.price })),
    }))
  )

  return NextResponse.json({
    customer: maskCustomer(progress?.customerPhone ?? customerKey.slice("phone:".length), null),
    program: program
      ? {
          name: program.name,
          status: program.status,
          goalType: program.goalType,
          targetVisits: program.targetVisits,
        }
      : null,
    progress: program
      ? {
          count: progress
            ? effectiveCount(program.goalType, progress.currentCount, progress.lastVisitDate, today, program.closedWeekdays)
            : 0,
          target: program.targetVisits,
          lastVisitDate: progress?.lastVisitDate ?? null,
          visitedToday: progress?.lastVisitDate === today,
          rewardsEarned: progress?.rewardsEarned ?? 0,
        }
      : null,
    rewards: rewardDtos,
  })
}
