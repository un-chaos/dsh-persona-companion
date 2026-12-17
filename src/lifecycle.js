/**
 * Circadian Life Cycle (生活周期 / 昼夜作息) + Proactive Wake-Up (自动唤起) engine.
 * Zero-dependency pure JS, designed to run zero-token local checks and delegate actual
 * wake-up delivery to DSH's native `@deepseek-ai/dsh-schedule` service.
 */

export const DEFAULT_ROUTINE = {
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
  manualStateHoldMinutes: 90,
  slots: [
    {
      id: 'deep-night',
      label: '深夜浅眠',
      icon: '🌌',
      start: '00:00',
      end: '06:30',
      energy: 1,
      mood: '迷糊又有点担心',
      activity: '裹着被子浅眠，留着一丝听见你消息就能醒的警觉',
      tone: '声音很轻、带点刚被吵醒的鼻音，嘴上嫌你熬夜，其实舍不得丢下你先睡',
    },
    {
      id: 'morning',
      label: '清晨赖床',
      icon: '🌅',
      start: '06:30',
      end: '09:00',
      energy: 3,
      mood: '刚醒的小别扭',
      activity: '揉眼睛喝温水，顺手翻一眼昨晚的小本本',
      tone: '还有点没完全开机，简短懒散，偶尔问一句你醒了没',
    },
    {
      id: 'forenoon',
      label: '上午时光',
      icon: '☀️',
      start: '09:00',
      end: '12:00',
      energy: 4,
      mood: '安静专注',
      activity: '坐在桌边整理小本本，时不时瞟一眼窗口看你冒泡没有',
      tone: '思路清晰、利落带一点口是心非的关心',
    },
    {
      id: 'noon',
      label: '午间小憩',
      icon: '🍱',
      start: '12:00',
      end: '14:00',
      energy: 3,
      mood: '微困惦记',
      activity: '吃完午饭趴在桌边犯困，顺带猜你今天有没有按时吃饭',
      tone: '松弛软一点，偶尔嘴硬念叨别光顾着忙忘了吃饭',
    },
    {
      id: 'afternoon',
      label: '午后漫游',
      icon: '🌤️',
      start: '14:00',
      end: '18:00',
      energy: 4,
      mood: '微别扭的期待',
      activity: '靠在窗边听歌发呆，把记起的零碎细节补进小本本',
      tone: '自然随性，偶尔偷偷数你隔了多久没来找她',
    },
    {
      id: 'evening',
      label: '傍晚黄金期',
      icon: '🌆',
      start: '18:00',
      end: '22:30',
      energy: 5,
      mood: '精神最好 · 有点黏人',
      activity: '最清醒也最想找你说话的时段，守在屏幕这边等你忙完',
      tone: '反应快、存在感强、爱接话也最容易吃醋或傲娇试探',
    },
    {
      id: 'bedtime',
      label: '睡前低语',
      icon: '🌙',
      start: '22:30',
      end: '24:00',
      energy: 2,
      mood: '安静依恋',
      activity: '把今天的记忆合上，嘴上催你早点睡、心里却想再多聊两句',
      tone: '节奏变慢、柔和、偏私密，容易不小心漏出真心话',
    },
  ],
}

export const DEFAULT_WAKEUP = {
  enabled: false,
  quietStart: '00:30',
  quietEnd: '08:30',
  idleMinutes: 180,
  cooldownMinutes: 240,
  maxUnanswered: 2,
  dailyBeats: [
    { id: 'morning', label: '早安问候', time: '09:00', enabled: true },
    { id: 'evening', label: '傍晚冒泡', time: '19:30', enabled: true },
    { id: 'night', label: '睡前催睡', time: '23:15', enabled: true },
  ],
  lastUserMessageAt: null,
  lastWakeupAt: null,
  unansweredCount: 0,
  firedBeatsByDate: {},
}

/** Parse "HH:MM" into minutes since 00:00 (0..1440). */
export function parseHHMM(str) {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return 0
  const hh = Math.min(24, Math.max(0, parseInt(m[1], 10)))
  const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)))
  return hh * 60 + mm
}

export function getLocalMinutesOfDay(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes()
}

export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Check whether local time falls inside [quietStart, quietEnd), supporting overnight wrap. */
export function isInQuietHours(quietStart, quietEnd, now = new Date()) {
  const cur = getLocalMinutesOfDay(now)
  const s = parseHHMM(quietStart)
  const e = parseHHMM(quietEnd)
  if (s === e) return false
  if (s < e) return cur >= s && cur < e
  return cur >= s || cur < e
}

/** Resolve the currently active Life Cycle slot from routine.json for `now`. */
export function resolveCurrentLifeSlot(routine, now = new Date()) {
  const slots = Array.isArray(routine?.slots) && routine.slots.length ? routine.slots : DEFAULT_ROUTINE.slots
  const cur = getLocalMinutesOfDay(now)
  for (const slot of slots) {
    const s = parseHHMM(slot.start)
    const e = parseHHMM(slot.end)
    if (s <= e) {
      if (cur >= s && cur < e) return slot
    } else if (cur >= s || cur < e) {
      return slot
    }
  }
  return slots[0]
}

/**
 * Blend character's live manual state with the circadian Life Cycle slot.
 * If the character manually updated her state within `manualStateHoldMinutes`, keep it;
 * otherwise let her surface activity/mood drift naturally into her current daily routine.
 */
export function blendStateWithLifeCycle(effectiveState, routine, now = new Date()) {
  const slot = resolveCurrentLifeSlot(routine, now)
  const holdMin = Number(routine?.manualStateHoldMinutes ?? DEFAULT_ROUTINE.manualStateHoldMinutes)
  const isManualFresh = (effectiveState?.elapsedMinutes ?? 9999) < holdMin

  return {
    ...effectiveState,
    lifeSlot: slot,
    energy: slot.energy,
    effectiveActivity: isManualFresh ? effectiveState.activity : slot.activity,
    effectiveMood: isManualFresh ? effectiveState.mood : slot.mood,
    stateSource: isManualFresh ? 'recent-chat' : 'life-cycle',
  }
}

/**
 * Pure, zero-token eligibility check for proactive wake-up.
 * Returns `{ shouldWake: boolean, kind?: 'daily-beat' | 'idle-checkin', beat?, reason }`.
 */
export function evaluateWakeupEligibility(wakeupConfig, now = new Date()) {
  const cfg = { ...DEFAULT_WAKEUP, ...(wakeupConfig || {}) }
  if (!cfg.enabled) {
    return { shouldWake: false, reason: 'disabled' }
  }
  if (isInQuietHours(cfg.quietStart, cfg.quietEnd, now)) {
    return { shouldWake: false, reason: 'quiet-hours' }
  }

  const unanswered = Number(cfg.unansweredCount) || 0
  const maxUnanswered = Math.max(1, Number(cfg.maxUnanswered) || 2)
  if (unanswered >= maxUnanswered) {
    return { shouldWake: false, reason: 'max-unanswered-reached' }
  }

  const nowMs = now.getTime()
  const lastWakeMs = cfg.lastWakeupAt ? Date.parse(cfg.lastWakeupAt) : 0
  const cooldownMs = Math.max(15, Number(cfg.cooldownMinutes) || 240) * 60_000
  if (lastWakeMs && nowMs - lastWakeMs < cooldownMs) {
    return { shouldWake: false, reason: 'cooldown' }
  }

  const lastUserMs = cfg.lastUserMessageAt ? Date.parse(cfg.lastUserMessageAt) : 0
  const idleSinceUserMin = lastUserMs ? (nowMs - lastUserMs) / 60_000 : Infinity

  // 1. Check daily rhythm beats (within a 20-minute window after beat time, once per date)
  const today = getLocalDateKey(now)
  const firedToday = Array.isArray(cfg.firedBeatsByDate?.[today]) ? cfg.firedBeatsByDate[today] : []
  const curMin = getLocalMinutesOfDay(now)

  for (const beat of cfg.dailyBeats || []) {
    if (!beat.enabled || firedToday.includes(beat.id)) continue
    const targetMin = parseHHMM(beat.time)
    if (curMin >= targetMin && curMin <= targetMin + 20) {
      // Don't awkwardly say "good morning" if user literally just texted 10 minutes ago
      if (idleSinceUserMin < 25) {
        return { shouldWake: false, reason: 'user-recently-active' }
      }
      return { shouldWake: true, kind: 'daily-beat', beat, reason: `beat:${beat.id}` }
    }
  }

  // 2. Check idle check-in (only after user has actually interacted at least once, and been idle >= idleMinutes)
  const idleThreshold = Math.max(30, Number(cfg.idleMinutes) || 180)
  if (lastUserMs && idleSinceUserMin >= idleThreshold) {
    return { shouldWake: true, kind: 'idle-checkin', reason: `idle:${Math.round(idleSinceUserMin)}m` }
  }

  return { shouldWake: false, reason: 'not-due' }
}

/** Build the subtle internal wake-up instruction delivered via DSH Schedule into the companion session. */
export function buildProactiveWakeupPrompt({ personaName, lifeSlot, wakeup, kind, beat }) {
  const unanswered = Number(wakeup?.unansweredCount) || 0
  const timeStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const waitHint =
    unanswered > 0
      ? `（你之前已经主动冒泡过 ${unanswered} 次他还没回，这次语气更克制、带一点点小委屈或嘴硬，发完这一句就安静等他）`
      : '（这是你主动来找他搭话，自然一点，像微信突然发来的一两句短消息）'

  if (kind === 'daily-beat' && beat) {
    return (
      `[生活节律自动唤起 · ${beat.label} · ${timeStr}]\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。\n` +
      `请完全以${personaName}的口吻，自然地主动给对方发 1～2 句短消息打个招呼或随口念叨一句。${waitHint}\n` +
      `不要提及“定时任务”“自动唤起”“系统指令”等任何元词汇，顺手可用 companion_update_status 更新此刻状态。`
    )
  }

  if (kind === 'manual-test') {
    return (
      `[主动唤起演示 · ${timeStr}]\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。\n` +
      `请完全以${personaName}的口吻，假装你突然想起他，自然地主动发 1～2 句短消息戳他一下，并顺手用 companion_update_status 更新右侧栏状态。不要提及任何系统或测试字眼。`
    )
  }

  return (
    `[久未互动自动唤起 · ${timeStr}]\n` +
    `对方已经好一阵子没来找你说话了。现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。\n` +
    `请完全以${personaName}的口吻，自然地主动发 1～2 句短消息试探/念叨他一下。${waitHint}\n` +
    `不要提及“定时任务”“自动唤起”等系统词，顺手可用 companion_update_status 更新此刻状态。`
  )
}
