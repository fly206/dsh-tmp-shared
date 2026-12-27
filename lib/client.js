/**
 * tmp-shared 的浏览器半侧：在插件详情页「设置」tab 中提供 /tmp 映射模式与清理策略。
 *
 * 模块格式是 DSH 客户端模块系统的 lazy-CJS factory，由 dsh-client-modules 加载。
 * 写配置走 ctx.configForms（Host 校验 + 修订号栅栏）。Config 的四个字段都是
 * volatile：Host 更新引用并发出 loader/volatile-update，插件实时读取新值，
 * 无需重启 DSH 或重载插件。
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
    const BUNDLE = '@fly206/dsh-tmp-shared'

    const zh = {
      intro: '这里的修改会立即保存并生效，不需要重启 DSH 或重载插件：临时目录模式、每条命令的独立 TMPDIR 与空子目录清理阈值作用于之后的 bash 调用；修改「历史会话目录保留上限」后会立即按新阈值清扫一次。',
      loading: '正在读取配置…',
      unavailable: '当前配置暂不可用（插件配置命名空间尚未就绪）。',
      readOnly: '当前配置为只读，无法在此修改。',
      saving: '正在保存…',
      saveFailed: '设置未保存，请重试。',
      invalidNumber: '请输入不小于 1 的整数。',
      modeLabel: '临时目录模式',
      modeSession: '会话级共享',
      modeHost: '共享主机 /tmp',
      modePerCall: '单命令隔离',
      currentModePrefix: '当前模式说明：',
      hintSession: '【默认】同一会话内的多条 bash 命令共享同一个 /tmp（位于宿主 <系统临时目录>/dsh-session-tmp/<会话 ID>），不同会话互相隔离。会话正常结束时自动删除该目录；每次命令还可通过下方选项获得独立的 TMPDIR 子目录，避免并行命令互相覆盖。仅对 workspace-write 策略且使用 bwrap 后端的命令生效。',
      hintHost: '沙箱直接绑定宿主机的 /tmp，所有会话与主机程序共享同一个临时目录（TMPDIR=/tmp）。方便与主机程序交换文件，但沙箱内进程可以读写宿主 /tmp 下当前用户可访问的文件，隔离性明显降低，请仅在信任的会话中使用。',
      hintPerCall: '这是 DSH 的默认行为：不改写沙箱参数，每条 bash 命令获得全新的临时空间，命令之间不共享，命令结束后丢弃。',
      perCallLabel: '为每条命令创建独立的 TMPDIR 子目录',
      perCallHint: '仅在「会话级共享」模式下生效。开启时，每条 bash 命令会在会话的 /tmp 下创建一个 call-<时间>-<随机> 子目录，并把 TMPDIR 指向 /tmp/call-xxx；/tmp 根目录仍由整个会话共享，但并行命令写入 $TMPDIR 时不会互相覆盖。关闭后不再创建子目录，所有命令直接使用会话的 /tmp 根目录，并行写入同名文件可能冲突。',
      callDirLabel: '空 TMPDIR 子目录清理阈值',
      callDirUnit: '分钟',
      callDirHint: '仅在「会话级共享」模式且开启「为每条命令创建独立的 TMPDIR 子目录」时生效。每次执行 bash（插件最多每分钟检查一次）时，清理当前会话 /tmp 下超过该分钟数且已经为空的 call-* 子目录；仍有文件的子目录不会删除。默认 30 分钟。',
      sweepLabel: '历史会话目录保留上限',
      sweepUnit: '小时',
      sweepHint: '插件启动、重新加载或修改此项时，扫描 <系统临时目录>/dsh-session-tmp，把整个目录树中最新文件修改时间超过该小时数的旧会话目录整目录删除，用于清理异常退出残留；正常会话结束时其目录会立即删除。默认 24 小时。修改后会立即按新阈值清理一次，不需要重启 DSH 或重载插件。',
    }
    const en = {
      intro: 'Changes save and take effect immediately without restarting DSH or reloading the plugin: the temp directory mode, per-call TMPDIR subdirectories, and the empty-subdirectory threshold apply to later bash calls; changing the old-session retention limit runs the sweep once right away with the new threshold.',
      loading: 'Reading configuration…',
      unavailable: 'Configuration is unavailable (the plugin config namespace is not ready yet).',
      readOnly: 'Configuration is read-only and cannot be changed here.',
      saving: 'Saving…',
      saveFailed: 'Settings were not saved. Please try again.',
      invalidNumber: 'Enter an integer of at least 1.',
      modeLabel: 'Temp directory mode',
      modeSession: 'Session-shared',
      modeHost: 'Share host /tmp',
      modePerCall: 'Per-command isolated',
      currentModePrefix: 'Selected mode: ',
      hintSession: 'Default. Every bash call in the same session shares one /tmp (host <system temp>/dsh-session-tmp/<session ID>); different sessions are isolated. The directory is removed when the session ends normally. The option below can give each call its own TMPDIR subdirectory so parallel calls do not overwrite each other. Applies only to workspace-write calls on the bwrap backend.',
      hintHost: 'The sandbox binds the host /tmp directly, so all sessions and host programs share one temp directory (TMPDIR=/tmp). Convenient for exchanging files with host programs, but sandboxed processes can read and write files under host /tmp accessible to the current user; isolation is significantly reduced. Use only in trusted sessions.',
      hintPerCall: 'DSH default behavior: sandbox arguments are unchanged; every bash call gets a fresh temporary space, nothing is shared between calls and it is discarded afterwards.',
      perCallLabel: 'Give each call its own TMPDIR subdirectory',
      perCallHint: 'Only effective in Session-shared mode. When on, each bash call gets a call-<time>-<random> subdirectory under the session /tmp and TMPDIR is set to /tmp/call-xxx; the /tmp root is still shared by the session, but parallel calls writing through $TMPDIR will not overwrite each other. When off, no subdirectory is created and all calls use the session /tmp root directly, so parallel writes to the same name may collide.',
      callDirLabel: 'Empty TMPDIR subdirectory cleanup threshold',
      callDirUnit: 'minutes',
      callDirHint: 'Only effective in Session-shared mode with per-call TMPDIR subdirectories enabled. Whenever bash runs (checked at most once per minute), empty call-* subdirectories in the current session older than this many minutes are removed; subdirectories that still contain files are kept. Default 30 minutes.',
      sweepLabel: 'Old session directory retention',
      sweepUnit: 'hours',
      sweepHint: 'On plugin start, reload, or when this value changes, <system temp>/dsh-session-tmp is scanned and whole old session directories whose newest file is older than this many hours are deleted, cleaning up leftovers from abnormal exits; a session directory is removed immediately when the session ends normally. Default 24 hours. Changing this value runs the sweep once right away with the new threshold, without restarting DSH or reloading the plugin.',
    }

    const LABEL_STYLE = { margin: 0, color: 'var(--dsw-alias-label-primary)', fontSize: '13px', fontWeight: 500, lineHeight: '20px' }
    const HINT_STYLE = { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px' }
    const FIELD_STYLE = { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }
    const ERROR_STYLE = { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px', lineHeight: '18px' }
    const NOTE_STYLE = { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', lineHeight: '20px' }

    function NumberSetting({ id, label, hint, unit, value, min, disabled, onCommit, t }) {
      const [text, setText] = react.useState(String(value))
      const [invalid, setInvalid] = react.useState(false)
      const focused = react.useRef(false)
      react.useEffect(() => {
        if (!focused.current) setText(String(value))
      }, [value])
      const parsed = Number(text)
      const valid = text.trim() !== '' && Number.isInteger(parsed) && parsed >= min
      const hintId = `${id}-hint`
      const errorId = `${id}-error`
      const onChange = event => {
        setText(event.target.value)
        setInvalid(false)
      }
      const onBlur = () => {
        focused.current = false
        if (!valid) { setInvalid(true); return }
        setInvalid(false)
        if (parsed !== value) onCommit(parsed)
      }
      return react.createElement('div', { style: FIELD_STYLE },
        react.createElement('label', { htmlFor: id, style: LABEL_STYLE }, label),
        react.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          react.createElement('input', {
            id,
            type: 'number',
            min,
            step: 1,
            value: text,
            disabled,
            'aria-describedby': invalid ? `${hintId} ${errorId}` : hintId,
            'aria-invalid': invalid || undefined,
            onFocus: () => { focused.current = true },
            onChange,
            onBlur,
            onKeyDown: event => { if (event.key === 'Enter') event.currentTarget.blur() },
            style: {
              width: '120px',
              boxSizing: 'border-box',
              padding: '6px 8px',
              fontSize: '13px',
              lineHeight: '20px',
              color: 'var(--dsw-alias-label-primary)',
              background: 'var(--dsw-alias-bg-layer-2)',
              border: invalid
                ? '1px solid var(--dsw-alias-state-error-primary)'
                : '0.5px solid var(--dsw-alias-border-l4)',
              borderRadius: 'var(--dsw-radius-md)',
            },
          }),
          react.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' } }, unit),
        ),
        react.createElement('p', { id: hintId, style: HINT_STYLE }, hint),
        invalid ? react.createElement('p', { id: errorId, role: 'alert', style: ERROR_STYLE }, t('invalidNumber')) : null,
      )
    }

    function Settings({ useTmpSettings, save, t }) {
      const snapshot = useTmpSettings(value => value)
      const [busyField, setBusyField] = react.useState(null)
      const [failed, setFailed] = react.useState(false)
      const write = react.useCallback((field, value) => {
        setFailed(false)
        setBusyField(field)
        return Promise.resolve(save(field, value))
          .then(ok => { if (!ok) setFailed(true) })
          .catch(() => { setFailed(true) })
          .finally(() => { setBusyField(current => (current === field ? null : current)) })
      }, [save])

      if (snapshot.status === 'loading') {
        return react.createElement('p', { role: 'status', style: NOTE_STYLE }, t('loading'))
      }
      if (snapshot.status !== 'ready') {
        return react.createElement('p', { role: 'status', style: NOTE_STYLE }, t('unavailable'))
      }

      const value = snapshot.value && typeof snapshot.value === 'object' ? snapshot.value : {}
      const mode = value.mode === 'host' || value.mode === 'per-call' ? value.mode : 'session'
      const perCallTmpdir = value.perCallTmpdir !== false
      const callDirMaxAgeMinutes = typeof value.callDirMaxAgeMinutes === 'number' ? value.callDirMaxAgeMinutes : 30
      const sweepMaxAgeHours = typeof value.sweepMaxAgeHours === 'number' ? value.sweepMaxAgeHours : 24
      const disabled = busyField !== null || snapshot.writable === false
      const modeHintKey = mode === 'host' ? 'hintHost' : mode === 'per-call' ? 'hintPerCall' : 'hintSession'
      const modeHintId = 'tmp-shared-mode-hint'
      const perCallHintId = 'tmp-shared-per-call-hint'

      return react.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '720px', minWidth: 0 } },
        react.createElement('p', { style: HINT_STYLE }, t('intro')),
        snapshot.writable === false
          ? react.createElement('p', { role: 'status', style: NOTE_STYLE }, t('readOnly'))
          : null,
        react.createElement('div', { style: FIELD_STYLE },
          react.createElement('span', { style: LABEL_STYLE }, t('modeLabel')),
          react.createElement(primitives.SegmentedControl, {
            id: 'tmp-shared-mode',
            value: mode,
            onChange: next => { void write('mode', next) },
            label: t('modeLabel'),
            disabled,
            options: [
              { value: 'session', label: t('modeSession'), title: t('hintSession') },
              { value: 'host', label: t('modeHost'), title: t('hintHost') },
              { value: 'per-call', label: t('modePerCall'), title: t('hintPerCall') },
            ],
          }),
          react.createElement('p', { id: modeHintId, style: HINT_STYLE },
            t('currentModePrefix') + t(modeHintKey)),
        ),
        react.createElement('div', { style: { ...FIELD_STYLE, gap: '6px' } },
          react.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '16px', justifyContent: 'space-between' } },
            react.createElement('div', { style: { minWidth: 0 } },
              react.createElement('span', { style: LABEL_STYLE }, t('perCallLabel')),
              react.createElement('p', { id: perCallHintId, style: { ...HINT_STYLE, marginTop: '4px' } }, t('perCallHint')),
            ),
            react.createElement(primitives.Switch, {
              checked: perCallTmpdir,
              onChange: next => { void write('perCallTmpdir', next) },
              label: t('perCallLabel'),
              disabled,
              describedBy: perCallHintId,
            }),
          ),
        ),
        react.createElement(NumberSetting, {
          id: 'tmp-shared-call-dir-age',
          label: t('callDirLabel'),
          hint: t('callDirHint'),
          unit: t('callDirUnit'),
          value: callDirMaxAgeMinutes,
          min: 1,
          disabled,
          onCommit: next => { void write('callDirMaxAgeMinutes', next) },
          t,
        }),
        react.createElement(NumberSetting, {
          id: 'tmp-shared-sweep-age',
          label: t('sweepLabel'),
          hint: t('sweepHint'),
          unit: t('sweepUnit'),
          value: sweepMaxAgeHours,
          min: 1,
          disabled,
          onCommit: next => { void write('sweepMaxAgeHours', next) },
          t,
        }),
        failed
          ? react.createElement('p', { role: 'alert', style: ERROR_STYLE }, t('saveFailed'))
          : null,
        busyField !== null
          ? react.createElement('p', { role: 'status', style: NOTE_STYLE }, t('saving'))
          : null,
      )
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tmp-shared: dictionaries')
      const form = ctx.configForms.get(NAMESPACE)
      const inject = () => ({
        hooks: { tmpSettings: form },
        save: (field, value) => form.set(field, value),
      })
      ctx.effect(() => ctx.configForms.whileServed([NAMESPACE], () =>
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: BUNDLE,
          locale: NS,
          inject,
        }, Settings))), 'tmp-shared: bundle settings')
    }

    exports.apply = apply
    exports.inject = ['slots', 'locale', 'configForms']
    return module.exports
  },
  meta: () => ({ stylesheets: {} }),
})
