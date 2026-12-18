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
  // Scheme B: short-term after-chat nudge (pre-rolled once per human turn to avoid per-minute spam)
  shortFollowupEnabled: true,
  shortFollowupMinMinutes: 12,
  shortFollowupMaxMinutes: 25,
  shortFollowupChance: 0.65,
  shortFollowupNextAt: null,
  shortFollowupDoneForMsgAt: null,
  // Scheme A: character self-scheduled follow-up (auto-cancelled if user replies first)
  pendingFollowup: null,
  // Scheme C: optional local foreground window presence (privacy-filtered, off by default)
  presenceEnabled: false,
  presenceBlockedKeywords: [],
  lastUserMessageAt: null,
  previousUserMessageAt: null,
  lastWakeupAt: null,
  unansweredCount: 0,
  firedBeatsByDate: {},
}

/** Pre-roll one optional short-term after-chat nudge timestamp for the current human message. */
export function planShortFollowupAt(wakeupConfig, now = new Date(), rng = Math.random) {
  const cfg = { ...DEFAULT_WAKEUP, ...(wakeupConfig || {}) }
  if (!cfg.shortFollowupEnabled) return null
  const chance = Math.min(1, Math.max(0.05, Number(cfg.shortFollowupChance ?? 0.65)))
  if (rng() > chance) return null
  const minM = Math.max(3, Math.min(120, Math.round(Number(cfg.shortFollowupMinMinutes ?? 12))))
  const maxM = Math.max(minM, Math.min(180, Math.round(Number(cfg.shortFollowupMaxMinutes ?? 25))))
  const delayMin = minM + rng() * (maxM - minM)
  const nowDate = now instanceof Date ? now : new Date(now)
  return new Date(nowDate.getTime() + Math.round(delayMin * 60_000)).toISOString()
}

/** Parse "HH:MM" into minutes since 00:00 (0..1440). */
export function parseHHMM(str) {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return 0
  const hh = Math.min(24, Math.max(0, parseInt(m[1], 10)))
  const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)))
  return hh * 60 + mm
}

const WEEKDAY_ZH = {
  Sun: '周日',
  Mon: '周一',
  Tue: '周二',
  Wed: '周三',
  Thu: '周四',
  Fri: '周五',
  Sat: '周六',
}

const TIMEZONE_LABELS = {
  'Asia/Shanghai': '北京时间',
  'Asia/Chongqing': '北京时间',
  'Asia/Hong_Kong': '香港时间',
  'Asia/Taipei': '台北时间',
  'Asia/Tokyo': '东京时间',
  'Asia/Seoul': '首尔时间',
  'Asia/Singapore': '新加坡时间',
  'America/Los_Angeles': '美西时间',
  'America/New_York': '美东时间',
  'Europe/London': '伦敦时间',
  UTC: 'UTC',
}

/** Validate an IANA time zone string, falling back to system local time zone. */
export function normalizeTimeZone(tz) {
  const candidate = String(tz || '').trim()
  if (candidate) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0))
      return candidate
    } catch {}
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
}

export function formatTimeZoneLabel(tz) {
  const norm = normalizeTimeZone(tz)
  return TIMEZONE_LABELS[norm] || norm
}

function resolveDayPeriodZh(hour) {
  if (hour < 5) return '凌晨'
  if (hour < 8) return '清晨'
  if (hour < 11) return '上午'
  if (hour < 13) return '中午'
  if (hour < 17) return '下午'
  if (hour < 19) return '傍晚'
  if (hour < 23) return '晚上'
  return '深夜'
}

/** Extract exact calendar & clock components for `date` in `timeZone` (zero dependencies). */
export function getZonedDateParts(date = new Date(), timeZone) {
  const d = date instanceof Date ? date : new Date(date)
  const tz = normalizeTimeZone(timeZone)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(d)

  const map = {}
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value
  }

  const year = Number(map.year) || d.getFullYear()
  const month = Number(map.month) || d.getMonth() + 1
  const day = Number(map.day) || d.getDate()
  let hour = Number(map.hour)
  if (!Number.isFinite(hour) || hour === 24) hour = 0
  const minute = Number(map.minute) || 0
  const weekdayShort = map.weekday || 'Mon'
  const weekdayZh = WEEKDAY_ZH[weekdayShort] || weekdayShort
  const isWeekend = weekdayShort === 'Sat' || weekdayShort === 'Sun'
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const timeHHMM = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  const dayPeriodZh = resolveDayPeriodZh(hour)
  const timeZoneLabel = formatTimeZoneLabel(tz)
  const weekendTag = isWeekend ? ' · 周末' : ''

  return {
    year,
    month,
    day,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    weekdayShort,
    weekdayZh,
    isWeekend,
    dateKey,
    timeHHMM,
    dayPeriodZh,
    timeZone: tz,
    timeZoneLabel,
    formatted: `${dateKey}（${weekdayZh}${weekendTag}）${timeHHMM}（${timeZoneLabel} · ${dayPeriodZh}）`,
  }
}

export function getLocalMinutesOfDay(date = new Date(), timeZone) {
  if (timeZone) return getZonedDateParts(date, timeZone).minutesOfDay
  return date.getHours() * 60 + date.getMinutes()
}

export function getLocalDateKey(date = new Date(), timeZone) {
  if (timeZone) return getZonedDateParts(date, timeZone).dateKey
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Natural Chinese description of the time gap since a previous interaction timestamp. */
export function describeTimeGap(prevIso, now = new Date(), timeZone) {
  if (!prevIso) return '这是当前记录下的首次对话'
  const prevMs = typeof prevIso === 'number' ? prevIso : Date.parse(prevIso)
  if (!Number.isFinite(prevMs)) return '这是当前记录下的首次对话'

  const nowDate = now instanceof Date ? now : new Date(now)
  const diffMs = Math.max(0, nowDate.getTime() - prevMs)
  const diffMin = Math.floor(diffMs / 60_000)
  const prevParts = getZonedDateParts(new Date(prevMs), timeZone)
  const nowParts = getZonedDateParts(nowDate, timeZone)

  const prevUtcDay = Date.UTC(prevParts.year, prevParts.month - 1, prevParts.day)
  const nowUtcDay = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day)
  const dayDiff = Math.round((nowUtcDay - prevUtcDay) / 86_400_000)

  if (diffMin < 1) {
    return '刚刚（不到 1 分钟前）'
  }
  if (diffMin < 60) {
    const crossHint = dayDiff >= 1 ? `，已跨过零点进入新的一天（上次：昨天 ${prevParts.timeHHMM}）` : `（上次：今天 ${prevParts.timeHHMM}）`
    return `${diffMin} 分钟前${crossHint}`
  }

  const hours = Math.floor(diffMin / 60)
  const remMin = diffMin % 60
  const hourDesc = remMin >= 10 && hours < 12 ? `约 ${hours} 小时 ${remMin} 分钟` : `约 ${hours} 小时`

  if (dayDiff <= 0) {
    return `${hourDesc}前（上次：今天 ${prevParts.timeHHMM}）`
  }
  if (dayDiff === 1) {
    if (hours >= 4) {
      return `隔了一夜，距上次互动${hourDesc}（上次：昨天 ${prevParts.timeHHMM}）`
    }
    return `跨过零点，距上次互动${hourDesc}（上次：昨天 ${prevParts.timeHHMM}）`
  }
  if (dayDiff === 2) {
    return `距上次互动已隔 2 天（上次：前天 ${prevParts.timeHHMM}）`
  }
  return `距上次互动已过 ${dayDiff} 天（上次：${prevParts.dateKey} ${prevParts.timeHHMM}）`
}

/** Check whether local time falls inside [quietStart, quietEnd), supporting overnight wrap. */
export function isInQuietHours(quietStart, quietEnd, now = new Date(), timeZone) {
  const cur = getLocalMinutesOfDay(now, timeZone)
  const s = parseHHMM(quietStart)
  const e = parseHHMM(quietEnd)
  if (s === e) return false
  if (s < e) return cur >= s && cur < e
  return cur >= s || cur < e
}

/** Resolve the currently active Life Cycle slot from routine.json for `now`. */
export function resolveCurrentLifeSlot(routine, now = new Date()) {
  const slots = Array.isArray(routine?.slots) && routine.slots.length ? routine.slots : DEFAULT_ROUTINE.slots
  const cur = getLocalMinutesOfDay(now, routine?.timezone)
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
 * Returns `{ shouldWake: boolean, kind?: 'self-followup' | 'short-followup' | 'daily-beat' | 'idle-checkin', beat?, followup?, reason }`.
 */
export function evaluateWakeupEligibility(wakeupConfig, now = new Date(), timeZone) {
  const cfg = { ...DEFAULT_WAKEUP, ...(wakeupConfig || {}) }
  if (!cfg.enabled) {
    return { shouldWake: false, reason: 'disabled' }
  }
  if (isInQuietHours(cfg.quietStart, cfg.quietEnd, now, timeZone)) {
    return { shouldWake: false, reason: 'quiet-hours' }
  }

  const unanswered = Number(cfg.unansweredCount) || 0
  const maxUnanswered = Math.max(1, Number(cfg.maxUnanswered) || 2)
  if (unanswered >= maxUnanswered) {
    return { shouldWake: false, reason: 'max-unanswered-reached' }
  }

  const nowMs = now.getTime()
  const lastUserMs = cfg.lastUserMessageAt ? Date.parse(cfg.lastUserMessageAt) : 0
  const idleSinceUserMin = lastUserMs ? (nowMs - lastUserMs) / 60_000 : Infinity
  const idleThreshold = Math.max(30, Number(cfg.idleMinutes) || 180)

  // 0a. Scheme A: Character self-scheduled follow-up (highest priority, respects quietHours & maxUnanswered)
  if (cfg.pendingFollowup && cfg.pendingFollowup.fireAt) {
    const fireMs = Date.parse(cfg.pendingFollowup.fireAt)
    if (Number.isFinite(fireMs) && nowMs >= fireMs) {
      return {
        shouldWake: true,
        kind: 'self-followup',
        followup: cfg.pendingFollowup,
        reason: 'self-followup',
      }
    }
  }

  // 0b. Scheme B: Short-term after-chat nudge (at most once per human turn, only when unanswered === 0 and no pending self-followup)
  if (
    cfg.shortFollowupEnabled &&
    !cfg.pendingFollowup &&
    unanswered === 0 &&
    lastUserMs &&
    cfg.shortFollowupNextAt &&
    cfg.shortFollowupDoneForMsgAt !== cfg.lastUserMessageAt
  ) {
    const nextMs = Date.parse(cfg.shortFollowupNextAt)
    const maxShortWindowMin = Math.max(90, idleThreshold)
    if (Number.isFinite(nextMs) && nowMs >= nextMs && idleSinceUserMin <= maxShortWindowMin) {
      return {
        shouldWake: true,
        kind: 'short-followup',
        reason: `short-followup:${Math.round(idleSinceUserMin)}m`,
      }
    }
  }

  const lastWakeMs = cfg.lastWakeupAt ? Date.parse(cfg.lastWakeupAt) : 0
  const cooldownMs = Math.max(15, Number(cfg.cooldownMinutes) || 240) * 60_000
  if (lastWakeMs && nowMs - lastWakeMs < cooldownMs) {
    return { shouldWake: false, reason: 'cooldown' }
  }

  // 1. Check daily rhythm beats (within a 20-minute window after beat time, once per date)
  const today = getLocalDateKey(now, timeZone)
  const firedToday = Array.isArray(cfg.firedBeatsByDate?.[today]) ? cfg.firedBeatsByDate[today] : []
  const curMin = getLocalMinutesOfDay(now, timeZone)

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
  if (lastUserMs && idleSinceUserMin >= idleThreshold) {
    return { shouldWake: true, kind: 'idle-checkin', reason: `idle:${Math.round(idleSinceUserMin)}m` }
  }

  return { shouldWake: false, reason: 'not-due' }
}

/** Build the subtle internal wake-up instruction delivered via DSH Schedule into the companion session. */
export function buildProactiveWakeupPrompt({
  personaName,
  lifeSlot,
  wakeup,
  kind,
  beat,
  followup,
  presence,
  now = new Date(),
  timeZone,
}) {
  const unanswered = Number(wakeup?.unansweredCount) || 0
  const clock = getZonedDateParts(now, timeZone)
  const timeStr = clock.formatted
  const gapStr = wakeup?.lastUserMessageAt ? describeTimeGap(wakeup.lastUserMessageAt, now, timeZone) : ''
  const presenceHint = presence?.safeSummary
    ? `\n你余光瞥见对方电脑前台大概在：${presence.safeSummary}（仅作自然语境参考，切勿像监控一样逐字念出窗口名或程序名，觉得自然才顺嘴带一句）。`
    : ''
  const waitHint =
    unanswered > 0
      ? `（你之前已经主动冒泡过 ${unanswered} 次他还没回，这次语气更克制、带一点点小委屈或嘴硬，发完这一句就安静等他）`
      : '（这是你主动来找他搭话，自然一点，像微信突然发来的一两句短消息）'

  if (kind === 'self-followup' && followup) {
    const hintLine = followup.hint ? `\n你原本想顺口说/语气参考：${followup.hint}` : ''
    return (
      `[角色自主跟进 · ${timeStr}]\n` +
      `你刚才心里记着过一会儿再找对方（原因：${followup.reason || '突然想起想再问一句'}）。现在时间到了，对方还没回复（距上次对话：${gapStr || '刚聊完不久'}）。` +
      `${hintLine}${presenceHint}\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。\n` +
      `请完全以${personaName}的口吻，自然地发 1～2 句短消息接着聊或轻轻问候一句。${waitHint}\n` +
      `不要提及“定时任务”“预约跟进”“系统指令”等任何元词汇，顺手可用 companion_update_status 更新此刻状态。`
    )
  }

  if (kind === 'short-followup') {
    return (
      `[聊后轻追问 · ${timeStr}]\n` +
      `你们刚才还在聊天，一转眼已经过了 ${gapStr || '十几分钟'}，对方突然没接话了。` +
      `${presenceHint}\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。\n` +
      `请完全以${personaName}的口吻，自然地发 1～2 句短消息轻轻戳一下他（比如随口问一句在忙啥呢、或者补一句你刚想起来的念头），别太黏也别太生硬。${waitHint}\n` +
      `不要提及“自动唤起”“轻追问”“系统指令”等任何元词汇，顺手可用 companion_update_status 更新此刻状态。`
    )
  }

  if (kind === 'daily-beat' && beat) {
    return (
      `[生活节律自动唤起 · ${beat.label} · ${timeStr}]\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。${gapStr ? `距上次对话：${gapStr}。` : ''}${presenceHint}\n` +
      `请完全以${personaName}的口吻，自然地主动给对方发 1～2 句短消息打个招呼或随口念叨一句。${waitHint}\n` +
      `不要提及“定时任务”“自动唤起”“系统指令”等任何元词汇，顺手可用 companion_update_status 更新此刻状态。`
    )
  }

  if (kind === 'manual-test') {
    return (
      `[主动唤起演示 · ${timeStr}]\n` +
      `现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。${gapStr ? `距上次对话：${gapStr}。` : ''}${presenceHint}\n` +
      `请完全以${personaName}的口吻，假装你突然想起他，自然地主动发 1～2 句短消息戳他一下，并顺手用 companion_update_status 更新右侧栏状态。不要提及任何系统或测试字眼。`
    )
  }

  return (
    `[久未互动自动唤起 · ${timeStr}]\n` +
    `对方已经好一阵子没来找你说话了（${gapStr || '已有一段时间未互动'}）。现在是你的「${lifeSlot.label}」时段（精力 ${lifeSlot.energy}/5，此刻正在：${lifeSlot.activity}）。${presenceHint}\n` +
    `请完全以${personaName}的口吻，自然地主动发 1～2 句短消息试探/念叨他一下。${waitHint}\n` +
    `不要提及“定时任务”“自动唤起”等系统词，顺手可用 companion_update_status 更新此刻状态。`
  )
}
