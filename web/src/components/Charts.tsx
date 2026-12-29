import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { fetchHistory, HttpError } from '../api.js'
import {
  extremes,
  historyQuery,
  RANGES,
  seriesFromHistory,
  type Extremes,
  type Range,
  type SeriesData
} from '../history.js'
import { CHART_SERIES, formatSeriesValue, type ChartSeries } from '../metrics.js'
import { shownSeries, useStore } from '../store.js'

const CHART_HEIGHT = 160
const BAD_REQUEST = 400
const EXTREME_DASH = [4, 4]
const EXTREME_LABEL_PAD = 4
const EXTREME_FONT_PX = 12

// A provider that rejects min and max is asked again for the averages alone.
async function loadHistory(prefix: string, range: Range): Promise<SeriesData> {
  try {
    return seriesFromHistory(await fetchHistory(historyQuery(prefix, range)), prefix)
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== BAD_REQUEST) throw err
    return seriesFromHistory(await fetchHistory(historyQuery(prefix, range, false)), prefix)
  }
}

export function Charts({ prefix }: { prefix: string }) {
  const range = useStore((s) => s.range)
  const hasHistory = useStore((s) => s.hasHistory)
  const data = useStore(shownSeries)
  const historyError = useStore((s) => s.historyError)
  const setRange = useStore((s) => s.setRange)
  const setHistory = useStore((s) => s.setHistory)

  useEffect(() => {
    const selected = RANGES.find((r) => r.id === range)
    if (!selected || selected.id === 'live') return
    let cancelled = false
    loadHistory(prefix, selected)
      .then((series) => {
        if (!cancelled) setHistory(series)
      })
      .catch((err: unknown) => {
        if (!cancelled) setHistory(null, err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [prefix, range, setHistory])

  const windowSeconds = RANGES.find((r) => r.id === range)?.seconds ?? 0
  const ranges = hasHistory ? RANGES : RANGES.filter((r) => r.id === 'live')

  return (
    <section className="charts" aria-label="History">
      <div className="range-picker" role="group" aria-label="Time range">
        {ranges.map((r) => (
          <button
            key={r.id}
            type="button"
            className={r.id === range ? 'selected' : ''}
            onClick={() => {
              setRange(r.id)
            }}
          >
            {r.label}
          </button>
        ))}
      </div>
      {!hasHistory && (
        <p className="hint">
          Showing the last 30 minutes since this page opened. Install the history plugin{' '}
          <a href="/admin/#/apps/store/plugin/signalk-questdb" target="_top">
            QuestDB
          </a>{' '}
          to see hours and days.
        </p>
      )}
      {historyError && <p className="hint error">Could not load the history: {historyError}</p>}
      <div className="chart-grid">
        {CHART_SERIES.map((series, i) => (
          <Chart
            key={series.key}
            series={series}
            data={data}
            column={i}
            windowSeconds={windowSeconds}
          />
        ))}
      </div>
    </section>
  )
}

function Chart({
  series,
  data,
  column,
  windowSeconds
}: {
  series: ChartSeries
  data: SeriesData | null
  column: number
  windowSeconds: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | null>(null)
  // Read by the x scale on every redraw, so the chart is created only once.
  const span = useRef({ seconds: windowSeconds, end: 0 })
  const shownExtreme = useRef<Extremes | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const style = getComputedStyle(el)
    const color = style.getPropertyValue('--chart-line').trim()
    const grid = style.getPropertyValue('--chart-grid').trim()
    const extremeColor = style.getPropertyValue('--chart-extreme').trim()
    const card = style.getPropertyValue('--card').trim()
    const fontFamily = style.fontFamily
    const axis = { stroke: style.color, grid: { stroke: grid }, ticks: { stroke: grid } }
    plot.current = new uPlot(
      {
        width: el.clientWidth,
        height: CHART_HEIGHT,
        legend: { show: false },
        cursor: { drag: { x: false, y: false } },
        scales: {
          // Always the whole time range, so a page opened a minute ago does
          // not stretch its first samples across the chart.
          x: {
            time: true,
            range: () => [span.current.end - span.current.seconds, span.current.end]
          },
          // Lows and highs can lie outside the averages drawn, so the
          // scale makes room for them.
          y:
            series.unit === '%'
              ? { range: [0, 100] }
              : {
                  range: (_u, min, max) => {
                    const e = shownExtreme.current
                    return uPlot.rangeNum(
                      Math.min(min, e?.min ?? min),
                      Math.max(max, e?.max ?? max),
                      0.1,
                      true
                    )
                  }
                }
        },
        hooks: {
          draw: [
            (u) => {
              const e = shownExtreme.current
              if (e) drawExtremes(u, series, e, { color: extremeColor, backing: card, fontFamily })
            }
          ]
        },
        axes: [axis, { ...axis, size: 48 }],
        series: [{}, { label: series.label, stroke: color, width: 2, spanGaps: false }]
      },
      [[], []],
      el
    )
    const resize = new ResizeObserver(() => {
      plot.current?.setSize({ width: el.clientWidth, height: CHART_HEIGHT })
    })
    resize.observe(el)
    return () => {
      resize.disconnect()
      plot.current?.destroy()
      plot.current = null
    }
  }, [series])

  useEffect(() => {
    // The axis ends now, so a provider that stopped recording shows as a gap.
    span.current = { seconds: windowSeconds, end: Date.now() / 1000 }
    shownExtreme.current = extremes(data, column)
    plot.current?.setData([data?.times ?? [], data?.columns[column] ?? []])
  }, [data, column, windowSeconds])

  const latest = data?.columns[column]?.findLast((v) => v !== null)
  return (
    <figure className="chart">
      <figcaption>
        {series.label}
        <span className="chart-latest">
          {latest === undefined ? '' : `${latest.toFixed(1)} ${series.unit}`}
        </span>
      </figcaption>
      <div ref={box} className="chart-box" />
    </figure>
  )
}

// A dashed line at the lowest and at the highest value, each labelled with
// its value: the high label above its line and the low one below, unless
// that would leave the plot or cover the other label. Equal values share
// one line and one label.
function drawExtremes(
  u: uPlot,
  series: ChartSeries,
  e: Extremes,
  look: { color: string; backing: string; fontFamily: string }
) {
  const { ctx, bbox } = u
  const ratio = window.devicePixelRatio || 1
  const pad = EXTREME_LABEL_PAD * ratio
  const textHeight = EXTREME_FONT_PX * ratio
  const top = bbox.top
  const bottom = bbox.top + bbox.height
  const right = bbox.left + bbox.width - pad
  ctx.save()
  ctx.strokeStyle = look.color
  ctx.lineWidth = ratio
  ctx.setLineDash(EXTREME_DASH.map((d) => d * ratio))
  ctx.font = `${String(textHeight)}px ${look.fontFamily}`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'top'
  const maxText = formatSeriesValue(series, e.max)
  const minText = formatSeriesValue(series, e.min)
  const lines =
    maxText === minText
      ? [{ value: e.max, label: `min = max ${maxText}`, above: true }]
      : [
          { value: e.max, label: `max ${maxText}`, above: true },
          { value: e.min, label: `min ${minText}`, above: false }
        ]
  let taken: { top: number; bottom: number } | null = null
  for (const { value, label, above } of lines) {
    const y = Math.round(u.valToPos(value, 'y', true))
    ctx.beginPath()
    ctx.moveTo(bbox.left, y)
    ctx.lineTo(bbox.left + bbox.width, y)
    ctx.stroke()
    const placeAbove = (from: number) => from - pad - textHeight
    const placeBelow = (from: number) => from + pad
    const fitsAbove = placeAbove(y) >= top
    const fitsBelow = placeBelow(y) + textHeight <= bottom
    const labelAbove = above ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove
    let textTop = labelAbove ? placeAbove(y) : placeBelow(y)
    if (taken && textTop < taken.bottom && textTop + textHeight > taken.top) {
      textTop =
        placeBelow(taken.bottom) + textHeight <= bottom
          ? placeBelow(taken.bottom)
          : placeAbove(taken.top)
    }
    taken = { top: textTop, bottom: textTop + textHeight }
    // A backing keeps the label readable where the chart line runs through it.
    const width = ctx.measureText(label).width
    ctx.fillStyle = look.backing
    ctx.fillRect(right - width - pad / 2, textTop, width + pad, textHeight)
    ctx.fillStyle = look.color
    ctx.fillText(label, right, textTop)
  }
  ctx.restore()
}
