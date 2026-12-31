import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireMerchantCashbackAccess } from "@/lib/cashback/api-auth"
import { writeAuditLog } from "@/lib/audit-log"
import { getOrCreateCashbackConfig, listEligibleCustomers } from "@/lib/cashback/service"
import { normalizeCashbackPhone } from "@/lib/cashback/phone"
import { validateAccountNumber } from "@/lib/account-number"

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const { error } = await requireMerchantCashbackAccess(request, id)
    if (error) return error

    const url = new URL(request.url)
    const categoryId = url.searchParams.get("categoryId") ?? undefined
    const search = url.searchParams.get("search") ?? undefined

    const download = url.searchParams.get("download") === "true"
    const page = Math.max(1, Math.trunc(Number(url.searchParams.get("page"))) || 1)
    const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(url.searchParams.get("pageSize"))) || 50))

    const result = await listEligibleCustomers(id, {
      categoryId,
      search,
      ...(download ? {} : { page, pageSize }),
    })
    return NextResponse.json(result)
  } catch (e) {
    console.error("Failed to list eligible customers:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

/** Adds one customer to a cashback group — the single-row form of batch import, with the same rules. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = await requireCsrf(request)
    if (csrfError) return csrfError

    const { id: merchantId } = await params
    const { user, error } = await requireMerchantCashbackAccess(request, merchantId)
    if (error) return error

    const body = await request.json().catch(() => ({}))
    const errors: Record<string, string> = {}

    const phone = normalizeCashbackPhone(typeof body.phone === "string" ? body.phone : null)
    if (!phone) errors.phone = "Enter a valid phone number."

    const rawAccount = typeof body.accountNumber === "string" ? body.accountNumber.trim() : ""
    if (rawAccount) {
      const check = validateAccountNumber(rawAccount)
      if (!check.valid) errors.accountNumber = check.error ?? "Invalid account number."
    }

    const categoryId = typeof body.categoryId === "string" ? body.categoryId : ""
    if (!categoryId) errors.categoryId = "Category is required."

    if (Object.keys(errors).length > 0) {
      return NextResponse.json({ error: Object.values(errors)[0], errors }, { status: 400 })
    }

    const config = await getOrCreateCashbackConfig(merchantId)
    const category = await prisma.cashbackCategory.findFirst({
      where: { id: categoryId, configId: config.id, merchantId },
      select: { id: true, name: true },
    })
    if (!category) return NextResponse.json({ error: "Selected category not found" }, { status: 404 })

    const existing = await prisma.cashbackEligibleCustomer.findFirst({
      where: { merchantId, phone: phone! },
      select: { categoryId: true, category: { select: { name: true } } },
    })
    if (existing) {
      const message =
        existing.categoryId === categoryId
          ? `Customer ${phone} is already in this group.`
          : `Customer ${phone} is already assigned to category "${existing.category.name}"`
      return NextResponse.json({ error: message }, { status: 409 })
    }

    const created = await prisma.cashbackEligibleCustomer.create({
      data: {
        merchantId,
        configId: config.id,
        categoryId,
        phone: phone!,
        accountNumber: rawAccount || null,
      },
    })

    await writeAuditLog({
      request,
      userId: user!.role === "SALES" ? null : user!.id,
      action: "CASHBACK_ELIGIBLE_ADD",
      entityType: "MERCHANT",
      entityId: merchantId,
      newValue: { customerId: created.id, categoryId, actorTeamMemberId: user!.teamMemberId ?? undefined },
    })

    return NextResponse.json(
      {
        id: created.id,
        phone: created.phone,
        accountNumber: created.accountNumber,
        categoryId: created.categoryId,
        categoryName: category.name,
        importedAt: created.importedAt.toISOString(),
      },
      { status: 201 }
    )
  } catch (e) {
    console.error("Failed to add eligible customer:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

/** Removes the given `ids`, or with `all: true` everyone (optionally only one `categoryId`). */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = await requireCsrf(request)
    if (csrfError) return csrfError

    const { id: merchantId } = await params
    const { user, error } = await requireMerchantCashbackAccess(request, merchantId)
    if (error) return error

    const body = await request.json().catch(() => ({}))
    const ids = Array.isArray(body.ids) ? (body.ids as string[]) : []

    const all = body.all === true
    if (all && body.categoryId !== undefined && (typeof body.categoryId !== "string" || !body.categoryId)) {
      return NextResponse.json({ error: "Invalid category" }, { status: 400 })
    }
    const categoryId = all ? (body.categoryId as string | undefined) : undefined

    if (!all && ids.length === 0) {
      return NextResponse.json({ error: "No customer ids provided" }, { status: 400 })
    }

    const result = await prisma.cashbackEligibleCustomer.deleteMany({
      where: all
        ? { merchantId, ...(categoryId ? { categoryId } : {}) }
        : { merchantId, id: { in: ids } },
    })

    await writeAuditLog({

      request,

      userId: user!.role === "SALES" ? null : user!.id,

      action: "CASHBACK_ELIGIBLE_DELETE",

      entityType: "MERCHANT",

      entityId: merchantId,

      newValue: { deleted: result.count, ...(all ? { all, categoryId } : { ids: ids.slice(0, 50) }), actorTeamMemberId: user!.teamMemberId ?? undefined },

    })


    return NextResponse.json({ deleted: result.count })
  } catch (e) {
    console.error("Failed to delete eligible customers:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
