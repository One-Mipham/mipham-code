import type { ToolDefinition } from '../../shared/index.ts'
import { takeScreenshot } from './screenshot'
import { launchApp } from './app-launcher'
import { browserNavigate, browserSnapshot, browserClick } from './browser'

/** Cap on the base64 payload handed to the model / session log (~3.75 MB raw). */
const MAX_SCREENSHOT_BASE64 = 5_000_000

export const computerUseTool: ToolDefinition = {
  name: 'ComputerUse',
  description:
    'Take screenshots, launch apps, or control a browser. Always requires user approval.',
  category: 'system',
  permission: 'ask', // ALWAYS ask — security requirement
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['screenshot', 'launch', 'browser_navigate', 'browser_snapshot', 'browser_click'],
        description: 'The computer-use action to perform',
      },
      target: {
        type: 'string',
        description: 'App name (launch), URL (browser_navigate), or element UID (browser_click)',
      },
      text: {
        type: 'string',
        description: 'Text to type (reserved for future browser_type action)',
      },
    },
    required: ['action'],
  },
  async execute(params, _ctx) {
    const action = params.action as string
    const target = (params.target as string) || ''

    switch (action) {
      case 'screenshot': {
        const result = await takeScreenshot()
        if (!result.success) {
          return { success: false, content: '', error: result.error }
        }
        const dataUrl = result.data!
        // The picture travels as an image block, not as text: a data URL in
        // `content` reaches the model as base64 tokens — the model cannot see it.
        const match = /^data:(image\/[A-Za-z0-9.+-]+);base64,([\s\S]+)$/.exec(dataUrl)
        if (!match) {
          return {
            success: false,
            content: '',
            error: 'Screenshot returned an unexpected payload (not a base64 image data URL).',
          }
        }
        const base64 = match[2]!.replace(/\s+/g, '')
        if (base64.length > MAX_SCREENSHOT_BASE64) {
          return {
            success: false,
            content: '',
            error: `Screenshot is too large (${Math.round(base64.length / 1_000_000)} MB base64; limit ${MAX_SCREENSHOT_BASE64 / 1_000_000} MB).`,
          }
        }
        const sizeKB = Math.max(1, Math.round((base64.length * 0.75) / 1024)) // base64 → bytes estimate
        return {
          success: true,
          content: `Screenshot captured (${sizeKB} KB).`,
          images: [{ mediaType: match[1]!.toLowerCase(), data: base64 }],
        }
      }
      case 'launch': {
        const result = launchApp(target)
        return result.success
          ? { success: true, content: result.message }
          : { success: false, content: '', error: result.message }
      }
      case 'browser_navigate': {
        try {
          const url = await browserNavigate(target)
          return { success: true, content: url }
        } catch (err) {
          return {
            success: false,
            content: '',
            error: `Browser navigation failed: ${String(err)}`,
          }
        }
      }
      case 'browser_snapshot': {
        try {
          const snapshot = await browserSnapshot()
          return { success: true, content: snapshot }
        } catch (err) {
          return {
            success: false,
            content: '',
            error: `Browser snapshot failed: ${String(err)}`,
          }
        }
      }
      case 'browser_click': {
        try {
          const result = await browserClick(target)
          return { success: true, content: result }
        } catch (err) {
          return {
            success: false,
            content: '',
            error: `Browser click failed: ${String(err)}`,
          }
        }
      }
      default:
        return { success: false, content: '', error: `Unknown action: ${action}` }
    }
  },
}
