import crypto from "crypto"
import { ACCOUNT_CHANGE_HOLD_ERROR, hasPendingAccountChange } from "@/lib/account-change-hold"
import { z } from "zod"
import { db, type Merchant, type Transaction } from "@/lib/db"
import { prisma } from "@/lib/prisma"
import { encryptPayload, PaymentPayloadSchema, type PaymentPayload, decryptPayload } from "@/lib/jwe"
import { withMerchantSecret, encryptMerchantSecretAtRest, requiresRewrap } from "@/lib/merchant-secret"
import { auditSecurityEvent } from "@/lib/request-security"
import { checkPaymentEligibility } from "@/lib/payment-eligibility"
import { YAGOUT_MIN_AMOUNT } from "@/lib/yagout-api"
import { itemCurrencyForMethod } from "@/lib/transaction-currency"
import { quoteDiscountReward, type DiscountQuote } from "@/lib/loyalty/discount"

export const PaymentInitiateSchema = z
  .object({
    merchantId: z.string().min(1),
    transactionId: z.string().min(1),
    userCredentials: z.object({
      // Required for BANK/TELEBIRR, unused for MPGS — see superRefine below.
      phone: z.string().optional(),
      authToken: z.string().min(1),
    }),
    amount: z.number().finite().positive(),
    serviceDescription: z.string().min(1),
    timestamp: z.string().min(1),
    method: z.enum(["BANK", "TELEBIRR", "MPGS", "YAGOUT"]).default("BANK"),
    /** Where the MPGS payment link is emailed. Required for MPGS. */
    customerEmail: z.string().email().optional(),
    /** MPGS only: also email the generated link to customerEmail. */
    sendEmail: z.boolean().optional(),
    payerPhone: z.string().optional(),
    payerAccount: z.string().optional(),
    // Optional hint from merchant; gateway overwrites the final reference.
    transactionReferenceHint: z.string().optional(),
    /**
     * Percent-off loyalty reward to apply (portal push payments only). `amount`
     * is then the full bill; the server works out what the customer pays.
     */
    loyaltyRewardId: z.string().min(1).max(64).optional(),
    // Optional cart snapshot from the merchant's item catalog, for the transactions item filter.
    items: z
      .array(
        z.object({
          itemId: z.string().optional(),
          name: z.string().min(1),
          price: z.number().finite().nonnegative(),
          quantity: z.number().int().positive(),
        })
      )
      .optional(),
  })
  .superRefine((data, ctx) => {
    // MPGS is a hosted card checkout: the customer is reached by email, not USSD.
    if (data.method === "MPGS") {
      if (!data.customerEmail?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["customerEmail"],
          message: "Customer email is required for MPGS payments",
        })
      }
      return
    }

    // YagoutPay itself can do without the phone, but the eligibility list and
    // cashback are both keyed on it.
    if (data.method === "YAGOUT") {
      if (data.amount < YAGOUT_MIN_AMOUNT) {
        ctx.addIssue({
          code: "custom",
          path: ["amount"],
          message: `YagoutPay payments must be at least ${YAGOUT_MIN_AMOUNT} ETB`,
        })
      }
      if (!data.userCredentials.phone?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["userCredentials", "phone"],
          message: "Customer phone is required for YagoutPay payments",
        })
      }
      return
    }

    if (!data.userCredentials.phone?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["userCredentials", "phone"],
        message: "Customer phone is required",
      })
    }
  })

export type PaymentInitiate = z.infer<typeof PaymentInitiateSchema>

type InitiatedBy = {
  id: string
  name?: string | null
}

function getStartOfDay(d: Date) {
  const start = new Date(d)
  start.setHours(0, 0, 0, 0)
  return start
}

function extractKidFromJwe(token: string): string | null {
  const parts = token.split(".")
  if (parts.length < 2) return null
  try {
    const headerB64 = parts[0]
    const headerJson = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"))
    return typeof headerJson.kid === "string" ? headerJson.kid : null
  } catch {
    return null
  }
}

export async function createGatewayTransactionAndToken(
  requested: PaymentInitiate,
  options?: { initiatedBy?: InitiatedBy; allowLoyaltyReward?: boolean }
) {
  let input = requested
  const merchant = await db.getMerchantByIdLean(input.merchantId, { includeSecret: true })
  if (!merchant) return { ok: false as const, error: "Merchant not found" }
  if (merchant.status !== "approved" && merchant.status !== "active") return { ok: false as const, error: "Merchant account is not active" }
  if (await hasPendingAccountChange(merchant.id)) return { ok: false as const, error: ACCOUNT_CHANGE_HOLD_ERROR }

  // The eligibility list is keyed by customer phone, which MPGS (hosted card
  // checkout, reached by email) never collects — so the gate only applies to
  // the phone-based methods. YAGOUT is hosted too but does collect a phone, and
  // the gate is opt-in per merchant: skipping it would silently bypass a
  // restriction a merchant had deliberately turned on, so it applies here.
  if (input.method !== "MPGS") {
    const eligibility = await checkPaymentEligibility(input.merchantId, input.userCredentials.phone ?? "")
    if (!eligibility.eligible) return { ok: false as const, error: eligibility.error }
  }

  // From here on input.amount is what the customer pays: the limits, the saved
  // transaction, the token and the push all use the reduced amount.
  let discount: DiscountQuote | null = null
  if (input.loyaltyRewardId) {
    if (!options?.allowLoyaltyReward || input.method !== "BANK") {
      return { ok: false as const, error: "A loyalty reward can only be used with a Nib account push payment" }
    }
    const result = await quoteDiscountReward({
      merchantId: input.merchantId,
      phone: input.userCredentials.phone,
      amount: input.amount,
      items: input.items,
      rewardId: input.loyaltyRewardId,
    })
    if (!result.ok) return { ok: false as const, error: result.error }
    discount = result.quote
    // The reward is found by the push phone; the payment must be recorded under it too.
    if (discount) input = { ...input, amount: discount.amount, payerPhone: input.userCredentials.phone }
  }

  // Amount limit checks (mirrors legacy /api/pay route semantics).
  if (input.amount > merchant.transactionLimit) {
    return { ok: false as const, error: "Transaction amount exceeds per-transaction limit", limit: merchant.transactionLimit }
  }

  const { totalAmount: totalTodayAmount, count: todaysSuccessCount } = await db.getMerchantSuccessStatsSince(
    input.merchantId,
    getStartOfDay(new Date())
  )

  if (totalTodayAmount + input.amount > merchant.dailyLimit) {
    return { ok: false as const, error: "Daily processing amount limit reached", limit: merchant.dailyLimit }
  }

  if (todaysSuccessCount >= merchant.dailyCountLimit) {
    return { ok: false as const, error: "Daily transaction count limit reached", limit: merchant.dailyCountLimit }
  }

  // Create internal transaction record.
  const exists = await db.getTransactionById(input.transactionId)
  if (exists) return { ok: false as const, error: "Transaction ID already exists" }

  // Same "ref" + 9 base-36 chars shape as before (callbacks match on it), from a CSPRNG.
  const REF_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"
  const transactionReference = `ref${Array.from(crypto.randomBytes(9), (b) => REF_ALPHABET[b % 36]).join("")}`
  const createdAt = new Date().toISOString()
  const ttlMinutes = Number(process.env.PAYMENT_LINK_TTL_MINUTES ?? 10)
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString()

  const tx: Transaction = {
    id: input.transactionId,
    merchantId: input.merchantId,
    amount: input.amount,
    status: "initiated",
    // The column is required but a callback URL is optional for merchants; without
    // this, every payment for a merchant with no callback URL failed with a 500.
    // Delivery reads the merchant's current URL, never this snapshot.
    callbackUrl: merchant.callbackUrl ?? "",
    description: input.serviceDescription,
    // The server's clock, never the caller's: reports, receipts and daily limits all
    // read these, and a till with a wrong clock would file payments under the wrong day.
    timestamp: createdAt,
    payerPhone: input.payerPhone,
    payerAccount: input.payerAccount,
    transactionReference,
    serviceDescription: input.serviceDescription,
    transactionTimestamp: createdAt,
    userCredentials: {
      phone: input.userCredentials.phone ?? "",
      authToken: input.userCredentials.authToken,
      ...(input.customerEmail ? { customerEmail: input.customerEmail.trim() } : {}),
      initiatedById: options?.initiatedBy?.id,
      initiatedByName: options?.initiatedBy?.name ?? undefined,
      ...(discount
        ? {
            loyalty: {
              rewardId: discount.rewardId,
              programId: discount.programId,
              percent: discount.percent,
              originalAmount: discount.originalAmount,
              discountAmount: discount.discountAmount,
            },
          }
        : {}),
      link: {
        expiresAt,
        status: "PENDING"
      }
    },
    paymentMethod: input.method || "BANK",
  }

  // Resolve each line's category/main-category from the live catalog and snapshot the names
  // onto the transaction item — see TransactionItem.categoryName in schema.prisma for why.
  const itemIds = (input.items ?? [])
    .map((i) => i.itemId)
    .filter((v): v is string => !!v)
  type CatalogItemCategory = { name: string; mainCategory: { name: string } | null } | null
  const categoryByItemId = new Map<string, CatalogItemCategory>()
  // Lines are priced in the method's currency (USD for MPGS, ETB otherwise),
  // so a cart mixing in the other currency's items would charge a wrong total.
  const lineCurrency = itemCurrencyForMethod(input.method)
  if (itemIds.length > 0) {
    const catalogItems = await prisma.merchantItem.findMany({
      where: { id: { in: itemIds }, merchantId: input.merchantId },
      select: { id: true, currency: true, category: { select: { name: true, mainCategory: { select: { name: true } } } } },
    })
    const mismatched = catalogItems.find((item) => item.currency !== lineCurrency)
    if (mismatched) {
      return {
        ok: false as const,
        error: `Items priced in ${mismatched.currency} cannot be used with this payment method; select ${lineCurrency} items.`,
      }
    }
    for (const item of catalogItems) categoryByItemId.set(item.id, item.category)
  }

  const created = await db.addTransaction(
    tx,
    input.items?.map((i) => {
      const category = i.itemId ? categoryByItemId.get(i.itemId) : undefined
      return {
        itemId: i.itemId ?? null,
        name: i.name,
        price: i.price,
        currency: lineCurrency,
        quantity: i.quantity,
        categoryName: category?.name ?? null,
        mainCategoryName: category?.mainCategory?.name ?? null,
      }
    })
  )
  const itemsPersisted = (created as { items?: unknown[] }).items?.length ?? 0

  const payload: PaymentPayload = PaymentPayloadSchema.parse({
    merchantId: input.merchantId,
    transactionId: input.transactionId,
    userCredentials: input.userCredentials,
    amount: input.amount,
    serviceDescription: input.serviceDescription,
    timestamp: input.timestamp,
    transactionReference,
    status: "initiated",
    expiresAt,
    linkStatus: "PENDING",
  })

  const token = await withMerchantSecret(merchant.jweSecret, (merchantSecret) => 
    encryptPayload(payload, merchantSecret, merchant.id)
  )

  return {
    ok: true as const,
    merchant,
    tx,
    transactionReference,
    token,
    customerPinToken: token,
    createdAt,
    itemsPersisted,
  }
}

export async function resolveEncryptedToken(token: string, options?: { allowTerminal?: boolean }) {
  const kid = extractKidFromJwe(token)
  if (!kid) return { ok: false as const, error: "Invalid token (missing key id)" }

  const merchant = await db.getMerchantById(kid, { includeSecret: true })
  if (!merchant) return { ok: false as const, error: "Merchant not found for token" }

  const { payload, rewrappedSecret } = await withMerchantSecret(merchant.jweSecret, async (merchantSecret) => {
    const p = await decryptPayload(token, merchantSecret)
    let r = null
    if (requiresRewrap(merchant.jweSecret)) {
      try {
        r = encryptMerchantSecretAtRest(merchantSecret).ciphertext
      } catch {}
    }
    return { payload: p, rewrappedSecret: r }
  })

  if (rewrappedSecret) {
    try {
      await db.updateMerchant(merchant.id, {
        jweSecret: rewrappedSecret,
      })
      await auditSecurityEvent({
        action: "MERCHANT_SECRET_REWRAPPED",
        merchantId: merchant.id,
        detail: { reason: "encryption_format_upgrade" },
      })
    } catch {}
  }
  const tx = await db.getTransactionById(payload.transactionId)

  if (!tx || tx.merchantId !== payload.merchantId) {
    return { ok: false as const, error: "Transaction not found for token" }
  }

  if (tx.transactionReference !== payload.transactionReference) {
    return { ok: false as const, error: "Transaction reference mismatch" }
  }

  const linkMeta = (tx.userCredentials as any)?.link as { expiresAt?: string; status?: "PENDING" | "USED" | "EXPIRED" } | undefined
  const effectiveExpiresAt = linkMeta?.expiresAt ?? (payload as any)?.expiresAt
  const linkStatus = linkMeta?.status ?? (payload as any)?.linkStatus ?? "PENDING"

  if (tx.status === "success") {
    if (!options?.allowTerminal) {
      return { ok: false as const, error: "Payment already completed" }
    }
    // Return immediately — skip USED and expiry checks.
    // The payment is done; USED/expired status is irrelevant for display.
    return { ok: true as const, merchant, payload, tx }
  }

  if (tx.status === "failed") {
    if (!options?.allowTerminal) {
      return { ok: false as const, error: "Payment already failed and cannot be retried with this link" }
    }
    return { ok: true as const, merchant, payload, tx }
  }

  if (linkStatus === "USED") {
    return { ok: false as const, error: "Payment link already used" }
  }

  if (effectiveExpiresAt) {
    const now = Date.now()
    const expMs = Date.parse(effectiveExpiresAt)
    if (!Number.isNaN(expMs) && now > expMs) {
      try {
        await db.updateTransaction(tx.id, {
          userCredentials: {
            ...tx.userCredentials,
            link: { ...(linkMeta || {}), status: "EXPIRED", expiresAt: effectiveExpiresAt }
          }
        })
      } catch {}
      return { ok: false as const, error: "Payment link expired" }
    }
  }

  return {
    ok: true as const,
    merchant,
    payload,
    tx,
  }
}
