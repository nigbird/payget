"use client"

import { useState, useEffect, use, useRef, useMemo, useCallback } from "react"
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Phone,
  Clock,
  ArrowRight,
  ChevronLeft,
  Wallet,
  Copy,
  Check,
  FileText,
  Receipt,
  Plus,
  Minus,
  Search,
  UtensilsCrossed,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { Separator } from "@/components/ui/separator"
import { QRCodeSVG } from "qrcode.react"
import { normalizeTableNo, TABLE_NO_MAX_LENGTH } from "@/lib/order-settings"

type CatalogItem = { id: string; name: string; price: number; categoryId: string | null }
type CartLine = { itemId: string; name: string; price: number; qty: number }
type Step = "form" | "order" | "review"
type View = "input" | "processing" | "success" | "failed" | "pending"

const PHONE_PATTERN = /^(?:\+251|251|09)\d{7,10}$/
const AMOUNT_PATTERN = /^([1-9]\d{0,5})(\.\d{0,2})?$/
/** The server accepts 255; leave room for nothing else since it adds the table itself. */
const DESCRIPTION_MAX_LENGTH = 255
const NOTE_MAX_LENGTH = 120

const GOLD_BUTTON =
  "bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-md shadow-amber-900/15"

function formatEtb(value: number) {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export default function MerchantQrPaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  const { toast } = useToast()

  const [merchant, setMerchant] = useState<any>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isProcessing, setIsProcessing] = useState(false)
  const [view, setView] = useState<View>("input")
  const [step, setStep] = useState<Step>("form")
  const [direction, setDirection] = useState<"forward" | "back">("forward")

  const [tableNo, setTableNo] = useState("")
  /** True when the QR itself carries the table (?table=10), so the customer never types it. */
  const [tableFromLink, setTableFromLink] = useState(false)
  const [phone, setPhone] = useState("")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  /** The first problem on the form, shown under its field. */
  const [stepError, setStepError] = useState<{ message: string; field: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [transaction, setTransaction] = useState<any>(null)
  // Issued by the checkout POST; required to read this payment's status/receipt.
  const [payerToken, setPayerToken] = useState<string | null>(null)
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [downloadingReceipt, setDownloadingReceipt] = useState(false)

  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([])
  const [cart, setCart] = useState<CartLine[]>([])
  const [itemQuery, setItemQuery] = useState("")

  const hasCatalog = catalogItems.length > 0
  const tableEnabled = !!merchant?.tableNumberEnabled

  /** Who's paying (merchant, method, phone), then the order and table, then a review before paying. */
  const steps: Step[] = ["form", "order", "review"]
  const askTable = tableEnabled && !tableFromLink
  const stepIndex = steps.indexOf(step)

  const filteredCatalogItems = useMemo(() => {
    const q = itemQuery.trim().toLowerCase()
    if (!q) return catalogItems
    return catalogItems.filter((i) => i.name.toLowerCase().includes(q))
  }, [catalogItems, itemQuery])

  const cartTotal = useMemo(
    () => Math.round(cart.reduce((sum, line) => sum + line.price * line.qty, 0) * 100) / 100,
    [cart]
  )
  const cartCount = cart.reduce((n, l) => n + l.qty, 0)
  const payAmount = hasCatalog ? cartTotal : parseFloat(amount) || 0

  const description = useMemo(() => {
    // Menu merchants: the items. Amount-only merchants: what the customer typed.
    const text = hasCatalog ? cart.map((line) => `${line.name} x${line.qty}`).join(", ") : note.trim()
    return text.slice(0, DESCRIPTION_MAX_LENGTH)
  }, [hasCatalog, cart, note])

  const setQty = (item: { id: string; name: string; price: number }, qty: number) => {
    setStepError(null)
    setCart((prev) => {
      const clamped = Math.max(0, Math.min(999, qty))
      if (clamped === 0) return prev.filter((c) => c.itemId !== item.id)
      if (prev.some((c) => c.itemId === item.id)) {
        return prev.map((c) => (c.itemId === item.id ? { ...c, qty: clamped } : c))
      }
      return [...prev, { itemId: item.id, name: item.name, price: item.price, qty: clamped }]
    })
  }

  useEffect(() => {
    const fetchMerchant = async () => {
      try {
        const response = await fetch(`/api/pay/qr/${token}`)
        if (response.ok) {
          const data = await response.json()
          setMerchant(data)
          const items: CatalogItem[] = (data.items ?? [])
            .filter((i: any) => i.isActive)
            .map((i: any) => ({ id: i.id, name: i.name, price: i.price, categoryId: i.categoryId }))
          setCatalogItems(items)
          // A per-table QR (…?table=10) fills the table in for the customer.
          const fromLink = normalizeTableNo(new URLSearchParams(window.location.search).get("table"))
          if (data.tableNumberEnabled && fromLink) {
            setTableNo(fromLink)
            setTableFromLink(true)
          }
        } else {
          setView("failed")
        }
      } catch (error) {
        console.error("Failed to fetch merchant:", error)
        setView("failed")
      } finally {
        setIsLoading(false)
      }
    }
    fetchMerchant()
  }, [token])

  useEffect(() => {
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current)
    }
  }, [])

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    toast({ description: "Account number copied" })
    setTimeout(() => setCopied(false), 2000)
  }

  const validateStep = useCallback(
    (s: Step): { message: string; field: string } | null => {
      if (s === "form") {
        if (!PHONE_PATTERN.test(phone.trim())) return { message: "Enter a valid phone number, e.g. 0912345678", field: "qr-phone" }
        return null
      }
      if (s !== "order") return null
      // Optional, but if they type one it must be a usable table name.
      if (askTable && tableNo.trim() && !normalizeTableNo(tableNo)) return { message: "Enter a valid table number", field: "qr-table" }
      if (hasCatalog && cart.length === 0) return { message: "Add at least one item", field: "qr-order" }
      if (!(payAmount >= 1)) return { message: "Enter an amount of at least 1 ETB", field: "qr-amount" }
      return null
    },
    [askTable, tableNo, phone, hasCatalog, cart.length, payAmount]
  )

  /** Show the problem under its field and bring that field into view. */
  const showError = (err: { message: string; field: string }) => {
    setStepError(err)
    requestAnimationFrame(() => {
      const el = document.getElementById(err.field)
      el?.scrollIntoView({ behavior: "smooth", block: "center" })
      if (el instanceof HTMLInputElement) el.focus({ preventScroll: true })
    })
  }

  // Each step gets a browser history entry, so the phone's back gesture goes to the
  // previous step instead of leaving the checkout. qrDepth counts our own entries.
  const historyDepthRef = useRef(0)
  const stepRef = useRef(step)
  const viewRef = useRef(view)
  stepRef.current = step
  viewRef.current = view

  useEffect(() => {
    // A reload starts again at the first step, whatever entry the browser restored.
    window.history.replaceState({ ...window.history.state, qrStep: "form", qrDepth: 0 }, "")
    const onPop = (e: PopStateEvent) => {
      historyDepthRef.current = typeof e.state?.qrDepth === "number" ? e.state.qrDepth : 0
      if (viewRef.current !== "input") return
      const target: Step = steps.includes(e.state?.qrStep) ? e.state.qrStep : "form"
      if (steps.indexOf(target) < steps.indexOf(stepRef.current)) goTo(target, "back")
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Drop our history entries after the customer is sent back by the app itself. */
  const unwindHistory = (entries: number) => {
    const n = Math.min(entries, historyDepthRef.current)
    if (n > 0) window.history.go(-n)
  }

  const goTo = (next: Step, dir: "forward" | "back") => {
    setDirection(dir)
    setStepError(null)
    setStep(next)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const goNext = () => {
    const err = validateStep(step)
    if (err) return showError(err)
    const next = steps[stepIndex + 1]
    if (next) {
      goTo(next, "forward")
      historyDepthRef.current += 1
      window.history.pushState({ qrStep: next, qrDepth: historyDepthRef.current }, "")
    } else void handlePayment()
  }

  const goBack = () => {
    // Go through history when we can, so the browser's stack stays in step.
    if (historyDepthRef.current > 0) return window.history.back()
    const prev = steps[stepIndex - 1]
    if (prev) goTo(prev, "back")
  }

  const resetForNewPayment = () => {
    setView("input")
    setAmount("")
    setPhone("")
    setNote("")
    setCart([])
    setItemQuery("")
    setTransaction(null)
    // Same table, same customer in most cases — keep it.
    goTo("form", "back")
    unwindHistory(historyDepthRef.current)
  }

  const handlePayment = async () => {
    // Re-check every step: the customer can't reach Pay without passing them, but be safe.
    for (const s of steps) {
      const err = validateStep(s)
      if (err) {
        goTo(s, "back")
        showError(err)
        return
      }
    }
    const trimmedPhone = phone.trim()
    setIsProcessing(true)
    setView("processing")

    try {
      const response = await fetch(`/api/pay/qr/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: trimmedPhone,
          amount: payAmount,
          description,
          tableNo: tableEnabled ? normalizeTableNo(tableNo) ?? undefined : undefined,
          items:
            cart.length > 0
              ? cart.map((line) => ({ itemId: line.itemId, name: line.name, price: line.price, quantity: line.qty }))
              : undefined,
        }),
      })
      if (response.ok) {
        const data = await response.json()
        setTransaction(data)
        setPayerToken(data.payerToken ?? null)
        startPolling(data.transactionId, data.payerToken ?? null)
      } else {
        const err = await response.json().catch(() => ({}))
        toast({ variant: "destructive", title: "Payment failed", description: err.error || "Could not initiate payment." })
        setView("input")
        setIsProcessing(false)
      }
    } catch {
      toast({ variant: "destructive", title: "Connection error", description: "Please check your internet connection." })
      setView("input")
      setIsProcessing(false)
    }
  }

  const startPolling = (txId: string, payerTok: string | null) => {
    const authHeaders = payerTok ? { "x-payer-token": payerTok } : undefined
    let pollCount = 0
    const maxPolls = 100
    if (pollingRef.current) clearInterval(pollingRef.current)

    const interval = setInterval(async () => {
      pollCount++
      if (pollCount > maxPolls) {
        clearInterval(interval)
        // Don't show "failed" — the payment may have succeeded but the callback
        // was missed. Show "pending" so the customer knows to check their statement
        // rather than thinking their money wasn't taken.
        setIsProcessing(false)
        setView("pending")
        return
      }
      try {
        // This endpoint actively queries the provider when status is awaiting_pin,
        // catching missed callbacks in real time during the polling window.
        const response = await fetch(`/api/pay/status/${txId}`, { headers: authHeaders })
        if (response.ok) {
          const data = await response.json()
          if (data.status === "success" || data.status === "failed") {
            clearInterval(interval)
            const txRes = await fetch(`/api/transactions/${txId}`, { headers: authHeaders })
            if (txRes.ok) setTransaction(await txRes.json())
            setIsProcessing(false)
            setView(data.status === "success" ? "success" : "failed")
          }
        }
      } catch (error) {
        console.error("Polling error:", error)
      }
    }, 3000)
    pollingRef.current = interval
  }

  const handleDownloadReceipt = async () => {
    const id = transaction?.id
    if (!id) return
    setDownloadingReceipt(true)
    try {
      const res = await fetch("/api/receipt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId: id, payerToken }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast({ variant: "destructive", title: "Receipt unavailable", description: data.error || "Could not generate receipt." })
        return
      }
      window.open(data.viewUrl, "_blank", "noopener,noreferrer")
    } catch {
      toast({ variant: "destructive", title: "Receipt unavailable", description: "Could not connect to receipt service." })
    } finally {
      setDownloadingReceipt(false)
    }
  }

  /* ───────────────────────── Loading / invalid ───────────────────────── */

  if (isLoading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-[#F7F3EC]">
        <div className="w-14 h-14 rounded-full bg-amber-900 flex items-center justify-center shadow-md">
          <img src="/niblogo.png" alt="NIB" className="w-9 h-9 object-contain" />
        </div>
        <Loader2 className="w-5 h-5 animate-spin text-[#b4760f]" />
      </div>
    )
  }

  if (view === "failed" && !merchant) {
    return (
      <div className="min-h-dvh bg-[#F7F3EC] flex flex-col items-center justify-center p-6 text-center stack-y-4">
        <div className="w-16 h-16 rounded-full bg-rose-50 flex items-center justify-center text-rose-600 mb-2">
          <XCircle className="w-8 h-8" />
        </div>
        <h1 className="text-xl font-bold text-slate-800">Invalid payment link</h1>
        <p className="text-sm text-slate-500 max-w-xs">This QR code is no longer active or is invalid.</p>
      </div>
    )
  }

  /* ───────────────────────── Success ───────────────────────── */

  if (view === "success") {
    const transactionAmount = parseFloat(String(transaction?.amount || payAmount || 0)).toFixed(2)
    const transactionDate = new Date(transaction?.timestamp || new Date()).toLocaleString("en-GB", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false,
    })
    const qrData = `TXN:${transaction?.transactionReference || "N/A"}|AMT:${transactionAmount}|DATE:${transactionDate}|FROM:${phone}|TO:${merchant?.name || "N/A"}`

    return (
      <div className="min-h-dvh flex flex-col bg-[#F7F3EC]">
        <div className="relative bg-[linear-gradient(135deg,#fffaf0_0%,#fdf1d4_45%,#f8d98a_100%)] px-6 pt-14 pb-24 flex flex-col items-center text-center overflow-hidden">
          <div className="absolute -top-10 -left-10 w-40 h-40 rounded-full bg-white/50 blur-2xl" />
          <div className="absolute top-6 -right-8 w-32 h-32 rounded-full bg-[#f8b513]/20 blur-2xl" />
          <div className="relative z-10 mb-5 animate-in zoom-in-50 duration-500">
            <div className="w-20 h-20 rounded-full bg-emerald-400/15 flex items-center justify-center ring-1 ring-emerald-300/30">
              <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center shadow-lg">
                <CheckCircle2 className="w-9 h-9 text-emerald-500" />
              </div>
            </div>
          </div>
          <p className="relative z-10 text-[#754319]/70 text-xs font-semibold uppercase tracking-[0.2em]">Payment successful</p>
          <h1 className="relative z-10 mt-2 text-[#3b2410] font-black text-4xl tracking-tight">
            <span className="text-lg font-bold text-[#754319]/60 mr-1.5 align-middle">ETB</span>
            {formatEtb(parseFloat(transactionAmount))}
          </h1>
          <p className="relative z-10 mt-2 text-[#754319]/80 text-sm">Thank you for banking with Nib</p>
        </div>

        <div className="flex-1 flex flex-col pb-6">
          <div className="-mt-14 mx-4 bg-white rounded-[28px] shadow-xl shadow-amber-950/10 overflow-hidden">
            <div className="px-5 pt-6 stack-y-3">
              {[
                { label: "From", value: phone },
                { label: "To", value: merchant?.name || "N/A" },
                ...(tableEnabled && normalizeTableNo(tableNo) ? [{ label: "Table", value: normalizeTableNo(tableNo)! }] : []),
                { label: "Account", value: merchant?.accountNumber || "N/A" },
                { label: "Date", value: transactionDate },
                { label: "Reference", value: transaction?.transactionReference || "N/A" },
              ].map(({ label, value }) => (
                <div key={label} className="flex justify-between items-center text-sm">
                  <span className="text-gray-400">{label}</span>
                  <span className="font-medium text-gray-800 text-right max-w-[60%] break-all">{value}</span>
                </div>
              ))}
              <Separator />
              {[
                { label: "Amount", value: `ETB ${transactionAmount}` },
                { label: "Service Charge", value: "ETB 0.00" },
                { label: "Tax", value: "ETB 0.00" },
              ].map(({ label, value }) => (
                <div key={label} className="flex justify-between items-center text-sm">
                  <span className="text-gray-400">{label}</span>
                  <span className="text-gray-500">{value}</span>
                </div>
              ))}
              <Separator />
              <div className="flex justify-between items-center pb-1">
                <span className="font-bold text-gray-900 text-sm">Total Debited</span>
                <span className="font-bold text-[#b4760f]">ETB {transactionAmount}</span>
              </div>
            </div>

            <div className="flex justify-center py-5 px-5">
              <div className="bg-gray-50 rounded-2xl p-4 border border-gray-100">
                <QRCodeSVG value={qrData} size={140} level="H" />
              </div>
            </div>

            <div className="px-5 pb-6">
              <Button
                className={`w-full h-12 rounded-xl font-semibold text-[15px] ${GOLD_BUTTON} hover:opacity-95`}
                onClick={handleDownloadReceipt}
                disabled={downloadingReceipt}
              >
                {downloadingReceipt ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Generating…</>
                ) : (
                  <><Receipt className="mr-2 h-4 w-4" />View Receipt</>
                )}
              </Button>
            </div>
          </div>

          <div className="px-4 mt-4">
            <Button
              variant="outline"
              className="w-full h-12 rounded-xl border border-amber-200 text-[#754319] font-semibold text-[15px] bg-white hover:bg-amber-50"
              onClick={resetForNewPayment}
            >
              Done
            </Button>
          </div>
        </div>
      </div>
    )
  }

  /* ───────────────────────── Processing / failed / pending ───────────────────────── */

  if (view !== "input") {
    return (
      <div className="min-h-dvh bg-[#F7F3EC] flex flex-col">
        <div className="max-w-md w-full mx-auto flex flex-1 flex-col p-4 pt-6">
          {merchant && <MerchantStrip merchant={merchant} tableNo={tableEnabled ? normalizeTableNo(tableNo) : null} />}

          {view === "processing" && (
            <div className="flex flex-1 flex-col items-center justify-center px-4 pb-16 text-center animate-in fade-in duration-500">
              <div className="relative h-16 w-16">
                <span className="absolute inset-0 rounded-full bg-[#f8b513]/30 animate-ping" style={{ animationDuration: "1.8s" }} />
                <div className="relative flex h-full w-full items-center justify-center rounded-full bg-linear-to-br from-[#f8b513] to-[#754319] shadow-md shadow-amber-900/15">
                  <Phone className="h-6 w-6 text-white" />
                </div>
              </div>

              <h2 className="mt-7 text-xl font-bold text-[#2e1c0e]">Check your phone</h2>
              <p className="mt-1.5 text-sm text-[#7d6855]">
                Enter your PIN on <span className="font-semibold text-[#3b2410]">{phone}</span>
              </p>

              <p className="mt-7 text-3xl font-black tracking-tight text-[#2e1c0e] tabular-nums">
                <span className="mr-1.5 align-middle text-sm font-bold text-[#754319]/50">ETB</span>
                {formatEtb(payAmount)}
              </p>

              <p className="mt-7 flex items-center gap-2 text-xs font-semibold text-[#b4760f]">
                <Clock className="h-3.5 w-3.5" />
                Waiting for your PIN…
              </p>
            </div>
          )}

          {view === "failed" && merchant && (
            <div className="flex flex-1 flex-col items-center justify-center px-2 pb-10 text-center animate-in fade-in duration-500">
              <div className="flex h-16 w-16 items-center justify-center rounded-full border border-rose-100 bg-rose-50">
                <XCircle className="h-7 w-7 text-rose-500" />
              </div>
              <h2 className="mt-6 text-xl font-bold text-[#2e1c0e]">Payment failed</h2>
              <p className="mt-1.5 text-sm text-[#7d6855]">We couldn&apos;t process your payment this time.</p>
              {transaction?.userCredentials?.providerDetails && (
                <div className="mt-6 w-full rounded-2xl border border-rose-100 bg-white/70 px-4 py-3 text-left">
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-rose-400">Reason</p>
                  <p className="text-sm font-medium text-rose-700">{transaction.userCredentials.providerDetails}</p>
                </div>
              )}
              <button
                className={`mt-8 w-full h-12 rounded-xl font-semibold text-[15px] flex items-center justify-center gap-2 ${GOLD_BUTTON}`}
                onClick={() => {
                  // Keep everything they entered; they only need to approve again.
                  setView("input")
                  goTo("order", "back")
                  unwindHistory(1)
                }}
              >
                Try again <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {view === "pending" && merchant && (
            <div className="flex flex-1 flex-col items-center justify-center px-2 pb-10 text-center animate-in fade-in duration-500">
              <div className="flex h-16 w-16 items-center justify-center rounded-full border border-amber-100 bg-amber-50">
                <Clock className="h-7 w-7 text-amber-500" />
              </div>
              <h2 className="mt-6 text-xl font-bold text-[#2e1c0e]">Payment pending</h2>
              <p className="mt-1.5 max-w-[300px] text-sm text-[#7d6855]">
                We haven&apos;t received a confirmation yet. If your PIN was accepted, it will show shortly.
              </p>
              <div className="mt-6 w-full rounded-2xl border border-[#ece3d3] bg-white/70 px-4 py-3 text-left">
                <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-[#754319]/50">What to do</p>
                <p className="text-sm text-[#5b4636]">
                  Check your bank statement or contact Nib Bank if the amount was debited but not confirmed here.
                </p>
              </div>
              <button className={`mt-8 w-full h-12 rounded-xl font-semibold text-[15px] ${GOLD_BUTTON}`} onClick={resetForNewPayment}>
                Back to payment
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  /* ───────────────────────── Input wizard ───────────────────────── */

  const isLastStep = stepIndex === steps.length - 1
  const slideClass =
    direction === "forward" ? "animate-in fade-in slide-in-from-right-8 duration-300" : "animate-in fade-in slide-in-from-left-8 duration-300"

  return (
    <div className="min-h-dvh bg-[#F7F3EC] flex flex-col">
      {/* ── Header: stays put while the page scrolls ── */}
      <header className="sticky top-0 z-30 border-b border-[#f8b513]/15 bg-[linear-gradient(135deg,#fffaf0_0%,#fdf1d4_60%,#f9e2a4_100%)] px-5 pt-[max(env(safe-area-inset-top),10px)] pb-3.5">
        <div className="max-w-md mx-auto">
          <div className="grid h-11 grid-cols-[2.5rem_1fr_2.5rem] items-center">
            <button
              type="button"
              onClick={goBack}
              disabled={stepIndex === 0}
              className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full text-[#5b371f] transition hover:bg-[#754319]/[0.06] active:scale-95 disabled:pointer-events-none disabled:opacity-0"
              aria-label="Back"
              aria-hidden={stepIndex === 0}
              tabIndex={stepIndex === 0 ? -1 : 0}
            >
              <ChevronLeft className="h-5 w-5" strokeWidth={2} />
            </button>

            <div className="flex min-w-0 items-center justify-center gap-2">
              <img src="/niblogo.png" alt="" className="h-6 w-6 shrink-0 object-contain" />
              <p className="truncate text-[13px] leading-none tracking-[0.01em] text-[#3b2410]">
                <span className="font-semibold">NibTera</span>
                <span className="font-medium text-[#754319]/70"> Merchant QR</span>
              </p>
            </div>

            <p className="text-right text-[12px] font-medium tabular-nums tracking-wide text-[#9a8570]" aria-label={`Step ${stepIndex + 1} of ${steps.length}`}>
              <span className="text-[#3b2410]">{stepIndex + 1}</span> / {steps.length}
            </p>
          </div>

          <div
            className="mt-2 flex gap-1"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={steps.length}
            aria-valuenow={stepIndex + 1}
            aria-label="Payment progress"
          >
            {steps.map((s, i) => (
              <span
                key={s}
                className={`h-[3px] flex-1 rounded-full transition-colors duration-500 ${i <= stepIndex ? "bg-[#e3a514]" : "bg-[#754319]/10"}`}
              />
            ))}
          </div>

        </div>
      </header>

      {/* ── Step body ── */}
      <main className="flex-1">
        <form
          className="max-w-md mx-auto px-4 pt-4 pb-32"
          onSubmit={(e) => {
            e.preventDefault()
            goNext()
          }}
        >
          <div key={step} className={slideClass}>
            {step === "form" && merchant && (
              <div className="stack-y-6 pt-2">
                {/* Who they're paying */}
                <div className="rounded-3xl border border-[#f8b513]/25 bg-[linear-gradient(135deg,#fffaf0_0%,#fdf1d4_55%,#f9e2a4_100%)] p-4">
                  <div className="flex items-center gap-3">
                    <div className="h-12 w-12 shrink-0 rounded-full p-[2px] bg-linear-to-br from-[#f4db9f] via-[#f8b513] to-[#754319]">
                      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-white">
                        {merchant.logoUrl ? (
                          <img src={merchant.logoUrl} alt={merchant.name} className="h-full w-full object-contain" />
                        ) : (
                          <span className="text-lg font-black uppercase text-[#754319]">{merchant.name?.charAt(0)}</span>
                        )}
                      </div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 wrap-break-word text-base font-bold leading-snug text-[#2e1c0e]">{merchant.name}</p>
                      {merchant.accountNumber && (
                        <button
                          type="button"
                          onClick={() => copyToClipboard(merchant.accountNumber)}
                          className="mt-0.5 flex items-center gap-1.5 font-mono text-[13px] tracking-wide text-[#754319]/80 active:scale-[0.98] transition"
                          aria-label="Copy account number"
                        >
                          {merchant.accountNumber}
                          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 text-[#754319]/50" />}
                        </button>
                      )}
                    </div>
                    {tableFromLink && tableNo && (
                      <div className="shrink-0 rounded-xl bg-white/70 px-3 py-1.5 text-center text-[#5b371f]">
                        <p className="text-[9px] font-bold uppercase tracking-widest text-[#754319]/60">Table</p>
                        <p className="max-w-[80px] text-sm font-black leading-tight wrap-break-word">{tableNo}</p>
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <p className="mb-2 px-1 text-sm font-semibold text-[#3b2410]">Pay with</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex h-12 items-center gap-2 rounded-2xl border-2 border-[#f8b513] bg-white px-4">
                      <span className="text-sm font-bold text-[#2e1c0e]">Nib Bank</span>
                      <CheckCircle2 className="ml-auto h-4 w-4 text-[#e3a514]" />
                    </div>
                    <div className="flex h-12 items-center gap-2 rounded-2xl border-2 border-[#ece3d3] bg-white/50 px-4 opacity-60">
                      <Wallet className="h-4 w-4 text-slate-400" />
                      <span className="text-sm text-slate-500">Telebirr</span>
                      <span className="ml-auto text-[9px] font-bold uppercase tracking-wider text-slate-400">Soon</span>
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="qr-phone" className="mb-2 block px-1 text-sm font-semibold text-[#3b2410]">
                    Phone number
                  </label>
                  <div className={`flex items-center gap-3 rounded-2xl border-2 bg-white px-4 h-14 transition-colors ${stepError?.field === "qr-phone" ? "border-rose-300" : "border-[#ece3d3] focus-within:border-[#f8b513]"}`}>
                    <Phone className="w-5 h-5 text-[#b4760f] shrink-0" />
                    <input
                      id="qr-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      enterKeyHint="next"
                      placeholder="09 1234 5678"
                      value={phone}
                      onChange={(e) => {
                        setStepError(null)
                        const val = e.target.value.replace(/[^\d+]/g, "")
                        if (val.length <= 13) setPhone(val)
                      }}
                      className="flex-1 min-w-0 bg-transparent text-lg font-bold tracking-wide text-slate-900 outline-hidden placeholder:text-slate-300 placeholder:font-medium"
                    />
                    {phone && (
                      <button
                        type="button"
                        onClick={() => setPhone("")}
                        className="text-slate-300 hover:text-slate-500 transition-colors"
                        aria-label="Clear phone"
                      >
                        <XCircle className="w-5 h-5" />
                      </button>
                    )}
                  </div>
                  {stepError?.field === "qr-phone" && <FieldError message={stepError.message} />}
                  <p className="mt-2 px-1 text-xs text-[#7d6855]">A USSD prompt will be sent to this number.</p>
                </div>
              </div>
            )}

            {step === "order" && (
              <div className="stack-y-6 pt-2">
                {askTable && (
                  <div>
                  <label htmlFor="qr-table" className="mb-2 block px-1 text-sm font-semibold text-[#3b2410]">
                    Table number <span className="font-normal text-[#9a8570]">(optional)</span>
                  </label>
                    <div className={`flex items-center gap-3 rounded-2xl border-2 bg-white px-4 h-14 transition-colors ${stepError?.field === "qr-table" ? "border-rose-300" : "border-[#ece3d3] focus-within:border-[#f8b513]"}`}>
                      <UtensilsCrossed className="w-5 h-5 text-[#b4760f] shrink-0" />
                      <input
                        id="qr-table"
                        type="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        enterKeyHint="done"
                        placeholder="e.g. 12"
                        maxLength={TABLE_NO_MAX_LENGTH}
                        value={tableNo}
                        onChange={(e) => {
                          setStepError(null)
                          setTableNo(e.target.value)
                        }}
                        className="flex-1 min-w-0 bg-transparent text-lg font-bold tracking-wide text-slate-900 outline-hidden placeholder:text-slate-300 placeholder:font-medium"
                      />
                    </div>
                  {stepError?.field === "qr-table" && <FieldError message={stepError.message} />}
                  </div>
                )}

                {hasCatalog ? (
                  <div>
                    <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
                      <p className="text-sm font-semibold text-[#3b2410]">Order</p>
                      {cartTotal > 0 && (
                        <p className="text-sm font-bold tabular-nums text-[#3b2410] animate-in fade-in" aria-live="polite">
                          <span className="mr-1 text-xs font-semibold text-[#754319]/60">ETB</span>
                          {formatEtb(cartTotal)}
                        </p>
                      )}
                    </div>
                {/* Menu: scrolls inside its own box */}
                {hasCatalog && (
                  <div id="qr-order" tabIndex={-1} className={`bg-white rounded-2xl border-2 overflow-hidden outline-hidden ${stepError?.field === "qr-order" ? "border-rose-300" : "border-[#ece3d3]"}`}>
                    <div className="p-3 border-b border-slate-100">
                      <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 h-11">
                        <Search className="w-4 h-4 text-slate-400" />
                        <input
                          type="search"
                          placeholder="Search"
                          value={itemQuery}
                          onChange={(e) => setItemQuery(e.target.value)}
                          className="flex-1 min-w-0 bg-transparent text-sm text-slate-800 outline-hidden placeholder:text-slate-400"
                        />
                        {itemQuery && (
                          <button type="button" onClick={() => setItemQuery("")} aria-label="Clear search">
                            <X className="w-4 h-4 text-slate-400" />
                          </button>
                        )}
                      </div>
                    </div>
                    <ul className="max-h-[340px] overflow-y-auto overscroll-contain divide-y divide-slate-100">
                      {filteredCatalogItems.length === 0 ? (
                        <li className="px-4 py-6 text-center text-sm text-slate-400">No matching items</li>
                      ) : (
                        filteredCatalogItems.map((item) => {
                          const qty = cart.find((c) => c.itemId === item.id)?.qty ?? 0
                          const checked = qty > 0
                          return (
                            <li
                              key={item.id}
                              className={`flex items-center gap-3 px-4 py-3 transition-colors ${checked ? "bg-amber-50/60" : ""}`}
                            >
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={checked}
                                onClick={() => setQty(item, checked ? 0 : 1)}
                                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                              >
                                <span
                                  className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] border-2 transition-colors ${
                                    checked ? "border-[#754319] bg-[#754319] text-white" : "border-slate-300 bg-white"
                                  }`}
                                >
                                  {checked && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                                </span>
                                <span className="min-w-0">
                                  <span className={`line-clamp-2 wrap-break-word text-sm leading-snug ${checked ? "font-bold text-slate-900" : "font-medium text-slate-700"}`}>
                                    {item.name}
                                  </span>
                                  <span className="block text-xs font-semibold text-[#b4760f]">ETB {formatEtb(item.price)}</span>
                                </span>
                              </button>
                              {checked && (
                                <div className="flex items-center gap-1 rounded-full border border-slate-200 bg-white p-0.5 animate-in fade-in zoom-in-95 duration-150">
                                  <button
                                    type="button"
                                    onClick={() => setQty(item, qty - 1)}
                                    className="flex h-7 w-7 items-center justify-center rounded-full text-[#754319] hover:bg-amber-50 active:scale-90 transition"
                                    aria-label={`Remove one ${item.name}`}
                                  >
                                    <Minus className="h-3.5 w-3.5" />
                                  </button>
                                  <span className="min-w-5 text-center text-sm font-bold text-slate-900">{qty}</span>
                                  <button
                                    type="button"
                                    onClick={() => setQty(item, qty + 1)}
                                    className="flex h-7 w-7 items-center justify-center rounded-full text-[#754319] hover:bg-amber-50 active:scale-90 transition"
                                    aria-label={`Add one more ${item.name}`}
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </li>
                          )
                        })
                      )}
                    </ul>
                  </div>
                )}

                    {stepError?.field === "qr-order" && <FieldError message={stepError.message} />}
                  </div>
                ) : (
                  <>
                    <div>
                  <label htmlFor="qr-amount" className="mb-2 block px-1 text-sm font-semibold text-[#3b2410]">
                    Amount
                  </label>
                      <div className={`flex items-center gap-3 rounded-2xl border-2 bg-white px-4 h-14 transition-colors ${stepError?.field === "qr-amount" ? "border-rose-300" : "border-[#ece3d3] focus-within:border-[#f8b513]"}`}>
                        <span className="text-sm font-bold text-[#754319]/60">ETB</span>
                        <input
                          id="qr-amount"
                          type="text"
                          inputMode="decimal"
                          enterKeyHint="next"
                          placeholder="0.00"
                          value={amount}
                          onChange={(e) => {
                            const val = e.target.value
                            if (val === "" || AMOUNT_PATTERN.test(val)) {
                              setStepError(null)
                              setAmount(val)
                            }
                          }}
                          className="flex-1 min-w-0 bg-transparent text-lg font-bold tabular-nums text-slate-900 outline-hidden placeholder:text-slate-300 placeholder:font-medium"
                        />
                      </div>
                  {stepError?.field === "qr-amount" && <FieldError message={stepError.message} />}
                    </div>
                    <div>
                  <label htmlFor="qr-note" className="mb-2 block px-1 text-sm font-semibold text-[#3b2410]">
                    Description <span className="font-normal text-[#9a8570]">(optional)</span>
                  </label>
                      <div className={`flex items-center gap-3 rounded-2xl border-2 bg-white px-4 h-14 transition-colors ${stepError?.field === "qr-note" ? "border-rose-300" : "border-[#ece3d3] focus-within:border-[#f8b513]"}`}>
                        <FileText className="w-5 h-5 text-[#b4760f] shrink-0" />
                        <input
                          id="qr-note"
                          type="text"
                          enterKeyHint="next"
                          placeholder="What is this payment for?"
                          maxLength={NOTE_MAX_LENGTH}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          className="flex-1 min-w-0 bg-transparent text-sm font-medium text-slate-800 outline-hidden placeholder:text-slate-400"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {step === "review" && (
              <div className="stack-y-3">
                <p className="px-1 pt-2 text-sm font-semibold text-[#3b2410]">Payment details</p>

                {/* Summary */}
                <div className="bg-white rounded-[24px] shadow-xs border border-slate-100 overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-100">
                    <div className="w-10 h-10 rounded-full p-[2px] bg-linear-to-br from-[#f4db9f] to-[#754319] shrink-0">
                      <div className="w-full h-full rounded-full bg-white flex items-center justify-center overflow-hidden">
                        {merchant?.logoUrl ? (
                          <img src={merchant.logoUrl} alt="" className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-[#754319] font-black text-sm uppercase">{merchant?.name?.charAt(0)}</span>
                        )}
                      </div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 wrap-break-word text-sm font-bold text-slate-900">{merchant?.name}</p>
                      <p className="font-mono text-xs text-slate-400">{merchant?.accountNumber}</p>
                    </div>
                  </div>

                  <div className="px-4 py-3 stack-y-2 text-sm">
                    {tableEnabled && normalizeTableNo(tableNo) && <SummaryRow label="Table" value={normalizeTableNo(tableNo)} />}
                    <SummaryRow label="Phone" value={phone} />
                    {!hasCatalog && note.trim() && <SummaryRow label="Description" value={note.trim()} />}
                  </div>

                  {hasCatalog && cart.length > 0 && (
                    <ul className="mx-4 max-h-56 overflow-y-auto overscroll-contain border-t border-dashed border-slate-200 py-3 stack-y-2 text-sm">
                      {cart.map((line) => (
                        <li key={line.itemId} className="flex items-start justify-between gap-3">
                          <span className="min-w-0 wrap-break-word text-slate-700">
                            {line.name} <span className="text-slate-400">× {line.qty}</span>
                          </span>
                          <span className="shrink-0 font-medium text-slate-800">{formatEtb(line.price * line.qty)}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="flex items-center justify-between bg-[#fbf6ec] px-4 py-4">
                    <span className="text-sm font-bold text-slate-700">Total</span>
                    <span className="text-xl font-black text-slate-900">ETB {formatEtb(payAmount)}</span>
                  </div>
                </div>
              </div>
            )}

          </div>

          {/* ── Action bar ── */}
          <div className="fixed inset-x-0 bottom-0 z-20 bg-linear-to-t from-[#F7F3EC] via-[#F7F3EC]/95 to-transparent pt-6">
            <div className="max-w-md mx-auto px-4 pb-[max(env(safe-area-inset-bottom),16px)]">
              <button
                type="submit"
                disabled={isProcessing}
                className={`w-full h-12 rounded-xl font-semibold text-[15px] flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-60 ${GOLD_BUTTON}`}
              >
                {isProcessing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isLastStep ? (
                  "Initiate Payment"
                ) : (
                  "Continue"
                )}
              </button>
            </div>
          </div>
        </form>
      </main>
    </div>
  )
}

function FieldError({ message }: { message: string }) {
  return (
    <p role="alert" className="mt-2 flex items-center gap-1.5 px-1 text-xs font-medium text-rose-600 animate-in fade-in">
      <XCircle className="h-3.5 w-3.5 shrink-0" /> {message}
    </p>
  )
}

function SummaryRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-slate-400">{label}</span>
      <span className="min-w-0 text-right font-semibold text-slate-800 wrap-break-word">{value || "—"}</span>
    </div>
  )
}

function MerchantStrip({ merchant, tableNo }: { merchant: any; tableNo: string | null }) {
  return (
    <div className="rounded-2xl border border-[#ece3d3] bg-white/70 px-4 py-3 flex items-center gap-3">
      <div className="w-11 h-11 rounded-full p-[2px] bg-linear-to-br from-[#f4db9f] to-[#754319] shrink-0">
        <div className="w-full h-full rounded-full bg-white flex items-center justify-center overflow-hidden">
          {merchant.logoUrl ? (
            <img src={merchant.logoUrl} alt={merchant.name} className="w-full h-full object-contain" />
          ) : (
            <span className="text-[#754319] font-black text-base uppercase">{merchant.name?.charAt(0)}</span>
          )}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-bold text-slate-900 text-sm line-clamp-2 wrap-break-word">{merchant.name}</p>
        {merchant.accountNumber && <p className="mt-0.5 font-mono text-xs text-[#9a8570]">{merchant.accountNumber}</p>}
      </div>
      {tableNo && (
        <div className="shrink-0 rounded-xl border border-amber-200/70 bg-[#fdf1d4] px-3 py-1.5 text-center text-[#5b371f]">
          <p className="text-[8px] font-bold uppercase tracking-widest text-[#754319]/60">Table</p>
          <p className="max-w-[88px] text-sm font-black leading-tight wrap-break-word">{tableNo}</p>
        </div>
      )}
    </div>
  )
}
