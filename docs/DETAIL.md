# Bash 临时目录模式（Temp Directory Mode）

## 解决的问题
DSH 默认在 `workspace-write` 下为每条 bash 命令创建独立 `--tmpfs /tmp`，上一条命令放在 `/tmp` 的中间产物下一条命令读不到。本插件把 `/tmp` 改为可选模式，并在 **设置 → 临时目录** 提供无需重启的切换项。

## 三种模式
- **会话级共享（session，默认）**：同一 session 内跨 bash 调用共享 `/tmp`，不同 session 互相隔离；每次调用另发一个 `TMPDIR=/tmp/call-*` 子目录避免并行覆盖。
- **共享主机 /tmp（host）**：直接绑定宿主 `/tmp`。方便与宿主程序交换临时文件，但**沙箱内进程可以读写宿主 `/tmp` 中当前用户可访问的所有文件**，仅在信任会话中开启。
- **单命令隔离（per-call）**：恢复 DSH 默认行为，每条命令独立临时空间。

## 配置与清理
在设置页或插件配置中可调整：
- `mode`：`session` / `host` / `per-call`（即时生效，volatile）。
- `perCallTmpdir`（默认 `true`）：是否为每次调用创建独立 `TMPDIR`。
- `callDirMaxAgeMinutes`（默认 `30`）与 `sweepMaxAgeHours`（默认 `24`）：空目录与孤儿会话目录的清理阈值。

## 重要限制与风险
- **接管 `sandbox` 行**：本 bundle 的 patch 会禁用内置 `sandbox` 行并替换为继承自 `LocalSandboxProvider` 的子类实现。因为直接重复 `provide('sandbox')` 会抛错。
- 仅适用于 Linux bwrap 沙箱；`/tmp` 从内存 tmpfs 变为宿主 `/tmp` 所在磁盘上的目录（默认根目录 `<系统临时目录>/dsh-session-tmp`），容量不再受 tmpfs 大小限制。
- DSH 升级若改变 `LocalSandboxProvider` 构造或 bwrap 参数结构，本插件可能失效；请在升级后重跑测试。
- 第三方市场（DSH STORE）的严格自动准入规则可能因「禁用/替换官方组件行」而不予自动收录，可改用 Git 或 npm 方式安装。
