import { validateAccountNumber } from "@/lib/account-number"
import { normalizeCashbackPhone } from "./phone"

export type ParsedEligibleRow = {
  phone: string
  accountNumber: string | null
  /** Set when the file had an account we can't trust; accountNumber is then null. */
  accountError: string | null
  categoryName: string
  rowNumber: number
}

export type ImportParseError = {
  rowNumber: number
  message: string
}

/**
 * Excel rewrites long numbers in a CSV as e.g. 7.00005E+12, losing the real
 * digits. Stripping that to digits would store a wrong account, so report it.
 */
export function parseImportedAccount(raw: string): Pick<ParsedEligibleRow, "accountNumber" | "accountError"> {
  const value = raw.replace(/[\s'-]/g, "")
  if (!value) return { accountNumber: null, accountError: null }

  if (/^\d+([.,]\d+)?e\+?\d+$/i.test(raw.trim())) {
    return {
      accountNumber: null,
      accountError: `Excel shortened the account to ${raw.trim()}, so its digits are lost. Re-enter it in the Excel template (.xlsx).`,
    }
  }

  const check = validateAccountNumber(value)
  return check.valid
    ? { accountNumber: value, accountError: null }
    : { accountNumber: null, accountError: `Invalid account ${raw.trim()}: ${check.error}` }
}

export function parseCsvEligibleRows(content: string): {
  rows: ParsedEligibleRow[]
  errors: ImportParseError[]
} {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  if (lines.length === 0) {
    return { rows: [], errors: [{ rowNumber: 0, message: "File is empty." }] }
  }

  const headerLine = lines[0]
  const delimiter = headerLine.includes(";") ? ";" : ","
  const headers = headerLine.split(delimiter).map((h) => h.trim().toLowerCase())

  const phoneIdx = headers.findIndex((h) => h === "phone" || h === "phonenumber" || h === "mobile")
  const accountIdx = headers.findIndex((h) => h === "account" || h === "accountnumber" || h === "account_no")

  if (phoneIdx < 0) {
    return {
      rows: [],
      errors: [
        {
          rowNumber: 1,
          message: "Header must include a 'phone' column.",
        },
      ],
    }
  }

  const rows: ParsedEligibleRow[] = []
  const errors: ImportParseError[] = []

  for (let i = 1; i < lines.length; i++) {
    const rowNumber = i + 1
    const cols = lines[i].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ""))
    const rawPhone = cols[phoneIdx] ?? ""
    const phone = normalizeCashbackPhone(rawPhone)
    const categoryName = "" // No longer parsed from CSV
    const account = parseImportedAccount(accountIdx >= 0 ? cols[accountIdx] ?? "" : "")

    if (!phone) {
      errors.push({ rowNumber, message: `Invalid phone: ${rawPhone || "(empty)"}` })
      continue
    }

    rows.push({ phone, ...account, categoryName, rowNumber })
  }

  return { rows, errors }
}

export async function parseExcelEligibleRows(buffer: ArrayBuffer): Promise<{
  rows: ParsedEligibleRow[]
  errors: ImportParseError[]
}> {
  const exceljsModule = await import("exceljs")
  const ExcelJS = (exceljsModule as { default?: typeof import("exceljs") }).default ?? exceljsModule
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)

  const sheet = workbook.worksheets[0]
  if (!sheet) {
    return { rows: [], errors: [{ rowNumber: 0, message: "Workbook has no sheets." }] }
  }

  const headerRow = sheet.getRow(1)
  const headers: string[] = []
  headerRow.eachCell((cell, col) => {
    headers[col] = String(cell.value ?? "")
      .trim()
      .toLowerCase()
  })

  const phoneIdx = headers.findIndex((h) => h === "phone" || h === "phonenumber" || h === "mobile")
  const accountIdx = headers.findIndex((h) => h === "account" || h === "accountnumber" || h === "account_no")

  if (phoneIdx < 0) {
    return {
      rows: [],
      errors: [{ rowNumber: 1, message: "Header must include a 'phone' column." }],
    }
  }

  const rows: ParsedEligibleRow[] = []
  const errors: ImportParseError[] = []

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    const rawPhone = String(row.getCell(phoneIdx).value ?? "").trim()
    const phone = normalizeCashbackPhone(rawPhone)
    const categoryName = "" // No longer parsed from Excel
    const accountRaw = accountIdx >= 0 ? String(row.getCell(accountIdx).value ?? "").trim() : ""
    const account = parseImportedAccount(accountRaw)

    if (!phone) {
      errors.push({ rowNumber, message: `Invalid phone: ${rawPhone || "(empty)"}` })
      return
    }

    rows.push({ phone, ...account, categoryName, rowNumber })
  })

  return { rows, errors }
}
