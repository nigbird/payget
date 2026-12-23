import { NextResponse } from "next/server"
import { z } from "zod"
import { requireAuthUser } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { hitRateLimits } from "@/lib/memory-rate-limit"
import { quoteDiscountReward } from "@/lib/loyalty/discount"
import { isMerchantOwnUser } from "@/lib/loyalty/service"

const BodySchema = z
  .object({
    phone: z.string().trim().min(9).max(20),
    amount: z.number().finite().positive(),
    items: z
      .array(
        z.object({
          itemId: z.string().max(64).optional(),
          name: z.string().min(1),
          price: z.number().finite().nonnegative(),
          quantity: z.number().int().positive(),
        })
      )
      .max(200)
      .optional(),
  })
  .strict()

/**
 * What a customer's percent-off reward does to this bill, for the amount area.
 * Changes nothing: the reward is used only when the payment succeeds. The
 * merchant's own users only, POST and rate-limited for the same reasons as lookup.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!isMerchantOwnUser(user, merchantId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const limit = hitRateLimits([
    { key: `loyalty-quote:user:${user.id}`, limit: 60, windowMs: 5 * 60 * 1000 },
    { key: `loyalty-quote:merchant:${merchantId}`, limit: 600, windowMs: 10 * 60 * 1000 },
  ])
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const parsed = BodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 })

  const result = await quoteDiscountReward({ merchantId, ...parsed.data })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
  if (!result.quote) return NextResponse.json({ quote: null })

  const { rewardId, percent, originalAmount, discountAmount, amount } = result.quote
  return NextResponse.json({ quote: { rewardId, percent, originalAmount, discountAmount, amount } })
}
