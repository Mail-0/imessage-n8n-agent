import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const agentID = 'fixture-agent'
const token = 'fixture-turn-token'
const secret = 'fixture-hmac-secret'
const credID = 'KeikiTestModel01'

test('n8n imports and runs the workflow with HMAC and Ed25519 signed turns', { timeout: 300_000 }, async () => {
  const calls = []
  let modelCalls = 0
  const service = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/keys') {
      res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] }))
      return
    }
    const raw = (await Array.fromAsync(req)).join('')
    const body = JSON.parse(raw)
    if (req.url === '/v1/chat/completions') {
      modelCalls++
      assert.equal(req.headers.authorization, 'Bearer fixture-model-key')
      if (body.messages.some(message => String(message.content).includes('fail-model'))) {
        res.statusCode = 500
        res.end('{"error":{"message":"model failed"}}')
        return
      }
      const tool = body.messages.find(message => message.role === 'tool')
      const message = tool
        ? { role: 'assistant', content: tool.content }
        : { role: 'assistant', content: null, tool_calls: [{ id: 'tool-1', type: 'function', function: { name: 'lookup_report_help', arguments: '{"input":"schedule"}' } }] }
      res.end(JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: tool ? 'stop' : 'tool_calls' }] }))
      return
    }
    calls.push({ path: req.url, auth: req.headers.authorization, body })
    res.end('{"ok":true}')
  })
  await new Promise(resolve => service.listen(0, '0.0.0.0', resolve))
  const internal = `http://host.docker.internal:${service.address().port}`
  const fixtures = await mkdtemp(join(tmpdir(), 'keiki-n8n-fixtures-'))
  await chmod(fixtures, 0o755)
  const localPort = process.env.N8N_TEST_PORT || '15678'
  const project = `keiki-n8n-test-${process.pid}`
  const env = { ...process.env, KEIKI_AGENT_ID: agentID, KEIKI_SIGNING_SECRET: secret, KEIKI_TURN_KEYS_URL: internal + '/keys', N8N_LOCAL_PORT: localPort, WEBHOOK_URL: `http://localhost:${localPort}/` }
  const dc = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'test/compose.test.yaml', ...args], { env, stdio: ['ignore', 'inherit', 'inherit'] })
  const cli = (...args) => dc('run', '--rm', '-T', '--no-deps', '-v', fixtures + ':/fixtures:ro', 'n8n', ...args)
  try {
    const workflow = JSON.parse(await readFile(new URL('../workflow.json', import.meta.url), 'utf8'))
    workflow.nodes.find(node => node.name === 'Chat model').credentials = { openAiApi: { id: credID, name: 'Fixture model' } }
    await writeFile(join(fixtures, 'workflow.json'), JSON.stringify(workflow))
    await writeFile(join(fixtures, 'credentials.json'), JSON.stringify([{
      id: credID, name: 'Fixture model', type: 'openAiApi',
      data: { apiKey: 'fixture-model-key', url: internal + '/v1' },
    }]))
    dc('build')
    cli('import:credentials', '--input=/fixtures/credentials.json')
    cli('import:workflow', '--input=/fixtures/workflow.json')
    cli('publish:workflow', '--id=' + workflow.id)
    dc('up', '-d', '--no-build')
    const url = `http://localhost:${localPort}`
    async function waitForWebhook() {
      for (let i = 0; ; i++) {
        const response = await fetch(url + '/webhook/keiki/turn', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        }).catch(() => null)
        if (response?.status === 401) return
        assert(i < 80, 'n8n webhook did not become ready: ' + (response?.status ?? 'unreachable'))
        await delay(500)
      }
    }
    await waitForWebhook()
    async function dispatch(id, opts = {}) {
      const raw = JSON.stringify({
        type: 'keiki.turn', version: 1, turnId: id, agentId: opts.wrongAgent ? 'other-agent' : agentID,
        conversationId: 'conversation-1', heldBack: false, silent: opts.silent || false, quietLoop: false,
        channel: { channel: 'imessage' }, messages: [{ messageId: 'message-1', text: opts.text || 'Can I schedule a report?' }],
        history: [], context: {}, instructions: '', deadline: new Date(Date.now() + 120_000).toISOString(),
        keiki: { apiBase: internal, turnUrl: internal + '/turns/' + id, mcpUrl: internal + '/mcp' },
      }, null, 2)
      const t = Math.floor(Date.now() / 1000)
      const headers = { 'Content-Type': 'application/json', 'Keiki-Turn-Id': id, 'Keiki-Turn-Token': opts.swapToken ? 'incorrect' : token }
      if (opts.ed) {
        const signature = sign(null, Buffer.from(`${t}.${token}.${raw}`), privateKey).toString('base64url')
        headers['Keiki-Signature-Ed25519'] = `t=${t},kid=fixture,v1=${signature}`
      } else {
        const signature = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')
        headers['Keiki-Signature'] = `t=${t},v1=${signature}`
      }
      return fetch(url + '/webhook/keiki/turn', { method: 'POST', headers, body: opts.tamper ? raw + '\n' : raw })
    }
    async function status(id, expected, opts) {
      const res = await dispatch(id, opts)
      const body = await res.json()
      assert.equal(res.status, expected, JSON.stringify(body))
      if (expected === 202) assert.deepEqual(body, { accepted: true })
    }
    async function completion(id, expected) {
      const path = `/turns/${id}/complete`
      for (let i = 0; i < 100; i++) {
        const call = calls.find(call => call.path === path)
        if (call) {
          assert.equal(call.auth, 'Bearer ' + token)
          assert.equal(call.body.status, expected)
          return
        }
        await delay(200)
      }
      assert.fail('No completion for ' + id)
    }
    function reply(id) {
      return calls.find(call => call.path === `/turns/${id}/messages`)
    }
    await status('tampered', 401, { tamper: true })
    await status('wrong', 401, { wrongAgent: true })
    assert.equal(modelCalls, 0)
    await status('hmac', 202)
    await completion('hmac', 'completed')
    assert.equal(reply('hmac').auth, 'Bearer ' + token)
    assert.equal(reply('hmac').body.idempotencyKey, 'hmac:reply')
    assert.match(reply('hmac').body.text, /require a Pro workspace/)
    assert.equal(modelCalls, 2)

    await status('silent', 202, { silent: true })
    await completion('silent', 'completed')
    assert.equal(reply('silent'), undefined)
    assert.equal(modelCalls, 2)
    await status('failed', 202, { text: 'fail-model' })
    await completion('failed', 'failed')
    assert.equal(reply('failed'), undefined)

    env.KEIKI_SIGNING_SECRET = ''
    dc('up', '-d', '--no-build', '--force-recreate')
    await waitForWebhook()
    await status('swapped', 401, { ed: true, swapToken: true })
    await status('ed', 202, { ed: true })
    await completion('ed', 'completed')
    assert.match(reply('ed').body.text, /require a Pro workspace/)
  } catch (error) {
    dc('logs', '--no-color', '--tail=100')
    throw error
  } finally {
    service.close()
    dc('down', '--volumes', '--remove-orphans')
    await rm(fixtures, { recursive: true, force: true })
  }
})
