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
      const [petBinding, setPetBinding] = useState(null)
      const [tab, setTab] = useState('status')
      const [memSub, setMemSub] = useState('episodes')
      const [search, setSearch] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const fileInputRef = useRef(null)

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
              setPetBinding(null)
              return
            }
            setActive(true)
            setBundle(data.bundle)
            setPetBinding(data.pet || null)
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

      const { persona, state, routine, wakeup, relationship, coreMemory, episodes, archives, personas } = bundle
      const lifeSlot = state.lifeSlot || {}
      const wakeupCfg = wakeup || {}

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

      async function handleTogglePetWidget() {
        setBusy(true)
        try {
          if (petBinding && petBinding.visible) {
            await apiFetch(`/pets/${encodeURIComponent(petBinding.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ visible: false }),
            })
            setPetBinding({ ...petBinding, visible: false })
            setNotice('已暂时收回悬浮桌宠（绑定保留）')
          } else {
            const res = await apiFetch('/pets', {
              method: 'POST',
              body: JSON.stringify({
                sessionId,
                cwd: bundle.workspaceCwd,
                personaId: bundle.personaId,
                visible: true,
              }),
            })
            setPetBinding(res.pet || null)
            setNotice(`已将「${persona.meta.name}」放出来当悬浮桌宠，直连本会话！`)
          }
        } catch (err) {
          setNotice(`桌宠操作失败：${err.message}`)
        } finally {
          setBusy(false)
        }
      }

      async function handleUploadAvatar(e) {
        const file = e.target.files && e.target.files[0]
        e.target.value = ''
        if (!file) return
        setBusy(true)
        try {
          let activePet = petBinding
          if (!activePet) {
            const created = await apiFetch('/pets', {
              method: 'POST',
              body: JSON.stringify({
                sessionId,
                cwd: bundle.workspaceCwd,
                personaId: bundle.personaId,
                visible: true,
              }),
            })
            activePet = created.pet
            setPetBinding(activePet)
          }
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result || ''))
            reader.onerror = () => reject(new Error('读取图片失败'))
            reader.readAsDataURL(file)
          })
          await apiFetch(`/pets/${encodeURIComponent(activePet.id)}/avatar`, {
            method: 'POST',
            body: JSON.stringify({ dataUrl }),
          })
          setNotice('桌宠立绘已更新！')
        } catch (err) {
          setNotice(`上传立绘失败：${err.message}`)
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
                h('div', { style: { ...styles.muted, fontSize: '10.5px' } }, state.elapsedText ? `上次动态：${state.elapsedText}` : ''),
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
          h(
            'div',
            { style: { display: 'flex', gap: '5px', marginTop: '8px', alignItems: 'center' } },
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                style: { ...styles.btn(Boolean(petBinding && petBinding.visible)), flex: 1, fontSize: '10.5px', padding: '4px 6px' },
                onClick: handleTogglePetWidget,
              },
              petBinding && petBinding.visible ? '🐾 收回悬浮桌宠' : '🐾 放出来当桌宠（直连本会话）',
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                style: { ...styles.btn(false), fontSize: '10.5px', padding: '4px 7px' },
                onClick: () => fileInputRef.current && fileInputRef.current.click(),
                title: '上传自定义桌宠立绘 / 头像（支持 PNG / GIF / WebP / JPG）',
              },
              '🖼️ 立绘',
            ),
            h('input', {
              ref: fileInputRef,
              type: 'file',
              accept: 'image/png,image/gif,image/webp,image/jpeg',
              style: { display: 'none' },
              onChange: handleUploadAvatar,
            }),
          ),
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
                state.temporalNote ? h('div', { style: { ...styles.muted, marginTop: '6px', fontSize: '10.5px' } }, state.temporalNote) : null,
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
                h('strong', null, '昼夜生活周期（24h）'),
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

    function PetBubbleCard({ pet, index, onRefresh }) {
      const defaultX = typeof window !== 'undefined' ? Math.max(24, window.innerWidth - 110 - index * 96) : 900
      const defaultY = typeof window !== 'undefined' ? Math.max(80, window.innerHeight - 150) : 520
      const [pos, setPos] = useState({
        x: typeof pet.x === 'number' ? pet.x : defaultX,
        y: typeof pet.y === 'number' ? pet.y : defaultY,
      })
      const [open, setOpen] = useState(false)
      const [draft, setDraft] = useState('')
      const [sending, setSending] = useState(false)
      const [statusMsg, setStatusMsg] = useState('')
      const [freshAlert, setFreshAlert] = useState(false)
      const lastSeenSeqRef = useRef(pet.latestReply ? pet.latestReply.seq : null)
      const dragRef = useRef(null)

      useEffect(() => {
        if (typeof pet.x === 'number' && typeof pet.y === 'number' && !dragRef.current) {
          setPos({ x: pet.x, y: pet.y })
        }
      }, [pet.x, pet.y])

      useEffect(() => {
        const curSeq = pet.latestReply ? pet.latestReply.seq : null
        if (curSeq !== null && lastSeenSeqRef.current !== null && curSeq !== lastSeenSeqRef.current) {
          setFreshAlert(true)
          const t = setTimeout(() => setFreshAlert(false), 12000)
          return () => clearTimeout(t)
        }
        lastSeenSeqRef.current = curSeq
      }, [pet.latestReply && pet.latestReply.seq])

      function onPointerDown(e) {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y, moved: false }
      }

      function onPointerMove(e) {
        if (!dragRef.current) return
        const dx = e.clientX - dragRef.current.startX
        const dy = e.clientY - dragRef.current.startY
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragRef.current.moved = true
        const maxX = Math.max(20, (window.innerWidth || 1200) - 86)
        const maxY = Math.max(20, (window.innerHeight || 800) - 86)
        setPos({
          x: Math.min(maxX, Math.max(12, Math.round(dragRef.current.origX + dx))),
          y: Math.min(maxY, Math.max(48, Math.round(dragRef.current.origY + dy))),
        })
      }

      async function onPointerUp(e) {
        if (!dragRef.current) return
        const wasMoved = dragRef.current.moved
        const finalX = pos.x
        const finalY = pos.y
        dragRef.current = null
        try { e.currentTarget.releasePointerCapture(e.pointerId) } catch {}
        if (!wasMoved) {
          setOpen((v) => !v)
          setFreshAlert(false)
          return
        }
        try {
          await apiFetch(`/pets/${encodeURIComponent(pet.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ x: finalX, y: finalY }),
          })
        } catch {}
      }

      async function handleSendDirect() {
        const text = draft.trim()
        if (!text || sending) return
        setSending(true)
        setStatusMsg('正在发进她的专属会话…')
        try {
          await apiFetch(`/pets/${encodeURIComponent(pet.id)}/chat`, {
            method: 'POST',
            body: JSON.stringify({ text }),
          })
          setDraft('')
          setStatusMsg('已送达她的会话，等待回复…')
          setTimeout(() => onRefresh(), 1800)
          setTimeout(() => onRefresh(), 5000)
        } catch (err) {
          setStatusMsg(`发送失败：${err.message}`)
        } finally {
          setSending(false)
        }
      }

      async function handleHidePet() {
        try {
          await apiFetch(`/pets/${encodeURIComponent(pet.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ visible: false }),
          })
          onRefresh()
        } catch {}
      }

      async function handleWakeTest() {
        setStatusMsg('正在戳她冒泡…')
        try {
          await apiFetch(`/session/${encodeURIComponent(pet.sessionId)}/wakeup/trigger`, {
            method: 'POST',
            body: JSON.stringify({}),
          })
          setStatusMsg('已唤起，稍等她开口…')
          setTimeout(() => onRefresh(), 2500)
        } catch (err) {
          setStatusMsg(`失败：${err.message}`)
        }
      }

      const bubbleText =
        (freshAlert && pet.latestReply && pet.latestReply.text) ||
        pet.innerThought ||
        (pet.latestReply && pet.latestReply.text) ||
        pet.activity ||
        ''
      const shortBubble = bubbleText.length > 34 ? bubbleText.slice(0, 34) + '…' : bubbleText
      const popoverOnLeft = typeof window !== 'undefined' && pos.x > window.innerWidth * 0.52
      const size = pet.size || 74

      return h(
        'div',
        {
          style: {
            position: 'fixed',
            left: `${pos.x}px`,
            top: `${pos.y}px`,
            pointerEvents: 'auto',
            userSelect: 'none',
            zIndex: open ? 45 : 41,
          },
        },
        // Speech bubble preview when popover is closed
        !open && shortBubble
          ? h(
              'div',
              {
                onClick: () => { setOpen(true); setFreshAlert(false) },
                style: {
                  position: 'absolute',
                  bottom: `${size + 8}px`,
                  right: popoverOnLeft ? '0px' : 'auto',
                  left: popoverOnLeft ? 'auto' : '0px',
                  maxWidth: '200px',
                  padding: '6px 9px',
                  borderRadius: '11px',
                  fontSize: '11px',
                  lineHeight: 1.4,
                  background: freshAlert ? 'rgba(217, 79, 122, 0.94)' : 'rgba(28, 24, 42, 0.88)',
                  color: '#fff',
                  boxShadow: '0 6px 18px rgba(0,0,0,0.22)',
                  cursor: 'pointer',
                  whiteSpace: 'normal',
                  wordBreak: 'break-word',
                },
              },
              shortBubble,
            )
          : null,

        // Quick-chat direct session popover
        open
          ? h(
              'div',
              {
                style: {
                  position: 'absolute',
                  bottom: `${size + 10}px`,
                  right: popoverOnLeft ? '0px' : 'auto',
                  left: popoverOnLeft ? 'auto' : '0px',
                  width: '280px',
                  borderRadius: '12px',
                  border: '1px solid rgba(128,128,128,0.28)',
                  background: 'var(--dsh-surface-elevated, #ffffff)',
                  color: 'var(--dsh-text-primary, #1f1b2e)',
                  boxShadow: '0 12px 32px rgba(0,0,0,0.22)',
                  padding: '10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '7px',
                  fontSize: '12px',
                  userSelect: 'text',
                },
              },
              h(
                'div',
                { style: styles.row },
                h(
                  'div',
                  { style: { fontWeight: 700, display: 'flex', alignItems: 'center', gap: '5px' } },
                  h('span', null, pet.emoji || '🌙'),
                  h('span', null, pet.name),
                  h('span', { style: styles.pill('rgba(217,79,122,0.14)', '#d94f7a') }, pet.mood || '在线'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: { ...styles.btn(false), padding: '1px 6px' },
                    onClick: () => setOpen(false),
                  },
                  '×',
                ),
              ),
              pet.lifeSlot
                ? h(
                    'div',
                    { style: { ...styles.muted, fontSize: '10.5px' } },
                    `${pet.lifeSlot.icon || ''} ${pet.lifeSlot.label} · ${pet.activity || ''}`,
                  )
                : null,
              h(
                'div',
                {
                  style: {
                    padding: '7px 8px',
                    borderRadius: '8px',
                    background: 'rgba(128,128,128,0.08)',
                    maxHeight: '130px',
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    fontSize: '11.5px',
                    lineHeight: 1.45,
                  },
                },
                (pet.latestReply && pet.latestReply.text) || `「${pet.innerThought || '在等你开口呢…'}」`,
              ),
              h(
                'div',
                { style: { display: 'flex', gap: '5px' } },
                h('input', {
                  style: styles.input,
                  placeholder: `直接发给${pet.name}的专属会话…`,
                  value: draft,
                  onChange: (e) => setDraft(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      handleSendDirect()
                    }
                  },
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    disabled: sending || !draft.trim(),
                    style: styles.btn(true),
                    onClick: handleSendDirect,
                  },
                  '发',
                ),
              ),
              h(
                'div',
                { style: { ...styles.row, fontSize: '10.5px' } },
                h(
                  'div',
                  { style: { display: 'flex', gap: '5px' } },
                  h(
                    'button',
                    { type: 'button', style: { ...styles.btn(false), padding: '2px 7px', fontSize: '10.5px' }, onClick: handleWakeTest },
                    '冒泡测试',
                  ),
                  h(
                    'button',
                    { type: 'button', style: { ...styles.btn(false), padding: '2px 7px', fontSize: '10.5px' }, onClick: handleHidePet },
                    '暂时收起',
                  ),
                ),
                h('span', { style: styles.muted }, '直连会话'),
              ),
              statusMsg ? h('div', { style: { ...styles.muted, color: '#7c5cbf', fontSize: '10.5px' } }, statusMsg) : null,
            )
          : null,

        // Draggable Floating Pet Avatar
        h(
          'div',
          {
            onPointerDown,
            onPointerMove,
            onPointerUp,
            title: `${pet.name}（拖动移动，点击直接向她的专属会话发消息）`,
            style: {
              width: `${size}px`,
              height: `${size}px`,
              borderRadius: '50%',
              border: freshAlert ? '2.5px solid #d94f7a' : '2px solid rgba(107, 75, 138, 0.55)',
              background: 'linear-gradient(135deg, rgba(59,47,99,0.92), rgba(107,75,138,0.92))',
              boxShadow: freshAlert
                ? '0 0 0 4px rgba(217, 79, 122, 0.28), 0 8px 20px rgba(0,0,0,0.28)'
                : '0 8px 20px rgba(0,0,0,0.24)',
              cursor: 'grab',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              position: 'relative',
            },
          },
          pet.avatarUrl
            ? h('img', {
                src: pet.avatarUrl,
                alt: pet.name,
                draggable: false,
                style: { width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' },
              })
            : h('span', { style: { fontSize: `${Math.round(size * 0.48)}px`, lineHeight: 1 } }, pet.emoji || '🌙'),
          h(
            'div',
            {
              style: {
                position: 'absolute',
                bottom: '2px',
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(20, 16, 32, 0.78)',
                color: '#fff',
                fontSize: '9.5px',
                fontWeight: 600,
                padding: '0px 6px',
                borderRadius: '999px',
                whiteSpace: 'nowrap',
              },
            },
            pet.name,
          ),
        ),
      )
    }

    function MultiPetOverlay() {
      const [pets, setPets] = useState([])

      const loadPets = useCallback(async () => {
        try {
          const data = await apiFetch('/pets')
          setPets(Array.isArray(data.pets) ? data.pets : [])
        } catch {}
      }, [])

      useEffect(() => {
        loadPets()
        const timer = setInterval(loadPets, 4500)
        return () => clearInterval(timer)
      }, [loadPets])

      const visiblePets = pets.filter((p) => p && p.visible)
      if (visiblePets.length === 0) return null

      return h(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 40,
          },
        },
        visiblePets.map((pet, idx) => h(PetBubbleCard, { key: pet.id, pet, index: idx, onRefresh: loadPets })),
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
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'companion-multi-pet-overlay',
              order: 20,
            },
            MultiPetOverlay,
          ),
        )
      },
    }
  },
})
