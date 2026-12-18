import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  appendCoreMemory,
  appendRelationshipMilestone,
  buildCompanionRuntimeContext,
  buildCompanionSystemPrompt,
  computeEffectiveState,
  computeEpisodeClarity,
  deleteEpisode,
  ensureWorkspaceCompanion,
  listPersonas,
  readArchive,
  readFullPersonaBundle,
  readWakeupConfig,
  recallMemories,
  recordUserInteraction,
  recordWakeupFired,
  saveRoutine,
  scheduleSelfFollowup,
  setSessionBinding,
  updateEpisode,
  updatePersonaState,
  updateRoutineSlot,
  updateWakeupConfig,
} from '../src/store.js'
import { archiveAndConsolidateSession } from '../src/archiver.js'
import {
  DEFAULT_ROUTINE,
  blendStateWithLifeCycle,
  buildProactiveWakeupPrompt,
  describeTimeGap,
  evaluateWakeupEligibility,
  getZonedDateParts,
  isInQuietHours,
  resolveCurrentLifeSlot,
} from '../src/lifecycle.js'
import {
  __setMockPresenceSampleForTest,
  getFilteredCachedPresence,
  sanitizeForegroundActivity,
} from '../src/presence.js'
import { apply as applyPresetRuntime } from '../src/preset-runtime.js'

function makeTempWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persona-test-'))
}

test('initializes workspace with default Linxi persona and isolates multiple personas', () => {
  const ws = makeTempWorkspace()
  try {
    const init = ensureWorkspaceCompanion(ws)
    assert.equal(init.personaId, 'linxi')

    const bundle = readFullPersonaBundle(ws, 'linxi')
    assert.equal(bundle.persona.meta.name, '林汐')
    assert.ok(bundle.persona.meta.tags.includes('小傲娇'))
    assert.ok(bundle.persona.meta.tags.includes('微病娇'))

    // Create second persona and verify strict memory isolation
    ensureWorkspaceCompanion(ws, 'xiaoyu')
    addEpisode(ws, 'linxi', { summary: '林汐专属秘密约定', salience: 4, tags: ['约定'] })
    addEpisode(ws, 'xiaoyu', { summary: '小羽的普通聊天', salience: 2, tags: ['日常'] })

    const linxiHits = recallMemories(ws, 'linxi', '小羽')
    assert.equal(linxiHits.length, 0)
    const xiaoyuHits = recallMemories(ws, 'xiaoyu', '林汐专属')
    assert.equal(xiaoyuHits.length, 0)
    assert.equal(listPersonas(ws).length, 2)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('human-like memory fading, recall reinforcement, pinning, and CRUD', () => {
  const ws = makeTempWorkspace()
  try {
    const now = Date.parse('2026-12-16T12:00:00Z')
    const oldDate = '2026-10-01T12:00:00Z'

    // Low salience old memory becomes dormant
    assert.equal(
      computeEpisodeClarity({ createdAt: oldDate, salience: 1, recallCount: 0, pinned: false }, now),
      'dormant',
    )
    // Pinned memory never fades
    assert.equal(
      computeEpisodeClarity({ createdAt: oldDate, salience: 1, recallCount: 0, pinned: true }, now),
      'pinned',
    )
    // High recall count keeps memory vivid much longer
    assert.equal(
      computeEpisodeClarity({ createdAt: '2026-12-01T12:00:00Z', salience: 4, recallCount: 5, pinned: false }, now),
      'vivid',
    )

    const ep = addEpisode(ws, 'linxi', { summary: '答应周末一起看电影', salience: 4, emotion: '偷偷开心', tags: ['约定'] })
    const hits = recallMemories(ws, 'linxi', '电影', { reinforce: true })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].recallCount, 1)

    const pinned = updateEpisode(ws, 'linxi', ep.id, { pinned: true })
    assert.equal(pinned.clarity, 'pinned')

    assert.equal(deleteEpisode(ws, 'linxi', ep.id), true)
    assert.equal(recallMemories(ws, 'linxi', '电影').length, 0)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('dual-track emotion time decay, relationship milestone, and system prompt assembly', () => {
  const ws = makeTempWorkspace()
  try {
    const twoDaysAgo = new Date(Date.now() - 50 * 3600 * 1000).toISOString()
    const decayed = computeEffectiveState({ mood: '有点吃醋', intensity: 4, updatedAt: twoDaysAgo })
    assert.ok(decayed.effectiveIntensity < 4)
    assert.match(decayed.temporalNote, /超过 2 天/)

    updatePersonaState(ws, 'linxi', {
      mood: '嘴硬的开心',
      intensity: 3,
      activity: '托腮看屏幕',
      innerThought: '……才没有一直在等你。',
    })
    appendCoreMemory(ws, 'linxi', '对方喜欢半夜写代码')
    appendRelationshipMilestone(ws, 'linxi', '今天一起搭好了专属小本本。')

    const prompt = buildCompanionSystemPrompt(ws, 'linxi')
    assert.match(prompt, /林汐/)
    assert.match(prompt, /嘴硬的开心/)
    assert.match(prompt, /对方喜欢半夜写代码/)
    assert.match(prompt, /今天一起搭好了专属小本本/)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('incremental archival exports verbatim L3 Markdown, skips internal messages, and promotes memories', () => {
  const ws = makeTempWorkspace()
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    // Pre-seed a high-salience heavily recalled L2 episode to verify promotion to L1
    addEpisode(ws, 'linxi', { summary: '他讨厌吃香菜', salience: 5, recallCount: 4, pinned: false })

    const fakeSession = {
      id: 'session-test-001',
      events() {
        return [
          { seq: 1, type: 'user/message', time: 1797400000000, data: { source: { kind: 'time-context' }, content: 'internal clock' } },
          { seq: 2, type: 'user/message', time: 1797400001000, data: { source: { kind: 'user' }, content: '汐汐，我回来了' } },
          { seq: 3, type: 'assistant/message', time: 1797400002000, data: { content: [{ type: 'text', text: '……回来就回来，干嘛特意报备。' }] } },
        ]
      },
    }

    const r1 = archiveAndConsolidateSession({
      workspaceCwd: ws,
      personaId: 'linxi',
      personaName: '林汐',
      session: fakeSession,
    })
    assert.equal(r1.archived, true)
    assert.equal(r1.turnsCount, 2)
    assert.ok(r1.archiveFile.startsWith('page-001_'))
    assert.ok(r1.promotedCount >= 1)

    const archivedMd = readArchive(ws, 'linxi', r1.archiveFile)
    assert.match(archivedMd, /汐汐，我回来了/)
    assert.match(archivedMd, /回来就回来/)
    assert.doesNotMatch(archivedMd, /internal clock/)

    // Second call with no new turns is a clean no-op
    const r2 = archiveAndConsolidateSession({
      workspaceCwd: ws,
      personaId: 'linxi',
      personaName: '林汐',
      session: fakeSession,
    })
    assert.equal(r2.archived, false)
    assert.equal(r2.reason, 'no-new-turns')

    // Promoted memory now appears in L1 core.md
    const bundle = readFullPersonaBundle(ws, 'linxi')
    assert.match(bundle.coreMemory, /他讨厌吃香菜/)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('circadian Life Cycle slots, state blending, and system prompt injection', () => {
  const ws = makeTempWorkspace()
  try {
    const deepNight = new Date(2026, 11, 16, 3, 15)
    assert.equal(resolveCurrentLifeSlot(DEFAULT_ROUTINE, deepNight).id, 'deep-night')
    const evening = new Date(2026, 11, 16, 20, 0)
    assert.equal(resolveCurrentLifeSlot(DEFAULT_ROUTINE, evening).id, 'evening')
    assert.equal(resolveCurrentLifeSlot(DEFAULT_ROUTINE, evening).energy, 5)

    // Stale manual state smoothly drifts into Life Cycle routine
    const staleBlended = blendStateWithLifeCycle(
      { mood: '旧心情', activity: '旧活动', elapsedMinutes: 180 },
      DEFAULT_ROUTINE,
      evening,
    )
    assert.equal(staleBlended.stateSource, 'life-cycle')
    assert.equal(staleBlended.effectiveMood, '精神最好 · 有点黏人')

    // Fresh manual state (< 90m) stays preserved
    const freshBlended = blendStateWithLifeCycle(
      { mood: '刚刚开心', activity: '刚聊完', elapsedMinutes: 10 },
      DEFAULT_ROUTINE,
      evening,
    )
    assert.equal(freshBlended.stateSource, 'recent-chat')
    assert.equal(freshBlended.effectiveMood, '刚刚开心')

    const prompt = buildCompanionSystemPrompt(ws, 'linxi')
    assert.match(prompt, /当前生活时段/)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('proactive wake-up guardrails: quiet hours, daily beats, idle threshold, anti-spam & reply reset', () => {
  const ws = makeTempWorkspace()
  try {
    // Quiet hours wrap across midnight
    assert.equal(isInQuietHours('00:30', '08:30', new Date(2026, 11, 16, 2, 0)), true)
    assert.equal(isInQuietHours('00:30', '08:30', new Date(2026, 11, 16, 10, 0)), false)

    // Disabled by default
    const d0 = evaluateWakeupEligibility({ enabled: false }, new Date(2026, 11, 16, 10, 0))
    assert.equal(d0.shouldWake, false)
    assert.equal(d0.reason, 'disabled')

    // Daily beat fires within 20-minute window when user wasn't active just now
    const morningTime = new Date(2026, 11, 16, 9, 5)
    const d1 = evaluateWakeupEligibility(
      {
        enabled: true,
        quietStart: '00:30',
        quietEnd: '08:30',
        maxUnanswered: 2,
        lastUserMessageAt: new Date(2026, 11, 15, 22, 0).toISOString(),
        dailyBeats: [{ id: 'morning', label: '早安问候', time: '09:00', enabled: true }],
      },
      morningTime,
    )
    assert.equal(d1.shouldWake, true)
    assert.equal(d1.kind, 'daily-beat')
    assert.equal(d1.beat.id, 'morning')

    // Anti-spam guard stops after maxUnanswered reached, and resets when user replies
    updateWakeupConfig(ws, 'linxi', { enabled: true, maxUnanswered: 2, idleMinutes: 120 })
    recordWakeupFired(ws, 'linxi', { beatId: 'morning', countAsUnanswered: true }, morningTime)
    recordWakeupFired(ws, 'linxi', { countAsUnanswered: true }, new Date(2026, 11, 16, 14, 0))
    const cfgAfter2 = readWakeupConfig(ws, 'linxi')
    assert.equal(cfgAfter2.unansweredCount, 2)

    const blocked = evaluateWakeupEligibility(cfgAfter2, new Date(2026, 11, 16, 20, 0))
    assert.equal(blocked.shouldWake, false)
    assert.equal(blocked.reason, 'max-unanswered-reached')

    recordUserInteraction(ws, 'linxi', new Date(2026, 11, 16, 20, 5))
    assert.equal(readWakeupConfig(ws, 'linxi').unansweredCount, 0)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('autonomous routine editing (companion_update_routine)', () => {
  const ws = makeTempWorkspace()
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    const { routine, slot } = updateRoutineSlot(ws, 'linxi', {
      slotId: 'afternoon',
      activity: '窝在角落刷有趣的视频并记下准备分享给阿虚',
      energy: 5,
    })
    assert.equal(slot.id, 'afternoon')
    assert.match(slot.activity, /分享给阿虚/)
    assert.equal(routine.slots.find((s) => s.id === 'afternoon').energy, 5)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('real-time timezone awareness, overnight gap description, and cache-stable prompt split', () => {
  const ws = makeTempWorkspace()
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    saveRoutine(ws, 'linxi', { timezone: 'Asia/Shanghai' })

    // 2026-12-18T08:25:00Z = 2026-12-18 16:25 (Fri, afternoon) in Asia/Shanghai,
    // while simultaneously 00:25 (Fri, deep-night) in America/Los_Angeles.
    const instant = new Date('2026-12-18T08:25:00Z')
    const bjParts = getZonedDateParts(instant, 'Asia/Shanghai')
    assert.equal(bjParts.dateKey, '2026-12-18')
    assert.equal(bjParts.timeHHMM, '16:25')
    assert.equal(bjParts.weekdayZh, '周五')
    assert.equal(bjParts.dayPeriodZh, '下午')

    const laParts = getZonedDateParts(instant, 'America/Los_Angeles')
    assert.equal(laParts.timeHHMM, '00:25')

    // Routine slot and quiet hours strictly obey routine.timezone
    const bundle = readFullPersonaBundle(ws, 'linxi', instant)
    assert.equal(bundle.state.lifeSlot.id, 'afternoon')
    assert.equal(isInQuietHours('00:30', '08:30', instant, 'Asia/Shanghai'), false)
    assert.equal(isInQuietHours('00:00', '08:30', instant, 'America/Los_Angeles'), true)

    // Overnight gap description in Asia/Shanghai (prev: 2026-12-17 23:10 Beijing -> now: 2026-12-18 08:30 Beijing)
    const prevNight = '2026-12-17T15:10:00Z'
    const nextMorning = new Date('2026-12-18T00:30:00Z')
    const overnightGap = describeTimeGap(prevNight, nextMorning, 'Asia/Shanghai')
    assert.match(overnightGap, /隔了一夜/)
    assert.match(overnightGap, /昨天 23:10/)

    // Static system prompt with includeLiveState=false stays identical across different timestamps (KV-cache friendly)
    const p1 = buildCompanionSystemPrompt(ws, 'linxi', { includeLiveState: false, now: instant })
    const p2 = buildCompanionSystemPrompt(ws, 'linxi', {
      includeLiveState: false,
      now: new Date('2026-12-18T11:55:00Z'),
    })
    assert.equal(p1, p2)

    // Dynamic per-turn runtime context injects exact clock + gap
    const rt = buildCompanionRuntimeContext(ws, 'linxi', {
      now: instant,
      previousUserMessageAt: prevNight,
      unansweredBeforeReply: 1,
    })
    assert.match(rt, /2026-12-18（周五）16:25（北京时间 · 下午）/)
    assert.match(rt, /主动冒泡过 1 次/)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('preset-runtime agent/pre-step records user interaction without payload.session and preserves gap for runtime context', () => {
  const ws = makeTempWorkspace()
  const testSessionId = `sess-time-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    saveRoutine(ws, 'linxi', { timezone: 'Asia/Shanghai' })
    const oldInteraction = new Date(Date.now() - 4 * 3600 * 1000).toISOString()
    updateWakeupConfig(ws, 'linxi', { enabled: true })
    recordUserInteraction(ws, 'linxi', new Date(oldInteraction))
    recordWakeupFired(ws, 'linxi', { countAsUnanswered: true, timeZone: 'Asia/Shanghai' })
    assert.equal(readWakeupConfig(ws, 'linxi').unansweredCount, 1)

    let sectionDef = null
    let contextDef = null
    let preStepHandler = null
    const mockCtx = {
      systemPrompt: {
        getSectionOrder: () => 0,
        section: (def) => { sectionDef = def },
        context: (def) => { contextDef = def },
        suppressRuntimeContext: () => {},
      },
      tools: { register: () => {} },
      commands: { register: () => {} },
      on: (event, fn) => {
        if (event === 'agent/pre-step') preStepHandler = fn
      },
    }

    applyPresetRuntime(mockCtx)
    assert.ok(sectionDef)
    assert.ok(contextDef)
    assert.equal(contextDef.required, true)
    assert.ok(preStepHandler)

    // 1. DSH runs systemPrompt.assemble with { session }
    const fakeSession = { id: testSessionId, cwd: ws, events: () => [] }
    sectionDef.text({ session: fakeSession })

    // 2. DSH dispatches agent/pre-step with { messages, turn, step } (NO session property!)
    preStepHandler(
      {
        turn: 1,
        step: 1,
        messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我回来啦' }] }],
      },
      () => ({ kind: 'enter', messages: [] }),
    )

    // 3. wakeup.json is updated immediately (unansweredCount reset to 0, lastUserMessageAt updated)
    const afterWakeup = readWakeupConfig(ws, 'linxi')
    assert.equal(afterWakeup.unansweredCount, 0)
    assert.ok(Date.parse(afterWakeup.lastUserMessageAt) > Date.parse(oldInteraction))

    // 4. DSH step() calls refreshContext -> contextDef.text() STILL sees the true ~4h gap & 1 unanswered wakeup!
    const rtText = contextDef.text({ session: fakeSession })
    assert.match(rtText, /约 4 小时/)
    assert.match(rtText, /主动冒泡过 1 次/)
  } finally {
    setSessionBinding(testSessionId, null)
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('Scheme A (self-followup auto-cancel & fire) + Scheme B (short after-chat nudge once per turn)', () => {
  const ws = makeTempWorkspace()
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    saveRoutine(ws, 'linxi', { timezone: 'Asia/Shanghai' })
    updateWakeupConfig(ws, 'linxi', {
      enabled: true,
      quietStart: '00:30',
      quietEnd: '08:30',
      shortFollowupEnabled: true,
      shortFollowupMinMinutes: 10,
      shortFollowupMaxMinutes: 20,
      shortFollowupChance: 1.0,
    })

    const t0 = new Date('2026-12-18T06:00:00Z') // 14:00 Beijing
    // Deterministic rng=0.5 -> shortFollowup scheduled at +15 min (14:15 Beijing)
    recordUserInteraction(ws, 'linxi', t0, { rng: () => 0.5 })
    const w0 = readWakeupConfig(ws, 'linxi')
    assert.ok(w0.shortFollowupNextAt)

    // Scheme A: character schedules a 10-minute self-followup (14:10 Beijing)
    scheduleSelfFollowup(ws, 'linxi', { delayMinutes: 10, reason: '他说去倒水，等下问一句回来没', hint: '随口问问' }, t0)
    const wA = readWakeupConfig(ws, 'linxi')
    assert.ok(wA.pendingFollowup)

    // Before 14:10 -> not due yet
    assert.equal(evaluateWakeupEligibility(wA, new Date('2026-12-18T06:05:00Z'), 'Asia/Shanghai').shouldWake, false)

    // At 14:11 -> Scheme A self-followup fires with highest priority
    const decA = evaluateWakeupEligibility(wA, new Date('2026-12-18T06:11:00Z'), 'Asia/Shanghai')
    assert.equal(decA.shouldWake, true)
    assert.equal(decA.kind, 'self-followup')
    const pA = buildProactiveWakeupPrompt({
      personaName: '林汐',
      lifeSlot: resolveCurrentLifeSlot(DEFAULT_ROUTINE, new Date('2026-12-18T06:11:00Z')),
      wakeup: wA,
      kind: decA.kind,
      followup: decA.followup,
      now: new Date('2026-12-18T06:11:00Z'),
      timeZone: 'Asia/Shanghai',
    })
    assert.match(pA, /角色自主跟进/)
    assert.match(pA, /倒水/)

    // Firing Scheme A clears pendingFollowup and increments unansweredCount
    recordWakeupFired(ws, 'linxi', { kind: 'self-followup', timeZone: 'Asia/Shanghai' }, new Date('2026-12-18T06:11:00Z'))
    assert.equal(readWakeupConfig(ws, 'linxi').pendingFollowup, null)

    // If user replies before a pending self-followup fires, it auto-cancels!
    const t1 = new Date('2026-12-18T06:20:00Z') // 14:20 Beijing
    scheduleSelfFollowup(ws, 'linxi', { delayMinutes: 15, reason: '待会儿问一句' }, t1)
    assert.ok(readWakeupConfig(ws, 'linxi').pendingFollowup)
    const t2 = new Date('2026-12-18T06:25:00Z') // 14:25 Beijing (user replies early)
    recordUserInteraction(ws, 'linxi', t2, { rng: () => 0.5 })
    const w2 = readWakeupConfig(ws, 'linxi')
    assert.equal(w2.pendingFollowup, null)
    assert.equal(w2.unansweredCount, 0)

    // Scheme B: 16 minutes after t2 (14:41 Beijing) with no reply -> short-followup fires ONCE
    const t3 = new Date('2026-12-18T06:41:00Z')
    const decB = evaluateWakeupEligibility(w2, t3, 'Asia/Shanghai')
    assert.equal(decB.shouldWake, true)
    assert.equal(decB.kind, 'short-followup')
    recordWakeupFired(ws, 'linxi', { kind: 'short-followup', timeZone: 'Asia/Shanghai' }, t3)
    const wAfterB = readWakeupConfig(ws, 'linxi')
    assert.equal(wAfterB.shortFollowupNextAt, null)
    assert.equal(evaluateWakeupEligibility(wAfterB, new Date('2026-12-18T06:45:00Z'), 'Asia/Shanghai').shouldWake, false)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test('Scheme C (foreground presence privacy blocklist, sanitization, and opt-in context injection)', () => {
  const ws = makeTempWorkspace()
  try {
    ensureWorkspaceCompanion(ws, 'linxi')
    saveRoutine(ws, 'linxi', { timezone: 'Asia/Shanghai' })

    // Built-in privacy blocklist hides sensitive windows completely
    assert.equal(sanitizeForegroundActivity('msedge', '支付宝 - 收银台付款').blocked, true)
    assert.equal(sanitizeForegroundActivity('chrome', '1Password - Sign In').blocked, true)
    assert.equal(sanitizeForegroundActivity('chrome', '隐私窗口 - InPrivate').blocked, true)
    // Custom user blocked keyword works
    assert.equal(sanitizeForegroundActivity('chrome', '公司内部财务报表', ['财务报表']).blocked, true)

    // Friendly categorization + URL/email stripping
    const bili = sanitizeForegroundActivity('msedge', '【鸣潮】新版本实机演示 - 哔哩哔哩 - Microsoft Edge')
    assert.equal(bili.blocked, false)
    assert.match(bili.safeSummary, /刷 B 站/)
    assert.doesNotMatch(bili.safeSummary, /Microsoft Edge/)

    const code = sanitizeForegroundActivity('Code', 'store.js - dsh-persona-companion - Visual Studio Code')
    assert.equal(code.category, 'coding')
    assert.match(code.safeSummary, /写代码/)

    // Own DSH window is flagged as isSelfWindow (not spammed into live chat runtime context)
    const selfWin = sanitizeForegroundActivity('DeepSeek Harness', 'DeepSeek Harness')
    assert.equal(selfWin.isSelfWindow, true)

    // Opt-in verification in buildCompanionRuntimeContext
    const now = new Date('2026-12-18T08:30:00Z')
    __setMockPresenceSampleForTest({
      processName: 'msedge',
      title: '轻松音乐电台 - 哔哩哔哩 - Microsoft Edge',
      updatedAtMs: now.getTime(),
    })

    // Disabled by default -> never injected
    const rtOff = buildCompanionRuntimeContext(ws, 'linxi', { now })
    assert.doesNotMatch(rtOff, /余光留意到/)

    // Enabled -> injected cleanly
    updateWakeupConfig(ws, 'linxi', { presenceEnabled: true })
    assert.ok(getFilteredCachedPresence({ nowMs: now.getTime() }))
    const rtOn = buildCompanionRuntimeContext(ws, 'linxi', { now })
    assert.match(rtOn, /余光留意到/)
    assert.match(rtOn, /刷 B 站/)
  } finally {
    __setMockPresenceSampleForTest(null)
    fs.rmSync(ws, { recursive: true, force: true })
  }
})
