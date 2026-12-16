import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  deleteEpisode,
  ensureWorkspaceCompanion,
  getSessionBinding,
  listPersonas,
  readArchive,
  readFullPersonaBundle,
  sanitizePersonaId,
  saveCoreMemory,
  savePersonaMarkdown,
  saveRelationship,
  setSessionBinding,
  updateEpisode,
  updatePersonaState,
} from './store.js'
import { archiveAndConsolidateSession } from './archiver.js'

export const name = 'dsh-persona-companion'

const ROUTE_PREFIX = '/dsh-persona'

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(data))
}

function defaultWorkspaceCwd() {
  return path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace')
}

function resolveSessionContext(ctx, sessionId) {
  const binding = getSessionBinding(sessionId)
  let agent = null
  let session = null

  try {
    const agents = ctx.get?.('agents') || ctx.agents
    if (agents && typeof agents.get === 'function') {
      agent = agents.get(sessionId) || null
    } else if (agents && typeof agents.list === 'function') {
      agent = Array.from(agents.list()).find((a) => a?.session?.id === sessionId || a?.id === sessionId) || null
    }
    session = agent?.session || null
  } catch {}

  if (!session) {
    try {
      const sessions = ctx.get?.('sessions') || ctx.sessions
      if (sessions && typeof sessions.get === 'function') {
        session = sessions.get(sessionId) || null
      }
    } catch {}
  }

  const presetId = session?.agentPreset || session?.header?.agentPreset || null
  const cwd = binding?.cwd || session?.cwd || session?.header?.cwd || defaultWorkspaceCwd()
  const isCompanionPreset = presetId === 'companion'
  const active = Boolean(isCompanionPreset || binding)
  const personaId = binding?.personaId || null

  return { active, agent, session, cwd, personaId, presetId, binding }
}

/**
 * Root Host Plugin:
 * - Registers HTTP API under `/dsh-persona/*` for the right-sidebar Session Panel UI
 * - Registers global `/persona` command (with guardrail on non-companion sessions)
 */
export function apply(root) {
  // Track live companion sessions automatically if agents service is available
  root.inject?.(['commands'], (ctx) => {
    ctx.commands.register({
      name: 'persona',
      description: '查看当前会话的陪伴人设状态（建议新建「陪伴模式」会话以获得完全隔离的系统提示词）',
      input: { hint: '[list]' },
      handler: ({ agent, rawInput }) => {
        const cwd = agent?.session?.cwd || agent?.session?.header?.cwd || defaultWorkspaceCwd()
        const personas = listPersonas(cwd)
        const listText = personas.map((p) => `- ${p.id}（${p.name}）：${p.tagline || '无简介'}`).join('\n')
        const arg = String(rawInput || '').trim()
        if (arg === 'list') {
          return { kind: 'success', text: `当前工作区可用角色卡：\n${listText}` }
        }
        return {
          kind: 'success',
          text:
            `当前会话不是「陪伴模式」预设。为避免与编程工程系统提示词串台，请在新建会话时点击模式下拉栏选择「陪伴模式」，即可获得完全隔离的纯净系统提示词与右侧角色状态面板。\n\n当前工作区已有角色卡：\n${listText}`,
        }
      },
    })
  })

  // Register HTTP endpoints on DSH's built-in webServer (forwarded automatically on Desktop `dsh-app://app/`!)
  root.inject?.(['webServer'], (ctx) => {
    const unregister = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: async (req, res) => {
        try {
          const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
          const relPath = parsedUrl.pathname.startsWith(ROUTE_PREFIX)
            ? parsedUrl.pathname.slice(ROUTE_PREFIX.length) || '/'
            : parsedUrl.pathname
          const method = (req.method || 'GET').toUpperCase()

          if (relPath === '/health' && method === 'GET') {
            return sendJson(res, 200, { ok: true, plugin: name })
          }

          // Match /session/:sessionId[/...]
          const m = relPath.match(/^\/session\/([^/]+)(?:\/(.*))?$/)
          if (!m) {
            return sendJson(res, 404, { error: 'Not found' })
          }
          const sessionId = decodeURIComponent(m[1])
          const sub = m[2] || ''
          const info = resolveSessionContext(ctx, sessionId)

          // GET /session/:sessionId
          if (!sub && method === 'GET') {
            if (!info.active) {
              return sendJson(res, 200, { active: false, sessionId })
            }
            const ensured = ensureWorkspaceCompanion(info.cwd, info.personaId)
            if (!info.binding) {
              setSessionBinding(sessionId, { cwd: info.cwd, personaId: ensured.personaId, mode: 'companion' })
            }
            const bundle = readFullPersonaBundle(info.cwd, ensured.personaId)
            return sendJson(res, 200, { active: true, sessionId, bundle })
          }

          if (!info.active && sub !== 'activate') {
            return sendJson(res, 400, { error: 'Session is not in companion mode' })
          }

          const ensured = ensureWorkspaceCompanion(info.cwd, info.personaId)
          const cwd = info.cwd
          const personaId = ensured.personaId

          // POST /session/:sessionId/activate -> switch or create persona
          if (sub === 'activate' && method === 'POST') {
            const body = await readRequestBody(req)
            const nextId = sanitizePersonaId(body.personaId || personaId)
            ensureWorkspaceCompanion(cwd, nextId)
            setSessionBinding(sessionId, { cwd, personaId: nextId, mode: 'companion' })
            return sendJson(res, 200, { active: true, sessionId, bundle: readFullPersonaBundle(cwd, nextId) })
          }

          // POST /session/:sessionId/persona -> save persona.md
          if (sub === 'persona' && method === 'POST') {
            const body = await readRequestBody(req)
            savePersonaMarkdown(cwd, personaId, body.content ?? '')
            return sendJson(res, 200, { ok: true, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/state -> update state.json
          if (sub === 'state' && method === 'POST') {
            const body = await readRequestBody(req)
            const state = updatePersonaState(cwd, personaId, body)
            return sendJson(res, 200, { ok: true, state, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/core -> save L1 core.md
          if (sub === 'core' && method === 'POST') {
            const body = await readRequestBody(req)
            saveCoreMemory(cwd, personaId, body.content ?? '')
            return sendJson(res, 200, { ok: true, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/relationship -> save relationship.md
          if (sub === 'relationship' && method === 'POST') {
            const body = await readRequestBody(req)
            saveRelationship(cwd, personaId, body.content ?? '')
            return sendJson(res, 200, { ok: true, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/episodes -> add L2 episode
          if (sub === 'episodes' && method === 'POST') {
            const body = await readRequestBody(req)
            const episode = addEpisode(cwd, personaId, body)
            return sendJson(res, 200, { ok: true, episode, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // PATCH/DELETE /session/:sessionId/episodes/:epId
          const epMatch = sub.match(/^episodes\/([^/]+)$/)
          if (epMatch) {
            const epId = decodeURIComponent(epMatch[1])
            if (method === 'PATCH') {
              const body = await readRequestBody(req)
              const updated = updateEpisode(cwd, personaId, epId, body)
              if (!updated) return sendJson(res, 404, { error: 'Episode not found' })
              return sendJson(res, 200, { ok: true, episode: updated, bundle: readFullPersonaBundle(cwd, personaId) })
            }
            if (method === 'DELETE') {
              const ok = deleteEpisode(cwd, personaId, epId)
              return sendJson(res, ok ? 200 : 404, { ok, bundle: readFullPersonaBundle(cwd, personaId) })
            }
          }

          // GET /session/:sessionId/archive/:filename
          const archMatch = sub.match(/^archive\/([^/]+)$/)
          if (archMatch && method === 'GET') {
            const filename = decodeURIComponent(archMatch[1])
            const content = readArchive(cwd, personaId, filename)
            if (content === null) return sendJson(res, 404, { error: 'Archive not found' })
            return sendJson(res, 200, { ok: true, filename, content })
          }

          // POST /session/:sessionId/compact -> archive L3 + consolidate L1/L2 + run DSH compaction
          if (sub === 'compact' && method === 'POST') {
            const bundle = readFullPersonaBundle(cwd, personaId)
            const archiveResult = archiveAndConsolidateSession({
              workspaceCwd: cwd,
              personaId,
              personaName: bundle.persona.meta.name,
              session: info.session,
              reason: 'sidebar-button',
            })
            let compacted = false
            let compactError = null
            try {
              const compaction = info.agent?.ctx?.get?.('compaction') || info.agent?.ctx?.compaction
              if (compaction && typeof compaction.compactNow === 'function' && info.agent) {
                const ac = new AbortController()
                const resComp = await compaction.compactNow(info.agent, ac.signal)
                compacted = Boolean(resComp)
              }
            } catch (err) {
              compactError = err?.message || String(err)
            }
            return sendJson(res, 200, {
              ok: true,
              archiveResult,
              compacted,
              compactError,
              bundle: readFullPersonaBundle(cwd, personaId),
            })
          }

          return sendJson(res, 404, { error: 'Unknown endpoint' })
        } catch (err) {
          return sendJson(res, 500, { error: err?.message || String(err) })
        }
      },
    })

    ctx.effect(() => () => {
      try { unregister?.() } catch {}
    })
  })
}
