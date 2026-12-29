/**
 * Resolve per-task auxiliary model targets (`config.auxiliaryModels`).
 *
 * Config arrives from YAML, so every field is checked here instead of trusting
 * the declared type at runtime. Malformed entries are ignored (the caller falls
 * back to its existing default); a blank model id is not a model.
 */

import type { AuxiliaryModelRef, AuxiliaryModelsConfig } from '../shared/types'

export type AuxiliaryTask = keyof AuxiliaryModelsConfig

export function resolveAuxiliaryModel(
  config: AuxiliaryModelsConfig | undefined,
  task: AuxiliaryTask,
): AuxiliaryModelRef | undefined {
  const raw = config?.[task]
  if (!raw || typeof raw !== 'object') return undefined
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!model) return undefined
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  return provider ? { provider, model } : { model }
}
