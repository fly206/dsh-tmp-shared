/**
 * tmp-shared 的浏览器半侧：在 设置 → 临时目录 里提供三个 /tmp 模式选项。
 *
 * 模块格式是 DSH 客户端模块系统的 lazy-CJS factory，由 dsh-client-modules 加载。
 * 写配置走 ctx.configForms（Host 校验 + 修订号栅栏）；mode 是 volatile 字段，
 * 改完下一次 bash 调用即生效，不重启插件。
 */
window.__ModuleLoader__.load({
  id: `@fly206/dsh-tmp-shared`,
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` })
    const react = require("react")
    const primitives = require("@deepseek-ai/dsh-client-ui-primitives/client")

    const NS = 'tmpShared'
    const NAMESPACE = 'tmp-shared'

    const zh = {
      nav: '临时目录',
      title: 'Bash 临时目录（/tmp）模式',
      description: '选择 bash 沙箱里的 /tmp 如何映射。修改后下一次 bash 调用即生效，不需要重启。',
      modeLabel: '临时目录模式',
      modeSession: '会话级共享',
      modeHost: '共享主机 /tmp',
      modePerCall: '单命令隔离',
      hintSession: '同一会话内的多条 bash 命令共用 /tmp（按会话隔离），每条命令额外获得 TMPDIR=/tmp/call-xxx 子目录。',
      hintHost: '沙箱直接绑定操作系统的 /tmp，所有会话与主机程序共享同一个临时目录。注意：沙箱内可以读写主机 /tmp 里的文件。',
      hintPerCall: 'DSH 默认行为：每条 bash 命令拿到全新的临时目录，命令之间不共享，会话结束即丢弃。',
      saveFailed: '设置未保存，请重试。',
    }
    const en = {
      nav: 'Temp directory',
      title: 'Bash temporary directory (/tmp) mode',
      description: 'Choose how /tmp is mapped inside the bash sandbox. Applies to the next bash call without a restart.',
      modeLabel: 'Temp directory mode',
      modeSession: 'Session-shared',
      modeHost: 'Share host /tmp',
      modePerCall: 'Per-command isolated',
      hintSession: 'Every bash call in the same session shares one /tmp (isolated per session); each call also gets TMPDIR=/tmp/call-xxx.',
      hintHost: 'The sandbox binds the operating system /tmp directly; all sessions and host programs share it. Note: the sandbox can read and write files in host /tmp.',
      hintPerCall: 'DSH default: every bash command gets a fresh temporary directory, not shared between commands and discarded afterwards.',
      saveFailed: 'Setting was not saved. Please try again.',
    }

    function Section({ useTmpSettings, setMode, t }) {
      const snapshot = useTmpSettings(value => value)
      const [busy, setBusy] = react.useState(false)
      const [failed, setFailed] = react.useState(false)
      const mode = snapshot.value && typeof snapshot.value.mode === 'string' ? snapshot.value.mode : 'session'
      const onChange = react.useCallback(next => {
        if (next === mode) return
        setFailed(false)
        setBusy(true)
        Promise.resolve(setMode(next))
          .then(ok => { if (!ok) setFailed(true) })
          .catch(() => { setFailed(true) })
          .finally(() => { setBusy(false) })
      }, [mode, setMode])
      const disabled = busy || snapshot.status !== 'ready' || !snapshot.writable
      const hints = { session: t('hintSession'), host: t('hintHost'), 'per-call': t('hintPerCall') }
      return react.createElement('div', { style: { padding: '4px 0', maxWidth: '640px' } },
        react.createElement('h3', { style: { margin: '0 0 8px', fontSize: '15px' } }, t('title')),
        react.createElement('p', { style: { margin: '0 0 16px', color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', lineHeight: '20px' } }, t('description')),
        react.createElement(primitives.SegmentedControl, {
          id: 'tmp-shared-mode',
          value: mode,
          onChange,
          label: t('modeLabel'),
          disabled,
          options: [
            { value: 'session', label: t('modeSession') },
            { value: 'host', label: t('modeHost') },
            { value: 'per-call', label: t('modePerCall') },
          ],
        }),
        react.createElement('p', { style: { margin: '12px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px' } }, hints[mode] ?? ''),
        failed ? react.createElement('p', { role: 'alert', style: { margin: '8px 0 0', fontSize: '12px' } }, t('saveFailed')) : null,
      )
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tmp-shared: dictionaries')
      const form = ctx.configForms.get(NAMESPACE)
      const inject = () => ({
        hooks: { tmpSettings: form },
        setMode: mode => form.set('mode', mode),
      })
      ctx.effect(() => ctx.configForms.whileServed([NAMESPACE], () =>
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'tmp-shared',
          order: 35,
          label: () => t('nav'),
          locale: NS,
          inject,
        }, Section))), 'tmp-shared: settings section')
    }

    exports.apply = apply
    exports.inject = ['slots', 'locale', 'configForms']
    return module.exports
  },
  meta: () => ({ stylesheets: {} }),
})
