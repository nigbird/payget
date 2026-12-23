import { normalizeCashbackPhone } from "@/lib/cashback/phone"

/**
 * Identifies a paying customer across visits. The phone is preferred (it is
 * what staff type at the till); the payer account is the fallback for
 * payments that carry no phone. Keys are prefixed so a phone and an account
 * number can never collide.
 */
export type LoyaltyCustomer = {
  key: string
  phone: string | null
  account: string | null
}

function digits(value: unknown, min: number): string | null {
  if (typeof value !== "string") return null
  const d = value.replace(/\D/g, "")
  return d.length >= min ? d : null
}

/** Key for a phone typed at the till, or null when it is not a valid phone. */
export function customerKeyForPhone(phone: string | null | undefined): string | null {
  const normalized = normalizeCashbackPhone(phone)
  return normalized ? `phone:${normalized}` : null
}

export function customerFromTransaction(tx: {
  payerPhone?: string | null
  payerAccount?: string | null
  userCredentials: unknown
}): LoyaltyCustomer | null {
  const creds = (tx.userCredentials ?? {}) as Record<string, unknown>
  const callback = creds.providerCallback as Record<string, unknown> | undefined

  const phone =
    normalizeCashbackPhone(tx.payerPhone) ??
    normalizeCashbackPhone(typeof creds.phone === "string" ? creds.phone : null)
  const account =
    digits(tx.payerAccount, 6) ??
    digits(callback?.payerAccount, 6)

  if (phone) return { key: `phone:${phone}`, phone, account }
  if (account) return { key: `acct:${account}`, phone: null, account }
  return null
}

/** Shows only the last digits of a customer identifier (e.g. "•••• 4821"). */
export function maskCustomer(phone: string | null, account: string | null): string {
  const value = (phone ?? account ?? "").replace(/\D/g, "")
  if (value.length < 4) return "••••"
  return `•••• ${value.slice(-4)}`
}
