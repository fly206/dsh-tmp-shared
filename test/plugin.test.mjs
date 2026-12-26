import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../index.js'

function makeFakeHarness(initialMode = 'session') {
  const target = {
    calls: 0,
    async confine(argv, policy) {
      this.calls += 1
      return { argv: ['bwrap', '--unshare-pid', '--tmpfs', '/tmp', '--', ...argv], enforcement: 'full' }
    },
  }
  let mode = initialMode
  const disposers = []
  const events = {}
  const ctx = {
    sandbox: target, // 无 symbols.original 时退回自身，兼容真实 proxy 与普通实例
    logger: { info() {}, warn() {}, error() {} },
    on(ev, fn) { (events[ev] ??= []).push(fn) },
    effect(fn) { const d = fn(); disposers.push(d); return d },
    // 故意不提供 provide：若插件试图调用 provide 注册 sandbox 会直接抛 TypeError
  }
  const applyCfg = (extra = {}) => apply(ctx, { mode: { get: () => mode }, root: `${process.env.TMPDIR || '/tmp'}/tmp-shared-unit-test`, ...extra })
  return {
    target, ctx, applyCfg,
    setMode(m) { mode = m },
    async dispose() { while (disposers.length) disposers.pop()() },
  }
}

test('wraps existing sandbox.confine without provide and restores on dispose', async () => {
  const h = makeFakeHarness('session')
  const originalFn = h.target.confine
  h.applyCfg()

  assert.notEqual(h.target.confine, originalFn, 'confine replaced by wrapper')
  const r1 = await h.ctx.sandbox.confine(['echo', 'hi'], { mode: 'workspace-write', workspaceRoot: '/tmp', sessionId: 'S1' })
  assert.ok(r1.argv.join(' ').includes(`--bind ${h.target ? (process.env.TMPDIR || '/tmp') + '/tmp-shared-unit-test/S1' : ''} /tmp`), 'session mode binds session dir')

  await h.dispose()
  assert.equal(h.target.confine, originalFn, 'original confine restored after dispose')
  assert.equal(Object.getOwnPropertyDescriptor(h.target, 'confine').value, originalFn, 'original own descriptor restored')
})

test('respects volatile mode changes instantly without re-mounting', async () => {
  const h = makeFakeHarness('per-call')
  h.applyCfg()
  const policy = { mode: 'workspace-write', workspaceRoot: '/tmp', sessionId: 'S2' }

  const perCall = await h.ctx.sandbox.confine(['true'], policy)
  assert.ok(perCall.argv.includes('--tmpfs'), 'per-call keeps --tmpfs')

  h.setMode('host')
  const host = await h.ctx.sandbox.confine(['true'], policy)
  assert.ok(host.argv.join(' ').includes('--bind /tmp /tmp'), 'host mode instantly active')

  h.setMode('session')
  const sess = await h.ctx.sandbox.confine(['true'], policy)
  assert.ok(!sess.argv.join(' ').includes('--bind /tmp /tmp'), 'session mode does not bind host /tmp directly')
  await h.dispose()
})

test('read-only and non-bwrap argv are never rewritten, double wrap not clobbered on stale dispose', async () => {
  const h = makeFakeHarness('host')
  h.applyCfg()
  const ro = await h.ctx.sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/tmp' })
  assert.ok(!ro.argv.join(' ').includes('--bind /tmp /tmp'), 'read-only untouched')

  // 第二个包装器（比如重复 apply）覆盖后，第一个卸载不应把新的还原掉
  const firstRestore = []
  const ctx2 = {
    sandbox: h.target, logger: h.ctx.logger,
    on() {}, effect(fn) { firstRestore.push(fn()) },
  }
  apply(ctx2, { mode: 'per-call' })
  const afterSecond = h.target.confine
  await h.dispose()
  assert.equal(h.target.confine, afterSecond, 'stale restore leaves newer wrapper untouched')
  for (const fn of firstRestore) fn()
})

test('prototype method restored by deleting own property on dispose', async () => {
  class FakeSandbox { async confine(argv) { return { argv: ['bwrap', '--tmpfs', '/tmp', '--', ...argv] } } }
  const target = new FakeSandbox()
  const disposers = []
  const ctx = { sandbox: target, logger: { info() {}, error() {}, warn() {} }, on() {}, effect(fn) { disposers.push(fn()) } }
  apply(ctx, { mode: 'host' })
  assert.ok(Object.prototype.hasOwnProperty.call(target, 'confine'), 'wrapper own property installed')
  while (disposers.length) disposers.pop()()
  assert.equal(Object.prototype.hasOwnProperty.call(target, 'confine'), false, 'own property deleted for prototype method')
  assert.equal(typeof target.confine, 'function')
})
