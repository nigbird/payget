import { db, type Transaction } from "@/lib/db"
import { withMerchantSecret } from "@/lib/merchant-secret"
import type { YagoutCredentials } from "@/lib/yagout-api"

/**
 * Resolves which YagoutPay account a payment belongs to: the merchant's own if
 * they have one, otherwise the platform-wide account from the environment.
 */

export const YAGOUT_PLATFORM_ACCOUNT = "platform"

export type YagoutConfig = YagoutCredentials & {
  /** "platform", or the id of the merchant whose own account this is. */
  account: string
  /** Null until the webhook is registered; deliveries are refused without it. */
  webhookSecret: string | null
}

export function resolvePlatformYagoutConfig(): YagoutConfig {
  const publishableKey = process.env.YAGOUTPAY_PUBLISHABLE_KEY?.trim()
  const secretKey = process.env.YAGOUTPAY_SECRET_KEY?.trim()

  if (!publishableKey || !secretKey) {
    throw new Error(
      "YagoutPay credentials not configured (YAGOUTPAY_PUBLISHABLE_KEY, YAGOUTPAY_SECRET_KEY)",
    )
  }

  return {
    account: YAGOUT_PLATFORM_ACCOUNT,
    publishableKey,
    secretKey,
    webhookSecret: process.env.YAGOUTPAY_WEBHOOK_SECRET?.trim() || null,
  }
}

async function merchantOwnYagoutConfig(merchantId: string): Promise<YagoutConfig | null> {
  const stored = await db.getMerchantYagoutCredentials(merchantId)
  if (!stored?.yagoutPublishableKey || !stored.yagoutSecretKey) return null

  return {
    account: merchantId,
    publishableKey: stored.yagoutPublishableKey.trim(),
    secretKey: withMerchantSecret(stored.yagoutSecretKey, (plaintext) => plaintext),
    webhookSecret: stored.yagoutWebhookSecret
      ? withMerchantSecret(stored.yagoutWebhookSecret, (plaintext) => plaintext)
      : null,
  }
}

/** The account a new payment for this merchant uses. Throws when none is configured. */
export async function resolveYagoutConfigForMerchant(merchantId: string): Promise<YagoutConfig> {
  return (await merchantOwnYagoutConfig(merchantId)) ?? resolvePlatformYagoutConfig()
}

/** One named account, with no fallback to another. */
export async function resolveYagoutConfigForAccount(account: string): Promise<YagoutConfig | null> {
  if (account !== YAGOUT_PLATFORM_ACCOUNT) return merchantOwnYagoutConfig(account)
  try {
    return resolvePlatformYagoutConfig()
  } catch {
    return null
  }
}

/**
 * The account a payment was raised under, which stays fixed even if the
 * merchant later gets, changes or removes an account of their own.
 */
export async function resolveYagoutConfigForTransaction(tx: Transaction): Promise<YagoutConfig> {
  const account = tx.userCredentials?.yagout?.account
  if (!account) return resolveYagoutConfigForMerchant(tx.merchantId)

  const config = await resolveYagoutConfigForAccount(account)
  if (!config) throw new Error(`YagoutPay account "${account}" is no longer configured`)
  return config
}

/** The URL to register under Payment gateway > Webhooks in this account's YagoutPay portal. */
export function yagoutWebhookUrl(baseUrl: string, account: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/payments/yagout/webhook/${encodeURIComponent(account)}`
}
