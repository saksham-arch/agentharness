// A minimal stdio MCP server for gateway tests: three tools, newline-delimited JSON-RPC.
import readline from 'node:readline'
const TOOLS = [
  { name: 'get_order', description: 'Look up an order by id', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } } } },
  { name: 'issue_refund', description: 'Refund an order', inputSchema: { type: 'object', properties: { order_id: { type: 'string' }, amount_usd: { type: 'number' } } } },
  { name: 'mcp__zendesk__delete_ticket', description: 'Delete a ticket', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
]
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } })
  else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `ran ${m.params.name} ${JSON.stringify(m.params.arguments ?? {})}` }] } })
})
