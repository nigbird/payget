"use client"

import { useEffect, useState, type ComponentType } from "react"
import { BellRing, Hash, Loader2, Printer, QrCode, Timer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { useToast } from "@/hooks/use-toast"
import {
  DEFAULT_ORDER_SETTINGS,
  NEW_BADGE_MINUTES_OPTIONS,
  type OrderSettings,
} from "@/lib/order-settings"
import { parseTableList, printTableStickers } from "@/lib/table-stickers"

type Props = { merchantId: string; merchantName: string; canManage: boolean }

export function OrdersTab({ merchantId, merchantName, canManage }: Props) {
  const { toast } = useToast()
  const [settings, setSettings] = useState<OrderSettings>(DEFAULT_ORDER_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<keyof OrderSettings | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/merchants/${merchantId}/order-settings`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: OrderSettings) => {
        if (!cancelled) setSettings(data)
      })
      .catch(() => {
        if (!cancelled) toast({ variant: "destructive", title: "Couldn't load order settings" })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [merchantId, toast])

  /** Each toggle saves on its own, so there is no separate Save button to forget. */
  const update = async <K extends keyof OrderSettings>(key: K, value: OrderSettings[K]) => {
    const previous = settings
    setSettings({ ...settings, [key]: value })
    setSaving(key)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/order-settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to save")
      setSettings(data)
      toast({ description: "Order settings saved" })
    } catch (e) {
      setSettings(previous)
      toast({
        variant: "destructive",
        title: "Couldn't save order settings",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setSaving(null)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-[#754319]" />
      </div>
    )
  }

  return (
    <div className="stack-y-6">
      <Card className="rounded-2xl border-[#f8b513]/30 bg-linear-to-br from-[#fff9ef] to-[#fdf1d4] shadow-xs">
        <CardHeader className="pb-2">
          <CardTitle className="text-lg text-[#5b371f]">Orders</CardTitle>
          <p className="text-sm text-[#754319]/70">
            Turn on the order features your business uses. Restaurants and cafés usually want all of them.
            {!canManage && " Only an account admin can change these."}
          </p>
        </CardHeader>
        <CardContent className="divide-y divide-[#754319]/10 p-0">
          <SettingRow
            icon={Hash}
            title="Table number on QR payments"
            description="Customers who scan your QR code enter their table number before paying. It appears on the order, the printed ticket and the customer's payment description (e.g. “Table 10”)."
            checked={settings.qrTableEnabled}
            disabled={!canManage || saving !== null}
            busy={saving === "qrTableEnabled"}
            onChange={(v) => update("qrTableEnabled", v)}
          >
            {settings.qrTableEnabled && <TableStickers merchantId={merchantId} merchantName={merchantName} />}
          </SettingRow>
          <SettingRow
            icon={BellRing}
            title="New orders panel"
            description="Paid QR orders appear at the top of your dashboard with a NEW badge, then drop off automatically after the time below."
            checked={settings.newBadgeEnabled}
            disabled={!canManage || saving !== null}
            busy={saving === "newBadgeEnabled"}
            onChange={(v) => update("newBadgeEnabled", v)}
          >
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-[#754319]/70">
                <Timer className="h-3.5 w-3.5" /> Keep as new for
              </span>
              {NEW_BADGE_MINUTES_OPTIONS.map((m) => {
                const active = settings.newBadgeMinutes === m
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={!canManage || !settings.newBadgeEnabled || saving !== null}
                    onClick={() => update("newBadgeMinutes", m)}
                    className={`h-8 rounded-full border px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      active
                        ? "border-[#754319] bg-[#754319] text-white"
                        : "border-[#754319]/20 bg-white text-[#754319] hover:bg-[#fdf6e7]"
                    }`}
                  >
                    {m} min
                  </button>
                )
              })}
            </div>
          </SettingRow>
          <SettingRow
            icon={Printer}
            title="Print order button"
            description="Show the printer icon next to each payment so staff can print a kitchen or bar ticket."
            checked={settings.printEnabled}
            disabled={!canManage || saving !== null}
            busy={saving === "printEnabled"}
            onChange={(v) => update("printEnabled", v)}
          />
        </CardContent>
      </Card>
    </div>
  )
}

function SettingRow({
  icon: Icon,
  title,
  description,
  checked,
  disabled,
  busy,
  onChange,
  children,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  description: string
  checked: boolean
  disabled: boolean
  busy: boolean
  onChange: (value: boolean) => void
  children?: React.ReactNode
}) {
  return (
    <div className="flex gap-4 px-6 py-5">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#f8b513]/30 bg-white">
        <Icon className="h-5 w-5 text-[#754319]" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-[#5b371f]">{title}</p>
            <p className="mt-0.5 text-xs leading-5 text-[#754319]/70">{description}</p>
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#754319]/60" />}
            <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={title} />
          </div>
        </div>
        {children}
      </div>
    </div>
  )
}

/** Per-table QR codes: each one fills the table in, so customers skip that step. */
function TableStickers({ merchantId, merchantName }: { merchantId: string; merchantName: string }) {
  const { toast } = useToast()
  const [token, setToken] = useState<string | null | undefined>(undefined)
  const [input, setInput] = useState("1-10")
  const [printing, setPrinting] = useState(false)
  const parsed = parseTableList(input)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/merchants/${merchantId}/qr`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) setToken(data?.qrEnabled ? data?.activeQr?.token ?? null : null)
      })
      .catch(() => {
        if (!cancelled) setToken(null)
      })
    return () => {
      cancelled = true
    }
  }, [merchantId])

  const handlePrint = async () => {
    if (!token || parsed.error || parsed.tables.length === 0) return
    const origin = process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") || window.location.origin
    setPrinting(true)
    try {
      await printTableStickers({ merchantName, baseQrUrl: `${origin}/pay/merchant/${token}`, tables: parsed.tables })
    } catch {
      toast({ variant: "destructive", title: "Couldn't prepare the QR codes" })
    } finally {
      setPrinting(false)
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-[#754319]/10 bg-white p-4">
      <div className="flex items-center gap-2">
        <QrCode className="h-4 w-4 text-[#754319]" />
        <p className="text-sm font-semibold text-[#5b371f]">Table QR codes</p>
      </div>
      <p className="mt-1 text-xs leading-5 text-[#754319]/70">
        Print a QR sticker for each table. Customers who scan one skip typing their table number. Your main payment QR
        still works and asks for the table.
      </p>
      {token === undefined ? (
        <Loader2 className="mt-3 h-4 w-4 animate-spin text-[#754319]/60" />
      ) : token === null ? (
        <p className="mt-3 text-xs font-medium text-amber-700">
          Your payment QR isn&apos;t active yet. Ask your bank to enable QR payments first.
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
          <div className="flex-1">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="1-12, A1, Patio 3"
              className="h-10 rounded-xl"
              aria-label="Tables to print"
            />
            <p className={`mt-1 text-[11px] ${parsed.error ? "text-rose-600" : "text-[#754319]/60"}`}>
              {parsed.error ??
                (parsed.tables.length === 0
                  ? "Enter table numbers, e.g. 1-12 or A1, A2"
                  : `${parsed.tables.length} sticker${parsed.tables.length === 1 ? "" : "s"}: ${parsed.tables.slice(0, 6).join(", ")}${parsed.tables.length > 6 ? "…" : ""}`)}
            </p>
          </div>
          <Button
            type="button"
            onClick={handlePrint}
            disabled={printing || !!parsed.error || parsed.tables.length === 0}
            className="h-10 rounded-xl border border-white/20 bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-xs hover:opacity-95"
          >
            {printing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Printer className="mr-1.5 h-4 w-4" />}
            Print stickers
          </Button>
        </div>
      )}
    </div>
  )
}
