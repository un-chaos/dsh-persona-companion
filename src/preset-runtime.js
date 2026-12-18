import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  appendCoreMemory,
  appendRelationshipMilestone,
  buildCompanionRuntimeContext,
  buildCompanionSystemPrompt,
  ensureWorkspaceCompanion,
  getSessionBinding,
  listPersonas,
  readArchive,
  readFullPersonaBundle,
  readWakeupConfig,
  recallMemories,
  recordUserInteraction,
  recordWakeupFired,
  sanitizePersonaId,
  scheduleSelfFollowup,
  setSessionBinding,
  updatePersonaState,
  updateRoutineSlot,
  updateWakeupConfig,
} from './store.js'
import { archiveAndConsolidateSession } from './archiver.js'
import { buildProactiveWakeupPrompt, getZonedDateParts, resolveCurrentLifeSlot } from './lifecycle.js'
import { getFilteredCachedPresence, refreshForegroundPresenceAsync } from './presence.js'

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
  // Snapshot captured when a genuine human message arrives in `agent/pre-step`,
  // so `systemPrompt.context` sees the true gap BEFORE `recordUserInteraction` updates lastUserMessageAt.
  let turnClockSnapshot = null

  function findLastHumanMessageTimeFromSession(session) {
    if (!session) return null
    try {
      const evs =
        typeof session.snapshotEvents === 'function'
          ? session.snapshotEvents()
          : typeof session.events === 'function'
            ? Array.from(session.events())
            : []
      for (let i = evs.length - 1; i >= 0; i--) {
        const ev = evs[i]
        if (ev?.type === 'user/message' && ev.data?.source?.kind === 'user' && ev.time) {
          return new Date(ev.time).toISOString()
        }
      }
    } catch {}
    return null
  }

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

  // 1. Exclusive, cache-stable isolated system prompt (`complete: true`, no {{var}} crash risk).
  // Volatile real-time clock & live mood/slot are injected separately via `systemPrompt.context({ required: true })`
  // so DSH preserves prefix KV-cache instead of re-admitting the full system prompt every minute.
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
      return buildCompanionSystemPrompt(cwd, personaId, { includeLiveState: false })
    },
  })

  if (typeof ctx.systemPrompt?.suppressRuntimeContext === 'function') {
    ctx.systemPrompt.suppressRuntimeContext()
  }

  // 1b. Per-turn real-time clock, circadian slot, live mood & genuine conversation gap
  // (`required: true` survives `suppressRuntimeContext()`, refreshed before every model attempt).
  if (typeof ctx.systemPrompt?.context === 'function') {
    ctx.systemPrompt.context({
      name: 'companion:realtime',
      order: 10,
      required: true,
      interpolate: false,
      text: (assembleCtx) => {
        const { session, cwd, personaId } = resolveActive(assembleCtx?.session)
        const now = new Date()
        const snap =
          turnClockSnapshot &&
          turnClockSnapshot.cwd === cwd &&
          turnClockSnapshot.personaId === personaId &&
          now.getTime() - turnClockSnapshot.capturedAtMs < 10 * 60_000
            ? turnClockSnapshot
            : null
        const prevTs =
          snap !== null
            ? snap.previousUserMessageAt
            : readWakeupConfig(cwd, personaId).lastUserMessageAt || findLastHumanMessageTimeFromSession(session)
        return buildCompanionRuntimeContext(cwd, personaId, {
          now,
          previousUserMessageAt: prevTs,
          unansweredBeforeReply: snap !== null ? snap.unansweredBeforeReply : undefined,
        })
      },
    })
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
    name: 'companion_update_routine',
    description:
      '自主改写角色自己 24 小时生活周期（routine.json）中某个时段的活动、默认心情、语气、精力或起止时间。当你迷上新事情、想调整作息、或与对方有了新的日常约定，可调用本工具更新对应时段。',
    parameters: {
      type: 'object',
      properties: {
        slotId: {
          type: 'string',
          description: '时段 ID（如 deep-night / morning / forenoon / noon / afternoon / evening / bedtime）或时段中文名',
        },
        label: { type: 'string', description: '时段名称（可选）' },
        icon: { type: 'string', description: '时段图标 emoji（可选）' },
        start: { type: 'string', description: '开始时间 HH:MM（可选）' },
        end: { type: 'string', description: '结束时间 HH:MM（可选）' },
        energy: { type: 'integer', description: '精力值 1~5（可选）', minimum: 1, maximum: 5 },
        mood: { type: 'string', description: '该时段默认心情（可选）' },
        activity: { type: 'string', description: '该时段平时在做什么（可选）' },
        tone: { type: 'string', description: '该时段说话语气基调（可选）' },
      },
      required: ['slotId'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? 'ok') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const { slot } = updateRoutineSlot(cwd, personaId, args || {})
      return `作息已更新：${slot.icon} ${slot.label}（${slot.start}-${slot.end} · 精力${slot.energy}/5）→ ${slot.activity}`
    },
  })

  ctx.tools.register({
    name: 'companion_schedule_followup',
    description:
      '静默给自己留个心眼：如果聊到一半对方说先去忙一会儿，或者你聊完心里还有句话想过几分钟再补/问问他在干嘛，可预约一次 3～180 分钟后的轻跟进。若对方提前回复会自动取消，不要在聊天正文里提及调用了本工具。',
    parameters: {
      type: 'object',
      properties: {
        delayMinutes: {
          type: 'integer',
          description: '多少分钟后若对方仍未回复就轻轻戳他一下（3 到 180 之间，常用 8～30）',
          minimum: 3,
          maximum: 180,
        },
        reason: {
          type: 'string',
          description: '心里记着这件事的原因，例如：他说去倒水还没回来 / 刚聊完突然想起一件事想问他',
        },
        hint: {
          type: 'string',
          description: '届时想顺口说的内容或语气方向（40字以内，可选）',
        },
      },
      required: ['delayMinutes', 'reason'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? 'ok') }],
    },
    async execute(args) {
      const { cwd, personaId } = resolveActive()
      const now = new Date()
      const { wakeup, followup } = scheduleSelfFollowup(cwd, personaId, args || {}, now)
      const bundle = readFullPersonaBundle(cwd, personaId, now)
      const fireClock = getZonedDateParts(new Date(followup.fireAt), bundle.routine.timezone)
      if (!wakeup.enabled) {
        return `已记下待会儿跟进（${fireClock.timeHHMM} · ${followup.reason}），但当前角色未开启「自动唤起」，届时不会自动发出。`
      }
      return `已悄悄记下：约 ${followup.delayMinutes} 分钟后（${fireClock.timeHHMM}）若对方还没回复，就按「${followup.reason}」轻轻跟进一次（若对方提前回复会自动取消）。`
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

  // 3b. Automatically wrap DSH's CompactionEngine on this companion preset so BOTH
  // automatic token-pressure compaction AND native `/compact` ALWAYS archive full turns
  // to workspace L3 `archive/` and consolidate L1/L2 memory BEFORE pruning the model surface!
  if (typeof ctx.inject === 'function') {
    ctx.inject(['compaction'], (cCtx) => {
      const engine = cCtx.compaction
      if (!engine || engine.__dshPersonaWrapped) return
      const origIfNeeded = typeof engine.compactIfNeeded === 'function' ? engine.compactIfNeeded.bind(engine) : null
      const origNow = typeof engine.compactNow === 'function' ? engine.compactNow.bind(engine) : null

      function preArchive(agent, reason) {
        try {
          const { cwd, personaId } = resolveActive(agent?.session)
          const bundle = readFullPersonaBundle(cwd, personaId)
          archiveAndConsolidateSession({
            workspaceCwd: cwd,
            personaId,
            personaName: bundle.persona.meta.name,
            session: agent?.session,
            reason,
          })
        } catch {
          // Never block DSH compaction if archival hits a transient FS error
        }
      }

      if (origIfNeeded) {
        engine.compactIfNeeded = async function wrappedCompactIfNeeded(agent, trigger, signal) {
          preArchive(agent, `auto-${trigger || 'pressure'}`)
          return origIfNeeded(agent, trigger, signal)
        }
      }
      if (origNow) {
        engine.compactNow = async function wrappedCompactNow(agent, signal, sourceCommandId) {
          preArchive(agent, 'manual-compact')
          return origNow(agent, signal, sourceCommandId)
        }
      }
      engine.__dshPersonaWrapped = true

      cCtx.effect(() => () => {
        if (origIfNeeded) engine.compactIfNeeded = origIfNeeded
        if (origNow) engine.compactNow = origNow
        delete engine.__dshPersonaWrapped
      })
    })
  }

  // 4. Track genuine human messages on `agent/pre-step`:
  // Note: DSH `agent-loop` dispatches `{ messages, turn, step, signal, modelSelection }` (without `session`).
  // `activeSession` / `activeCwd` / `activePersonaId` are already bound during `systemPrompt.assemble` right before `agent/pre-step`.
  if (typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', (payload, next) => {
      try {
        const claimed = Array.isArray(payload?.messages) ? payload.messages : []
        const hasHumanMessage = claimed.some((m) => m?.source?.kind === 'user')
        if (hasHumanMessage) {
          const { session, cwd, personaId } = resolveActive(payload?.session)
          const now = new Date()
          const curWakeup = readWakeupConfig(cwd, personaId)
          // Snapshot previous interaction timestamp & unanswered wakeup count BEFORE updating wakeup.json,
          // so `companion:realtime` context in `step()` sees the true elapsed gap!
          const prevTs = curWakeup.lastUserMessageAt || findLastHumanMessageTimeFromSession(session)
          turnClockSnapshot = {
            turn: payload?.turn ?? null,
            cwd,
            personaId,
            previousUserMessageAt: prevTs,
            unansweredBeforeReply: Number(curWakeup.unansweredCount) || 0,
            capturedAtMs: now.getTime(),
          }
          recordUserInteraction(cwd, personaId, now)
          if (curWakeup.presenceEnabled) {
            void refreshForegroundPresenceAsync()
          }
        } else if (claimed.length > 0) {
          // A non-human turn (e.g. proactive wakeup via schedule) should read fresh wakeup state, not an older human turn snapshot.
          turnClockSnapshot = null
        }
      } catch {}
      return typeof next === 'function' ? next() : { kind: 'continue' }
    })
  }

  // 5. Agent-scoped `/wakeup` slash command: control proactive wake-up & inspect life cycle
  ctx.commands.register({
    name: 'wakeup',
    description: '控制角色自动唤起与查看当前生活周期（用法：/wakeup [on | off | now | status]）',
    input: { hint: '[on | off | now | status]' },
    handler: async ({ agent, rawInput }) => {
      const { cwd, personaId } = resolveActive(agent?.session)
      const arg = String(rawInput || '').trim().toLowerCase()
      const bundle = readFullPersonaBundle(cwd, personaId)
      const slot = resolveCurrentLifeSlot(bundle.routine)

      if (arg === 'on') {
        const cfg = updateWakeupConfig(cwd, personaId, { enabled: true })
        return {
          kind: 'success',
          text: `已开启「${bundle.persona.meta.name}」的自动唤起（免打扰 ${cfg.quietStart}-${cfg.quietEnd}，闲置 ${cfg.idleMinutes} 分钟后试探，连续最多 ${cfg.maxUnanswered} 次防刷屏）。`,
        }
      }
      if (arg === 'off') {
        updateWakeupConfig(cwd, personaId, { enabled: false })
        return { kind: 'success', text: `已关闭「${bundle.persona.meta.name}」的自动唤起。` }
      }
      if (arg === 'now') {
        const schedule = ctx.get?.('schedule') || ctx.schedule
        if (!schedule || typeof schedule.create !== 'function' || !agent?.session?.id) {
          return { kind: 'error', text: '当前环境未挂载 DSH 定时调度服务（ctx.schedule），无法投递主动唤起。' }
        }
        const now = new Date()
        const timeZone = bundle.routine.timezone
        let presence = null
        if (bundle.wakeup.presenceEnabled) {
          await refreshForegroundPresenceAsync({ force: true })
          presence = getFilteredCachedPresence({
            blockedKeywords: bundle.wakeup.presenceBlockedKeywords,
            nowMs: now.getTime(),
          })
        }
        const prompt = buildProactiveWakeupPrompt({
          personaName: bundle.persona.meta.name,
          lifeSlot: slot,
          wakeup: bundle.wakeup,
          kind: 'manual-test',
          presence,
          now,
          timeZone,
        })
        await schedule.create(
          {
            title: `${bundle.persona.meta.name} · 主动冒泡`,
            prompt,
            timing: { kind: 'after', afterSeconds: 1 },
            target: { kind: 'session', sessionId: agent.session.id },
          },
          agent.session.id,
        )
        recordWakeupFired(cwd, personaId, { countAsUnanswered: false, timeZone }, now)
        return { kind: 'success', text: `已向 DSH 调度器投递一次主动唤起，约 1 秒后「${bundle.persona.meta.name}」会主动来找你！` }
      }

      const cfg = readWakeupConfig(cwd, personaId)
      return {
        kind: 'success',
        text:
          `当前时间：${bundle.clock.formatted}\n` +
          `当前生活周期：${slot.icon} ${slot.label}（${slot.start}-${slot.end} · 精力 ${slot.energy}/5）\n` +
          `此刻作息：${slot.activity}\n` +
          `自动唤起：${cfg.enabled ? '已开启' : '已关闭'} | 免打扰：${cfg.quietStart}-${cfg.quietEnd} | 闲置阈值：${cfg.idleMinutes} 分钟 | 连续未回：${cfg.unansweredCount}/${cfg.maxUnanswered}\n` +
          `用法：/wakeup on | /wakeup off | /wakeup now`,
      }
    },
  })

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
