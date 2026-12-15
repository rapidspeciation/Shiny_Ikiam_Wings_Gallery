import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CF_BEACON_URL,
  buildCloudflareBeaconTag,
  cloudflareWebAnalytics
} from '../vite.config.js'

const VALID_TOKEN = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4'

test('unset or blank token emits zero beacon tags', () => {
  assert.equal(buildCloudflareBeaconTag(undefined), null)
  assert.equal(buildCloudflareBeaconTag(''), null)
  assert.equal(buildCloudflareBeaconTag('   '), null)

  const plugin = cloudflareWebAnalytics({ command: 'build', token: '', spa: '' })
  assert.deepEqual(plugin.transformIndexHtml(), [])
})

test('malformed or unsafe tokens are rejected cleanly', () => {
  for (const bad of [
    'not-a-hex-token!',
    'abc123',
    '<script>alert(1)</script>',
    'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4" onclick="x()',
    'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'
  ]) {
    assert.equal(buildCloudflareBeaconTag(bad), null, `should reject ${bad}`)
  }
})

test('valid token injects deferred cookie-free Cloudflare beacon in build mode only', () => {
  const tag = buildCloudflareBeaconTag(`  ${VALID_TOKEN}  `)
  assert.deepEqual(tag, {
    tag: 'script',
    attrs: {
      defer: true,
      src: CF_BEACON_URL,
      'data-cf-beacon': JSON.stringify({ token: VALID_TOKEN }),
    },
    injectTo: 'body',
  })

  // Optional spa: false kill-switch
  const noSpa = buildCloudflareBeaconTag(VALID_TOKEN, 'false')
  assert.equal(noSpa.attrs['data-cf-beacon'], JSON.stringify({ token: VALID_TOKEN, spa: false }))

  // Dev server (`serve`) never emits the beacon even when token is set
  const devPlugin = cloudflareWebAnalytics({ command: 'serve', token: VALID_TOKEN, spa: '' })
  assert.deepEqual(devPlugin.transformIndexHtml(), [])

  // Production `build` emits the tag
  const buildPlugin = cloudflareWebAnalytics({ command: 'build', token: VALID_TOKEN, spa: '' })
  assert.deepEqual(buildPlugin.transformIndexHtml(), [tag])
})

test('deploy.yml wires VITE_CF_BEACON_TOKEN (omitted on PRs) and VITE_R2_MEDIA_BASE via repo vars', () => {
  const yml = readFileSync('.github/workflows/deploy.yml', 'utf8')
  assert.match(yml, /VITE_CF_BEACON_TOKEN:\s*\$\{\{\s*github\.event_name != 'pull_request' && vars\.VITE_CF_BEACON_TOKEN \|\| ''\s*\}\}/)
  assert.match(yml, /VITE_R2_MEDIA_BASE:\s*\$\{\{\s*vars\.VITE_R2_MEDIA_BASE \|\| ''\s*\}\}/)
  assert.doesNotMatch(yml, /secrets\.VITE_CF_BEACON_TOKEN/)
})
