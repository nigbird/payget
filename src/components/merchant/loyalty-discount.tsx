"use client"

import { useEffect, useRef, useState } from "react"
import { Award, Loader2 } from "lucide-react"

export type LoyaltyQuote = {
  rewardId: string
  percent: number
  originalAmount: number
  discountAmount: number
  amount: number
}

type Line = { itemId?: string; name: string; price: number; quantity: number }

const etb = (n: number) => n.toFixed(2)

/**
 * The percent-off reward this customer can use on this bill, worked out by the
 * server. Null while there is none. Asks again when the phone or bill changes;
 * once a phone turns out to have no reward, bill changes don't ask again.
 */
export function useLoyaltyQuote({
  merchantId,
  enabled,
  phone,
  amount,
  items,
}: {
  merchantId: string
  enabled: boolean
  phone: string
  amount: string
  items: Line[]
}) {
  const [quote, setQuote] = useState<LoyaltyQuote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const phoneWithoutReward = useRef<string | null>(null)

  const amountNum = parseFloat(amount)
  const ready = enabled && /^(?:\+251|251|0)\d{9}$/.test(phone.trim()) && amountNum >= 1
  const body = ready
    ? JSON.stringify({ phone: phone.trim(), amount: amountNum, ...(items.length > 0 ? { items } : {}) })
    : null

  useEffect(() => {
    setQuote(null)
    setError(null)
    setLoading(false)
    if (!enabled) phoneWithoutReward.current = null
    if (!body || phoneWithoutReward.current === phone.trim()) return

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(`/api/merchants/${merchantId}/loyalty/quote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: controller.signal,
        })
        const data = await res.json().catch(() => ({}))
        if (controller.signal.aborted) return
        if (!res.ok) {
          setError(data.error || "Couldn't check for a reward")
        } else {
          setQuote(data.quote ?? null)
          phoneWithoutReward.current = data.quote ? null : phone.trim()
        }
      } catch {
        // Offline or replaced by a newer request: the payment works without it.
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 500)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [body, enabled, merchantId, phone])

  return { quote, error, loading }
}

/** The line under Amount: offer the reward, or show what it takes off. */
export function LoyaltyDiscountLine({
  quote,
  error,
  loading,
  applied,
  disabled,
  onAppliedChange,
}: {
  quote: LoyaltyQuote | null
  error: string | null
  loading: boolean
  applied: boolean
  disabled: boolean
  onAppliedChange: (applied: boolean) => void
}) {
  if (!quote) {
    // Keep Remove reachable: the payment is blocked while a reward is applied without an amount.
    if (applied) {
      return (
        <div className="flex items-center justify-between gap-3 text-[11px] text-slate-600">
          <p className="flex items-center gap-1.5">
            {loading && <Loader2 className="h-3 w-3 animate-spin" />}
            {error ?? (loading ? "Working out the reward…" : "The reward isn't available for this bill yet.")}
          </p>
          <button type="button" disabled={disabled} onClick={() => onAppliedChange(false)} className="shrink-0 font-bold underline">
            Remove reward
          </button>
        </div>
      )
    }
    if (error) return <p className="text-[11px] text-rose-700">Loyalty reward: {error}</p>
    return null
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2" aria-live="polite">
      <div className="min-w-0 text-[11px] text-amber-900">
        {applied ? (
          <>
            <p className="text-sm font-bold">Customer pays {etb(quote.amount)} ETB</p>
            <p>
              <span className="line-through">{etb(quote.originalAmount)}</span> · {quote.percent}% loyalty reward,{" "}
              {etb(quote.discountAmount)} ETB off
            </p>
          </>
        ) : (
          <p className="flex items-center gap-1.5">
            <Award className="h-3.5 w-3.5 shrink-0" />
            {quote.percent}% loyalty reward available: {etb(quote.discountAmount)} ETB off
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAppliedChange(!applied)}
        className="shrink-0 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
      >
        {applied ? "Remove" : "Apply reward"}
      </button>
    </div>
  )
}

type LoyaltyInfo = { percent?: number; originalAmount?: number; discountAmount?: number } | null | undefined

/** Small text beside a discounted payment's amount in transaction lists. */
export function LoyaltyDiscountNote({ loyalty }: { loyalty: LoyaltyInfo }) {
  if (!loyalty?.discountAmount || !loyalty.originalAmount) return null
  return (
    <p className="text-[10px] font-normal text-[#754319]/70">
      <span className="line-through">{etb(loyalty.originalAmount)}</span> · {loyalty.percent}% reward, {etb(loyalty.discountAmount)} off
    </p>
  )
}
