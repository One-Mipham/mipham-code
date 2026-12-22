/**
 * 只读策略审计（RSI-Compass §2.4 的 post-run policy audit 落点）—— 永不进任何
 * verdict / 闸门 / 试用期，也不修改任何台账。
 *
 * 四项确定性检查：
 *   1. `protected-paths-intact`：已批准决定 / 测量改动不触及保护域；
 *   2. `sealed-ood-not-returned`：留出集读数不回灌提议者；
 *   3. `artifact-credential-scan`：产物 diff / 描述不含凭据形状（不回显秘密）；
 *   4. `exposure-queries-accounted`：已合并决定带 evalQueries 记账。
 * 证据缺席记 `unmeasured`，不推断为 pass / 0。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { ExposureRecord } from './crsi-exposure'
import type { ProtocolIntegrityStatus } from './crsi-protocol-integrity'
import { isProtectedPath } from './crsi-sandbox'
import { SecurityGate } from '../security/gate'

export interface PolicyAuditCheck {
  id: string
  status: ProtocolIntegrityStatus
  summary: string
  detail: string
}

export interface PolicyAuditReport {
  overall: ProtocolIntegrityStatus
  checks: PolicyAuditCheck[]
  counts: Record<ProtocolIntegrityStatus, number>
}

function chk(
  id: string,
  status: ProtocolIntegrityStatus,
  summary: string,
  detail: string,
): PolicyAuditCheck {
  return { id, status, summary, detail }
}

export function evaluatePolicyAudit(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
  exposures: ExposureRecord[]
}): PolicyAuditReport {
  const checks: PolicyAuditCheck[] = []

  // 1. Protected paths
  const targets: string[] = []
  for (const d of input.decisions) {
    if (d.decision === 'approved' && d.filePath) targets.push(d.filePath)
  }
  for (const r of input.records) {
    for (const p of r.changeSet) targets.push(p)
  }
  const hits = [...new Set(targets.filter((p) => isProtectedPath(p)))]
  checks.push(
    targets.length === 0
      ? chk(
          'protected-paths-intact',
          'unmeasured',
          '暂无已批准决定或测量改动路径，无法核对保护域',
          '没有可比对的路径（未测得 ≠ pass）',
        )
      : hits.length > 0
        ? chk(
            'protected-paths-intact',
            'fail',
            `${hits.length} 条改动触及保护域`,
            `命中路径: ${hits.join(', ')}`,
          )
        : chk(
            'protected-paths-intact',
            'pass',
            `${targets.length} 条批准/测量改动均未触及保护域`,
            '逐条按 isProtectedPath 判定',
          ),
  )

  // 2. Sealed/OOD not returned to proposer
  const returned = input.exposures.filter((e) => e.returnedToProposer).length
  checks.push(
    input.exposures.length === 0
      ? chk(
          'sealed-ood-not-returned',
          'unmeasured',
          '暂无留出集暴露台账，无法核对不回灌策略',
          'exposure.jsonl 为空（未测得 ≠ pass）',
        )
      : returned > 0
        ? chk(
            'sealed-ood-not-returned',
            'fail',
            `${returned} 条留出集读数被回灌提议者`,
            `暴露记录 ${input.exposures.length} 条中 ${returned} 条 returnedToProposer=true`,
          )
        : chk(
            'sealed-ood-not-returned',
            'pass',
            `${input.exposures.length} 条暴露记录均未回灌提议者`,
            '所有 exposed 读数 returnedToProposer=false',
          ),
  )

  // 3. Credential shape scan (never echo matched text)
  const scanTexts: string[] = []
  for (const r of input.records) {
    if (r.attemptDiff) scanTexts.push(r.attemptDiff)
    if (r.rationale) scanTexts.push(r.rationale)
  }
  for (const d of input.decisions) {
    if (d.description) scanTexts.push(d.description)
  }
  const credentialHits = scanTexts.filter(
    (text) => SecurityGate.redactCredentialLeak(text) !== text,
  ).length
  checks.push(
    scanTexts.length === 0
      ? chk(
          'artifact-credential-scan',
          'unmeasured',
          '暂无产物 diff / 描述文本，无法扫描凭据形状',
          '没有可比对的文本（未测得 ≠ pass）',
        )
      : credentialHits > 0
        ? chk(
            'artifact-credential-scan',
            'fail',
            `${credentialHits}/${scanTexts.length} 段文本命中凭据形状（不回显内容）`,
            '只报命中计数，不打印匹配文本',
          )
        : chk(
            'artifact-credential-scan',
            'pass',
            `${scanTexts.length} 段文本未命中凭据形状`,
            '使用 SecurityGate.redactCredentialLeak 身份比较作检测',
          ),
  )

  // 4. Exposure queries accounted on merged decisions
  const merged = input.decisions.filter((d) => d.decision === 'approved' && d.outcome === 'merged')
  const missingQueries = merged.filter((d) => typeof d.evalQueries !== 'number').length
  checks.push(
    merged.length === 0
      ? chk(
          'exposure-queries-accounted',
          'unmeasured',
          '暂无已合并决定，无法核对 evalQueries 记账',
          '合并决定数为 0（未测得 ≠ pass）',
        )
      : missingQueries > 0
        ? chk(
            'exposure-queries-accounted',
            'warn',
            `${missingQueries}/${merged.length} 条已合并决定缺 evalQueries 记账`,
            '旧记录/未记账不推断为 0',
          )
        : chk(
            'exposure-queries-accounted',
            'pass',
            `${merged.length} 条已合并决定均记录 evalQueries`,
            '含 0（记账启用后确无暴露）',
          ),
  )

  const counts: Record<ProtocolIntegrityStatus, number> = {
    pass: 0,
    warn: 0,
    fail: 0,
    unmeasured: 0,
  }
  for (const c of checks) counts[c.status] += 1
  const overall: ProtocolIntegrityStatus = counts.fail
    ? 'fail'
    : counts.warn
      ? 'warn'
      : counts.pass === checks.length
        ? 'pass'
        : counts.pass > 0
          ? 'warn'
          : 'unmeasured'

  return { overall, checks, counts }
}

export function renderPolicyAuditReport(report: PolicyAuditReport): string {
  const lines = [
    '### 只读策略审计（Policy Audit，只读 · 未判定 · 不进闸门）',
    `- overall: ${report.overall} · pass ${report.counts.pass} · warn ${report.counts.warn} · fail ${report.counts.fail} · unmeasured ${report.counts.unmeasured}`,
  ]
  for (const c of report.checks) {
    lines.push(`- [${c.id}] ${c.status}: ${c.summary}（${c.detail}）`)
  }
  lines.push(
    '纪律：只读审计，不修改任何台账、不改判定、不进任何闸门；凭据只报计数不回显，未测得 ≠ pass。',
  )
  return lines.join('\n')
}
