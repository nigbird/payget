"use client"

import { useState, useEffect, use, useMemo, useCallback } from "react"
import { useRouter } from "next/navigation"
import {
  Building2,
  Settings2,
  QrCode,
  Save,
  RotateCw,
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Store,
  ArrowLeft,
  ImageIcon,
  CreditCard,
  Trash2,
  ShieldCheck,
  XCircle,
  Eye,
  EyeOff
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { useToast } from "@/hooks/use-toast"
import { QRCodeCanvas } from "qrcode.react"
import {
  downloadQrFromCanvasElement,
  downloadQrFromSvgElement,
  triggerBlobDownload,
} from "@/lib/qr-download"
import { resolveAbsoluteImageUrl, useQrLogoImageSettings } from "@/lib/qr-logo"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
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

type ConfigCheckReport = {
  status: "pass" | "warn" | "fail"
  source: "merchant" | "platform" | "form"
  checks: { label: string; status: "pass" | "warn" | "fail"; detail: string }[]
}

const REPORT_SOURCE_LABEL: Record<ConfigCheckReport["source"], string> = {
  merchant: "Checked this business's saved credentials.",
  platform: "No own account configured — checked the platform's shared account.",
  form: "Checked the values entered above (not yet saved).",
}

function ConfigCheckResults({ report }: { report: ConfigCheckReport }) {
  const tone = {
    pass: "border-emerald-200 bg-emerald-50/60",
    warn: "border-amber-200 bg-amber-50/60",
    fail: "border-rose-200 bg-rose-50/60",
  }[report.status]

  return (
    <div className={`rounded-xl border p-4 stack-y-2 ${tone}`}>
      <p className="text-[11px] text-slate-500">{REPORT_SOURCE_LABEL[report.source]}</p>
      <ul className="stack-y-1.5">
        {report.checks.map((check, i) => (
          <li key={i} className="flex items-start gap-2 text-xs">
            {check.status === "pass" && <CheckCircle2 className="w-4 h-4 mt-px shrink-0 text-emerald-600" />}
            {check.status === "warn" && <AlertCircle className="w-4 h-4 mt-px shrink-0 text-amber-600" />}
            {check.status === "fail" && <XCircle className="w-4 h-4 mt-px shrink-0 text-rose-600" />}
            <span>
              <span className="font-semibold text-slate-700">{check.label}:</span>{" "}
              <span className="text-slate-600 break-all">{check.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const QR_DISPLAY_SIZE = 200
const QR_DOWNLOAD_SIZE = 1024

export default function MerchantConfigurationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const router = useRouter()
  const { toast } = useToast()
  
  const [merchant, setMerchant] = useState<any>(null)
  const [qrConfig, setQrConfig] = useState<any>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [isDownloadingQr, setIsDownloadingQr] = useState(false)
  const [showRegenConfirm, setShowRegenConfirm] = useState(false)

  // This business's own Mastercard (MPGS) merchant profile, issued by their bank —
  // separate from their payget merchant record. Configuring it here routes their
  // card payments to their own settlement account instead of the platform-wide one.
  const [mpgsConfig, setMpgsConfig] = useState<{
    configured: boolean
    mpgsMerchantId: string | null
    mpgsBaseUrl: string | null
    mpgsCurrency: string | null
  } | null>(null)
  const [mpgsForm, setMpgsForm] = useState({
    mpgsMerchantId: "",
    mpgsPassword: "",
    mpgsBaseUrl: "",
    mpgsCurrency: "",
  })
  const [isSavingMpgs, setIsSavingMpgs] = useState(false)
  const [isClearingMpgs, setIsClearingMpgs] = useState(false)
  const [showClearMpgsConfirm, setShowClearMpgsConfirm] = useState(false)
  const [isTestingMpgs, setIsTestingMpgs] = useState(false)
  const [mpgsReport, setMpgsReport] = useState<ConfigCheckReport | null>(null)
  const [showMpgsPassword, setShowMpgsPassword] = useState(false)

  // This business's own YagoutPay account. Same idea as the MPGS block above:
  // set it and their Yagout payments settle to their own account, leave it and
  // they fall back to the platform's shared one.
  const [yagoutConfig, setYagoutConfig] = useState<{
    configured: boolean
    yagoutPublishableKey: string | null
    webhookConfigured: boolean
    webhookUrl: string
  } | null>(null)
  const [yagoutForm, setYagoutForm] = useState({ yagoutPublishableKey: "", yagoutSecretKey: "", yagoutWebhookSecret: "" })
  const [isSavingYagout, setIsSavingYagout] = useState(false)
  const [isClearingYagout, setIsClearingYagout] = useState(false)
  const [showClearYagoutConfirm, setShowClearYagoutConfirm] = useState(false)
  const [isTestingYagout, setIsTestingYagout] = useState(false)
  const [yagoutReport, setYagoutReport] = useState<ConfigCheckReport | null>(null)
  const [showYagoutKey, setShowYagoutKey] = useState(false)

  const qrUrl = useMemo(() => {
    if (!qrConfig?.activeQr?.token) return ""
    const origin = (
      process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ||
      (typeof window !== "undefined" ? window.location.origin : "")
    )
    return `${origin}/pay/merchant/${qrConfig.activeQr.token}`
  }, [qrConfig?.activeQr?.token])

  const qrDisplayLogoSettings = useQrLogoImageSettings(
    qrConfig?.qrLogoUrl ? resolveAbsoluteImageUrl(qrConfig.qrLogoUrl) : null
  )

  useEffect(() => {
    fetchData()
  }, [id])

  const fetchData = async () => {
    setIsLoading(true)
    try {
      const [mRes, qrRes, mpgsRes, yagoutRes] = await Promise.all([
        fetch(`/api/merchants/${id}`),
        fetch(`/api/merchants/${id}/qr`),
        fetch(`/api/admin/merchants/${id}/mpgs-config`),
        fetch(`/api/admin/merchants/${id}/yagout-config`)
      ])

      if (mRes.ok) setMerchant(await mRes.json())
      if (qrRes.ok) setQrConfig(await qrRes.json())
      if (mpgsRes.ok) {
        const data = await mpgsRes.json()
        setMpgsConfig(data)
        setMpgsForm({
          mpgsMerchantId: data.mpgsMerchantId ?? "",
          mpgsPassword: "",
          mpgsBaseUrl: data.mpgsBaseUrl ?? "",
          mpgsCurrency: data.mpgsCurrency ?? "",
        })
      }
      if (yagoutRes.ok) {
        const data = await yagoutRes.json()
        setYagoutConfig(data)
        // Secrets are never returned by the API, so those fields always start blank.
        setYagoutForm({
          yagoutPublishableKey: data.yagoutPublishableKey ?? "",
          yagoutSecretKey: "",
          yagoutWebhookSecret: "",
        })
      }
    } catch (error) {
      console.error("Failed to fetch configuration data:", error)
    } finally {
      setIsLoading(false)
    }
  }

  // Runs the gateway checks. An unedited form tests what is saved (or the
  // platform fallback when nothing is); an edited one tests the values on screen.
  const runConfigCheck = async (
    gateway: "mpgs-config" | "yagout-config",
    formValues: Record<string, string> | null,
    setReport: (report: ConfigCheckReport | null) => void,
    setTesting: (testing: boolean) => void,
  ) => {
    setTesting(true)
    setReport(null)
    try {
      const response = await fetch(`/api/admin/merchants/${id}/${gateway}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formValues ?? {}),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data?.error || "Check failed")
      setReport(data)
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Could not run the check",
        description: error?.message || "Please try again.",
      })
    } finally {
      setTesting(false)
    }
  }

  const handleTestMpgsConfig = () => {
    const edited =
      mpgsForm.mpgsPassword.trim() !== "" ||
      mpgsForm.mpgsMerchantId.trim() !== (mpgsConfig?.mpgsMerchantId ?? "") ||
      mpgsForm.mpgsBaseUrl.trim() !== (mpgsConfig?.mpgsBaseUrl ?? "") ||
      mpgsForm.mpgsCurrency.trim() !== (mpgsConfig?.mpgsCurrency ?? "")
    const values = edited && mpgsForm.mpgsMerchantId.trim()
      ? {
          mpgsMerchantId: mpgsForm.mpgsMerchantId.trim(),
          mpgsPassword: mpgsForm.mpgsPassword.trim(),
          mpgsBaseUrl: mpgsForm.mpgsBaseUrl.trim(),
          mpgsCurrency: mpgsForm.mpgsCurrency.trim(),
        }
      : null
    runConfigCheck("mpgs-config", values, setMpgsReport, setIsTestingMpgs)
  }

  const handleTestYagoutConfig = () => {
    const edited =
      yagoutForm.yagoutSecretKey.trim() !== "" ||
      yagoutForm.yagoutWebhookSecret.trim() !== "" ||
      yagoutForm.yagoutPublishableKey.trim() !== (yagoutConfig?.yagoutPublishableKey ?? "")
    const values = edited && yagoutForm.yagoutPublishableKey.trim()
      ? {
          yagoutPublishableKey: yagoutForm.yagoutPublishableKey.trim(),
          yagoutSecretKey: yagoutForm.yagoutSecretKey.trim(),
          yagoutWebhookSecret: yagoutForm.yagoutWebhookSecret.trim(),
        }
      : null
    runConfigCheck("yagout-config", values, setYagoutReport, setIsTestingYagout)
  }

  const handleSaveMpgsConfig = async () => {
    if (!mpgsForm.mpgsMerchantId.trim()) {
      toast({
        variant: "destructive",
        title: "Merchant ID required",
        description: "Enter the Mastercard merchant id this business got from their bank.",
      })
      return
    }

    setIsSavingMpgs(true)
    setMpgsReport(null)
    try {
      const response = await fetch(`/api/admin/merchants/${id}/mpgs-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mpgsMerchantId: mpgsForm.mpgsMerchantId.trim(),
          ...(mpgsForm.mpgsPassword.trim() ? { mpgsPassword: mpgsForm.mpgsPassword.trim() } : {}),
          mpgsBaseUrl: mpgsForm.mpgsBaseUrl.trim(),
          mpgsCurrency: mpgsForm.mpgsCurrency.trim(),
        })
      })

      const data = await response.json().catch(() => ({}))
      // The server checks the credentials against the gateway before saving
      // and sends back what it found either way.
      if (data?.report) setMpgsReport(response.ok ? { ...data.report, source: "merchant" } : data.report)

      if (response.ok) {
        toast({
          title: "Mastercard gateway saved",
          description: "Credentials verified with the gateway. This business's card payments now settle to their own account.",
        })
        setMpgsForm((prev) => ({ ...prev, mpgsPassword: "" }))
        fetchData()
      } else {
        throw new Error(
          data?.report ? `${data.error} See the results below.` : data?.error || "Failed to save"
        )
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Could not save the Mastercard gateway configuration.",
      })
    } finally {
      setIsSavingMpgs(false)
    }
  }

  const doClearMpgsConfig = async () => {
    setIsClearingMpgs(true)
    try {
      const response = await fetch(`/api/admin/merchants/${id}/mpgs-config`, { method: 'DELETE' })
      if (response.ok) {
        toast({
          title: "Mastercard gateway removed",
          description: "This business now falls back to the platform's shared Mastercard account.",
        })
        setMpgsForm({ mpgsMerchantId: "", mpgsPassword: "", mpgsBaseUrl: "", mpgsCurrency: "" })
        fetchData()
      } else {
        throw new Error("Failed to clear")
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not remove the Mastercard gateway configuration.",
      })
    } finally {
      setIsClearingMpgs(false)
      setShowClearMpgsConfirm(false)
    }
  }

  const handleSaveYagoutConfig = async () => {
    if (!yagoutForm.yagoutPublishableKey.trim()) {
      toast({
        variant: "destructive",
        title: "Publishable key required",
        description: "Enter the yp_pk_… key from this business's YagoutPay portal.",
      })
      return
    }

    setIsSavingYagout(true)
    setYagoutReport(null)
    try {
      const response = await fetch(`/api/admin/merchants/${id}/yagout-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          yagoutPublishableKey: yagoutForm.yagoutPublishableKey.trim(),
          ...(yagoutForm.yagoutSecretKey.trim()
            ? { yagoutSecretKey: yagoutForm.yagoutSecretKey.trim() }
            : {}),
          ...(yagoutForm.yagoutWebhookSecret.trim()
            ? { yagoutWebhookSecret: yagoutForm.yagoutWebhookSecret.trim() }
            : {}),
        })
      })

      const data = await response.json().catch(() => ({}))
      // The server checks the credentials with Yagout before saving and sends
      // back what it found either way.
      if (data?.report) setYagoutReport(response.ok ? { ...data.report, source: "merchant" } : data.report)

      if (response.ok) {
        toast({
          title: "YagoutPay saved",
          description: "This business's Yagout payments now settle to their own account. See the check results below.",
        })
        setYagoutForm((prev) => ({ ...prev, yagoutSecretKey: "", yagoutWebhookSecret: "" }))
        fetchData()
      } else {
        throw new Error(data?.report ? `${data.error} See the results below.` : data?.error || "Failed to save")
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Could not save the YagoutPay configuration.",
      })
    } finally {
      setIsSavingYagout(false)
    }
  }

  const doClearYagoutConfig = async () => {
    setIsClearingYagout(true)
    try {
      const response = await fetch(`/api/admin/merchants/${id}/yagout-config`, { method: 'DELETE' })
      if (response.ok) {
        toast({
          title: "YagoutPay removed",
          description: "This business now falls back to the platform's shared Yagout account.",
        })
        setYagoutForm({ yagoutPublishableKey: "", yagoutSecretKey: "", yagoutWebhookSecret: "" })
        fetchData()
      } else {
        throw new Error("Failed to clear")
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not remove the YagoutPay configuration.",
      })
    } finally {
      setIsClearingYagout(false)
      setShowClearYagoutConfirm(false)
    }
  }

  const handleSaveQrConfig = async () => {
    setIsSaving(true)
    try {
      const response = await fetch(`/api/merchants/${id}/qr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qrEnabled: true,
          qrLogoUrl: qrConfig.qrLogoUrl
        })
      })

      if (response.ok) {
        toast({
          title: "Configuration Saved",
          description: "QR code settings have been updated successfully."
        })
        fetchData()
      } else {
        throw new Error("Failed to save")
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not save QR configuration."
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleRegenerateQr = () => {
    setShowRegenConfirm(true)
  }

  const doRegenerateQr = async () => {
    setIsRegenerating(true)
    try {
      // First save current configuration changes
      await fetch(`/api/merchants/${id}/qr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qrEnabled: true,
          qrLogoUrl: qrConfig.qrLogoUrl
        })
      })

      const response = await fetch(`/api/merchants/${id}/qr/regenerate`, {
        method: 'POST'
      })

      if (response.ok) {
        toast({
          title: "QR Code Regenerated",
          description: "New token issued and settings updated."
        })
        fetchData()
      } else {
        throw new Error("Failed to regenerate")
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not regenerate QR code."
      })
    } finally {
      setIsRegenerating(false)
    }
  }

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setIsUploading(true)
    const formData = new FormData()
    formData.append("file", file)

    try {
      const response = await fetch("/api/uploads/merchant-logo", {
        method: "POST",
        body: formData
      })

      const contentType = response.headers.get("content-type")
      if (!contentType || !contentType.includes("application/json")) {
        throw new Error("Invalid server response. Please try again later.")
      }

      if (response.ok) {
        const data = await response.json()
        setQrConfig({ ...qrConfig, qrLogoUrl: data.url })
        toast({
          title: "Logo Uploaded",
          description: "Branded QR logo updated."
        })
      } else {
        throw new Error("Upload failed")
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Upload Failed",
        description: "Could not upload the branded logo."
      })
    } finally {
      setIsUploading(false)
    }
  }

  const downloadQr = useCallback(async () => {
    if (!merchant) return

    const fileName = `QR-${merchant.name.replace(/[^\w.-]+/g, "_")}.png`
    setIsDownloadingQr(true)

    try {
      const qrElement = document.getElementById("merchant-qr")

      if (qrElement instanceof HTMLCanvasElement) {
        await downloadQrFromCanvasElement(qrElement, {
          fileName,
          outputSize: QR_DOWNLOAD_SIZE,
          waitMs: qrDisplayLogoSettings ? 600 : 100,
        })
        return
      }

      if (qrElement instanceof SVGSVGElement) {
        await downloadQrFromSvgElement(qrElement, {
          fileName,
          outputSize: QR_DOWNLOAD_SIZE,
        })
        return
      }

      const response = await fetch(`/api/merchants/${id}/qr/download`)
      if (!response.ok) {
        throw new Error("Server export failed")
      }
      triggerBlobDownload(await response.blob(), fileName)
    } catch (error) {
      console.error("QR download failed:", error)
      toast({
        variant: "destructive",
        title: "Download Failed",
        description: "Could not export a scannable QR image. Please try again.",
      })
    } finally {
      setIsDownloadingQr(false)
    }
  }, [merchant, qrDisplayLogoSettings, id, toast])

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-amber-600" />
      </div>
    )
  }

  return (
    <div className="stack-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => router.push('/admin/merchants')} className="rounded-full">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="stack-y-1">
          <h2 className="text-2xl font-bold tracking-tight text-[#5b371f]">Configuration: {merchant?.name}</h2>
          <p className="text-sm text-amber-800/60 font-medium">Manage payment settings and branded assets.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 stack-y-6">
          {/* QR Code Configuration Section */}
          <Card className="rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10 overflow-hidden">
            <CardHeader className="bg-amber-50/30 border-b border-black/5">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center">
                  <QrCode className="w-5 h-5 text-amber-600" />
                </div>
                <CardTitle className="text-base">QR Code Configuration</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="p-6 stack-y-8">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="stack-y-6">
                  <div className="stack-y-4">
                    <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">QR Branding Assets</Label>
                    <div className="flex items-center gap-4">
                      <div className="w-20 h-20 rounded-2xl bg-white border-2 border-dashed border-amber-200 flex items-center justify-center overflow-hidden">
                        {qrConfig?.qrLogoUrl ? (
                          <img src={resolveAbsoluteImageUrl(qrConfig.qrLogoUrl)} alt="QR Logo" className="w-full h-full object-contain" />
                        ) : (
                          <ImageIcon className="w-8 h-8 text-amber-200" />
                        )}
                      </div>
                      <div className="flex-1 stack-y-2">
                        <p className="text-xs text-slate-500">Upload a branded logo to display in the center of the QR code. Recommended: Square PNG, max 2MB.</p>
                        <div className="flex gap-2">
                          <Button 
                            variant="outline" 
                            size="sm" 
                            className="h-8 text-[10px] font-bold uppercase tracking-wider rounded-lg border-slate-200"
                            asChild
                            disabled={isUploading}
                          >
                            <label className="cursor-pointer">
                              {isUploading ? <Loader2 className="w-3 h-3 mr-1.5 animate-spin" /> : <Upload className="w-3 h-3 mr-1.5" />}
                              Upload Logo
                              <input type="file" className="hidden" accept="image/*" onChange={handleLogoUpload} />
                            </label>
                          </Button>
                          {qrConfig?.qrLogoUrl && (
                            <Button 
                              variant="ghost" 
                              size="sm" 
                              className="h-8 text-[10px] font-bold uppercase tracking-wider rounded-lg text-rose-600"
                              onClick={() => setQrConfig({ ...qrConfig, qrLogoUrl: null })}
                            >
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4">
                    <Button 
                      onClick={qrConfig?.activeQr ? handleRegenerateQr : handleSaveQrConfig}
                      disabled={qrConfig?.activeQr ? isRegenerating : isSaving}
                      className="w-full rounded-xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all h-10 px-8"
                    >
                      {qrConfig?.activeQr ? (
                        isRegenerating ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <RotateCw className="w-4 h-4 mr-2" />
                      ) : (
                        isSaving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />
                      )}
                      {qrConfig?.activeQr ? "Regenerate" : "Generate"}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center p-8 bg-white rounded-2xl border border-black/5 shadow-inner min-h-[300px]">
                  {qrConfig?.activeQr ? (
                    <div className="relative group/qr">
                      <div className="bg-white p-4 rounded-3xl shadow-xl border border-slate-100">
                        <QRCodeCanvas
                          key={`${qrConfig.activeQr?.token ?? "qr"}-${qrDisplayLogoSettings?.src ?? "plain"}`}
                          id="merchant-qr"
                          value={qrUrl}
                          size={QR_DISPLAY_SIZE}
                          level="H"
                          includeMargin
                          marginSize={4}
                          bgColor="#FFFFFF"
                          fgColor="#000000"
                          imageSettings={qrDisplayLogoSettings}
                        />
                      </div>
                      <Button 
                        variant="ghost"
                        size="icon"
                        className="absolute -top-3 -right-3 h-14 w-14 rounded-full bg-white shadow-lg border-2 border-amber-600 text-amber-600 hover:text-white hover:bg-amber-600 transition-all z-10"
                        onClick={downloadQr}
                        disabled={isDownloadingQr}
                        title="Download QR"
                      >
                        {isDownloadingQr ? (
                          <Loader2 className="w-6 h-6 animate-spin" />
                        ) : (
                          <Download className="w-6 h-6" />
                        )}
                      </Button>
                    </div>
                  ) : (
                    <div className="text-center stack-y-3">
                      <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center mx-auto border border-dashed border-slate-200">
                        <QrCode className="w-8 h-8 text-slate-200" />
                      </div>
                      <p className="text-sm text-slate-400">Click Generate to create a payment QR code.</p>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Mastercard Gateway (MPGS) Configuration */}
          <Card className="rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10 overflow-hidden">
            <CardHeader className="bg-amber-50/30 border-b border-black/5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center">
                    <CreditCard className="w-5 h-5 text-amber-600" />
                  </div>
                  <CardTitle className="text-base">Mastercard Gateway (MPGS)</CardTitle>
                </div>
                {mpgsConfig?.configured && (
                  <Badge className="bg-emerald-500">Configured</Badge>
                )}
              </div>
              <CardDescription className="text-xs text-slate-500 pt-1">
                This business&apos;s own Mastercard merchant profile, issued by their bank — separate
                from their payget account. Set it once they have their own MPGS merchant id and
                password. Leave unset and card payments settle through the platform&apos;s shared
                Mastercard account instead.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-6 stack-y-4">
              <div className="grid grid-cols-1 gap-4">
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">MPGS Merchant ID</Label>
                  <Input
                    placeholder="e.g. TESTNIB12345"
                    value={mpgsForm.mpgsMerchantId}
                    onChange={(e) => setMpgsForm({ ...mpgsForm, mpgsMerchantId: e.target.value })}
                  />
                </div>
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    MPGS Password
                    {mpgsConfig?.configured && (
                      <span className="normal-case font-normal text-slate-400"> (leave blank to keep current)</span>
                    )}
                  </Label>
                  <div className="relative">
                    <Input
                      type={showMpgsPassword ? "text" : "password"}
                      placeholder={mpgsConfig?.configured ? "••••••••" : "Password"}
                      value={mpgsForm.mpgsPassword}
                      onChange={(e) => setMpgsForm({ ...mpgsForm, mpgsPassword: e.target.value })}
                      autoComplete="new-password"
                      className="pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMpgsPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-2 text-slate-400 hover:text-amber-600 transition-colors"
                      aria-label={showMpgsPassword ? "Hide password" : "Show password"}
                    >
                      {showMpgsPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">Settlement Currency</Label>
                  <Input
                    placeholder="USD"
                    maxLength={3}
                    value={mpgsForm.mpgsCurrency}
                    onChange={(e) => setMpgsForm({ ...mpgsForm, mpgsCurrency: e.target.value.toUpperCase() })}
                  />
                </div>
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">Gateway Base URL (optional)</Label>
                  <Input
                    placeholder="https://na-gateway.mastercard.com"
                    value={mpgsForm.mpgsBaseUrl}
                    onChange={(e) => setMpgsForm({ ...mpgsForm, mpgsBaseUrl: e.target.value })}
                  />
                </div>
              </div>
              {mpgsReport && <ConfigCheckResults report={mpgsReport} />}
            </CardContent>
            <CardFooter className="flex items-center justify-between gap-3 border-t border-black/5 bg-amber-50/10 px-6 py-4">
              {mpgsConfig?.configured ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                  onClick={() => setShowClearMpgsConfirm(true)}
                  disabled={isClearingMpgs}
                >
                  {isClearingMpgs ? (
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4 mr-1.5" />
                  )}
                  Remove
                </Button>
              ) : <span />}
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestMpgsConfig}
                  disabled={isTestingMpgs}
                  className="rounded-xl border-amber-200 text-amber-800 hover:bg-amber-50"
                >
                  {isTestingMpgs ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 mr-2" />
                  )}
                  Test
                </Button>
                <Button
                  onClick={handleSaveMpgsConfig}
                  disabled={isSavingMpgs}
                  className="rounded-xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all"
                >
                  {isSavingMpgs ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4 mr-2" />
                  )}
                  Save
                </Button>
              </div>
            </CardFooter>
          </Card>

          {/* YagoutPay Configuration */}
          <Card className="rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10 overflow-hidden">
            <CardHeader className="bg-amber-50/30 border-b border-black/5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center">
                    <CreditCard className="w-5 h-5 text-amber-600" />
                  </div>
                  <CardTitle className="text-base">YagoutPay</CardTitle>
                </div>
                {yagoutConfig?.configured && (
                  <Badge className="bg-emerald-500">Configured</Badge>
                )}
              </div>
              <CardDescription className="text-xs text-slate-500 pt-1">
                This business&apos;s own YagoutPay account, issued by Yagout. Payments settle in
                birr. Leave unset and Yagout payments go through the platform&apos;s shared account
                instead.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-6 stack-y-4">
              <div className="grid grid-cols-1 gap-4">
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">Publishable Key</Label>
                  <Input
                    placeholder="yp_pk_live_…"
                    value={yagoutForm.yagoutPublishableKey}
                    onChange={(e) => setYagoutForm({ ...yagoutForm, yagoutPublishableKey: e.target.value })}
                  />
                </div>
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Secret Key
                    {yagoutConfig?.configured && (
                      <span className="normal-case font-normal text-slate-400"> (leave blank to keep current)</span>
                    )}
                  </Label>
                  <div className="relative">
                    <Input
                      type={showYagoutKey ? "text" : "password"}
                      placeholder={yagoutConfig?.configured ? "••••••••" : "yp_sk_live_…"}
                      value={yagoutForm.yagoutSecretKey}
                      onChange={(e) => setYagoutForm({ ...yagoutForm, yagoutSecretKey: e.target.value })}
                      autoComplete="new-password"
                      className="pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowYagoutKey((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-2 text-slate-400 hover:text-amber-600 transition-colors"
                      aria-label={showYagoutKey ? "Hide secret key" : "Show secret key"}
                    >
                      {showYagoutKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Both keys are under API Keys in the YagoutPay portal. The secret is shown only once.
                  </p>
                </div>
                <div className="stack-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Webhook Secret
                    {yagoutConfig?.webhookConfigured && (
                      <span className="normal-case font-normal text-slate-400"> (leave blank to keep current)</span>
                    )}
                  </Label>
                  <Input
                    type={showYagoutKey ? "text" : "password"}
                    placeholder={yagoutConfig?.webhookConfigured ? "••••••••" : "whsec_…"}
                    value={yagoutForm.yagoutWebhookSecret}
                    onChange={(e) => setYagoutForm({ ...yagoutForm, yagoutWebhookSecret: e.target.value })}
                    autoComplete="new-password"
                  />
                  <p className="text-[11px] text-slate-400">
                    In the YagoutPay portal, add this address under Payment gateway, Webhooks, with all
                    payment and checkout events. Then paste the secret it gives you here.
                  </p>
                  {yagoutConfig?.webhookUrl && (
                    <code className="block select-all break-all rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                      {yagoutConfig.webhookUrl}
                    </code>
                  )}
                </div>
              </div>
              {yagoutReport && <ConfigCheckResults report={yagoutReport} />}
            </CardContent>
            <CardFooter className="flex items-center justify-between gap-3 border-t border-black/5 bg-amber-50/10 px-6 py-4">
              {yagoutConfig?.configured ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                  onClick={() => setShowClearYagoutConfirm(true)}
                  disabled={isClearingYagout}
                >
                  {isClearingYagout ? (
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4 mr-1.5" />
                  )}
                  Remove
                </Button>
              ) : <span />}
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleTestYagoutConfig}
                  disabled={isTestingYagout}
                  className="rounded-xl border-amber-200 text-amber-800 hover:bg-amber-50"
                >
                  {isTestingYagout ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 mr-2" />
                  )}
                  Test
                </Button>
                <Button
                  onClick={handleSaveYagoutConfig}
                  disabled={isSavingYagout}
                  className="rounded-xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all"
                >
                  {isSavingYagout ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4 mr-2" />
                  )}
                  Save
                </Button>
              </div>
            </CardFooter>
          </Card>
        </div>

        <div className="stack-y-6">
          <Card className="rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Merchant Profile</CardTitle>
            </CardHeader>
            <CardContent className="stack-y-4">
              <div className="flex items-center gap-4 p-4 bg-slate-50 rounded-xl">
                <div className="w-12 h-12 rounded-lg bg-white border border-slate-200 flex items-center justify-center overflow-hidden">
                  {merchant?.logoUrl ? (
                    <img src={resolveAbsoluteImageUrl(merchant.logoUrl)} alt={merchant.name} className="w-full h-full object-contain" />
                  ) : (
                    <Store className="w-6 h-6 text-slate-300" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-slate-900 truncate">{merchant?.name}</p>
                  <p className="text-[10px] font-mono text-slate-500 uppercase truncate">{merchant?.id}</p>
                </div>
              </div>

              <div className="stack-y-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-slate-500">Account Status:</span>
                  <Badge className="bg-emerald-500">{merchant?.status}</Badge>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-slate-500">Settlement Account:</span>
                  <span className="font-mono font-bold text-slate-900">{merchant?.accountNumber}</span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-slate-500">Category:</span>
                  <span className="font-medium text-slate-900">{merchant?.category}</span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <AlertDialog open={showRegenConfirm} onOpenChange={setShowRegenConfirm}>
        <AlertDialogContent className="rounded-2xl border-none bg-white shadow-2xl">
          <AlertDialogHeader className="items-center text-center gap-3">
            <div className="w-14 h-14 rounded-full bg-rose-100 flex items-center justify-center">
              <RotateCw className="w-7 h-7 text-rose-600" />
            </div>
            <AlertDialogTitle className="text-xl font-bold text-slate-900">Regenerate QR Code?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-500">
              This will permanently invalidate the existing QR code. All printed copies will stop working immediately and cannot be reversed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:flex-row gap-3 pt-2">
            <AlertDialogCancel className="flex-1 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={doRegenerateQr}
              className="flex-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              Yes, Regenerate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showClearMpgsConfirm} onOpenChange={setShowClearMpgsConfirm}>
        <AlertDialogContent className="rounded-2xl border-none bg-white shadow-2xl">
          <AlertDialogHeader className="items-center text-center gap-3">
            <div className="w-14 h-14 rounded-full bg-rose-100 flex items-center justify-center">
              <Trash2 className="w-7 h-7 text-rose-600" />
            </div>
            <AlertDialogTitle className="text-xl font-bold text-slate-900">Remove Mastercard gateway?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-500">
              This business's card payments will go back to settling through the platform's shared
              Mastercard account instead of their own.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:flex-row gap-3 pt-2">
            <AlertDialogCancel className="flex-1 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={doClearMpgsConfig}
              className="flex-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              Yes, Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showClearYagoutConfirm} onOpenChange={setShowClearYagoutConfirm}>
        <AlertDialogContent className="rounded-2xl border-none bg-white shadow-2xl">
          <AlertDialogHeader className="items-center text-center gap-3">
            <div className="w-14 h-14 rounded-full bg-rose-100 flex items-center justify-center">
              <Trash2 className="w-7 h-7 text-rose-600" />
            </div>
            <AlertDialogTitle className="text-xl font-bold text-slate-900">Remove YagoutPay account?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-500">
              This business&apos;s Yagout payments will go back to settling through the platform&apos;s
              shared account instead of their own. The stored encryption key is deleted and will
              have to be entered again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:flex-row gap-3 pt-2">
            <AlertDialogCancel className="flex-1 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={doClearYagoutConfig}
              className="flex-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              Yes, Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
