"use client"

import { useState, useEffect, use, useRef, useMemo, useCallback } from "react"
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Phone,
  Clock,
  ArrowRight,
  ArrowLeft,
  Wallet,
  Copy,
  Check,
  FileText,
  Receipt,
  Plus,
  Minus,
  Search,
  UtensilsCrossed,
  BadgeCheck,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { Separator } from "@/components/ui/separator"
import { QRCodeSVG } from "qrcode.react"
import { normalizeTableNo, TABLE_NO_MAX_LENGTH } from "@/lib/order-settings"

type CatalogItem = { id: string; name: string; price: number; categoryId: string | null }
type CartLine = { itemId: string; name: string; price: number; qty: number }
type Step = "merchant" | "phone" | "order" | "review"
type View = "input" | "processing" | "success" | "failed" | "pending"

const PHONE_PATTERN = /^(?:\+251|251|09)\d{7,10}$/
const AMOUNT_PATTERN = /^([1-9]\d{0,5})(\.\d{0,2})?$/
/** The server accepts 255; leave room for nothing else since it adds the table itself. */
const DESCRIPTION_MAX_LENGTH = 255
const NOTE_MAX_LENGTH = 120

const STEP_TITLES: Record<Exclude<Step, "review">, string> = {
  merchant: "Merchant",
  phone: "Enter your phone number",
  order: "Your order",
}

const GOLD_BUTTON =
  "bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-lg shadow-amber-900/25"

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
  const [step, setStep] = useState<Step>("merchant")
  const [direction, setDirection] = useState<"forward" | "back">("forward")

  const [tableNo, setTableNo] = useState("")
  /** True when the QR itself carries the table (?table=10), so the customer never types it. */
  const [tableFromLink, setTableFromLink] = useState(false)
  const [phone, setPhone] = useState("")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [stepError, setStepError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [transaction, setTransaction] = useState<any>(null)
  // Issued by the checkout POST; required to read this payment's status/receipt.
  const [payerToken, setPayerToken] = useState<string | null>(null)
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [downloadingReceipt, setDownloadingReceipt] = useState(false)

  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([])
  const [cart, setCart] = useState<CartLine[]>([])
  const [itemQuery, setItemQuery] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)

  const hasCatalog = catalogItems.length > 0
  const tableEnabled = !!merchant?.tableNumberEnabled

  /** The last step always reviews the payment; it also asks for the table when needed. */
  const steps: Step[] = ["merchant", "phone", "order", "review"]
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

  // Put the cursor in the step's main field so the keyboard is ready.
  useEffect(() => {
    if (view !== "input" || step === "merchant") return
    if (step === "order" && hasCatalog) return
    if (step === "review" && !askTable) return
    const t = setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 250)
    return () => clearTimeout(t)
  }, [step, view, hasCatalog, askTable])

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    toast({ description: "Account number copied" })
    setTimeout(() => setCopied(false), 2000)
  }

  const validateStep = useCallback(
    (s: Step): string | null => {
      if (s === "review" && tableEnabled && !normalizeTableNo(tableNo)) return "Enter your table number"
      if (s === "phone" && !PHONE_PATTERN.test(phone.trim())) return "Enter a valid phone number, e.g. 0912345678"
      if (s === "order") {
        if (hasCatalog && cart.length === 0) return "Add at least one item"
        if (!(payAmount >= 1)) return "Enter an amount of at least 1 ETB"
      }
      return null
    },
    [tableEnabled, tableNo, phone, hasCatalog, cart.length, payAmount]
  )

  const goTo = (next: Step, dir: "forward" | "back") => {
    setDirection(dir)
    setStepError(null)
    setStep(next)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const goNext = () => {
    const err = validateStep(step)
    if (err) {
      setStepError(err)
      return
    }
    const next = steps[stepIndex + 1]
    if (next) goTo(next, "forward")
    else void handlePayment()
  }

  const goBack = () => {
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
    goTo("merchant", "back")
  }

  const handlePayment = async () => {
    // Re-check every step: the customer can't reach Pay without passing them, but be safe.
    for (const s of steps) {
      const err = validateStep(s)
      if (err) {
        goTo(s, "back")
        setStepError(err)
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
          tableNo: tableEnabled ? normalizeTableNo(tableNo) : undefined,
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
                ...(tableEnabled && tableNo ? [{ label: "Table", value: tableNo }] : []),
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
                className={`w-full h-13 rounded-2xl font-bold ${GOLD_BUTTON} hover:opacity-95`}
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
              className="w-full h-14 rounded-2xl border border-amber-200 text-[#754319] font-bold text-base bg-white hover:bg-amber-50"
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
        <div className="max-w-md w-full mx-auto p-4 pt-6 stack-y-4 flex-1">
          {merchant && <MerchantStrip merchant={merchant} tableNo={tableEnabled ? tableNo : null} />}

          {view === "processing" && (
            <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/5 p-8 text-center stack-y-6 animate-in fade-in zoom-in-95 duration-500">
              <div className="relative mx-auto w-24 h-24">
                <div className="absolute inset-0 rounded-full bg-amber-200/60 animate-ping" style={{ animationDuration: "1.6s" }} />
                <div className="absolute inset-2 rounded-full bg-amber-100/80 animate-ping" style={{ animationDuration: "1.6s", animationDelay: "0.3s" }} />
                <div className="relative w-full h-full rounded-full bg-[#2b1709] flex items-center justify-center shadow-lg">
                  <Phone className="w-9 h-9 text-amber-300" />
                </div>
              </div>

              <div className="stack-y-2">
                <h2 className="text-xl font-black text-slate-800">Check your phone</h2>
                <p className="text-sm text-slate-500 leading-relaxed max-w-[270px] mx-auto">
                  We sent a prompt to <span className="font-bold text-slate-700">{phone}</span>. Enter your PIN to approve
                  the payment.
                </p>
              </div>

              <div className="bg-[#fbf6ec] rounded-2xl px-4 py-3.5 border border-amber-100 flex items-center justify-between gap-3">
                <span className="min-w-0 text-left text-sm text-slate-600 wrap-break-word">Paying {merchant?.name}</span>
                <span className="font-black text-slate-800 text-sm shrink-0">ETB {formatEtb(payAmount)}</span>
              </div>

              <div className="flex items-center justify-center gap-2 text-xs font-bold text-[#b4760f] bg-amber-50 border border-amber-100 px-5 py-2.5 rounded-full w-fit mx-auto">
                <Clock className="w-3.5 h-3.5" />
                Waiting for your PIN…
              </div>
            </div>
          )}

          {view === "failed" && merchant && (
            <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/5 px-6 py-8 text-center stack-y-5 animate-in zoom-in-95 duration-500">
              <div className="w-20 h-20 rounded-full bg-rose-50 flex items-center justify-center mx-auto border border-rose-100">
                <XCircle className="w-10 h-10 text-rose-500" />
              </div>
              <div className="stack-y-1.5">
                <h2 className="text-2xl font-black text-slate-800">Payment failed</h2>
                <p className="text-sm text-slate-500">We couldn&apos;t process your payment this time.</p>
              </div>
              {transaction?.userCredentials?.providerDetails && (
                <div className="bg-rose-50 border border-rose-100 rounded-xl px-4 py-3 text-left">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-rose-400 mb-1">Reason</p>
                  <p className="text-sm text-rose-700 font-medium">{transaction.userCredentials.providerDetails}</p>
                </div>
              )}
              <button
                className={`w-full h-14 rounded-2xl font-bold text-base flex items-center justify-center gap-2 ${GOLD_BUTTON}`}
                onClick={() => {
                  // Keep everything they entered; they only need to approve again.
                  setView("input")
                  goTo("order", "back")
                }}
              >
                Try again <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {view === "pending" && merchant && (
            <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/5 px-6 py-8 text-center stack-y-5 animate-in zoom-in-95 duration-500">
              <div className="w-20 h-20 rounded-full bg-amber-50 flex items-center justify-center mx-auto border border-amber-100">
                <Clock className="w-10 h-10 text-amber-500" />
              </div>
              <div className="stack-y-1.5">
                <h2 className="text-2xl font-black text-slate-800">Payment pending</h2>
                <p className="text-sm text-slate-500">
                  We haven&apos;t received a confirmation yet. If your PIN was accepted, the payment will be reflected shortly.
                </p>
              </div>
              <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 text-left">
                <p className="text-[10px] font-bold uppercase tracking-widest text-amber-500 mb-1">What to do</p>
                <p className="text-sm text-slate-600">
                  Check your bank statement or contact Nib Bank if the amount was debited but not confirmed here.
                </p>
              </div>
              <button className={`w-full h-14 rounded-2xl font-bold text-base ${GOLD_BUTTON}`} onClick={resetForNewPayment}>
                Back to payment
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  /* ───────────────────────── Input wizard ───────────────────────── */

  const title = step === "review" ? (askTable ? "Select table" : "Review & pay") : STEP_TITLES[step]
  const isLastStep = stepIndex === steps.length - 1
  const slideClass =
    direction === "forward" ? "animate-in fade-in slide-in-from-right-8 duration-300" : "animate-in fade-in slide-in-from-left-8 duration-300"

  return (
    <div className="min-h-dvh bg-[#F7F3EC] flex flex-col">
      {/* ── Header: stays put while the page scrolls ── */}
      <header className="sticky top-0 z-30 rounded-b-[28px] bg-[linear-gradient(135deg,#fffaf0_0%,#fdf1d4_45%,#f8d98a_100%)] px-5 pt-[max(env(safe-area-inset-top),12px)] pb-5 text-[#3b2410] shadow-md shadow-amber-900/10 border-b border-[#f8b513]/20">
        <div className="max-w-md mx-auto">
          <div className="flex items-center justify-between h-10">
            {stepIndex > 0 ? (
              <button
                type="button"
                onClick={goBack}
                className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full text-[#5b371f] hover:bg-[#754319]/10 active:scale-95 transition"
                aria-label="Back"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-amber-900 flex items-center justify-center shadow-xs">
                  <img src="/niblogo.png" alt="" className="w-5 h-5 object-contain" />
                </div>
                <span className="text-sm font-bold tracking-wide text-[#5b371f]">Nib Bank</span>
              </div>
            )}
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#754319]/60">
              {stepIndex + 1} / {steps.length}
            </span>
          </div>

          <div className="mt-3 flex gap-1.5" aria-hidden>
            {steps.map((s, i) => (
              <div key={s} className="h-1 flex-1 rounded-full bg-[#754319]/12 overflow-hidden">
                <div
                  className="h-full rounded-full bg-linear-to-r from-[#f8b513] to-[#754319] transition-all duration-500"
                  style={{ width: i <= stepIndex ? "100%" : "0%" }}
                />
              </div>
            ))}
          </div>

          <h1 key={`title-${step}`} className={`mt-4 text-2xl font-black tracking-tight ${slideClass}`}>
            {title}
          </h1>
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
            {step === "merchant" && merchant && (
              <div className="stack-y-3">
                <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/10 px-6 pt-8 pb-6 text-center">
                  <div className="mx-auto w-24 h-24 rounded-full p-[3px] bg-linear-to-br from-[#f4db9f] via-[#f8b513] to-[#754319] shadow-lg shadow-amber-900/20">
                    <div className="w-full h-full rounded-full bg-white flex items-center justify-center overflow-hidden">
                      {merchant.logoUrl ? (
                        <img src={merchant.logoUrl} alt={merchant.name} className="w-full h-full object-contain" />
                      ) : (
                        <span className="text-[#754319] font-black text-3xl uppercase">{merchant.name?.charAt(0)}</span>
                      )}
                    </div>
                  </div>
                  <h2 className="mt-4 text-xl font-black text-slate-900 wrap-break-word line-clamp-3">{merchant.name}</h2>
                  <div className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
                    <BadgeCheck className="w-3.5 h-3.5" /> Verified merchant
                  </div>

                  {merchant.accountNumber && (
                    <button
                      type="button"
                      onClick={() => copyToClipboard(merchant.accountNumber)}
                      className="mt-6 w-full flex items-center justify-between rounded-2xl bg-[#fbf6ec] border border-amber-100 px-4 py-3.5 active:scale-[0.99] transition"
                      aria-label="Copy account number"
                    >
                      <div className="text-left">
                        <p className="text-[10px] font-bold uppercase tracking-widest text-[#754319]/50">Account number</p>
                        <p className="mt-0.5 font-mono text-base font-semibold tracking-wider text-slate-800">{merchant.accountNumber}</p>
                      </div>
                      {copied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4 text-[#754319]/50" />}
                    </button>
                  )}

                  {tableFromLink && tableNo && (
                    <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-[#2b1709] px-4 py-3 text-white">
                      <span className="flex shrink-0 items-center gap-2 text-sm text-amber-100/80">
                        <UtensilsCrossed className="w-4 h-4" /> Table
                      </span>
                      <span className="min-w-0 text-right text-lg font-black wrap-break-word">{tableNo}</span>
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-2xl shadow-xs border border-slate-100 px-4 py-3.5">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Pay with</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <div className="flex items-center gap-2 rounded-xl border-2 border-[#f8b513] bg-amber-50/50 px-3 py-2.5">
                      <span className="text-sm font-bold text-slate-800">Nib Bank</span>
                      <CheckCircle2 className="ml-auto w-4 h-4 text-[#f8b513]" />
                    </div>
                    <div className="flex items-center gap-2 rounded-xl border border-slate-100 px-3 py-2.5 opacity-50">
                      <Wallet className="w-4 h-4 text-slate-400" />
                      <span className="text-sm text-slate-500">Telebirr</span>
                      <span className="ml-auto text-[9px] font-bold uppercase tracking-wider text-slate-400">Soon</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {step === "phone" && (
              <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/10 px-5 py-6">
                <div
                  className={`flex items-center gap-3 rounded-2xl border-2 px-4 h-16 transition-colors ${
                    stepError ? "border-rose-300 bg-rose-50/30" : "border-slate-100 focus-within:border-[#f8b513] bg-[#fdfbf7]"
                  }`}
                >
                  <Phone className="w-5 h-5 text-[#b4760f] shrink-0" />
                  <input
                    ref={inputRef}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    enterKeyHint="next"
                    placeholder="09 1234 5678"
                    aria-label="Phone number"
                    value={phone}
                    onChange={(e) => {
                      setStepError(null)
                      const val = e.target.value.replace(/[^\d+]/g, "")
                      if (val.length <= 13) setPhone(val)
                    }}
                    className="flex-1 min-w-0 bg-transparent text-xl font-bold tracking-wide text-slate-900 outline-hidden placeholder:text-slate-300 placeholder:font-medium"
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
                <p className="mt-3 px-1 text-xs text-slate-500">A USSD prompt will be sent to this number.</p>
              </div>
            )}

            {step === "order" && (
              <div className="stack-y-3">
                {/* Amount */}
                <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/10 px-6 py-5 text-center">
                  {hasCatalog ? (
                    <p className={`font-black tracking-tight tabular-nums text-slate-900 ${cartTotal >= 100000 ? "text-3xl" : "text-4xl"}`}>
                      <span className="text-base font-bold text-slate-400 mr-1.5 align-middle">ETB</span>
                      {formatEtb(cartTotal)}
                    </p>
                  ) : (
                    <div className="flex items-baseline justify-center gap-2">
                      <span className="text-lg font-bold text-slate-400">ETB</span>
                      <input
                        ref={inputRef}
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
                        // Grows with the digits so "ETB" stays snug against the number.
                        style={{ width: `${Math.max(amount.length, 4) * 0.62}em` }}
                        className={`bg-transparent font-black tracking-tight tabular-nums ${amount.length > 6 ? "text-4xl" : "text-5xl"} text-slate-900 outline-hidden placeholder:text-slate-200 max-w-[75%]`}
                        aria-label="Amount in ETB"
                      />
                    </div>
                  )}
                </div>

                {/* Menu: scrolls inside its own box */}
                {hasCatalog && (
                  <div className="bg-white rounded-[24px] shadow-xs border border-slate-100 overflow-hidden">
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
                    <ul className="max-h-[max(220px,calc(100dvh-430px))] overflow-y-auto overscroll-contain divide-y divide-slate-100">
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

                {/* Amount-only merchants still need to know what the payment is for. */}
                {!hasCatalog && (
                  <div className="flex items-center gap-2.5 bg-white rounded-2xl shadow-xs border border-slate-100 px-4 h-14">
                    <FileText className="w-4 h-4 text-[#b4760f] shrink-0" />
                    <input
                      type="text"
                      enterKeyHint="next"
                      placeholder="Description"
                      aria-label="Description"
                      maxLength={NOTE_MAX_LENGTH}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      className="flex-1 min-w-0 bg-transparent text-sm font-medium text-slate-800 outline-hidden placeholder:text-slate-400"
                    />
                  </div>
                )}
              </div>
            )}

            {step === "review" && (
              <div className="stack-y-3">
                {askTable && (
                  <div className="bg-white rounded-[28px] shadow-xl shadow-amber-950/10 px-6 py-6 text-center">
                    <div className="mx-auto w-12 h-12 rounded-2xl bg-[#fbf6ec] flex items-center justify-center">
                      <UtensilsCrossed className="w-5 h-5 text-[#b4760f]" />
                    </div>
                    <input
                      ref={inputRef}
                      type="text"
                      autoComplete="off"
                      autoCapitalize="characters"
                      enterKeyHint="done"
                      placeholder="Table no."
                      aria-label="Table number"
                      maxLength={TABLE_NO_MAX_LENGTH}
                      value={tableNo}
                      onChange={(e) => {
                        setStepError(null)
                        setTableNo(e.target.value)
                      }}
                      className={`mt-3 w-full bg-transparent text-center font-black ${tableNo.length > 8 ? "text-2xl" : "text-4xl"} tracking-tight text-slate-900 outline-hidden placeholder:text-slate-200`}
                    />
                    <div className="mx-auto mt-2 h-px w-32 bg-linear-to-r from-transparent via-amber-300 to-transparent" />
                  </div>
                )}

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
                    {tableEnabled && <SummaryRow label="Table" value={normalizeTableNo(tableNo)} />}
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

            {stepError && (
              <p role="alert" className="mt-3 flex items-center justify-center gap-1.5 text-sm font-medium text-rose-600 animate-in fade-in">
                <XCircle className="w-4 h-4" /> {stepError}
              </p>
            )}
          </div>

          {/* ── Action bar ── */}
          <div className="fixed inset-x-0 bottom-0 z-20 bg-linear-to-t from-[#F7F3EC] via-[#F7F3EC]/95 to-transparent pt-6">
            <div className="max-w-md mx-auto px-4 pb-[max(env(safe-area-inset-bottom),16px)]">
              <button
                type="submit"
                disabled={isProcessing}
                className={`w-full h-14 rounded-2xl font-bold text-base flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-60 ${GOLD_BUTTON}`}
              >
                {isProcessing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isLastStep ? (
                  "Pay"
                ) : (
                  <>
                    Continue
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </main>
    </div>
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
    <div className="bg-white rounded-2xl px-4 py-3.5 flex items-center gap-3 shadow-xs border border-slate-100">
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
        <div className="flex items-center gap-1 mt-0.5">
          <BadgeCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="text-xs text-emerald-700 font-semibold">Verified merchant</span>
        </div>
      </div>
      {tableNo && (
        <div className="shrink-0 rounded-xl bg-[#2b1709] px-3 py-1.5 text-center text-white">
          <p className="text-[8px] font-bold uppercase tracking-widest text-amber-200/70">Table</p>
          <p className="max-w-[88px] text-sm font-black leading-tight wrap-break-word">{tableNo}</p>
        </div>
      )}
    </div>
  )
}
