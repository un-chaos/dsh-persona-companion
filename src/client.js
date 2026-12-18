window.__ModuleLoader__.load({
  id: 'dsh-persona-companion',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    function getApiBase() {
      if (typeof document === 'undefined' || !document.baseURI) return '/dsh-persona'
      try {
        const u = new URL(document.baseURI)
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          return u.pathname.replace(/\/+$/, '') + '/dsh-persona'
        }
      } catch {}
      return '/dsh-persona'
    }

    const API_BASE = getApiBase()

    async function apiFetch(subpath, options) {
      const res = await fetch(`${API_BASE}${subpath}`, {
        cache: 'no-store',
        ...(options || {}),
        headers: {
          ...(options && options.body ? { 'content-type': 'application/json' } : {}),
          ...((options && options.headers) || {}),
        },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      return data
    }

    function renderSimpleLines(mdText) {
      return String(mdText || '')
        .split(/\r?\n/)
        .filter((l) => l.trim() && !l.trim().startsWith('# ') && !l.trim().startsWith('> '))
        .map((line, idx) => {
          const clean = line.replace(/^##\s+/, '【').replace(/^[-*]\s+/, '• ')
          const finalLine = line.startsWith('## ') ? `${clean}】` : clean
          const parts = finalLine.split(/(\*\*[^*]+\*\*)/g)
          return h(
            'div',
            { key: idx, style: { marginTop: line.startsWith('## ') ? '6px' : '2px', fontWeight: line.startsWith('## ') ? 600 : 400 } },
            parts.map((part, i) =>
              part.startsWith('**') && part.endsWith('**')
                ? h('strong', { key: i }, part.slice(2, -2))
                : part,
            ),
          )
        })
    }

    const CLARITY_LABEL = {
      pinned: { text: '刻骨铭心', bg: 'rgba(217, 79, 122, 0.16)', fg: '#d94f7a' },
      vivid: { text: '鲜明', bg: 'rgba(64, 158, 255, 0.14)', fg: '#3b82f6' },
      faded: { text: '淡化', bg: 'rgba(217, 150, 40, 0.15)', fg: '#c27803' },
      dormant: { text: '沉底', bg: 'rgba(128, 128, 128, 0.16)', fg: '#777' },
    }

    const styles = {
      wrap: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        fontSize: '12px',
        lineHeight: 1.5,
        color: 'inherit',
        paddingBottom: '6px',
      },
      card: {
        borderRadius: '10px',
        border: '1px solid rgba(128,128,128,0.22)',
        background: 'rgba(128,128,128,0.06)',
        padding: '10px',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '6px',
      },
      tabs: {
        display: 'grid',
        gridTemplateColumns: 'repeat(5, 1fr)',
        gap: '3px',
        padding: '3px',
        borderRadius: '8px',
        background: 'rgba(128,128,128,0.1)',
      },
      tabBtn: (active) => ({
        border: 'none',
        borderRadius: '6px',
        padding: '5px 2px',
        fontSize: '11px',
        fontWeight: active ? 600 : 400,
        cursor: 'pointer',
        background: active ? 'rgba(255,255,255,0.85)' : 'transparent',
        color: active ? '#2f234a' : 'inherit',
      }),
      pill: (bg, fg) => ({
        display: 'inline-block',
        padding: '1px 7px',
        borderRadius: '999px',
        fontSize: '10px',
        fontWeight: 600,
        background: bg || 'rgba(107, 75, 138, 0.14)',
        color: fg || '#7c5cbf',
      }),
      btn: (primary) => ({
        border: primary ? 'none' : '1px solid rgba(128,128,128,0.28)',
        borderRadius: '7px',
        padding: '5px 10px',
        fontSize: '11px',
        fontWeight: 500,
        cursor: 'pointer',
        background: primary ? '#6b4b8a' : 'transparent',
        color: primary ? '#fff' : 'inherit',
      }),
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '140px',
        borderRadius: '8px',
        border: '1px solid rgba(128,128,128,0.28)',
        background: 'rgba(128,128,128,0.05)',
        color: 'inherit',
        padding: '8px',
        fontSize: '11.5px',
        lineHeight: 1.5,
        fontFamily: 'inherit',
        resize: 'vertical',
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        borderRadius: '7px',
        border: '1px solid rgba(128,128,128,0.28)',
        background: 'rgba(128,128,128,0.05)',
        color: 'inherit',
        padding: '5px 8px',
        fontSize: '11.5px',
      },
      muted: { opacity: 0.72, fontSize: '11px' },
    }

    function CompanionPanelSection(props) {
      const sessionId = props && props.sessionId
      const [active, setActive] = useState(false)
      const [bundle, setBundle] = useState(null)
      const [tab, setTab] = useState('status')
      const [memSub, setMemSub] = useState('episodes')
      const [search, setSearch] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)

      // Editable drafts
      const [editingPersona, setEditingPersona] = useState(false)
      const [personaDraft, setPersonaDraft] = useState('')
      const [editingRel, setEditingRel] = useState(false)
      const [relDraft, setRelDraft] = useState('')
      const [editingCore, setEditingCore] = useState(false)
      const [coreDraft, setCoreDraft] = useState('')
      const [newEpText, setNewEpText] = useState('')
      const [newPersonaName, setNewPersonaName] = useState('')
      const [showNewPersona, setShowNewPersona] = useState(false)
      const [archivePreview, setArchivePreview] = useState(null)

      const editingAnyRef = useRef(false)
      editingAnyRef.current = editingPersona || editingRel || editingCore

      const loadSession = useCallback(
        async (silent) => {
          if (!sessionId) return
          try {
            const data = await apiFetch(`/session/${encodeURIComponent(sessionId)}`)
            if (!data.active) {
              setActive(false)
              setBundle(null)
              return
            }
            setActive(true)
            setBundle(data.bundle)
            if (!editingAnyRef.current) {
              setPersonaDraft(data.bundle.persona.raw || '')
              setRelDraft(data.bundle.relationship || '')
              setCoreDraft(data.bundle.coreMemory || '')
            }
          } catch (err) {
            if (!silent) setNotice(`读取失败：${err.message}`)
          }
        },
        [sessionId],
      )

      useEffect(() => {
        setActive(false)
        setBundle(null)
        setArchivePreview(null)
        setNotice('')
        loadSession(true)
        const timer = setInterval(() => loadSession(true), 4500)
        return () => clearInterval(timer)
      }, [loadSession])

      if (!active || !bundle) return null

      const { persona, state, clock, presence, routine, wakeup, relationship, coreMemory, episodes, archives, personas } = bundle
      const lifeSlot = state.lifeSlot || {}
      const wakeupCfg = wakeup || {}
      const liveClock = clock || {}
      const livePresence = presence || null

      const TIMEZONE_OPTIONS = [
        ['Asia/Shanghai', '北京时间 (Asia/Shanghai)'],
        ['Asia/Tokyo', '东京时间 (Asia/Tokyo)'],
        ['America/Los_Angeles', '美西时间 (America/Los_Angeles)'],
        ['America/New_York', '美东时间 (America/New_York)'],
        ['Europe/London', '伦敦时间 (Europe/London)'],
        ['UTC', 'UTC'],
      ]
      const curTz = (routine && routine.timezone) || liveClock.timeZone || 'Asia/Shanghai'
      const tzOptions = TIMEZONE_OPTIONS.some(([v]) => v === curTz)
        ? TIMEZONE_OPTIONS
        : [[curTz, curTz], ...TIMEZONE_OPTIONS]

      async function handleSwitchPersona(nextId) {
        if (!nextId) return
        setBusy(true)
        try {
          const res = await apiFetch(`/session/${encodeURIComponent(sessionId)}/activate`, {
            method: 'POST',
            body: JSON.stringify({ personaId: nextId }),
          })
          setBundle(res.bundle)
          setPersonaDraft(res.bundle.persona.raw || '')
          setRelDraft(res.bundle.relationship || '')
          setCoreDraft(res.bundle.coreMemory || '')
          setEditingPersona(false)
          setShowNewPersona(false)
          setNewPersonaName('')
          setNotice(`已切换至「${res.bundle.persona.meta.name}」`)
        } catch (err) {
          setNotice(`切换失败：${err.message}`)
        } finally {
          setBusy(false)
        }
      }

      async function handleSave(endpoint, payload, doneMsg, closeEdit) {
        setBusy(true)
        try {
          const res = await apiFetch(`/session/${encodeURIComponent(sessionId)}/${endpoint}`, {
            method: 'POST',
            body: JSON.stringify(payload),
          })
          if (res.bundle) setBundle(res.bundle)
          if (closeEdit) closeEdit(false)
          setNotice(doneMsg)
        } catch (err) {
          setNotice(`保存失败：${err.message}`)
        } finally {
          setBusy(false)
        }
      }

      async function handleTogglePin(ep) {
        try {
          const res = await apiFetch(
            `/session/${encodeURIComponent(sessionId)}/episodes/${encodeURIComponent(ep.id)}`,
            { method: 'PATCH', body: JSON.stringify({ pinned: !ep.pinned }) },
          )
          if (res.bundle) setBundle(res.bundle)
        } catch (err) {
          setNotice(`更新失败：${err.message}`)
        }
      }

      async function handleDeleteEpisode(ep) {
        try {
          const res = await apiFetch(
            `/session/${encodeURIComponent(sessionId)}/episodes/${encodeURIComponent(ep.id)}`,
            { method: 'DELETE' },
          )
          if (res.bundle) setBundle(res.bundle)
        } catch (err) {
          setNotice(`删除失败：${err.message}`)
        }
      }

      async function handleAddEpisode() {
        if (!newEpText.trim()) return
        await handleSave(
          'episodes',
          { summary: newEpText.trim(), salience: 3, tags: ['手动记录'] },
          '已记入情景日记（L2）',
        )
        setNewEpText('')
      }

      async function handleArchiveCompact() {
        setBusy(true)
        setNotice('正在归档全文并结算记忆…')
        try {
          const res = await apiFetch(`/session/${encodeURIComponent(sessionId)}/compact`, {
            method: 'POST',
            body: JSON.stringify({}),
          })
          if (res.bundle) setBundle(res.bundle)
          const ar = res.archiveResult || {}
          const msg = ar.archived
            ? `已归档 ${ar.turnsCount} 条消息 → ${ar.archiveFile}${res.compacted ? '，已完成压缩瘦身' : ''}`
            : `暂无新增对话需要归档${res.compacted ? '，已完成压缩' : ''}`
          setNotice(msg)
        } catch (err) {
          setNotice(`归档压缩失败：${err.message}`)
        } finally {
          setBusy(false)
        }
      }

      async function handleUpdateWakeup(patch, msg) {
        await handleSave('wakeup', patch, msg || '自动唤起设置已保存')
      }

      async function handleTriggerWakeupNow() {
        setBusy(true)
        setNotice('正在投递主动唤起…')
        try {
          const res = await apiFetch(`/session/${encodeURIComponent(sessionId)}/wakeup/trigger`, {
            method: 'POST',
            body: JSON.stringify({}),
          })
          if (res.bundle) setBundle(res.bundle)
          setNotice('已触发！约 1 秒后她会主动在聊天窗冒泡找你')
        } catch (err) {
          setNotice(`唤起失败：${err.message}`)
        } finally {
          setBusy(false)
        }
      }

      async function handleOpenArchive(name) {
        try {
          const res = await apiFetch(
            `/session/${encodeURIComponent(sessionId)}/archive/${encodeURIComponent(name)}`,
          )
          setArchivePreview({ name, content: res.content })
        } catch (err) {
          setNotice(`读取归档失败：${err.message}`)
        }
      }

      const filteredEpisodes = (episodes || [])
        .slice()
        .reverse()
        .filter((ep) => {
          if (!search.trim()) return true
          const q = search.trim().toLowerCase()
          return `${ep.summary} ${ep.emotion || ''} ${(ep.tags || []).join(' ')}`.toLowerCase().includes(q)
        })

      const intensityDots = '●'.repeat(state.effectiveIntensity || 2) + '○'.repeat(5 - (state.effectiveIntensity || 2))

      return h(
        'div',
        { style: styles.wrap },
        // 1. Header Character Card
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.row },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
              h('span', { style: { fontSize: '20px', lineHeight: 1 } }, persona.meta.avatar || '🌙'),
              h(
                'div',
                { style: { minWidth: 0 } },
                h(
                  'div',
                  { style: { fontWeight: 700, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                  persona.meta.name,
                  persona.meta.nickname && persona.meta.nickname !== persona.meta.name
                    ? h('span', { style: { ...styles.muted, marginLeft: '5px', fontWeight: 400 } }, `(${persona.meta.nickname})`)
                    : null,
                ),
                h(
                  'div',
                  { style: { ...styles.muted, fontSize: '10.5px' } },
                  liveClock.timeHHMM
                    ? `🕒 ${liveClock.dateKey} ${liveClock.weekdayZh} ${liveClock.timeHHMM} · ${liveClock.timeZoneLabel || curTz}`
                    : state.elapsedText
                      ? `上次动态：${state.elapsedText}`
                      : '',
                ),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: '4px', alignItems: 'center' } },
              h(
                'select',
                {
                  value: bundle.personaId,
                  disabled: busy,
                  onChange: (e) => handleSwitchPersona(e.target.value),
                  style: { ...styles.input, width: 'auto', maxWidth: '88px', padding: '3px 5px', fontSize: '11px' },
                  title: '切换角色卡',
                },
                (personas || []).map((p) => h('option', { key: p.id, value: p.id }, p.name)),
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: { ...styles.btn(false), padding: '3px 6px' },
                  onClick: () => setShowNewPersona(!showNewPersona),
                  title: '新建角色卡',
                },
                '+',
              ),
            ),
          ),
          persona.meta.tagline
            ? h('div', { style: { ...styles.muted, marginTop: '6px' } }, persona.meta.tagline)
            : null,
          showNewPersona
            ? h(
                'div',
                { style: { display: 'flex', gap: '5px', marginTop: '8px' } },
                h('input', {
                  style: styles.input,
                  placeholder: '输入新角色ID（如 xiaoyu）',
                  value: newPersonaName,
                  onChange: (e) => setNewPersonaName(e.target.value),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    disabled: busy || !newPersonaName.trim(),
                    style: styles.btn(true),
                    onClick: () => handleSwitchPersona(newPersonaName.trim()),
                  },
                  '创建',
                ),
              )
            : null,
        ),

        // 2. Tabs
        h(
          'div',
          { style: styles.tabs },
          [
            ['status', '状态'],
            ['lifecycle', '作息'],
            ['persona', '人设'],
            ['memory', `记忆(${(episodes || []).length})`],
            ['archive', `归档(${(archives || []).length})`],
          ].map(([key, label]) =>
            h(
              'button',
              {
                key,
                type: 'button',
                style: styles.tabBtn(tab === key),
                onClick: () => setTab(key),
              },
              label,
            ),
          ),
        ),

        // 3. Tab Bodies
        tab === 'status'
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h(
                'div',
                { style: styles.card },
                h(
                  'div',
                  { style: styles.row },
                  h(
                    'div',
                    { style: { display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('span', { style: styles.pill('rgba(217,79,122,0.14)', '#d94f7a') }, state.effectiveMood || state.mood || '平静'),
                    lifeSlot.label
                      ? h('span', { style: styles.pill('rgba(107,75,138,0.14)', '#7c5cbf') }, `${lifeSlot.icon || ''} ${lifeSlot.label} · 精力${lifeSlot.energy || 3}/5`)
                      : null,
                  ),
                  h('span', { style: { fontSize: '10px', letterSpacing: '1px', color: '#d94f7a' } }, intensityDots),
                ),
                h('div', { style: { marginTop: '7px' } }, h('strong', null, '此刻：'), state.effectiveActivity || state.activity || '安静待机'),
                state.reason ? h('div', { style: { ...styles.muted, marginTop: '4px' } }, `起因：${state.reason}`) : null,
                state.innerThought
                  ? h(
                      'div',
                      {
                        style: {
                          marginTop: '7px',
                          padding: '6px 8px',
                          borderLeft: '2px solid #d94f7a',
                          background: 'rgba(217,79,122,0.06)',
                          borderRadius: '0 6px 6px 0',
                          fontStyle: 'italic',
                        },
                      },
                      `「${state.innerThought}」`,
                    )
                  : null,
                liveClock.lastUserGapText
                  ? h('div', { style: { ...styles.muted, marginTop: '6px', fontSize: '10.5px' } }, `上次互动：${liveClock.lastUserGapText}`)
                  : state.temporalNote
                    ? h('div', { style: { ...styles.muted, marginTop: '6px', fontSize: '10.5px' } }, state.temporalNote)
                    : null,
              ),
              h(
                'div',
                { style: styles.card },
                h(
                  'div',
                  { style: styles.row },
                  h('strong', null, '关系轨迹'),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...styles.btn(false), padding: '2px 7px', fontSize: '10.5px' },
                      onClick: () => {
                        setRelDraft(relationship || '')
                        setEditingRel(!editingRel)
                      },
                    },
                    editingRel ? '取消' : '编辑',
                  ),
                ),
                editingRel
                  ? h(
                      'div',
                      { style: { marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                      h('textarea', {
                        style: styles.textarea,
                        value: relDraft,
                        onChange: (e) => setRelDraft(e.target.value),
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: busy,
                          style: styles.btn(true),
                          onClick: () => handleSave('relationship', { content: relDraft }, '关系轨迹已保存', setEditingRel),
                        },
                        '保存关系轨迹',
                      ),
                    )
                  : h('div', { style: { marginTop: '6px', fontSize: '11.5px' } }, renderSimpleLines(relationship)),
              ),
            )
          : null,

        tab === 'lifecycle'
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              // Proactive Wake-Up Control Card
              h(
                'div',
                { style: styles.card },
                h(
                  'div',
                  { style: styles.row },
                  h('strong', null, '自动唤起（主动来找你）'),
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: busy,
                      style: styles.btn(Boolean(wakeupCfg.enabled)),
                      onClick: () =>
                        handleUpdateWakeup(
                          { enabled: !wakeupCfg.enabled },
                          wakeupCfg.enabled ? '已关闭自动唤起' : '已开启自动唤起（每分钟零耗检视）',
                        ),
                    },
                    wakeupCfg.enabled ? '已开启' : '未开启',
                  ),
                ),
                h(
                  'div',
                  { style: { ...styles.muted, marginTop: '5px', fontSize: '10.5px' } },
                  `免打扰 ${wakeupCfg.quietStart || '00:30'}-${wakeupCfg.quietEnd || '08:30'} · 闲置 ${wakeupCfg.idleMinutes || 180} 分钟试探 · 连续未回 ${wakeupCfg.unansweredCount || 0}/${wakeupCfg.maxUnanswered || 2}`,
                ),
                wakeupCfg.pendingFollowup
                  ? h(
                      'div',
                      {
                        style: {
                          ...styles.row,
                          marginTop: '6px',
                          padding: '5px 7px',
                          borderRadius: '7px',
                          background: 'rgba(107,75,138,0.1)',
                          fontSize: '10.5px',
                        },
                      },
                      h(
                        'span',
                        null,
                        `💭 已记下稍后跟进：${wakeupCfg.pendingFollowup.reason || '待会儿再问一句'}（约 ${wakeupCfg.pendingFollowup.delayMinutes} 分钟）`,
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: busy,
                          style: { ...styles.btn(false), padding: '1px 6px', fontSize: '10px', flexShrink: 0 },
                          onClick: () => handleUpdateWakeup({ pendingFollowup: null }, '已取消待发跟进'),
                        },
                        '取消',
                      ),
                    )
                  : null,
                h(
                  'div',
                  {
                    style: {
                      marginTop: '8px',
                      paddingTop: '7px',
                      borderTop: '1px dashed rgba(128,128,128,0.22)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    },
                  },
                  h(
                    'div',
                    { style: styles.row },
                    h('span', { style: { fontSize: '11px', fontWeight: 600 } }, '聊后短时轻追问'),
                    h(
                      'button',
                      {
                        type: 'button',
                        disabled: busy,
                        style: { ...styles.btn(Boolean(wakeupCfg.shortFollowupEnabled)), padding: '2px 7px', fontSize: '10px' },
                        onClick: () =>
                          handleUpdateWakeup(
                            { shortFollowupEnabled: !wakeupCfg.shortFollowupEnabled },
                            wakeupCfg.shortFollowupEnabled ? '已关闭聊后轻追问' : '已开启聊后短时轻追问',
                          ),
                      },
                      wakeupCfg.shortFollowupEnabled ? '已开启' : '未开启',
                    ),
                  ),
                  h(
                    'div',
                    { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '5px' } },
                    h(
                      'label',
                      { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10px' } },
                      '最短(分)',
                      h('input', {
                        type: 'number',
                        min: 3,
                        max: 120,
                        style: styles.input,
                        defaultValue: wakeupCfg.shortFollowupMinMinutes || 12,
                        onBlur: (e) => {
                          const v = Number(e.target.value)
                          if (v >= 3 && v !== wakeupCfg.shortFollowupMinMinutes) {
                            handleUpdateWakeup({ shortFollowupMinMinutes: v })
                          }
                        },
                      }),
                    ),
                    h(
                      'label',
                      { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10px' } },
                      '最长(分)',
                      h('input', {
                        type: 'number',
                        min: 3,
                        max: 180,
                        style: styles.input,
                        defaultValue: wakeupCfg.shortFollowupMaxMinutes || 25,
                        onBlur: (e) => {
                          const v = Number(e.target.value)
                          if (v >= 3 && v !== wakeupCfg.shortFollowupMaxMinutes) {
                            handleUpdateWakeup({ shortFollowupMaxMinutes: v })
                          }
                        },
                      }),
                    ),
                    h(
                      'label',
                      { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10px' } },
                      '概率(%)',
                      h('input', {
                        type: 'number',
                        min: 10,
                        max: 100,
                        style: styles.input,
                        defaultValue: Math.round((wakeupCfg.shortFollowupChance ?? 0.65) * 100),
                        onBlur: (e) => {
                          const pct = Number(e.target.value)
                          if (pct >= 10 && pct <= 100) {
                            handleUpdateWakeup({ shortFollowupChance: pct / 100 })
                          }
                        },
                      }),
                    ),
                  ),
                  h(
                    'div',
                    { style: { ...styles.row, marginTop: '4px' } },
                    h('span', { style: { fontSize: '11px', fontWeight: 600 } }, '轻量前台窗口感知（纯本地）'),
                    h(
                      'button',
                      {
                        type: 'button',
                        disabled: busy,
                        style: { ...styles.btn(Boolean(wakeupCfg.presenceEnabled)), padding: '2px 7px', fontSize: '10px' },
                        onClick: () =>
                          handleUpdateWakeup(
                            { presenceEnabled: !wakeupCfg.presenceEnabled },
                            wakeupCfg.presenceEnabled ? '已关闭前台窗口感知' : '已开启轻量前台窗口感知（内置隐私过滤）',
                          ),
                      },
                      wakeupCfg.presenceEnabled ? '已开启' : '未开启',
                    ),
                  ),
                  wakeupCfg.presenceEnabled
                    ? h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                        h(
                          'div',
                          { style: { ...styles.muted, fontSize: '10px' } },
                          livePresence && livePresence.safeSummary
                            ? `当前感知：${livePresence.safeSummary}`
                            : '当前感知：待采样或已触发隐私屏蔽',
                        ),
                        h('input', {
                          style: { ...styles.input, fontSize: '10.5px' },
                          placeholder: '自定义隐私屏蔽词（逗号分隔，已内置银行/密码/无痕等）',
                          defaultValue: (wakeupCfg.presenceBlockedKeywords || []).join(', '),
                          onBlur: (e) => {
                            const list = e.target.value
                              .split(/[,，\s]+/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                            handleUpdateWakeup({ presenceBlockedKeywords: list }, '隐私屏蔽词已保存')
                          },
                        }),
                      )
                    : null,
                ),
                h(
                  'div',
                  { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px', marginTop: '8px' } },
                  h(
                    'label',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10.5px' } },
                    '免打扰开始',
                    h('input', {
                      style: styles.input,
                      defaultValue: wakeupCfg.quietStart || '00:30',
                      onBlur: (e) => {
                        if (e.target.value !== wakeupCfg.quietStart) handleUpdateWakeup({ quietStart: e.target.value })
                      },
                    }),
                  ),
                  h(
                    'label',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10.5px' } },
                    '免打扰结束',
                    h('input', {
                      style: styles.input,
                      defaultValue: wakeupCfg.quietEnd || '08:30',
                      onBlur: (e) => {
                        if (e.target.value !== wakeupCfg.quietEnd) handleUpdateWakeup({ quietEnd: e.target.value })
                      },
                    }),
                  ),
                  h(
                    'label',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10.5px' } },
                    '闲置触发(分钟)',
                    h('input', {
                      type: 'number',
                      min: 30,
                      style: styles.input,
                      defaultValue: wakeupCfg.idleMinutes || 180,
                      onBlur: (e) => {
                        const v = Number(e.target.value)
                        if (v >= 30 && v !== wakeupCfg.idleMinutes) handleUpdateWakeup({ idleMinutes: v })
                      },
                    }),
                  ),
                  h(
                    'label',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10.5px' } },
                    '防刷屏上限(次)',
                    h('input', {
                      type: 'number',
                      min: 1,
                      max: 5,
                      style: styles.input,
                      defaultValue: wakeupCfg.maxUnanswered || 2,
                      onBlur: (e) => {
                        const v = Number(e.target.value)
                        if (v >= 1 && v <= 5 && v !== wakeupCfg.maxUnanswered) handleUpdateWakeup({ maxUnanswered: v })
                      },
                    }),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '8px' } },
                  h('div', { style: { fontSize: '10.5px', fontWeight: 600, opacity: 0.85 } }, '每日作息节律问候'),
                  (wakeupCfg.dailyBeats || []).map((beat) =>
                    h(
                      'div',
                      { key: beat.id, style: { ...styles.row, fontSize: '11px' } },
                      h('span', null, `${beat.label}（${beat.time}）`),
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: busy,
                          style: { ...styles.btn(Boolean(beat.enabled)), padding: '2px 7px', fontSize: '10px' },
                          onClick: () => {
                            const nextBeats = (wakeupCfg.dailyBeats || []).map((b) =>
                              b.id === beat.id ? { ...b, enabled: !b.enabled } : b,
                            )
                            handleUpdateWakeup({ dailyBeats: nextBeats }, `${beat.label}${beat.enabled ? '已关闭' : '已开启'}`)
                          },
                        },
                        beat.enabled ? '开' : '关',
                      ),
                    ),
                  ),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    disabled: busy,
                    style: { ...styles.btn(true), width: '100%', marginTop: '8px' },
                    onClick: handleTriggerWakeupNow,
                  },
                  '立刻主动冒泡测试',
                ),
              ),
              // 7-Slot Circadian Life Cycle Timeline
              h(
                'div',
                { style: styles.card },
                h(
                  'div',
                  { style: styles.row },
                  h('strong', null, '昼夜生活周期（24h）'),
                  h(
                    'select',
                    {
                      value: curTz,
                      disabled: busy,
                      onChange: (e) => handleSave('routine', { timezone: e.target.value }, `角色时区已切换为 ${e.target.value}`),
                      style: { ...styles.input, width: 'auto', maxWidth: '145px', padding: '2px 5px', fontSize: '10.5px' },
                      title: '角色作息与时间感知使用的时区',
                    },
                    tzOptions.map(([val, label]) => h('option', { key: val, value: val }, label)),
                  ),
                ),
                liveClock.formatted
                  ? h('div', { style: { ...styles.muted, marginTop: '4px', fontSize: '10.5px' } }, `角色时钟：${liveClock.formatted}`)
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '7px' } },
                  ((routine && routine.slots) || []).map((s) => {
                    const isNow = lifeSlot.id === s.id
                    return h(
                      'div',
                      {
                        key: s.id,
                        style: {
                          padding: '6px 7px',
                          borderRadius: '7px',
                          border: isNow ? '1px solid #d94f7a' : '1px solid rgba(128,128,128,0.18)',
                          background: isNow ? 'rgba(217,79,122,0.08)' : 'transparent',
                        },
                      },
                      h(
                        'div',
                        { style: styles.row },
                        h('span', { style: { fontWeight: isNow ? 700 : 500 } }, `${s.icon || ''} ${s.label}${isNow ? ' · 当前' : ''}`),
                        h('span', { style: styles.muted }, `${s.start}-${s.end} · ⚡${s.energy}`),
                      ),
                      h('div', { style: { ...styles.muted, marginTop: '2px', fontSize: '10.5px' } }, s.activity),
                    )
                  }),
                ),
              ),
            )
          : null,

        tab === 'persona'
          ? h(
              'div',
              { style: styles.card },
              h(
                'div',
                { style: styles.row },
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                  (persona.meta.tags || []).map((t) => h('span', { key: t, style: styles.pill() }, t)),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn(false), padding: '2px 7px', fontSize: '10.5px' },
                    onClick: () => {
                      setPersonaDraft(persona.raw || '')
                      setEditingPersona(!editingPersona)
                    },
                  },
                  editingPersona ? '取消' : '编辑人设',
                ),
              ),
              editingPersona
                ? h(
                    'div',
                    { style: { marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('textarea', {
                      style: { ...styles.textarea, minHeight: '220px' },
                      value: personaDraft,
                      onChange: (e) => setPersonaDraft(e.target.value),
                    }),
                    h(
                      'button',
                      {
                        type: 'button',
                        disabled: busy,
                        style: styles.btn(true),
                        onClick: () =>
                          handleSave('persona', { content: personaDraft }, '人设卡已热更新，下一轮生效', setEditingPersona),
                      },
                      '保存并热更新',
                    ),
                  )
                : h(
                    'pre',
                    {
                      style: {
                        margin: '8px 0 0',
                        whiteSpace: 'pre-wrap',
                        fontFamily: 'inherit',
                        fontSize: '11.5px',
                        maxHeight: '260px',
                        overflowY: 'auto',
                      },
                    },
                    persona.body || persona.raw,
                  ),
            )
          : null,

        tab === 'memory'
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                h(
                  'button',
                  { type: 'button', style: styles.btn(memSub === 'episodes'), onClick: () => setMemSub('episodes') },
                  `情景日记 L2 (${(episodes || []).length})`,
                ),
                h(
                  'button',
                  { type: 'button', style: styles.btn(memSub === 'core'), onClick: () => setMemSub('core') },
                  '核心记忆 L1',
                ),
              ),
              memSub === 'core'
                ? h(
                    'div',
                    { style: styles.card },
                    h(
                      'div',
                      { style: styles.row },
                      h('strong', null, 'L1 核心记忆（常驻系统提示）'),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...styles.btn(false), padding: '2px 7px', fontSize: '10.5px' },
                          onClick: () => {
                            setCoreDraft(coreMemory || '')
                            setEditingCore(!editingCore)
                          },
                        },
                        editingCore ? '取消' : '编辑',
                      ),
                    ),
                    editingCore
                      ? h(
                          'div',
                          { style: { marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                          h('textarea', {
                            style: styles.textarea,
                            value: coreDraft,
                            onChange: (e) => setCoreDraft(e.target.value),
                          }),
                          h(
                            'button',
                            {
                              type: 'button',
                              disabled: busy,
                              style: styles.btn(true),
                              onClick: () => handleSave('core', { content: coreDraft }, '核心记忆已保存', setEditingCore),
                            },
                            '保存核心记忆',
                          ),
                        )
                      : h('pre', { style: { margin: '6px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '11.5px' } }, coreMemory),
                  )
                : h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('input', {
                      style: styles.input,
                      placeholder: '搜索情景记忆 / 标签 / 情绪…',
                      value: search,
                      onChange: (e) => setSearch(e.target.value),
                    }),
                    h(
                      'div',
                      { style: { display: 'flex', gap: '5px' } },
                      h('input', {
                        style: styles.input,
                        placeholder: '手动记一条情景记忆…',
                        value: newEpText,
                        onChange: (e) => setNewEpText(e.target.value),
                      }),
                      h(
                        'button',
                        { type: 'button', disabled: busy || !newEpText.trim(), style: styles.btn(true), onClick: handleAddEpisode },
                        '记下',
                      ),
                    ),
                    filteredEpisodes.length === 0
                      ? h('div', { style: { ...styles.card, ...styles.muted, textAlign: 'center' } }, '暂无匹配的情景记忆')
                      : filteredEpisodes.slice(0, 20).map((ep) => {
                          const cl = CLARITY_LABEL[ep.clarity] || CLARITY_LABEL.vivid
                          return h(
                            'div',
                            { key: ep.id, style: styles.card },
                            h(
                              'div',
                              { style: styles.row },
                              h('span', { style: styles.pill(cl.bg, cl.fg) }, cl.text),
                              h(
                                'div',
                                { style: { display: 'flex', gap: '4px', alignItems: 'center' } },
                                h('span', { style: styles.muted }, (ep.createdAt || '').slice(0, 10)),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    style: { ...styles.btn(false), padding: '1px 5px', fontSize: '10px' },
                                    onClick: () => handleTogglePin(ep),
                                    title: ep.pinned ? '取消刻骨铭心' : '钉选为刻骨铭心',
                                  },
                                  ep.pinned ? '★' : '☆',
                                ),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    style: { ...styles.btn(false), padding: '1px 5px', fontSize: '10px' },
                                    onClick: () => handleDeleteEpisode(ep),
                                    title: '删除这条记忆',
                                  },
                                  '×',
                                ),
                              ),
                            ),
                            h('div', { style: { marginTop: '5px' } }, ep.summary),
                            h(
                              'div',
                              { style: { ...styles.muted, marginTop: '4px', fontSize: '10.5px' } },
                              `权重 ${ep.salience}/5 · 回想 ${ep.recallCount || 0} 次`,
                              ep.emotion ? ` · ${ep.emotion}` : '',
                              ep.archiveRef ? ` · ${ep.archiveRef}` : '',
                            ),
                          )
                        }),
                  ),
            )
          : null,

        tab === 'archive'
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              archivePreview
                ? h(
                    'div',
                    { style: styles.card },
                    h(
                      'div',
                      { style: styles.row },
                      h('strong', null, archivePreview.name),
                      h(
                        'button',
                        { type: 'button', style: { ...styles.btn(false), padding: '2px 7px' }, onClick: () => setArchivePreview(null) },
                        '返回列表',
                      ),
                    ),
                    h(
                      'pre',
                      {
                        style: {
                          margin: '8px 0 0',
                          whiteSpace: 'pre-wrap',
                          fontFamily: 'inherit',
                          fontSize: '11px',
                          maxHeight: '240px',
                          overflowY: 'auto',
                        },
                      },
                      archivePreview.content,
                    ),
                  )
                : (archives || []).length === 0
                  ? h('div', { style: { ...styles.card, ...styles.muted, textAlign: 'center' } }, '还没有归档页，点击下方「归档翻页压缩」生成第一页备份。')
                  : (archives || []).map((a) =>
                      h(
                        'div',
                        {
                          key: a.name,
                          style: { ...styles.card, ...styles.row, cursor: 'pointer' },
                          onClick: () => handleOpenArchive(a.name),
                        },
                        h('span', { style: { fontWeight: 500 } }, a.name),
                        h('span', { style: styles.muted }, `${Math.max(1, Math.round(a.size / 1024))} KB`),
                      ),
                    ),
            )
          : null,

        // 4. Footer Actions
        h(
          'div',
          { style: { display: 'flex', gap: '6px', marginTop: '2px' } },
          h(
            'button',
            {
              type: 'button',
              disabled: busy,
              style: { ...styles.btn(true), flex: 1 },
              onClick: handleArchiveCompact,
            },
            busy ? '处理中…' : '归档翻页压缩',
          ),
          h(
            'button',
            {
              type: 'button',
              disabled: busy,
              style: styles.btn(false),
              onClick: () => loadSession(false),
            },
            '刷新',
          ),
        ),
        notice ? h('div', { style: { ...styles.muted, color: '#7c5cbf' } }, notice) : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.panel.section', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.panel.section',
              id: 'companion-persona',
              order: 2,
              label: () => '角色与记忆',
            },
            CompanionPanelSection,
          ),
        )
      },
    }
  },
})
