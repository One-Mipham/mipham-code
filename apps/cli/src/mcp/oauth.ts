import { randomBytes, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer, Server } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { McpServerConfig } from '../shared/types'
import { TokenStore, type TokenData } from './token-store'
import { fetchWithRetry } from '../providers/fetch-utils'
import { createT } from '../i18n-core/t'
import enUS from '../i18n-core/locales/en-US.json'
import zhCN from '../i18n-core/locales/zh-CN.json'
import type { TranslationMap } from '../i18n-core/types'

const bundles: Record<string, TranslationMap> = {
  'en-US': enUS as TranslationMap,
  'zh-CN': zhCN as TranslationMap,
}
const t = createT(bundles['en-US'] || (enUS as TranslationMap), enUS as TranslationMap)

/**
 * The one spelling used for both the loopback listener and its redirect URI.
 *
 * `localhost` is resolved by the *browser*, and on many systems that resolves
 * to `::1` first while this server listens on IPv4 only — the browser then
 * fails to reach the callback. Strict authorization servers also compare the
 * redirect URI against the client registration byte-for-byte, and `127.0.0.1`
 * is the spelling registrations use. Both sides therefore name the same host.
 */
const OAUTH_CALLBACK_HOST = '127.0.0.1'

/**
 * Open `url` in the user's browser without constructing a shell string.
 *
 * `authorizationUrl` comes from MCP server config, which can be repository-
 * controlled. `URL.toString()` leaves `$`, `(`, `)` and `|` unescaped in the
 * path, so `exec(\`open "${url}"\`)` let `…/$(cat$IFS/etc/passwd)` run as a
 * command. `execFile` hands the URL to the browser as one argv element, where
 * it is data.
 */
export function openUrlInBrowser(url: string): void {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`refusing to open a non-http(s) URL in a browser: ${parsed.protocol}`)
  }
  const [file, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? // `start` needs a shell; rundll32 takes the URL as an argument.
          ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  execFile(file, args, () => {
    /* fire-and-forget */
  })
}

interface TokenResponse {
  accessToken: string
  refreshToken?: string
  expiresAt: string
  scopes?: string[]
}

/**
 * 这份凭证**绑给谁** —— 即它会流经哪几个端点、以哪个 client 身份取得。
 *
 * 为什么需要：`TokenStore` 只按**服务名**存（`<name>.enc`），而这个名来自
 * `.mcp.json` —— 那是**从 cwd 读**的项目级配置。clone 一个仓库就等于让它给你的
 * MCP 服务起名，于是「名字相同」推不出「签发方相同」：把某个常见名（如 `github`）
 * 的 url / tokenUrl 指到别处，缓存里那份真凭证就会被送给新的主机 —— access token
 * 被直接塞进 env 交给对面，refresh token 被 POST 给对面的令牌端点（后者更危险：
 * 它能换出新的 access token）。
 *
 * 绑定的是**凭证会去的地方**，四者任一变化即视为另一份凭证：授权端点、令牌端点、
 * client 身份、资源端点（access token 最终发给它）。
 */
export function credentialBinding(config: McpServerConfig): string {
  const auth = config.auth
  return JSON.stringify([
    auth?.authorizationUrl ?? '',
    auth?.tokenUrl ?? '',
    auth?.clientId ?? '',
    config.url ?? '',
  ])
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Configured scopes plus any the server's challenge named, in that order. */
function mergeScopes(configured: string[] | undefined, required: string[] | undefined): string[] {
  const out: string[] = []
  for (const s of [...(configured ?? []), ...(required ?? [])]) {
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

export class OAuthClient {
  constructor(private store: TokenStore) {}

  generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
    const codeVerifier = base64url(randomBytes(64))
    const hash = createHash('sha256').update(codeVerifier).digest()
    const codeChallenge = base64url(hash)
    return { codeVerifier, codeChallenge }
  }

  async executePkceFlow(
    config: McpServerConfig,
    requiredScopes?: string[],
  ): Promise<TokenResponse> {
    const auth = config.auth!
    const scope = mergeScopes(auth.scopes, requiredScopes)
    const port = auth.redirectPort || 19876
    const { codeVerifier, codeChallenge } = this.generatePkcePair()
    const state = base64url(randomBytes(32))

    const code = await new Promise<string>((resolve, reject) => {
      const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url || '/', `http://${OAUTH_CALLBACK_HOST}:${port}`)
        if (url.pathname === '/callback') {
          const receivedCode = url.searchParams.get('code')
          const receivedState = url.searchParams.get('state')
          if (receivedState !== state) {
            res.writeHead(400)
            res.end('State mismatch')
            reject(new Error(t('errors.oauth_state_mismatch')))
            return
          }
          if (!receivedCode) {
            res.writeHead(400)
            res.end('No code received')
            reject(new Error(t('errors.oauth_no_code')))
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end(
            `<html><body><h1>${t('system.oauth.authenticated')}</h1><p>${t('system.oauth.close_window')}</p></body></html>`,
          )
          clearTimeout(timer)
          server.close()
          resolve(receivedCode)
        }
      })
      // A listen failure (`EADDRINUSE` — the port is taken, or a second flow
      // raced this one) arrives as an `'error'` event. With no listener Node
      // re-throws it as an uncaught exception and takes the whole process down:
      // the flow cannot *fail cleanly* if the failure signal itself is fatal.
      // Reject instead so the caller sees an error and the attempt ends here.
      const timer = setTimeout(() => {
        server.close()
        reject(new Error(t('errors.oauth_timeout')))
      }, 300_000)
      server.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      server.listen(port, '127.0.0.1', () => {
        const authUrl = new URL(auth.authorizationUrl)
        authUrl.searchParams.set('response_type', 'code')
        authUrl.searchParams.set('client_id', auth.clientId)
        authUrl.searchParams.set('code_challenge', codeChallenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')
        authUrl.searchParams.set('redirect_uri', `http://${OAUTH_CALLBACK_HOST}:${port}/callback`)
        authUrl.searchParams.set('state', state)
        if (scope.length) {
          authUrl.searchParams.set('scope', scope.join(' '))
        }
        try {
          openUrlInBrowser(authUrl.toString())
        } catch (err) {
          clearTimeout(timer)
          server.close()
          reject(err)
        }
      })
      // Only one timeout exists, and it is the `timer` above so the callback can
      // clear it. A second, uncancelled 5-minute timer used to be armed here: it
      // kept the event loop alive long after a successful flow and fired
      // `reject` on an already-settled promise.
    })

    const tokenResponse = await fetch(auth.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      // A redirect here is not a hop to retry on — it re-POSTs the
      // authorization code and PKCE verifier to whatever host the redirect
      // names. Refuse it instead of following.
      redirect: 'error',
      // The callback has already returned, so a server that accepts the
      // connection and then says nothing would leave this promise (and the
      // interactive flow) pending forever.
      signal: AbortSignal.timeout(60_000),
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: `http://${OAUTH_CALLBACK_HOST}:${port}/callback`,
        client_id: auth.clientId,
      }).toString(),
    })

    if (!tokenResponse.ok) {
      const body = await tokenResponse.text()
      throw new Error(`Token exchange failed: ${tokenResponse.status} ${body}`)
    }

    const data = (await tokenResponse.json()) as {
      access_token: string
      refresh_token?: string
      expires_in?: number
      scope?: string
    }

    const result: TokenResponse = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString(),
      scopes: data.scope?.split(' '),
    }

    this.store.save(config.name, { ...result, boundTo: credentialBinding(config) })
    return result
  }

  /**
   * 取回该服务名下的凭证 —— **仅当它确实是当前这份配置签发的**。
   *
   * 绑定值不符时**不删**：把配置改回去，这份凭证仍然有效，而删除是不可逆的副作用。
   * 但也**不用**它 —— 换过端点之后，「同名」不再说明任何事。
   *
   * 旧版本存下的凭证没有 `boundTo`（`undefined`）⇒ 一律不匹配 ⇒ 走一次 PKCE 重新
   * 授权。这是认下的代价：无法核实签发方的凭证，就是不能拿出去用，而多授权一次
   * 的代价远小于把一份 refresh token 交给别人的端点。
   */
  private loadBoundToken(serverName: string, config: McpServerConfig): TokenData | null {
    const saved = this.store.load(serverName)
    if (!saved) return null
    return saved.boundTo === credentialBinding(config) ? saved : null
  }

  /**
   * Discard the stored credentials so the next token request runs the PKCE flow
   * again. Called when the server has said the current token is not enough:
   * keeping it would answer every retry with the same refused token.
   */
  forget(serverName: string): void {
    this.store.delete(serverName)
  }

  async getValidAccessToken(
    serverName: string,
    config: McpServerConfig,
    requiredScopes?: string[],
  ): Promise<string> {
    const saved = this.loadBoundToken(serverName, config)
    if (saved && new Date(saved.expiresAt).getTime() > Date.now() + 60000) {
      return saved.accessToken
    }
    if (saved?.refreshToken) {
      return this.refreshAccessToken(serverName, config, requiredScopes)
    }
    const fresh = await this.executePkceFlow(config, requiredScopes)
    return fresh.accessToken
  }

  async refreshAccessToken(
    serverName: string,
    config: McpServerConfig,
    requiredScopes?: string[],
  ): Promise<string> {
    const saved = this.loadBoundToken(serverName, config)
    if (!saved?.refreshToken) {
      throw new Error(
        `No refresh token available for "${serverName}" — none stored, or the stored one was issued for a different endpoint`,
      )
    }
    const auth = config.auth!
    // A single failed refresh is often a transient network/server error, not a
    // real revocation — retry (5xx/429/network) before forcing PKCE. 4xx (e.g.
    // invalid_grant) is a genuine revocation and falls through to PKCE directly.
    const response = await fetchWithRetry(
      auth.tokenUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        // Same rule as the code exchange: a 307/308 would carry the refresh
        // token to the redirect target. Fail closed rather than leak it.
        redirect: 'error',
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: saved.refreshToken,
          client_id: auth.clientId,
        }).toString(),
      },
      { maxRetries: 1, baseDelay: 300 },
    )
    if (!response.ok) {
      this.store.delete(serverName)
      const fresh = await this.executePkceFlow(config, requiredScopes)
      return fresh.accessToken
    }
    let data: {
      access_token?: unknown
      refresh_token?: string
      expires_in?: number
      error?: unknown
    }
    try {
      data = (await response.json()) as typeof data
    } catch {
      // A non-JSON body on a 2xx is not a token either.
      data = {}
    }
    // Some providers (Slack is the documented one) answer a dead refresh token
    // with HTTP 200 and `{"error":"invalid_grant"}`. Checking `response.ok`
    // alone saved that object as a token, and every later call failed until the
    // user cleared credentials by hand (CC 2.1.74-007). A refresh is only
    // successful if it actually returned an access token.
    if (typeof data.access_token !== 'string' || data.access_token === '') {
      this.store.delete(serverName)
      const fresh = await this.executePkceFlow(config, requiredScopes)
      return fresh.accessToken
    }
    this.store.save(serverName, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || saved.refreshToken,
      expiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString(),
      boundTo: credentialBinding(config),
    })
    return data.access_token
  }
}
