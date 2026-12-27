import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODULE_ID = '@fly206/dsh-tmp-shared'
const BUNDLE = '@fly206/dsh-tmp-shared'
const ENTRY = 'tmp-shared'
const SOURCE = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8')

function makeReact() {
  let hooks = []
  let index = 0
  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children,
      }
    },
    useState(initial) {
      const slot = index++
      if (!(slot in hooks)) hooks[slot] = typeof initial === 'function' ? initial() : initial
      return [hooks[slot], next => { hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next }]
    },
    useRef(initial) {
      const slot = index++
      if (!(slot in hooks)) hooks[slot] = { current: initial }
      return hooks[slot]
    },
    useEffect() {},
    useCallback(fn) { return fn },
  }
  return {
    react,
    render(fn, props, reset = false) {
      if (reset) hooks = []
      index = 0
      return fn(props)
    },
  }
}

function loadPlugin(react) {
  let loaded = null
  const required = []
  const requiredArgs = {}
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(descriptor) { loaded = descriptor },
      },
    },
  }
  vm.runInNewContext(SOURCE, sandbox, { filename: 'lib/client.js' })
  assert.ok(loaded, 'client.js must register with window.__ModuleLoader__')
  assert.equal(loaded.id, MODULE_ID)
  assert.equal(typeof loaded.factory, 'function')
  const primitives = { SegmentedControl: 'SegmentedControl', Switch: 'Switch' }
  const plugin = loaded.factory((name) => {
    required.push(name)
    if (name === 'react') return react
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`unexpected require: ${name}`)
  })
  return { loaded, plugin, required, primitives }
}

function isNode(value) {
  return value !== null && typeof value === 'object'
    && (typeof value.type === 'string' || typeof value.type === 'function')
    && 'props' in value
}

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (node === null || node === undefined || typeof node !== 'object') return
  visit(node)
  if (!isNode(node)) return
  if (node.children !== undefined) walk(node.children, visit)
}

function findAll(node, predicate) {
  const out = []
  walk(node, item => { if (predicate(item)) out.push(item) })
  return out
}

function makeCtx() {
  const disposers = []
  const registrations = []
  const localeRegistrations = []
  const whileServedCalls = []
  const getCalls = []
  const bundleConfig = {
    status: 'ready',
    value: { mode: 'session', perCallTmpdir: true, callDirMaxAgeMinutes: 30, sweepMaxAgeHours: 24 },
    writable: true,
  }
  const form = {
    getSnapshot: () => bundleConfig,
    set: (field, value) => {
      form.calls.push([field, value])
      return Promise.resolve(true)
    },
    calls: [],
  }
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return cleanup
    },
    locale: {
      bind: ns => (key) => `${ns}.${key}`,
      register(ns, dict) {
        localeRegistrations.push({ ns, dict })
        return () => {}
      },
    },
    configForms: {
      get(id) { getCalls.push(id); return form },
      whileServed(namespaces, register) {
        whileServedCalls.push(namespaces)
        return register(new Set(namespaces))
      },
    },
    slots: {
      inject(name, fn) { fn() },
      register(def, component) {
        registrations.push({ def, component })
        return () => {}
      },
    },
  }
  return { ctx, registrations, localeRegistrations, whileServedCalls, getCalls, form, bundleConfig, disposers }
}

test('client registers bundle config (not global settings.section) and locale dictionaries', () => {
  const { react } = makeReact()
  const { plugin, required } = loadPlugin(react)
  assert.deepEqual(required.sort(), ['@deepseek-ai/dsh-client-ui-primitives/client', 'react'].sort())
  assert.deepEqual([...plugin.inject].sort(), ['configForms', 'locale', 'slots'].sort())

  const h = makeCtx()
  plugin.apply(h.ctx)
  assert.equal(h.getCalls[0], ENTRY)
  assert.deepEqual(Array.from(h.whileServedCalls[0]), [ENTRY])
  assert.equal(h.registrations.length, 1)
  const { def, component } = h.registrations[0]
  assert.equal(def.name, 'plugins.bundle.config')
  assert.equal(def.key, BUNDLE)
  assert.equal(def.locale, 'tmpShared')
  assert.equal(typeof component, 'function')
  assert.equal(typeof def.inject().save, 'function')

  const dicts = h.localeRegistrations.find(item => item.ns === 'tmpShared').dict
  for (const lang of ['zh', 'en']) {
    for (const key of ['modeLabel', 'modeSession', 'modeHost', 'modePerCall', 'perCallLabel', 'perCallHint', 'callDirLabel', 'callDirHint', 'sweepLabel', 'sweepHint', 'saveFailed', 'invalidNumber']) {
      assert.equal(typeof dicts[lang][key], 'string', `${lang}.${key} must exist`)
    }
  }
  assert.equal(dicts.zh.modeSession, '会话级共享')
  assert.equal(dicts.zh.modeHost, '共享主机 /tmp')
  assert.equal(dicts.zh.modePerCall, '单命令隔离')
  assert.equal(SOURCE.includes('settings.section'), false, 'old global settings.section registration must be gone')
})

test('settings form exposes mode, perCallTmpdir and both cleanup thresholds with detailed hints', () => {
  const { react, render } = makeReact()
  const { plugin } = loadPlugin(react)
  const h = makeCtx()
  plugin.apply(h.ctx)
  const { component, def } = h.registrations[0]
  const injected = def.inject()
  const t = (key) => `tmpShared.${key}`
  const tree = render(component, { useTmpSettings: selector => selector(h.bundleConfig), ...injected, t })

  assert.ok(findAll(tree, n => n.type === 'SegmentedControl').length === 1)
  const segmented = findAll(tree, n => n.type === 'SegmentedControl')[0]
  assert.equal(segmented.props.value, 'session')
  assert.deepEqual(Array.from(segmented.props.options, o => o.value), ['session', 'host', 'per-call'])
  const sw = findAll(tree, n => n.type === 'Switch')[0]
  assert.equal(sw.props.checked, true)
  assert.equal(sw.props.disabled, false)
  const numbers = findAll(tree, n => typeof n.type === 'function').filter(n => n.type.name === 'NumberSetting')
  assert.equal(numbers.length, 2)
  assert.deepEqual(numbers.map(n => n.props.value), [30, 24])
  assert.ok(numbers.every(n => n.props.min === 1))
  assert.ok(numbers.every(n => n.props.hint.startsWith('tmpShared.')))
})

test('settings writes mode, perCallTmpdir and numbers through configForms', () => {
  const { react, render } = makeReact()
  const { plugin } = loadPlugin(react)
  const h = makeCtx()
  plugin.apply(h.ctx)
  const { component, def } = h.registrations[0]
  const injected = def.inject()
  const t = (key) => `tmpShared.${key}`
  const props = { useTmpSettings: selector => selector(h.bundleConfig), ...injected, t }
  const tree = render(component, props)

  const segmented = findAll(tree, n => n.type === 'SegmentedControl')[0]
  segmented.props.onChange('host')
  assert.deepEqual(h.form.calls.at(-1), ['mode', 'host'])

  const sw = findAll(tree, n => n.type === 'Switch')[0]
  sw.props.onChange(false)
  assert.deepEqual(h.form.calls.at(-1), ['perCallTmpdir', false])

  const numbers = findAll(tree, n => typeof n.type === 'function').filter(n => n.type.name === 'NumberSetting')
  numbers[0].props.onCommit(45)
  assert.deepEqual(h.form.calls.at(-1), ['callDirMaxAgeMinutes', 45])
  numbers[1].props.onCommit(12)
  assert.deepEqual(h.form.calls.at(-1), ['sweepMaxAgeHours', 12])
})

test('number inputs validate positive integers before saving and show errors', () => {
  const { react, render } = makeReact()
  const { plugin } = loadPlugin(react)
  const h = makeCtx()
  plugin.apply(h.ctx)
  const { def } = h.registrations[0]
  const injected = def.inject()
  const t = (key) => `tmpShared.${key}`
  const snapshot = { status: 'ready', value: { ...h.bundleConfig.value }, writable: true }
  const tree = render(h.registrations[0].component, { useTmpSettings: selector => selector(snapshot), ...injected, t })
  const numberType = findAll(tree, n => typeof n.type === 'function').find(n => n.type.name === 'NumberSetting').type

  const commits = []
  let out = render(numberType, { id: 'x', label: 'L', hint: 'H', unit: 'U', value: 30, min: 1, disabled: false, onCommit: v => commits.push(v), t }, true)
  let input = findAll(out, n => n.type === 'input')[0]
  input.props.onChange({ target: { value: '' } })
  out = render(numberType, { id: 'x', label: 'L', hint: 'H', unit: 'U', value: 30, min: 1, disabled: false, onCommit: v => commits.push(v), t })
  input = findAll(out, n => n.type === 'input')[0]
  input.props.onBlur()
  out = render(numberType, { id: 'x', label: 'L', hint: 'H', unit: 'U', value: 30, min: 1, disabled: false, onCommit: v => commits.push(v), t })
  assert.equal(commits.length, 0)
  assert.ok(findAll(out, n => n.props?.role === 'alert').length === 1)

  input = findAll(out, n => n.type === 'input')[0]
  input.props.onChange({ target: { value: '45' } })
  out = render(numberType, { id: 'x', label: 'L', hint: 'H', unit: 'U', value: 30, min: 1, disabled: false, onCommit: v => commits.push(v), t })
  input = findAll(out, n => n.type === 'input')[0]
  input.props.onBlur()
  assert.deepEqual(commits, [45])
})

test('loading, unavailable and read-only states render messages and disable controls', () => {
  const { react, render } = makeReact()
  const { plugin } = loadPlugin(react)
  const h = makeCtx()
  plugin.apply(h.ctx)
  const { component, def } = h.registrations[0]
  const injected = def.inject()
  const t = (key) => `tmpShared.${key}`

  const loading = render(component, { useTmpSettings: selector => selector({ status: 'loading', value: undefined, writable: false }), ...injected, t }, true)
  assert.match(loading.children, /tmpShared\.loading/)
  const unavailable = render(component, { useTmpSettings: selector => selector({ status: 'unavailable', value: undefined, writable: false }), ...injected, t })
  assert.match(unavailable.children, /tmpShared\.unavailable/)

  const readOnly = render(component, { useTmpSettings: selector => selector({ status: 'ready', value: { ...h.bundleConfig.value }, writable: false }), ...injected, t })
  const segmented = findAll(readOnly, n => n.type === 'SegmentedControl')[0]
  const sw = findAll(readOnly, n => n.type === 'Switch')[0]
  assert.equal(segmented.props.disabled, true)
  assert.equal(sw.props.disabled, true)
  assert.ok(findAll(readOnly, n => typeof n.children === 'string' && n.children.includes('tmpShared.readOnly')).length === 1)
})
