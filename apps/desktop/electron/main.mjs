import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MIPHAM_HOME = process.env.MIPHAM_HOME || join(homedir(), '.mipham')
const DEFAULT_PORT = 45671
const DAEMON_FILES = {
  port: join(MIPHAM_HOME, 'daemon.port'),
  token: join(MIPHAM_HOME, 'daemon.token'),
  pid: join(MIPHAM_HOME, 'daemon.pid'),
}

/** @type {BrowserWindow | null} */
let mainWindow = null
/** @type {Map<string, { ws: WebSocket; closed: boolean }>} */
const subscriptions = new Map()

function readTrimmed(file) {
  try {
    return readFileSync(file, 'utf-8').trim()
  } catch {
    return ''
  }
}

function readDaemonInfo() {
  const portRaw = readTrimmed(DAEMON_FILES.port)
  const port = Number.parseInt(portRaw, 10) || DEFAULT_PORT
  const token = readTrimmed(DAEMON_FILES.token)
  return { port, token }
}

function broadcast(payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('mipham:event', payload)
  }
}

async function isHealthy(port) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1200)
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
      signal: controller.signal,
    })
    clearTimeout(timer)
    return res.ok
  } catch {
    return false
  }
}

function findCliInvocation() {
  const configured = process.env.MIPHAM_BIN
  if (configured) return { command: configured, args: ['daemon', 'start'], cwd: undefined }

  if (app.isPackaged && process.resourcesPath) {
    const bundled = join(process.resourcesPath, 'bin', 'mipham')
    if (existsSync(bundled)) return { command: bundled, args: ['daemon', 'start'], cwd: undefined }
  }

  // Dev / source checkout: walk up to the monorepo apps/cli entry and run it with bun.
  let dir = __dirname
  for (let i = 0; i < 7; i++) {
    const entry = join(dir, 'apps', 'cli', 'bin', 'mipham.ts')
    if (existsSync(entry)) {
      return { command: 'bun', args: ['run', entry, 'daemon', 'start'], cwd: dir }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  return { command: 'mipham', args: ['daemon', 'start'], cwd: undefined }
}

function spawnDaemon() {
  try {
    const { command, args, cwd } = findCliInvocation()
    const child = spawn(command, args, {
      cwd,
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.on('error', () => {
      // Polling below reports the missing daemon; a failed spawn must not crash the app.
    })
    child.unref()
  } catch {
    // Ignore: ensureDaemon polls and reports not-running.
  }
}

async function ensureDaemon() {
  const initial = readDaemonInfo()
  if (await isHealthy(initial.port)) {
    return { running: true, port: initial.port, token: initial.token }
  }
  spawnDaemon()
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    const info = readDaemonInfo()
    if (info.token && (await isHealthy(info.port))) {
      return { running: true, port: info.port, token: info.token }
    }
  }
  const finalInfo = readDaemonInfo()
  return { running: false, port: finalInfo.port, token: finalInfo.token }
}

async function daemonFetch(method, path, body) {
  const { port } = readDaemonInfo()
  if (!(await isHealthy(port))) {
    const ensured = await ensureDaemon()
    if (!ensured.running) throw new Error('Mipham daemon is not running and could not be started')
  }
  const latest = readDaemonInfo()
  const headers = { Authorization: `Bearer ${latest.token}` }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`http://127.0.0.1:${latest.port}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok || payload.ok === false) {
    throw new Error(payload.error || `Daemon request failed (${res.status})`)
  }
  return payload.data ?? payload
}

function safeApiPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/api/v1/') || path.includes('..')) {
    throw new Error('Invalid daemon API path')
  }
  return path
}

async function listWorkspaces() {
  try {
    const data = await daemonFetch('GET', '/api/v1/workspaces')
    return Array.isArray(data.directories) ? data.directories : []
  } catch {
    return []
  }
}

function closeSubscription(sessionId) {
  const existing = subscriptions.get(sessionId)
  if (!existing) return
  existing.closed = true
  subscriptions.delete(sessionId)
  try {
    existing.ws.close()
  } catch {
    // Already closed.
  }
}

async function subscribe(sessionId) {
  if (!sessionId || typeof sessionId !== 'string') throw new Error('sessionId is required')
  closeSubscription(sessionId)
  const { port } = readDaemonInfo()
  if (!(await isHealthy(port))) throw new Error('Mipham daemon is not running')
  const latest = readDaemonInfo()
  const url =
    `ws://127.0.0.1:${latest.port}/api/v1/sessions/${encodeURIComponent(sessionId)}/stream` +
    `?token=${encodeURIComponent(latest.token)}`
  const ws = new WebSocket(url)
  const entry = { ws, closed: false }
  subscriptions.set(sessionId, entry)
  ws.onmessage = (event) => {
    if (entry.closed) return
    try {
      const parsed = typeof event.data === 'string' ? JSON.parse(event.data) : null
      if (parsed && typeof parsed === 'object') {
        broadcast({ sessionId, message: parsed })
      }
    } catch {
      // Ignore malformed frames.
    }
  }
  ws.onclose = () => {
    if (!entry.closed) {
      entry.closed = true
      subscriptions.delete(sessionId)
      broadcast({ sessionId, message: { type: 'ws_closed', sessionId } })
    }
  }
  ws.onerror = () => {
    // onclose follows and reports ws_closed.
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out connecting to the session')), 10_000)
    const onOpen = () => {
      clearTimeout(timer)
      resolve()
    }
    const onFail = () => {
      clearTimeout(timer)
      reject(new Error('Could not connect to the session stream'))
    }
    ws.addEventListener('open', onOpen, { once: true })
    ws.addEventListener('error', onFail, { once: true })
  })
  return { ok: true }
}

function sendToSession(sessionId, message) {
  const entry = subscriptions.get(sessionId)
  if (!entry || entry.ws.readyState !== 1) {
    throw new Error('Not connected to this session')
  }
  entry.ws.send(JSON.stringify({ ...message, sessionId }))
  return { ok: true }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#0b0d12',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env.MIPHAM_DESKTOP_DEV_URL
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

ipcMain.handle('mipham:bootstrap', async () => {
  const daemon = await ensureDaemon()
  const workspaces = daemon.running ? await listWorkspaces() : []
  let config = null
  if (daemon.running) {
    try {
      config = await daemonFetch('GET', '/api/v1/config')
    } catch {
      config = null
    }
  }
  return {
    daemon: { running: daemon.running, port: daemon.port },
    workspaces,
    config,
    home: MIPHAM_HOME,
    platform: process.platform,
    desktopVersion: app.getVersion(),
  }
})

ipcMain.handle('mipham:info', () => ({
  platform: process.platform,
  version: app.getVersion(),
  home: MIPHAM_HOME,
}))

ipcMain.handle('mipham:pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: homedir(),
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

ipcMain.handle('mipham:trust-workspace', async (_event, dir) => {
  if (typeof dir !== 'string' || !dir) throw new Error('Directory path is required')
  const data = await daemonFetch('POST', '/api/v1/workspaces', { path: dir })
  return Array.isArray(data.directories) ? data.directories : []
})

ipcMain.handle('mipham:api', async (_event, { method, path, body }) => {
  const safePath = safeApiPath(path)
  return daemonFetch(String(method || 'GET').toUpperCase(), safePath, body)
})

ipcMain.handle('mipham:subscribe', async (_event, sessionId) => subscribe(sessionId))
ipcMain.handle('mipham:unsubscribe', async (_event, sessionId) => {
  closeSubscription(sessionId)
  return { ok: true }
})
ipcMain.handle('mipham:send', async (_event, { sessionId, message }) =>
  sendToSession(sessionId, message),
)

ipcMain.handle('mipham:open-external', async (_event, url) => {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return false
  await shell.openExternal(url)
  return true
})

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  for (const sessionId of [...subscriptions.keys()]) closeSubscription(sessionId)
  if (process.platform !== 'darwin') app.quit()
})
