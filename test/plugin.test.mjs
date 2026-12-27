import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, Config } from '../index.js'

function makeFakeHarness(initialMode = 'session', initial = {}) {
  const target = {
    calls: 0,
    async confine(argv, policy) {
      this.calls += 1
      return { argv: ['bwrap', '--unshare-pid', '--tmpfs', '/tmp', '--', ...argv], enforcement: 'full' }
    },
  }
  let mode = initialMode
  let perCallTmpdir = initial.perCallTmpdir ?? true
  let callDirMaxAgeMinutes = initial.callDirMaxAgeMinutes ?? 30
  let sweepMaxAgeHours = initial.sweepMaxAgeHours ?? 24
  const disposers = []
  const events = {}
  const ctx = {
    sandbox: target, // 无 symbols.original 时退回自身，兼容真实 proxy 与普通实例
    logger: { info() {}, warn() {}, error() {} },
    on(ev, fn) { (events[ev] ??= []).push(fn) },
    effect(fn) { const d = fn(); disposers.push(d); return d },
    // 故意不提供 provide：若插件试图调用 provide 注册 sandbox 会直接抛 TypeError
  }
  const applyCfg = (extra = {}) => apply(ctx, {
    mode: { get: () => mode },
    perCallTmpdir: { get: () => perCallTmpdir },
    callDirMaxAgeMinutes: { get: () => callDirMaxAgeMinutes },
    sweepMaxAgeHours: { get: () => sweepMaxAgeHours },
    root: initial.root ?? `${process.env.TMPDIR || '/tmp'}/tmp-shared-unit-test`,
    ...extra,
  })
  return {
    target, ctx, applyCfg,
    setMode(m) { mode = m },
    setPerCallTmpdir(v) { perCallTmpdir = v },
    setCallDirMaxAgeMinutes(v) { callDirMaxAgeMinutes = v },
    setSweepMaxAgeHours(v) { sweepMaxAgeHours = v },
    emit(name, payload) { for (const fn of events[name] ?? []) fn(payload) },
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

test('Config declares all four settings volatile so configForms can write them', () => {
  for (const field of ['mode', 'perCallTmpdir', 'callDirMaxAgeMinutes', 'sweepMaxAgeHours']) {
    assert.equal(Config.dict[field]?.meta?.volatile, true, `${field} must be volatile`)
  }
})

test('volatile perCallTmpdir and callDirMaxAgeMinutes refs apply live without reload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tmp-shared-live-'))
  const h = makeFakeHarness('session', { root, perCallTmpdir: true, callDirMaxAgeMinutes: 10 })
  try {
    const sessionDir = join(root, 'S-live')
    mkdirSync(join(sessionDir, 'call-old-empty'), { recursive: true })
    const old = (Date.now() - 20 * 60_000) / 1000
    utimesSync(join(sessionDir, 'call-old-empty'), old, old)

    h.applyCfg()

    const withPerCall = await h.ctx.sandbox.confine(['true'], { mode: 'workspace-write', sessionId: 'S-live' })
    assert.ok(withPerCall.argv.join(' ').includes('--setenv TMPDIR /tmp/call-'), 'perCallTmpdir=true adds per-call TMPDIR')
    assert.equal(existsSync(join(sessionDir, 'call-old-empty')), false, '20 min empty call dir removed under live 10 min threshold')

    h.setPerCallTmpdir(false)
    const withoutPerCall = await h.ctx.sandbox.confine(['true'], { mode: 'workspace-write', sessionId: 'S-live' })
    assert.ok(!withoutPerCall.argv.join(' ').includes('call-'), 'perCallTmpdir=false disables per-call TMPDIR without reload')
  } finally {
    await h.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('changing sweepMaxAgeHours ref sweeps on loader/volatile-update', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tmp-shared-sweep-'))
  const h = makeFakeHarness('session', { root, sweepMaxAgeHours: 12 })
  try {
    const stale = join(root, 'old-session')
    mkdirSync(stale, { recursive: true })
    const old = (Date.now() - 2 * 3_600_000) / 1000
    utimesSync(stale, old, old)

    h.applyCfg()
    assert.equal(existsSync(stale), true, '2h old dir kept with 12h threshold at startup')

    h.setSweepMaxAgeHours(1)
    h.emit('loader/volatile-update', [['sweepMaxAgeHours']])
    assert.equal(existsSync(stale), false, 'sweep runs immediately after threshold changes')
  } finally {
    await h.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
