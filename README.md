# @fly206/dsh-tmp-shared

为 DSH bash 沙箱提供可切换的 `/tmp` 映射模式与清理策略：**会话级共享（默认）/ 共享主机 `/tmp` / 单命令隔离**，在 **插件 → Bash 临时目录模式 → 设置** 页中配置。

> 兼容性：在 DSH `0.4.0-rc.1`（Linux / bwrap）上验证，仅改写 bwrap 沙箱的 `/tmp` 参数。
> 自 **0.3.0** 起采用「装饰现有沙箱服务」实现：不替换、不禁用内置沙箱，**安装后立即生效，无需重启 DSH**。
> 自 **0.3.1** 起设置入口移入插件详情页的「设置」tab（通过 `plugins.bundle.config` slot 注册，key 为包名 `@fly206/dsh-tmp-shared`）。

## 安装

```bash
# 从 npm 安装（推荐）
dsh plugin --profile web add @fly206/dsh-tmp-shared

# 或从 GitHub 安装
dsh plugin --profile web add github:fly206/dsh-tmp-shared
```

也可以在 DSH **插件 → 添加插件** 中输入 `@fly206/dsh-tmp-shared` 一键安装启用，启用后即时生效。

## 三种模式与使用

在 DSH 侧栏打开 **插件 → Bash 临时目录模式 → 设置**，即可看到以下设置项。四个字段都是 **volatile 配置**：修改经 DSH `configForms` 校验并写入 profile 后立即生效，**不需要重启 DSH 或重载插件**。

### 临时目录模式（`mode`，默认 `session`，即时生效）
- `session`（会话级共享，默认）：同一会话内的多条 bash 命令共享同一个 `/tmp`（位于宿主 `<系统临时目录>/dsh-session-tmp/<会话 ID>`），不同会话互相隔离；会话正常结束时自动删除该目录。仅对 `workspace-write` 策略且使用 bwrap 后端的命令生效。
- `host`（共享主机 `/tmp`）：沙箱直接绑定宿主机的 `/tmp`（`TMPDIR=/tmp`），方便与主机程序（如 VirtualBox）交换临时文件；但沙箱内进程可以读写宿主 `/tmp` 下当前用户可访问的文件，隔离性明显降低，请仅在信任的会话中使用。
- `per-call`（单命令隔离）：恢复 DSH 默认行为，不改写沙箱参数，每条命令独享全新的临时空间，命令之间不共享、结束后丢弃。

切换后下一次 bash 调用即生效；设置页会同时显示当前选中模式的详细说明。

### 为每条命令创建独立的 TMPDIR 子目录（`perCallTmpdir`，默认 `true`）
仅在 `session` 模式下生效。开启时，每条 bash 命令会在会话的 `/tmp` 下创建一个 `call-<时间>-<随机>` 子目录，并把 `TMPDIR` 指向 `/tmp/call-xxx`；`/tmp` 根目录仍由整个会话共享，但并行命令写入 `$TMPDIR` 时不会互相覆盖。关闭后不再创建子目录，所有命令直接使用会话 `/tmp` 根目录，并行写入同名文件可能冲突。修改后下一次 bash 调用即生效。

### 空 TMPDIR 子目录清理阈值（`callDirMaxAgeMinutes`，默认 `30` 分钟）
仅在 `session` 模式且开启 `perCallTmpdir` 时生效。每次执行 bash（插件最多每分钟检查一次）时，清理当前会话 `/tmp` 下超过该分钟数且**已经为空**的 `call-*` 子目录；仍有文件的子目录不会删除。修改后下一次满足检查条件的 bash 调用即使用新阈值。

### 历史会话目录保留上限（`sweepMaxAgeHours`，默认 `24` 小时）
插件启动、重新加载或**修改此项时**扫描 `<系统临时目录>/dsh-session-tmp`，把整个目录树中最新文件修改时间超过该小时数的旧会话目录**整目录删除**，用于清理异常退出残留；正常会话结束时其目录会立即删除。修改后立即按新阈值清理一次。

> 四个配置字段都在 Host `Config` schema 中声明为 `.volatile()`（数字字段另有 `.min(1)` / `.step(1)` 约束），因此 DSH 设置服务会把它们投影为可写表单并实时更新插件持有的配置引用。对应配置仍持久化在 profile 的 `cordis.patch.yml` 中（由 DSH `configForms` 校验并写入）；插件运行时通过引用对象的 `.get()` 读取新值，无需重新 `apply`。

## 实现原理（0.3.0 起）

内置 `sandbox` 服务照常工作。本插件在沙箱服务实例上包装（装饰）其 `confine()` 方法：先让官方沙箱正常生成 bwrap 参数，再只对 `workspace-write` 模式下的 `--tmpfs /tmp` 做参数改写。插件禁用或卸载时会自动还原原始的 `confine` 方法，不残留任何状态。

## 权限与风险披露

- **`host` 模式会降低临时目录隔离**：开启后沙箱内进程可以读写宿主 `/tmp` 下当前用户权限可访问的文件，请仅在信任的会话中使用。
- **`session` 模式落盘位置**：会话目录默认存放在宿主临时目录 `<系统临时目录>/dsh-session-tmp/<sessionId>`（磁盘空间，而非 tmpfs 内存），会话结束或超过保留期后自动清理。
- **不联网、不收集数据**：插件不发起网络请求；只改写本机 bwrap 的参数数组。
- **bwrap 后端要求**：仅在 Linux `bwrap` 后端（含 `--tmpfs /tmp` 参数）下生效，非 bwrap 后端或 `read-only` 策略下原样透传不做修改。

## 测试

```bash
# 全部单元测试（rewrite 纯函数 + plugin 包装/还原 + client 设置页）
npm test

# 真实 bwrap 端到端测试（需要本机 bwrap 与宿主 DSH）
DSH_INSTALL_DIR=/usr/lib/node_modules/@deepseek-ai/dsh node test/e2e.mjs
```

## 回滚

在插件列表中禁用或卸载本插件即可立即还原默认 `/tmp` 行为，无需重启。如需手动清理历史会话目录可删除 `<系统临时目录>/dsh-session-tmp`。

## License

MIT

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
