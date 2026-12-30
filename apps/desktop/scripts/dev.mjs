import { spawn } from 'node:child_process'

const DEV_URL = 'http://localhost:5183'
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

const vite = spawn(pnpm, ['exec', 'vite', '--port', '5183', '--strictPort'], {
  stdio: 'inherit',
  env: process.env,
})

let electron = null
let stopping = false

function stop(code = 0) {
  if (stopping) return
  stopping = true
  if (electron && !electron.killed) electron.kill()
  if (!vite.killed) vite.kill()
  process.exit(code)
}

async function waitForServer() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      const res = await fetch(DEV_URL)
      if (res.ok) return true
    } catch {
      // not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

const ready = await waitForServer()
if (!ready) {
  console.error('Vite dev server did not start in time')
  stop(1)
} else {
  electron = spawn(pnpm, ['exec', 'electron', '.'], {
    stdio: 'inherit',
    env: { ...process.env, MIPHAM_DESKTOP_DEV_URL: DEV_URL },
  })
  electron.on('exit', (code) => stop(code ?? 0))
}

vite.on('exit', (code) => stop(code ?? 0))
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
