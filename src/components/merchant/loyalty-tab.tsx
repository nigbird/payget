"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useToast } from "@/hooks/use-toast"
import { LOYALTY_NOTIFY_MAX, LOYALTY_PERCENT_MAX, LOYALTY_PERCENT_MIN, LOYALTY_REWARD_ITEMS_MAX, LOYALTY_TARGET_MAX, LOYALTY_TARGET_MIN, type LoyaltyGoal, type LoyaltyRewardKind } from "@/lib/loyalty/rules"

type Props = { merchantId: string; canManage: boolean }

type Program = {
  id: string
  name: string
  goalType: LoyaltyGoal
  targetVisits: number
  minAmount: number | null
  closedWeekdays: number[]
  rewardType: LoyaltyRewardKind
  discountPercent: number | null
  maxDiscount: number | null
  rewardAnyItem: boolean
  rewardItemIds: string[]
  notifyWhenRemaining: number | null
  rewardValidDays: number | null
  redemptionCountsAsVisit: boolean
  status: "ACTIVE" | "PAUSED" | "ENDED"
  activatedAt: string
  stats: { customers: number; rewardsAvailable: number; rewardsRedeemed: number; rewardsExpired: number; redeemedValue: number }
}

type CatalogItem = { id: string; name: string; price: number; currency: string; isActive: boolean }

type Form = {
  name: string
  goalType: LoyaltyGoal
  targetVisits: string
  minAmount: string
  closedWeekdays: number[]
  rewardType: LoyaltyRewardKind
  discountPercent: string
  maxDiscount: string
  rewardAnyItem: boolean
  rewardItemIds: string[]
  /** Visits left, or "off". */
  notifyWhenRemaining: string
  rewardValidDays: string
  redemptionCountsAsVisit: boolean
}

const ITEMS_PER_PAGE = 8

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
/** Shown Monday first; the stored numbers stay 0 = Sunday. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const closedDaysText = (days: number[]) => WEEK_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAYS[d]).join(", ")
/** More free items than this are counted instead of named. */
const MAX_NAMED_ITEMS = 3

const EMPTY_FORM: Form = {
  name: "",
  goalType: "CONSECUTIVE_DAYS",
  targetVisits: "10",
  minAmount: "",
  closedWeekdays: [],
  rewardType: "FREE_ITEM",
  discountPercent: "",
  maxDiscount: "",
  rewardAnyItem: false,
  rewardItemIds: [],
  notifyWhenRemaining: "3",
  rewardValidDays: "30",
  redemptionCountsAsVisit: false,
}

function formFromProgram(p: Program): Form {
  return {
    name: p.name,
    goalType: p.goalType,
    targetVisits: String(p.targetVisits),
    minAmount: p.minAmount == null ? "" : String(p.minAmount),
    closedWeekdays: p.closedWeekdays,
    rewardType: p.rewardType,
    discountPercent: p.discountPercent == null ? "" : String(p.discountPercent),
    maxDiscount: p.maxDiscount == null ? "" : String(p.maxDiscount),
    rewardAnyItem: p.rewardAnyItem,
    rewardItemIds: p.rewardItemIds,
    notifyWhenRemaining: p.notifyWhenRemaining == null ? "off" : String(p.notifyWhenRemaining),
    rewardValidDays: p.rewardValidDays == null ? "" : String(p.rewardValidDays),
    redemptionCountsAsVisit: p.redemptionCountsAsVisit,
  }
}

const visitsLeft = (n: number) => `When ${n} visit${n === 1 ? " is" : "s are"} left`

const etb = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} ETB`

export function LoyaltyTab({ merchantId, canManage }: Props) {
  const { toast } = useToast()
  const [program, setProgram] = useState<Program | null>(null)
  const [items, setItems] = useState<CatalogItem[]>([])
  const [form, setForm] = useState<Form>(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  /** A running program shows as a summary until Edit is pressed. */
  const [editing, setEditing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadFailed(false)
    try {
      const [programRes, itemsRes] = await Promise.all([
        fetch(`/api/merchants/${merchantId}/loyalty/program`),
        fetch(`/api/merchants/${merchantId}/items`),
      ])
      if (!programRes.ok) throw new Error()
      const { program: p } = (await programRes.json()) as { program: Program | null }
      setProgram(p)
      setForm(p ? formFromProgram(p) : EMPTY_FORM)
      if (itemsRes.ok) {
        const data = await itemsRes.json()
        setItems(((data.items ?? []) as CatalogItem[]).filter((i) => i.currency === "ETB"))
      }
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [merchantId])

  useEffect(() => {
    load()
  }, [load])

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }))

  const activeItems = useMemo(() => items.filter((i) => i.isActive), [items])
  const goalLocked = !!program && program.stats.customers > 0
  const target = Number(form.targetVisits)
  const chosenNames = form.rewardItemIds.map((id) => items.find((i) => i.id === id)?.name).filter(Boolean)
  const freeItemText = form.rewardAnyItem
    ? "1 free item of the customer's choice"
    : chosenNames.length > MAX_NAMED_ITEMS
      ? `1 free item from ${chosenNames.length} choices`
      : chosenNames.length > 0
        ? `1 free ${chosenNames.join(" or ")}`
        : ""
  const percent = Number(form.discountPercent)
  const isPercent = form.rewardType === "PERCENT_DISCOUNT"
  const rewardText = isPercent
    ? percent > 0
      ? `${percent}% off one payment${form.maxDiscount ? ` (up to ${etb(Number(form.maxDiscount))})` : ""}`
      : ""
    : freeItemText

  // "3 visits left" means nothing for a goal of 3, so offer only what fits the goal.
  const maxNotify = Math.min(LOYALTY_NOTIFY_MAX, Math.max(1, (Math.trunc(target) || 0) - 1))
  const notifyValue = form.notifyWhenRemaining === "off" ? "off" : String(Math.min(Number(form.notifyWhenRemaining), maxNotify))

  const toBody = () => ({
    name: form.name.trim(),
    goalType: form.goalType,
    targetVisits: Math.trunc(target),
    minAmount: form.minAmount.trim() === "" ? null : Number(form.minAmount),
    closedWeekdays: form.closedWeekdays,
    rewardType: form.rewardType,
    discountPercent: isPercent ? percent : null,
    maxDiscount: isPercent && form.maxDiscount.trim() !== "" ? Number(form.maxDiscount) : null,
    rewardAnyItem: !isPercent && form.rewardAnyItem,
    rewardItemIds: isPercent || form.rewardAnyItem ? [] : form.rewardItemIds,
    notifyWhenRemaining: notifyValue === "off" ? null : Number(notifyValue),
    rewardValidDays: form.rewardValidDays.trim() === "" ? null : Math.trunc(Number(form.rewardValidDays)),
    redemptionCountsAsVisit: form.redemptionCountsAsVisit,
  })

  const validationError = (): string | null => {
    if (form.name.trim().length < 2) return "Give the program a name."
    if (!Number.isInteger(target) || target < LOYALTY_TARGET_MIN || target > LOYALTY_TARGET_MAX)
      return `Visits needed must be between ${LOYALTY_TARGET_MIN} and ${LOYALTY_TARGET_MAX}.`
    if (form.minAmount.trim() !== "" && !(Number(form.minAmount) >= 0)) return "Enter a valid minimum amount."
    if (form.rewardValidDays.trim() !== "" && !(Number(form.rewardValidDays) >= 1)) return "Enter how many days a reward stays valid."
    if (isPercent && !(percent >= LOYALTY_PERCENT_MIN && percent <= LOYALTY_PERCENT_MAX))
      return `Percent off must be between ${LOYALTY_PERCENT_MIN} and ${LOYALTY_PERCENT_MAX}.`
    if (isPercent && form.maxDiscount.trim() !== "" && !(Number(form.maxDiscount) >= 1)) return "Enter a valid maximum discount."
    if (!isPercent && !form.rewardAnyItem && form.rewardItemIds.length === 0) return "Choose at least one free item."
    if (form.closedWeekdays.length > 6) return "At least one day must be open."
    return null
  }

  const send = async (method: "POST" | "PATCH", body: Record<string, unknown>, success: string) => {
    setSaving(true)
    try {
      const url =
        method === "POST"
          ? `/api/merchants/${merchantId}/loyalty/program`
          : `/api/merchants/${merchantId}/loyalty/program/${program!.id}`
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to save")
      const next = data.program as Program
      if (next.status === "ENDED") {
        setProgram(null)
        setForm(EMPTY_FORM)
      } else {
        setProgram(next)
        setForm(formFromProgram(next))
      }
      setEditing(false)
      toast({ description: success })
    } catch (e) {
      toast({ variant: "destructive", title: "Couldn't save", description: e instanceof Error ? e.message : "Try again" })
    } finally {
      setSaving(false)
    }
  }

  const save = () => {
    const error = validationError()
    if (error) {
      toast({ variant: "destructive", title: error })
      return
    }
    const body: Record<string, unknown> = toBody()
    if (program && goalLocked) {
      delete body.goalType
      delete body.targetVisits
    }
    send(program ? "PATCH" : "POST", body, program ? "Loyalty program saved" : "Loyalty program started")
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-[#754319]" />
      </div>
    )
  }

  // Never fall through to the empty form: it would look as if the program were gone.
  if (loadFailed) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm font-medium text-[#5b371f]">Couldn't load the loyalty program</p>
        <p className="mt-1 text-sm text-[#754319]/70">Nothing has been changed. Try again in a moment.</p>
        <Button size="sm" variant="outline" className="mt-4" onClick={load}>
          Try again
        </Button>
      </div>
    )
  }

  const disabled = !canManage || saving

  if (!program && !canManage) {
    return <p className="py-8 text-center text-sm text-[#754319]/70">There is no loyalty program running.</p>
  }

  const startEdit = () => {
    if (!program) return
    // Items since removed from the catalog can't be saved again, so leave them out.
    const active = new Set(activeItems.map((i) => i.id))
    setForm({ ...formFromProgram(program), rewardItemIds: program.rewardItemIds.filter((id) => active.has(id)) })
    setEditing(true)
  }

  return (
    <div className="stack-y-6">
      {program && !editing && (
        <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
          <CardContent className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <p className="truncate font-semibold text-[#5b371f]">{program.name}</p>
                <Badge
                  variant="outline"
                  className={program.status === "ACTIVE" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "text-[#754319]/70"}
                >
                  {program.status === "ACTIVE" ? "Running" : "Paused"}
                </Badge>
              </div>
              {canManage && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={saving} onClick={startEdit}>
                    Edit
                  </Button>
                  {program.status === "ACTIVE" ? (
                    <Button size="sm" variant="outline" disabled={saving} onClick={() => send("PATCH", { status: "PAUSED" }, "Program paused")}>
                      Pause
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={saving} onClick={() => send("PATCH", { status: "ACTIVE" }, "Program resumed")}>
                      Resume
                    </Button>
                  )}
                  <Button size="sm" variant="outline" className="text-red-700 hover:text-red-700" disabled={saving} onClick={() => setConfirmEnd(true)}>
                    End
                  </Button>
                </div>
              )}
            </div>

            <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-[#754319]/10 pt-4 text-sm sm:grid-cols-2">
              <Fact label="Goal" value={`Pay on ${program.targetVisits} ${program.goalType === "CONSECUTIVE_DAYS" ? "days in a row" : "different days"}`} />
              <Fact label="Reward" value={rewardText || "Not set"} />
              <Fact label="Minimum payment" value={program.minAmount ? etb(program.minAmount) : "Any amount"} />
              <Fact label="Reward valid for" value={program.rewardValidDays ? `${program.rewardValidDays} days` : "Never expires"} />
              {program.goalType === "CONSECUTIVE_DAYS" && (
                <Fact label="Closed days" value={closedDaysText(program.closedWeekdays) || "None"} />
              )}
              <Fact
                label="Customer SMS"
                value={program.notifyWhenRemaining ? `${visitsLeft(program.notifyWhenRemaining)}, and when earned` : "When the reward is earned"}
              />
              <Fact
                label="So far"
                value={`${program.stats.customers} customers, ${program.stats.rewardsAvailable} rewards waiting, ${program.stats.rewardsRedeemed} given (${etb(program.stats.redeemedValue)})`}
              />
            </dl>
          </CardContent>
        </Card>
      )}

      {(!program || editing) && (
      <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
        <CardHeader className="p-4 pb-2 sm:p-6 sm:pb-2">
          <CardTitle className="text-lg text-[#5b371f]">{program ? "Edit program" : "Start a loyalty program"}</CardTitle>
          <p className="text-sm text-[#754319]/70">
            Reward customers who keep coming back. Visits are counted from NibTera payments, once per day.
          </p>
        </CardHeader>
        <CardContent className="stack-y-6 p-4 pt-2 sm:p-6 sm:pt-2">
          <div className="stack-y-2">
            <Label htmlFor="loyalty-name">Program name</Label>
            <Input
              id="loyalty-name"
              value={form.name}
              maxLength={80}
              placeholder="e.g. Visit 10 days, get 1 free"
              disabled={disabled}
              onChange={(e) => set("name", e.target.value)}
            />
          </div>

          <div className="stack-y-2">
            <Label>Goal</Label>
            <RadioGroup
              value={form.goalType}
              onValueChange={(v) => set("goalType", v as LoyaltyGoal)}
              disabled={disabled || goalLocked}
              className="grid gap-2 sm:grid-cols-2"
            >
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#754319]/15 bg-white p-3">
                <RadioGroupItem value="CONSECUTIVE_DAYS" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-[#5b371f]">Days in a row</span>
                  <span className="block text-xs text-[#754319]/70">A missed open day starts the count again.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#754319]/15 bg-white p-3">
                <RadioGroupItem value="VISIT_DAYS" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-[#5b371f]">Visit days in total</span>
                  <span className="block text-xs text-[#754319]/70">Any days; they don't need to be in a row.</span>
                </span>
              </label>
            </RadioGroup>
            {goalLocked && (
              <p className="text-xs text-[#754319]/70">
                The goal is fixed because customers already have progress. End this program to start one with a different goal.
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="stack-y-2">
              <Label htmlFor="loyalty-target">Visits needed for a reward</Label>
              <Input
                id="loyalty-target"
                type="number"
                inputMode="numeric"
                min={LOYALTY_TARGET_MIN}
                max={LOYALTY_TARGET_MAX}
                value={form.targetVisits}
                disabled={disabled || goalLocked}
                onChange={(e) => set("targetVisits", e.target.value)}
              />
            </div>
            <div className="stack-y-2">
              <Label htmlFor="loyalty-min">Minimum payment to count (ETB, optional)</Label>
              <Input
                id="loyalty-min"
                type="number"
                inputMode="decimal"
                min={0}
                placeholder="Any amount"
                value={form.minAmount}
                disabled={disabled}
                onChange={(e) => set("minAmount", e.target.value)}
              />
            </div>
          </div>

          {form.goalType === "CONSECUTIVE_DAYS" && (
            <div className="stack-y-2">
              <Label>Days you are closed</Label>
              <p className="text-xs text-[#754319]/70">
                Tap a day to mark it closed. Closed days never break a customer's run.
              </p>
              <div className="grid max-w-xl grid-cols-7 gap-1.5 sm:gap-2">
                {WEEK_ORDER.map((day) => {
                  const closed = form.closedWeekdays.includes(day)
                  return (
                    <button
                      key={day}
                      type="button"
                      disabled={disabled}
                      aria-pressed={closed}
                      aria-label={`${WEEKDAYS[day]}, ${closed ? "closed" : "open"}`}
                      onClick={() =>
                        set("closedWeekdays", closed ? form.closedWeekdays.filter((d) => d !== day) : [...form.closedWeekdays, day])
                      }
                      style={{ borderRadius: 12 }}
                      className={`flex flex-col items-center border py-2 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#f8b513] disabled:opacity-60 ${
                        closed
                          ? "border-[#754319] bg-[#754319] text-white"
                          : "border-[#754319]/20 bg-white text-[#5b371f] hover:border-[#754319]/50 hover:bg-[#fdf6e7]"
                      }`}
                    >
                      <span className="text-sm font-medium">{WEEKDAYS[day]}</span>
                      <span className={`text-[11px] ${closed ? "font-semibold text-white" : "text-[#754319]/70"}`}>
                        {closed ? "Closed" : "Open"}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="stack-y-2">
            <Label>Reward</Label>
            <RadioGroup
              value={form.rewardType}
              onValueChange={(v) => set("rewardType", v as LoyaltyRewardKind)}
              disabled={disabled}
              className="grid gap-2 sm:grid-cols-2"
            >
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#754319]/15 bg-white p-3">
                <RadioGroupItem value="FREE_ITEM" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-[#5b371f]">Free item</span>
                  <span className="block text-xs text-[#754319]/70">One item from your catalog, at no charge.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#754319]/15 bg-white p-3">
                <RadioGroupItem value="PERCENT_DISCOUNT" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-[#5b371f]">Percent off</span>
                  <span className="block text-xs text-[#754319]/70">A discount on one payment.</span>
                </span>
              </label>
            </RadioGroup>
            {program && program.stats.rewardsAvailable > 0 && (
              <p className="text-xs text-[#754319]/70">Changes apply to rewards earned from now on. Rewards already earned keep their type and percent.</p>
            )}
          </div>

          {isPercent && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="stack-y-2">
                <Label htmlFor="loyalty-percent">Percent off</Label>
                <Input
                  id="loyalty-percent"
                  type="number"
                  inputMode="decimal"
                  min={LOYALTY_PERCENT_MIN}
                  max={LOYALTY_PERCENT_MAX}
                  placeholder="e.g. 20"
                  value={form.discountPercent}
                  disabled={disabled}
                  onChange={(e) => set("discountPercent", e.target.value)}
                />
              </div>
              <div className="stack-y-2">
                <Label htmlFor="loyalty-max">Maximum discount (ETB, optional)</Label>
                <Input
                  id="loyalty-max"
                  type="number"
                  inputMode="decimal"
                  min={1}
                  placeholder="No maximum"
                  value={form.maxDiscount}
                  disabled={disabled}
                  onChange={(e) => set("maxDiscount", e.target.value)}
                />
              </div>
            </div>
          )}

          {!isPercent && <div className="stack-y-2">
            <Label>Which item is free?</Label>
            {activeItems.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#754319]/25 p-4 text-sm text-[#754319]/70">
                Add your products or services in the Items tab first, then choose the free item here.
              </p>
            ) : (
              <>
                <RadioGroup
                  value={form.rewardAnyItem ? "any" : "chosen"}
                  onValueChange={(v) => set("rewardAnyItem", v === "any")}
                  disabled={disabled}
                  className="flex flex-wrap gap-x-6 gap-y-2"
                >
                  <label className="flex cursor-pointer items-center gap-2 py-1 text-sm text-[#5b371f]">
                    <RadioGroupItem value="any" /> Any item
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 py-1 text-sm text-[#5b371f]">
                    <RadioGroupItem value="chosen" /> Only items I choose
                  </label>
                </RadioGroup>
                {form.rewardAnyItem ? (
                  <p className="text-xs text-[#754319]/70">
                    The customer can take any one active item, including items you add later. The most expensive now is{" "}
                    {etb(Math.max(...activeItems.map((i) => i.price)))}.
                  </p>
                ) : (
                  <ItemPicker
                    items={activeItems}
                    selected={form.rewardItemIds}
                    disabled={disabled}
                    onChange={(ids) => set("rewardItemIds", ids)}
                  />
                )}
              </>
            )}
          </div>}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="stack-y-2">
              <Label htmlFor="loyalty-valid">Reward valid for (days, optional)</Label>
              <Input
                id="loyalty-valid"
                type="number"
                inputMode="numeric"
                min={1}
                placeholder="Never expires"
                value={form.rewardValidDays}
                disabled={disabled}
                onChange={(e) => set("rewardValidDays", e.target.value)}
              />
            </div>
            {!isPercent && <div className="flex items-center justify-between gap-4 rounded-xl border border-[#754319]/15 bg-white p-3">
              <div>
                <p className="text-sm font-medium text-[#5b371f]">Reward day counts as a visit</p>
                <p className="text-xs text-[#754319]/70">The day the free item is given counts towards the next reward.</p>
              </div>
              <Switch
                checked={form.redemptionCountsAsVisit}
                disabled={disabled}
                onCheckedChange={(v) => set("redemptionCountsAsVisit", v)}
              />
            </div>}
          </div>

          <div className="stack-y-2">
            <Label htmlFor="loyalty-notify">SMS when the customer is close to the reward</Label>
            <Select value={notifyValue} onValueChange={(v) => set("notifyWhenRemaining", v)} disabled={disabled}>
              <SelectTrigger id="loyalty-notify" className="sm:max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: maxNotify }, (_, i) => i + 1).map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {visitsLeft(n)}
                  </SelectItem>
                ))}
                <SelectItem value="off">Don't send</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-[#754319]/70">
              Sent once, right after the payment. When a customer earns the reward, an SMS is always sent by default.
            </p>
          </div>

          {target >= LOYALTY_TARGET_MIN && rewardText && (
            <p className="rounded-xl bg-[#fdf6e7] p-4 text-sm text-[#5b371f]">
              <span className="font-semibold">Preview: </span>
              Pay on {target} {form.goalType === "CONSECUTIVE_DAYS" ? "days in a row" : "different days"}
              {form.minAmount ? ` (at least ${etb(Number(form.minAmount))} each)` : ""} → get {rewardText}
              {form.rewardValidDays ? `, valid for ${form.rewardValidDays} days` : ""}.
            </p>
          )}

          <div className="flex justify-end gap-2">
            {program && (
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setForm(formFromProgram(program))
                  setEditing(false)
                }}
              >
                Cancel
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={saving || (!isPercent && activeItems.length === 0)}>
              {saving && <Loader2 className="animate-spin" />}
              {program ? "Save" : "Start program"}
            </Button>
          </div>
        </CardContent>
      </Card>
      )}

      <AlertDialog open={confirmEnd} onOpenChange={setConfirmEnd}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>End this loyalty program?</AlertDialogTitle>
            <AlertDialogDescription>
              Visits stop counting and customers' progress is closed. Rewards already earned can still be used until they
              expire. This can't be undone, but you can start a new program afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep running</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-700 hover:bg-red-800"
              onClick={() => send("PATCH", { status: "ENDED" }, "Program ended")}
            >
              End program
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-[#754319]/70">{label}</dt>
      <dd className="text-[#5b371f]">{value}</dd>
    </div>
  )
}

/** Searchable, paged catalog list, with a Selected view to review the choices however many there are. */
function ItemPicker({
  items,
  selected,
  disabled,
  onChange,
}: {
  items: CatalogItem[]
  selected: string[]
  disabled: boolean
  onChange: (ids: string[]) => void
}) {
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(0)
  const [view, setView] = useState<"all" | "selected">("all")

  const query = search.trim().toLowerCase()
  const matches = items.filter(
    (i) => (view === "all" || selected.includes(i.id)) && (!query || i.name.toLowerCase().includes(query))
  )
  const pageCount = Math.max(1, Math.ceil(matches.length / ITEMS_PER_PAGE))
  const safePage = Math.min(page, pageCount - 1)
  const visible = matches.slice(safePage * ITEMS_PER_PAGE, (safePage + 1) * ITEMS_PER_PAGE)
  const full = selected.length >= LOYALTY_REWARD_ITEMS_MAX

  return (
      <div className="rounded-xl border border-[#754319]/15 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#754319]/10 p-2">
          <div className="relative min-w-40 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#754319]/50" />
            <Input
              type="search"
              aria-label="Search items"
              placeholder="Search items"
              value={search}
              disabled={disabled}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(0)
              }}
              className="h-9 pl-9"
            />
          </div>
          <div className="flex gap-1" role="group" aria-label="Items to show">
            {(["all", "selected"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => {
                  setView(v)
                  setPage(0)
                }}
                className={`h-9 rounded-lg px-3 text-xs font-medium ${
                  view === v ? "bg-[#fdf1d4] text-[#5b371f]" : "text-[#754319]/70 hover:bg-[#fdf6e7]"
                }`}
              >
                {v === "all" ? "All" : `Selected (${selected.length})`}
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <p className="p-4 text-sm text-[#754319]/70">{query ? "No items match your search." : "No items selected yet."}</p>
        ) : (
          <div className="grid gap-x-4 p-2 sm:grid-cols-2">
            {visible.map((item) => {
              const checked = selected.includes(item.id)
              return (
                <label key={item.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-[#fdf6e7]">
                  <Checkbox
                    checked={checked}
                    disabled={disabled || (!checked && full)}
                    onCheckedChange={(v) => onChange(v ? [...selected, item.id] : selected.filter((id) => id !== item.id))}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-[#5b371f]">{item.name}</span>
                  <span className="shrink-0 text-xs text-[#754319]/70">{etb(item.price)}</span>
                </label>
              )
            })}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-[#754319]/10 px-3 py-1.5 text-xs text-[#754319]/70">
          <span className="flex min-h-8 items-center">
            {full ? `${LOYALTY_REWARD_ITEMS_MAX} selected, the maximum. For more, use Any item.` : `${selected.length} selected`}
          </span>
          {pageCount > 1 && (
            <div className="flex items-center gap-1">
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Previous page" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                <ChevronLeft />
              </Button>
              Page {safePage + 1} of {pageCount}
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Next page" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)}>
                <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      </div>
  )
}
