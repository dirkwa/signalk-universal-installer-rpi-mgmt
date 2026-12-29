import type { ValuesResponse } from '@signalk/server-api/history'
import { CHART_SERIES, STAT, type ChartSeries } from './metrics.js'

export type RangeId = 'live' | '1h' | '24h' | '7d'

export interface Range {
  id: RangeId
  label: string
  seconds: number
}

export const RANGES: readonly Range[] = [
  { id: 'live', label: 'Live', seconds: 30 * 60 },
  { id: '1h', label: '1 hour', seconds: 3600 },
  { id: '24h', label: '24 hours', seconds: 86400 },
  { id: '7d', label: '7 days', seconds: 7 * 86400 }
]

// Enough points to draw a smooth line on a wide screen without asking the
// provider for more rows than the Pi needs to serve.
const POINTS_PER_CHART = 360

// One time axis (unix seconds) and one column per chart series, in the
// order of CHART_SERIES; the shape uPlot draws. History rows also carry each
// bucket's lowest and highest value, which the averages smooth away.
export interface SeriesData {
  times: number[]
  columns: (number | null)[][]
  lows?: (number | null)[][]
  highs?: (number | null)[][]
}

export interface Extremes {
  min: number
  max: number
}

export function emptySeries(): SeriesData {
  return { times: [], columns: CHART_SERIES.map(() => []) }
}

const SPREAD_METHODS = ['average', 'min', 'max'] as const

// Without the spread only the averages are asked for, for a provider that
// rejects min and max.
export function historyQuery(prefix: string, range: Range, withSpread = true): string {
  const methods = withSpread ? SPREAD_METHODS : (['average'] as const)
  const paths = CHART_SERIES.flatMap((s) =>
    methods.map((method) => `${prefix}.${STAT[s.key]}:${method}`)
  ).join(',')
  const resolution = Math.max(1, Math.round(range.seconds / POINTS_PER_CHART))
  const params = new URLSearchParams({
    paths,
    duration: String(range.seconds),
    resolution: String(resolution)
  })
  return `/signalk/v2/api/history/values?${params.toString()}`
}

// Columns are matched by path and method, since a provider may leave out a
// path it never recorded or a method it does not support.
export function seriesFromHistory(response: ValuesResponse, prefix: string): SeriesData {
  const data: SeriesData = {
    ...emptySeries(),
    lows: CHART_SERIES.map(() => []),
    highs: CHART_SERIES.map(() => [])
  }
  const columnOf = (series: ChartSeries, method: string) =>
    response.values.findIndex(
      (v) => v.path === `${prefix}.${STAT[series.key]}` && v.method === method
    )
  const columns = CHART_SERIES.map((series) => ({
    average: columnOf(series, 'average'),
    min: columnOf(series, 'min'),
    max: columnOf(series, 'max')
  }))
  for (const row of response.data) {
    const time = Date.parse(row[0]) / 1000
    if (Number.isNaN(time)) continue
    data.times.push(time)
    CHART_SERIES.forEach((series, i) => {
      const at = columns[i]
      const read = (column: number | undefined): number | null => {
        const value = column === undefined || column < 0 ? null : row[column + 1]
        return typeof value === 'number' ? series.toDisplay(value) : null
      }
      const average = read(at?.average)
      data.columns[i]?.push(average)
      data.lows?.[i]?.push(read(at?.min) ?? average)
      data.highs?.[i]?.push(read(at?.max) ?? average)
    })
  }
  return data
}

// The lowest and highest value of one series over the data shown; null
// while it holds no value.
export function extremes(data: SeriesData | null, column: number): Extremes | null {
  if (!data) return null
  let min = Infinity
  let max = -Infinity
  for (const value of data.lows?.[column] ?? data.columns[column] ?? []) {
    if (value !== null && value < min) min = value
  }
  for (const value of data.highs?.[column] ?? data.columns[column] ?? []) {
    if (value !== null && value > max) max = value
  }
  return min <= max ? { min, max } : null
}

// Appends one live sample and drops what has scrolled out of the window.
export function appendSample(
  data: SeriesData,
  time: number,
  values: (number | undefined)[],
  windowSeconds: number
): SeriesData {
  const cutoff = time - windowSeconds
  let start = 0
  while (start < data.times.length && (data.times[start] ?? 0) < cutoff) start++
  return {
    times: [...data.times.slice(start), time],
    columns: CHART_SERIES.map((series, i) => {
      const value = values[i]
      return [
        ...(data.columns[i] ?? []).slice(start),
        value === undefined ? null : series.toDisplay(value)
      ]
    })
  }
}
