/**
 * 纯函数测试：不依赖 DSH 运行时，直接 node test/rewrite.test.mjs。
 */

import assert from 'node:assert/strict'
import { looksLikeBwrap, retargetHostTmp, retargetTmp, sessionDirName } from '../lib/rewrite.js'

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    console.error(`  FAIL ${name}`)
    console.error(error.message)
    process.exitCode = 1
  }
}

/** 复刻内置 bwrapProfileArgs 在 workspace-write 下的输出 */
const CALL = ['bash', '-c', 'echo hi -- tmpfs']
const PROFILE = [
  '--ro-bind', '/', '/',
  '--dev', '/dev',
  '--unshare-pid',
  '--proc', '/proc',
  '--die-with-parent',
  '--tmpfs', '/tmp',
  '--bind', '/work', '/work',
  '--',
]

console.log('retargetTmp')

check('把 --tmpfs /tmp 换成 --bind <dir> /tmp', () => {
  const r = retargetTmp([...PROFILE, ...CALL], { dir: '/root/s1' })
  assert.equal(r.rewritten, true)
  const joined = r.argv.join(' ')
  assert.ok(joined.includes('--bind /root/s1 /tmp'), joined)
  assert.ok(!joined.includes('--tmpfs'), '旧的 --tmpfs 应已移除')
})

check('用户命令里的 --tmpfs 不受影响', () => {
  const r = retargetTmp([...PROFILE, 'sh', '-c', '--tmpfs /tmp'], { dir: '/root/s1' })
  assert.equal(r.rewritten, true)
  // profile 段只剩一处 --bind，命令段的字符串原样保留
  assert.equal(r.argv.filter(a => a === '--tmpfs').length, 0)
  assert.equal(r.argv.at(-1), '--tmpfs /tmp')
})

check('兼容 --tmpfs=/tmp 写法', () => {
  const argv = ['--ro-bind', '/', '/', '--tmpfs=/tmp', '--', ...CALL]
  const r = retargetTmp(argv, { dir: '/root/s1' })
  assert.equal(r.rewritten, true)
  assert.ok(r.argv.join(' ').includes('--bind /root/s1 /tmp'))
})

check('read-only（无 --tmpfs）原样返回', () => {
  const argv = ['--ro-bind', '/', '/', '--', ...CALL]
  const r = retargetTmp(argv, { dir: '/root/s1' })
  assert.equal(r.rewritten, false)
  assert.deepEqual(r.argv, argv)
})

check('perCallTmpdir 插入到 -- 之前', () => {
  const r = retargetTmp([...PROFILE, ...CALL], { dir: '/root/s1', perCallTmpdir: '/tmp/call-a' })
  assert.equal(r.rewritten, true)
  const sep = r.argv.indexOf('--')
  const setenv = r.argv.indexOf('--setenv')
  assert.ok(setenv >= 0 && setenv < sep, '--setenv 必须在分隔符之前')
  assert.deepEqual(r.argv.slice(setenv, setenv + 3), ['--setenv', 'TMPDIR', '/tmp/call-a'])
})

check('不改动传入数组（无副作用）', () => {
  const input = [...PROFILE, ...CALL]
  const snapshot = [...input]
  retargetTmp(input, { dir: '/root/s1' })
  assert.deepEqual(input, snapshot)
})

console.log('retargetHostTmp')

check('把 --tmpfs /tmp 换成 --bind /tmp /tmp，并设置 TMPDIR=/tmp', () => {
  const r = retargetHostTmp([...PROFILE, ...CALL])
  assert.equal(r.rewritten, true)
  const joined = r.argv.join(' ')
  assert.ok(joined.includes('--bind /tmp /tmp'), joined)
  assert.ok(!joined.includes('--tmpfs'), '旧的 --tmpfs 应已移除')
  const sep = r.argv.indexOf('--')
  const setenv = r.argv.indexOf('--setenv')
  assert.ok(setenv >= 0 && setenv < sep, '--setenv 必须在分隔符之前')
  assert.deepEqual(r.argv.slice(setenv, setenv + 3), ['--setenv', 'TMPDIR', '/tmp'])
})

check('host 模式兼容 --tmpfs=/tmp 写法', () => {
  const argv = ['--ro-bind', '/', '/', '--tmpfs=/tmp', '--', ...CALL]
  const r = retargetHostTmp(argv)
  assert.equal(r.rewritten, true)
  assert.ok(r.argv.join(' ').includes('--bind /tmp /tmp'))
})

check('host 模式不误改用户命令里的 --tmpfs', () => {
  const r = retargetHostTmp([...PROFILE, 'sh', '-c', '--tmpfs /tmp'])
  assert.equal(r.rewritten, true)
  assert.equal(r.argv.filter(a => a === '--tmpfs').length, 0)
  assert.equal(r.argv.at(-1), '--tmpfs /tmp')
})

check('host 模式 read-only（无 --tmpfs）原样返回', () => {
  const argv = ['--ro-bind', '/', '/', '--', ...CALL]
  const r = retargetHostTmp(argv)
  assert.equal(r.rewritten, false)
  assert.deepEqual(r.argv, argv)
})

check('host 模式不改动传入数组', () => {
  const input = [...PROFILE, ...CALL]
  const snapshot = [...input]
  retargetHostTmp(input)
  assert.deepEqual(input, snapshot)
})

console.log('looksLikeBwrap')

check('识别 bwrap profile', () => {
  assert.equal(looksLikeBwrap(PROFILE), true)
})

check('不误判 landlock / 自定义 runner', () => {
  assert.equal(looksLikeBwrap(['landlock-run', '--', ...CALL]), false)
  assert.equal(looksLikeBwrap(['/usr/bin/my-shim', '--', ...CALL]), false)
})

console.log('sessionDirName')

check('清洗非法字符', () => {
  assert.equal(sessionDirName('sess/../../etc'), 'sess_.._.._etc')
  assert.equal(sessionDirName('sess-abc_1.2'), 'sess-abc_1.2')
})

console.log(`\n${passed} 项通过${process.exitCode ? '，存在失败' : ''}`)
