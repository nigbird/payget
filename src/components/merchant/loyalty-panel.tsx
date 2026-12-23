"use client"

import { useCallback, useEffect, useState } from "react"
import { Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { LOYALTY_CLOSE_THRESHOLD } from "@/lib/loyalty/rules"

type Props = {
  merchantId: string
  /** Changes when a payment arrives or settles; the panel reloads then. */
  refreshKey: string
  /** Called after a reward is redeemed, so the dashboard shows the new record. */
  onRedeemed: () => void
}

type Summary = {
  program: { id: string; name: string; status: "ACTIVE" | "PAUSED"; goalType: string; targetVisits: number } | null
  close: { customer: string; count: number; remaining: number; visitedToday: boolean; lastVisitDate: string | null }[]
  rewards: { customer: string; earnedAt: string; expiresAt: string | null }[]
  redeemedToday: number
}

type Lookup = {
  customer: string
  program: { name: string; status: string; goalType: string; targetVisits: number } | null
  progress: { count: number; target: number; lastVisitDate: string | null; visitedToday: boolean; rewardsEarned: number } | null
  rewards: { id: string; programName: string; rewardType: "FREE_ITEM" | "PERCENT_DISCOUNT"; discountPercent: number | null; maxDiscount: number | null; earnedAt: string; expiresAt: string | null; items: { id: string; name: string; price: number }[] }[]
}

const SEARCH_ITEMS_OVER = 6

const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })

/**
 * Loyalty on the dashboard: who is close to a reward, rewards waiting, and the
 * Check reward flow. Renders nothing for merchants without a loyalty program or
 * outstanding rewards.
 */
export function LoyaltyPanel({ merchantId, refreshKey, onRedeemed }: Props) {
  const { toast } = useToast()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/merchants/${merchantId}/loyalty/customers`)
      if (res.ok) setSummary(await res.json())
    } catch {
      // The panel is an extra; the dashboard works without it.
    }
  }, [merchantId])

  useEffect(() => {
    load()
    // Visits are counted just after a payment settles, so look again shortly after.
    const timer = setTimeout(load, 4000)
    return () => clearTimeout(timer)
  }, [load, refreshKey])

  if (!summary || (!summary.program && summary.rewards.length === 0)) return null

  return (
    <section className="mt-4">
      <Card className="rounded-3xl border-amber-200/30 bg-white/80 shadow-xl backdrop-blur-xs">
        <CardContent className="px-4 py-3 sm:px-5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[#5b371f]">Loyalty</h2>
                {summary.program?.status === "PAUSED" && <Badge variant="secondary">Paused</Badge>}
              </div>
              <p className="truncate text-xs text-[#754319]/70">
                {summary.program ? summary.program.name : "Program ended. Rewards already earned can still be used."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="shrink-0 rounded-md px-2 py-2 text-sm font-medium text-[#754319] underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#f8b513]/40"
            >
              Check reward
            </button>
          </div>

          {(summary.close.length > 0 || summary.rewards.length > 0) && (
            <div className="mt-3 grid gap-x-8 gap-y-3 border-t border-[#754319]/10 pt-3 md:grid-cols-2">
              {summary.rewards.length > 0 && (
                <CustomerList
                  title="Reward ready"
                  rows={summary.rewards.map((r) => ({
                    customer: r.customer,
                    detail: r.expiresAt ? `Use by ${formatDate(r.expiresAt)}` : `Earned ${formatDate(r.earnedAt)}`,
                  }))}
                />
              )}
              {summary.close.length > 0 && (
                <CustomerList
                  title={`${LOYALTY_CLOSE_THRESHOLD} visits or fewer to go`}
                  rows={summary.close.map((c) => ({
                    customer: c.customer,
                    detail: `${c.count} of ${summary.program?.targetVisits ?? ""}, ${c.remaining} to go`,
                  }))}
                />
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <RedeemDialog
        merchantId={merchantId}
        open={open}
        onOpenChange={setOpen}
        onRedeemed={(itemName) => {
          toast({ description: `Free item saved: ${itemName}` })
          onRedeemed()
          load()
        }}
      />
    </section>
  )
}

function CustomerList({ title, rows }: { title: string; rows: { customer: string; detail: string }[] }) {
  return (
    <div>
      <p className="text-xs font-medium text-[#754319]/70">
        {title} ({rows.length})
      </p>
      <ul className="max-h-40 overflow-y-auto">
        {rows.map((r, i) => (
          <li key={i} className="flex items-center justify-between gap-3 py-1.5 text-sm text-[#5b371f]">
            <span>{r.customer}</span>
            <span className="text-xs text-[#754319]/70">{r.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function RedeemDialog({
  merchantId,
  open,
  onOpenChange,
  onRedeemed,
}: {
  merchantId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onRedeemed: (itemName: string) => void
}) {
  const { toast } = useToast()
  const [phone, setPhone] = useState("")
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [rewardId, setRewardId] = useState<string>("")
  const [itemId, setItemId] = useState<string>("")
  const [itemSearch, setItemSearch] = useState("")
  const [busy, setBusy] = useState<"lookup" | "redeem" | null>(null)

  const reset = () => {
    setPhone("")
    setLookup(null)
    setRewardId("")
    setItemId("")
    setItemSearch("")
  }

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`/api/merchants/${merchantId}/loyalty/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || "Something went wrong")
    return data
  }

  const find = async () => {
    setBusy("lookup")
    try {
      const data = (await post("lookup", { phone })) as Lookup
      setLookup(data)
      const first = data.rewards.find((r) => r.rewardType === "FREE_ITEM")
      setRewardId(first?.id ?? "")
      setItemId(first?.items.length === 1 ? first.items[0].id : "")
    } catch (e) {
      setLookup(null)
      toast({ variant: "destructive", title: e instanceof Error ? e.message : "Lookup failed" })
    } finally {
      setBusy(null)
    }
  }

  const redeem = async () => {
    setBusy("redeem")
    try {
      const data = await post("redeem", { phone, rewardId, itemId })
      onRedeemed(data.itemName)
      reset()
      onOpenChange(false)
    } catch (e) {
      toast({ variant: "destructive", title: e instanceof Error ? e.message : "Couldn't save the free item" })
      // The reward may have just been used elsewhere: show the current state.
      find()
    } finally {
      setBusy(null)
    }
  }

  const reward = lookup?.rewards.find((r) => r.id === rewardId)
  const shownItems = (reward?.items ?? []).filter((i) => i.name.toLowerCase().includes(itemSearch.trim().toLowerCase()))
  const freeItems = lookup?.rewards.filter((r) => r.rewardType === "FREE_ITEM") ?? []
  const percentOff = lookup?.rewards.filter((r) => r.rewardType === "PERCENT_DISCOUNT") ?? []

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Check reward</DialogTitle>
          <DialogDescription>Enter the customer's phone number to see their visits and give them any free item they have earned.</DialogDescription>
        </DialogHeader>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (phone.trim()) find()
          }}
        >
          <Input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="09XXXXXXXX"
            value={phone}
            maxLength={20}
            onChange={(e) => {
              setPhone(e.target.value)
              setLookup(null)
            }}
          />
          <Button type="submit" variant="outline" disabled={!phone.trim() || busy !== null}>
            {busy === "lookup" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          </Button>
        </form>

        {lookup && (
          <div className="stack-y-4">
            {lookup.progress && (
              <div className="rounded-xl bg-[#fdf6e7] p-3 text-sm text-[#5b371f]">
                <p className="font-medium">
                  {lookup.customer} · {lookup.progress.count} of {lookup.progress.target}
                  {lookup.progress.visitedToday ? " · visited today" : ""}
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-white">
                  <div
                    className="h-full rounded-full bg-[#f8b513]"
                    style={{ width: `${Math.min(100, (lookup.progress.count / lookup.progress.target) * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {percentOff.map((r) => (
              <div key={r.id} className="rounded-xl border border-[#f8b513]/40 p-3 text-sm text-[#5b371f]">
                <p className="font-medium">
                  {r.discountPercent}% off one payment{r.maxDiscount ? `, up to ${r.maxDiscount} ETB` : ""}
                </p>
                <p className="mt-0.5 text-xs text-[#754319]/70">
                  To use it, request a payment with this phone number and tap Apply reward under the amount.
                </p>
              </div>
            ))}

            {lookup.rewards.length === 0 && (
              <p className="text-sm text-[#754319]/70">This customer has no reward to use yet.</p>
            )}

            {freeItems.length > 0 && (
              <>
                {freeItems.length > 1 && (
                  <p className="text-sm text-[#5b371f]">{freeItems.length} free items available. Give one at a time.</p>
                )}
                <div className="stack-y-2">
                  <Label>Free item</Label>
                  {reward && reward.items.length > 0 ? (
                    <>
                    {reward.items.length > SEARCH_ITEMS_OVER && (
                      <Input
                        type="search"
                        aria-label="Search items"
                        placeholder="Search items"
                        value={itemSearch}
                        onChange={(e) => {
                          // Never leave an item picked that the list no longer shows.
                          setItemSearch(e.target.value)
                          setItemId("")
                        }}
                        className="h-9"
                      />
                    )}
                    <RadioGroup value={itemId} onValueChange={setItemId} className="max-h-60 gap-1 overflow-y-auto">
                      {shownItems.length === 0 && <p className="py-2 text-sm text-[#754319]/70">No items match your search.</p>}
                      {shownItems.map((item) => (
                        <label
                          key={item.id}
                          className="flex cursor-pointer items-center gap-3 rounded-lg border border-[#754319]/15 px-3 py-2 hover:bg-[#fdf6e7]"
                        >
                          <RadioGroupItem value={item.id} />
                          <span className="flex-1 text-sm text-[#5b371f]">{item.name}</span>
                          <span className="text-xs text-[#754319]/60 line-through">{item.price} ETB</span>
                          <Badge className="bg-[#f8b513] text-[#5b371f] hover:bg-[#f8b513]">Free</Badge>
                        </label>
                      ))}
                    </RadioGroup>
                    </>
                  ) : (
                    <p className="text-sm text-red-700">None of this reward's items are available any more. Ask the account admin to update the program.</p>
                  )}
                  {reward?.expiresAt && (
                    <p className="text-xs text-[#754319]/60">Expires {formatDate(reward.expiresAt)}</p>
                  )}
                </div>
                <Button
                  size="sm"
                  className="w-full"
                  disabled={!itemId || busy !== null}
                  onClick={redeem}
                >
                  {busy === "redeem" && <Loader2 className="animate-spin" />}
                  Give free item
                </Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
