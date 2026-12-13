import QRCode from "qrcode"
import { getNonce } from "get-nonce"
import { normalizeTableNo } from "@/lib/order-settings"

/** One A4 print run; more than this is almost certainly a typo like "1-1000". */
export const MAX_TABLE_STICKERS = 100

/**
 * Parses what staff type into a list of table numbers:
 * "1-12", "A1, A2, Patio 3", or a mix like "1-5, VIP-1, Bar".
 * Only a pure numeric range expands; "VIP-1" stays a single table.
 */
export function parseTableList(input: string): { tables: string[]; error: string | null } {
  const tables: string[] = []
  for (const raw of input.split(/[,\n;]+/)) {
    const part = raw.trim()
    if (!part) continue
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(part)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (to < from) return { tables: [], error: `“${part}” goes backwards` }
      if (to - from + 1 > MAX_TABLE_STICKERS) return { tables: [], error: `At most ${MAX_TABLE_STICKERS} tables at once` }
      for (let n = from; n <= to; n++) tables.push(String(n))
      continue
    }
    const table = normalizeTableNo(part)
    if (!table) return { tables: [], error: `“${part}” isn't a valid table name` }
    tables.push(table)
  }
  const unique = [...new Set(tables)]
  if (unique.length > MAX_TABLE_STICKERS) return { tables: [], error: `At most ${MAX_TABLE_STICKERS} tables at once` }
  return { tables: unique, error: null }
}

export function tableQrUrl(baseQrUrl: string, tableNo: string) {
  return `${baseQrUrl}?table=${encodeURIComponent(tableNo)}`
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/** Opens the print dialog with one sticker per table, six to an A4 page. */
export async function printTableStickers(params: { merchantName: string; baseQrUrl: string; tables: string[] }) {
  const svgs = await Promise.all(
    params.tables.map((t) =>
      QRCode.toString(tableQrUrl(params.baseQrUrl, t), { type: "svg", errorCorrectionLevel: "M", margin: 1 })
    )
  )

  const cards = params.tables
    .map(
      (t, i) => `
        <div class="card">
          <div class="merchant">${escapeHtml(params.merchantName)}</div>
          <div class="table"><span>Table</span>${escapeHtml(t)}</div>
          <div class="qr">${svgs[i]}</div>
          <div class="cta">Scan to pay</div>
          <div class="brand">Powered by Nib International Bank</div>
        </div>`
    )
    .join("")

  const iframe = document.createElement("iframe")
  iframe.style.position = "fixed"
  iframe.style.width = "0"
  iframe.style.height = "0"
  iframe.style.border = "0"
  iframe.style.visibility = "hidden"
  document.body.appendChild(iframe)

  const doc = iframe.contentWindow?.document
  if (!doc) {
    document.body.removeChild(iframe)
    return
  }

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    document.body.removeChild(iframe)
  }

  // The blank iframe inherits this page's CSP, which only allows <style> with the nonce.
  const nonce = getNonce()
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : ""

  doc.open()
  doc.write(`
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>Table QR codes - ${escapeHtml(params.merchantName)}</title>
        <style${nonceAttr}>
          @page { size: A4; margin: 10mm; }
          * { box-sizing: border-box; }
          body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #2b1709; }
          .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; }
          .card { border: 1.5px solid #2b1709; border-radius: 6mm; padding: 6mm 6mm 4mm; text-align: center;
                  height: 85mm; display: flex; flex-direction: column; align-items: center; justify-content: space-between;
                  break-inside: avoid; page-break-inside: avoid; }
          .merchant { font-size: 11pt; font-weight: bold; letter-spacing: 0.04em; text-transform: uppercase;
                      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
          .table { font-size: 26pt; font-weight: 900; line-height: 1; }
          .table span { display: block; font-size: 8pt; font-weight: bold; letter-spacing: 0.2em; text-transform: uppercase; color: #8a5a1f; margin-bottom: 1mm; }
          .qr svg { width: 38mm; height: 38mm; display: block; }
          .cta { font-size: 11pt; font-weight: bold; }
          .brand { font-size: 7pt; color: #8a5a1f; }
        </style>
      </head>
      <body><div class="grid">${cards}</div></body>
    </html>
  `)
  doc.close()

  iframe.contentWindow?.addEventListener("afterprint", cleanup)
  iframe.contentWindow?.focus()
  iframe.contentWindow?.print()
  // A long sheet can take a while in the print dialog; don't pull the iframe out from under it.
  setTimeout(cleanup, 60_000)
}
