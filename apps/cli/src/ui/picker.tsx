import React, { useCallback } from 'react'
import { Box, Text, useInput } from 'ink'
import { useI18n } from '../i18n-context'
import { useKeyState } from './use-key-state'
import type { MiphamConfig, ProviderConfig } from '../shared/index.ts'

/** 环绕取模 —— 列表两端互为首尾。 */
const wrap = (i: number, len: number) => ((i % len) + len) % len

/** 只列启用中的模型（与 `providerList` 的 `upcoming` 过滤同一条口径）。 */
const activeModels = (p: ProviderConfig) => p.models.filter((m) => m.status === 'active')

type ModelInfo = ProviderConfig['models'][number]

/**
 * 超过这个数量才开搜索框。
 *
 * 阈值存在的理由：少量模型时逐行看比先打字再选更快，且搜索开启会吃掉 `h`/`l`
 * 两个单键导航；因此只在「列表长到需要筛选」时才接管可打印字符。
 */
export const MODEL_SEARCH_THRESHOLD = 25

/**
 * 按 id 或 name 做大小写无关的子串匹配。
 *
 * 渲染与判据（Enter/方向键）都走这一个函数 —— 判据若读渲染闭包里的列表，
 * 同一个 burst 里「输入 + Enter」确认的就是筛选前那一行。
 */
const filterModelList = (list: ModelInfo[], query: string): ModelInfo[] => {
  const q = query.trim().toLowerCase()
  if (!q) return list
  return list.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
}

interface PickerProps {
  config: MiphamConfig
  currentProvider: string
  currentModel: string
  onSelect: (providerId: string, modelId: string) => void
  onNeedsApiKey?: (providerId: string, modelId: string, providerName: string) => void
  onClose: () => void
}

type Panel = 'provider' | 'model'

export function ModelPicker({
  config,
  currentProvider,
  currentModel,
  onSelect,
  onNeedsApiKey,
  onClose,
}: PickerProps) {
  const { t } = useI18n()
  // Get active providers only
  const providers = config.providers.filter((p) => p.status !== 'upcoming')

  // State
  // 面板选择同样走 `useKeyState` —— 它与两个光标是**同一次按键里一起判读**的。
  // 反例是「Tab ↓ Enter」一次刷进来：Ink 把 Tab 之后那段也拆成两拍，于是 ↓ 与
  // Enter 都还在按**切换之前**那一拍算 —— ↓ 去动 provider 光标，Enter 走
  // `goToProvider`（provider 面板上那条路）⇒ 一次都没选中。
  const activePanel = useKeyState<Panel>('provider')
  // 光标走 `useKeyState`：一组按键可能在同一拍里到达（↓ 之后紧跟 Enter），判据必须
  // 读得到本次按键刚写下的那个索引，而不是上一张闭包里的。
  const providerIdx = useKeyState(() => {
    const idx = providers.findIndex((p) => p.id === currentProvider)
    return idx >= 0 ? idx : 0
  })
  // Seed the model cursor on the model the session is actually using, so Tab
  // into the model panel lands on it (it used to start at row 0).
  const modelIdx = useKeyState(() => {
    const provider = providers.find((p) => p.id === currentProvider)
    const models = provider ? activeModels(provider) : []
    const idx = models.findIndex((m) => m.id === currentModel)
    return idx >= 0 ? idx : 0
  })
  // 搜索词同样走 `useKeyState`：同一个 burst 里「输入 d、e、e、Enter」时，
  // Enter 那次回调读到的必须已经包含刚敲下的那几个字符。
  const modelQuery = useKeyState('')

  const selectedProvider = providers[providerIdx.value]
  const models = selectedProvider ? activeModels(selectedProvider) : []
  const searchEnabled = activePanel.value === 'model' && models.length > MODEL_SEARCH_THRESHOLD
  const visibleModels = filterModelList(models, modelQuery.value)

  // Reset model index when provider changes
  const goToProvider = useCallback(
    (idx: number) => {
      providerIdx.set(wrap(idx, providers.length))
      // 换 provider 后旧搜索词已无意义：留着会让新列表看起来少了模型，而搜索行
      // 在 provider 面板上又看不见。
      modelQuery.set('')
      // Land on the session's current model when this is its provider; any
      // other provider stays at row 0.
      const provider = providers[wrap(idx, providers.length)]
      const models = provider ? activeModels(provider) : []
      const current = models.findIndex((m) => m.id === currentModel)
      modelIdx.set(current >= 0 ? current : 0)
      activePanel.set('model') // auto-switch to model panel
    },
    [providers, providerIdx, modelIdx, modelQuery, currentModel],
  )

  /** 相对移动 —— 按 `read()` 叠加，同一拍里的两次 ↓ 就是两步。 */
  const stepModel = useCallback(
    (delta: number) => {
      if (!selectedProvider) return
      // 长度从 `read()` 重新算：同一 burst 里刚敲下的搜索词可能还没进渲染闭包。
      const len = filterModelList(activeModels(selectedProvider), modelQuery.read()).length
      if (len === 0) return
      modelIdx.set((prev) => wrap(prev + delta, len))
    },
    [selectedProvider, modelQuery, modelIdx],
  )

  const confirmSelection = useCallback(() => {
    // 按 `read()` 取当前光标，而不是渲染时那份闭包 —— 否则「↓ Enter」确认的是上一行。
    const provider = providers[providerIdx.read()]
    if (!provider) return
    const model = filterModelList(activeModels(provider), modelQuery.read())[modelIdx.read()]
    if (model) {
      // Check API key before confirming switch
      const apiKey = provider.apiKey
      if (!apiKey || apiKey.trim() === '' || /^\$\{[A-Z_]+\}$/.test(apiKey.trim())) {
        if (provider.id !== 'ollama' && onNeedsApiKey) {
          onNeedsApiKey(provider.id, model.id, provider.name)
          return
        }
      }
      onSelect(provider.id, model.id)
    }
  }, [providers, providerIdx, modelIdx, modelQuery, onSelect, onNeedsApiKey])

  useInput((input, key) => {
    const searching = activePanel.read() === 'model' && models.length > MODEL_SEARCH_THRESHOLD

    // Global keys
    if (key.escape) {
      // Esc 先清搜索词、再关面板 —— 有词时直接关会让「打字打错了想退一步」变成
      // 整个选择器消失。
      if (searching && modelQuery.read() !== '') {
        modelQuery.set('')
        modelIdx.set(0)
        return
      }
      onClose()
      return
    }

    if (key.return) {
      if (activePanel.read() === 'provider') {
        goToProvider(providerIdx.read()) // switches to model panel
      } else {
        confirmSelection()
      }
      return
    }

    // Up/Down navigation
    if (key.upArrow) {
      if (activePanel.read() === 'provider') {
        providerIdx.set((prev) => wrap(prev - 1, providers.length))
      } else {
        stepModel(-1)
      }
      return
    }

    if (key.downArrow) {
      if (activePanel.read() === 'provider') {
        providerIdx.set((prev) => wrap(prev + 1, providers.length))
      } else {
        stepModel(1)
      }
      return
    }

    // Tab or right arrow → switch to model panel
    if (key.tab || key.rightArrow) {
      activePanel.set('model')
      return
    }

    // Left arrow → switch to provider panel
    if (key.leftArrow) {
      modelQuery.set('')
      activePanel.set('provider')
      return
    }

    // 搜索输入只接管「既不是导航键、也不是控制键」的可打印字符。放在 `h`/`l`
    // 导航之前：搜索框开着时敲 h 是在筛选，不是在切面板。
    if (searching) {
      if (key.backspace || key.delete) {
        const q = modelQuery.read()
        if (q !== '') {
          modelQuery.set(q.slice(0, -1))
          modelIdx.set(0)
        }
        return
      }
      if (input !== '' && !key.ctrl && !key.meta) {
        // 粘贴/远端会把「文字 + Enter」作为一个 chunk 送到（Ink 对不以转义序列
        // 开头的 chunk 不拆分，`key.return` 也不会置位）。只把字符写进搜索词、
        // 丢掉尾部回车，等于「粘贴的确认永远不生效」。
        const confirm = input.includes('\r') || input.includes('\n')
        // chunk 里还可能夹着 DEL/BS（粘贴+退格+回车一次到达）。逐字符处理，
        // 否则那个 DEL 会被当成普通字符写进搜索词。
        let next = modelQuery.read()
        for (const ch of input) {
          if (ch === '\r' || ch === '\n') break
          if (ch === '\x7f' || ch === '\b') next = next.slice(0, -1)
          else next += ch
        }
        modelQuery.set(next)
        modelIdx.set(0)
        // `useKeyState.set` 同步更新镜像，所以紧接着的 `confirmSelection` 读到的
        // 已经是处理完这个 chunk 的那份搜索词。
        if (confirm) confirmSelection()
        return
      }
    }

    if (activePanel.read() === 'provider' && input === 'l') {
      activePanel.set('model')
      return
    }

    if (activePanel.read() === 'model' && input === 'h') {
      modelQuery.set('')
      activePanel.set('provider')
      return
    }
  })

  // Provider labels
  const providerColor = (p: ProviderConfig) => (p.id === currentProvider ? 'green' : 'white')

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" padding={1}>
      {/* Title */}
      <Box marginBottom={1}>
        <Text bold color="cyan">
          {t('ui.picker.title')}
        </Text>
        <Text dimColor> {t('ui.picker.nav_help')}</Text>
      </Box>

      {/* Two-column layout */}
      <Box flexDirection="row" gap={4}>
        {/* ── Provider Panel (一级) ── */}
        <Box
          flexDirection="column"
          width={28}
          borderStyle="single"
          borderColor={activePanel.value === 'provider' ? 'cyan' : 'gray'}
          padding={1}
        >
          <Text bold underline dimColor>
            {t('ui.picker.provider_label')} {activePanel.value === 'provider' ? '◀' : ''}
          </Text>
          {providers.map((p, i) => {
            const isCurrent = p.id === currentProvider
            const isSelected = i === providerIdx.value
            const isUpcoming = p.status === 'upcoming'
            return (
              <Box key={p.id}>
                <Text
                  color={isUpcoming ? 'gray' : isSelected ? 'cyan' : providerColor(p)}
                  bold={isSelected}
                >
                  {isSelected ? '▶ ' : '  '}
                  {isCurrent ? '✓' : ' '}
                  {p.name.padEnd(16)}
                </Text>
                <Text dimColor>
                  {isUpcoming ? t('ui.picker.coming_soon') : `${activeModels(p).length}m`}
                </Text>
              </Box>
            )
          })}
        </Box>

        {/* ── Model Panel (二级) ── */}
        <Box
          flexDirection="column"
          width={42}
          borderStyle="single"
          borderColor={activePanel.value === 'model' ? 'cyan' : 'gray'}
          padding={1}
        >
          <Text bold underline dimColor>
            {t('ui.picker.models_label')} {activePanel.value === 'model' ? '◀' : ''}
            {selectedProvider ? ` — ${selectedProvider.name}` : ''}
            {searchEnabled && modelQuery.value.trim() !== ''
              ? ` (${visibleModels.length}/${models.length})`
              : ''}
          </Text>
          {searchEnabled && (
            <Box>
              <Text dimColor>⌕ </Text>
              <Text>
                {modelQuery.value !== '' ? modelQuery.value : t('ui.picker.search_placeholder')}
              </Text>
            </Box>
          )}
          {models.length === 0 && <Text dimColor> {t('ui.picker.no_active_models')}</Text>}
          {models.length > 0 && visibleModels.length === 0 && (
            <Text dimColor> {t('ui.picker.search_no_match')}</Text>
          )}
          {visibleModels.map((m, i) => {
            const isCurrentModel = selectedProvider?.id === currentProvider && m.id === currentModel
            const isSelected = i === modelIdx.value
            return (
              <Box key={m.id} flexDirection="column">
                <Text
                  color={isCurrentModel ? 'green' : isSelected ? 'cyan' : 'white'}
                  bold={isSelected}
                >
                  {isSelected ? '▶ ' : '  '}
                  {isCurrentModel ? '✓' : ' '}
                  {m.name}
                </Text>
                <Text dimColor>
                  {'   '}
                  {m.id}
                  {m.vision ? ' · 🖼 vision' : ''}
                </Text>
              </Box>
            )
          })}
        </Box>
      </Box>

      {/* Footer hint */}
      <Box marginTop={1}>
        <Text dimColor>
          {activePanel.value === 'provider'
            ? t('ui.picker.select_provider_hint')
            : searchEnabled
              ? t('ui.picker.search_hint')
              : t('ui.picker.select_model_hint')}
        </Text>
      </Box>
    </Box>
  )
}
