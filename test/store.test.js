import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  appendCoreMemory,
  appendRelationshipMilestone,
  buildCompanionSystemPrompt,
  computeEffectiveState,
  computeEpisodeClarity,
  deleteEpisode,
  ensureWorkspaceCompanion,
  listPersonas,
  readArchive,
  readFullPersonaBundle,
  recallMemories,
  updateEpisode,
  updatePersonaState,
} from '../src/store.js'
import { archiveAndConsolidateSession } from '../src/archiver.js'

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
