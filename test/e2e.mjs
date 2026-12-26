/**
 * 端到端测试（0.3 包装器版）：
 * 先创建真实的内置 LocalSandboxProvider，再通过 apply() 包装它的 confine，
 * 用真实 bwrap 验证三种 /tmp 模式与卸载还原。
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH_ENTRY = process.env.DSH_INSTALL_DIR ? `${process.env.DSH_INSTALL_DIR}/package.json` : (process.argv[1] ?? '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js')
const requireFromDsh = createRequire(DSH_ENTRY)
const load = spec => import(pathToFileURL(requireFromDsh.resolve(spec)).href)

const { Context } = await load('@deepseek-ai/cordis')
const { LocalSandboxProvider } = await load('@deepseek-ai/dsh-sandbox-local')
const { apply } = await import('../index.js')

const ROOT = join(process.cwd(), '.e2e-tmp-root')
const WORKSPACE = process.cwd()

let passed = 0
let failed = 0
function check(name, condition, detail) {
  if (condition) { passed += 1; console.log(`  ok   ${name}`) }
  else { failed += 1; console.error(`  FAIL ${name}${detail ? `\n       ${detail}` : ''}`) }
}

function makeSandbox(opts) {
  const ctx = new Context()
  new LocalSandboxProvider(ctx, { runnerCommand: [], runnerFailureSignatures: [], probeTimeoutMs: 5000 })
  const disposers = []
  const wrapped = {
    sandbox: ctx.sandbox,
    logger: ctx.logger,
    on: (ev, fn) => ctx.on(ev, fn),
    effect: (fn, label) => { const d = ctx.effect(fn, label); disposers.push(d); return d },
  }
  apply(wrapped, opts)
  return {
    sandbox: ctx.sandbox,
    dispose() { while (disposers.length) disposers.pop()() },
  }
}

function runConfined(sandbox, script, policy) {
  return sandbox.confine(['bash', '-c', script], policy).then(confined =>
    spawnSync(confined.argv[0], confined.argv.slice(1), { encoding: 'utf8' }))
}

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

const policy = () => ({ mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-e2e' })

console.log('会话内 /tmp 跨调用共享（包装内置 sandbox）')
const env1 = makeSandbox({ root: ROOT, mode: 'session', perCallTmpdir: true, sweepMaxAgeHours: 24 })
const first = runConfined(env1.sandbox, 'echo hello-from-call-1 > /tmp/e2e-marker.txt', policy())
const f1 = await first
check('命令退出码为 0', f1.status === 0, f1.stderr)
check('产物落在会话目录里', existsSync(join(ROOT, 'sess-e2e', 'e2e-marker.txt')))
const second = await runConfined(env1.sandbox, 'cat /tmp/e2e-marker.txt', policy())
check('跨调用读到上次的产物', second.stdout.includes('hello-from-call-1'), second.stdout)
const anonymous = await env1.sandbox.confine(['bash', '-c', 'true'], { mode: 'workspace-write', workspaceRoot: WORKSPACE })
check('agentless 不改写（仍是 --tmpfs）', anonymous.argv.includes('--tmpfs'))
const t1 = (await runConfined(env1.sandbox, 'echo "$TMPDIR"', policy())).stdout.trim()
const t2 = (await runConfined(env1.sandbox, 'echo "$TMPDIR"', policy())).stdout.trim()
check('TMPDIR 指向 /tmp/call-* 且互不碰撞', t1.startsWith('/tmp/call-') && t1 !== t2, `${t1} vs ${t2}`)
const ro = await env1.sandbox.confine(['bash', '-c', 'true'], { mode: 'read-only', workspaceRoot: WORKSPACE, sessionId: 'sess-e2e' })
check('read-only 不改写', !ro.argv.join(' ').includes('/tmp'))

console.log('\n卸载还原：停用包装器后立即恢复内置行为')
const cleanPolicy = await env1.sandbox.confine(['bash', '-c', 'true'], policy())
env1.dispose()
const afterDispose = await env1.sandbox.confine(['bash', '-c', 'true'], policy())
check('卸载后内置 confine 保留 --tmpfs（无会话 bind）', afterDispose.argv.includes('--tmpfs') && !afterDispose.argv.join(' ').includes(ROOT), afterDispose.argv.join(' '))
void cleanPolicy

console.log('\n会话隔离与并行安全')
const env2 = makeSandbox({ root: ROOT, mode: 'session', perCallTmpdir: true, sweepMaxAgeHours: 24 })
const sessA = await runConfined(env2.sandbox, 'echo from-A > /tmp/same-name.txt', { mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-A' })
const sessB = await runConfined(env2.sandbox, 'echo from-B > /tmp/same-name.txt', { mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-B' })
check('两个会话都成功', sessA.status === 0 && sessB.status === 0)
check('会话 A / B 互不串目录', readFileSync(join(ROOT, 'sess-A', 'same-name.txt'), 'utf8').includes('from-A') && readFileSync(join(ROOT, 'sess-B', 'same-name.txt'), 'utf8').includes('from-B'))
const [par1, par2] = await Promise.all([
  runConfined(env2.sandbox, 'sleep 0.2; echo P1 > "$TMPDIR/same.txt"; cat "$TMPDIR/same.txt"', policy()),
  runConfined(env2.sandbox, 'echo P2 > "$TMPDIR/same.txt"; cat "$TMPDIR/same.txt"', policy()),
])
check('并行调用互不覆盖', par1.stdout.trim() === 'P1' && par2.stdout.trim() === 'P2', `${par1.stdout} / ${par2.stdout}`)
env2.dispose()

console.log('\n清扫与回收')
const sweepRoot = join(process.cwd(), '.e2e-sweep-root')
const stale = join(sweepRoot, 'stale-session')
const fresh = join(sweepRoot, 'fresh-session')
rmSync(sweepRoot, { recursive: true, force: true })
mkdirSync(stale, { recursive: true }); mkdirSync(fresh, { recursive: true })
const old = (Date.now() - 48 * 3_600_000) / 1000
utimesSync(stale, old, old)
const sweepEnv = makeSandbox({ root: sweepRoot, perCallTmpdir: false, sweepMaxAgeHours: 24 })
check('48h 未动的目录被删、新目录保留', !existsSync(stale) && existsSync(fresh))
sweepEnv.dispose()
rmSync(sweepRoot, { recursive: true, force: true })

const recycleRoot = join(process.cwd(), '.e2e-recycle-root')
rmSync(recycleRoot, { recursive: true, force: true })
const recycleEnv = makeSandbox({ root: recycleRoot, perCallTmpdir: true, callDirMaxAgeMinutes: 30 })
const sessDir = join(recycleRoot, 'sess-R')
mkdirSync(sessDir, { recursive: true })
const staleEmpty = join(sessDir, 'call-old-empty'), staleUsed = join(sessDir, 'call-old-used'), keepFile = join(sessDir, 'keep.txt')
mkdirSync(staleEmpty, { recursive: true }); mkdirSync(staleUsed, { recursive: true })
writeFileSync(join(staleUsed, 'data.txt'), 'x'); writeFileSync(keepFile, 'keep me')
utimesSync(staleEmpty, ancient(), ancient()); utimesSync(staleUsed, ancient(), ancient())
function ancient() { return (Date.now() - 2 * 3_600_000) / 1000 }
await recycleEnv.sandbox.confine(['bash', '-c', 'true'], { mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-R' })
check('空陈旧 call 目录被回收、有文件与普通文件保留', !existsSync(staleEmpty) && existsSync(join(staleUsed, 'data.txt')) && existsSync(keepFile))
recycleEnv.dispose()
rmSync(recycleRoot, { recursive: true, force: true })

console.log('\nhost 模式：共享宿主 /tmp')
const hostEnv = makeSandbox({ root: ROOT, mode: { get: () => 'host' }, perCallTmpdir: true, sweepMaxAgeHours: 24 })
const hostRun = await runConfined(hostEnv.sandbox, 'echo host-mode > /tmp/e2e-host-marker.txt; echo "$TMPDIR"', policy())
check('host 模式 TMPDIR=/tmp 且产物落宿主 /tmp', hostRun.status === 0 && hostRun.stdout.trim() === '/tmp' && existsSync('/tmp/e2e-host-marker.txt'), `${hostRun.stdout} ${hostRun.stderr}`)
rmSync('/tmp/e2e-host-marker.txt', { force: true })
hostEnv.dispose()

console.log('\nper-call 模式：维持 DSH 默认的单命令 tmpfs')
const callEnv = makeSandbox({ root: ROOT, mode: 'per-call', perCallTmpdir: true, sweepMaxAgeHours: 24 })
const callConfined = await callEnv.sandbox.confine(['bash', '-c', 'echo per-call > /tmp/e2e-call-marker.txt'], policy())
const callRun = spawnSync(callConfined.argv[0], callConfined.argv.slice(1), { encoding: 'utf8' })
const callVisible = spawnSync('bash', ['-c', 'cat /tmp/e2e-call-marker.txt'], { encoding: 'utf8' })
check('per-call 保留 --tmpfs 且宿主不可见写入内容', callConfined.argv.join(' ').includes('--tmpfs') && callRun.status === 0 && !callVisible.stdout.includes('per-call'))
callEnv.dispose()

console.log(`\n${passed} 项通过，${failed} 项失败`)
rmSync(ROOT, { recursive: true, force: true })
process.exit(failed > 0 ? 1 : 0)
