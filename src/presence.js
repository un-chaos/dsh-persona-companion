/**
 * Lightweight, privacy-first local foreground window presence (Scheme C).
 * - Zero external dependencies, zero native C/N-API addons
 * - Never takes screenshots, never reads clipboard or keystrokes
 * - Only inspects the active foreground process name + sanitized window title on Windows
 * - Strict built-in privacy blocklist + user custom blocked keywords
 * - Non-blocking async refresh with in-memory TTL cache so synchronous prompt assembly stays instant
 */

import { execFile } from 'node:child_process'

const DEFAULT_BLOCKED_KEYWORDS = [
  '1password',
  'bitwarden',
  'keepass',
  'enpass',
  'dashlane',
  'lastpass',
  'authy',
  'metamask',
  'phantom',
  'ledger',
  'trezor',
  'password',
  'passcode',
  'signin',
  'sign in',
  'log in',
  'login',
  'oauth',
  '2fa',
  'otp',
  'incognito',
  'inprivate',
  'private browsing',
  '无痕',
  '隐私窗口',
  '密码',
  '口令',
  '验证码',
  '网银',
  '银行',
  '支付宝',
  '微信支付',
  '收银台',
  '付款',
  '支付',
  '信用卡',
  '钱包',
  '转账',
  '身份证',
  '实名认证',
  'credential',
  'secret',
  'token',
]

const SELF_PROCESS_NAMES = new Set(['deepseek harness', 'dsh', 'electron'])

const APP_CATEGORIES = [
  {
    match: /^(code|code - insiders|cursor|windsurf|antigravity|idea64|pycharm64|webstorm64|devenv|rider64|zed|sublime_text|notepad\+\+)$/i,
    category: 'coding',
    label: '写代码 / 看项目',
  },
  {
    match: /^(windowsterminal|powershell|pwsh|cmd|wt|mintty|warp|alacritty|wezterm-gui)$/i,
    category: 'terminal',
    label: '在终端里折腾命令',
  },
  {
    match: /^(chrome|msedge|firefox|brave|arc|opera|vivaldi|360chrome|qqbrowser)$/i,
    category: 'browser',
    label: '逛网页',
  },
  {
    match: /^(qq|wechat|weixin|tim|telegram|discord|slack|feishu|lark|dingtalk)$/i,
    category: 'chat',
    label: '看聊天消息',
  },
  {
    match: /^(cloudmusic|qqmusic|spotify|kugou|kuwo|foobar2000|applemusic)$/i,
    category: 'music',
    label: '听歌',
  },
  {
    match: /^(steam|steamwebhelper|epicgameslauncher|wegame|client-win64-shipping|genshinimpact|starrail|zenlesszonezero|yuanshen|wuthering waves|leagueclient|valorant|cs2|dota2|minecraft|javaw)$/i,
    category: 'gaming',
    label: '打游戏',
  },
  {
    match: /^(potplayer|potplayermini64|vlc|mpv|bilibili|iqiyi|youku|tencentvideo)$/i,
    category: 'media',
    label: '看视频',
  },
  {
    match: /^(obsidian|notion|typora|winword|excel|powerpnt|wps|acrobat|msedgewebview2)$/i,
    category: 'reading',
    label: '看文档 / 记笔记',
  },
]

const PS_FOREGROUND_SCRIPT = [
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public class DshWinFG { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); }'",
  '$h = [DshWinFG]::GetForegroundWindow()',
  '$sb = New-Object System.Text.StringBuilder 512',
  '[void][DshWinFG]::GetWindowText($h, $sb, 512)',
  '$pidOut = [uint32]0',
  '[void][DshWinFG]::GetWindowThreadProcessId($h, [ref]$pidOut)',
  '$p = Get-Process -Id $pidOut -ErrorAction SilentlyContinue',
  '$obj = @{ processName = if ($p) { $p.ProcessName } else { "" }; title = $sb.ToString() } | ConvertTo-Json -Compress',
  '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($obj))',
].join('\n')

const PS_ENCODED_COMMAND = Buffer.from(PS_FOREGROUND_SCRIPT, 'utf16le').toString('base64')

let cachedSample = null
let inflightPromise = null

/** Clean URLs, emails, paths, long numeric IDs, and noisy browser suffixes from window titles. */
function cleanWindowTitle(rawTitle) {
  let t = String(rawTitle || '').trim()
  if (!t) return ''
  t = t
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
    .replace(/[A-Za-z]:\\[^\s|—-]+/g, '')
    .replace(/\b\d{6,}\b/g, '')
    .replace(/\s*[-–—|]\s*(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Arc|Visual Studio Code|Cursor|DeepSeek Harness)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (t.length > 36) t = t.slice(0, 36) + '…'
  return t
}

/**
 * Sanitize & categorize raw foreground window info into a privacy-safe natural Chinese summary.
 * Returns `null` if blocked by privacy keywords or empty.
 */
export function sanitizeForegroundActivity(processName, rawTitle, extraBlockedKeywords = []) {
  const proc = String(processName || '').trim()
  const title = String(rawTitle || '').trim()
  if (!proc && !title) return null

  const hay = `${proc} ${title}`.toLowerCase()
  const blocked = [
    ...DEFAULT_BLOCKED_KEYWORDS,
    ...(Array.isArray(extraBlockedKeywords) ? extraBlockedKeywords : []),
  ]
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean)

  for (const kw of blocked) {
    if (hay.includes(kw)) {
      return { blocked: true, category: 'private', safeSummary: null, processName: proc }
    }
  }

  // Own window (DeepSeek Harness) -> note user is looking at DSH without echoing technical app name
  if (SELF_PROCESS_NAMES.has(proc.toLowerCase()) || /deepseek harness/i.test(title)) {
    return {
      blocked: false,
      isSelfWindow: true,
      category: 'self',
      safeSummary: '正停在和你的聊天窗口（DeepSeek Harness）前',
      processName: proc,
    }
  }

  // Windows desktop/shell chrome with empty title (e.g. clicking taskbar or desktop)
  if (/^(explorer|shellexperiencehost|searchhost|startmenuexperiencehost|lockapp|dwm)$/i.test(proc)) {
    const cleanedShell = cleanWindowTitle(title)
    if (!cleanedShell || /^program manager$/i.test(cleanedShell)) {
      return {
        blocked: false,
        isSelfWindow: false,
        category: 'desktop',
        safeSummary: '停在电脑桌面',
        processName: proc,
      }
    }
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'files',
      safeSummary: `翻看文件夹（${cleanedShell}）`,
      processName: proc,
    }
  }

  const cleaned = cleanWindowTitle(title)

  // Recognize well-known Chinese sites inside browser titles for warmer phrasing
  if (/bilibili|哔哩哔哩/i.test(title)) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'media',
      safeSummary: cleaned ? `刷 B 站（${cleaned}）` : '刷 B 站',
      processName: proc,
    }
  }
  if (/youtube/i.test(title)) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'media',
      safeSummary: cleaned ? `看 YouTube（${cleaned}）` : '看 YouTube 视频',
      processName: proc,
    }
  }
  if (/github/i.test(title)) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'coding',
      safeSummary: cleaned ? `逛 GitHub（${cleaned}）` : '逛 GitHub',
      processName: proc,
    }
  }
  if (/zhihu|知乎/i.test(title)) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'browser',
      safeSummary: cleaned ? `刷知乎（${cleaned}）` : '刷知乎',
      processName: proc,
    }
  }

  for (const rule of APP_CATEGORIES) {
    if (rule.match.test(proc)) {
      const detail = cleaned && cleaned.toLowerCase() !== proc.toLowerCase() ? `（${cleaned}）` : ''
      return {
        blocked: false,
        isSelfWindow: false,
        category: rule.category,
        safeSummary: `${rule.label}${detail}`,
        processName: proc,
      }
    }
  }

  // Fallback for unknown apps (like games or niche desktop software)
  if (cleaned) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'other',
      safeSummary: `开着「${cleaned}」`,
      processName: proc,
    }
  }
  if (proc) {
    return {
      blocked: false,
      isSelfWindow: false,
      category: 'other',
      safeSummary: `开着 ${proc}`,
      processName: proc,
    }
  }
  return null
}

/** Probe Windows foreground window asynchronously (returns raw `{ processName, title }` or null). */
function probeWindowsForegroundRaw() {
  if (process.platform !== 'win32') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', PS_ENCODED_COMMAND],
      { timeout: 6500, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve(null)
        try {
          const decoded = Buffer.from(String(stdout).trim(), 'base64').toString('utf8')
          const parsed = JSON.parse(decoded)
          resolve({
            processName: String(parsed?.processName || ''),
            title: String(parsed?.title || ''),
          })
        } catch {
          resolve(null)
        }
      },
    )
  })
}

/**
 * Refresh foreground window sample asynchronously (deduplicated + rate-limited).
 * Safe to fire-and-forget or await before proactive wake-ups.
 */
export async function refreshForegroundPresenceAsync({ minIntervalMs = 30_000, force = false } = {}) {
  const now = Date.now()
  if (!force && cachedSample && now - cachedSample.updatedAtMs < minIntervalMs) {
    return cachedSample
  }
  if (inflightPromise) return inflightPromise

  inflightPromise = probeWindowsForegroundRaw()
    .then((raw) => {
      if (raw) {
        cachedSample = {
          processName: raw.processName,
          title: raw.title,
          updatedAtMs: Date.now(),
        }
      }
      return cachedSample
    })
    .catch(() => cachedSample)
    .finally(() => {
      inflightPromise = null
    })

  return inflightPromise
}

/**
 * Synchronously read the latest cached foreground presence, filtered through the persona's privacy rules.
 * Returns `null` when expired, blocked, or unavailable.
 */
export function getFilteredCachedPresence({ blockedKeywords = [], maxAgeMs = 120_000, nowMs = Date.now() } = {}) {
  if (!cachedSample) return null
  if (nowMs - cachedSample.updatedAtMs > maxAgeMs) return null
  const result = sanitizeForegroundActivity(cachedSample.processName, cachedSample.title, blockedKeywords)
  if (!result || result.blocked || !result.safeSummary) return null
  return {
    ...result,
    updatedAtMs: cachedSample.updatedAtMs,
    ageSeconds: Math.max(0, Math.round((nowMs - cachedSample.updatedAtMs) / 1000)),
  }
}

/** Test helper to inject a mock sample without spawning PowerShell. */
export function __setMockPresenceSampleForTest(sample) {
  cachedSample = sample
}
