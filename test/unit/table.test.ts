import { expect, it } from 'vitest'
import { tableAloud, tableForModel, tableLead } from '../../src/shared/table.ts'

const table = {
  kind: 'table' as const,
  caption: 'Plans',
  hasHeader: true,
  rows: [
    ['Plan', 'Price', 'Seats'],
    ['Free', '$0', ''],
    ['Pro', '$20', '5'],
  ],
}

it('opens with what the page already says', () => expect(tableLead(table)).toBe('Plans. Plan, Price, Seats.'))
it('says nothing when there is nothing to open with', () =>
  expect(tableLead({ ...table, caption: '', hasHeader: false })).toBe(''))
it('reads rows with their column names', () => expect(tableAloud(table)).toBe('Free: Price $0. Pro: Price $20, Seats 5.'))
it('tells the model when rows are missing', () => expect(tableForModel(table, 35)).toMatch(/1 more rows not shown/))
