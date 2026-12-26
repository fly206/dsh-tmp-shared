/**
 * 会话级共享 /tmp。
 *
 * 内置 provider 在 workspace-write 下无条件生成 `--tmpfs /tmp`，使每次 bash
 * 调用都拿到全新的 /tmp —— 上一条命令的产物在下一条命令里就没了。本插件
 * 子类化 LocalSandboxProvider，只改写这一处：
 *
 *   --tmpfs /tmp          →   --bind <root>/<sessionId> /tmp
 *
 * 于是 /tmp 在**同一会话内**跨调用持久，跨会话仍隔离，对全机不可见。
 *
 * 四条保险（缺一条就会退化成静默失败）：
 *   ① 改写失败且确认是 bwrap → 大声报错，绝不无声退回
 *   ② 没有 sessionId 的调用（agentless）→ 保持 per-call tmpfs
 *   ③ 额外导出 TMPDIR=/tmp/call-xxx，避免同会话并行调用互相覆盖
 *   ④ session/disposed 清理 + 启动时清扫孤儿目录（崩溃兜底）
 *
 * @module @fly206/dsh-tmp-shared
 */

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { looksLikeBwrap, retargetHostTmp, retargetTmp, sessionDirName } from './lib/rewrite.js'

/**
 * 插件作为独立包安装时不在 DSH 的 node_modules 祖先链上，优先按包自身位置解析，
 * 再依次回退到 DSH_INSTALL_DIR 与当前启动入口作为锚点解析（不写死机器特定路径）。
 * @param {string} spec
 * @returns {string} 绝对路径
 */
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
      failures.push(`${anchor}: ${Error.isError?.(error) ? error.message : String(error)}`)
    }
  }
  throw new Error(
    `dsh-tmp-shared: 无法解析 "${spec}"。已尝试锚点：${anchors.join(', ')}。`
    + `详情：${failures.join(' | ')}`,
  )
}

const { LocalSandboxProvider } = await import(
  pathToFileURL(resolveFromDsh('@deepseek-ai/dsh-sandbox-local')).href
)

const { default: z } = await import(
  pathToFileURL(resolveFromDsh('@deepseek-ai/schemastery')).href
)

/** 三种 /tmp 模式：会话级共享 / 共享宿主 /tmp / 单命令隔离（DSH 默认）。 */
export const TMP_MODES = ['session', 'host', 'per-call']

/** 插件配置 schema：mode 是即时字段，设置页修改后下一次 bash 调用即生效。 */
export const Config = z.object({
  mode: z.union([...TMP_MODES]).default('session').volatile(),
  perCallTmpdir: z.boolean().default(true),
  callDirMaxAgeMinutes: z.number().default(30),
  sweepMaxAgeHours: z.number().default(24),
})

/**
 * 读取当前模式：兼容 volatile 包装（.get()）与直接传入的普通字符串。
 * @param {unknown} value
 * @returns {'session' | 'host' | 'per-call'}
 */
function readMode(value) {
  const mode = value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return mode === 'host' || mode === 'per-call' ? mode : 'session'
}

const DEFAULTS = {
  /** 会话目录的根。默认放宿主 /tmp 下，语义上"临时"，重启即清。 */
  root: join(tmpdir(), 'dsh-session-tmp'),
  /** 每个调用额外拿一个 TMPDIR 子目录，避免同会话并行碰撞。 */
  perCallTmpdir: true,
  /** 启动清扫：超过这么多小时没动过的会话目录直接删。 */
  sweepMaxAgeHours: 24,
  /** 回收：空且超过这么多分钟的 per-call 目录删掉，免得一场会话攒几百个空目录。 */
  callDirMaxAgeMinutes: 30,
  /** 默认模式：会话级共享 /tmp。 */
  mode: 'session',
}

/**
 * 取整棵子树里最新的 mtime。
 * 只看目录自身不够——往子目录里写文件不会更新父目录的 mtime，
 * 活跃会话会被误判成陈旧。
 * @param {string} dir
 * @returns {number}
 */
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
      // 竞态下别人删掉了，跳过即可
    }
  }
  return newest
}

/**
 * 启动清扫。覆盖"进程崩溃导致 session/disposed 没触发"的场景。
 * @param {string} root
 * @param {number} maxAgeHours
 * @param {Console | undefined} logger
 */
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

/** 本插件的 provider：只重写 /tmp，其余行为完全继承内置实现。 */
class SessionTmpProvider extends LocalSandboxProvider {
  /**
   * 注意：这里必须用普通属性，不能用 `#private`。
   *
   * `ctx.sandbox` 是 Cordis 的 service proxy，方法被调用时 `this` 是那个
   * proxy 而不是实例本身。`#private` 字段做的是 receiver 品牌校验，proxy
   * 过不了检查，会抛 "Receiver must be an instance of class ..."。
   */
  _opts

  /** 上次回收 call 目录的时间戳，用于节流（0 表示还没扫过）。 */
  _lastSweep = 0

  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {Record<string, unknown>} config
   */
  constructor(ctx, config) {
    // 只把内置 provider 认识的三个字段传上去，避免未知字段干扰
    super(ctx, {
      runnerCommand: config.runnerCommand ?? [],
      runnerFailureSignatures: config.runnerFailureSignatures ?? [],
      probeTimeoutMs: config.probeTimeoutMs ?? 5_000,
    })
    this._opts = { ...DEFAULTS, ...config }
  }

  /**
   * @param {readonly string[]} argv
   * @param {import('@deepseek-ai/dsh-sandbox').SandboxPolicy} policy
   * @param {AbortSignal} [signal]
   */
  async confine(argv, policy, signal) {
    const confined = await super.confine(argv, policy, signal)
    return { ...confined, argv: this._rewrite(confined.argv, policy) }
  }

  /**
   * @param {readonly string[]} argv
   * @param {import('@deepseek-ai/dsh-sandbox').SandboxPolicy} policy
   * @returns {string[]}
   */
  _rewrite(argv, policy) {
    // read-only 下 bwrap profile 本来就没有 --tmpfs，属正常，直接放行
    if (policy.mode !== 'workspace-write') return [...argv]

    const mode = readMode(this._opts.mode)

    // 单命令隔离：维持 DSH 默认的 per-call tmpfs，什么都不改
    if (mode === 'per-call') return [...argv]

    // 共享宿主 /tmp：把 --tmpfs /tmp 换成 --bind /tmp /tmp
    if (mode === 'host') {
      const host = retargetHostTmp(argv)
      if (host.rewritten) return host.argv

      // 保险①：明明是 bwrap 的 workspace-write，却没找到 --tmpfs /tmp
      if (looksLikeBwrap(argv)) {
        this.ctx.logger?.error?.(
          'tmp-shared: 未在 bwrap 参数中找到 "--tmpfs /tmp"，共享宿主 /tmp 没有生效。'
          + '上游 dsh-util-bwrap 的参数形态可能已改变，请检查 bwrapProfileArgs。'
          + ` argv 前段：${JSON.stringify(argv.slice(0, 12))}`,
        )
      }
      return [...argv]
    }

    // 会话级共享（默认）：需要会话归属
    // 保险②：agentless 调用没有会话归属，不给它任何跨调用状态
    const sessionId = policy.sessionId
    if (!sessionId) return [...argv]

    const dir = join(this._opts.root, sessionDirName(sessionId))
    try {
      mkdirSync(dir, { recursive: true })
    } catch (error) {
      this.ctx.logger?.error?.(
        `tmp-shared: 无法创建会话临时目录 ${dir}：${String(error)}。本次退回 per-call /tmp。`,
      )
      return [...argv]
    }

    this._sweepCallDirs(dir)

    // 保险③：per-call 子目录，用沙箱内路径（/tmp 已 bind 到 dir）
    const callName = `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    let perCallTmpdir
    if (this._opts.perCallTmpdir) {
      try {
        mkdirSync(join(dir, callName), { recursive: true })
        perCallTmpdir = `/tmp/${callName}`
      } catch {
        perCallTmpdir = undefined
      }
    }

    const result = retargetTmp(argv, { dir, perCallTmpdir })
    if (result.rewritten) return result.argv

    // 保险①：明明是 bwrap 的 workspace-write，却没找到 --tmpfs /tmp
    // 说明上游参数形态变了，会话隔离没有生效 —— 必须大声说出来
    if (looksLikeBwrap(argv)) {
      this.ctx.logger?.error?.(
        'tmp-shared: 未在 bwrap 参数中找到 "--tmpfs /tmp"，会话级 /tmp 没有生效。'
        + '上游 dsh-util-bwrap 的参数形态可能已改变，请检查 bwrapProfileArgs。'
        + ` argv 前段：${JSON.stringify(argv.slice(0, 12))}`,
      )
    }
    return [...argv]
  }

  /**
   * 回收空的 per-call 目录。
   *
   * 每次 bash 调用都会建一个 `call-xxx/`，它们原本只在会话销毁时统一删除，
   * 于是长会话会攒下几百个空目录。这里在每次调用时顺带回收：
   *
   *   - 只删**空**目录 —— 还在用的目录里有文件，不动
   *   - 只删够**老**的 —— 刚建的当前目录 mtime 是新的，不动
   *   - 只碰 `call-` 前缀 —— 模型自己写在会话 /tmp 里的文件绝不碰
   *   - 每 60 秒最多扫一次，避免每次调用都 readdir
   *
   * @param {string} dir 会话临时目录
   */
  _sweepCallDirs(dir) {
    const now = Date.now()
    if (now - this._lastSweep < 60_000) return
    this._lastSweep = now

    const minutes = Number.isFinite(this._opts.callDirMaxAgeMinutes)
      ? this._opts.callDirMaxAgeMinutes
      : DEFAULTS.callDirMaxAgeMinutes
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
        // 竞态：别处刚好删了或改了，跳过
      }
    }
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config = {}) {
  const opts = { ...DEFAULTS, ...config }

  mkdirSync(opts.root, { recursive: true })
  sweep(opts.root, opts.sweepMaxAgeHours, ctx.logger)

  // 占用 sandbox 槽位（内置的必须已被 disabled）
  new SessionTmpProvider(ctx, opts)

  // 保险④：会话销毁即清理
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
