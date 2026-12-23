"use client"

import { use, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { format } from "date-fns"
import {
  ArrowLeft,
  Calendar as CalendarIcon,
  ChevronRight,
  Wallet,
  Clock,
  Search,
  ShieldCheck,
  Download,
  FileText,
  User as UserIcon,
  TrendingUp,
  Filter,
  CheckCircle2,
  MoreVertical,
  ChevronDown,
  Phone,
} from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DateRangePicker, formatDateRange } from "@/components/ui/date-range-picker"
import { useToast } from "@/hooks/use-toast"
import { LoyaltyDiscountNote } from "@/components/merchant/loyalty-discount"
import { Slider } from "@/components/ui/slider"
import { cn } from "@/lib/utils"
import { useAuth } from "@/lib/auth-context"
import { ADDIS_TIME_ZONE, addisDateKey, addisDayEnd, addisDayStart, localDateFromKey } from "@/lib/addis-time"
import type { Merchant, Transaction, MerchantTeamMember } from "@/lib/db"
import {
  buildSalesUserFilterOptions,
  transactionMatchesSalesUserFilter,
  findSelfTeamMember,
} from "@/lib/transaction-initiator"
import {
  formatAmount,
  formatTotals,
  paymentMethodLabel,
  sumByCurrency,
  toCurrencyTotals,
  transactionCurrency,
  type CurrencyTotal,
} from "@/lib/transaction-currency"

const nonTerminalStatuses: Transaction["status"][] = ["pending", "initiated", "awaiting_pin", "processing"]

/**
 * Customer phones reach us in whichever shape the payment entry point used —
 * "+251912345678" from the till, "251912345678" from a callback, "0912345678"
 * from a QR scan. Reducing both the stored number and the search query to the
 * bare 9-digit national number lets a merchant find a customer by phone no
 * matter which form they have it written down.
 */
const nationalPhoneDigits = (value: string | null | undefined) => {
  let digits = (value ?? "").replace(/\D/g, "")
  if (digits.startsWith("251")) digits = digits.slice(3)
  if (digits.startsWith("0")) digits = digits.slice(1)
  return digits
}

/**
 * The customer's number for a transaction: the explicit payer phone when the
 * payment carried one, otherwise the credentials phone the payment was raised
 * against. Legacy gateway rows store the placeholder "unknown" there, so those
 * are treated as having no customer phone at all.
 */
const customerPhone = (tx: Transaction) => {
  const phone = tx.payerPhone?.trim() || tx.userCredentials.phone?.trim() || ""
  if (!phone || phone.toLowerCase() === "unknown") return null
  return phone
}

/** True when the query looks like a phone number rather than an order reference. */
const isPhoneQuery = (value: string) => /^[+\d][\d\s()+-]*$/.test(value)

/** Adds `incoming` to `current`, replacing rows already present, newest first. */
const mergeTransactions = (current: Transaction[], incoming: Transaction[]) => {
  const byId = new Map(current.map((tx) => [tx.id, tx]))
  incoming.forEach((tx) => byId.set(tx.id, tx))
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  )
}

type StatusFilter = "all" | "success" | "failed" | "initiated"
type Density = "comfortable" | "compact"

/** Empty selection means "all" for every faceted filter below (item, category, main category). */
function FilterMultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyLabel = "All",
  disabledLabel = "None yet",
}: {
  label: string
  options: { value: string; label: string }[]
  selected: string[]
  onChange: (next: string[]) => void
  emptyLabel?: string
  disabledLabel?: string
}) {
  const toggle = (value: string) => {
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value])
  }

  const triggerText =
    selected.length === 0
      ? emptyLabel
      : selected.length === 1
      ? options.find((o) => o.value === selected[0])?.label ?? selected[0]
      : `${selected.length} selected`

  if (options.length === 0) {
    return (
      <Button
        type="button"
        variant="outline"
        disabled
        className="h-9 w-full justify-between rounded-lg border-slate-100 text-xs font-semibold text-slate-400"
      >
        {disabledLabel}
      </Button>
    )
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(
            "h-9 w-full justify-between rounded-lg text-xs font-semibold",
            selected.length > 0 ? "border-amber-200 bg-amber-50 text-amber-800" : "border-slate-100"
          )}
        >
          <span className="truncate">{triggerText}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 rounded-xl p-2" align="start">
        <div className="flex items-center justify-between px-1 pb-1.5">
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</span>
          {selected.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-[10px] font-bold text-amber-600 hover:text-amber-700"
            >
              Clear
            </button>
          )}
        </div>
        <div className="max-h-[220px] stack-y-0.5 overflow-auto">
          {options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 hover:bg-slate-50"
            >
              <Checkbox
                checked={selected.includes(option.value)}
                onCheckedChange={() => toggle(option.value)}
                className="rounded-[4px] data-[state=checked]:border-amber-600 data-[state=checked]:bg-amber-600"
              />
              <span className="truncate text-xs font-semibold text-slate-700">{option.label}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export default function MerchantTransactionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { toast } = useToast()
  const { user: sessionUser } = useAuth()

  const [merchant, setMerchant] = useState<Merchant | null>(null)
  /** The most recent transactions only — the server caps this list because it is polled. */
  const [latestTransactions, setLatestTransactions] = useState<Transaction[]>([])
  /** Every transaction in a picked date range, tagged with the range it was loaded for. */
  const [rangeData, setRangeData] = useState<{ key: string; rows: Transaction[] } | null>(null)
  const [rangeErrorKey, setRangeErrorKey] = useState<string | null>(null)
  const [rangeAttempt, setRangeAttempt] = useState(0)
  const [teamMembers, setTeamMembers] = useState<MerchantTeamMember[]>([])

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [search, setSearch] = useState("")
  const [salesUserFilter, setSalesUserFilter] = useState<string>("all")
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<string>("all")
  const [itemFilters, setItemFilters] = useState<string[]>([])
  const [mainCategoryFilters, setMainCategoryFilters] = useState<string[]>([])
  const [categoryFilters, setCategoryFilters] = useState<string[]>([])

  const [dateRange, setDateRange] = useState<{ from?: Date; to?: Date }>({})

  /** How far the device clock is from the server's, so "today" is right even on a device with a wrong date. */
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const todayKey = addisDateKey(Date.now() + clockOffsetMs)
  const today = useMemo(() => localDateFromKey(todayKey), [todayKey])

  const syncClock = (response: Response) => {
    const serverMs = Date.parse(response.headers.get("X-Server-Time") ?? "")
    if (Number.isNaN(serverMs)) return
    const offset = serverMs - Date.now()
    // Ignore network jitter, which would otherwise re-render on every poll.
    setClockOffsetMs((prev) => (Math.abs(prev - offset) > 5_000 ? offset : prev))
  }

  // The picked days are Addis Ababa days, whatever time zone the device is set to.
  const { fromMs, toMs, rangeKey } = useMemo(() => {
    const from = dateRange.from && addisDayStart(format(dateRange.from, "yyyy-MM-dd"))
    const to = dateRange.to && addisDayEnd(format(dateRange.to, "yyyy-MM-dd"))
    const query = new URLSearchParams()
    if (from) query.set("from", from.toISOString())
    if (to) query.set("to", to.toISOString())
    return { fromMs: from?.getTime(), toMs: to?.getTime(), rangeKey: query.toString() }
  }, [dateRange.from, dateRange.to])

  // Until the whole range has arrived, any list, total or export would be partial.
  const rangeReady = !rangeKey || rangeData?.key === rangeKey
  const rangeFailed = !rangeReady && rangeErrorKey === rangeKey
  const transactions = rangeKey && rangeData ? rangeData.rows : latestTransactions

  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => {
    const fetchMerchant = async () => {
      try {
        const response = await fetch(`/api/merchants/${id}`)
        if (response.ok) {
          const m = await response.json()
          setMerchant(m)
        }
      } catch (error) {
        console.error('Failed to fetch merchant:', error)
      }
    }

    const fetchTransactions = async () => {
      try {
        const response = await fetch(`/api/merchants/${id}/transactions`)
        if (response.ok) {
          syncClock(response)
          const txs: Transaction[] = await response.json()
          setLatestTransactions(mergeTransactions([], txs))
          // Keeps a loaded range live too; rows outside it are dropped by the date filter.
          setRangeData((prev) => prev && { ...prev, rows: mergeTransactions(prev.rows, txs) })
          return txs
        }
      } catch (error) {
        console.error('Failed to fetch transactions:', error)
      }
      return []
    }

    const fetchTeam = async () => {
      try {
        const response = await fetch(`/api/merchants/${id}/team`)
        if (response.ok) {
          const members = await response.json()
          setTeamMembers(members)
        }
      } catch (error) {
        console.error('Failed to fetch team members:', error)
      }
    }

    fetchMerchant()
    fetchTransactions()
    fetchTeam()

    const interval = setInterval(async () => {
      const txs = await fetchTransactions()
      const live = txs.some((tx: Transaction) => nonTerminalStatuses.includes(tx.status))
      if (!live) clearInterval(interval)
    }, 2500)

    return () => clearInterval(interval)
  }, [id])

  useEffect(() => {
    if (!rangeKey) return
    const controller = new AbortController()

    const loadRange = async () => {
      setRangeErrorKey(null)
      try {
        const rows: Transaction[] = []
        let cursor: string | null = null
        do {
          const query = cursor ? `${rangeKey}&cursor=${encodeURIComponent(cursor)}` : rangeKey
          const response: Response = await fetch(`/api/merchants/${id}/transactions?${query}`, {
            signal: controller.signal,
          })
          if (!response.ok) throw new Error(`Request failed with status ${response.status}`)
          rows.push(...((await response.json()) as Transaction[]))
          cursor = response.headers.get("X-Next-Cursor")
        } while (cursor)
        if (!controller.signal.aborted) setRangeData({ key: rangeKey, rows: mergeTransactions([], rows) })
      } catch (error) {
        if (controller.signal.aborted) return
        console.error('Failed to fetch transactions for date range:', error)
        setRangeErrorKey(rangeKey)
      }
    }

    // Picking a start date is usually followed at once by an end date; the pause
    // avoids loading everything since the start date in between.
    const timer = setTimeout(loadRange, 500)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [id, rangeKey, rangeAttempt])

  const isSalesUser = sessionUser?.role === "SALES"
  const selfTeamMember = useMemo(
    () => (isSalesUser && sessionUser ? findSelfTeamMember(teamMembers, sessionUser) : undefined),
    [isSalesUser, sessionUser, teamMembers]
  )
  // Plain sales users may only filter between their own transactions and QR customer
  // transactions; sales admins (and account admins) can filter across the whole team.
  const isRestrictedSalesUser = isSalesUser && selfTeamMember?.role !== "sales_admin"

  const salesUserOptions = useMemo(
    () =>
      buildSalesUserFilterOptions(
        teamMembers,
        transactions,
        isRestrictedSalesUser ? { onlyMemberId: selfTeamMember?.id } : undefined
      ),
    [teamMembers, transactions, isRestrictedSalesUser, selfTeamMember]
  )

  /**
   * Built from the transactions themselves (not the live item catalog) so a filter still
   * works for renamed or deleted items — each option's value keys on itemId when the line
   * still points at a catalog item, falling back to the snapshotted name otherwise.
   */
  const itemFilterOptions = useMemo(() => {
    const options = new Map<string, string>()
    transactions.forEach((tx) => {
      tx.items?.forEach((line) => {
        const key = line.itemId ?? `name:${line.name.toLowerCase()}`
        if (!options.has(key)) options.set(key, line.name)
      })
    })
    return Array.from(options.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [transactions])

  const itemLineKey = (line: { itemId: string | null; name: string }) =>
    line.itemId ?? `name:${line.name.toLowerCase()}`

  const mainCategoryFilterOptions = useMemo(() => {
    const names = new Set<string>()
    transactions.forEach((tx) => {
      tx.items?.forEach((line) => {
        if (line.mainCategoryName) names.add(line.mainCategoryName)
      })
    })
    return Array.from(names).sort((a, b) => a.localeCompare(b))
  }, [transactions])

  /**
   * Scoped to the selected main categories (when any are chosen) so the Category
   * dropdown never offers a combination that can't match any transaction.
   */
  const categoryFilterOptions = useMemo(() => {
    const names = new Set<string>()
    transactions.forEach((tx) => {
      tx.items?.forEach((line) => {
        if (!line.categoryName) return
        if (mainCategoryFilters.length > 0 && !mainCategoryFilters.includes(line.mainCategoryName ?? "")) return
        names.add(line.categoryName)
      })
    })
    return Array.from(names).sort((a, b) => a.localeCompare(b))
  }, [transactions, mainCategoryFilters])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const phoneQuery = isPhoneQuery(search.trim()) ? nationalPhoneDigits(search) : ""

    return transactions.filter((tx) => {
      if (statusFilter === "success" && tx.status !== "success") return false
      if (statusFilter === "failed" && tx.status !== "failed") return false
      if (statusFilter === "initiated" && !nonTerminalStatuses.includes(tx.status)) return false
      if (!transactionMatchesSalesUserFilter(tx, salesUserFilter, teamMembers)) return false
      if (paymentMethodFilter !== "all" && tx.paymentMethod !== paymentMethodFilter) return false
      if (itemFilters.length > 0 && !tx.items?.some((line) => itemFilters.includes(itemLineKey(line)))) return false
      if (mainCategoryFilters.length > 0 && !tx.items?.some((line) => line.mainCategoryName && mainCategoryFilters.includes(line.mainCategoryName))) return false
      if (categoryFilters.length > 0 && !tx.items?.some((line) => line.categoryName && categoryFilters.includes(line.categoryName))) return false

      const txMs = new Date(tx.timestamp).getTime()
      if (fromMs !== undefined && txMs < fromMs) return false
      if (toMs !== undefined && txMs > toMs) return false

      if (q) {
        const orderText = `${tx.transactionReference} ${tx.description} ${tx.serviceDescription}`.toLowerCase()
        const customerText = `${tx.payerPhone ?? ""} ${tx.userCredentials.phone}`.toLowerCase()
        const matchesPhone =
          phoneQuery.length >= 3 &&
          [tx.payerPhone, tx.userCredentials.phone].some((phone) => {
            const digits = nationalPhoneDigits(phone)
            return digits.length > 0 && digits.includes(phoneQuery)
          })
        if (!orderText.includes(q) && !customerText.includes(q) && !matchesPhone) return false
      }

      return true
    })
  }, [transactions, fromMs, toMs, search, statusFilter, salesUserFilter, paymentMethodFilter, itemFilters, mainCategoryFilters, categoryFilters, teamMembers])

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))

  const filteredSuccessCount = useMemo(
    () => filtered.filter((tx) => tx.status === "success").length,
    [filtered]
  )

  /**
   * A merchant can raise birr payments over core banking and card payments
   * through the gateway from the same dashboard, so the currency is a property
   * of each transaction rather than of the page.
   */
  const currencyOf = (tx: Transaction) => transactionCurrency(tx, merchant)

  const filteredTotalsReceived = useMemo(
    () =>
      sumByCurrency(
        filtered.filter((tx) => tx.status === "success"),
        (tx) => transactionCurrency(tx, merchant),
        (tx) => tx.amount
      ),
    [filtered, merchant]
  )

  /** Only the methods this merchant has actually been paid through, in a fixed order. */
  const paymentMethodOptions = useMemo(() => {
    const used = new Set(transactions.map((tx) => tx.paymentMethod))
    return (["BANK", "MPGS", "YAGOUT", "TELEBIRR", "LOYALTY_REWARD"] as const)
      .filter((method) => used.has(method))
      .map((method) => ({ value: method, label: paymentMethodLabel(method) }))
  }, [transactions])

  const hasActiveFilters =
    statusFilter !== "all" ||
    salesUserFilter !== "all" ||
    paymentMethodFilter !== "all" ||
    itemFilters.length > 0 ||
    mainCategoryFilters.length > 0 ||
    categoryFilters.length > 0 ||
    !!dateRange.from ||
    !!dateRange.to ||
    search.trim().length > 0

  const dateRangeLabel = useMemo(() => formatDateRange(dateRange, today), [dateRange.from, dateRange.to, today])

  /** With nothing filtered, the summary cards default to today rather than every transaction ever recorded. */
  const todayScope = useMemo(() => {
    const startMs = addisDayStart(todayKey).getTime()
    const endMs = addisDayEnd(todayKey).getTime()
    return transactions.filter((tx) => {
      const ms = new Date(tx.timestamp).getTime()
      return ms >= startMs && ms <= endMs
    })
  }, [transactions, todayKey])

  const summaryCardsScope = hasActiveFilters ? filtered : todayScope

  // Whichever of item/category/main category is chosen, the summary drills
  // down to just the item lines matching all of them, so "Coffee" shows units
  // and revenue for coffee specifically rather than the whole order it rode in on.
  const isItemDrilldown = itemFilters.length > 0 || categoryFilters.length > 0 || mainCategoryFilters.length > 0
  const lineMatchesItemFilters = (line: { itemId: string | null; name: string; categoryName: string | null; mainCategoryName: string | null }) => {
    if (itemFilters.length > 0 && !itemFilters.includes(itemLineKey(line))) return false
    if (categoryFilters.length > 0 && !(line.categoryName && categoryFilters.includes(line.categoryName))) return false
    if (mainCategoryFilters.length > 0 && !(line.mainCategoryName && mainCategoryFilters.includes(line.mainCategoryName))) return false
    return true
  }

  /** "Coffee" for one pick, "Coffee, Bread, Coca" for several — used for every multi-select filter's summary label. */
  const labelForSelection = (selected: string[], options: { value: string; label: string }[]) => {
    if (selected.length === 0) return null
    return selected.map((value) => options.find((o) => o.value === value)?.label ?? value).join(", ")
  }

  const todayLabel = useMemo(
    () => today.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }),
    [today]
  )

  const mainCategoryOptions = useMemo(
    () => mainCategoryFilterOptions.map((name) => ({ value: name, label: name })),
    [mainCategoryFilterOptions]
  )
  const categoryOptions = useMemo(
    () => categoryFilterOptions.map((name) => ({ value: name, label: name })),
    [categoryFilterOptions]
  )

  // Only an item/category/main-category drilldown changes what's being counted, so only
  // those change the label — status, sales user, search, and date narrow the same "All
  // Sales" scope rather than switching to a different thing being summarized.
  const summaryLabel = useMemo(() => {
    const itemLabel = labelForSelection(itemFilters, itemFilterOptions)
    if (itemLabel) return itemLabel
    const categoryLabel = labelForSelection(categoryFilters, categoryOptions)
    if (categoryLabel) return categoryLabel
    const mainCategoryLabel = labelForSelection(mainCategoryFilters, mainCategoryOptions)
    if (mainCategoryLabel) return mainCategoryLabel
    return "All Sales"
  }, [itemFilters, itemFilterOptions, categoryFilters, categoryOptions, mainCategoryFilters, mainCategoryOptions])

  /** Small corner date on the Showing card — the explicit range when one's picked, otherwise today (the cards' implicit default scope). */
  const summaryDateLabel = dateRange.from || dateRange.to ? dateRangeLabel : todayLabel

  const summaryCards = useMemo(() => {
    if (isItemDrilldown) {
      let count = 0
      const totals = new Map<string, number>()
      summaryCardsScope.forEach((tx) => {
        if (tx.status !== "success") return
        const currency = transactionCurrency(tx, merchant)
        tx.items?.forEach((line) => {
          if (!lineMatchesItemFilters(line)) return
          count += line.quantity
          totals.set(currency, (totals.get(currency) ?? 0) + line.price * line.quantity)
        })
      })
      return { count, totals: toCurrencyTotals(totals) }
    }
    const sold = summaryCardsScope.filter((tx) => tx.status === "success")
    // Quantity sold, not order count — a single order for 3 coffees counts as 3 sold.
    // Legacy transactions recorded without an item breakdown count as 1 unit.
    const count = sold.reduce((acc, tx) => {
      if (tx.items && tx.items.length > 0) {
        return acc + tx.items.reduce((lineAcc, line) => lineAcc + line.quantity, 0)
      }
      return acc + 1
    }, 0)
    return {
      count,
      totals: sumByCurrency(sold, (tx) => transactionCurrency(tx, merchant), (tx) => tx.amount),
    }
  }, [summaryCardsScope, isItemDrilldown, itemFilters, categoryFilters, mainCategoryFilters, merchant])

  useEffect(() => {
    setPageIndex(0)
  }, [statusFilter, search, dateRange.from, dateRange.to, salesUserFilter, paymentMethodFilter, itemFilters, mainCategoryFilters, categoryFilters, pageSize])

  // A category only applies within its own main category, so switching main
  // category can leave stale, now-impossible category selections behind.
  useEffect(() => {
    if (mainCategoryFilters.length === 0 || categoryFilters.length === 0) return
    setCategoryFilters((prev) => {
      const next = prev.filter((c) => categoryFilterOptions.includes(c))
      return next.length === prev.length ? prev : next
    })
    // Not on categoryFilterOptions: those also change with the date range, and a
    // range without the chosen category must show nothing, not drop the filter.
  }, [mainCategoryFilters])

  const pageItems = useMemo(() => {
    const safePageIndex = Math.min(Math.max(0, pageIndex), pageCount - 1)
    const start = safePageIndex * pageSize
    const end = start + pageSize
    return {
      items: filtered.slice(start, end),
      safePageIndex,
    }
  }, [filtered, pageIndex, pageSize, pageCount])

  const densityHeadClass = "h-12 px-4 text-sm"
  const densityCellClass = "p-4 text-sm"

  const salesSummary = useMemo(() => {
    const summary: Record<string, { name: string, count: number, totals: Map<string, number> }> = {}

    filtered.filter(tx => tx.status === 'success').forEach(tx => {
      const userId = tx.userCredentials.initiatedById || 'system'
      const userName = tx.userCredentials.initiatedByName || 'System'
      const currency = transactionCurrency(tx, merchant)

      if (!summary[userId]) {
        summary[userId] = { name: userName, count: 0, totals: new Map() }
      }
      summary[userId].count += 1
      summary[userId].totals.set(currency, (summary[userId].totals.get(currency) ?? 0) + tx.amount)
    })

    // Ranked on the largest single-currency total each seller brought in — with
    // no exchange rate to hand, adding currencies together would rank on a
    // number that means nothing.
    return Object.entries(summary)
      .map(([uid, data]) => ({ uid, name: data.name, count: data.count, totals: toCurrencyTotals(data.totals) }))
      .sort((a, b) => (b.totals[0]?.total ?? 0) - (a.totals[0]?.total ?? 0))
  }, [filtered, merchant])

  /**
   * With no filter applied this is the sales summary: a one-line recap of the
   * cards, then the successful sales behind it. Once any filter is on, the
   * merchant is looking at a specific slice of transactions, so the export is
   * that slice as filtered — every status, with a Status column — rather than
   * only the sales in it. Item/category drilldowns export the matching item
   * lines instead of whole transactions.
   */
  const exportSummaryToCSV = () => {
    if (!rangeReady) return
    const exportFiltered = hasActiveFilters
    const includeTx = (tx: Transaction) => exportFiltered || tx.status === "success"

    let headers: string[]
    let rows: (string | number)[][]

    if (isItemDrilldown) {
      headers = ["Date", "Order ID", "Item", "Main Category", "Category", "Quantity", "Unit Price", "Line Total", "Currency", "Payment Method", "Customer", "Sales User"]
      if (exportFiltered) headers.splice(2, 0, "Status")
      rows = []
      summaryCardsScope.forEach((tx) => {
        if (!includeTx(tx)) return
        tx.items?.forEach((line) => {
          if (!lineMatchesItemFilters(line)) return
          rows.push([
            new Date(tx.timestamp).toLocaleString(undefined, { timeZone: ADDIS_TIME_ZONE }),
            tx.transactionReference,
            ...(exportFiltered ? [statusLabel(tx.status)] : []),
            line.name,
            line.mainCategoryName ?? "",
            line.categoryName ?? "",
            line.quantity,
            line.price.toFixed(2),
            (line.price * line.quantity).toFixed(2),
            currencyOf(tx),
            paymentMethodLabel(tx.paymentMethod),
            customerPhone(tx) ?? "",
            tx.userCredentials.initiatedByName || "System",
          ])
        })
      })
    } else {
      headers = ["Date", "Order ID", "Customer", "Description", "Amount", "Currency", "Payment Method", "Sales User"]
      if (exportFiltered) headers.splice(2, 0, "Status")
      rows = summaryCardsScope.filter(includeTx).map((tx) => [
        new Date(tx.timestamp).toLocaleString(undefined, { timeZone: ADDIS_TIME_ZONE }),
        tx.transactionReference,
        ...(exportFiltered ? [statusLabel(tx.status)] : []),
        customerPhone(tx) ?? "",
        tx.serviceDescription,
        tx.amount.toFixed(2),
        currencyOf(tx),
        paymentMethodLabel(tx.paymentMethod),
        tx.userCredentials.initiatedByName || "System",
      ])
    }

    if (rows.length === 0) {
      toast({
        title: "No data to export",
        description: exportFiltered
          ? "No transactions match the current filters."
          : "No successful sales today. Use Filter to export another date range.",
        variant: "destructive",
      })
      return
    }

    const summaryLine = [
      `"Showing: ${summaryLabel}${exportFiltered ? " (filtered)" : ""}"`,
      `"Sold: ${summaryCards.count}"`,
      `"Total: ${formatTotals(summaryCards.totals)}"`,
    ].join(",")

    const csvCell = (cell: string | number) => `"${String(cell).replace(/"/g, '""')}"`
    const csvContent = [
      summaryLine,
      "",
      headers.join(","),
      ...rows.map((row) => row.map(csvCell).join(",")),
    ].join("\n")

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" })
    const link = document.createElement("a")
    const url = URL.createObjectURL(blob)
    const safeLabel = summaryLabel.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "") || "summary"
    const filePrefix = exportFiltered ? "transactions" : "sales_summary"
    link.setAttribute("href", url)
    link.setAttribute("download", `${filePrefix}_${safeLabel}_${todayKey}.csv`)
    link.style.visibility = "hidden"
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)

    toast({ title: "Export successful", description: `Exported ${rows.length} row${rows.length === 1 ? "" : "s"}.` })
  }

  const badgeFor = (status: Transaction["status"]) => {
    if (status === "success") return "border-emerald-200 bg-emerald-50 text-emerald-700"
    if (nonTerminalStatuses.includes(status)) return "border-amber-200 bg-amber-50 text-amber-700"
    return "border-rose-200 bg-rose-50 text-rose-700"
  }

  const statusLabel = (status: Transaction["status"]) => {
    if (status === "success") return "Success"
    // "processing" means the payment reached the bank but the provider's result
    // was inconclusive, so it is queued for reconciliation. The customer has
    // already left the till — "Initiated" would wrongly suggest the merchant is
    // still waiting on them to enter a PIN.
    if (status === "processing") return "Pending for Review"
    if (nonTerminalStatuses.includes(status)) return "Initiated"
    return "Failed"
  }


  const handleReset = () => {
    setStatusFilter("all")
    setSearch("")
    setSalesUserFilter("all")
    setPaymentMethodFilter("all")
    setItemFilters([])
    setMainCategoryFilters([])
    setCategoryFilters([])
    setDateRange({})
    setPageIndex(0)
    toast({ title: "Filters cleared", description: "Showing all transactions." })
  }

  if (!merchant) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#fafafa] gap-4">
        <Clock className="w-12 h-12 text-slate-300" />
        <h2 className="text-xl font-bold text-slate-400">Merchant Not Found</h2>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl stack-y-4 pb-6 md:stack-y-6">
      {/* Minimal Header */}
      <header className="flex flex-col gap-3 pt-1 md:flex-row md:items-center md:justify-between md:gap-4 md:pt-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Transactions</h1>
          {!rangeReady ? (
            <p className="text-sm font-medium text-slate-500 mt-1">
              {rangeFailed ? "Could not load this date range" : "Loading transactions..."}
            </p>
          ) : hasActiveFilters ? (
            <p className="text-sm font-medium text-slate-500 mt-1">
              {filteredSuccessCount} successful · {filtered.length} shown
              {filteredTotalsReceived.length > 0 && <> · {formatTotals(filteredTotalsReceived)} received</>}
            </p>
          ) : (
            <p className="text-sm font-medium text-slate-500 mt-1">
              {transactions.length} total
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order ID or customer phone..."
              className="h-10 pl-9 rounded-xl border-slate-200 bg-white text-sm shadow-xs focus:ring-amber-500/20"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            title="Export current summary"
            onClick={exportSummaryToCSV}
            disabled={!rangeReady}
            className="h-10 w-10 shrink-0 rounded-xl border-slate-200 bg-white p-0 text-slate-700 shadow-xs"
          >
            <Download className="h-4 w-4" />
          </Button>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className={cn(
                  "h-10 shrink-0 rounded-xl border-slate-200 bg-white px-3 font-semibold text-slate-700 shadow-xs gap-2 sm:px-4",
                  hasActiveFilters && "border-amber-200 bg-amber-50 text-amber-700"
                )}
              >
                <Filter className="h-4 w-4" />
                <span className="hidden sm:inline">Filter</span>
                {hasActiveFilters && (
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-600 text-[10px] text-white">
                    !
                  </span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[calc(100vw-40px)] max-w-[400px] p-0 rounded-2xl shadow-2xl border-slate-100" align="end">
              <div className="p-5 stack-y-6">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-slate-900">Filters & Reports</h3>
                  <Button variant="ghost" size="sm" onClick={handleReset} className="h-8 text-xs font-bold text-amber-600 hover:text-amber-700 hover:bg-amber-50">
                    Reset All
                  </Button>
                </div>

                <div className="stack-y-4">
                  <div className="stack-y-2">
                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Date Range</Label>
                    <DateRangePicker value={dateRange} onChange={setDateRange} today={today} />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="stack-y-2">
                      <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Status</Label>
                      <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
                        <SelectTrigger className="h-9 rounded-lg border-slate-100 text-xs font-semibold">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Status</SelectItem>
                          <SelectItem value="success">Success</SelectItem>
                          <SelectItem value="failed">Failed</SelectItem>
                          <SelectItem value="initiated">Initiated</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="stack-y-2">
                      <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Sales User</Label>
                      <Select value={salesUserFilter} onValueChange={setSalesUserFilter}>
                        <SelectTrigger className="h-9 rounded-lg border-slate-100 text-xs font-semibold">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {salesUserOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="stack-y-2">
                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Payment Method</Label>
                    <Select value={paymentMethodFilter} onValueChange={setPaymentMethodFilter}>
                      <SelectTrigger className="h-9 rounded-lg border-slate-100 text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Methods</SelectItem>
                        {paymentMethodOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="stack-y-2">
                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Item</Label>
                    <FilterMultiSelect
                      label="Item"
                      options={itemFilterOptions}
                      selected={itemFilters}
                      onChange={setItemFilters}
                      emptyLabel="All Items"
                      disabledLabel="No items used yet"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="stack-y-2">
                      <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Main Category</Label>
                      <FilterMultiSelect
                        label="Main Category"
                        options={mainCategoryOptions}
                        selected={mainCategoryFilters}
                        onChange={setMainCategoryFilters}
                        emptyLabel="All Main Categories"
                        disabledLabel="No categories yet"
                      />
                    </div>

                    <div className="stack-y-2">
                      <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Category</Label>
                      <FilterMultiSelect
                        label="Category"
                        options={categoryOptions}
                        selected={categoryFilters}
                        onChange={setCategoryFilters}
                        emptyLabel="All Categories"
                        disabledLabel="No categories yet"
                      />
                    </div>
                  </div>
                </div>

                {/* Sales Summary Report Section */}
                <div className="pt-4 border-t border-slate-50 stack-y-3">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Sales Summary</Label>

                  <div className="stack-y-2 max-h-[160px] overflow-auto pr-1">
                    {!rangeReady ? (
                      <p className="text-[11px] text-slate-400 italic text-center py-2">
                        {rangeFailed ? "Could not load this date range" : "Loading..."}
                      </p>
                    ) : salesSummary.length === 0 ? (
                      <p className="text-[11px] text-slate-400 italic text-center py-2">No data for this period</p>
                    ) : (
                      salesSummary.map((data) => (
                        <div key={data.uid}className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50/50 border border-slate-100">
                          <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-white flex items-center justify-center shadow-xs">
                              <UserIcon className="w-3 h-3 text-slate-400" />
                            </div>
                            <span className="text-[11px] font-bold text-slate-700 truncate max-w-[100px]">{data.name}</span>
                          </div>
                          <div className="text-right">
                            {data.totals.map(({ currency, total }) => (
                              <p key={currency} className="text-[11px] font-black text-amber-700">{formatAmount(total, currency)}</p>
                            ))}
                            <p className="text-[9px] font-medium text-slate-400">{data.count} orders</p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </header>

      {/* Sales Summary Cards — first card names what's being summarized (an item,
          a category, a status, or "All Sales" by default); the other two report
          how many sold and how much that came to under the same scope. */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3">
        <div className="col-span-2 min-w-0 rounded-2xl border border-amber-200/70 bg-linear-to-br from-amber-50/80 to-white p-3.5 shadow-xs transition-shadow duration-200 hover:shadow-md sm:col-span-1 sm:p-4">
          <div className="mb-1 flex min-w-0 items-start justify-between gap-2">
            <p className="shrink-0 text-[9px] font-bold uppercase tracking-[0.15em] text-amber-700/70">Showing</p>
            <p className="min-w-0 truncate text-right text-[9px] font-bold text-amber-700/50">{summaryDateLabel}</p>
          </div>
          <p className="wrap-break-word text-sm font-black leading-tight text-[#5b371f] sm:text-base sm:leading-6">
            {summaryLabel}
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-xs transition-shadow duration-200 hover:shadow-md sm:p-4">
          <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-slate-400 mb-1">Sold</p>
          <p className="truncate text-lg font-black leading-tight text-slate-900 sm:text-xl sm:leading-7">{rangeReady ? summaryCards.count : "—"}</p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-xs transition-shadow duration-200 hover:shadow-md sm:p-4">
          <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-slate-400 mb-1">Total</p>
          <p className="truncate text-lg font-black leading-tight text-[#5b371f] sm:text-xl sm:leading-7">
            {!rangeReady ? "—" : (summaryCards.totals.length > 0
              ? summaryCards.totals
              : ([{ currency: "ETB", total: 0 }] as CurrencyTotal[])
            ).map(({ currency, total }) => (
              <span key={currency} className="block truncate">
                {total.toFixed(2)} <span className="text-[10px] font-bold text-slate-400">{currency}</span>
              </span>
            ))}
          </p>
        </div>
      </div>

      {/* Transaction List */}
      <section className="stack-y-2.5 sm:stack-y-3">
        {!rangeReady ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 bg-white rounded-3xl border border-slate-100 shadow-xs">
            <p className="text-sm font-bold text-slate-400">
              {rangeFailed ? "Could not load this date range" : "Loading transactions..."}
            </p>
            {rangeFailed && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setRangeErrorKey(null)
                  setRangeAttempt((n) => n + 1)
                }}
              >
                Try again
              </Button>
            )}
          </div>
        ) : pageItems.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 bg-white rounded-3xl border border-slate-100 shadow-xs">
            <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center mb-4">
              <FileText className="w-8 h-8 text-slate-200" />
            </div>
            <p className="text-sm font-bold text-slate-400">No transactions found</p>
            <p className="text-xs text-slate-300 mt-1">Try adjusting your filters</p>
          </div>
        ) : (
          <div className="stack-y-3">
            {pageItems.items.map((tx) => (
              <Card key={tx.id} className="group rounded-[20px] border-slate-100 bg-white hover:border-amber-100 hover:shadow-md transition-all duration-300 overflow-hidden shadow-xs">
                <CardContent className="p-3.5 sm:p-5">
                  <div className="flex items-center justify-between gap-2 sm:gap-4">
                    <div className="flex min-w-0 flex-1 items-center gap-4">
                      <div className="min-w-0">
                        <div className="mb-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-black text-slate-900">
                            {formatAmount(tx.amount, currencyOf(tx))}
                            <LoyaltyDiscountNote loyalty={tx.userCredentials?.loyalty} />
                          </span>
                          <Badge className={cn(
                            "text-[9px] uppercase tracking-wider font-bold h-4 px-1.5 rounded-md border-0 whitespace-nowrap",
                            tx.status === 'success' ? "bg-emerald-100 text-emerald-700" :
                            nonTerminalStatuses.includes(tx.status) ? "bg-amber-100 text-amber-700" :
                            "bg-rose-100 text-rose-700"
                          )}>
                            {statusLabel(tx.status)}
                          </Badge>
                          <Badge className="text-[9px] uppercase tracking-wider font-bold h-4 px-1.5 rounded-md border-0 whitespace-nowrap bg-slate-100 text-slate-600">
                            {paymentMethodLabel(tx.paymentMethod)}
                          </Badge>
                        </div>
                        {/* The reference is the only part allowed to ellipsize, so a narrow
                            screen never eats the customer phone or the date. */}
                        <p className="text-[11px] font-bold text-slate-400 flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                          <span className="truncate">{tx.transactionReference}</span>
                          {customerPhone(tx) && (
                            <>
                              <span className="w-1 h-1 rounded-full bg-slate-200 shrink-0" />
                              <span className="flex items-center gap-1 text-slate-500 shrink-0">
                                <Phone className="w-3 h-3 text-slate-300 shrink-0" />
                                {customerPhone(tx)}
                              </span>
                            </>
                          )}
                          <span className="w-1 h-1 rounded-full bg-slate-200 shrink-0" />
                          <span className="shrink-0">{new Date(tx.timestamp).toLocaleDateString(undefined, { timeZone: ADDIS_TIME_ZONE })}</span>
                        </p>
                      </div>
                    </div>

                    <div className="hidden sm:flex flex-col items-end gap-1 text-right">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-bold text-slate-500">{tx.userCredentials.initiatedByName || "System"}</span>
                        <UserIcon className="w-3 h-3 text-slate-300" />
                      </div>
                      <p className="text-[10px] text-slate-300 font-medium">
                        {new Date(tx.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: ADDIS_TIME_ZONE })}
                      </p>
                    </div>

                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 rounded-full text-slate-300 group-hover:text-slate-500 sm:hidden shrink-0"
                      onClick={() => setExpandedId(expandedId === tx.id ? null : tx.id)}
                    >
                      <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", expandedId === tx.id && "rotate-180")} />
                    </Button>
                  </div>

                  {expandedId === tx.id && (
                    <div className="sm:hidden mt-3 pt-3 border-t border-slate-100 flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <UserIcon className="w-3 h-3 text-slate-300" />
                        <span className="text-[11px] font-bold text-slate-500">{tx.userCredentials.initiatedByName || "System"}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-3 h-3 text-slate-300" />
                        <span className="text-[11px] text-slate-400 font-medium">
                          {new Date(tx.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: ADDIS_TIME_ZONE })}
                        </span>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {/* Pagination */}
        {pageCount > 1 && (
          <div className="flex items-center justify-between pt-4 px-2">
            <Button
              variant="ghost"
              className="h-10 rounded-xl font-bold text-slate-600 gap-2 px-4"
              onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
              disabled={pageItems.safePageIndex === 0}
            >
              <ArrowLeft className="w-4 h-4" /> Previous
            </Button>
            
            <div className="flex items-center gap-1">
              {pageCount > 10 ? (
                <span className="text-xs font-semibold text-slate-500">
                  Page {pageItems.safePageIndex + 1} of {pageCount}
                </span>
              ) : Array.from({ length: pageCount }, (_, i) => (
                <div 
                  key={i} 
                  className={cn(
                    "w-1.5 h-1.5 rounded-full transition-all",
                    i === pageItems.safePageIndex ? "bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] w-4" : "bg-slate-200"
                  )} 
                />
              ))}
            </div>

            <Button
              variant="ghost"
              className="h-10 rounded-xl font-bold text-slate-600 gap-2 px-4"
              onClick={() => setPageIndex((p) => Math.min(pageCount - 1, p + 1))}
              disabled={pageItems.safePageIndex >= pageCount - 1}
            >
              Next <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        )}
      </section>
    </div>
  )
}

