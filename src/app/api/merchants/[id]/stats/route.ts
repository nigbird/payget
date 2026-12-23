import { NextResponse } from "next/server"
import type { Transaction } from "@/lib/db"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, canAccessMerchant } from "@/lib/request-auth"
import { transactionVisibility } from "@/lib/sales-visibility"
import { sumByCurrency, transactionCurrency, CBS_CURRENCY } from "@/lib/transaction-currency"
import { SALES_RANGES, addisDateKey, addisSalesPeriod, type SalesRange } from "@/lib/addis-time"

type GroupRow = {
  isCurrent: boolean
  isSuccess: boolean
  paymentMethod: string
  initiatedById: string | null
  initiatedByName: string | null
  gatewayCurrency: string | null
  linkCurrency: string | null
  amount: number
  count: bigint
}

/**
 * Sales totals for the merchant dashboard. Summed in the database over the whole
 * period, with the period taken from the server's clock in Addis Ababa time.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthUser(request)
  if (!user?.id || !user.role) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!canAccessMerchant(user, id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const range = new URL(request.url).searchParams.get("range") as SalesRange
  if (!SALES_RANGES.includes(range)) return NextResponse.json({ error: "Invalid range" }, { status: 400 })

  try {
    const { prevFrom, from, to } = addisSalesPeriod(range, Date.now())
    const merchant = await prisma.merchant.findUnique({ where: { id }, select: { mpgsCurrency: true } })
    const isVisible = await transactionVisibility(user as Parameters<typeof transactionVisibility>[0], id)

    // Grouped by initiator and currency, so visibility and currency rules stay in
    // the shared helpers instead of being repeated in SQL. The column holds UTC
    // without a zone; without AT TIME ZONE, Postgres would compare it in the
    // database session's zone and shift every boundary by that offset.
    const groups = await prisma.$queryRaw<GroupRow[]>`
      SELECT ("timestamp" >= ${from}::timestamptz AT TIME ZONE 'UTC') AS "isCurrent",
             (status = 'SUCCESS') AS "isSuccess",
             "paymentMethod"::text AS "paymentMethod",
             "userCredentials"->>'initiatedById' AS "initiatedById",
             "userCredentials"->>'initiatedByName' AS "initiatedByName",
             "userCredentials"->'mpgs'->>'gatewayCurrency' AS "gatewayCurrency",
             "userCredentials"->'mpgs'->>'currency' AS "linkCurrency",
             SUM(amount) AS amount,
             COUNT(*) AS count
      FROM "Transaction"
      WHERE "merchantId" = ${id} AND "timestamp" >= ${prevFrom}::timestamptz AT TIME ZONE 'UTC'
        AND "timestamp" < ${to}::timestamptz AT TIME ZONE 'UTC'
        -- Loyalty reward redemptions are 0 ETB records, not sales.
        AND "paymentMethod"::text <> 'LOYALTY_REWARD'
      GROUP BY 1, 2, 3, 4, 5, 6, 7`

    const visible = groups
      .map((g) => ({
        ...g,
        tx: {
          paymentMethod: g.paymentMethod,
          userCredentials: {
            initiatedById: g.initiatedById ?? undefined,
            initiatedByName: g.initiatedByName ?? undefined,
            mpgs: { gatewayCurrency: g.gatewayCurrency, currency: g.linkCurrency ?? undefined },
          },
        } as Transaction,
      }))
      .filter((g) => isVisible(g.tx))

    const successTotals = (isCurrent: boolean) =>
      sumByCurrency(
        visible.filter((g) => g.isSuccess && g.isCurrent === isCurrent),
        (g) => transactionCurrency(g.tx, merchant),
        (g) => Number(g.amount)
      )

    // Birr and card (USD) payments can't be summed, so the comparison with the
    // previous period uses the merchant's leading currency only.
    const currentTotals = successTotals(true)
    const trendCurrency = currentTotals[0]?.currency ?? CBS_CURRENCY

    return NextResponse.json({
      range,
      from: from.toISOString(),
      to: to.toISOString(),
      fromDate: addisDateKey(from.getTime()),
      toDate: addisDateKey(to.getTime() - 1),
      currentTotals,
      currentTotal: currentTotals[0]?.total ?? 0,
      prevTotal: successTotals(false).find((t) => t.currency === trendCurrency)?.total ?? 0,
      /** Every status, not only successful sales. */
      transactionCount: visible.filter((g) => g.isCurrent).reduce((sum, g) => sum + Number(g.count), 0),
    })
  } catch (error) {
    console.error("Error fetching merchant stats:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
