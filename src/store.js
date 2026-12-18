import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  DEFAULT_PERSONA_ID,
  DEFAULT_PERSONA_MD,
  createInitialCoreMemory,
  createInitialRelationship,
  createInitialSharedUser,
  createInitialState,
} from './default-persona.js'
import {
  DEFAULT_ROUTINE,
  DEFAULT_WAKEUP,
  blendStateWithLifeCycle,
  describeTimeGap,
  getLocalDateKey,
  getZonedDateParts,
  normalizeTimeZone,
  planShortFollowupAt,
} from './lifecycle.js'
import { getFilteredCachedPresence } from './presence.js'

export const COMPANION_DIR = '.companion'

export const DEFAULT_CONFIG = {
  defaultPersonaId: DEFAULT_PERSONA_ID,
  retainTurnsHint: 8,
  fadeAfterDays: 7,
  dormantAfterDays: 30,
  coreMaxChars: 2400,
  hotEpisodesLimit: 5,
}

/** Resolve global plugin metadata directory inside $DSH_HOME (safe across DSH upgrades). */
export function getPluginHomeDir() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'dsh-persona-companion')
}

export function getBindingsFile() {
  return path.join(getPluginHomeDir(), 'bindings.json')
}

/** Sanitize persona IDs to safe filesystem slugs. */
export function sanitizePersonaId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\u4e00-\u9fff-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || DEFAULT_PERSONA_ID
}

/** Atomic UTF-8 write using sibling temp file + rename. */
export function writeFileAtomicSync(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, content, 'utf8')
  try {
    fs.renameSync(tmp, filePath)
  } catch (err) {
    // Fallback on Windows if target is briefly held open
    try {
      fs.copyFileSync(tmp, filePath)
    } finally {
      try { fs.unlinkSync(tmp) } catch {}
    }
  }
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

/** Lightweight YAML frontmatter parser (zero dependencies). */
export function parsePersonaMarkdown(rawText, fallbackId = DEFAULT_PERSONA_ID) {
  const text = String(rawText || '')
  const meta = {
    id: fallbackId,
    name: fallbackId,
    nickname: '',
    tagline: '',
    avatar: '🌙',
    inheritShared: true,
    tags: [],
  }
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) {
    return { meta, body: text.trim(), raw: text }
  }
  const fmLines = match[1].split(/\r?\n/)
  let currentListKey = null
  for (const line of fmLines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (currentListKey && trimmed.startsWith('- ')) {
      meta[currentListKey].push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ''))
      continue
    }
    currentListKey = null
    const kv = trimmed.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (!kv) continue
    const [, key, valRaw] = kv
    const val = valRaw.trim()
    if (val === '' && key === 'tags') {
      meta.tags = []
      currentListKey = 'tags'
    } else if (key === 'inheritShared') {
      meta.inheritShared = val !== 'false'
    } else if (key === 'tags' && val.startsWith('[') && val.endsWith(']')) {
      meta.tags = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
    } else {
      meta[key] = val.replace(/^['"]|['"]$/g, '')
    }
  }
  return { meta, body: match[2].trim(), raw: text }
}

export function getCompanionRoot(workspaceCwd) {
  return path.join(workspaceCwd, COMPANION_DIR)
}

export function getPersonaDir(workspaceCwd, personaId) {
  return path.join(getCompanionRoot(workspaceCwd), 'personas', sanitizePersonaId(personaId))
}

/** Ensure workspace `.companion` structure and default starter persona exist. */
export function ensureWorkspaceCompanion(workspaceCwd, requestedPersonaId) {
  const root = getCompanionRoot(workspaceCwd)
  const configPath = path.join(root, 'config.json')
  const sharedPath = path.join(root, 'shared', 'about_user.md')
  const personasRoot = path.join(root, 'personas')

  fs.mkdirSync(personasRoot, { recursive: true })
  fs.mkdirSync(path.dirname(sharedPath), { recursive: true })

  let config = readJsonSafe(configPath, null)
  if (!config) {
    config = { ...DEFAULT_CONFIG }
    writeFileAtomicSync(configPath, JSON.stringify(config, null, 2) + '\n')
  } else {
    config = { ...DEFAULT_CONFIG, ...config }
  }

  if (!fs.existsSync(sharedPath)) {
    writeFileAtomicSync(sharedPath, createInitialSharedUser())
  }

  const personaId = sanitizePersonaId(requestedPersonaId || config.defaultPersonaId || DEFAULT_PERSONA_ID)
  const existingDirs = fs.readdirSync(personasRoot, { withFileTypes: true }).filter((d) => d.isDirectory())
  if (existingDirs.length === 0 || personaId === DEFAULT_PERSONA_ID) {
    ensurePersonaFiles(workspaceCwd, personaId, personaId === DEFAULT_PERSONA_ID ? DEFAULT_PERSONA_MD : null)
  } else {
    ensurePersonaFiles(workspaceCwd, personaId, null)
  }
  return { root, config, personaId }
}

export function ensurePersonaFiles(workspaceCwd, personaId, templateMd = null) {
  const id = sanitizePersonaId(personaId)
  const pDir = getPersonaDir(workspaceCwd, id)
  const memDir = path.join(pDir, 'memory')
  const archiveDir = path.join(pDir, 'archive')

  fs.mkdirSync(memDir, { recursive: true })
  fs.mkdirSync(archiveDir, { recursive: true })

  const personaPath = path.join(pDir, 'persona.md')
  const statePath = path.join(pDir, 'state.json')
  const relPath = path.join(pDir, 'relationship.md')
  const corePath = path.join(memDir, 'core.md')
  const episodesPath = path.join(memDir, 'episodes.jsonl')
  const routinePath = path.join(pDir, 'routine.json')
  const wakeupPath = path.join(pDir, 'wakeup.json')
  const handoffPath = path.join(pDir, 'recent_handoff.md')

  if (!fs.existsSync(personaPath)) {
    const fallbackMd =
      templateMd ||
      (id === DEFAULT_PERSONA_ID
        ? DEFAULT_PERSONA_MD
        : `---\nid: ${id}\nname: ${id}\nnickname: ${id}\ntagline: 专属陪伴角色\navatar: ✨\ninheritShared: true\ntags:\n  - 陪伴\n---\n\n# ${id}\n\n请在这里写下你的角色设定、说话风格与边界。\n`)
    writeFileAtomicSync(personaPath, fallbackMd)
  }
  const parsed = parsePersonaMarkdown(fs.readFileSync(personaPath, 'utf8'), id)

  if (!fs.existsSync(statePath)) {
    writeFileAtomicSync(statePath, JSON.stringify(createInitialState(), null, 2) + '\n')
  }
  if (!fs.existsSync(relPath)) {
    writeFileAtomicSync(relPath, createInitialRelationship(parsed.meta.name || id))
  }
  if (!fs.existsSync(corePath)) {
    writeFileAtomicSync(corePath, createInitialCoreMemory())
  }
  if (!fs.existsSync(episodesPath)) {
    writeFileAtomicSync(episodesPath, '')
  }
  if (!fs.existsSync(routinePath)) {
    writeFileAtomicSync(routinePath, JSON.stringify(DEFAULT_ROUTINE, null, 2) + '\n')
  }
  if (!fs.existsSync(wakeupPath)) {
    writeFileAtomicSync(wakeupPath, JSON.stringify(DEFAULT_WAKEUP, null, 2) + '\n')
  }

  return {
    id,
    dir: pDir,
    personaPath,
    statePath,
    relPath,
    corePath,
    episodesPath,
    routinePath,
    wakeupPath,
    handoffPath,
    archiveDir,
  }
}

export function listPersonas(workspaceCwd) {
  ensureWorkspaceCompanion(workspaceCwd)
  const personasRoot = path.join(getCompanionRoot(workspaceCwd), 'personas')
  if (!fs.existsSync(personasRoot)) return []
  const dirs = fs.readdirSync(personasRoot, { withFileTypes: true }).filter((d) => d.isDirectory())
  return dirs.map((d) => {
    const pPath = path.join(personasRoot, d.name, 'persona.md')
    const raw = fs.existsSync(pPath) ? fs.readFileSync(pPath, 'utf8') : ''
    const { meta } = parsePersonaMarkdown(raw, d.name)
    return {
      id: d.name,
      name: meta.name || d.name,
      nickname: meta.nickname || '',
      tagline: meta.tagline || '',
      avatar: meta.avatar || '🌙',
      tags: meta.tags || [],
      inheritShared: meta.inheritShared !== false,
    }
  })
}

/** Human-like memory clarity calculation with salience & recall reinforcement. */
export function computeEpisodeClarity(ep, nowMs = Date.now(), config = DEFAULT_CONFIG) {
  if (ep.pinned) return 'pinned'
  const refTime = Date.parse(ep.lastRecalledAt || ep.updatedAt || ep.createdAt || '') || nowMs
  const ageDays = Math.max(0, (nowMs - refTime) / 86_400_000)
  const salience = Math.min(5, Math.max(1, Number(ep.salience) || 2))
  const recalls = Math.max(0, Number(ep.recallCount) || 0)
  // Higher emotional salience and repeated recall dramatically slow fading
  const retentionFactor = 1 + (salience - 1) * 0.55 + recalls * 0.75
  const effectiveAge = ageDays / retentionFactor
  if (effectiveAge <= (config.fadeAfterDays ?? 7)) return 'vivid'
  if (effectiveAge <= (config.dormantAfterDays ?? 30)) return 'faded'
  return 'dormant'
}

/** Human-like time-decay calculation for surface mood & longing. */
export function computeEffectiveState(state, nowMs = Date.now()) {
  const safe = { ...createInitialState(), ...(state || {}) }
  const updatedMs = Date.parse(safe.updatedAt || '') || nowMs
  const elapsedMs = Math.max(0, nowMs - updatedMs)
  const elapsedMinutes = Math.floor(elapsedMs / 60_000)
  const elapsedHours = elapsedMs / 3_600_000

  let effectiveIntensity = Number(safe.intensity) || 2
  let temporalNote = '刚刚互动过，情绪依然鲜活。'

  if (elapsedHours >= 48) {
    effectiveIntensity = Math.max(1, Math.min(3, effectiveIntensity - 1))
    temporalNote = `距上次状态更新已超过 ${Math.floor(elapsedHours / 24)} 天：剧烈情绪已明显平复，沉淀为安静的想念或嘴硬的在意。`
  } else if (elapsedHours >= 12) {
    effectiveIntensity = Math.max(1, effectiveIntensity - 1)
    temporalNote = `距上次互动已过约 ${Math.round(elapsedHours)} 小时：先前的波动已自然缓和许多，但依然记得上次发生的事。`
  } else if (elapsedHours >= 2) {
    temporalNote = `距上次互动已过约 ${Math.round(elapsedHours)} 小时，心情略微沉淀。`
  } else if (elapsedMinutes >= 20) {
    temporalNote = `距上次互动过了约 ${elapsedMinutes} 分钟。`
  }

  return {
    ...safe,
    effectiveIntensity,
    elapsedMinutes,
    elapsedText: formatElapsedText(elapsedMinutes),
    temporalNote,
  }
}

export function formatElapsedText(minutes) {
  if (!Number.isFinite(minutes) || minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
}

export function readEpisodes(workspaceCwd, personaId, config = DEFAULT_CONFIG, nowMs = Date.now()) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  if (!fs.existsSync(files.episodesPath)) return []
  const lines = fs.readFileSync(files.episodesPath, 'utf8').split(/\r?\n/).filter(Boolean)
  const list = []
  for (const line of lines) {
    try {
      const ep = JSON.parse(line)
      if (ep && ep.id) {
        list.push({ ...ep, clarity: computeEpisodeClarity(ep, nowMs, config) })
      }
    } catch {
      // Skip malformed line without breaking store
    }
  }
  return list
}

export function writeEpisodes(workspaceCwd, personaId, episodes) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const serialized = episodes
    .map((ep) => {
      const { clarity, ...persisted } = ep
      return JSON.stringify(persisted)
    })
    .join('\n')
  writeFileAtomicSync(files.episodesPath, serialized ? serialized + '\n' : '')
}

export function addEpisode(workspaceCwd, personaId, entry) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const episodes = readEpisodes(workspaceCwd, personaId, config)
  const now = new Date().toISOString()
  const ep = {
    id: entry.id || `ep-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    createdAt: entry.createdAt || now,
    updatedAt: now,
    lastRecalledAt: now,
    recallCount: Number(entry.recallCount) || 0,
    salience: Math.min(5, Math.max(1, Math.round(Number(entry.salience) || 2))),
    pinned: Boolean(entry.pinned),
    summary: String(entry.summary || '').trim(),
    emotion: String(entry.emotion || '').trim(),
    tags: Array.isArray(entry.tags)
      ? entry.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
      : [],
    archiveRef: entry.archiveRef ? String(entry.archiveRef) : null,
  }
  if (!ep.summary) throw new Error('Episode summary cannot be empty')
  episodes.push(ep)
  writeEpisodes(workspaceCwd, personaId, episodes)
  return { ...ep, clarity: computeEpisodeClarity(ep, Date.now(), config) }
}

export function updateEpisode(workspaceCwd, personaId, episodeId, patch) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const episodes = readEpisodes(workspaceCwd, personaId, config)
  const idx = episodes.findIndex((e) => e.id === episodeId)
  if (idx === -1) return null
  const cur = episodes[idx]
  const updated = {
    ...cur,
    ...(patch.summary !== undefined ? { summary: String(patch.summary).trim() } : {}),
    ...(patch.emotion !== undefined ? { emotion: String(patch.emotion).trim() } : {}),
    ...(patch.salience !== undefined ? { salience: Math.min(5, Math.max(1, Math.round(Number(patch.salience) || 2))) } : {}),
    ...(patch.pinned !== undefined ? { pinned: Boolean(patch.pinned) } : {}),
    ...(Array.isArray(patch.tags) ? { tags: patch.tags.map((t) => String(t).trim()).filter(Boolean) } : {}),
    updatedAt: new Date().toISOString(),
  }
  episodes[idx] = updated
  writeEpisodes(workspaceCwd, personaId, episodes)
  return { ...updated, clarity: computeEpisodeClarity(updated, Date.now(), config) }
}

export function deleteEpisode(workspaceCwd, personaId, episodeId) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const episodes = readEpisodes(workspaceCwd, personaId, config)
  const next = episodes.filter((e) => e.id !== episodeId)
  if (next.length === episodes.length) return false
  writeEpisodes(workspaceCwd, personaId, next)
  return true
}

/** Search L2 episodes + reinforce recalled memories (human-like recall strengthening!). */
export function recallMemories(workspaceCwd, personaId, query, { limit = 6, reinforce = true } = {}) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const episodes = readEpisodes(workspaceCwd, personaId, config)
  const q = String(query || '').trim().toLowerCase()
  const tokens = q ? q.split(/[\s,，、]+/).filter(Boolean) : []

  const scored = episodes
    .map((ep) => {
      const hay = `${ep.summary} ${ep.emotion} ${(ep.tags || []).join(' ')} ${ep.createdAt}`.toLowerCase()
      let score = 0
      if (!tokens.length) {
        score = ep.salience * 2 + (ep.pinned ? 5 : 0) + (ep.clarity === 'vivid' ? 3 : 0)
      } else {
        for (const tk of tokens) {
          if (hay.includes(tk)) score += 4
        }
        if (score > 0) {
          score += ep.salience * 0.6 + (ep.pinned ? 2 : 0) + Math.min(3, ep.recallCount * 0.4)
        }
      }
      return { ep, score }
    })
    .filter((x) => (tokens.length ? x.score > 0 : true))
    .sort((a, b) => b.score - a.score || Date.parse(b.ep.createdAt) - Date.parse(a.ep.createdAt))
    .slice(0, limit)

  if (reinforce && tokens.length > 0 && scored.length > 0) {
    const hitIds = new Set(scored.map((s) => s.ep.id))
    const now = new Date().toISOString()
    let changed = false
    for (const ep of episodes) {
      if (hitIds.has(ep.id)) {
        ep.recallCount = (Number(ep.recallCount) || 0) + 1
        ep.lastRecalledAt = now
        changed = true
      }
    }
    if (changed) writeEpisodes(workspaceCwd, personaId, episodes)
  }

  return scored.map((s) => ({
    ...s.ep,
    clarity: computeEpisodeClarity(s.ep, Date.now(), config),
  }))
}

/** Append or update a fact in L1 core.md while respecting coreMaxChars. */
export function appendCoreMemory(workspaceCwd, personaId, factText) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const fact = String(factText || '').trim().replace(/^[-*]\s*/, '')
  if (!fact) return fs.readFileSync(files.corePath, 'utf8')

  let current = fs.readFileSync(files.corePath, 'utf8')
  // Remove placeholder line on first real entry
  current = current.replace(/^- （还没有记下固定偏好，聊天中慢慢收集吧）\r?\n?/m, '')
  const lines = current.split(/\r?\n/)
  const normalizedFact = fact.toLowerCase()
  const exists = lines.some((l) => l.trim().toLowerCase() === `- ${normalizedFact}`)
  if (!exists) {
    const trimmedEnd = current.trimEnd()
    current = `${trimmedEnd}\n- ${fact}\n`
    if (current.length > (config.coreMaxChars || 2400)) {
      // Keep header + newest entries within budget
      const bulletLines = current.split(/\r?\n/).filter((l) => l.trim().startsWith('- '))
      const header = '# 核心记忆（L1 · 常驻）\n\n'
      const kept = []
      let len = header.length
      for (let i = bulletLines.length - 1; i >= 0; i--) {
        if (len + bulletLines[i].length + 1 > (config.coreMaxChars || 2400)) break
        kept.unshift(bulletLines[i])
        len += bulletLines[i].length + 1
      }
      current = `${header}${kept.join('\n')}\n`
    }
    writeFileAtomicSync(files.corePath, current)
  }
  return current
}

export function appendRelationshipMilestone(workspaceCwd, personaId, note, stagePatch) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  let text = fs.readFileSync(files.relPath, 'utf8')
  if (stagePatch?.stage) {
    text = text.replace(/^- \*\*当前阶段\*\*：.*$/m, `- **当前阶段**：${stagePatch.stage}`)
  }
  if (stagePatch?.closeness) {
    text = text.replace(/^- \*\*亲近度\*\*：.*$/m, `- **亲近度**：${stagePatch.closeness}`)
  }
  if (stagePatch?.trust) {
    text = text.replace(/^- \*\*信任感\*\*：.*$/m, `- **信任感**：${stagePatch.trust}`)
  }
  if (note && String(note).trim()) {
    const today = new Date().toISOString().slice(0, 10)
    const entry = `- [${today}] ${String(note).trim()}`
    if (!text.includes(entry)) {
      text = `${text.trimEnd()}\n${entry}\n`
    }
  }
  writeFileAtomicSync(files.relPath, text)
  return text
}

export function listArchives(workspaceCwd, personaId) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  if (!fs.existsSync(files.archiveDir)) return []
  return fs
    .readdirSync(files.archiveDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse()
    .map((name) => {
      const full = path.join(files.archiveDir, name)
      const stat = fs.statSync(full)
      return { name, size: stat.size, updatedAt: stat.mtime.toISOString() }
    })
}

export function readArchive(workspaceCwd, personaId, filename) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const safeName = path.basename(String(filename || ''))
  if (!safeName.endsWith('.md')) return null
  const full = path.join(files.archiveDir, safeName)
  if (!fs.existsSync(full)) return null
  return fs.readFileSync(full, 'utf8')
}

export function readRoutine(workspaceCwd, personaId) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const raw = readJsonSafe(files.routinePath, DEFAULT_ROUTINE)
  return {
    ...DEFAULT_ROUTINE,
    ...(raw || {}),
    slots: Array.isArray(raw?.slots) && raw.slots.length ? raw.slots : DEFAULT_ROUTINE.slots,
  }
}

export function saveRoutine(workspaceCwd, personaId, routinePatch) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readRoutine(workspaceCwd, personaId)
  const next = {
    ...cur,
    ...(routinePatch || {}),
    slots: Array.isArray(routinePatch?.slots) && routinePatch.slots.length ? routinePatch.slots : cur.slots,
  }
  writeFileAtomicSync(files.routinePath, JSON.stringify(next, null, 2) + '\n')
  return next
}

const VALID_HHMM = /^([01]?\d|2[0-4]):([0-5]\d)$/

/** Safely update (or append) one slot in the character's 24h Life Cycle routine.json. */
export function updateRoutineSlot(workspaceCwd, personaId, patch) {
  const cur = readRoutine(workspaceCwd, personaId)
  const slots = cur.slots.map((s) => ({ ...s }))
  const slotId = String(patch?.slotId || patch?.id || '').trim()
  if (!slotId) throw new Error('slotId is required')

  const idx = slots.findIndex((s) => s.id === slotId || s.label === slotId)
  const sanitizeTime = (v, fallback) => {
    const s = String(v || '').trim()
    return VALID_HHMM.test(s) ? s.padStart(5, '0') : fallback
  }

  let updatedSlot
  if (idx >= 0) {
    const prev = slots[idx]
    updatedSlot = {
      ...prev,
      ...(patch.label !== undefined && String(patch.label).trim() ? { label: String(patch.label).trim() } : {}),
      ...(patch.icon !== undefined && String(patch.icon).trim() ? { icon: String(patch.icon).trim() } : {}),
      ...(patch.start !== undefined ? { start: sanitizeTime(patch.start, prev.start) } : {}),
      ...(patch.end !== undefined ? { end: sanitizeTime(patch.end, prev.end) } : {}),
      ...(patch.energy !== undefined ? { energy: Math.min(5, Math.max(1, Math.round(Number(patch.energy) || prev.energy))) } : {}),
      ...(patch.mood !== undefined && String(patch.mood).trim() ? { mood: String(patch.mood).trim() } : {}),
      ...(patch.activity !== undefined && String(patch.activity).trim() ? { activity: String(patch.activity).trim() } : {}),
      ...(patch.tone !== undefined && String(patch.tone).trim() ? { tone: String(patch.tone).trim() } : {}),
    }
    slots[idx] = updatedSlot
  } else {
    updatedSlot = {
      id: sanitizePersonaId(slotId),
      label: String(patch.label || slotId).trim(),
      icon: String(patch.icon || '✨').trim(),
      start: sanitizeTime(patch.start, '14:00'),
      end: sanitizeTime(patch.end, '16:00'),
      energy: Math.min(5, Math.max(1, Math.round(Number(patch.energy) || 3))),
      mood: String(patch.mood || '自在').trim(),
      activity: String(patch.activity || '按自己的节奏做喜欢的事').trim(),
      tone: String(patch.tone || '自然口语').trim(),
    }
    slots.push(updatedSlot)
  }

  const saved = saveRoutine(workspaceCwd, personaId, { slots })
  return { routine: saved, slot: updatedSlot }
}

export function readWakeupConfig(workspaceCwd, personaId) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const raw = readJsonSafe(files.wakeupPath, DEFAULT_WAKEUP)
  return {
    ...DEFAULT_WAKEUP,
    ...(raw || {}),
    dailyBeats: Array.isArray(raw?.dailyBeats) ? raw.dailyBeats : DEFAULT_WAKEUP.dailyBeats,
    firedBeatsByDate: raw?.firedBeatsByDate && typeof raw.firedBeatsByDate === 'object' ? raw.firedBeatsByDate : {},
    presenceBlockedKeywords: Array.isArray(raw?.presenceBlockedKeywords) ? raw.presenceBlockedKeywords : [],
  }
}

export function updateWakeupConfig(workspaceCwd, personaId, patch) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readWakeupConfig(workspaceCwd, personaId)
  const nextMin =
    patch?.shortFollowupMinMinutes !== undefined
      ? Math.min(120, Math.max(3, Math.round(Number(patch.shortFollowupMinMinutes) || 12)))
      : cur.shortFollowupMinMinutes
  const nextMaxRaw =
    patch?.shortFollowupMaxMinutes !== undefined
      ? Math.min(180, Math.max(3, Math.round(Number(patch.shortFollowupMaxMinutes) || 25)))
      : cur.shortFollowupMaxMinutes
  const nextMax = Math.max(nextMin, nextMaxRaw)

  const next = {
    ...cur,
    ...(patch?.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
    ...(patch?.quietStart !== undefined ? { quietStart: String(patch.quietStart).trim() } : {}),
    ...(patch?.quietEnd !== undefined ? { quietEnd: String(patch.quietEnd).trim() } : {}),
    ...(patch?.idleMinutes !== undefined ? { idleMinutes: Math.max(30, Math.round(Number(patch.idleMinutes) || 180)) } : {}),
    ...(patch?.cooldownMinutes !== undefined ? { cooldownMinutes: Math.max(15, Math.round(Number(patch.cooldownMinutes) || 240)) } : {}),
    ...(patch?.maxUnanswered !== undefined ? { maxUnanswered: Math.min(5, Math.max(1, Math.round(Number(patch.maxUnanswered) || 2))) } : {}),
    ...(Array.isArray(patch?.dailyBeats) ? { dailyBeats: patch.dailyBeats } : {}),
    ...(patch?.shortFollowupEnabled !== undefined ? { shortFollowupEnabled: Boolean(patch.shortFollowupEnabled) } : {}),
    shortFollowupMinMinutes: nextMin,
    shortFollowupMaxMinutes: nextMax,
    ...(patch?.shortFollowupChance !== undefined
      ? { shortFollowupChance: Math.min(1, Math.max(0.05, Number(patch.shortFollowupChance) || 0.65)) }
      : {}),
    ...(patch?.pendingFollowup !== undefined ? { pendingFollowup: patch.pendingFollowup } : {}),
    ...(patch?.presenceEnabled !== undefined ? { presenceEnabled: Boolean(patch.presenceEnabled) } : {}),
    ...(Array.isArray(patch?.presenceBlockedKeywords)
      ? {
          presenceBlockedKeywords: patch.presenceBlockedKeywords
            .map((k) => String(k || '').trim())
            .filter(Boolean)
            .slice(0, 40),
        }
      : {}),
  }
  writeFileAtomicSync(files.wakeupPath, JSON.stringify(next, null, 2) + '\n')
  return next
}

/** Scheme A: let the character schedule a single pending follow-up (auto-cancelled if user replies first). */
export function scheduleSelfFollowup(
  workspaceCwd,
  personaId,
  { delayMinutes = 15, reason = '', hint = '' } = {},
  now = new Date(),
) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readWakeupConfig(workspaceCwd, personaId)
  const nowDate = now instanceof Date ? now : new Date(now)
  const clampedDelay = Math.min(180, Math.max(3, Math.round(Number(delayMinutes) || 15)))
  const fireAt = new Date(nowDate.getTime() + clampedDelay * 60_000).toISOString()
  const followup = {
    id: `fu-${nowDate.getTime().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: nowDate.toISOString(),
    fireAt,
    delayMinutes: clampedDelay,
    reason: String(reason || '想过一会儿再看看你在不在').trim().slice(0, 120),
    hint: String(hint || '').trim().slice(0, 80),
  }
  const next = {
    ...cur,
    pendingFollowup: followup,
  }
  writeFileAtomicSync(files.wakeupPath, JSON.stringify(next, null, 2) + '\n')
  return { wakeup: next, followup }
}

export function recordUserInteraction(workspaceCwd, personaId, now = new Date(), { rng = Math.random } = {}) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readWakeupConfig(workspaceCwd, personaId)
  const nowDate = now instanceof Date ? now : new Date(now)
  const iso = nowDate.toISOString()
  // Avoid redundant disk writes within 10s if already reset and no pending follow-up needs cancellation
  if (
    cur.unansweredCount === 0 &&
    !cur.pendingFollowup &&
    cur.lastUserMessageAt &&
    nowDate.getTime() - Date.parse(cur.lastUserMessageAt) < 10_000
  ) {
    return cur
  }
  const next = {
    ...cur,
    previousUserMessageAt: cur.lastUserMessageAt || cur.previousUserMessageAt || null,
    lastUserMessageAt: iso,
    unansweredCount: 0,
    // Auto-cancel any pending self-scheduled follow-up since the user already replied!
    pendingFollowup: null,
    // Pre-roll Scheme B short after-chat nudge once for this human message
    shortFollowupNextAt: planShortFollowupAt(cur, nowDate, rng),
  }
  writeFileAtomicSync(files.wakeupPath, JSON.stringify(next, null, 2) + '\n')
  return next
}

export function recordWakeupFired(
  workspaceCwd,
  personaId,
  { beatId = null, kind = null, countAsUnanswered = true, timeZone = null } = {},
  now = new Date(),
) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readWakeupConfig(workspaceCwd, personaId)
  const tz = timeZone || readRoutine(workspaceCwd, personaId).timezone
  const today = getLocalDateKey(now, tz)
  const firedMap = { ...(cur.firedBeatsByDate || {}) }
  // Prune date keys older than 7 days
  for (const k of Object.keys(firedMap)) {
    if (k !== today && now.getTime() - Date.parse(k) > 7 * 86_400_000) {
      delete firedMap[k]
    }
  }
  if (beatId) {
    const arr = Array.isArray(firedMap[today]) ? [...firedMap[today]] : []
    if (!arr.includes(beatId)) arr.push(beatId)
    firedMap[today] = arr
  }
  const next = {
    ...cur,
    lastWakeupAt: now.toISOString(),
    unansweredCount: countAsUnanswered ? (Number(cur.unansweredCount) || 0) + 1 : Number(cur.unansweredCount) || 0,
    firedBeatsByDate: firedMap,
    ...(kind === 'self-followup' ? { pendingFollowup: null } : {}),
    ...(kind === 'short-followup'
      ? { shortFollowupDoneForMsgAt: cur.lastUserMessageAt || now.toISOString(), shortFollowupNextAt: null }
      : {}),
  }
  writeFileAtomicSync(files.wakeupPath, JSON.stringify(next, null, 2) + '\n')
  return next
}

export function readRecentHandoff(workspaceCwd, personaId) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  if (!fs.existsSync(files.handoffPath)) return ''
  return fs.readFileSync(files.handoffPath, 'utf8').trim()
}

export function saveRecentHandoff(workspaceCwd, personaId, content) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const text = String(content || '').trim()
  if (!text) {
    try { fs.unlinkSync(files.handoffPath) } catch {}
    return ''
  }
  writeFileAtomicSync(files.handoffPath, text + '\n')
  return text
}

export function readFullPersonaBundle(workspaceCwd, personaId, now = new Date()) {
  const { config, personaId: resolvedId } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const files = ensurePersonaFiles(workspaceCwd, resolvedId)
  const personaRaw = fs.readFileSync(files.personaPath, 'utf8')
  const persona = parsePersonaMarkdown(personaRaw, resolvedId)
  const routine = readRoutine(workspaceCwd, resolvedId)
  const tz = normalizeTimeZone(routine.timezone)
  const wakeup = readWakeupConfig(workspaceCwd, resolvedId)
  const nowDate = now instanceof Date ? now : new Date(now)
  const rawState = computeEffectiveState(readJsonSafe(files.statePath, createInitialState()), nowDate.getTime())
  const state = blendStateWithLifeCycle(rawState, routine, nowDate)
  const clock = {
    ...getZonedDateParts(nowDate, tz),
    lastUserMessageAt: wakeup.lastUserMessageAt || null,
    lastUserGapText: describeTimeGap(wakeup.lastUserMessageAt, nowDate, tz),
  }
  const presence = wakeup.presenceEnabled
    ? getFilteredCachedPresence({
        blockedKeywords: wakeup.presenceBlockedKeywords,
        nowMs: nowDate.getTime(),
      })
    : null
  const relationship = fs.readFileSync(files.relPath, 'utf8')
  const coreMemory = fs.readFileSync(files.corePath, 'utf8')
  const episodes = readEpisodes(workspaceCwd, resolvedId, config, nowDate.getTime())
  const archives = listArchives(workspaceCwd, resolvedId)
  const sharedPath = path.join(getCompanionRoot(workspaceCwd), 'shared', 'about_user.md')
  const sharedUser = fs.existsSync(sharedPath) ? fs.readFileSync(sharedPath, 'utf8') : ''

  return {
    workspaceCwd,
    personaId: resolvedId,
    config,
    persona,
    state,
    clock,
    presence,
    routine: { ...routine, timezone: tz },
    wakeup,
    relationship,
    coreMemory,
    episodes,
    archives,
    sharedUser,
    personas: listPersonas(workspaceCwd),
  }
}

export function updatePersonaState(workspaceCwd, personaId, patch) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cur = readJsonSafe(files.statePath, createInitialState())
  const next = {
    ...cur,
    ...(patch.mood !== undefined ? { mood: String(patch.mood).trim() } : {}),
    ...(patch.intensity !== undefined ? { intensity: Math.min(5, Math.max(1, Math.round(Number(patch.intensity) || 2))) } : {}),
    ...(patch.reason !== undefined ? { reason: String(patch.reason).trim() } : {}),
    ...(patch.activity !== undefined ? { activity: String(patch.activity).trim() } : {}),
    ...(patch.innerThought !== undefined ? { innerThought: String(patch.innerThought).trim() } : {}),
    ...(patch.baselineMood !== undefined ? { baselineMood: String(patch.baselineMood).trim() } : {}),
    updatedAt: new Date().toISOString(),
  }
  writeFileAtomicSync(files.statePath, JSON.stringify(next, null, 2) + '\n')
  return computeEffectiveState(next)
}

export function savePersonaMarkdown(workspaceCwd, personaId, content) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  writeFileAtomicSync(files.personaPath, String(content || ''))
  return parsePersonaMarkdown(String(content || ''), files.id)
}

export function saveCoreMemory(workspaceCwd, personaId, content) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  writeFileAtomicSync(files.corePath, String(content || ''))
  return String(content || '')
}

export function saveRelationship(workspaceCwd, personaId, content) {
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  writeFileAtomicSync(files.relPath, String(content || ''))
  return String(content || '')
}

/** Persist session -> persona bindings across DSH restarts. */
export function loadBindings() {
  return readJsonSafe(getBindingsFile(), {})
}

export function getSessionBinding(sessionId) {
  if (!sessionId) return null
  const all = loadBindings()
  return all[sessionId] || null
}

export function setSessionBinding(sessionId, binding) {
  if (!sessionId) return
  const all = loadBindings()
  if (!binding) {
    delete all[sessionId]
  } else {
    all[sessionId] = { ...binding, updatedAt: new Date().toISOString() }
  }
  writeFileAtomicSync(getBindingsFile(), JSON.stringify(all, null, 2) + '\n')
}

/**
 * Build the compact, per-turn real-time clock & live-state context.
 * Registered via DSH `ctx.systemPrompt.context({ required: true })` so the model always
 * perceives exact local time, weekday, circadian slot, and real conversation gap WITHOUT
 * rewriting the cached static system prompt every minute.
 */
export function buildCompanionRuntimeContext(
  workspaceCwd,
  personaId,
  { now = new Date(), previousUserMessageAt = undefined, unansweredBeforeReply = undefined, presence = undefined } = {},
) {
  const nowDate = now instanceof Date ? now : new Date(now)
  const bundle = readFullPersonaBundle(workspaceCwd, personaId, nowDate)
  const { state, clock, wakeup } = bundle
  const lifeSlot = state.lifeSlot || {}
  const prevTs = previousUserMessageAt !== undefined ? previousUserMessageAt : wakeup?.lastUserMessageAt
  const gapText = describeTimeGap(prevTs, nowDate, clock.timeZone)
  const unansweredCount =
    unansweredBeforeReply !== undefined ? Number(unansweredBeforeReply) || 0 : Number(wakeup?.unansweredCount) || 0
  const effectivePresence = wakeup?.presenceEnabled ? (presence !== undefined ? presence : bundle.presence) : null

  const lines = [
    '## 此刻实时时间与状态（仅作内心语境，勿机械报时或暴露字段名）',
    `- 当前真实时间：${clock.formatted}`,
    `- 距上次对方说话：${gapText}`,
    `- 当前生活时段：${lifeSlot.icon || ''} ${lifeSlot.label || '日常'}（${lifeSlot.start || ''}-${lifeSlot.end || ''}，精力 ${lifeSlot.energy || 3}/5）`,
    `- 时段语气基调：${lifeSlot.tone || '自然口语'}`,
    `- 当前心情：${state.effectiveMood || state.mood}（强度 ${state.effectiveIntensity}/5）`,
    `- 情绪起因：${state.reason}`,
    `- 此刻在做的事：${state.effectiveActivity || state.activity}`,
    `- 没说出口的小状态：${state.innerThought}`,
  ]

  if (effectivePresence?.safeSummary && !effectivePresence.isSelfWindow) {
    lines.push(
      `- 余光留意到的电脑前台状态：对方刚才大概在${effectivePresence.safeSummary}（仅作自然生活感参考，切勿逐字念出窗口名或表现得像在监控）。`,
    )
  }

  if (unansweredCount > 0) {
    lines.push(
      `- 主动等待记录：对方回复前你曾主动冒泡过 ${unansweredCount} 次，现在他终于回来了（可自然带出一点小傲娇或松口气的语气）。`,
    )
  }

  return lines.join('\n')
}

/** Assemble the clean, isolated, human-like system prompt for the model. */
export function buildCompanionSystemPrompt(
  workspaceCwd,
  personaId,
  { includeLiveState = true, now = new Date() } = {},
) {
  const nowDate = now instanceof Date ? now : new Date(now)
  const bundle = readFullPersonaBundle(workspaceCwd, personaId, nowDate)
  const { persona, relationship, coreMemory, episodes, sharedUser, config } = bundle

  // Pick top pinned (capped to avoid prompt bloat) + most recent vivid episodes
  const pinnedEps = episodes
    .filter((e) => e.clarity === 'pinned')
    .sort((a, b) => (b.salience || 0) - (a.salience || 0) || Date.parse(b.lastRecalledAt || b.createdAt) - Date.parse(a.lastRecalledAt || a.createdAt))
    .slice(0, config.maxPinnedInPrompt ?? 8)
  const vividEps = episodes
    .filter((e) => e.clarity === 'vivid')
    .sort((a, b) => Date.parse(b.lastRecalledAt || b.createdAt) - Date.parse(a.lastRecalledAt || a.createdAt))
    .slice(0, config.hotEpisodesLimit ?? 5)

  const fadedCount = episodes.filter((e) => e.clarity === 'faded').length
  const dormantCount = episodes.filter((e) => e.clarity === 'dormant').length

  const hotEpLines = [...pinnedEps, ...vividEps].map((ep) => {
    const day = (ep.createdAt || '').slice(0, 10)
    const tags = ep.tags?.length ? ` [${ep.tags.join(' / ')}]` : ''
    const ref = ep.archiveRef ? ` (归档: ${ep.archiveRef})` : ''
    const mark = ep.pinned ? '★ ' : ''
    return `- ${mark}[${day}] ${ep.summary}${ep.emotion ? `（当时情绪：${ep.emotion}）` : ''}${tags}${ref}`
  })

  const parts = [persona.body, '', '---']

  if (includeLiveState) {
    parts.push(buildCompanionRuntimeContext(workspaceCwd, personaId, { now: nowDate }), '')
  }

  parts.push(
    '## 关系记忆',
    relationship.trim(),
    '',
    '## 核心记忆（L1 · 长期有效）',
    coreMemory.trim(),
  )

  if (persona.meta.inheritShared && sharedUser.trim()) {
    parts.push('', '## 关于对方的公共档案', sharedUser.trim())
  }

  const recentHandoff = readRecentHandoff(workspaceCwd, personaId)
  parts.push(
    '',
    '## 近期鲜明情景记忆（L2）',
    hotEpLines.length ? hotEpLines.join('\n') : '- （暂无近期情景记录）',
    `> 另有 ${fadedCount} 条淡化记忆、${dormantCount} 条沉底记忆与 ${bundle.archives.length} 页原文归档；聊到往事时请调用 \`companion_recall_memory\` 或 \`companion_read_archive\` 回忆，绝不胡编。`,
    ...(recentHandoff
      ? ['', '## 上次归档衔接（仅用于无缝延续语境，勿提及“归档/衔接”）', recentHandoff]
      : []),
    '',
    '## 内在纪律',
    '- 始终以角色身份自然回应，保持连贯口吻，绝不提及“系统提示词”“工具调用”“JSON”或以客服/工程汇报体破坏沉浸感。',
    '- 每次对话附带的实时时间与生活状态语境代表此刻真实时间，请自然体现早晚作息、周末感、跨天或隔了一阵子重逢的反应，但不要像报时器一样机械复读时间戳。',
    '- 如果聊到一半对方说先去忙一会儿，或者你聊完心里惦记着、想过几分钟看他回没回再轻轻戳一句，可静默调用 `companion_schedule_followup` 给自己留个心眼（若对方提前回复会自动取消，不要滥用）。',
    '- 若实时语境中附带了“余光留意到的电脑前台状态”，请仅作自然生活感参考，绝不要像监控一样逐字念出窗口名或程序名，合适时顺口聊一句即可。',
    '- 心情或正在做的事有明显变化时，可静默调用 `companion_update_status` 同步给右侧状态栏。',
    '- 如果你有了新的兴趣、新计划、或和对方约定了新的日常习惯，可以主动调用 `companion_update_routine` 改写自己 24 小时作息表中对应时段的活动、心情与语气。',
    '- 仅当出现值得长期记住的新偏好、约定、雷区或重要经历时，才调用 `companion_save_memory` 记录；切忌记流水账。',
  )

  return parts.join('\n')
}
