# @fly206/dsh-tmp-shared

为 DSH bash 沙箱提供可切换的 `/tmp` 映射模式：**会话级共享（默认）/ 共享主机 `/tmp` / 单命令隔离**，在「设置 → 临时目录」中即时切换、无需重启。

> 兼容性：在 DSH `0.4.0-alpha.1`（Linux / bwrap）上验证，仅改写 bwrap 沙箱的 `/tmp` 参数。
> 自 **0.3.0** 起采用「装饰现有沙箱服务」实现：不替换、不禁用内置沙箱，**安装后立即生效，无需重启 DSH**。

## 安装

```bash
# 从 npm 安装（推荐）
dsh plugin --profile web add @fly206/dsh-tmp-shared

# 或从 GitHub 安装
dsh plugin --profile web add github:fly206/dsh-tmp-shared
```

也可以在 DSH **插件 → 添加插件** 中输入 `@fly206/dsh-tmp-shared` 一键安装启用，启用后即时生效。

## 三种模式与使用

打开 **设置 → 临时目录** 即可切换（修改后下一次 bash 调用生效）：
- `session`（默认）：同一会话内的多条 bash 命令共享 `/tmp`，不同会话互相隔离；每条命令另发一个独立的 `TMPDIR=/tmp/call-xxx` 子目录防止并行冲突。
- `host`：直接共享宿主 `/tmp`（`TMPDIR=/tmp`），方便与主机程序（如 VirtualBox）交换临时文件。
- `per-call`：恢复 DSH 默认行为，每条命令独享独立的临时空间。

## 实现原理（0.3.0 起）

内置 `sandbox` 服务照常工作。本插件在沙箱服务实例上包装（装饰）其 `confine()` 方法：先让官方沙箱正常生成 bwrap 参数，再只对 `workspace-write` 模式下的 `--tmpfs /tmp` 做参数改写。插件禁用或卸载时会自动还原原始的 `confine` 方法，不残留任何状态。

## 权限与风险披露

- **`host` 模式会降低临时目录隔离**：开启后沙箱内进程可以读写宿主 `/tmp` 下当前用户权限可访问的文件，请仅在信任的会话中使用。
- **`session` 模式落盘位置**：会话目录默认存放在宿主临时目录 `<系统临时目录>/dsh-session-tmp/<sessionId>`（磁盘空间，而非 tmpfs 内存），会话结束或超过保留期后自动清理。
- **不联网、不收集数据**：插件不发起网络请求；只改写本机 bwrap 的参数数组。
- **bwrap 后端要求**：仅在 Linux `bwrap` 后端（含 `--tmpfs /tmp` 参数）下生效，非 bwrap 后端或 `read-only` 策略下原样透传不做修改。

## 测试

```bash
# 纯函数测试
node test/rewrite.test.mjs

# 包装与卸载还原单元测试
DSH_INSTALL_DIR=/usr/lib/node_modules/@deepseek-ai/dsh node --test test/plugin.test.mjs
```

## 回滚

在插件列表中禁用或卸载本插件即可立即还原默认 `/tmp` 行为，无需重启。如需手动清理历史会话目录可删除 `<系统临时目录>/dsh-session-tmp`。

## License

MIT

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
