/**
 * Downloads an .xlsx whose columns are all formatted as Text, so Excel keeps long
 * numbers (accounts, phones) exactly as written instead of showing 7.00005E+12.
 */
export async function downloadTextXlsx(
  filename: string,
  headers: string[],
  rows: (string | null | undefined)[][] = []
) {
  const exceljsModule = await import("exceljs")
  const ExcelJS = (exceljsModule as { default?: typeof import("exceljs") }).default ?? exceljsModule
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Customers")
  sheet.columns = headers.map((header) => ({ header, width: 24, style: { numFmt: "@" } }))
  sheet.addRows(rows.map((row) => row.map((v) => v ?? "")))
  sheet.getRow(1).font = { bold: true }

  const buffer = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(
    new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  )
  const a = document.createElement("a")
  a.href = url
  a.download = `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}
