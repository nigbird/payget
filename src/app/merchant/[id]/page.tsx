"use client"

import { use, useEffect, useState, useMemo, useRef, useCallback } from "react"
import { createPortal } from "react-dom"
import Link from "next/link"
import Image from "next/image"
import type { TransactionStatus } from "@/lib/db"
import {
  CBS_CURRENCY,
  formatAmount,
  itemCurrencyForMethod,
  paymentMethodLabel,
  transactionCurrency,
  type CurrencyTotal,
} from "@/lib/transaction-currency"

const nonTerminalStatuses: TransactionStatus[] = ["pending", "initiated", "awaiting_pin", "processing"]

const RECENT_ACTIVITY_PAGE_SIZE = 4

import { format } from "date-fns"
import { ADDIS_TIME_ZONE, localDateFromKey, type SalesRange } from "@/lib/addis-time"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { MPGS_ENABLED } from "@/lib/mpgs-availability"
import {
  Wallet,
  Clock,
  TrendingUp,
  Plus,
  AlertCircle,
  Phone,
  UserRound,
  Sparkles,
  Copy,
  CheckCircle2,
  ArrowUpRight,
  ChevronRight,
  ChevronLeft,
  Loader2,
  ShieldAlert,
  Info,
  Share2,
  ExternalLink,
  FileText,
  Landmark,
  Minus,
  X,
  QrCode,
  Mail,
  Send,
} from "lucide-react"
import { QRCodeCanvas } from "qrcode.react"

type CatalogItem = { id: string; name: string; price: number; currency: string; categoryId: string | null }
type CartLine = { itemId: string; name: string; price: number; qty: number }
import { useToast } from "@/hooks/use-toast"
import { useIsMobile } from "@/hooks/use-mobile"
import { PrintOrderButton } from "@/components/merchant/print-order-button"
import { NewOrdersPanel } from "@/components/merchant/new-orders-panel"
import { LoyaltyPanel } from "@/components/merchant/loyalty-panel"
import { LoyaltyDiscountLine, LoyaltyDiscountNote, useLoyaltyQuote } from "@/components/merchant/loyalty-discount"
import { NEW_ORDERS_MAX_MINUTES, orderSettingsFromMerchant } from "@/lib/order-settings"
import { isQrCustomerTransaction } from "@/lib/transaction-initiator"
import { playOrderChime, unlockOrderChime } from "@/lib/order-chime"

/** How often the dashboard checks for new QR orders while the New orders panel is on. */
const NEW_ORDERS_POLL_MS = 8000

/**
 * A response that left the server before an order was marked served must not bring it
 * back. Served is one-way, so a served copy we already hold always wins.
 */
function keepServed(prev: any[], incoming: any[]): any[] {
  const served = new Map(prev.filter((t) => t.printInfo?.servedAt).map((t) => [t.id, t.printInfo]))
  if (served.size === 0) return incoming
  return incoming.map((t) => (t.printInfo?.servedAt || !served.has(t.id) ? t : { ...t, printInfo: served.get(t.id) }))
}

export default function MerchantDashboard({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { toast } = useToast()
  const isMobile = useIsMobile()
  const [merchant, setMerchant] = useState<any>(null)
  const [subsidiaryAccountNumber, setSubsidiaryAccountNumber] = useState<string | null>(null)
  const [transactions, setTransactions] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [isRequestPanelOpen, setIsRequestPanelOpen] = useState(false)
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState(false)
  const [currentTxStatus, setCurrentTxStatus] = useState<TransactionStatus | null>(null)
  type PaymentFlowPhase = "idle" | "push_submitting" | "awaiting_pin" | "link_submitting"
  const [paymentFlowPhase, setPaymentFlowPhase] = useState<PaymentFlowPhase>("idle")
  const pushPollRef = useRef<{
    intervalId?: ReturnType<typeof setInterval>
    timeoutId?: ReturnType<typeof setTimeout>
    transactionReference?: string
  }>({})
  const [copied, setCopied] = useState<string | null>(null)
  const [lastMode, setLastMode] = useState<"push" | "link" | null>(null)
  const [lastRequestDetails, setLastRequestDetails] = useState<{
    amount: string
    phone: string
    /** Set when a loyalty reward was applied: resending asks for the same discount on the full bill. */
    reward?: { rewardId: string; billAmount: string }
  } | null>(null)
  const [generatedResult, setGeneratedResult] = useState<{
    paymentUrl?: string
    customerPinToken?: string
    transactionReference?: string
    method?: "BANK" | "TELEBIRR" | "MPGS" | "YAGOUT"
  } | null>(null)

  const [requestForm, setRequestForm] = useState({
    amount: "",
    description: "",
    payerPhone: "",
    customerEmail: "",
    method: "BANK" as "BANK" | "TELEBIRR" | "MPGS" | "YAGOUT",
  })

  const [allCatalogItems, setCatalogItems] = useState<CatalogItem[]>([])
  // MPGS card checkout takes the USD-priced items, every other method the ETB ones.
  const cartCurrency = itemCurrencyForMethod(requestForm.method)
  const catalogItems = useMemo(
    () => allCatalogItems.filter((i) => i.currency === cartCurrency),
    [allCatalogItems, cartCurrency]
  )
  const [cart, setCart] = useState<CartLine[]>([])
  const loyaltyItems = useMemo(
    () => cart.map((line) => ({ itemId: line.itemId, name: line.name, price: line.price, quantity: line.qty })),
    [cart]
  )
  const [rewardApplied, setRewardApplied] = useState(false)
  // Applying a reward is per customer and per payment, never carried to the next one.
  useEffect(() => {
    setRewardApplied(false)
  }, [requestForm.payerPhone, requestForm.method])
  const loyalty = useLoyaltyQuote({
    merchantId: id,
    enabled: requestForm.method === "BANK" && isRequestPanelOpen,
    phone: requestForm.payerPhone,
    amount: requestForm.amount,
    items: loyaltyItems,
  })
  const [showItemPicker, setShowItemPicker] = useState(false)
  const [itemSearch, setItemSearch] = useState("")
  const [itemPickerStyle, setItemPickerStyle] = useState<React.CSSProperties | null>(null)
  const itemFieldRef = useRef<HTMLDivElement>(null)
  const itemSearchInputRef = useRef<HTMLInputElement>(null)
  const itemPickerDropdownRef = useRef<HTMLDivElement>(null)

  const updateItemPickerPosition = useCallback(() => {
    const el = itemFieldRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const openAbove = spaceBelow < 220 && rect.top > 220
    setItemPickerStyle(
      openAbove
        ? {
            position: "fixed",
            bottom: window.innerHeight - rect.top + 4,
            left: rect.left,
            width: rect.width,
            zIndex: 50,
            pointerEvents: "auto",
          }
        : {
            position: "fixed",
            top: rect.bottom + 4,
            left: rect.left,
            width: rect.width,
            zIndex: 50,
            pointerEvents: "auto",
          }
    )
  }, [])

  useEffect(() => {
    if (!showItemPicker) return
    updateItemPickerPosition()
    window.addEventListener("resize", updateItemPickerPosition)
    window.addEventListener("scroll", updateItemPickerPosition, true)
    return () => {
      window.removeEventListener("resize", updateItemPickerPosition)
      window.removeEventListener("scroll", updateItemPickerPosition, true)
    }
  }, [showItemPicker, updateItemPickerPosition])

  useEffect(() => {
    if (!showItemPicker) return
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (itemFieldRef.current?.contains(target)) return
      if (itemPickerDropdownRef.current?.contains(target)) return
      setShowItemPicker(false)
    }
    document.addEventListener("mousedown", onDocMouseDown)
    return () => document.removeEventListener("mousedown", onDocMouseDown)
  }, [showItemPicker])

  useEffect(() => {
    if (!isRequestPanelOpen) return
    let cancelled = false
    fetch(`/api/merchants/${id}/items`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        const items: CatalogItem[] = (data.items ?? [])
          .filter((i: any) => i.isActive)
          .map((i: any) => ({ id: i.id, name: i.name, price: i.price, currency: i.currency ?? "ETB", categoryId: i.categoryId }))
        setCatalogItems(items)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isRequestPanelOpen, id])

  const filteredCatalogItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase()
    if (!q) return catalogItems
    return catalogItems.filter((i) => i.name.toLowerCase().includes(q))
  }, [catalogItems, itemSearch])

  const DESCRIPTION_MAX_LENGTH = 500

  /**
   * Description sent to the provider is always a plain, capped string composed from the
   * cart plus whatever free text is typed after it — the pill/search UI is presentational
   * only and never changes the shape of this value.
   */
  const composeDescription = (nextCart: CartLine[], note: string) => {
    const itemsText = nextCart.map((line) => `${line.name} x${line.qty}`).join(", ")
    return [itemsText, note.trim()].filter(Boolean).join(", ").slice(0, DESCRIPTION_MAX_LENGTH)
  }

  /** Recomputes Amount + Description from the cart (+ any typed note). Amount is fully cart-derived once a catalog exists, so it's reset to "" when the cart is empty rather than left stale. */
  const applyCartToForm = useCallback((nextCart: CartLine[], note: string) => {
    setRequestForm((prev) => {
      const total = nextCart.reduce((sum, line) => sum + line.price * line.qty, 0)
      return {
        ...prev,
        description: composeDescription(nextCart, note),
        amount: nextCart.length > 0 ? String(Math.round(total * 100) / 100) : "",
      }
    })
  }, [])

  const updateCartQty = (item: { id: string; name: string; price: number }, qty: number) => {
    setCart((prev) => {
      const exists = prev.some((c) => c.itemId === item.id)
      const next =
        qty <= 0
          ? prev.filter((c) => c.itemId !== item.id)
          : exists
            ? prev.map((c) => (c.itemId === item.id ? { ...c, qty } : c))
            : [...prev, { itemId: item.id, name: item.name, price: item.price, qty }]
      // Newly selecting an item clears the search/note so the full catalog is browsable again for the next pick.
      const isNewSelection = !exists && qty > 0
      applyCartToForm(next, isNewSelection ? "" : itemSearch)
      if (isNewSelection) setItemSearch("")
      return next
    })
  }

  const removeLastCartItem = () => {
    setCart((prev) => {
      if (prev.length === 0) return prev
      const next = prev.slice(0, -1)
      applyCartToForm(next, itemSearch)
      return next
    })
  }

  // The most recently generated MPGS link, kept so that "Generate QR Code" and
  // "Send Payment Link" reuse one gateway link instead of creating two.
  // `signature` invalidates the cache when the amount/description/email change.
  const [mpgsLink, setMpgsLink] = useState<{
    paymentUrl: string
    transactionReference: string
    signature: string
  } | null>(null)
  const [mpgsView, setMpgsView] = useState<"qr" | "sent" | null>(null)
  const [mpgsSentTo, setMpgsSentTo] = useState<string | null>(null)
  const [mpgsBusy, setMpgsBusy] = useState<"qr" | "send" | null>(null)

  const [timeRange, setTimeRange] = useState<"today" | "week" | "month" | "year">("today")
  const [recentActivityPage, setRecentActivityPage] = useState(0)

  /** Totals from /api/merchants/[id]/stats, which sums every sale in the period rather than the capped list below. */
  const [salesStats, setSalesStats] = useState<{
    range: SalesRange
    from: string
    to: string
    fromDate: string
    toDate: string
    currentTotals: CurrencyTotal[]
    currentTotal: number
    prevTotal: number
    transactionCount: number
  } | null>(null)

  // Changes when a payment arrives or settles, so totals refresh then and not on every poll.
  const salesSignature = useMemo(
    () => `${transactions[0]?.id ?? ""}:${transactions.filter((tx) => tx.status === "success").length}`,
    [transactions]
  )

  useEffect(() => {
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const loadStats = async () => {
      try {
        const res = await fetch(`/api/merchants/${id}/stats?range=${timeRange}`, { signal: controller.signal })
        if (!res.ok) throw new Error(`Request failed with status ${res.status}`)
        const data = await res.json()
        if (!controller.signal.aborted) setSalesStats(data)
      } catch (err) {
        if (controller.signal.aborted) return
        console.error("Failed to fetch sales totals", err)
        retryTimer = setTimeout(loadStats, 10_000)
      }
    }
    loadStats()

    return () => {
      controller.abort()
      clearTimeout(retryTimer)
    }
  }, [id, timeRange, salesSignature])

  /** Null until the selected range's totals have loaded. */
  const stats = useMemo(() => {
    if (salesStats?.range !== timeRange) return null
    const { currentTotal, prevTotal } = salesStats
    const trend = prevTotal > 0 ? Math.min(((currentTotal - prevTotal) / prevTotal) * 100, 100) : 0
    const start = localDateFromKey(salesStats.fromDate)
    const end = localDateFromKey(salesStats.toDate)
    return {
      ...salesStats,
      trend,
      trendLabel: Math.abs(trend) >= 100 ? "100%" : `${Math.abs(trend).toFixed(1)}%`,
      formattedDateRange: {
        today: format(start, "M/d/yyyy"),
        week: `${format(start, "M/d/yyyy")} - ${format(end, "M/d/yyyy")}`,
        month: format(start, "MMMM yyyy"),
        year: format(start, "yyyy"),
      }[timeRange],
    }
  }, [salesStats, timeRange])

  /** The just-created push transaction shown in the success modal, sourced from `transactions`
   * (refreshed with items/printInfo right before the success toast fires) rather than the
   * lightweight status-polling response, so Print Order has everything it needs. */
  const successTransaction = useMemo(
    () => transactions.find((t) => t.transactionReference === generatedResult?.transactionReference) ?? null,
    [transactions, generatedResult?.transactionReference]
  )

  // Every transaction within the selected time range, newest first — Print Order now lives only
  // here and on the success screen, so this list needs to reach every transaction in-range, not
  // just the latest few.
  const recentActivityTransactions = useMemo(() => {
    if (!stats) return []
    const fromMs = Date.parse(stats.from)
    const toMs = Date.parse(stats.to)
    return transactions.filter((tx) => {
      const ms = Date.parse(tx.timestamp)
      return ms >= fromMs && ms < toMs
    })
  }, [transactions, stats])

  const recentActivityPageCount = Math.max(1, Math.ceil(recentActivityTransactions.length / RECENT_ACTIVITY_PAGE_SIZE))
  const safeRecentActivityPage = Math.min(recentActivityPage, recentActivityPageCount - 1)
  const recentTransactions = recentActivityTransactions.slice(
    safeRecentActivityPage * RECENT_ACTIVITY_PAGE_SIZE,
    safeRecentActivityPage * RECENT_ACTIVITY_PAGE_SIZE + RECENT_ACTIVITY_PAGE_SIZE
  )

  useEffect(() => {
    setRecentActivityPage(0)
  }, [timeRange])

  useEffect(() => {
    async function fetchData() {
      try {
        const [mRes, tRes, cbRes] = await Promise.all([
          fetch(`/api/merchants/${id}`),
          fetch(`/api/merchants/${id}/transactions`),
          fetch(`/api/merchants/${id}/cashback`)
        ]);
        if (mRes.ok) setMerchant(await mRes.json());
        if (tRes.ok) setTransactions(await tRes.json());
        if (cbRes.ok) {
          const cb = await cbRes.json();
          setSubsidiaryAccountNumber(cb.subsidiaryAccountNumber ?? null);
        }
      } catch (err) {
        console.error("Failed to fetch dashboard data", err);
      } finally {
        setLoading(false);
      }
    }
    fetchData();

    // Polling for updates every 5 seconds, but only while a transaction is still in flight —
    // otherwise an idle open dashboard tab re-fetches the merchant's whole transaction history
    // forever for no reason.
    const interval = setInterval(async () => {
      try {
        const tRes = await fetch(`/api/merchants/${id}/transactions`);
        if (tRes.ok) {
          const newTransactions = await tRes.json();
          // Sort transactions by timestamp descending
          const sorted = newTransactions.sort((a: any, b: any) =>
            new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          );
          setTransactions((prev) => keepServed(prev, sorted));
          const live = sorted.some((tx: { status: TransactionStatus }) => nonTerminalStatuses.includes(tx.status));
          if (!live) clearInterval(interval);
        }
      } catch (err) {
        console.error("Polling error:", err);
      }
    }, 5000);

    return () => clearInterval(interval);
  }, [id]);

  const orderSettings = useMemo(() => orderSettingsFromMerchant(merchant), [merchant])

  // Server clock minus device clock, so "new for 30 min" doesn't depend on the device's clock.
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (!orderSettings.newBadgeEnabled) return
    const t = setInterval(() => setNowTick(Date.now()), 15_000)
    return () => clearInterval(t)
  }, [orderSettings.newBadgeEnabled])
  const serverNowMs = nowTick + clockOffsetMs

  // The main poll above stops once nothing is in flight, so a QR order paid on an idle
  // dashboard would never show up. While the New orders panel is on, keep checking — but
  // only the badge window, not the whole history.
  useEffect(() => {
    if (!orderSettings.newBadgeEnabled) return
    const windowMs = NEW_ORDERS_MAX_MINUTES * 60_000
    let offset = 0
    let cancelled = false

    const poll = async () => {
      try {
        const from = new Date(Date.now() + offset - windowMs).toISOString()
        const res = await fetch(`/api/merchants/${id}/transactions?from=${encodeURIComponent(from)}`)
        if (!res.ok || cancelled) return
        const serverTime = Date.parse(res.headers.get("X-Server-Time") ?? "")
        if (Number.isFinite(serverTime)) {
          offset = serverTime - Date.now()
          setClockOffsetMs(offset)
          setNowTick(Date.now())
        }
        const recent: any[] = await res.json()
        if (cancelled || recent.length === 0) return
        setTransactions((prev) => {
          const byId = new Map(prev.map((t) => [t.id, t]))
          for (const t of keepServed(prev, recent)) byId.set(t.id, t)
          return [...byId.values()].sort(
            (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          )
        })
      } catch (err) {
        console.error("New orders poll failed", err)
      }
    }

    poll()
    const interval = setInterval(poll, NEW_ORDERS_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [id, orderSettings.newBadgeEnabled])

  // Served is saved on the order, so it leaves the panel on every device (the
  // New orders poll picks it up elsewhere within a few seconds).
  const markServed = useCallback(
    async (txId: string) => {
      const setServed = (servedAt: string | null) =>
        setTransactions((prev) =>
          prev.map((t) =>
            t.id === txId ? { ...t, printInfo: { tableNo: null, shift: null, ...t.printInfo, servedAt } } : t
          )
        )
      setServed(new Date().toISOString())
      try {
        const res = await fetch(`/api/transactions/${txId}/served`, { method: "POST" })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || "Try again")
        setTransactions((prev) => prev.map((t) => (t.id === txId ? { ...t, printInfo: data } : t)))
      } catch (e) {
        setServed(null)
        toast({
          variant: "destructive",
          title: "Couldn't mark as served",
          description: e instanceof Error ? e.message : "Try again",
        })
      }
    },
    [toast]
  )

  /** Paid QR orders still inside the badge window, newest first. */
  const newOrderIds = useMemo(() => {
    if (!orderSettings.newBadgeEnabled) return new Set<string>()
    const windowMs = NEW_ORDERS_MAX_MINUTES * 60_000
    return new Set(
      transactions
        .filter(
          (tx) =>
            tx.status === "success" &&
            isQrCustomerTransaction(tx) &&
            serverNowMs - Date.parse(tx.timestamp) < windowMs
        )
        .map((tx) => tx.id as string)
    )
  }, [transactions, orderSettings.newBadgeEnabled, serverNowMs])

  const newOrders = useMemo(
    () => transactions.filter((tx) => newOrderIds.has(tx.id) && !tx.printInfo?.servedAt),
    [transactions, newOrderIds]
  )

  // Chime when a QR order is paid. Per device, so the kitchen tablet can ring while the
  // manager's laptop stays quiet.
  const soundKey = `nibtera:new-order-sound:${id}`
  const [orderSoundOn, setOrderSoundOn] = useState(true)
  useEffect(() => {
    try {
      setOrderSoundOn(localStorage.getItem(soundKey) !== "off")
    } catch {
      // Default to on.
    }
  }, [soundKey])
  const toggleOrderSound = useCallback(() => {
    setOrderSoundOn((on) => {
      const next = !on
      try {
        localStorage.setItem(soundKey, next ? "on" : "off")
      } catch {
        // Not persisted; still applies for this session.
      }
      if (next) {
        unlockOrderChime()
        playOrderChime()
      }
      return next
    })
  }, [soundKey])

  // Browsers block sound until the page has been interacted with.
  useEffect(() => {
    if (!orderSettings.newBadgeEnabled) return
    const unlock = () => unlockOrderChime()
    window.addEventListener("pointerdown", unlock, { once: true })
    window.addEventListener("keydown", unlock, { once: true })
    return () => {
      window.removeEventListener("pointerdown", unlock)
      window.removeEventListener("keydown", unlock)
    }
  }, [orderSettings.newBadgeEnabled])

  // Null until the first load, so orders already on screen when the page opens don't ring.
  const seenOrderIdsRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (loading || !orderSettings.newBadgeEnabled) return
    const seen = seenOrderIdsRef.current
    seenOrderIdsRef.current = new Set([...(seen ?? []), ...newOrderIds])
    if (!seen || !orderSoundOn) return
    if ([...newOrderIds].some((txId) => !seen.has(txId))) playOrderChime()
  }, [newOrderIds, loading, orderSettings.newBadgeEnabled, orderSoundOn])

  const stopPushPolling = useCallback(() => {
    if (pushPollRef.current.intervalId) clearInterval(pushPollRef.current.intervalId)
    if (pushPollRef.current.timeoutId) clearTimeout(pushPollRef.current.timeoutId)
    pushPollRef.current.intervalId = undefined
    pushPollRef.current.timeoutId = undefined
  }, [])

  const refreshTransactions = useCallback(async () => {
    try {
      const tRes = await fetch(`/api/merchants/${id}/transactions`)
      if (tRes.ok) {
        const newTransactions = await tRes.json()
        setTransactions(
          newTransactions.sort(
            (a: { timestamp: string }, b: { timestamp: string }) =>
              new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          )
        )
      }
    } catch (err) {
      console.error("Failed to refresh transactions", err)
    }
  }, [id])

  const startPushStatusPolling = useCallback(
    (transactionReference: string) => {
      stopPushPolling()
      pushPollRef.current.transactionReference = transactionReference
      setCurrentTxStatus("awaiting_pin")

      pushPollRef.current.intervalId = setInterval(async () => {
        try {
          const res = await fetch(`/api/merchants/${id}/transactions/${transactionReference}`)
          if (!res.ok) return
          const tx = await res.json()
          setCurrentTxStatus(tx.status)
          if (tx.status === "success" || tx.status === "failed") {
            stopPushPolling()
            pushPollRef.current.transactionReference = undefined
            await refreshTransactions()
            if (tx.status === "success") {
              toast({
                title: "Payment Successful",
                description: "The customer completed authorization on their phone.",
              })
              setRewardApplied(false)
              setRequestForm((prev) => ({ ...prev, amount: "", description: "" }))
              setCart([])
              setItemSearch("")
            } else {
              toast({
                variant: "destructive",
                title: "Payment Failed",
                description: "The provider reported this payment did not complete.",
              })
            }
            setPaymentFlowPhase("idle")
          }
        } catch (err) {
          console.error("Push status polling error:", err)
        }
      }, 2000)

      pushPollRef.current.timeoutId = setTimeout(() => {
        stopPushPolling()
        // Polling timeout does not fail the transaction — callback settlement is authoritative.
      }, 120_000)
    },
    [id, stopPushPolling, refreshTransactions, toast]
  )

  const startMpgsStatusPolling = useCallback(
    (transactionReference: string) => {
      stopPushPolling()
      pushPollRef.current.transactionReference = transactionReference
      setCurrentTxStatus("pending")

      // A verify call that keeps failing is indistinguishable from a customer
      // who has not paid yet, so give up rather than spin silently forever.
      let consecutiveFailures = 0

      const checkOnce = async () => {
        try {
          const res = await fetch("/api/payments/mpgs/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ merchantId: id, transactionReference }),
          })

          if (!res.ok) {
            consecutiveFailures += 1
            console.error("MPGS verify failed:", res.status, await res.text())
            if (consecutiveFailures >= 3) {
              stopPushPolling()
              toast({
                variant: "destructive",
                title: "Cannot Check Payment Status",
                description: `Verification is failing (HTTP ${res.status}). The payment may still complete — check the transaction list.`,
              })
            }
            return
          }

          consecutiveFailures = 0
          const data = await res.json()
          setCurrentTxStatus(data.status)

          if (data.status === "success" || data.status === "failed") {
            stopPushPolling()
            pushPollRef.current.transactionReference = undefined
            await refreshTransactions()
            if (data.status === "success") {
              toast({
                title: "Payment Received",
                description: "The customer completed the card payment.",
              })
            } else {
              toast({
                variant: "destructive",
                title: "Payment Failed",
                description: "The card payment did not complete.",
              })
            }
          }
        } catch (err) {
          console.error("MPGS status polling error:", err)
        }
      }

      pushPollRef.current.intervalId = setInterval(checkOnce, 5000)
      // Stop the live view after 10 minutes; later payments are picked up by
      // the admin MPGS reconciliation sweep.
      pushPollRef.current.timeoutId = setTimeout(() => stopPushPolling(), 600_000)
    },
    [id, stopPushPolling, refreshTransactions, toast]
  )

  useEffect(() => () => stopPushPolling(), [stopPushPolling])

  // Returning from YagoutPay: the return handler redirects here with the
  // transaction's reference, and the result is shown in the same modal a push
  // payment ends in. Runs once the first transaction fetch has landed.
  const yagoutReturnHandledRef = useRef(false)
  useEffect(() => {
    if (loading || yagoutReturnHandledRef.current) return
    yagoutReturnHandledRef.current = true

    const url = new URL(window.location.href)
    const reference = url.searchParams.get("yagoutRef")
    if (!reference) return
    url.searchParams.delete("yagoutRef")
    window.history.replaceState(null, "", url.pathname + url.search + url.hash)

    const tx = transactions.find((t) => t.transactionReference === reference)
    if (!tx) {
      toast({
        title: "YagoutPay payment",
        description: `Payment ${reference} will appear in your recent activity once recorded.`,
      })
      return
    }

    setLastMode("push")
    setGeneratedResult({ transactionReference: reference, method: "YAGOUT" })
    setLastRequestDetails({ amount: String(tx.amount), phone: tx.payerPhone || "" })
    setCurrentTxStatus(tx.status)
    setIsSuccessModalOpen(true)
  }, [loading, transactions, toast])

  // Keep an open Yagout result in step with the dashboard's own polling, in
  // case the return arrived before the settlement had been written.
  const isYagoutResult = generatedResult?.method === "YAGOUT"
  useEffect(() => {
    if (isYagoutResult && successTransaction) setCurrentTxStatus(successTransaction.status)
  }, [isYagoutResult, successTransaction])

  if (loading) {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-muted/20 gap-4">
        <Loader2 className="w-12 h-12 animate-spin text-primary" />
        <p className="text-muted-foreground">Syncing dashboard data...</p>
      </div>
    )
  }

  if (!merchant) {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-muted/20 gap-4">
        <AlertCircle className="w-12 h-12 text-muted-foreground" />
        <h2 className="text-xl font-bold">Merchant Not Found</h2>
        <p className="text-muted-foreground">The requested merchant account does not exist.</p>
      </div>
    )
  }

  if (merchant.status !== 'approved' && merchant.status !== 'active') {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-slate-50 gap-6 p-4">
        <div className="max-w-md w-full text-center stack-y-6">
          <div className="relative inline-block">
            <div className="w-20 h-20 bg-orange-100 rounded-full flex items-center justify-center mx-auto">
              <ShieldAlert className="w-10 h-10 text-orange-600" />
            </div>
            <div className="absolute -bottom-1 -right-1 bg-white rounded-full p-1 shadow-xs">
              <Clock className="w-6 h-6 text-orange-500 animate-pulse" />
            </div>
          </div>
          
          <div className="stack-y-2">
            <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Portal Access Restricted</h2>
            <p className="text-slate-500">
              Your merchant account is currently <span className="font-semibold text-orange-600 uppercase text-sm">{merchant.status.replace('_', ' ')}</span>.
            </p>
          </div>

          <Card className="border-orange-100 bg-orange-50/30 text-left">
            <CardContent className="p-4 flex gap-3">
              <Info className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
              <div className="text-sm text-orange-800">
                <p className="font-medium mb-1">Onboarding in Progress</p>
                <p>Full access to the merchant portal and payment features is only granted once your registration has been fully approved by the compliance team.</p>
              </div>
            </CardContent>
          </Card>

          <Button variant="outline" onClick={() => window.location.reload()} className="w-full">
            Refresh Status
          </Button>
        </div>
      </div>
    )
  }

  const isFormLocked = paymentFlowPhase !== "idle"
  const isPushSubmitting = paymentFlowPhase === "push_submitting"
  const isLinkSubmitting = paymentFlowPhase === "link_submitting"
  // MPGS is a hosted-checkout method: link only, no USSD push.
  const isMpgs = requestForm.method === "MPGS"
  // Hosted like MPGS, but Yagout marks both email and mobile mandatory, so this
  // one collects the pair. Link-only: there is no USSD push to send.
  const isYagout = requestForm.method === "YAGOUT"

  const handleRequestPanelOpenChange = (open: boolean) => {
    if (open) {
      setIsRequestPanelOpen(true)
      return
    }
    // Closing via X only dismisses UI; in-flight push / awaiting_pin continue in background.
    setIsRequestPanelOpen(false)
  }

  const preventLockedModalDismiss = (e: Event) => {
    if (isFormLocked) {
      e.preventDefault()
      return
    }
    const target = e.target as Node | null
    if (target && itemPickerDropdownRef.current?.contains(target)) {
      e.preventDefault()
    }
  }

  const isSuccessPushActive =
    lastMode === "push" &&
    !isYagoutResult &&
    (paymentFlowPhase === "push_submitting" ||
      (!!currentTxStatus && currentTxStatus !== "success" && currentTxStatus !== "failed"))

  const preventSuccessModalDismiss = (e: Event) => {
    if (isSuccessPushActive) e.preventDefault()
  }

  const handleSuccessModalOpenChange = (open: boolean) => {
    if (open) {
      setIsSuccessModalOpen(true)
      return
    }
    setIsSuccessModalOpen(false)
    if (!pushPollRef.current.transactionReference) {
      setCurrentTxStatus(null)
    }
  }

  const handleRequestPayment = async (mode: "push" | "link", retryData?: { amount: string; phone: string; rewardId?: string }) => {
    if (isFormLocked && !(mode === "push" && isSuccessModalOpen)) return

    const amount = retryData?.amount || requestForm.amount
    const phone = retryData?.phone || requestForm.payerPhone

    const amountNum = parseFloat(amount)
    if (isNaN(amountNum) || amountNum < 1) {
      toast({
        variant: "destructive",
        title: "Invalid Amount",
        description: "Please enter a valid amount (minimum 1 ETB).",
      })
      return
    }

    if (!phone.trim()) {
      toast({
        variant: "destructive",
        title: "Phone Required",
        description: "Please provide a payer phone number.",
      })
      return
    }

    const trimmedPhone = phone.trim()
    const isValidEthiopianPhone = /^(?:\+251|251|09)\d{7,10}$/.test(trimmedPhone)
    if (!isValidEthiopianPhone) {
      toast({
        variant: "destructive",
        title: "Invalid Phone",
        description: "Please enter a valid Ethiopian phone number (e.g., 0912345678, +251..., or 251...).",
      })
      return
    }

    // Email is optional for Yagout — the server fills a default when it is
    // blank — but a malformed one would be rejected, so catch it here.
    const yagoutEmail = requestForm.customerEmail.trim()
    if (requestForm.method === "YAGOUT" && yagoutEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(yagoutEmail)) {
      toast({
        variant: "destructive",
        title: "Invalid Email",
        description: "Enter a valid customer email address, or leave it blank.",
      })
      return
    }

    // A reward can only go with a push. Never send the full bill when the
    // screen says a reward is applied.
    const rewardOn = !retryData && rewardApplied && requestForm.method === "BANK"
    if (rewardOn && (mode === "link" || !loyalty.quote)) {
      toast({
        variant: "destructive",
        title: mode === "link" ? "Reward can't be used with a link" : "Reward not ready",
        description:
          mode === "link" ? "Use Push Payment, or remove the reward first." : "Wait for the discounted amount, or remove the reward.",
      })
      return
    }
    const rewardId = retryData ? retryData.rewardId : rewardOn ? loyalty.quote?.rewardId : undefined

    setLastMode(mode)
    setGeneratedResult(null)
    if (mode === "push") {
      setCurrentTxStatus(null)
    }
    setPaymentFlowPhase(mode === "push" ? "push_submitting" : "link_submitting")

    const controller = new AbortController()
    const requestTimeoutMs = 90_000
    const requestTimeoutId = setTimeout(() => controller.abort(), requestTimeoutMs)

    try {
      const transactionId = `tx_${crypto.randomUUID().replace(/-/g, "")}`
      const timestamp = new Date().toISOString()
      const serviceDescription = requestForm.description || `Payment Request for Customer`
      const authToken = `demo_auth_${crypto.randomUUID().replace(/-/g, "")}`

      const payload = {
        merchantId: id,
        transactionId,
        userCredentials: {
          phone,
          authToken,
        },
        amount: amountNum,
        serviceDescription,
        timestamp,
        method: requestForm.method,
        payerPhone: phone,
        ...(rewardId ? { loyaltyRewardId: rewardId } : {}),
        ...(requestForm.method === "YAGOUT" && yagoutEmail ? { customerEmail: yagoutEmail } : {}),
        items:
          cart.length > 0
            ? cart.map((line) => ({ itemId: line.itemId, name: line.name, price: line.price, quantity: line.qty }))
            : undefined,
      }

      const endpoint = mode === "push" ? "/api/payments/push" : "/api/payments/link"
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "Request Failed",
          description: data?.error || "Please check the inputs and try again.",
        })
        setPaymentFlowPhase("idle")
        return
      }

      await refreshTransactions()

      setLastRequestDetails({
        amount: rewardId && typeof data?.amount === "number" ? String(data.amount) : amount,
        phone,
        ...(rewardId ? { reward: { rewardId, billAmount: amount } } : {}),
      })

      if (mode === "push") {
        const transactionReference = data?.transactionReference as string | undefined
        setGeneratedResult({ transactionReference })

        if (transactionReference) {
          setPaymentFlowPhase("idle")
          setIsRequestPanelOpen(false)
          setIsSuccessModalOpen(true)
          startPushStatusPolling(transactionReference)
        } else {
          setPaymentFlowPhase("idle")
          toast({
            variant: "destructive",
            title: "Unexpected Response",
            description: "Payment was accepted but no transaction reference was returned.",
          })
        }
        return
      }

      const linkTransactionReference = data?.transactionReference as string | undefined

      // Yagout is paid on the spot: POST the signed fields straight to Yagout's
      // checkout (it accepts only a browser form POST, never a plain redirect).
      // The phase stays locked so the button cannot fire twice mid-navigation.
      if (requestForm.method === "YAGOUT") {
        const yagoutForm = data?.yagoutForm as
          | { postUrl?: string; meId?: string; merchantRequest?: string; hash?: string }
          | undefined
        if (yagoutForm?.postUrl && yagoutForm.meId && yagoutForm.merchantRequest && yagoutForm.hash) {
          const form = document.createElement("form")
          form.method = "POST"
          form.action = yagoutForm.postUrl
          form.enctype = "application/x-www-form-urlencoded"
          const fields: Record<string, string> = {
            me_id: yagoutForm.meId,
            merchant_request: yagoutForm.merchantRequest,
            hash: yagoutForm.hash,
          }
          for (const [name, value] of Object.entries(fields)) {
            const input = document.createElement("input")
            input.type = "hidden"
            input.name = name
            input.value = value
            form.appendChild(input)
          }
          // A blocked submit throws nothing, so without this the button would
          // spin forever. The CSP violation event is the only signal we get.
          const onBlocked = (e: SecurityPolicyViolationEvent) => {
            if (e.effectiveDirective !== "form-action") return
            document.removeEventListener("securitypolicyviolation", onBlocked)
            form.remove()
            setPaymentFlowPhase("idle")
            toast({
              variant: "destructive",
              title: "Checkout Blocked",
              description: "The browser blocked the redirect to YagoutPay. Please contact support.",
            })
          }
          document.addEventListener("securitypolicyviolation", onBlocked)
          document.body.appendChild(form)
          form.submit()
          return
        }
        const yagoutUrl = data?.paymentUrl as string | undefined
        if (yagoutUrl) {
          window.location.assign(yagoutUrl)
          return
        }
        setPaymentFlowPhase("idle")
        toast({
          variant: "destructive",
          title: "Unexpected Response",
          description: "YagoutPay checkout could not be opened. Please try again.",
        })
        return
      }

      setGeneratedResult({
        paymentUrl: data?.paymentUrl as string | undefined,
        customerPinToken: data?.token as string | undefined,
        transactionReference: linkTransactionReference,
        method: requestForm.method,
      })
      setPaymentFlowPhase("idle")
      setIsRequestPanelOpen(false)
      setIsSuccessModalOpen(true)
      setRequestForm((prev) => ({ ...prev, amount: "", description: "" }))
      setCart([])
      setItemSearch("")

      if (requestForm.method === "MPGS" && linkTransactionReference) {
        setCurrentTxStatus(null)
        startMpgsStatusPolling(linkTransactionReference)
      }

      toast({
        title: "Payment Link Generated",
        description: "Share the secure payment link with your customer.",
      })
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === "AbortError"
      toast({
        variant: "destructive",
        title: isAbort ? "Request Timed Out" : "Connection Error",
        description: isAbort
          ? "The provider did not respond in time. You can retry the push payment."
          : "Could not reach the payment provider. Please check your connection and try again.",
      })
      setPaymentFlowPhase("idle")
    } finally {
      clearTimeout(requestTimeoutId)
    }
  }



  const isPending = merchant.status === "pending" || merchant.status === "branch_approved"
  const isApproved = merchant.status === "approved" || merchant.status === "active"

  /** Identifies the form state a cached MPGS link was generated for. */
  const mpgsFormSignature = () =>
    `${requestForm.amount}|${requestForm.description}|${requestForm.customerEmail.trim().toLowerCase()}`

  const handleMpgsAction = async (action: "qr" | "send") => {
    if (isFormLocked || mpgsBusy) return

    const amountNum = parseFloat(requestForm.amount)
    if (isNaN(amountNum) || amountNum < 1) {
      toast({
        variant: "destructive",
        title: "Invalid Amount",
        description: "Please enter a valid amount (minimum 1).",
      })
      return
    }

    const email = requestForm.customerEmail.trim()
    if (!email) {
      toast({
        variant: "destructive",
        title: "Email Required",
        description: "Please provide the customer's email address.",
      })
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast({
        variant: "destructive",
        title: "Invalid Email",
        description: "Please enter a valid email address (e.g. customer@example.com).",
      })
      return
    }

    if (!isApproved) {
      toast({
        variant: "destructive",
        title: "Merchant not active",
        description: "Payment requests unlock once your account is approved.",
      })
      return
    }

    const signature = mpgsFormSignature()
    const cached = mpgsLink && mpgsLink.signature === signature ? mpgsLink : null

    setMpgsBusy(action)
    setLastMode("link")
    setPaymentFlowPhase("link_submitting")

    const controller = new AbortController()
    const requestTimeoutId = setTimeout(() => controller.abort(), 90_000)

    try {
      if (cached) {
        setGeneratedResult({ transactionReference: cached.transactionReference, method: "MPGS" })

        if (action === "qr") {
          setMpgsView("qr")
          setIsRequestPanelOpen(false)
          setIsSuccessModalOpen(true)
          if (!pushPollRef.current.transactionReference) {
            startMpgsStatusPolling(cached.transactionReference)
          }
          return
        }

        const res = await fetch("/api/payments/mpgs/send-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            merchantId: id,
            transactionReference: cached.transactionReference,
          }),
          signal: controller.signal,
        })
        const data = await res.json().catch(() => ({}))

        if (!res.ok) {
          toast({
            variant: "destructive",
            title: "Could not send email",
            description: data?.error || "Please try again.",
          })
          return
        }

        setMpgsSentTo(data?.sentTo ?? email)
        setMpgsView("sent")
        setIsRequestPanelOpen(false)
        setIsSuccessModalOpen(true)
        if (!pushPollRef.current.transactionReference) {
          startMpgsStatusPolling(cached.transactionReference)
        }
        toast({
          title: "Payment link sent",
          description: "Payment link sent successfully to customer email.",
        })
        return
      }

      const transactionId = `tx_${crypto.randomUUID().replace(/-/g, "")}`
      const payload = {
        merchantId: id,
        transactionId,
        userCredentials: { authToken: `demo_auth_${crypto.randomUUID().replace(/-/g, "")}` },
        amount: amountNum,
        serviceDescription: requestForm.description || "Payment Request for Customer",
        timestamp: new Date().toISOString(),
        method: "MPGS",
        customerEmail: email,
        sendEmail: action === "send",
        items:
          cart.length > 0
            ? cart.map((line) => ({ itemId: line.itemId, name: line.name, price: line.price, quantity: line.qty }))
            : undefined,
      }

      const res = await fetch("/api/payments/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        toast({
          variant: "destructive",
          title: data?.linkCreated ? "Could not send email" : "Request Failed",
          description: data?.error || "Please check the inputs and try again.",
        })
        return
      }

      const paymentUrl = data?.paymentUrl as string | undefined
      const transactionReference = data?.transactionReference as string | undefined

      if (!paymentUrl || !transactionReference) {
        toast({
          variant: "destructive",
          title: "Unexpected Response",
          description: "The gateway did not return a payment link.",
        })
        return
      }

      setMpgsLink({ paymentUrl, transactionReference, signature })
      setGeneratedResult({ transactionReference, method: "MPGS" })
      await refreshTransactions()

      setCurrentTxStatus(null)
      startMpgsStatusPolling(transactionReference)

      if (action === "send") {
        setMpgsSentTo(data?.sentTo ?? email)
        setMpgsView("sent")
        toast({
          title: "Payment link sent",
          description: "Payment link sent successfully to customer email.",
        })
      } else {
        setMpgsView("qr")
        toast({
          title: "QR Code Ready",
          description: "Ask the customer to scan the code to pay.",
        })
      }

      setIsRequestPanelOpen(false)
      setIsSuccessModalOpen(true)
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === "AbortError"
      toast({
        variant: "destructive",
        title: isAbort ? "Request Timed Out" : "Connection Error",
        description: isAbort
          ? "The payment gateway did not respond in time. Please try again."
          : "Could not reach the payment gateway. Please check your connection.",
      })
    } finally {
      clearTimeout(requestTimeoutId)
      setMpgsBusy(null)
      setPaymentFlowPhase("idle")
    }
  }

  const formContent = (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto">
        <div className="px-5 py-3 stack-y-4">
          <div className={`stack-y-4 ${isFormLocked ? "pointer-events-none opacity-60" : ""}`}>
            <div className="stack-y-2">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Payment Method</Label>
              <RadioGroup
                defaultValue="BANK"
                value={requestForm.method}
                onValueChange={(val) => {
                  const method = val as "BANK" | "TELEBIRR" | "MPGS" | "YAGOUT"
                  setRequestForm((prev) => ({ ...prev, method }))
                  // Switching between a USD and an ETB method swaps the item list, so a
                  // cart built from the other currency's items no longer applies.
                  if (itemCurrencyForMethod(method) !== cartCurrency && cart.length > 0) {
                    setCart([])
                    setItemSearch("")
                    applyCartToForm([], "")
                  }
                }}
                className="grid grid-cols-4 gap-2"
                disabled={isFormLocked}
              >
                <div className="relative">
                  <RadioGroupItem
                    value="BANK"
                    id="bank"
                    className="peer sr-only"
                  />
                  <Label
                      htmlFor="bank"
                      className="flex flex-col items-center justify-center rounded-xl border-2 border-slate-100 bg-white p-2.5 hover:bg-slate-50 peer-data-[state=checked]:border-amber-600 has-data-[state=checked]:border-amber-600 cursor-pointer transition-all min-h-[80px]"
                    >
                      <div className="w-10 h-10 flex items-center justify-center">
                        <img 
                          src="/niblogo.png" 
                          alt="Nib Bank" 
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <span className="mt-1 text-[10px] font-medium text-slate-700">Nib Bank</span>
                    </Label>
                  <div className="absolute top-1.5 right-1.5 peer-data-[state=checked]:opacity-100 opacity-0 transition-opacity">
                    <CheckCircle2 className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                </div>
                <div className="relative">
                  <RadioGroupItem
                    value="YAGOUT"
                    id="yagout"
                    className="peer sr-only"
                  />
                  <Label
                    htmlFor="yagout"
                    className="flex flex-col items-center justify-center rounded-xl border-2 border-slate-100 bg-white p-2.5 hover:bg-slate-50 peer-data-[state=checked]:border-amber-600 has-data-[state=checked]:border-amber-600 cursor-pointer transition-all min-h-[80px]"
                  >
                    <div className="w-10 h-10 flex items-center justify-center">
                      <img src="/yagout.png" alt="YagoutPay" className="w-full h-full object-contain" />
                    </div>
                    <span className="mt-1 text-[10px] font-medium text-slate-700">YagoutPay</span>
                  </Label>
                  <div className="absolute top-1.5 right-1.5 peer-data-[state=checked]:opacity-100 opacity-0 transition-opacity">
                    <CheckCircle2 className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                </div>
                <div className="relative">
                  <RadioGroupItem
                    value="MPGS"
                    id="mpgs"
                    className="peer sr-only"
                    disabled={!MPGS_ENABLED}
                  />
                  <Label
                    htmlFor="mpgs"
                    title={MPGS_ENABLED ? undefined : "Card payments are coming soon"}
                    className={`flex flex-col items-center justify-center rounded-xl border-2 border-slate-100 bg-white p-2.5 peer-data-[state=checked]:border-amber-600 has-data-[state=checked]:border-amber-600 transition-all min-h-[80px] ${
                      MPGS_ENABLED ? "hover:bg-slate-50 cursor-pointer" : "cursor-not-allowed"
                    }`}
                  >
                    <div className={`w-10 h-10 flex items-center justify-center ${MPGS_ENABLED ? "" : "opacity-50 grayscale"}`}>
                      <img
                        src="/mastercard.svg"
                        alt="Mastercard"
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <span className={`mt-1 text-[10px] font-medium ${MPGS_ENABLED ? "text-slate-700" : "text-slate-400"}`}>Mastercard</span>
                  </Label>
                  {!MPGS_ENABLED && (
                    <span className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-500 px-1.5 py-px text-[8px] font-bold uppercase tracking-wide text-white shadow-sm">
                      Coming soon
                    </span>
                  )}
                  <div className="absolute top-1.5 right-1.5 peer-data-[state=checked]:opacity-100 opacity-0 transition-opacity">
                    <CheckCircle2 className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                </div>
                <div className="relative">
                  <RadioGroupItem value="TELEBIRR" id="telebirr" className="peer sr-only" disabled />
                  <Label
                    htmlFor="telebirr"
                    title="Telebirr payments are coming soon"
                    className="flex flex-col items-center justify-center rounded-xl border-2 border-slate-100 bg-white p-2.5 transition-all min-h-[80px] cursor-not-allowed"
                  >
                    <div className="w-10 h-10 flex items-center justify-center opacity-50 grayscale">
                      <img src="/telebirr.png" alt="Telebirr" className="w-full h-full object-contain" />
                    </div>
                    <span className="mt-1 text-[10px] font-medium text-slate-400">Telebirr</span>
                  </Label>
                  <span className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-500 px-1.5 py-px text-[8px] font-bold uppercase tracking-wide text-white shadow-sm">
                    Coming soon
                  </span>
                </div>
              </RadioGroup>
            </div>

            {isYagout && (
              <div className="stack-y-1.5">
                <Label htmlFor="yagoutEmail" className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Customer Email <span className="font-medium normal-case tracking-normal text-slate-400">(optional)</span>
                </Label>
                <div className="relative group transition-all duration-200">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 group-focus-within:text-slate-600 transition-colors" />
                  <Input
                    id="yagoutEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="customer@example.com"
                    className="h-10 rounded-lg border-slate-200 bg-white pl-9 text-sm focus-visible:ring-slate-200 focus-visible:border-slate-300 transition-all shadow-xs"
                    disabled={isFormLocked}
                    value={requestForm.customerEmail}
                    onChange={(e) => setRequestForm({ ...requestForm, customerEmail: e.target.value })}
                  />
                </div>
                <p className="text-[9px] text-slate-400 leading-tight">
                  Leave blank if the customer has no email.
                </p>
              </div>
            )}

            {isMpgs ? (
              <div className="stack-y-1.5">
                <Label htmlFor="customerEmail" className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Customer Email</Label>
                <div className="relative group transition-all duration-200">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 group-focus-within:text-slate-600 transition-colors" />
                  <Input
                    id="customerEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="customer@example.com"
                    className="h-10 rounded-lg border-slate-200 bg-white pl-9 text-sm focus-visible:ring-slate-200 focus-visible:border-slate-300 transition-all shadow-xs"
                    required
                    disabled={isFormLocked}
                    value={requestForm.customerEmail}
                    onChange={(e) => setRequestForm({ ...requestForm, customerEmail: e.target.value })}
                  />
                </div>
                <p className="text-[9px] text-slate-400 leading-tight">
                  The payment link is emailed to this address.
                </p>
              </div>
            ) : (
              <div className="stack-y-1.5">
                <Label htmlFor="phone" className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Customer Phone</Label>
                <div className="relative group transition-all duration-200">
                  <Phone className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 group-focus-within:text-slate-600 transition-colors" />
                  <Input
                    id="phone"
                    type="tel"
                    placeholder="0912345678"
                    className="h-10 rounded-lg border-slate-200 bg-white pl-9 text-sm focus-visible:ring-slate-200 focus-visible:border-slate-300 transition-all shadow-xs"
                    required
                    disabled={isFormLocked}
                    value={requestForm.payerPhone}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^\d+]/g, '');
                      if (val.length <= 13) {
                        setRequestForm({ ...requestForm, payerPhone: val });
                      }
                    }}
                  />
                </div>
              </div>
            )}
            <div className="stack-y-1.5">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Description</Label>

              {catalogItems.length > 0 ? (
                <>
                  <div
                    ref={itemFieldRef}
                    className="flex min-h-[42px] flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 transition-all focus-within:border-slate-300 focus-within:ring-2 focus-within:ring-slate-200 shadow-xs"
                  >
                    {cart.map((line) => (
                      <div
                        key={line.itemId}
                        className="flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 py-0.5 pl-2 pr-1 text-[11px] text-amber-900"
                      >
                        <span className="max-w-[90px] truncate font-medium">{line.name}</span>
                        <button
                          type="button"
                          disabled={isFormLocked}
                          onClick={() => updateCartQty({ id: line.itemId, name: line.name, price: line.price }, line.qty - 1)}
                          className="flex h-4 w-4 items-center justify-center rounded-full text-amber-600 hover:bg-amber-100 disabled:opacity-50"
                          aria-label={`Decrease ${line.name} quantity`}
                        >
                          <Minus className="h-2.5 w-2.5" />
                        </button>
                        <span className="min-w-[10px] text-center font-semibold">{line.qty}</span>
                        <button
                          type="button"
                          disabled={isFormLocked}
                          onClick={() => updateCartQty({ id: line.itemId, name: line.name, price: line.price }, line.qty + 1)}
                          className="flex h-4 w-4 items-center justify-center rounded-full text-amber-600 hover:bg-amber-100 disabled:opacity-50"
                          aria-label={`Increase ${line.name} quantity`}
                        >
                          <Plus className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isFormLocked}
                          onClick={() => updateCartQty({ id: line.itemId, name: line.name, price: line.price }, 0)}
                          className="flex h-4 w-4 items-center justify-center rounded-full text-amber-600 hover:bg-rose-100 hover:text-rose-600 disabled:opacity-50"
                          aria-label={`Remove ${line.name}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    ))}
                    <div className="flex min-w-[100px] flex-1 items-center gap-1.5">
                      {cart.length === 0 && <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                      <input
                        ref={itemSearchInputRef}
                        type="text"
                        disabled={isFormLocked}
                        placeholder={cart.length === 0 ? "Order #1022, or search your items…" : "Add more…"}
                        className="h-6 min-w-0 flex-1 border-0 bg-transparent text-xs text-slate-700 outline-hidden placeholder:text-slate-400 disabled:opacity-50"
                        value={itemSearch}
                        onChange={(e) => {
                          const val = e.target.value
                          setItemSearch(val)
                          setShowItemPicker(true)
                          applyCartToForm(cart, val)
                        }}
                        onFocus={() => setShowItemPicker(true)}
                        onKeyDown={(e) => {
                          if (e.key === "Backspace" && itemSearch === "" && cart.length > 0) {
                            removeLastCartItem()
                          }
                        }}
                      />
                      {itemSearch && (
                        <button
                          type="button"
                          onClick={() => {
                            setItemSearch("")
                            applyCartToForm(cart, "")
                            itemSearchInputRef.current?.focus()
                          }}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-slate-300 hover:text-slate-600"
                          aria-label="Clear search"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {showItemPicker &&
                    !isFormLocked &&
                    itemPickerStyle &&
                    typeof document !== "undefined" &&
                    createPortal(
                      <div
                        ref={itemPickerDropdownRef}
                        style={itemPickerStyle}
                        className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg"
                      >
                        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-3 py-1.5">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Select items</span>
                          <button
                            type="button"
                            onClick={() => setShowItemPicker(false)}
                            className="flex h-5 w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                            aria-label="Close item list"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="max-h-48 overflow-y-auto">
                          {filteredCatalogItems.length === 0 ? (
                            <p className="px-3 py-2 text-xs text-slate-400">No matching items.</p>
                          ) : (
                            filteredCatalogItems.map((item) => {
                              const line = cart.find((c) => c.itemId === item.id)
                              return (
                                <div
                                  key={item.id}
                                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-amber-50/60"
                                >
                                  <label className="flex flex-1 min-w-0 items-center gap-2 cursor-pointer">
                                    <Checkbox
                                      checked={!!line}
                                      onCheckedChange={(checked) => updateCartQty(item, checked ? 1 : 0)}
                                    />
                                    <span className="truncate text-slate-700">
                                      {item.name}{" "}
                                      <span className="font-semibold text-[#754319]">{item.currency} {item.price.toLocaleString()}</span>
                                    </span>
                                  </label>
                                  {line && (
                                    <div className="flex shrink-0 items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => updateCartQty(item, line.qty - 1)}
                                        className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-200 text-slate-500 hover:bg-white"
                                        aria-label={`Decrease ${item.name} quantity`}
                                      >
                                        <Minus className="h-3 w-3" />
                                      </button>
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        value={line.qty}
                                        onChange={(e) => {
                                          const digits = e.target.value.replace(/\D/g, "")
                                          if (digits === "") return
                                          updateCartQty(item, Math.max(1, Math.min(999, Number(digits))))
                                        }}
                                        className="h-5 w-8 rounded border border-slate-200 text-center text-xs"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => updateCartQty(item, line.qty + 1)}
                                        className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-200 text-slate-500 hover:bg-white"
                                        aria-label={`Increase ${item.name} quantity`}
                                      >
                                        <Plus className="h-3 w-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )
                            })
                          )}
                        </div>
                      </div>,
                      document.body
                    )}
                </>
              ) : (
                <div className="relative group transition-all duration-200">
                  <FileText className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400 group-focus-within:text-slate-600 transition-colors" />
                  <Textarea
                    id="description"
                    placeholder="Order #1022"
                    className="min-h-[60px] max-h-[100px] rounded-lg border-slate-200 bg-white pl-9 py-2 text-sm focus-visible:ring-slate-200 focus-visible:border-slate-300 transition-all resize-none shadow-xs"
                    disabled={isFormLocked}
                    value={requestForm.description}
                    onChange={(e) => {
                      if (e.target.value.length <= DESCRIPTION_MAX_LENGTH) {
                        setRequestForm({ ...requestForm, description: e.target.value });
                      }
                    }}
                  />
                </div>
              )}
            </div>

            <div className="stack-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="amount" className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Amount ({cartCurrency})</Label>
                {catalogItems.length > 0 && (
                  <span className="text-[9px] font-medium text-slate-400">Calculated from items</span>
                )}
              </div>
              <div className="relative group transition-all duration-200">
                <Wallet className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 group-focus-within:text-slate-600 transition-colors" />
                <Input
                  id="amount"
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  className={`h-10 rounded-lg border-slate-200 pl-9 font-medium text-sm text-slate-800 focus-visible:ring-slate-200 focus-visible:border-slate-300 transition-all shadow-xs ${catalogItems.length > 0 ? "bg-slate-50 cursor-not-allowed" : "bg-white"}`}
                  required
                  disabled={isFormLocked}
                  readOnly={catalogItems.length > 0}
                  value={requestForm.amount}
                  onChange={(e) => {
                    if (catalogItems.length > 0) return
                    const val = e.target.value;
                    if (val === "" || /^([1-9]\d{0,5})(\.\d{0,2})?$/.test(val)) {
                      setRequestForm({ ...requestForm, amount: val });
                    }
                  }}
                />
              </div>
              {requestForm.method === "BANK" && (
                <LoyaltyDiscountLine
                  quote={loyalty.quote}
                  error={loyalty.error}
                  loading={loyalty.loading}
                  applied={rewardApplied}
                  disabled={isFormLocked}
                  onAppliedChange={setRewardApplied}
                />
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="shrink-0 p-5 border-t border-slate-50 bg-white rounded-b-2xl">
        {isMpgs ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Button
              type="button"
              onClick={() => handleMpgsAction("qr")}
              className="h-10 rounded-xl bg-white border border-amber-200 text-amber-900 hover:bg-amber-50 text-xs font-bold shadow-xs transition-all"
              disabled={isFormLocked || !isApproved}
            >
              {mpgsBusy === "qr" ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <QrCode className="mr-1.5 h-3.5 w-3.5" />
              )}
              {mpgsBusy === "qr" ? "Generating…" : "Generate QR Code"}
            </Button>
            <Button
              type="button"
              onClick={() => handleMpgsAction("send")}
              className="h-10 rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all text-xs font-bold"
              disabled={isFormLocked || !isApproved}
            >
              {mpgsBusy === "send" ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-3.5 w-3.5" />
              )}
              {mpgsBusy === "send" ? "Sending…" : "Send Payment Link"}
            </Button>
          </div>
        ) : isYagout ? (
          // Hosted checkout: Pay redirects this browser to Yagout's own page,
          // so there is no USSD prompt to push and no link to hand out.
          <div className="grid grid-cols-1 gap-3">
            <Button
              type="button"
              onClick={() => handleRequestPayment("link")}
              className="h-10 rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all text-xs font-bold"
              disabled={isFormLocked || !isApproved}
            >
              {isLinkSubmitting ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wallet className="mr-1.5 h-3.5 w-3.5" />
              )}
              {isLinkSubmitting ? "Redirecting…" : "Pay"}
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Button
              type="button"
              onClick={() => handleRequestPayment("push")}
              className="h-10 rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all text-xs font-bold"
              disabled={isFormLocked || !isApproved}
            >
              {isPushSubmitting ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
              )}
              {isPushSubmitting ? "Sending…" : "Push Payment"}
            </Button>
            <Button
              type="button"
              onClick={() => handleRequestPayment("link")}
              className="h-10 rounded-xl bg-white border border-amber-200 text-amber-900 hover:bg-amber-50 text-xs font-bold shadow-xs transition-all"
              disabled={isFormLocked || !isApproved}
            >
              {isLinkSubmitting ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Copy className="mr-1.5 h-3.5 w-3.5" />
              )}
              Generate Link
            </Button>
          </div>
        )}
      </div>
    </div>
  )

  const copyText = async (value: string, key: string) => {
    await navigator.clipboard.writeText(value)
    setCopied(key)
    setTimeout(() => setCopied(null), 1400)
    toast({ title: "Copied", description: "Value copied to clipboard." })
  }

  const handleShare = async () => {
    if (!generatedResult?.paymentUrl) return

    if (navigator.share) {
      try {
        await navigator.share({
          title: `Payment for ${merchant.name}`,
          text: `Pay ${merchant.name} - ${requestForm.description || "Payment Request"}`,
          url: generatedResult.paymentUrl,
        })
        toast({ title: "Shared successfully" })
      } catch (error) {
        if ((error as any).name !== "AbortError") {
          toast({ variant: "destructive", title: "Share failed" })
        }
      }
    } else {
      // Fallback: Copy to clipboard and show toast
      copyText(generatedResult.paymentUrl, "shareFallback")
      toast({ title: "Share not supported", description: "Link copied to clipboard instead." })
    }
  }

  return (
    <div className="stack-y-4 pb-4">
      <section className="rounded-2xl border border-amber-200/30 bg-white/80 p-4 sm:p-5 md:rounded-3xl md:p-6 shadow-md md:shadow-xl backdrop-blur-md">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="stack-y-3">
            <div>
              <p className="text-[9px] md:text-[10px] uppercase tracking-[0.2em] text-amber-700/70">Merchant Dashboard</p>
              <div className="mt-1.5 md:mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 md:gap-3">
                <h1 className="min-w-0 wrap-break-word text-xl md:text-3xl leading-tight font-bold text-[#5b371f] md:leading-9">
                  Welcome back, {merchant.name}
                </h1>
                <div className="flex items-center gap-1 md:gap-1.5 px-2 md:px-2.5 py-0.5 md:py-1 rounded-full bg-emerald-50 border border-emerald-100/50">
                  <CheckCircle2 className="w-3 h-3 md:w-3.5 md:h-3.5 text-emerald-600" />
                  <span className="text-[9px] md:text-[10px] font-bold uppercase tracking-wider text-emerald-700">Verified</span>
                </div>
              </div>
            </div>
            
            <div className="flex flex-wrap items-center gap-2 md:gap-3">
              <div className="flex items-center gap-1.5 md:gap-2.5 group cursor-pointer" onClick={() => copyText(merchant.accountNumber, "acc")}>
                <div className="flex items-center gap-1.5 md:gap-2 px-2.5 md:px-3 py-1 md:py-1.5 rounded-xl bg-amber-50/50 border border-amber-100/50 transition-all hover:bg-amber-100/50 hover:border-amber-200/50">
                  <Wallet className="w-3 h-3 md:w-3.5 md:h-3.5 text-amber-700" />
                  <span className="text-xs md:text-sm font-bold text-amber-900/80 font-mono tracking-wider">{merchant.accountNumber}</span>
                  {copied === "acc" ? (
                    <CheckCircle2 className="w-3 h-3 md:w-3.5 md:h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3 md:w-3.5 md:h-3.5 text-amber-400 group-hover:text-amber-600 transition-colors" />
                  )}
                </div>
                <span className="text-[9px] md:text-[10px] font-bold text-amber-700/40 uppercase tracking-tight group-hover:text-amber-700/60 transition-colors">Settlement Account</span>
              </div>

              {subsidiaryAccountNumber && (
                <div className="flex items-center gap-1.5 md:gap-2.5 group cursor-pointer" onClick={() => copyText(subsidiaryAccountNumber, "sub")}>
                  <div className="flex items-center gap-1.5 md:gap-2 px-2.5 md:px-3 py-1 md:py-1.5 rounded-xl bg-amber-50/50 border border-amber-100/50 transition-all hover:bg-amber-100/50 hover:border-amber-200/50">
                    <Landmark className="w-3 h-3 md:w-3.5 md:h-3.5 text-amber-700" />
                    <span className="text-xs md:text-sm font-bold text-amber-900/80 font-mono tracking-wider">{subsidiaryAccountNumber}</span>
                    {copied === "sub" ? (
                      <CheckCircle2 className="w-3 h-3 md:w-3.5 md:h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3 md:w-3.5 md:h-3.5 text-amber-400 group-hover:text-amber-600 transition-colors" />
                    )}
                  </div>
                  <span className="text-[9px] md:text-[10px] font-bold text-amber-700/40 uppercase tracking-tight group-hover:text-amber-700/60 transition-colors">Subsidiary Account</span>
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              disabled={!isApproved}
              className="rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all px-3 md:px-6"
              onClick={() => setIsRequestPanelOpen(true)}
            >
              <Sparkles className="mr-1.5 md:mr-2 h-3.5 w-3.5 md:h-4 md:w-4" />
              <span className="text-xs md:text-sm font-bold">Push Payment</span>
            </Button>
          </div>
        </div>
      </section>

      {!isApproved && (
        <Card className={`mt-4 rounded-3xl border ${isPending ? "border-amber-200 bg-amber-50/90" : "border-rose-200 bg-rose-50/90"}`}>
          <CardContent className="relative p-4">
            <div className="relative flex items-start justify-between">
              {isPending ? <Clock className="w-5 h-5 text-amber-600 mt-0.5" /> : <AlertCircle className="w-5 h-5 text-rose-600 mt-0.5" />}
              <div>
                <p className="font-semibold text-sm">Account status: {merchant.status === 'branch_approved' ? 'Initial Review OK' : merchant.status}</p>
                <p className="text-xs text-muted-foreground">
                  {isPending ? "Payment requests unlock once your account is approved." : merchant.rejectionReason || "Application requires updates."}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <section className="mt-4 md:mt-6">
        <div className="mb-3 flex flex-col gap-2 md:mb-4">
          <div className="flex items-center justify-between">
            <div className="flex p-1 bg-amber-50/50 border border-amber-100/50 rounded-xl">
              {(["today", "week", "month", "year"] as const).map((range) => (
                <button
                  key={range}
                  onClick={() => setTimeRange(range)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all sm:px-4 ${
                    timeRange === range
                      ? "bg-white text-amber-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                >
                  {range.charAt(0).toUpperCase() + range.slice(1)}
                </button>
              ))}
            </div>
          </div>
          {stats && (
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800/60 ml-1">
              {stats.formattedDateRange}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
          {/* Revenue Card */}
          <Card className="card-honey-glass overflow-hidden rounded-3xl border-amber-200/20 bg-white/80 shadow-xl backdrop-blur-md transition-all duration-300 hover:-translate-y-1.5 hover:shadow-2xl hover:bg-white/90">
            <CardContent className="p-4 sm:p-6">
              <div className="flex flex-col">
                <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-amber-800/60 mb-1">Revenue</p>
                {(stats?.currentTotals.length ? stats.currentTotals : [{ currency: CBS_CURRENCY, total: 0 }]).map(({ currency, total }) => (
                  <div key={currency} className="flex items-baseline gap-2">
                    <span className="text-2xl font-black text-[#5b371f] sm:text-3xl">
                      {stats ? total.toLocaleString(undefined, { minimumFractionDigits: 2 }) : "—"}
                    </span>
                    <span className="text-sm font-bold text-amber-800/40">{currency}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Sales Overview Card */}
          <Card className="card-honey-glass overflow-hidden rounded-3xl border-amber-200/20 bg-white/80 shadow-xl backdrop-blur-md transition-all duration-300 hover:-translate-y-1.5 hover:shadow-2xl hover:bg-white/90">
            <CardContent className="p-4 sm:p-6">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-amber-800/60 mb-1">Sales Overview</p>
                  {(stats?.currentTotals.length ? stats.currentTotals : [{ currency: CBS_CURRENCY, total: 0 }]).map(({ currency, total }) => (
                    <div key={currency} className="flex items-baseline gap-2">
                      <span className="text-2xl font-black text-[#5b371f] sm:text-3xl">
                        {stats ? total.toLocaleString(undefined, { minimumFractionDigits: 2 }) : "—"}
                      </span>
                      <span className="text-sm font-bold text-amber-800/40">{currency}</span>
                    </div>
                  ))}
                </div>
                {stats && stats.trend !== 0 && (
                  <div className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold ${
                    stats.trend > 0 
                      ? "bg-emerald-50 text-emerald-600 border border-emerald-100" 
                      : "bg-rose-50 text-rose-600 border border-rose-100"
                  }`}>
                    {stats.trend > 0 ? (
                      <TrendingUp className="w-3 h-3" />
                    ) : (
                      <TrendingUp className="w-3 h-3 rotate-180" />
                    )}
                    {stats.trend > 0 ? "+" : "-"}{stats.trendLabel}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {orderSettings.newBadgeEnabled && (
        <NewOrdersPanel
          orders={newOrders}
          merchantName={merchant.name}
          serverNowMs={serverNowMs}
          printEnabled={orderSettings.printEnabled}
          currency={(tx) => transactionCurrency(tx, merchant)}
          onDismiss={markServed}
          soundOn={orderSoundOn}
          onToggleSound={toggleOrderSound}
          onPrintInfoSaved={(txId, printInfo) =>
            setTransactions((prev) => prev.map((t) => (t.id === txId ? { ...t, printInfo } : t)))
          }
        />
      )}

      <LoyaltyPanel merchantId={id} refreshKey={salesSignature} onRedeemed={refreshTransactions} />

      <section className="mt-4 grid grid-cols-1 gap-4">
        <Card className="rounded-3xl border-amber-200/30 bg-white/80 shadow-xl backdrop-blur-xs">
          <CardContent className="p-4 sm:p-5">
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
                <h2 className="font-semibold text-[#5b371f] text-lg">Recent Activity</h2>
                <p className="text-xs text-amber-800/60 leading-5">
                  {stats
                    ? `${stats.transactionCount} transaction${stats.transactionCount === 1 ? "" : "s"} ${timeRange === 'today' ? 'today' : `this ${timeRange}`}`
                    : "Loading..."}
                </p>
              </div>
              <Link href={`/merchant/${id}/transactions`} className="inline-flex min-h-11 items-center text-sm font-medium text-amber-700">
                View All Transactions <ArrowUpRight className="ml-1 h-4 w-4" />
              </Link>
            </div>
            <div className="stack-y-2">
              {recentTransactions.map((tx) => (
                <div key={tx.id} className="group flex flex-col gap-3 rounded-2xl border border-amber-200/30 bg-linear-to-r from-amber-50/50 to-white/50 p-3 transition-all hover:-translate-y-0.5 hover:shadow-lg hover:shadow-amber-200/20 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#5b371f] wrap-break-word">{tx.description}</p>
                    <p className="text-xs leading-5 text-amber-800/60 wrap-break-word">{tx.payerPhone || "Web checkout"} • {paymentMethodLabel(tx.paymentMethod)} • {new Date(tx.timestamp).toLocaleDateString(undefined, { timeZone: ADDIS_TIME_ZONE })}</p>
                  </div>
                  <div className="text-left sm:text-right flex items-center gap-3">
                    <div>
                      <p className="font-semibold text-[#5b371f]">{formatAmount(tx.amount, transactionCurrency(tx, merchant))}</p>
                      <LoyaltyDiscountNote loyalty={tx.userCredentials?.loyalty} />
                      <Badge
                        variant="outline"
                        className={`mt-1 whitespace-nowrap text-[10px] capitalize ${
                          tx.status === "success"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : nonTerminalStatuses.includes(tx.status)
                            ? "border-amber-200 bg-amber-50 text-amber-700"
                            : "border-rose-200 bg-rose-50 text-rose-700"
                        }`}
                      >
                        {tx.status === "success"
                          ? "Success"
                          : tx.status === "processing"
                            ? "Pending for Review"
                            : nonTerminalStatuses.includes(tx.status)
                              ? "Initiated"
                              : "Failed"}
                      </Badge>
                    </div>
                    {orderSettings.printEnabled && (
                      <PrintOrderButton
                        transaction={tx}
                        merchantName={merchant.name}
                        onSaved={(printInfo) =>
                          setTransactions((prev) => prev.map((t) => (t.id === tx.id ? { ...t, printInfo } : t)))
                        }
                      />
                    )}
                  </div>
                </div>
              ))}
              {stats && recentActivityTransactions.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No transactions {timeRange === 'today' ? 'today' : `this ${timeRange}`}.
                </p>
              )}
            </div>
            {recentActivityPageCount > 1 && (
              <div className="mt-3 flex items-center justify-between pt-3 border-t border-amber-100/50">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-lg font-semibold text-amber-800/70 gap-1 px-2"
                  onClick={() => setRecentActivityPage((p) => Math.max(0, p - 1))}
                  disabled={safeRecentActivityPage === 0}
                >
                  <ChevronLeft className="w-4 h-4" /> Previous
                </Button>
                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800/50">
                  Page {safeRecentActivityPage + 1} of {recentActivityPageCount}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-lg font-semibold text-amber-800/70 gap-1 px-2"
                  onClick={() => setRecentActivityPage((p) => Math.min(recentActivityPageCount - 1, p + 1))}
                  disabled={safeRecentActivityPage >= recentActivityPageCount - 1}
                >
                  Next <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

      </section>

      <Sheet open={isMobile && isRequestPanelOpen} onOpenChange={handleRequestPanelOpenChange}>
        <SheetContent
            side="bottom"
            className="max-h-[85vh] overflow-y-auto rounded-t-3xl border-0 bg-white px-4 pb-[max(env(safe-area-inset-bottom),1.25rem)]"
            onInteractOutside={preventLockedModalDismiss}
            onEscapeKeyDown={preventLockedModalDismiss}
          >
          <div className="mx-auto mb-1 mt-1 h-1 w-10 shrink-0 rounded-full bg-[#754319]/25" />
          <SheetHeader className="text-left mb-3">
            <SheetTitle className="text-xl text-[#5b371f]">Request payment</SheetTitle>
            <SheetDescription className="text-xs">
              {lastMode === "push"
                ? "Push a USSD PIN prompt instantly"
                : lastMode === "link"
                ? "Generate a secure link to share"
                : "Choose payment method and details"}
            </SheetDescription>
          </SheetHeader>
          {formContent}
        </SheetContent>
      </Sheet>

      <Dialog open={!isMobile && isRequestPanelOpen} onOpenChange={handleRequestPanelOpenChange}>
        <DialogContent
          className="max-w-sm border border-slate-100 bg-white p-0 rounded-2xl shadow-xs overflow-hidden flex flex-col max-h-[90vh]"
          onInteractOutside={preventLockedModalDismiss}
          onEscapeKeyDown={preventLockedModalDismiss}
        >
          <DialogHeader className="text-center p-5 border-b border-slate-50 shrink-0">
            <DialogTitle className="text-lg font-bold text-slate-800 leading-none">Request payment</DialogTitle>
            <DialogDescription className="text-slate-500 text-[11px] mt-1.5">
              {lastMode === "push"
                ? "USSD PIN prompt will be sent instantly"
                : lastMode === "link"
                ? "Generate a secure link to share"
                : "Choose payment method and details"}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-hidden">
            {formContent}
          </div>
        </DialogContent>
      </Dialog>

      {/* Success Modal (Link or Push) */}
      <Dialog open={isSuccessModalOpen} onOpenChange={handleSuccessModalOpenChange}>
        <DialogContent 
          className="max-w-sm border border-slate-100 bg-white p-0 rounded-2xl shadow-xs overflow-hidden max-h-[90vh]"
          onInteractOutside={preventSuccessModalDismiss}
          onEscapeKeyDown={preventSuccessModalDismiss}
        >
          <div className="p-5 text-center border-b border-slate-50">
            {lastMode === "link" && generatedResult?.method === "MPGS" && currentTxStatus === "success" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-emerald-50 rounded-full flex items-center justify-center mb-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                </div>
                <h3 className="text-lg font-bold text-emerald-800 tracking-tight leading-none">Payment Received</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">Funds captured by the card gateway.</p>
              </>
            ) : lastMode === "link" && generatedResult?.method === "MPGS" && currentTxStatus === "failed" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-rose-50 rounded-full flex items-center justify-center mb-3">
                  <ShieldAlert className="w-5 h-5 text-rose-600" />
                </div>
                <h3 className="text-lg font-bold text-rose-800 tracking-tight leading-none">Payment Failed</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">The card payment did not complete.</p>
              </>
            ) : lastMode === "link" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-emerald-50 rounded-full flex items-center justify-center mb-3">
                  {generatedResult?.method === "MPGS" && mpgsView === "qr" ? (
                    <QrCode className="w-5 h-5 text-emerald-600" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  )}
                </div>
                <h3 className="text-lg font-bold text-slate-800 tracking-tight leading-none">
                  {generatedResult?.method === "MPGS"
                    ? mpgsView === "qr"
                      ? "QR Code Ready"
                      : "Payment Link Sent"
                    : "Payment Link Ready"}
                </h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">
                  {generatedResult?.method === "MPGS"
                    ? mpgsView === "qr"
                      ? "Scan to pay securely by card"
                      : "Delivered to the customer's email"
                    : "Secure checkout link generated"}
                </p>
              </>
            ) : paymentFlowPhase === "push_submitting" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-amber-50 rounded-full flex items-center justify-center mb-3">
                  <Loader2 className="w-5 h-5 text-amber-600 animate-spin" />
                </div>
                <h3 className="text-lg font-bold text-slate-800 tracking-tight leading-none">Sending Push…</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">Contacting payment provider</p>
              </>
            ) : currentTxStatus === "success" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-emerald-50 rounded-full flex items-center justify-center mb-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                </div>
                <h3 className="text-lg font-bold text-emerald-800 tracking-tight leading-none">Payment Successful</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">Transaction completed successfully</p>
              </>
            ) : currentTxStatus === "failed" ? (
              <>
                <div className="mx-auto w-10 h-10 bg-rose-50 rounded-full flex items-center justify-center mb-3">
                  <ShieldAlert className="w-5 h-5 text-rose-600" />
                </div>
                <h3 className="text-lg font-bold text-rose-800 tracking-tight leading-none">Payment Failed</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">Transaction could not be completed</p>
              </>
            ) : (
              <>
                <div className="mx-auto w-10 h-10 bg-amber-50 rounded-full flex items-center justify-center mb-3">
                  <Loader2 className="w-5 h-5 text-amber-600 animate-spin" />
                </div>
                <h3 className="text-lg font-bold text-slate-800 tracking-tight leading-none">Processing Payment</h3>
                <p className="text-slate-500 mt-1.5 text-[11px]">
                  {isYagoutResult ? "Awaiting YagoutPay confirmation" : "Sent to customer phone"}
                </p>
              </>
            )}
          </div>
          
          <div className="p-5 stack-y-4 bg-slate-50/50 overflow-y-auto">
            {lastMode === "link" && generatedResult?.method === "MPGS" ? (
              <>
                {currentTxStatus === "success" ? (
                  <div className="flex flex-col items-center gap-2 p-5 rounded-xl bg-emerald-50/50 border border-emerald-100">
                    <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-xs">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    </div>
                    <p className="text-xs font-bold text-emerald-800 text-center leading-snug">
                      Payment received. Funds captured by the card gateway.
                    </p>
                    {mpgsSentTo && (
                      <p className="text-[11px] font-medium text-slate-600 break-all text-center">
                        {mpgsSentTo}
                      </p>
                    )}
                  </div>
                ) : currentTxStatus === "failed" ? (
                  <div className="flex flex-col items-center gap-2 p-5 rounded-xl bg-rose-50/50 border border-rose-100">
                    <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-xs">
                      <ShieldAlert className="w-5 h-5 text-rose-600" />
                    </div>
                    <p className="text-xs font-bold text-rose-800 text-center leading-snug">
                      Payment failed. The card payment did not complete.
                    </p>
                    {mpgsSentTo && (
                      <p className="text-[11px] font-medium text-slate-600 break-all text-center">
                        {mpgsSentTo}
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    {mpgsView === "qr" ? (
                      <div className="flex flex-col items-center gap-3">
                        <div className="p-4 bg-white rounded-2xl border border-amber-200/60 shadow-xs">
                          <QRCodeCanvas
                            value={mpgsLink?.paymentUrl ?? ""}
                            size={180}
                            level="H"
                            includeMargin
                            bgColor="#FFFFFF"
                            fgColor="#000000"
                          />
                        </div>
                        <p className="text-[11px] text-slate-500 text-center leading-relaxed px-2">
                          Ask the customer to scan this code with their phone camera to open the
                          secure card payment page.
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2 p-4 rounded-xl bg-emerald-50/50 border border-emerald-100">
                        <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center">
                          <Mail className="w-5 h-5 text-emerald-600" />
                        </div>
                        <p className="text-xs font-bold text-emerald-800 text-center leading-snug">
                          Payment link sent successfully to customer email.
                        </p>
                        {mpgsSentTo && (
                          <p className="text-[11px] font-medium text-slate-600 break-all text-center">
                            {mpgsSentTo}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-2.5 p-3 rounded-xl border shadow-xs bg-slate-100/50 border-slate-200">
                      <div className="w-7 h-7 rounded-full bg-white flex items-center justify-center shrink-0">
                        <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin" />
                      </div>
                      <div className="text-[10px] text-slate-700">
                        <p className="font-bold text-slate-900 leading-tight">Waiting for customer payment</p>
                        <p className="text-slate-500 mt-0.5 leading-tight">
                          Status refreshes automatically while this dialog is open.
                        </p>
                      </div>
                    </div>
                  </>
                )}
              </>
            ) : lastMode === "link" ? (
              <>
                <div className="stack-y-2">
                  <Label className="text-[9px] uppercase tracking-widest text-slate-500 font-bold">Shareable Payment Link</Label>
                  <div className="relative group">
                    <Input 
                      readOnly
                      value={generatedResult?.paymentUrl || ""}
                      className="h-10 pr-20 rounded-xl bg-white border-slate-200 font-mono text-[10px] text-slate-600 focus-visible:ring-0 shadow-xs"
                    />
                    <Button 
                      onClick={() => generatedResult?.paymentUrl && copyText(generatedResult.paymentUrl, "modalCopy")}
                      className="absolute right-1 top-1 h-8 rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 shadow-xs transition-all px-2"
                    >
                      {copied === "modalCopy" ? (
                        <span className="flex items-center gap-1 text-emerald-600 font-bold text-[10px]">
                          <CheckCircle2 className="w-3 h-3" /> Copied
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 font-bold text-[10px]">
                          <Copy className="w-3 h-3" /> Copy
                        </span>
                      )}
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Button 
                    onClick={handleShare}
                    className="h-10 rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all flex items-center justify-center gap-2 text-xs font-bold"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Share Link
                  </Button>
                  <Button
                    variant="outline"
                    asChild
                    className="h-10 rounded-xl border-amber-200 bg-white hover:bg-amber-50 flex items-center justify-center gap-2 shadow-xs transition-all text-amber-900 text-xs font-bold"
                  >
                    <Link href={generatedResult?.paymentUrl || "#"} target="_blank">
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Link
                    </Link>
                  </Button>
                </div>
              </>
            ) : (
              <div className="stack-y-4">
                <div className={`flex flex-col items-center justify-center gap-1.5 p-5 rounded-xl border shadow-xs ${
                  currentTxStatus === 'success' ? 'bg-emerald-50/50 border-emerald-100' : 
                  currentTxStatus === 'failed' ? 'bg-rose-50/50 border-rose-100' : 
                  'bg-white border-slate-200'
                }`}>
                  <p className="text-[9px] uppercase tracking-widest text-slate-500 font-bold">Payment Amount</p>
                  <p className={`text-2xl font-bold ${
                    currentTxStatus === 'success' ? 'text-emerald-700' : 
                    currentTxStatus === 'failed' ? 'text-rose-700' : 
                    'text-slate-800'
                  }`}>{parseFloat(lastRequestDetails?.amount || "0").toFixed(2)} ETB</p>
                  <div className="flex items-center gap-1.5 mt-1.5 px-2.5 py-1 rounded-full bg-slate-50 border border-slate-100">
                    <Phone className="w-2.5 h-2.5 text-slate-500" />
                    <span className="text-[10px] font-bold text-slate-600">{lastRequestDetails?.phone}</span>
                  </div>
                </div>

                {currentTxStatus === 'success' && successTransaction && orderSettings.printEnabled && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-emerald-50/40 p-3">
                    <div>
                      <p className="text-xs font-bold text-emerald-900">Print order</p>
                      <p className="text-[10px] text-emerald-700/70">Get your order ticket now</p>
                    </div>
                    <PrintOrderButton
                      transaction={successTransaction}
                      merchantName={merchant.name}
                      onSaved={(printInfo) =>
                        setTransactions((prev) =>
                          prev.map((t) => (t.id === successTransaction.id ? { ...t, printInfo } : t))
                        )
                      }
                    />
                  </div>
                )}

                {currentTxStatus === 'failed' && isYagoutResult && (
                  <Button
                    onClick={() => {
                      setRequestForm((prev) => ({
                        ...prev,
                        method: "YAGOUT",
                        amount: lastRequestDetails?.amount || "",
                        payerPhone: lastRequestDetails?.phone || "",
                      }))
                      handleSuccessModalOpenChange(false)
                      setIsRequestPanelOpen(true)
                    }}
                    className="button-honey-solid w-full h-10 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all text-xs font-bold"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Try Again with YagoutPay
                  </Button>
                )}

                {currentTxStatus === 'failed' && !isYagoutResult && (
                  <Button
                    disabled={paymentFlowPhase === "push_submitting"}
                    onClick={() =>
                      handleRequestPayment("push", {
                        amount: lastRequestDetails?.reward?.billAmount || lastRequestDetails?.amount || "",
                        phone: lastRequestDetails?.phone || "",
                        rewardId: lastRequestDetails?.reward?.rewardId,
                      })
                    }
                    className="button-honey-solid w-full h-10 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all text-xs font-bold"
                  >
                    {paymentFlowPhase === "push_submitting" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {paymentFlowPhase === "push_submitting" ? "Sending…" : "Resend Push Notification"}
                  </Button>
                )}

                {currentTxStatus !== 'success' && currentTxStatus !== 'failed' && (
                  <div className="stack-y-2">
                    <div className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-100/50 border border-slate-200">
                      <div className="w-7 h-7 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
                        <Clock className="w-3.5 h-3.5 text-blue-600 animate-pulse" />
                      </div>
                      <div className="text-[10px] text-slate-700">
                        <p className="font-bold text-slate-900 leading-tight">Waiting for confirmation</p>
                        <p className="text-slate-500 mt-0.5 leading-tight">
                          {isYagoutResult
                            ? "YagoutPay has not reported a final result yet."
                            : "Ask customer to authorize on phone."}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="pt-1">
              <p className="text-[9px] text-center text-slate-400 leading-relaxed">
                {lastMode === "link" 
                  ? "Link directs customer to a secure checkout." 
                  : currentTxStatus === 'success' 
                    ? "Funds added to your merchant balance." 
                    : "Status updates in recent activity log."}<br/>
                Processed instantly upon authorization.
              </p>
            </div>
          </div>
          
          <div className="p-3 bg-white border-t border-slate-100 flex justify-center">
            <Button 
              variant="ghost"
              disabled={paymentFlowPhase === "push_submitting"}
              onClick={() => handleSuccessModalOpenChange(false)}
              className="text-slate-500 hover:text-slate-900 hover:bg-slate-50 font-bold text-xs h-8"
            >
              Done
            </Button>
          </div>
        </DialogContent>
      </Dialog>

    </div>
  )
}
