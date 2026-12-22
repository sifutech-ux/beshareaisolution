import { load } from 'cheerio'

const portal = 'https://beshareaisolution.com/'
export const planIds = ['copilot', 'ai-os', 'marketing', 'pakej-lengkap']
const clean = node => node.text().replace(/\s+/g, ' ').trim()

export function parseCatalog(html) {
  const $ = load(html)
  const section = $('#ekosistem')
  const plans = planIds.map(id => {
    const card = section.find('article#' + id)
    const description = card.find('.kad__isi > p, div > h3 + p').first()
    const plan = {
      id,
      name: clean(description.find('u').first()) || clean(card.find('h3')),
      description: clean(description),
      price: clean(card.find('.harga')),
      conditions: clean(card.find('.syarat')),
      source: portal + '#' + id
    }
    if (!plan.name || !plan.description || !plan.price || !plan.conditions) {
      throw new Error('Maklumat pakej tidak lengkap di portal.')
    }
    return plan
  })
  const generalTerms = clean(section.find('.nota-pratonton'))
  if (!generalTerms) throw new Error('Syarat harga tidak tersedia di portal.')
  return { plans, generalTerms, source: portal + '#ekosistem' }
}

// Only the same public homepage is fetched, regardless of the tool arguments.
export function catalogReader(fetchPage = fetch) {
  let latest
  let pending
  async function refresh() {
    const response = await fetchPage(portal, {
      signal: AbortSignal.timeout(10000), redirect: 'error', headers: { Accept: 'text/html' }
    })
    if (!response.ok) throw new Error('Portal tidak tersedia.')
    const catalog = parseCatalog(await response.text())
    latest = { ...catalog, checkedAt: new Date().toISOString() }
    return latest
  }
  return async function read() {
    if (latest && Date.now() - Date.parse(latest.checkedAt) < 300000) return latest
    pending ??= refresh().finally(() => { pending = undefined })
    return pending
  }
}
