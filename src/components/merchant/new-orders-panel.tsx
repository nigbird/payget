"use client"

import { Circle, Volume2, VolumeX } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { PrintOrderButton } from "@/components/merchant/print-order-button"
import { formatAmount } from "@/lib/transaction-currency"
import type { OrderPrintInfo, Transaction } from "@/lib/db"

type Props = {
  /** Paid QR orders still inside the merchant's time window and not marked served, newest first. */
  orders: Transaction[]
  merchantName: string
  /** The server's current time (device clock corrected), so ages don't depend on the device. */
  serverNowMs: number
  printEnabled: boolean
  currency: (tx: Transaction) => string
  onDismiss: (txId: string) => void
  soundOn: boolean
  onToggleSound: () => void
  onPrintInfoSaved: (txId: string, printInfo: OrderPrintInfo) => void
}

function timeAgo(nowMs: number, iso: string) {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000))
  return minutes === 0 ? "Just now" : `${minutes} min ago`
}

/** Same row style as the dashboard's Recent Activity list. */
export function NewOrdersPanel({
  orders,
  merchantName,
  serverNowMs,
  printEnabled,
  currency,
  onDismiss,
  soundOn,
  onToggleSound,
  onPrintInfoSaved,
}: Props) {
  return (
    <section className="mt-4">
      <Card className="rounded-3xl border-amber-200/30 bg-white/80 shadow-xl backdrop-blur-xs">
        <CardContent className="p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-[#5b371f]">
                New orders
                {orders.length > 0 && (
                  <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-[#f8b513] px-1.5 text-xs font-black text-[#3b2410]">
                    {orders.length}
                  </span>
                )}
              </h2>
              <p className="text-xs leading-5 text-amber-800/60">QR payments only</p>
            </div>
            <button
              type="button"
              onClick={onToggleSound}
              aria-pressed={soundOn}
              title={soundOn ? "Sound on" : "Sound off"}
              className={`flex h-9 w-9 items-center justify-center rounded-full border transition-colors ${
                soundOn
                  ? "border-amber-200 bg-amber-50 text-[#754319] hover:bg-amber-100"
                  : "border-slate-200 bg-white text-slate-400 hover:text-slate-600"
              }`}
            >
              {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              <span className="sr-only">{soundOn ? "Mute new order sound" : "Turn on new order sound"}</span>
            </button>
          </div>

          {orders.length === 0 ? (
            <p className="text-sm text-muted-foreground">No new orders.</p>
          ) : (
            <div className="stack-y-2">
              {orders.map((tx) => (
                <div
                  key={tx.id}
                  className="group flex flex-col gap-3 rounded-2xl border border-amber-200/30 bg-linear-to-r from-amber-50/50 to-white/50 p-3 transition-all hover:-translate-y-0.5 hover:shadow-lg hover:shadow-amber-200/20 sm:flex-row sm:items-center sm:justify-between animate-in fade-in slide-in-from-top-2 duration-500"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#5b371f] wrap-break-word">{tx.description}</p>
                    <p className="text-xs leading-5 text-amber-800/60 wrap-break-word">
                      {tx.payerPhone || "QR customer"} • {timeAgo(serverNowMs, tx.timestamp)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-left sm:text-right">
                    <p className="font-semibold text-[#5b371f]">{formatAmount(tx.amount, currency(tx))}</p>
                    {printEnabled && (
                      <PrintOrderButton
                        transaction={tx}
                        merchantName={merchantName}
                        onSaved={(printInfo) => onPrintInfoSaved(tx.id, printInfo)}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => onDismiss(tx.id)}
                      title="Mark this order as served"
                      className="flex h-8 items-center gap-1.5 rounded-full border border-[#f8b513]/60 bg-white px-3 text-[11px] font-bold text-[#754319] shadow-xs transition-colors hover:border-transparent hover:bg-linear-to-r hover:from-[#f8b513] hover:to-[#754319] hover:text-white"
                    >
                      <Circle className="h-3.5 w-3.5" /> Mark served
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
