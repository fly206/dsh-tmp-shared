# @fly206/dsh-tmp-shared

为 DSH bash 沙箱提供可切换的 `/tmp` 映射模式：**会话级共享（默认）/ 共享主机 `/tmp` / 单命令隔离**，在「设置 → 临时目录」中即时切换、无需重启。

> 兼容性：在 DSH `0.4.0-alpha.1`（Linux / bwrap）上验证。仅支持 bwrap 沙箱。

## 安装

```bash
# 从 GitHub 安装
dsh plugin --profile web add github:fly206/dsh-tmp-shared

# 或从 npm 安装（发布到 npm 后）
dsh plugin --profile web add @fly206/dsh-tmp-shared
```

也可以在 DSH 的 **插件 → 添加插件** 中输入上述包名或仓库地址，确认后启用。

## 为什么替换内置 `sandbox` 行？
Cordis 中重复 `ctx.provide('sandbox')` 会直接抛错，因此插件的 `cordis.patch.yml` 会先 `disabled` 内置 `sandbox` 条目，再插入本实现（子类化 `LocalSandboxProvider`，仅改写 bwrap 参数中的 `/tmp` 挂载方式，其余沙箱逻辑保持不变）。

## 使用与配置
安装启用后打开 **设置 → 临时目录** 选择模式：
- `session`：同会话共享 `/tmp`（各会话隔离），默认模式。
- `host`：共享宿主 `/tmp`（**注意**：沙箱内可读写当前用户权限下的宿主 `/tmp` 文件，请仅在可信会话中使用）。
- `per-call`：DSH 默认的每条命令独立隔离。

## 验证 / 测试

```bash
# 纯函数测试（无需 DSH 运行时）
node test/rewrite.test.mjs
```

安装后可连续执行两次 bash 调用：第一次 `echo hello > /tmp/persist-test`，第二次 `cat /tmp/persist-test`；`session` 模式下应能读到，`per-call` 模式下读不到。

## 权限与风险披露
- 会修改沙箱的 `/tmp` 挂载方式；`host` 模式降低临时目录隔离强度（详见上文）。
- 不发起网络请求；会话临时文件默认存放在宿主临时目录下的 `dsh-session-tmp/<sessionId>`，会话结束或超过保留期后自动清理。

## 回滚
在插件列表中禁用或卸载本插件，内置 `sandbox` 行会恢复，重启 DSH 即完全回到默认行为。

## License
MIT

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
