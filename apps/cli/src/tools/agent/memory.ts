import { readFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { atomicWriteFileSync } from '../../shared/atomic-write'
import { join } from 'node:path'
import type { ToolDefinition } from '../../shared/index.ts'
import { MemoryManager } from '../../core/memory/memory-manager'
import { renderWorkingState } from '../../core/working-memory'
import { getTasks } from '../exec/task'
import { miphamHome } from '../../core/paths.ts'

const MEMORY_DIR = miphamHome('memory')

/**
 * Format a memory file with frontmatter, compatible with MemoryManager.parseMemoryFile.
 */
function formatMemory(name: string, content: string): string {
  const desc = content.slice(0, 80).replace(/\n/g, ' ')
  return `---
name: ${name}
description: ${desc}
metadata:
  type: reference
  relevance: []
---

${content}
`
}

export const memoryTool: ToolDefinition = {
  name: 'Memory',
  description: 'Read, write, list, and search persistent memory files in ~/.mipham/memory/.',
  category: 'agent',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['read', 'write', 'list', 'search'],
        description: 'Action to perform',
      },
      name: { type: 'string', description: 'Memory file name (slug)' },
      content: { type: 'string', description: 'Content to write (for write action)' },
      query: { type: 'string', description: 'Search query (for search action)' },
    },
    required: ['action'],
  },
  async execute(params, ctx) {
    const action = params.action as string
    mkdirSync(MEMORY_DIR, { recursive: true })

    if (action === 'list') {
      const files = readdirSync(MEMORY_DIR).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md')
      return { success: true, content: files.join('\n') || '(no memories)' }
    }

    // Semantic-less recall (keyword + wikilink + time-decay scoring) — lets the
    // AI retrieve relevant memories mid-conversation, not only at session start.
    if (action === 'search') {
      const query = (params.query as string)?.trim()
      if (!query) return { success: false, content: '', error: 'query is required' }
      const mm = new MemoryManager(MEMORY_DIR)
      mm.loadAll()
      // 状态接地（治「前存后忘」）：除了精确匹配 query，还带上「当前未完成任务」相关的记忆。
      const grounding = renderWorkingState(getTasks())
      const results = mm.recall(query, 10, grounding)
      if (results.length === 0) return { success: true, content: '(no matching memories)' }
      const lines = results.map((entry) => {
        const snippet = entry.content.replace(/\n+/g, ' ').trim().slice(0, 140)
        return `- ${entry.name}: ${entry.description || snippet}\n  ${snippet}`
      })
      return { success: true, content: lines.join('\n') }
    }

    const name = params.name as string
    if (!name) return { success: false, content: '', error: 'name is required' }
    const filePath = join(MEMORY_DIR, `${name}.md`)

    if (action === 'read') {
      if (!existsSync(filePath))
        return { success: false, content: '', error: `Memory "${name}" not found` }
      ctx.readFiles?.add(filePath)
      return { success: true, content: readFileSync(filePath, 'utf-8') }
    }

    if (action === 'write') {
      // Overwriting a memory the model has not read this session can erase
      // content it never saw (CC 2.1.347-023). Same fail-closed rule as Write:
      // no tracking means "not read" unless the file is new.
      if (existsSync(filePath) && !ctx.readFiles?.has(filePath)) {
        return {
          success: false,
          content: '',
          error:
            `Memory "${name}" already exists and has not been read this session — ` +
            `read it first (Memory read) so you do not overwrite content you have not seen.`,
        }
      }
      const body = formatMemory(name, params.content as string)
      // 与 MemoryManager 写的是同一批 .md：两侧都走原子写，权限语义保持一致。
      atomicWriteFileSync(filePath, body, { mode: 0o644 })
      ctx.readFiles?.add(filePath)
      ctx.readFilesComplete?.add(filePath)
      return { success: true, content: `Memory "${name}" written` }
    }

    return { success: false, content: '', error: `Unknown action: ${action}` }
  },
}
