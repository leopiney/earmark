import type { Block } from './types.ts'

type Table = Extract<Block, { kind: 'table' }>

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/**
 * What the listener hears while the model is still writing: the caption and the column names,
 * straight from the page. It hides the model's delay and orients the listener.
 */
export function tableLead({ caption, rows, hasHeader }: Table): string {
  const headers = hasHeader ? (rows[0] ?? []).filter(Boolean).slice(0, 8) : []
  return [caption, headers.join(', ')].filter(Boolean).map(sentence).join(' ')
}

/** Reads the table row by row, for when no model is available. */
export function tableAloud({ rows, hasHeader }: Table): string {
  const headers = hasHeader ? (rows[0] ?? []) : []
  return rows
    .slice(hasHeader ? 1 : 0)
    .map(([label = '', ...values]) => {
      const cells = values.flatMap((value, i) => (value ? [`${headers[i + 1] ?? ''} ${value}`.trim()] : []))
      return [label, cells.join(', ')].filter(Boolean).join(': ')
    })
    .filter(Boolean)
    .map(sentence)
    .join(' ')
}

export function tableForModel({ rows }: Table, maxChars = 20_000): string {
  const lines: string[] = []
  let size = 0
  for (const row of rows) {
    const line = row.join(' | ')
    size += line.length
    if (size > maxChars) return `${lines.join('\n')}\n(${rows.length - lines.length} more rows not shown)`
    lines.push(line)
  }
  return lines.join('\n')
}
