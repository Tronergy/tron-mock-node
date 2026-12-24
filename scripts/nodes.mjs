export const NODES = { trongrid: 'https://api.trongrid.io', publicnode: 'https://tron-rpc.publicnode.com' }
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function call(node, path, body, tries = 8) {
  await pause(1200)
  const response = await fetch(`${NODES[node]}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await response.text()
  if (response.status === 429 && tries > 1) {
    await pause(8000)
    return call(node, path, body, tries - 1)
  }
  let answer = text.trim()
  try { answer = JSON.parse(text) } catch {}
  return { status: response.status, contentType: response.headers.get('content-type'), answer }
}
