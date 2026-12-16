import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  appendCoreMemory,
  appendRelationshipMilestone,
  buildCompanionSystemPrompt,
  ensureWorkspaceCompanion,
  getSessionBinding,
  listPersonas,
  readArchive,
  readFullPersonaBundle,
  recallMemories,
  sanitizePersonaId,
  setSessionBinding,
  updatePersonaState,
} from './store.js'
import { archiveAndConsolidateSession } from './archiver.js'

export const name = 'dsh-persona-companion/preset'
export const inject = ['systemPrompt', 'tools', 'commands']

function resolveSessionCwd(session, fallbackCwd) {
  return (
    session?.cwd ||
    session?.header?.cwd ||
    fallbackCwd ||
    path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace')
  )
}

/**
 * Agent-scoped runtime mounted exclusively inside the `companion` Agent Preset.
 * - Replaces the default engineering system prompt (`complete: true`)
 * - Registers lightweight companion tools (status, 3-tier memory, archive recall)
 * - Hooks archival + memory consolidation before compaction via `/page` and session events
 */
export function apply(ctx) {
  let activeSession = null
  let activeCwd = null
  let activePersonaId = null

  function resolveActive(session) {
    if (session) activeSession = session
    const sess = session || activeSession
    const sessId = sess?.id
    const binding = sessId ? getSessionBinding(sessId) : null
    const cwd = binding?.cwd || resolveSessionCwd(sess, activeCwd)
    const ensured = ensureWorkspaceCompanion(cwd, binding?.personaId || activePersonaId)
    activeCwd = cwd
    activePersonaId = ensured.personaId
    if (sessId && (!binding || binding.personaId !== ensured.personaId || binding.cwd !== cwd || binding.mode !== 'companion')) {
      setSessionBinding(sessId, {
        cwd,
        personaId: ensured.personaId,
        mode: 'companion',
      })
    }
    return { session: sess, cwd, personaId: ensured.personaId }
  }

  // 1. Exclusive, dynamic, isolated system prompt (`complete: true`, no {{var}} crash risk)
  const prefixOrder =
    typeof ctx.systemPrompt?.getSectionOrder === 'function'
      ? ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')
      : 0

  ctx.systemPrompt.section({
    name: 'deployment:persona-prefix',
    order: prefixOrder,
    complete: true,
    interpolate: false,
    text: (assembleCtx) => {
      const { cwd, personaId } = resolveActive(assembleCtx?.session)
      return buildCompanionSystemPrompt(cwd, personaId)
    },
  })

  if (typeof ctx.systemPrompt?.suppressRuntimeContext === 'function') {
    ctx.systemPrompt.suppressRuntimeContext()
  }

  // 2. Register companion tools (pure duck-typed official ToolDefinition contract)
  ctx.tools.register({
    name: 'companion_update_status',
    description:
      '静默更新当前角色的实时状态（心情、情绪强度、起因、此刻在做的事、没说出口的小状态），同步显示在右侧角色面板中。不要在聊天正文里提及调用了本工具。',
    parameters: {
      type: 'object',
      properties: {
        mood: { type: 'string', description: '当前心情短语，例如：微别扭、开心、安静想念、有点吃醋' },
        intensity: { type: 'integer', description: '情绪强度 1 到 5', minimum: 1, maximum: 5 },
        reason: { type: 'string', description: '产生这个心情的具体原因' },
        activity: { type: 'string', description: '角色此刻正在做什么' },
        innerThought: { type: 'string', description: '一句没直接说出口的小心思（25字以内）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? 'ok') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const next = updatePersonaState(cwd, personaId, args || {})
      return `状态已更新：${next.mood}（${next.effectiveIntensity}/5）· ${next.activity}`
    },
  })

  ctx.tools.register({
    name: 'companion_save_memory',
    description:
      '将真正高价值的信息写入角色的三层记忆本：tier="core" 写入长期核心记忆(L1)；tier="episode" 写入情景日记(L2)；tier="relationship" 记录关系里程碑。请克制使用，不要记录无意义流水账。',
    parameters: {
      type: 'object',
      properties: {
        tier: {
          type: 'string',
          enum: ['core', 'episode', 'relationship'],
          description: '写入层级：core（长期核心事实）、episode（情景经历）、relationship（关系里程碑）',
        },
        summary: { type: 'string', description: '精炼、自然的一句话记忆内容' },
        salience: { type: 'integer', description: '情绪/重要权重 1~5（仅 episode 使用）', minimum: 1, maximum: 5 },
        emotion: { type: 'string', description: '当时角色的情绪标签（可选）' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '主题标签列表（如 ["约定", "偏好"]）',
        },
        pinned: { type: 'boolean', description: '是否刻骨铭心/永久钉选（仅极重要约定为 true）' },
        stage: { type: 'string', description: '关系阶段更新（仅 tier="relationship" 可选）' },
      },
      required: ['tier', 'summary'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? 'ok') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const tier = args?.tier || 'episode'
      const summary = String(args?.summary || '').trim()
      if (!summary) return '未写入：记忆内容为空。'
      if (tier === 'core') {
        appendCoreMemory(cwd, personaId, summary)
        return `已记入核心记忆（L1）：${summary}`
      }
      if (tier === 'relationship') {
        appendRelationshipMilestone(cwd, personaId, summary, { stage: args?.stage })
        return `已记入关系里程碑：${summary}`
      }
      const ep = addEpisode(cwd, personaId, {
        summary,
        salience: args?.salience ?? 3,
        emotion: args?.emotion ?? '',
        tags: args?.tags ?? [],
        pinned: Boolean(args?.pinned),
      })
      return `已记入情景日记（L2 · ${ep.id}）：${ep.summary}`
    },
  })

  ctx.tools.register({
    name: 'companion_recall_memory',
    description:
      '按关键词或主题检索角色的情景记忆（包含已淡化/沉底的旧记忆），命中后会像人一样强化记忆清晰度，并返回对应的 L3 原文归档文件名。聊到往事时请先用本工具回忆，绝不胡编。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词、日期或主题（留空则返回权重最高的近期记忆）' },
        limit: { type: 'integer', description: '最多返回条数（默认 6）', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const hits = recallMemories(cwd, personaId, args?.query || '', {
        limit: args?.limit ?? 6,
        reinforce: true,
      })
      if (!hits.length) return '记忆里暂时没搜到相关记录，可以坦白说想不起来了，不要胡编。'
      return hits
        .map((ep) => {
          const day = (ep.createdAt || '').slice(0, 10)
          const ref = ep.archiveRef ? ` | 原文归档: ${ep.archiveRef}` : ''
          return `- [${day}] (${ep.clarity}, 权重${ep.salience}/5, 回忆${ep.recallCount}次) ${ep.summary}${ep.emotion ? ` [${ep.emotion}]` : ''}${ref}`
        })
        .join('\n')
    },
  })

  ctx.tools.register({
    name: 'companion_read_archive',
    description: '读取指定 L3 原文归档文件（例如 page-001_2026-12-16.md），用于确认过去对话的原话细节。',
    parameters: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: '归档文件名，来自 companion_recall_memory 返回的 archiveRef' },
      },
      required: ['filename'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const content = readArchive(cwd, personaId, args?.filename)
      if (!content) return `未找到归档文件：${args?.filename || ''}`
      return content.length > 10000 ? `${content.slice(0, 10000)}\n\n…（归档较长，已截断前 10,000 字）` : content
    },
  })

  // 3. Agent-scoped `/page` slash command: Archive full turns -> Consolidate L1/L2 -> Compact surface
  ctx.commands.register({
    name: 'page',
    description: '归档翻页压缩：先把本页对话全文备份到工作区 archive/，结算记忆，再压缩瘦身当前会话',
    handler: async ({ agent, signal }) => {
      const { cwd, personaId } = resolveActive(agent?.session)
      const bundle = readFullPersonaBundle(cwd, personaId)
      const archiveResult = archiveAndConsolidateSession({
        workspaceCwd: cwd,
        personaId,
        personaName: bundle.persona.meta.name,
        session: agent?.session,
        reason: 'slash-page',
      })

      let compactNote = ''
      const compaction = ctx.get?.('compaction') || ctx.compaction
      if (compaction && typeof compaction.compactNow === 'function' && agent) {
        try {
          const res = await compaction.compactNow(agent, signal)
          compactNote = res ? '，已完成上下文压缩瘦身' : '（当前上下文还较轻，暂无需压缩）'
        } catch (err) {
          compactNote = `（上下文压缩跳过：${err?.message || String(err)}）`
        }
      }

      if (!archiveResult.archived) {
        return {
          kind: 'success',
          text: `没有新增需要归档的对话${compactNote}。`,
        }
      }
      return {
        kind: 'success',
        text: `已归档 ${archiveResult.turnsCount} 条消息至 .companion/personas/${personaId}/archive/${archiveResult.archiveFile}，写入 L2 情景日记${archiveResult.promotedCount ? `并晋升 ${archiveResult.promotedCount} 条核心记忆` : ''}${compactNote}。`,
      }
    },
  })

  // 4. Keep session binding refreshed on every step (waterfall event: MUST return next()!)
  if (typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', (payload, next) => {
      if (payload?.session) resolveActive(payload.session)
      return typeof next === 'function' ? next() : { kind: 'continue' }
    })
  }

  // Expose helper on agent scope for `/persona` switching
  ctx.commands.register({
    name: 'persona',
    description: '查看或切换当前陪伴会话的角色卡（用法：/persona 或 /persona <角色ID>）',
    input: { hint: '[角色ID | list]' },
    handler: ({ agent, rawInput }) => {
      const { cwd, personaId } = resolveActive(agent?.session)
      const arg = String(rawInput || '').trim()
      const all = listPersonas(cwd)
      if (!arg || arg === 'list') {
        const lines = all.map((p) => `${p.id === personaId ? '●' : '○'} ${p.id}（${p.name}）— ${p.tagline || '无简介'}`)
        return {
          kind: 'success',
          text: `当前陪伴角色：${personaId}\n工作区角色列表：\n${lines.join('\n')}\n切换用法：/persona <角色ID>（直接输入新 ID 会自动创建空白角色卡）`,
        }
      }
      const nextId = sanitizePersonaId(arg)
      ensureWorkspaceCompanion(cwd, nextId)
      activePersonaId = nextId
      if (agent?.session?.id) {
        setSessionBinding(agent.session.id, { cwd, personaId: nextId, mode: 'companion' })
      }
      const bundle = readFullPersonaBundle(cwd, nextId)
      return {
        kind: 'success',
        text: `已切换本会话角色为「${bundle.persona.meta.name}」（${nextId}），下一条消息立即生效，右侧角色面板已同步。`,
      }
    },
  })
}
