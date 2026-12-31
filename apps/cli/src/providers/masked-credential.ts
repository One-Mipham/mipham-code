import { CREDENTIAL_SENTINEL } from '../core/credential-masker/types'

/** Vars already reported — a warning per request would be noise. */
const warned = new Set<string>()

/**
 * Warn once when an env credential resolves to the credential-masking sentinel.
 *
 * A `mipham` process started from Mipham Code's Bash tool inherits env vars in
 * which every secret is `__MIPHAM_CREDENTIAL_MASKED__` (the credential masker's
 * replacement). Sending that as the API key fails with an opaque 401 and sends
 * the caller hunting through config and keys — say the cause on stderr instead.
 */
export function warnIfMaskedEnvCredential(
  varName: string,
  value: string | undefined,
  warnPrefix: string,
): void {
  if (value !== CREDENTIAL_SENTINEL) return
  const key = `${warnPrefix}:${varName}`
  if (warned.has(key)) return
  warned.add(key)
  process.stderr.write(
    `⚠ ${warnPrefix} references $${varName}, whose value is the credential-masking sentinel ` +
      `(${CREDENTIAL_SENTINEL}) — a parent Mipham Code session masks credentials for its Bash ` +
      `tool. Run this command from your own terminal to use the real credential.\n`,
  )
}
