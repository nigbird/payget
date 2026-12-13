"use client"

import { BellRing, Check, Clock, Hash, Phone, Volume2, VolumeX } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { PrintOrderButton } from "@/components/merchant/print-order-button"
import { formatAmount } from "@/lib/transaction-currency"
import type { Transaction } from "@/lib/db"

type Props = {
  /** Paid QR orders still inside the badge window and not dismissed, newest first. */
  orders: Transaction[]
  merchantName: string
  badgeMinutes: number
  /** The server's current time (device clock corrected), so ages don't depend on the device. */
  serverNowMs: number
  printEnabled: boolean
  currency: (tx: Transaction) => string
  onDismiss: (txId: string) => void
  soundOn: boolean
  onToggleSound: () => void
  onPrintInfoSaved: (txId: string, printInfo: { tableNo: string | null; shift: string | null }) => void
}

function minutesAgo(nowMs: number, iso: string) {
  return Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000))
}

function maskPhone(phone?: string | null) {
  if (!phone) return null
  const digits = phone.replace(/\D/g, "")
  return digits.length > 4 ? `•••• ${digits.slice(-4)}` : phone
}

export function NewOrdersPanel({
  orders,
  merchantName,
  badgeMinutes,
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
      <Card className="overflow-hidden rounded-3xl border-amber-300/40 bg-white/85 shadow-xl backdrop-blur-xs">
        <CardContent className="p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="relative flex h-10 w-10 items-center justify-center rounded-2xl bg-linear-to-br from-[#f8b513] to-[#754319] shadow-md shadow-amber-900/20">
                <BellRing className="h-5 w-5 text-white" />
                {orders.length > 0 && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-black text-white ring-2 ring-white">
                    {orders.length}
                  </span>
                )}
              </div>
              <div>
                <h2 className="text-lg font-semibold text-[#5b371f]">New orders</h2>
                <p className="text-xs leading-5 text-amber-800/60">
                  Paid QR orders stay here for {badgeMinutes} minutes
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {orders.length > 0 && (
                <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                </span>
              )}
              <button
                type="button"
                onClick={onToggleSound}
                aria-pressed={soundOn}
                title={soundOn ? "Sound on for new orders (this device)" : "Sound off (this device)"}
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
          </div>

          {orders.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-amber-200/70 bg-amber-50/40 px-4 py-6 text-center">
              <p className="text-sm font-medium text-[#5b371f]">No new orders right now</p>
              <p className="mt-0.5 text-xs text-amber-800/60">
                When a customer pays with your QR code, the order shows up here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {orders.map((tx) => {
                const age = minutesAgo(serverNowMs, tx.timestamp)
                const remainingPct = Math.max(0, Math.min(100, 100 - (age / badgeMinutes) * 100))
                const tableNo = tx.printInfo?.tableNo
                const items = tx.items ?? []
                return (
                  <div
                    key={tx.id}
                    className="relative flex flex-col overflow-hidden rounded-2xl border border-amber-200/60 bg-linear-to-br from-[#fffaf0] to-white p-4 shadow-xs animate-in fade-in slide-in-from-top-2 duration-500"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-12 min-w-12 flex-col items-center justify-center rounded-xl bg-[#3b2410] px-2 text-white">
                          {tableNo ? (
                            <>
                              <span className="text-[8px] font-bold uppercase tracking-widest text-amber-200/70">Table</span>
                              <span className="max-w-[72px] truncate text-lg font-black leading-none">{tableNo}</span>
                            </>
                          ) : (
                            <Hash className="h-5 w-5 text-amber-200/80" />
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="rounded-full bg-[#f8b513] px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-[#3b2410]">
                              New
                            </span>
                            <span className="flex items-center gap-1 text-[11px] font-medium text-amber-800/60">
                              <Clock className="h-3 w-3" />
                              {age === 0 ? "Just now" : `${age} min ago`}
                            </span>
                          </div>
                          <p className="mt-1 text-lg font-black text-[#5b371f]">
                            {formatAmount(tx.amount, currency(tx))}
                          </p>
                        </div>
                      </div>
                      {printEnabled && (
                        <PrintOrderButton
                          transaction={tx}
                          merchantName={merchantName}
                          onSaved={(printInfo) => onPrintInfoSaved(tx.id, printInfo)}
                        />
                      )}
                    </div>

                    <div className="mt-3 flex-1">
                      {items.length > 0 ? (
                        <ul className="stack-y-1">
                          {items.slice(0, 4).map((line) => (
                            <li key={line.id} className="flex justify-between gap-2 text-xs text-[#5b371f]">
                              <span className="truncate">{line.name}</span>
                              <span className="shrink-0 font-bold">×{line.quantity}</span>
                            </li>
                          ))}
                          {items.length > 4 && (
                            <li className="text-[11px] text-amber-800/60">+{items.length - 4} more</li>
                          )}
                        </ul>
                      ) : (
                        <p className="line-clamp-2 text-xs text-[#5b371f]/80">{tx.description}</p>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-amber-100 pt-3">
                      <span className="flex items-center gap-1 text-[11px] text-amber-800/60">
                        <Phone className="h-3 w-3" />
                        {maskPhone(tx.payerPhone) ?? "QR customer"}
                      </span>
                      <button
                        type="button"
                        onClick={() => onDismiss(tx.id)}
                        className="flex h-8 items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-3 text-[11px] font-bold text-emerald-700 transition-colors hover:bg-emerald-100"
                      >
                        <Check className="h-3.5 w-3.5" /> Served
                      </button>
                    </div>

                    {/* Time left before the order leaves the panel on its own. */}
                    <div className="absolute inset-x-0 bottom-0 h-0.5 bg-amber-100">
                      <div
                        className="h-full bg-linear-to-r from-[#f8b513] to-[#754319] transition-[width] duration-1000"
                        style={{ width: `${remainingPct}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
