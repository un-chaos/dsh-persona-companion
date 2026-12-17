import fs from 'node:fs'
import path from 'node:path'
import {
  addEpisode,
  appendCoreMemory,
  ensurePersonaFiles,
  ensureWorkspaceCompanion,
  readEpisodes,
  readJsonSafe,
  saveRecentHandoff,
  writeFileAtomicSync,
} from './store.js'

/** Extract readable plain text from DSH message content blocks or strings. */
export function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const chunks = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      chunks.push(block.text)
    } else if (block.type === 'image') {
      chunks.push('[图片]')
    } else if (block.type === 'file') {
      chunks.push(`[文件: ${block.name || block.path || 'attachment'}]`)
    }
  }
  return chunks.join('\n').trim()
}

/** Extract clean conversational turns (human + assistant text) from a DSH Session. */
export function extractSessionTurns(session, afterSeq = -1) {
  if (!session) return { turns: [], maxSeq: afterSeq }
  let rawEvents = []
  try {
    if (typeof session.events === 'function') {
      rawEvents = Array.from(session.events())
    } else if (Array.isArray(session.events)) {
      rawEvents = session.events
    } else if (typeof session.snapshot === 'function') {
      const snap = session.snapshot()
      rawEvents = Array.isArray(snap?.events) ? snap.events : []
    }
  } catch {
    rawEvents = []
  }

  const turns = []
  let maxSeq = afterSeq

  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue
    const seq = typeof ev.seq === 'number' ? ev.seq : -1
    if (seq <= afterSeq) continue
    if (seq > maxSeq) maxSeq = seq

    if (ev.type === 'user/message') {
      const srcKind = ev.data?.source?.kind
      // Only archive genuine human turns, skip internal system injections
      if (srcKind && srcKind !== 'user') continue
      const text = extractTextFromContent(ev.data?.content)
      if (text) {
        turns.push({
          seq,
          role: 'user',
          time: ev.time || Date.now(),
          text,
        })
      }
    } else if (ev.type === 'assistant/message') {
      const text = extractTextFromContent(ev.data?.content ?? ev.data?.message?.content)
      if (text) {
        turns.push({
          seq,
          role: 'assistant',
          time: ev.time || Date.now(),
          text,
        })
      }
    }
  }

  return { turns, maxSeq }
}

function getCheckpointPath(archiveDir) {
  return path.join(archiveDir, '.checkpoint.json')
}

function nextArchiveFilename(archiveDir, dateStr) {
  const existing = fs.existsSync(archiveDir)
    ? fs.readdirSync(archiveDir).filter((f) => /^page-\d+_.*\.md$/.test(f))
    : []
  let maxNum = 0
  for (const name of existing) {
    const m = name.match(/^page-(\d+)_/)
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10))
  }
  const num = String(maxNum + 1).padStart(3, '0')
  return `page-${num}_${dateStr}.md`
}

/** Deterministic fallback episode summary when LLM summarizer is unavailable. */
function buildFallbackEpisodeSummary(turns, personaName) {
  const userMsgs = turns.filter((t) => t.role === 'user').map((t) => t.text.replace(/\s+/g, ' '))
  const first = (userMsgs[0] || '').slice(0, 48)
  const last = (userMsgs[userMsgs.length - 1] || '').slice(0, 48)
  if (!userMsgs.length) return `与${personaName}的一段对话归档（共 ${turns.length} 条消息）。`
  if (userMsgs.length === 1) return `聊到了「${first}${userMsgs[0].length > 48 ? '…' : ''}」（共 ${turns.length} 条互动）。`
  return `从「${first}${userMsgs[0].length > 48 ? '…' : ''}」聊到「${last}${userMsgs[userMsgs.length - 1].length > 48 ? '…' : ''}」（共 ${turns.length} 条互动）。`
}

/**
 * Archive unarchived turns to L3 `archive/page-NNN_YYYY-MM-DD.md` and run
 * L1/L2 memory consolidation (promotion of repeatedly recalled high-salience memories).
 */
export function archiveAndConsolidateSession({ workspaceCwd, personaId, personaName, session, reason = 'manual-compact' }) {
  const { config } = ensureWorkspaceCompanion(workspaceCwd, personaId)
  const files = ensurePersonaFiles(workspaceCwd, personaId)
  const cpPath = getCheckpointPath(files.archiveDir)
  const checkpoints = readJsonSafe(cpPath, {})
  const sessionKey = session?.id || 'default'
  const lastSeq = typeof checkpoints[sessionKey]?.lastSeq === 'number' ? checkpoints[sessionKey].lastSeq : -1

  const { turns, maxSeq } = extractSessionTurns(session, lastSeq)
  if (turns.length === 0) {
    return { archived: false, reason: 'no-new-turns', turnsCount: 0, archiveFile: null, episode: null, promotedCount: 0 }
  }

  const now = new Date()
  const dateStr = now.toISOString().slice(0, 10)
  const filename = nextArchiveFilename(files.archiveDir, dateStr)
  const fullPath = path.join(files.archiveDir, filename)

  const header = [
    `# 对话原文归档 · ${filename.replace(/\.md$/, '')}`,
    '',
    `- **角色**：${personaName || personaId}`,
    `- **会话 ID**：\`${sessionKey}\``,
    `- **归档时间**：${now.toISOString()}`,
    `- **触发方式**：${reason}`,
    `- **收录消息数**：${turns.length}（seq ${turns[0].seq} .. ${maxSeq}）`,
    '',
    '---',
    '',
  ]

  const body = turns.map((t) => {
    const ts = new Date(t.time).toISOString().replace('T', ' ').slice(0, 19)
    const speaker = t.role === 'user' ? '你' : (personaName || '她')
    return `### ${speaker} · ${ts}\n\n${t.text}\n`
  })

  writeFileAtomicSync(fullPath, header.join('\n') + body.join('\n'))

  // Save checkpoint so next archive page only includes newer turns
  checkpoints[sessionKey] = {
    lastSeq: maxSeq,
    lastArchiveFile: filename,
    updatedAt: now.toISOString(),
  }
  writeFileAtomicSync(cpPath, JSON.stringify(checkpoints, null, 2) + '\n')

  // Create an L2 episode referencing this archive page
  const summary = buildFallbackEpisodeSummary(turns, personaName || personaId)
  const episode = addEpisode(workspaceCwd, personaId, {
    summary,
    salience: turns.length >= 12 ? 3 : 2,
    tags: ['归档翻页'],
    archiveRef: filename,
  })

  // Promote frequently recalled high-salience L2 episodes to L1 core memory
  const episodes = readEpisodes(workspaceCwd, personaId, config)
  let promotedCount = 0
  for (const ep of episodes) {
    if ((ep.recallCount >= 3 && ep.salience >= 4) || (ep.pinned && ep.salience >= 5)) {
      appendCoreMemory(workspaceCwd, personaId, ep.summary)
      promotedCount++
    }
  }

  // Also save the latest 6 verbatim turns into recent_handoff.md so seamless page resets keep conversational warmth
  const tailTurns = turns.slice(-6)
  if (tailTurns.length > 0) {
    const handoffLines = tailTurns.map((t) => {
      const speaker = t.role === 'user' ? '对方' : (personaName || '你')
      return `- ${speaker}：${t.text.replace(/\s+/g, ' ').slice(0, 300)}`
    })
    saveRecentHandoff(workspaceCwd, personaId, handoffLines.join('\n'))
  }

  return {
    archived: true,
    turnsCount: turns.length,
    archiveFile: filename,
    episode,
    promotedCount,
  }
}
