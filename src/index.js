import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  addEpisode,
  deleteEpisode,
  ensureWorkspaceCompanion,
  findPersonaAvatarFile,
  getPersonaDir,
  getPluginHomeDir,
  getSessionBinding,
  listPersonas,
  loadBindings,
  loadPetsRegistry,
  readArchive,
  readFullPersonaBundle,
  readWakeupConfig,
  recordWakeupFired,
  removePetBinding,
  sanitizePersonaId,
  saveCoreMemory,
  savePersonaAvatarDataUrl,
  savePersonaMarkdown,
  saveRelationship,
  saveRoutine,
  setSessionBinding,
  updateEpisode,
  updatePersonaState,
  updateWakeupConfig,
  upsertPetBinding,
} from './store.js'
import { archiveAndConsolidateSession, extractTextFromContent } from './archiver.js'
import {
  buildProactiveWakeupPrompt,
  evaluateWakeupEligibility,
  resolveCurrentLifeSlot,
} from './lifecycle.js'

export const name = 'dsh-persona-companion'

const ROUTE_PREFIX = '/dsh-persona'

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > 6 * 1024 * 1024) {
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

function getLatestAssistantReply(ctx, sessionId) {
  try {
    const info = resolveSessionContext(ctx, sessionId)
    const sess = info.session
    if (!sess) return null
    const evs = typeof sess.events === 'function' ? Array.from(sess.events()) : []
    for (let i = evs.length - 1; i >= 0; i--) {
      const ev = evs[i]
      if (ev?.type === 'assistant/message') {
        const txt = extractTextFromContent(ev.data?.content ?? ev.data?.message?.content)
        if (txt) {
          return { text: txt, time: ev.time || null, seq: ev.seq ?? null }
        }
      }
    }
  } catch {}
  return null
}

function enrichPetsList(ctx) {
  const pets = loadPetsRegistry()
  const out = []
  for (const pet of pets) {
    if (!pet.cwd || !pet.sessionId) continue
    try {
      const bundle = readFullPersonaBundle(pet.cwd, pet.personaId)
      const avatarPath = findPersonaAvatarFile(pet.cwd, bundle.personaId)
      const latestReply = getLatestAssistantReply(ctx, pet.sessionId)
      const webmClips = listAvailableWebmClips(pet.cwd, bundle.personaId)
      out.push({
        ...pet,
        personaId: bundle.personaId,
        name: bundle.persona.meta.name,
        nickname: bundle.persona.meta.nickname,
        emoji: bundle.persona.meta.avatar || '🌙',
        hasCustomAvatar: Boolean(avatarPath),
        hasWebmPack: webmClips.length > 0,
        avatarUrl: avatarPath ? `/dsh-persona/pet-avatar/${encodeURIComponent(pet.id)}?t=${Math.floor(fs.statSync(avatarPath).mtimeMs)}` : null,
        mood: bundle.state.effectiveMood || bundle.state.mood,
        intensity: bundle.state.effectiveIntensity || bundle.state.intensity || 2,
        activity: bundle.state.effectiveActivity || bundle.state.activity,
        innerThought: bundle.state.innerThought,
        lifeSlot: bundle.state.lifeSlot || null,
        latestReply,
      })
    } catch {
      // Skip broken pet entries gracefully
    }
  }
  return out
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webm': 'video/webm',
}

/** Locate available transparent VP9-alpha .webm animation directories (persona-local first, then local dsh-pet packs). */
function resolveWebmDirs(workspaceCwd, personaId) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const candidates = [
    workspaceCwd && personaId ? path.join(getPersonaDir(workspaceCwd, personaId), 'webm') : null,
    path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-pet', 'assets', 'webm'),
    path.join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-pet', 'assets', 'webm'),
    'D:\\dsh-desktoppet\\大肥鱼桌宠\\dsh-pet\\assets\\webm',
  ].filter(Boolean)
  return candidates.filter((dir) => {
    try {
      return fs.existsSync(dir) && fs.statSync(dir).isDirectory()
    } catch {
      return false
    }
  })
}

function findWebmFile(workspaceCwd, personaId, clipName) {
  const safeName = path.basename(String(clipName || ''))
  if (!safeName.endsWith('.webm')) return null
  for (const dir of resolveWebmDirs(workspaceCwd, personaId)) {
    const full = path.join(dir, safeName)
    if (fs.existsSync(full)) return full
  }
  return null
}

function listAvailableWebmClips(workspaceCwd, personaId) {
  const set = new Set()
  for (const dir of resolveWebmDirs(workspaceCwd, personaId)) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.webm')) set.add(f)
      }
    } catch {}
  }
  return Array.from(set)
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

  // Zero-token 60s Host Heartbeat: checks companion sessions with proactive wake-up enabled
  // and delegates actual message delivery to DSH's official `ctx.schedule` service.
  root.inject?.(['schedule'], (ctx) => {
    let runningTick = false

    async function runHeartbeatTick() {
      if (runningTick) return
      runningTick = true
      try {
        const bindings = loadBindings()
        const now = new Date()
        for (const [sessionId, binding] of Object.entries(bindings)) {
          if (!binding || binding.mode !== 'companion' || !binding.cwd || !binding.personaId) continue
          let wakeup
          try {
            wakeup = readWakeupConfig(binding.cwd, binding.personaId)
          } catch {
            continue
          }
          const decision = evaluateWakeupEligibility(wakeup, now)
          if (!decision.shouldWake) continue

          const bundle = readFullPersonaBundle(binding.cwd, binding.personaId)
          const lifeSlot = resolveCurrentLifeSlot(bundle.routine, now)
          const prompt = buildProactiveWakeupPrompt({
            personaName: bundle.persona.meta.name,
            lifeSlot,
            wakeup,
            kind: decision.kind,
            beat: decision.beat,
          })

          // Record before scheduling so a rapid re-tick never double-fires
          recordWakeupFired(
            binding.cwd,
            binding.personaId,
            { beatId: decision.beat?.id || null, countAsUnanswered: true },
            now,
          )
          try {
            await ctx.schedule.create(
              {
                title: `${bundle.persona.meta.name} · ${decision.beat?.label || '主动冒泡'}`,
                prompt,
                timing: { kind: 'after', afterSeconds: 1 },
                target: { kind: 'session', sessionId },
              },
              sessionId,
            )
          } catch {
            // Session might have been deleted or archived; ignore silently
          }
        }
      } finally {
        runningTick = false
      }
    }

    const timer = setInterval(() => {
      void runHeartbeatTick()
    }, 60_000)

    ctx.effect(() => () => {
      clearInterval(timer)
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

          // === Multi-Pet Overlay Endpoints (each pet bound to one real companion session) ===
          if (relPath === '/pets' && method === 'GET') {
            return sendJson(res, 200, { ok: true, pets: enrichPetsList(ctx) })
          }

          if (relPath === '/pets' && method === 'POST') {
            const body = await readRequestBody(req)
            const pet = upsertPetBinding(body)
            return sendJson(res, 200, { ok: true, pet, pets: enrichPetsList(ctx) })
          }

          const petAvatarMatch = relPath.match(/^\/pet-avatar\/([^/]+)$/)
          if (petAvatarMatch && method === 'GET') {
            const petId = decodeURIComponent(petAvatarMatch[1])
            const pet = loadPetsRegistry().find((p) => p.id === petId || p.sessionId === petId)
            if (!pet) return sendJson(res, 404, { error: 'Pet not found' })
            const avatarPath = findPersonaAvatarFile(pet.cwd, pet.personaId)
            if (!avatarPath) return sendJson(res, 404, { error: 'No custom avatar' })
            const ext = path.extname(avatarPath).toLowerCase()
            res.writeHead(200, {
              'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
              'Cache-Control': 'no-store',
            })
            res.end(fs.readFileSync(avatarPath))
            return
          }

          // Stream transparent VP9-alpha .webm animation clip for a pet
          const petWebmMatch = relPath.match(/^\/pet-webm\/([^/]+)\/(.+)$/)
          if (petWebmMatch && method === 'GET') {
            const petId = decodeURIComponent(petWebmMatch[1])
            const clipName = decodeURIComponent(petWebmMatch[2])
            const pet = loadPetsRegistry().find((p) => p.id === petId || p.sessionId === petId)
            if (!pet) return sendJson(res, 404, { error: 'Pet not found' })
            const fullPath = findWebmFile(pet.cwd, pet.personaId, clipName)
            if (!fullPath) return sendJson(res, 404, { error: 'Clip not found' })
            const stat = fs.statSync(fullPath)
            res.writeHead(200, {
              'Content-Type': 'video/webm',
              'Content-Length': stat.size,
              'Cache-Control': 'public, max-age=3600',
            })
            fs.createReadStream(fullPath).pipe(res)
            return
          }

          const petSubMatch = relPath.match(/^\/pets\/([^/]+)(?:\/(.*))?$/)
          if (petSubMatch) {
            const petId = decodeURIComponent(petSubMatch[1])
            const petSub = petSubMatch[2] || ''
            const pet = loadPetsRegistry().find((p) => p.id === petId || p.sessionId === petId)

            if (!petSub && method === 'DELETE') {
              removePetBinding(petId)
              return sendJson(res, 200, { ok: true, pets: enrichPetsList(ctx) })
            }
            if (!pet) return sendJson(res, 404, { error: 'Pet not found' })

            if (!petSub && method === 'PATCH') {
              const body = await readRequestBody(req)
              const updated = upsertPetBinding({ ...pet, ...body, id: pet.id, sessionId: pet.sessionId })
              return sendJson(res, 200, { ok: true, pet: updated, pets: enrichPetsList(ctx) })
            }

            if (petSub === 'avatar' && method === 'POST') {
              const body = await readRequestBody(req)
              savePersonaAvatarDataUrl(pet.cwd, pet.personaId, body.dataUrl)
              return sendJson(res, 200, { ok: true, pets: enrichPetsList(ctx) })
            }

            if (petSub === 'chat' && method === 'POST') {
              const body = await readRequestBody(req)
              const text = String(body.text || '').trim()
              if (!text) return sendJson(res, 400, { error: '消息不能为空' })

              // Route directly into the pet's bound real DSH companion session!
              const controller = root.get?.('sessionController') || ctx.get?.('sessionController') || root.sessionController || ctx.sessionController
              if (controller && typeof controller.prompt === 'function') {
                const ac = new AbortController()
                await controller.prompt(
                  {
                    requestId: `pet-${crypto.randomUUID()}`,
                    sessionId: pet.sessionId,
                    mode: 'queue',
                    content: [{ type: 'text', text }],
                  },
                  ac.signal,
                )
                return sendJson(res, 200, { ok: true, deliveredVia: 'sessionController', sessionId: pet.sessionId })
              }

              // Fallback via DSH schedule immediate delivery
              const schedule = root.get?.('schedule') || ctx.get?.('schedule') || root.schedule || ctx.schedule
              if (schedule && typeof schedule.create === 'function') {
                await schedule.create(
                  {
                    title: '桌宠快捷对话',
                    prompt: text,
                    timing: { kind: 'after', afterSeconds: 1 },
                    target: { kind: 'session', sessionId: pet.sessionId },
                  },
                  pet.sessionId,
                )
                return sendJson(res, 200, { ok: true, deliveredVia: 'schedule', sessionId: pet.sessionId })
              }
              return sendJson(res, 503, { error: '当前宿主未提供 sessionController 或 schedule 服务' })
            }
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
            const petEntry = loadPetsRegistry().find((p) => p.sessionId === sessionId) || null
            return sendJson(res, 200, { active: true, sessionId, bundle, pet: petEntry })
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

          // POST /session/:sessionId/routine -> save Life Cycle routine.json
          if (sub === 'routine' && method === 'POST') {
            const body = await readRequestBody(req)
            const routine = saveRoutine(cwd, personaId, body)
            return sendJson(res, 200, { ok: true, routine, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/wakeup -> update proactive wake-up settings
          if (sub === 'wakeup' && method === 'POST') {
            const body = await readRequestBody(req)
            const wakeup = updateWakeupConfig(cwd, personaId, body)
            return sendJson(res, 200, { ok: true, wakeup, bundle: readFullPersonaBundle(cwd, personaId) })
          }

          // POST /session/:sessionId/wakeup/trigger -> trigger one immediate proactive wake-up via DSH schedule
          if (sub === 'wakeup/trigger' && method === 'POST') {
            const schedule = root.get?.('schedule') || ctx.get?.('schedule') || root.schedule || ctx.schedule
            if (!schedule || typeof schedule.create !== 'function') {
              return sendJson(res, 503, { error: 'DSH 定时调度服务（schedule）当前不可用' })
            }
            const bundle = readFullPersonaBundle(cwd, personaId)
            const lifeSlot = resolveCurrentLifeSlot(bundle.routine)
            const prompt = buildProactiveWakeupPrompt({
              personaName: bundle.persona.meta.name,
              lifeSlot,
              wakeup: bundle.wakeup,
              kind: 'manual-test',
            })
            await schedule.create(
              {
                title: `${bundle.persona.meta.name} · 主动冒泡`,
                prompt,
                timing: { kind: 'after', afterSeconds: 1 },
                target: { kind: 'session', sessionId },
              },
              sessionId,
            )
            recordWakeupFired(cwd, personaId, { countAsUnanswered: false })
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
