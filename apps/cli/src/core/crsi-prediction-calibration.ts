/**
 * 预测校准（RSI-Anything 论文 arXiv:2610.13912 的预测校准读数在 Mipham 上的只读
 * 落点：Brier / MAE / 系统偏差 / 分桶）—— measure-only，永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * 读法：
 *   - 带预测 = `predictedDelta` 为有限数的测量记录（同 id 后写覆盖）；
 *   - 可计 = 带预测且 `deltaMean` 为有限数、`verdict` 有效；
 *   - Brier：p = 1{predictedDelta > 0}，y = 1{verdict === 'improved'}，
 *     `mean((p − y)²)`（越低越好；这是二值方向校准，不是概率标定）；
 *   - MAE：`mean(|predictedDelta − deltaMean|)`；bias：`mean(deltaMean − predictedDelta)`
 *     （正 = 实际高于预测，预测偏保守）；
 *   - 命中率：带预测且 `predictionHit` 为布尔值的记录中命中占比（`predictionHit`
 *     算术定义见 improvement-track：`deltaMean >= predictedDelta`）；
 *   - 分桶按预测幅度：`≤0` / `(0,20)` / `≥20`（20 = `MIN_EFFECT_FLOOR`）。
 * 缺席字段记「未测得」、不补 0；只读，不改判定、不进闸门。
 */
import {
  MIN_EFFECT_FLOOR,
  type ImprovementRecord,
  type ImprovementVerdict,
} from './improvement-track'

/** 分桶中点阈值（对齐 delta 地板，不是论文原始数值）。 */
export const PREDICTION_CALIBRATION_MID_THRESHOLD = MIN_EFFECT_FLOOR

const BUCKET_LABELS = [
  '≤0',
  `(0,${PREDICTION_CALIBRATION_MID_THRESHOLD})`,
  `≥${PREDICTION_CALIBRATION_MID_THRESHOLD}`,
] as const

export interface CalibrationBucket {
  label: string
  n: number
  meanPredicted: number | null
  meanActual: number | null
  improvedRate: number | null
  brier: number | null
  hitRate: number | null
}

export interface PredictionCalibrationReport {
  measured: boolean
  totalRecords: number
  /** 带有限 predictedDelta 的记录数。 */
  predictedRecords: number
  /** 同时带有限 predictedDelta / deltaMean 与有效 verdict 的记录数（Brier/MAE/bias 分母）。 */
  pairedRecords: number
  brier: number | null
  mae: number | null
  /** mean(deltaMean − predictedDelta)：正 = 实际高于预测。 */
  bias: number | null
  hitJudged: number
  hitRate: number | null
  buckets: CalibrationBucket[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function validVerdict(v: unknown): v is ImprovementVerdict {
  return v === 'improved' || v === 'regressed' || v === 'inconclusive'
}

function mean(xs: number[]): number | null {
  return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length
}

function brierOf(r: ImprovementRecord): number {
  const p = (r.predictedDelta as number) > 0 ? 1 : 0
  const y = r.verdict === 'improved' ? 1 : 0
  return (p - y) ** 2
}

function hitRateOf(list: ImprovementRecord[]): {
  judged: number
  hits: number
  rate: number | null
} {
  const judged = list.filter((r) => typeof r.predictionHit === 'boolean')
  const hits = judged.filter((r) => r.predictionHit === true).length
  return { judged: judged.length, hits, rate: judged.length > 0 ? hits / judged.length : null }
}

function bucketPredicate(label: string): (pred: number) => boolean {
  if (label === BUCKET_LABELS[0]) return (p) => p <= 0
  if (label === BUCKET_LABELS[1]) return (p) => p > 0 && p < PREDICTION_CALIBRATION_MID_THRESHOLD
  return (p) => p >= PREDICTION_CALIBRATION_MID_THRESHOLD
}

export function computePredictionCalibration(
  records: ImprovementRecord[],
): PredictionCalibrationReport {
  const deduped = dedupeLatestById(records)
  const predicted = deduped.filter((r) => finite(r.predictedDelta))
  const paired = predicted.filter((r) => finite(r.deltaMean) && validVerdict(r.verdict))

  const brier = mean(paired.map((r) => brierOf(r)))
  const mae = mean(paired.map((r) => Math.abs((r.predictedDelta as number) - r.deltaMean)))
  const bias = mean(paired.map((r) => r.deltaMean - (r.predictedDelta as number)))
  const hit = hitRateOf(predicted)

  const buckets: CalibrationBucket[] = BUCKET_LABELS.map((label) => {
    const pred = bucketPredicate(label)
    const inBucket = paired.filter((r) => pred(r.predictedDelta as number))
    const bucketHit = hitRateOf(inBucket)
    const improved = inBucket.filter((r) => r.verdict === 'improved').length
    return {
      label,
      n: inBucket.length,
      meanPredicted: mean(inBucket.map((r) => r.predictedDelta as number)),
      meanActual: mean(inBucket.map((r) => r.deltaMean)),
      improvedRate: inBucket.length > 0 ? improved / inBucket.length : null,
      brier: mean(inBucket.map((r) => brierOf(r))),
      hitRate: bucketHit.rate,
    }
  })

  const measured = predicted.length > 0
  return {
    measured,
    totalRecords: deduped.length,
    predictedRecords: predicted.length,
    pairedRecords: paired.length,
    brier,
    mae,
    bias,
    hitJudged: hit.judged,
    hitRate: hit.rate,
    buckets,
    ...(measured ? {} : { reason: '暂无带 predictedDelta 的测量记录（未测得 ≠ 0）' }),
  }
}

function num(x: number | null, digits: number): string {
  return x === null ? '未测得' : x.toFixed(digits)
}

function signed(x: number | null, digits: number): string {
  if (x === null) return '未测得'
  return `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`
}

export function renderPredictionCalibrationReport(report: PredictionCalibrationReport): string {
  const lines: string[] = ['', '### 预测校准（RSI-Anything，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: predictedDelta>0 视为阳性预测 p=1、verdict=improved 视为 y=1；Brier=mean((p−y)²)（越低越好，二值方向校准而非概率标定）；MAE=mean(|predictedDelta−deltaMean|)；bias=mean(deltaMean−predictedDelta)（正=实际高于预测）。可计记录 = predictedDelta 与 deltaMean 均为有限数且 verdict 有效；缺席记未测得、不补 0；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 记录 ${report.totalRecords} 条 · 带预测 ${report.predictedRecords} 条 · 可计 ${report.pairedRecords} 条 · Brier ${num(report.brier, 4)} · MAE ${num(report.mae, 2)} 分 · bias ${signed(report.bias, 2)} 分 · 预测命中 ${report.hitJudged > 0 ? `${Math.round((report.hitRate ?? 0) * 100)}%（n=${report.hitJudged}）` : '未测得'}`,
  )
  for (const b of report.buckets) {
    lines.push(
      `  - 预测 ${b.label}: n=${b.n} · 预测均值 ${num(b.meanPredicted, 1)} → 实际均值 ${num(b.meanActual, 1)} · improved ${b.improvedRate === null ? '未测得' : `${Math.round(b.improvedRate * 100)}%`} · Brier ${num(b.brier, 4)} · 命中 ${b.hitRate === null ? '未测得' : `${Math.round(b.hitRate * 100)}%`}`,
    )
  }
  return lines.join('\n')
}
