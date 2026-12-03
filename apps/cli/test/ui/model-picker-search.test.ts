/**
 * `/model` 选择器的搜索框（334-001）。
 *
 * 规则只在**长列表**上成立：超过 `MODEL_SEARCH_THRESHOLD` 个模型才开搜索。
 * 少量模型时逐行看更快，而且搜索会吃掉 `h`/`l` 两个单键导航 —— 阈值不是
 * 装饰，它决定这些按键归谁。
 *
 * 判据落在 `onSelect` 收到的实参上：筛选只是**看得见**的那一半，另一半是
 * 「输入之后按 Enter，确认的到底是哪一行」。同一个 burst 里「输入 + Enter」
 * 曾经会确认筛选前那一行 —— 因为判据读了渲染闭包里的列表。
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render } from 'ink-testing-library'
import { ModelPicker, MODEL_SEARCH_THRESHOLD } from '../../src/ui/picker'
import { I18nProvider } from '../../src/i18n-context'
import { createT } from '../../src/i18n-core/t'
import enUS from '../../src/i18n-core/locales/en-US.json'
import { DEFAULT_CONFIG } from '../../src/config/defaults'
import type { MiphamConfig, ModelInfo, ProviderConfig } from '../../src/shared/types'
import type { TranslationMap } from '../../src/i18n-core/types'

const ENTER = '\r'
const ESC = '\x1b'
const BACKSPACE = '\x7f'

const settle = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function mkModels(count: number): ModelInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `model-${String(i).padStart(2, '0')}`,
    // 第 6 个换一个大写名字：用来证明匹配是大小写无关的，且 name 也参与匹配。
    name: i === 5 ? 'Alpha Model' : `Model ${i}`,
    providerId: 'testprov',
    contextWindow: 128_000,
    maxOutput: 8_192,
    vision: false,
    status: 'active' as const,
  }))
}

function mkConfig(modelCount: number): MiphamConfig {
  const provider: ProviderConfig = {
    id: 'testprov',
    name: 'TestProv',
    protocol: 'openai-compatible',
    apiKey: 'sk-test',
    models: mkModels(modelCount),
    status: 'active',
  }
  return { ...DEFAULT_CONFIG, providers: [provider] }
}

function renderPicker(modelCount: number) {
  const onSelect = vi.fn()
  const onClose = vi.fn()
  const bundle = enUS as unknown as TranslationMap
  const utils = render(
    React.createElement(I18nProvider, {
      locale: 'en-US' as const,
      t: createT(bundle, bundle),
      children: React.createElement(ModelPicker, {
        config: mkConfig(modelCount),
        currentProvider: 'testprov',
        currentModel: 'model-00',
        onSelect,
        onClose,
      }),
    }),
  )
  return { onSelect, onClose, ...utils }
}

describe(`/model 搜索框（阈值 ${MODEL_SEARCH_THRESHOLD}）`, () => {
  it('恰好阈值个模型：不开搜索，敲字符不筛选', async () => {
    const { onSelect, stdin, lastFrame } = renderPicker(MODEL_SEARCH_THRESHOLD)

    expect(lastFrame()).not.toContain('Type to filter')

    stdin.write(ENTER) // provider → model 面板
    await settle()
    stdin.write('zzz') // 搜索未开启：这些字符不进搜索词
    await settle()
    stdin.write(ENTER)
    await settle()

    // 光标仍在第 0 行，确认的就是它。
    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-00')
  })

  it('超过阈值：进入模型面板后出现搜索框', async () => {
    const { lastFrame, stdin } = renderPicker(MODEL_SEARCH_THRESHOLD + 5)

    stdin.write(ENTER) // provider → model 面板
    await settle()

    expect(lastFrame()).toContain('Type to filter')
  })

  it('同一 burst「输入 + Enter」确认的是筛选后的那一行，不是筛选前第 0 行', async () => {
    const { onSelect, stdin } = renderPicker(30)

    stdin.write(ENTER) // provider → model 面板
    await settle()
    stdin.write('29' + ENTER) // 一次写入：搜索词与确认一起到达
    await settle()

    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-29')
  })

  it('匹配 name 且大小写无关', async () => {
    const { onSelect, stdin } = renderPicker(30)

    stdin.write(ENTER)
    await settle()
    stdin.write('ALPHA')
    await settle()
    stdin.write(ENTER)
    await settle()

    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-05')
  })

  it('退格删掉最后一个字符后重新筛选（同一 burst 内）', async () => {
    const { onSelect, stdin } = renderPicker(30)

    stdin.write(ENTER)
    await settle()
    // '29' → 只剩 model-29；退格后 '2' → 首个匹配是 model-02。
    stdin.write('29' + BACKSPACE + ENTER)
    await settle()

    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-02')
  })

  it('Esc 先清搜索词、不关面板；再 Enter 确认清空后的第 0 行', async () => {
    const { onSelect, onClose, stdin } = renderPicker(30)

    stdin.write(ENTER)
    await settle()
    stdin.write('29')
    await settle()
    stdin.write(ESC)
    await settle()

    expect(onClose).not.toHaveBeenCalled()

    stdin.write(ENTER)
    await settle()

    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-00')
  })

  it('无匹配时明说，且 Enter 不选出任何模型', async () => {
    const { onSelect, stdin, lastFrame } = renderPicker(30)

    stdin.write(ENTER)
    await settle()
    stdin.write('no-such-model')
    await settle()

    expect(lastFrame()).toContain('no matching models')

    stdin.write(ENTER)
    await settle()

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('负对照：没有搜索词时 Enter 确认第 0 行', async () => {
    const { onSelect, stdin } = renderPicker(30)

    stdin.write(ENTER)
    await settle()
    stdin.write(ENTER)
    await settle()

    expect(onSelect).toHaveBeenCalledWith('testprov', 'model-00')
  })
})
