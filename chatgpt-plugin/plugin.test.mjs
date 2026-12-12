import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { catalogReader, parseCatalog } from './catalog.mjs'
import { createApp } from './server.mjs'

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
let http, client, url, requests = 0
before(async () => {
  const readCatalog = catalogReader(async () => { requests++; return new Response(html) })
  http = createApp({ readCatalog }).listen(0, '127.0.0.1')
  await once(http, 'listening')
  url = new URL('http://127.0.0.1:' + http.address().port + '/mcp')
  client = new Client({ name: 'beshare-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(url))
})
after(async () => { await client?.close(); if (http) await new Promise(resolve => http.close(resolve)) })

test('the MCP client discovers two read-only tools', async () => {
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(t => t.name).sort(), ['calculate_campaign_metrics', 'compare_beshare_plans'])
  assert.ok(tools.every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint))
})
test('catalog returns source, full conditions and the requested subset', async () => {
  const get = plans => client.callTool({ name: 'compare_beshare_plans', arguments: plans ? { plans } : {} })
  const all = (await get()).structuredContent
  assert.equal(all.plans.length, 4)
  assert.match(all.generalTerms, /cukai/)
  for (const plan of all.plans) {
    assert.match(plan.source, /^https:\/\/beshareaisolution\.com\/#/)
    assert.match(plan.price, /RM/)
    assert.match(plan.name, /BeShare/)
    assert.ok(plan.description.length > 30 && plan.conditions.length > 15)
  }
  const os = (await get(['ai-os'])).structuredContent
  assert.deepEqual(os.plans.map(p => p.id), ['ai-os'])
  assert.deepEqual(os.plans[0], all.plans.find(p => p.id === 'ai-os'))
  assert.equal(requests, 1)
})
test('unreadable catalog fails closed and a later refresh can recover', async () => {
  assert.throws(() => parseCatalog('<html></html>'))
  let available = false
  const read = catalogReader(async () => available ? new Response(html) : new Response('', { status: 503 }))
  await assert.rejects(read())
  available = true
  assert.equal((await read()).plans.length, 4)
})
const calculate = args => client.callTool({ name: 'calculate_campaign_metrics', arguments: args })
test('returns BeShare Marketing metrics for known totals', async () => {
  const args = { spend: 200, revenue: 800, enquiries: 20, clicks: 50, impressions: 1000 }
  assert.deepEqual((await calculate(args)).structuredContent, { inputs: args, roas: 4, costPerEnquiryMYR: 10, ctrPercent: 5 })
})
test('keeps zero values distinct from unknown inputs and undefined ratios', async () => {
  assert.deepEqual((await calculate({ spend: 12.25, revenue: 0 })).structuredContent, {
    inputs: { spend: 12.25, revenue: 0 }, roas: 0, costPerEnquiryMYR: null, ctrPercent: null
  })
  const result = (await calculate({ spend: 0, revenue: 40, enquiries: 0, clicks: 0, impressions: 0 })).structuredContent
  assert.equal(result.roas, null)
  assert.equal(result.costPerEnquiryMYR, null)
  assert.equal(result.ctrPercent, null)
})
test('rejects incomplete inputs, invalid numbers and additional fields', async () => {
  for (const args of [{}, { spend: 50 }, { spend: -1, revenue: 2 }, { spend: 0.123, revenue: 1 },
    { clicks: 1.5, impressions: 10 }, { spend: 10, revenue: 20, contact: 'example' }]) {
    assert.equal((await calculate(args)).isError, true)
  }
})
test('rejects browser origins and unexpected host headers', async () => {
  for (const headers of [{ Origin: 'https://example.org' }, { Host: 'example.org' }]) {
    const req = request(url, { method: 'POST', headers })
    const response = once(req, 'response')
    req.end()
    const [res] = await response
    res.resume()
    assert.equal(res.statusCode, 403)
  }
})
