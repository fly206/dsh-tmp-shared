# Bash 临时目录模式（Temp Directory Mode）

## 功能
为 DSH 的 bash 沙箱提供三种可热切换的 `/tmp` 映射方式与清理策略，在 **插件 → Bash 临时目录模式 → 设置** 页（插件详情页的「设置」tab）中配置。0.3.1 起客户端通过 `plugins.bundle.config` slot（key 为包名 `@fly206/dsh-tmp-shared`）注册该页，替换原先的全局 `settings.section` 条目。

- **会话级共享（session）**：同一会话内跨 bash 调用共享 `/tmp`，不同会话互相隔离。
- **共享主机 /tmp（host）**：沙箱直接绑定宿主 `/tmp`，便于与宿主机程序交换临时文件。
- **单命令隔离（per-call）**：恢复 DSH 默认的每条命令独立临时空间。

## 设置页与配置项
客户端 [lib/client.js](../lib/client.js) 通过 `window.__ModuleLoader__.load` 注册浏览器模块（id `@fly206/dsh-tmp-shared`），`apply(ctx)` 在 `ctx.configForms.whileServed(['tmp-shared'], ...)` 就绪后注册 `plugins.bundle.config`，使用 `ctx.configForms.get('tmp-shared')` 读写配置。DSH 设置服务只投影 `.volatile()` 字段并允许 `settings.mutate` 写入这些字段，因此 Host 侧四个 Config 字段全部声明为 `.volatile()`，插件通过 Cordis 配置引用的 `.get()` 实时读取当前值；修改后无需重启 DSH 或重载插件。表单包含四项：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `mode` | `session` | 临时目录模式：`session` / `host` / `per-call`。切换后下一次 bash 调用即生效。 |
| `perCallTmpdir` | `true` | 仅 `session` 模式下生效：为每条命令创建 `call-*` 子目录并将 `TMPDIR` 指向 `/tmp/call-*`，避免并行命令互相覆盖；关闭后直接共用 `/tmp` 根目录。修改后下一次 bash 调用即生效。 |
| `callDirMaxAgeMinutes` | `30` | 仅 `session` + `perCallTmpdir: true` 时生效：执行 bash 时（最多每分钟检查一次）删除当前会话下超过该分钟数且为空的 `call-*` 子目录；非空目录不删。修改后下一次检查即使用新阈值。 |
| `sweepMaxAgeHours` | `24` | 插件启动、重新加载或修改此项时扫描 `<系统临时目录>/dsh-session-tmp`，删除目录树最新文件修改时间超过该小时数的整个旧会话目录（清理异常退出残留；正常会话结束时目录立即删除）；修改后立即按新阈值清扫一次。 |

Host 侧 [index.js](../index.js) 的 `Config` 对 `callDirMaxAgeMinutes` 与 `sweepMaxAgeHours` 增加 `.min(1)`、`.step(1)` 约束，并在 schema 中补充字段 description；客户端数字输入框只接受不小于 1 的整数（非法输入会显示错误且不写入）。插件监听 `loader/volatile-update`，当 `sweepMaxAgeHours` 变化时立即重新执行一次清扫；其余字段在下一次 bash 调用时读取新值。

## 无感热加载（0.3.0 起）
插件采用装饰器模式包装现有 `sandbox` 服务的 `confine()` 方法，不替换、不禁用官方沙箱组件。安装启用、停用或卸载都即时生效并自动还原。

## 权限与风险披露
- `host` 模式下沙箱可读写宿主 `/tmp`（当前用户权限范围内），仅在信任会话中开启。
- 会话临时文件存放在宿主机临时目录下的 `dsh-session-tmp` 文件夹中，按会话隔离并定期清理空目录；`sweepMaxAgeHours` 在插件启动/重载及该阈值变化时执行清扫。
- 插件不发起网络请求；仅在 Linux bwrap 后端的 `workspace-write` 策略下改写参数。
