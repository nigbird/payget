import { prisma } from "@/lib/prisma"
import type { CashbackMode, Prisma } from "@prisma/client"
import { CashbackProcessingStatus } from "@prisma/client"
import type {
  CashbackCategoryDto,
  CashbackConfigDto,
  CashbackEligibleCustomerDto,
  CashbackLogDto,
  CashbackTransactionDto,
} from "./types"

export async function getOrCreateCashbackConfig(merchantId: string) {
  const existing = await prisma.merchantCashbackConfig.findUnique({
    where: { merchantId },
    include: {
      categories: {
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        include: { _count: { select: { eligibleCustomers: true } } },
      },
    },
  })

  if (existing) return existing

  return prisma.merchantCashbackConfig.create({
    data: { merchantId },
    include: {
      categories: {
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        include: { _count: { select: { eligibleCustomers: true } } },
      },
    },
  })
}

export function mapConfigToDto(config: Awaited<ReturnType<typeof getOrCreateCashbackConfig>>): CashbackConfigDto {
  return {
    id: config.id,
    merchantId: config.merchantId,
    enabled: config.enabled,
    mode: config.mode,
    subsidiaryAccountNumber: config.subsidiaryAccountNumber,
    allCustomersPercent: config.allCustomersPercent,
    allCustomersMinAmount: config.allCustomersMinAmount,
    allCustomersMaxAmount: config.allCustomersMaxAmount,
    categories: config.categories.map(
      (c): CashbackCategoryDto => ({
        id: c.id,
        name: c.name,
        description: c.description,
        percent: c.percent,
        minTransactionAmount: c.minTransactionAmount,
        maxTransactionAmount: c.maxTransactionAmount,
        sortOrder: c.sortOrder,
        isActive: c.isActive,
        eligibleCount: c._count.eligibleCustomers,
      })
    ),
    createdAt: config.createdAt.toISOString(),
    updatedAt: config.updatedAt.toISOString(),
  }
}

export async function appendCashbackLog(
  cashbackTransactionId: string,
  level: "INFO" | "WARN" | "ERROR",
  message: string,
  metadata?: unknown
) {
  return prisma.cashbackProcessingLog.create({
    data: {
      cashbackTransactionId,
      level,
      message,
      metadata: metadata ?? undefined,
    },
  })
}

export async function listCashbackTransactions(
  merchantId: string,
  options?: {
    limit?: number
    status?: string
    offset?: number
    page?: number
    search?: string
    /** Inclusive bounds on when the cashback was created. */
    from?: Date
    to?: Date
  }
): Promise<{ transactions: CashbackTransactionDto[]; total: number }> {
  const where: any = {
    merchantId,
    NOT: { status: "SKIPPED" }, // Never show skipped transactions
  }
  
  if (options?.status && options.status !== "ALL") {
    where.status = options.status as CashbackProcessingStatus
    // Remove the NOT clause if status is explicitly set
    delete where.NOT
  }
  
  if (options?.search) {
    where.OR = [
      { paymentTransactionId: { contains: options.search, mode: "insensitive" } },
      { customerPhone: { contains: options.search } },
      { customerAccount: { contains: options.search } },
    ]
  }

  if (options?.from || options?.to) {
    where.createdAt = {
      ...(options.from && { gte: options.from }),
      ...(options.to && { lte: options.to }),
    }
  }

  const take = options?.limit ?? 30
  const offset = options?.page ? (options.page - 1) * take : (options?.offset ?? 0)
  
  const [rows, total] = await Promise.all([
    prisma.cashbackTransaction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip: offset,
      include: { category: { select: { name: true } } },
    }),
    prisma.cashbackTransaction.count({ where }),
  ])

  const transactions = rows.map((r) => ({
    id: r.id,
    paymentTransactionId: r.paymentTransactionId,
    customerPhone: r.customerPhone,
    customerAccount: r.customerAccount,
    paymentAmount: r.paymentAmount,
    cashbackAmount: r.cashbackAmount,
    cashbackPercent: r.cashbackPercent,
    status: r.status,
    skipReason: r.skipReason,
    failureReason: r.failureReason,
    categoryName: r.category?.name ?? null,
    providerDebitRef: r.providerDebitRef,
    providerCreditRef: r.providerCreditRef,
    processedAt: r.processedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }))
  
  return { transactions, total }
}

export async function listCashbackLogs(cashbackTransactionId: string, merchantId: string): Promise<CashbackLogDto[]> {
  const tx = await prisma.cashbackTransaction.findFirst({
    where: { id: cashbackTransactionId, merchantId },
  })
  if (!tx) return []

  const logs = await prisma.cashbackProcessingLog.findMany({
    where: { cashbackTransactionId },
    orderBy: { createdAt: "asc" },
  })

  return logs.map((l) => ({
    id: l.id,
    level: l.level,
    message: l.message,
    metadata: l.metadata,
    createdAt: l.createdAt.toISOString(),
  }))
}

/** One page of eligible customers; omit pageSize to get every match. */
export async function listEligibleCustomers(
  merchantId: string,
  options?: { categoryId?: string; search?: string; page?: number; pageSize?: number }
): Promise<{ customers: CashbackEligibleCustomerDto[]; total: number; page: number }> {
  const search = options?.search?.trim() ?? ""
  // Phones are stored as +251…, so drop the leading 0 of a locally written number.
  const digits = /^[\d\s+()-]+$/.test(search) ? search.replace(/\D/g, "") : ""
  const phoneDigits = digits.replace(/^0/, "")

  const where: Prisma.CashbackEligibleCustomerWhereInput = {
    merchantId,
    ...(options?.categoryId ? { categoryId: options.categoryId } : {}),
    ...(search
      ? {
          OR: [
            { category: { name: { contains: search, mode: "insensitive" } } },
            ...(digits ? [{ accountNumber: { contains: digits } }] : []),
            ...(phoneDigits ? [{ phone: { contains: phoneDigits } }] : []),
          ],
        }
      : {}),
  }

  const total = await prisma.cashbackEligibleCustomer.count({ where })
  const pageSize = options?.pageSize
  const page = pageSize ? Math.min(Math.max(1, options?.page ?? 1), Math.max(1, Math.ceil(total / pageSize))) : 1

  const rows = await prisma.cashbackEligibleCustomer.findMany({
    where,
    orderBy: [{ importedAt: "desc" }, { id: "asc" }],
    ...(pageSize ? { take: pageSize, skip: (page - 1) * pageSize } : {}),
    include: { category: { select: { name: true } } },
  })

  const customers = rows.map((r) => ({
    id: r.id,
    phone: r.phone,
    accountNumber: r.accountNumber,
    categoryId: r.categoryId,
    categoryName: r.category.name,
    importedAt: r.importedAt.toISOString(),
  }))

  return { customers, total, page }
}

export type UpdateCashbackConfigInput = {
  enabled?: boolean
  mode?: CashbackMode
  subsidiaryAccountNumber?: string | null
  allCustomersPercent?: number | null
  allCustomersMinAmount?: number | null
  allCustomersMaxAmount?: number | null
}

