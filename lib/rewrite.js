/**
 * bwrap argv 改写：把 profile 段的 `--tmpfs /tmp` 换成 `--bind <dir> /tmp`。
 *
 * 纯函数，不碰文件系统，便于单测。真正的 mkdir 由 index.js 负责。
 *
 * @module @fly206/dsh-tmp-shared/lib/rewrite
 */

/** bwrap 里标志 profile 段结束的分隔符。 */
const SEPARATOR = '--'

/**
 * 只在 `--` 之前找目标，因为 `--` 之后是被包裹的用户命令，
 * 那里出现 `--tmpfs` 是用户自己的参数，绝不能动。
 * @param {readonly string[]} argv
 * @returns {number} 分隔符下标，没有则返回 argv.length
 */
function profileEnd(argv) {
  const i = argv.indexOf(SEPARATOR)
  return i < 0 ? argv.length : i
}

/**
 * 把会话 id 变成安全的目录名。
 * @param {string} sessionId
 * @returns {string}
 */
export function sessionDirName(sessionId) {
  return String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')
}

/**
 * 判断这串 argv 是不是 bwrap profile（用于 fail-loud 时区分后端）。
 * landlock / windows-acl 的 argv 不含这些标志，识别失败是正常的。
 * @param {readonly string[]} argv
 * @returns {boolean}
 */
export function looksLikeBwrap(argv) {
  const end = profileEnd(argv)
  for (let i = 0; i < end; i++) {
    const a = argv[i]
    if (a === '--ro-bind' || a === '--unshare-pid' || a === '--die-with-parent') return true
  }
  return false
}

/**
 * 改写 /tmp 的去路。
 *
 * 同时容忍两种写法：`--tmpfs /tmp` 和 `--tmpfs=/tmp`。上游哪天换写法，
 * 这里仍然命中，不会静默退回 per-call 隔离。
 *
 * @param {readonly string[]} argv 完整的 bwrap argv（含 `--` 与用户命令）
 * @param {{dir: string, perCallTmpdir?: string}} opts
 *   `dir` = 宿主上要 bind 到沙箱 /tmp 的目录
 *   `perCallTmpdir` = 沙箱内的 per-call 路径（如 `/tmp/call-abc`），可选
 * @returns {{argv: string[], rewritten: boolean, sep: number}}
 */
/**
 * 把 /tmp 改成共享宿主 /tmp：`--tmpfs /tmp` → `--bind /tmp /tmp`，
 * 并在分隔符前显式 `--setenv TMPDIR /tmp`，让沙箱内外的 /tmp 是同一个目录。
 *
 * @param {readonly string[]} argv 完整的 bwrap argv（含 `--` 与用户命令）
 * @returns {{argv: string[], rewritten: boolean, sep: number}}
 */
export function retargetHostTmp(argv) {
  const end = profileEnd(argv)
  let hit = -1
  let width = 0

  for (let i = 0; i < end; i++) {
    if (argv[i] === '--tmpfs' && argv[i + 1] === '/tmp') {
      hit = i
      width = 2
      break
    }
    if (argv[i] === '--tmpfs=/tmp') {
      hit = i
      width = 1
      break
    }
  }

  if (hit < 0) return { argv: [...argv], rewritten: false, sep: end }

  const out = [
    ...argv.slice(0, hit),
    '--bind', '/tmp', '/tmp',
    ...argv.slice(hit + width),
  ]

  const at = out.indexOf(SEPARATOR)
  out.splice(at < 0 ? out.length : at, 0, '--setenv', 'TMPDIR', '/tmp')

  return { argv: out, rewritten: true, sep: out.indexOf(SEPARATOR) }
}

export function retargetTmp(argv, { dir, perCallTmpdir }) {
  const end = profileEnd(argv)
  let hit = -1
  let width = 0

  for (let i = 0; i < end; i++) {
    if (argv[i] === '--tmpfs' && argv[i + 1] === '/tmp') {
      hit = i
      width = 2
      break
    }
    if (argv[i] === '--tmpfs=/tmp') {
      hit = i
      width = 1
      break
    }
  }

  if (hit < 0) return { argv: [...argv], rewritten: false, sep: end }

  const out = [
    ...argv.slice(0, hit),
    '--bind', dir, '/tmp',
    ...argv.slice(hit + width),
  ]

  if (perCallTmpdir) {
    const at = out.indexOf(SEPARATOR)
    out.splice(at < 0 ? out.length : at, 0, '--setenv', 'TMPDIR', perCallTmpdir)
  }

  return { argv: out, rewritten: true, sep: out.indexOf(SEPARATOR) }
}
