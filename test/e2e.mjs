/**
 * 端到端验证：不安装插件，直接起一个最小 Cordis 上下文，
 * 用 apply() 注册 provider，再真的 spawn 出 bwrap 跑命令。
 *
 * 验证的是"沙箱里的 /tmp 到底 bind 到哪儿去了"，而不只是 argv 长什么样。
 *
 *   node test/e2e.mjs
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
const { apply } = await import('../index.js')

const ROOT = join(process.cwd(), '.e2e-tmp-root')
const WORKSPACE = process.cwd()

let passed = 0
let failed = 0
function check(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.error(`  FAIL ${name}${detail ? `\n       ${detail}` : ''}`)
  }
}

/** 在沙箱里跑一条命令，返回 spawnSync 结果 */
function runConfined(ctx, script, policy) {
  return ctx.sandbox.confine(['bash', '-c', script], policy).then(confined =>
    spawnSync(confined.argv[0], confined.argv.slice(1), { encoding: 'utf8' }))
}

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

console.log('构造 provider')

const ctx = new Context()
apply(ctx, { root: ROOT, perCallTmpdir: true, sweepMaxAgeHours: 24 })
check('ctx.sandbox 已注册', typeof ctx.sandbox?.confine === 'function')

const policy = () => ({ mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-e2e' })

console.log('\n第一次调用：往 /tmp 写东西')

const first = await runConfined(ctx, 'echo hello-from-call-1 > /tmp/e2e-marker.txt; echo "TMPDIR=$TMPDIR"; ls -d /tmp', policy())
console.log(first.stdout.trim().split('\n').map(l => `       │ ${l}`).join('\n'))
if (first.stderr.trim()) console.error(first.stderr.trim())

check('命令退出码为 0', first.status === 0, `status=${first.status}`)
check('产物落在会话目录里', existsSync(join(ROOT, 'sess-e2e', 'e2e-marker.txt')),
  `期望 ${join(ROOT, 'sess-e2e', 'e2e-marker.txt')} 不存在`)

console.log('\n第二次调用（独立 spawn）：能不能读到')

const second = await runConfined(ctx, 'cat /tmp/e2e-marker.txt', policy())
console.log(second.stdout.trim().split('\n').map(l => `       │ ${l}`).join('\n'))

check('跨调用读到上次的产物', second.stdout.includes('hello-from-call-1'),
  `stdout=${JSON.stringify(second.stdout)}`)

console.log('\n保险②：没有 sessionId 的调用')

const anonymous = await ctx.sandbox.confine(['bash', '-c', 'true'], {
  mode: 'workspace-write', workspaceRoot: WORKSPACE,
})
check('agentless 不改写（仍是 --tmpfs）', anonymous.argv.includes('--tmpfs'),
  anonymous.argv.join(' '))

console.log('\n保险③：两次调用的 TMPDIR 不同')

const t1 = await runConfined(ctx, 'echo "$TMPDIR"', policy())
const t2 = await runConfined(ctx, 'echo "$TMPDIR"', policy())
check('TMPDIR 已设置且指向 /tmp/ 下', t1.stdout.trim().startsWith('/tmp/call-'), t1.stdout.trim())
check('两次调用 TMPDIR 不同', t1.stdout.trim() !== t2.stdout.trim(),
  `${t1.stdout.trim()} vs ${t2.stdout.trim()}`)

console.log('\nread-only 模式不受影响')

const readOnly = await ctx.sandbox.confine(['bash', '-c', 'true'], {
  mode: 'read-only', workspaceRoot: WORKSPACE, sessionId: 'sess-e2e',
})
check('read-only 仍无 --tmpfs（也无需改）', !readOnly.argv.includes('--tmpfs'))
check('read-only 没有多出 --bind /tmp', !readOnly.argv.join(' ').includes('/tmp'))

console.log('\n会话隔离：两个会话不串目录')

const sessA = await runConfined(ctx, 'echo from-A > /tmp/same-name.txt', {
  mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-A',
})
const sessB = await runConfined(ctx, 'echo from-B > /tmp/same-name.txt', {
  mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-B',
})
check('两个会话都成功', sessA.status === 0 && sessB.status === 0)
check('会话 A 的产物在 A 目录', readFileSync(join(ROOT, 'sess-A', 'same-name.txt'), 'utf8').includes('from-A'))
check('会话 B 的产物在 B 目录', readFileSync(join(ROOT, 'sess-B', 'same-name.txt'), 'utf8').includes('from-B'))

console.log('\n保险③：并行调用各写同名文件互不覆盖')

const [par1, par2] = await Promise.all([
  runConfined(ctx, 'sleep 0.3; echo P1 > "$TMPDIR/same.txt"; cat "$TMPDIR/same.txt"', policy()),
  runConfined(ctx, 'echo P2 > "$TMPDIR/same.txt"; cat "$TMPDIR/same.txt"', policy()),
])
check('并行的第一个读到自己的内容', par1.stdout.trim() === 'P1', par1.stdout.trim())
check('并行的第二个读到自己的内容', par2.stdout.trim() === 'P2', par2.stdout.trim())

console.log('\n保险④：启动清扫删除陈旧目录')

const sweepRoot = join(process.cwd(), '.e2e-sweep-root')
const stale = join(sweepRoot, 'stale-session')
const fresh = join(sweepRoot, 'fresh-session')
rmSync(sweepRoot, { recursive: true, force: true })
mkdirSync(stale, { recursive: true })
mkdirSync(fresh, { recursive: true })
const old = (Date.now() - 48 * 3_600_000) / 1000
utimesSync(stale, old, old)

const sweepCtx = new Context()
apply(sweepCtx, { root: sweepRoot, perCallTmpdir: false, sweepMaxAgeHours: 24 })
check('48h 未动的目录被删', !existsSync(stale))
check('新目录被保留', existsSync(fresh))
rmSync(sweepRoot, { recursive: true, force: true })

console.log('\n回收：空且陈旧的 call 目录')

const recycleRoot = join(process.cwd(), '.e2e-recycle-root')
rmSync(recycleRoot, { recursive: true, force: true })
const recycleCtx = new Context()
apply(recycleCtx, { root: recycleRoot, perCallTmpdir: true, callDirMaxAgeMinutes: 30 })

const sessDir = join(recycleRoot, 'sess-R')
mkdirSync(sessDir, { recursive: true })
const staleEmpty = join(sessDir, 'call-old-empty')
const staleUsed = join(sessDir, 'call-old-used')
const keepFile = join(sessDir, 'keep.txt')
mkdirSync(staleEmpty, { recursive: true })
mkdirSync(staleUsed, { recursive: true })
writeFileSync(join(staleUsed, 'data.txt'), 'x')
writeFileSync(keepFile, 'keep me')
const ancient = (Date.now() - 2 * 3_600_000) / 1000
utimesSync(staleEmpty, ancient, ancient)
utimesSync(staleUsed, ancient, ancient)

await recycleCtx.sandbox.confine(['bash', '-c', 'true'], {
  mode: 'workspace-write', workspaceRoot: WORKSPACE, sessionId: 'sess-R',
})

check('空的陈旧 call 目录被回收', !existsSync(staleEmpty))
check('有文件的 call 目录保留', existsSync(join(staleUsed, 'data.txt')))
check('会话目录里的普通文件保留', existsSync(keepFile))
rmSync(recycleRoot, { recursive: true, force: true })

console.log('\nhost 模式：共享宿主 /tmp')

const hostCtx = new Context()
// mode 用 volatile 形态传入（与 DSH 设置页写入后的配置一致）
apply(hostCtx, { root: ROOT, mode: { get: () => 'host' }, perCallTmpdir: true, sweepMaxAgeHours: 24 })
const hostConfined = await hostCtx.sandbox.confine(['bash', '-c', 'echo host-mode > /tmp/e2e-host-marker.txt; echo "$TMPDIR"'], policy())
const hostJoined = hostConfined.argv.join(' ')
check('host 模式 argv 用 --bind /tmp /tmp', hostJoined.includes('--bind /tmp /tmp'), hostJoined)
check('host 模式 argv 不再有 --tmpfs', !hostConfined.argv.includes('--tmpfs'), hostJoined)
const hostRun = spawnSync(hostConfined.argv[0], hostConfined.argv.slice(1), { encoding: 'utf8' })
check('host 模式命令成功', hostRun.status === 0, hostRun.stderr)
check('host 模式 TMPDIR=/tmp', hostRun.stdout.trim() === '/tmp', JSON.stringify(hostRun.stdout))
check('产物直接落在宿主 /tmp', existsSync('/tmp/e2e-host-marker.txt'))
rmSync('/tmp/e2e-host-marker.txt', { force: true })

console.log('\nper-call 模式：维持 DSH 默认的单命令 tmpfs')

const callCtx = new Context()
apply(callCtx, { root: ROOT, mode: 'per-call', perCallTmpdir: true, sweepMaxAgeHours: 24 })
const callConfined = await callCtx.sandbox.confine(['bash', '-c', 'echo per-call > /tmp/e2e-call-marker.txt'], policy())
check('per-call 模式保留 --tmpfs /tmp', callConfined.argv.join(' ').includes('--tmpfs /tmp'), callConfined.argv.join(' '))
const callRun1 = spawnSync(callConfined.argv[0], callConfined.argv.slice(1), { encoding: 'utf8' })
const callRun2 = spawnSync(callConfined.argv[0], callConfined.argv.slice(1), { encoding: 'utf8' })
const callRead = spawnSync(callConfined.argv[0], [...callConfined.argv.slice(1)], { encoding: 'utf8' })
check('per-call 命令成功', callRun1.status === 0 && callRun2.status === 0, callRun1.stderr || callRun2.stderr)
check('per-call 不创建会话目录', !existsSync(join(ROOT, 'sess-e2e', 'call-')))
const callVisible = spawnSync('bash', ['-c', 'cat /tmp/e2e-call-marker.txt'], { encoding: 'utf8' })
check('per-call 沙箱内写的内容宿主不可见', !callVisible.stdout.includes('per-call'))

console.log(`\n${passed} 项通过，${failed} 项失败`)
rmSync(ROOT, { recursive: true, force: true })
process.exit(failed > 0 ? 1 : 0)
