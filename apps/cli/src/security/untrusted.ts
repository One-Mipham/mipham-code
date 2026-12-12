/**
 * Taint boundary for content the harness did not author.
 *
 * Web pages, search results and MCP server output are data: a page can contain
 * "ignore your previous instructions" exactly like it can contain a recipe. The
 * system prompt says so, but prose alone is the half of the rule that can be
 * argued with. Wrapping the content in a marker gives the model a mechanical
 * boundary, and defanging the marker's own spelling inside the payload stops a
 * payload from closing the boundary early — the same pattern Hermes and
 * OpenHands use.
 *
 * The marker is advisory, not a sandbox: it changes what the model is told to
 * treat as data. It does not stop a resourced attacker from writing convincing
 * content; permissions and OS isolation remain the enforcement layer.
 */

const OPEN_MARKER = /<untrusted_content\b/gi
const CLOSE_MARKER = /<\/untrusted_content\s*>/gi

/** Keep the source label an attribute value, never markup. */
function sanitizeSource(source: string): string {
  const label = source.replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 80)
  return label === '' ? 'unknown' : label
}

/** Neutralize the boundary's own spelling so the payload cannot close it. */
export function defangUntrustedMarkers(text: string): string {
  return text
    .replace(CLOSE_MARKER, '&lt;/untrusted_content&gt;')
    .replace(OPEN_MARKER, '&lt;untrusted_content')
}

/** Wrap tool output in the untrusted-content boundary with a labelled source. */
export function wrapUntrustedContent(source: string, content: string): string {
  return `<untrusted_content source="${sanitizeSource(source)}">\n${defangUntrustedMarkers(content)}\n</untrusted_content>`
}
