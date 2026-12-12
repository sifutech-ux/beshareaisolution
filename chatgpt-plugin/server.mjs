import { pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import marketing from '../marketing/core.js'
import { catalogReader, planIds } from './catalog.mjs'

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
const count = z.number().int().min(0).max(1_000_000_000)
const ringgit = z.number().min(0).max(9_999_999_999.99).multipleOf(0.01)

function result(data) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] }
}

function createServer(readCatalog) {
  const server = new McpServer({ name: 'beshare-ai', version: '0.1.0' })
  server.registerTool('compare_beshare_plans', {
    title: 'Banding pakej BeShare',
    description: 'Return official BeShare plan descriptions, recurring prices, setup and promotion conditions from its public portal. Omit plans to compare all four.',
    inputSchema: z.strictObject({ plans: z.array(z.enum(planIds)).min(1).max(4).optional() }),
    annotations: { ...readOnly, openWorldHint: true }
  }, async ({ plans }) => {
    try {
      const catalog = await readCatalog()
      return result({ ...catalog, plans: catalog.plans.filter(plan => !plans || plans.includes(plan.id)) })
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Harga belum dapat disahkan. Semak https://beshareaisolution.com/#ekosistem atau cuba lagi.' }] }
    }
  })

  server.registerTool('calculate_campaign_metrics', {
    title: 'Kira prestasi kempen',
    description: 'Use BeShare AI Marketing rules to calculate ROAS, cost per enquiry (MYR), and click-through rate (%) from user-provided totals for one period. Only pass known numbers. Missing inputs or a zero denominator yield null.',
    inputSchema: z.strictObject({
      spend: ringgit.describe('Ad spend in MYR').optional(),
      revenue: ringgit.describe('Sales attributed to this campaign, in MYR').optional(),
      impressions: count.optional(), clicks: count.optional(), enquiries: count.optional()
    }),
    annotations: { ...readOnly, openWorldHint: false }
  }, async row => {
    const roasKnown = row.spend !== undefined && row.revenue !== undefined
    const costKnown = row.spend !== undefined && row.enquiries !== undefined
    const ctrKnown = row.clicks !== undefined && row.impressions !== undefined
    if (!roasKnown && !costKnown && !ctrKnown) {
      return { isError: true, content: [{ type: 'text', text: 'Perlu satu pasangan angka untuk tempoh sama: belanja dan jualan, belanja dan pertanyaan, atau klik dan paparan.' }] }
    }
    const metrics = marketing.metrics([row])
    return result({
      inputs: row,
      roas: roasKnown ? metrics.roas : null,
      costPerEnquiryMYR: costKnown ? metrics.cost_per_enquiry : null,
      ctrPercent: ctrKnown ? metrics.ctr : null
    })
  })
  return server
}

export function createApp({ readCatalog = catalogReader(), publicHost = process.env.MCP_PUBLIC_HOST } = {}) {
  const allowedHosts = ['127.0.0.1', 'localhost', '[::1]']
  if (publicHost) allowedHosts.push(publicHost)
  const app = createMcpExpressApp({ allowedHosts })
  app.disable('x-powered-by')
  app.post('/mcp', async (req, res) => {
    // ChatGPT connects server-to-server. No browser origin needs access.
    if (req.headers.origin !== undefined) return res.sendStatus(403)
    const server = createServer(readCatalog)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => { void server.close() })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } })
    }
  })
  app.all('/mcp', (_req, res) => res.set('Allow', 'POST').sendStatus(405))
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1')
}
