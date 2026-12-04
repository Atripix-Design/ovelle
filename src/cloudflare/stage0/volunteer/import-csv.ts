export const volunteerImportLimit = 6_000
const rowLimit = 25

export type ImportCsvRow = { line: number; displayName: string }
export type ImportCsvIssue = { line: number; message: string }

// SQLite's directory search folds ASCII. Use the same comparison when checking
// existing records, so the preview and the atomic write guard agree.
export function foldImportName(name: string): string {
  return name.replace(/[A-Z]/g, letter => letter.toLowerCase())
}

export function parseVolunteerCsv(csv: string): { rows: ImportCsvRow[]; issues: ImportCsvIssue[] } {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const hasTrailingLineBreak = lines.at(-1) === '' && lines.length > 1
  if (lines[0] !== 'display_name' && lines[0] !== '"display_name"') {
    return { rows: [], issues: [{ line: 1, message: 'Use display_name as the only column header.' }] }
  }
  if (hasTrailingLineBreak) lines.pop()
  if (lines.length === 1) return { rows: [], issues: [{ line: 2, message: 'Add at least one volunteer name.' }] }
  if (lines.length > rowLimit + 1) return { rows: [], issues: [{ line: rowLimit + 2, message: 'Import up to 25 volunteer names at a time.' }] }

  const rows: ImportCsvRow[] = [], issues: ImportCsvIssue[] = []
  const seen = new Map<string, number>()
  for (let index = 1; index < lines.length; index++) {
    const raw = lines[index], line = index + 1
    const quoted = /^"((?:[^"]|"")*)"$/.exec(raw)
    if (!quoted && /[",]/.test(raw)) {
      issues.push({ line, message: 'Use one name per line. Put names containing commas in double quotes and double any quotes within the name.' })
      continue
    }
    const displayName = (quoted ? quoted[1].replace(/""/g, '"') : raw).trim().normalize('NFC')
    if (!displayName || displayName.length > 200 || /[\p{Cc}\uFFFD]/u.test(displayName)) {
      issues.push({ line, message: 'Enter a name of 1 to 200 characters on one line, without control characters.' })
      continue
    }
    const key = displayName.toLowerCase()
    const duplicateLine = seen.get(key)
    if (duplicateLine !== undefined) {
      issues.push({ line, message: `Possible duplicate of line ${duplicateLine}. Review both names before importing.` })
      continue
    }
    seen.set(key, line)
    rows.push({ line, displayName })
  }
  return { rows, issues }
}
