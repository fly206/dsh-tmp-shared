/**
 * 可切换的 bash /tmp 模式（0.3+ 包装器版，不替换系统沙箱服务）。
 *
 * 内置沙箱服务照常启动，本插件在已就位的 `ctx.sandbox` 实例上包装它的
 * `confine()` 方法，在原参数基础上改写 `--tmpfs /tmp` 的去路：
 *
 *   session  : `--tmpfs /tmp` → `--bind <root>/<sessionId> /tmp`（跨调用共享、跨会话隔离）
 *   host     : `--tmpfs /tmp` → `--bind /tmp /tmp`（共享宿主 /tmp）
 *   per-call : 不改写（维持 DSH 默认的每条命令独立 tmpfs）
 *
 * 与 0.2 及更早版本的区别：不再通过 patch `disabled` 禁用内置 `sandbox` 行，
 * 也不调用 `ctx.provide('sandbox')`，因此支持安装后即时热生效、无需重启 DSH。
 * 插件禁用或卸载时通过 `ctx.effect` 自动还原原 `confine` 方法。
 *
 * 四个配置字段均为 `.volatile()`：由 DSH 设置表单通过 `configForms` 写入，
 * 运行时通过引用对象的 `.get()` 读取，因此修改后无需重启或重载插件。
 *
 * @module @fly206/dsh-tmp-shared
 */

import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import { looksLikeBwrap, retargetHostTmp, retargetTmp, sessionDirName } from './lib/rewrite.js'

export const name = '@fly206/dsh-tmp-shared'
/** 等内置沙箱服务就位后再包装它（由 DSH Loader 保证激活顺序）。 */
export const inject = ['sandbox']

/** 以宿主 DSH 为锚点解析模块，保证复用运行时的同一份 cordis / schemastery 实例。 */
function resolveFromDsh(spec) {
  const anchors = [
    new URL(import.meta.url).pathname,
    ...(process.env.DSH_INSTALL_DIR ? [join(process.env.DSH_INSTALL_DIR, 'package.json')] : []),
    process.argv[1],
    '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js',
  ].filter(Boolean)
  const failures = []
  for (const anchor of anchors) {
    try {
      return createRequire(anchor).resolve(spec)
    } catch (error) {
      failures.push(`${anchor}: ${String(error?.message ?? error)}`)
    }
  }
  throw new Error(`dsh-tmp-shared: 无法解析 "${spec}"（已尝试锚点 ${anchors.join(', ')}）。${failures.join(' | ')}`)
}

const { symbols } = await import(pathToFileURL(resolveFromDsh('@deepseek-ai/cordis')).href)
const { default: z } = await import(pathToFileURL(resolveFromDsh('@deepseek-ai/schemastery')).href)

export const TMP_MODES = ['session', 'host', 'per-call']

export const Config = z.object({
  mode: z.union([...TMP_MODES])
    .default('session')
    .description('How /tmp is mapped inside the bash sandbox. session: one shared /tmp per session; host: bind the host /tmp; per-call: DSH default per-call tmpfs. Applies to the next bash call.')
    .volatile(),
  perCallTmpdir: z.boolean()
    .default(true)
    .description('In session mode, give every bash call its own /tmp/call-* subdirectory and TMPDIR so parallel calls do not overwrite each other.')
    .volatile(),
  callDirMaxAgeMinutes: z.number()
    .step(1)
    .min(1)
    .default(30)
    .description('In session mode with perCallTmpdir enabled, remove empty call-* subdirectories older than this many minutes when bash runs.')
    .volatile(),
  sweepMaxAgeHours: z.number()
    .step(1)
    .min(1)
    .default(24)
    .description('On plugin start, reload, or when this threshold changes, remove whole session directories under the temp root whose newest file is older than this many hours.')
    .volatile(),
})

function readValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
}

function readMode(value) {
  const mode = readValue(value)
  return mode === 'host' || mode === 'per-call' ? mode : 'session'
}

function readBoolean(value, fallback) {
  const current = readValue(value)
  return typeof current === 'boolean' ? current : fallback
}

function readPositiveNumber(value, fallback) {
  const current = readValue(value)
  return typeof current === 'number' && Number.isFinite(current) && current >= 1 ? current : fallback
}

const DEFAULTS = {
  root: join(tmpdir(), 'dsh-session-tmp'),
  perCallTmpdir: true,
  sweepMaxAgeHours: 24,
  callDirMaxAgeMinutes: 30,
  mode: 'session',
}

function newestMtime(dir) {
  let newest = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    try {
      const stat = statSync(current)
      if (stat.mtimeMs > newest) newest = stat.mtimeMs
      if (stat.isDirectory()) {
        for (const name of readdirSync(current)) stack.push(join(current, name))
      }
    } catch {
      // 目录被并发删除时忽略
    }
  }
  return newest
}

function sweep(root, maxAgeHours, logger) {
  const cutoff = Date.now() - maxAgeHours * 3_600_000
  let removed = 0
  let names
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    const path = join(root, name)
    try {
      if (!statSync(path).isDirectory()) continue
      if (newestMtime(path) >= cutoff) continue
      rmSync(path, { recursive: true, force: true })
      removed += 1
    } catch {
      // 单个目录清理失败不影响其余
    }
  }
  if (removed > 0) logger?.info?.(`tmp-shared: 清扫 ${removed} 个陈旧会话目录`)
}

function sweepCallDirs(dir, opts, state) {
  const now = Date.now()
  if (now - state.lastSweep < 60_000) return
  state.lastSweep = now
  const minutes = readPositiveNumber(opts.callDirMaxAgeMinutes, DEFAULTS.callDirMaxAgeMinutes)
  const cutoff = now - minutes * 60_000
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith('call-')) continue
    const path = join(dir, name)
    try {
      if (!statSync(path).isDirectory()) continue
      if (statSync(path).mtimeMs >= cutoff) continue
      if (readdirSync(path).length > 0) continue
      rmSync(path, { recursive: true, force: true })
    } catch {
      // 并发创建/删除导致跳过
    }
  }
}

/** 与内置沙箱同一判据：只对 workspace-write 的 bwrap 改 /tmp，其余策略/后端保持原样。 */
function rewriteArgv(argv, policy, opts, logger, state) {
  if (policy.mode !== 'workspace-write') return [...argv]
  const mode = readMode(opts.mode)
  if (mode === 'per-call') return [...argv]

  if (mode === 'host') {
    const host = retargetHostTmp(argv)
    if (host.rewritten) return host.argv
    if (looksLikeBwrap(argv)) {
      logger?.error?.(
        'tmp-shared: 未在 bwrap 参数中找到 "--tmpfs /tmp"，共享宿主 /tmp 没有生效。'
        + '上游参数形态可能已改变。'
        + ` argv 前段：${JSON.stringify(argv.slice(0, 12))}`,
      )
    }
    return [...argv]
  }

  const sessionId = policy.sessionId
  if (!sessionId) return [...argv]

  const dir = join(opts.root, sessionDirName(sessionId))
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    logger?.error?.(`tmp-shared: 无法创建会话临时目录 ${dir}：${String(error)}。本次退回 per-call /tmp。`)
    return [...argv]
  }

  sweepCallDirs(dir, opts, state)

  const callName = `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  let perCallTmpdir
  if (readBoolean(opts.perCallTmpdir, DEFAULTS.perCallTmpdir)) {
    try {
      mkdirSync(join(dir, callName), { recursive: true })
      perCallTmpdir = `/tmp/${callName}`
    } catch {
      perCallTmpdir = undefined
    }
  }

  const result = retargetTmp(argv, { dir, perCallTmpdir })
  if (result.rewritten) return result.argv

  if (looksLikeBwrap(argv)) {
    logger?.error?.(
      'tmp-shared: 未在 bwrap 参数中找到 "--tmpfs /tmp"，会话级 /tmp 没有生效。'
      + ` argv 前段：${JSON.stringify(argv.slice(0, 12))}`,
    )
  }
  return [...argv]
}

/** 返回当前 `target.confine` 最外层是否为包装器（供测试/诊断检查）。 */
export function apply(ctx, rawConfig = {}) {
  const service = ctx.sandbox
  if (!service || typeof service.confine !== 'function') {
    throw new Error('tmp-shared: ctx.sandbox is unavailable; the sandbox provider must be active first')
  }

  // ctx.sandbox 是 Cordis 的 traceable proxy；在其 [symbols.original] 实例本体上
  // 放置 own property，才能让后续所有 ctx.sandbox.confine 调用命中包装函数。
  const target = service[symbols.original] ?? service
  const originalConfine = target.confine
  const hadOwn = Object.prototype.hasOwnProperty.call(target, 'confine')
  const ownDesc = hadOwn ? Object.getOwnPropertyDescriptor(target, 'confine') : null

  const opts = { ...DEFAULTS, ...rawConfig }
  const state = { lastSweep: 0 }

  const wrappedConfine = async function confine(argv, policy, signal) {
    const confined = await originalConfine.call(target, argv, policy, signal)
    return {
      ...confined,
      argv: rewriteArgv(confined.argv, policy, opts, ctx.logger, state),
    }
  }

  Object.defineProperty(target, 'confine', {
    value: wrappedConfine,
    writable: true,
    configurable: true,
    enumerable: ownDesc ? ownDesc.enumerable : false,
  })

  const restore = () => {
    // 若已被后续其他插件包装，不越权覆盖
    if (target.confine !== wrappedConfine) return
    if (hadOwn && ownDesc) Object.defineProperty(target, 'confine', ownDesc)
    else delete target.confine
  }

  ctx.effect(() => restore, 'tmp-shared: restore sandbox.confine')

  mkdirSync(opts.root, { recursive: true })
  const runSweep = () => sweep(
    opts.root,
    readPositiveNumber(opts.sweepMaxAgeHours, DEFAULTS.sweepMaxAgeHours),
    ctx.logger,
  )
  runSweep()

  ctx.on('loader/volatile-update', (paths) => {
    if (!Array.isArray(paths)) return
    const sweepChanged = paths.some(path => Array.isArray(path)
      && (path.length === 0 || (path.length === 1 && path[0] === 'sweepMaxAgeHours')))
    if (sweepChanged) runSweep()
  })

  ctx.on('session/disposed', (session) => {
    const id = session?.id ?? session?.sessionId
    if (!id) return
    const dir = join(opts.root, sessionDirName(id))
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      ctx.logger?.warn?.(`tmp-shared: 清理 ${dir} 失败：${String(error)}`)
    }
  })
}
