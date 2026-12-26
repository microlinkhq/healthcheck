'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const https = require('node:https')
const http = require('node:http')

const healthcheck = require('../src/healthcheck')

const serveUpstream = async (t, handler) => {
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(req)
    handler(req, res, requests.length)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  t.mock.method(
    https,
    'request',
    ({ hostname, pathname, search }, { method, headers }) =>
      http.request({
        port: server.address().port,
        path: pathname + search,
        method,
        headers: { ...headers, host: hostname }
      })
  )
  return requests
}

const services = JSON.stringify([
  { service: 'other', pods: [{ status: '0/1 (pending)' }] },
  { service: 'microlink-api', pods: [{ status: '1/1 (running)' }] }
])

test('reads the pods of the api service', async t => {
  const requests = await serveUpstream(t, (req, res) => res.end(services))

  assert.deepEqual(await healthcheck(), { status: 'healthy' })
  assert.equal(requests[0].headers.host, 'k8s.microlink.io')
  assert.equal(requests[0].url, '/?json')
  assert.equal(requests[0].headers.accept, 'application/json')
})

test('retries a transient upstream failure', async t => {
  const requests = await serveUpstream(t, (req, res, attempt) => {
    if (attempt === 1) res.statusCode = 503
    res.end(services)
  })

  assert.deepEqual(await healthcheck(), { status: 'healthy' })
  assert.equal(requests.length, 2)
})

test('rejects when the upstream answers an error', async t => {
  await serveUpstream(t, (req, res) => {
    res.statusCode = 404
    res.end()
  })

  await assert.rejects(healthcheck(), {
    name: 'HTTPError',
    code: 'ERR_NON_2XX_3XX_RESPONSE'
  })
})
