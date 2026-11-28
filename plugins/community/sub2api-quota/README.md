# Sub2API 账号额度 / Account quota

查询一个 Sub2API 网关中授权账号的 **5h、7day 剩余额度、重置时间、重置次数**，支持 Codex/OpenAI OAuth 与 Claude OAuth 的手动上游额度重置。UI 提供侧栏页面与顶栏弹窗，跟随 AxonHub 的明暗主题和中英文语言。

## 宿主要求

需要此分支新增的两项 AxonHub mini 能力：

- `axonhub.runTask(key, input)`：Owner 可从插件页面调用本插件已声明的任务，服务端读取 secret 配置。页面操作预算为 120 秒，定时任务保持 30 秒。
- HTTP 出站支持：仅允许明确授权的 **IP + 端口 + 路径**。HTTPS 继续使用已有规则；证书须通过正常校验。

原版 upstream 的 `pluginApiVersion: 1` 并不包含上述扩展。先将宿主改动合入并部署，再安装插件。安装包不包含宿主代码。

## 打包和安装

没有依赖安装或构建步骤。用实际网关地址生成带精确网络授权的插件包：

```sh
python3 plugins/community/sub2api-quota/package.py \
  --gateway 192.168.1.20:8080 \
  --output /tmp/sub2api-quota.axplugin
```

支持 `http://192.168.1.20:8080`、`http://[::1]:8080`、`https://gateway.example.com:8443`。地址是 **AxonHub 服务端** 能访问的地址；Docker 中 `127.0.0.1` 指向 AxonHub 自身容器。地址不含 `/v1`、`/api` 或其他路径前缀。HTTP 不支持主机名，必须显式写 IP 和端口。

1. Owner 在 AxonHub「插件」页上传 `.axplugin`，核对并授予包内的两条网络规则。
2. 保存插件配置：网关地址、Sub2API **管理 API Key**、可选账号 ID 列表。不是用于模型调用的普通 API Key。
3. 启用插件，打开「上游账号额度」，点击「刷新额度」。也可在插件详情中立即运行 `sync`。
4. 每 5 分钟自动采集一次额度。页面每 15 秒读取宿主快照，不会每次轮询都请求上游。

默认源码 manifest 使用 `http://127.0.0.1:8080` 作为打包示例。**必须针对实际网关打包**；只改插件设置里的地址不会扩大网络授权。更换地址前先处理已有的待核实重置；然后重新打包、上传升级，并确认新的网络授权；已保存的网关配置也需同步修改。密钥只通过插件设置保存，不写入包。

## 配置和权限

| 配置 | 含义 |
| --- | --- |
| 网关地址 | 与打包授权的地址一致 |
| 管理密钥 | secret 字段，页面仅拿到掩码 |
| 账号 ID | 字符串列表，留空自动发现授权范围内的 OpenAI/Anthropic OAuth 或 setup-token 账号 |
| 自动发现上限 | 默认 50，最大 200；超过时明确提示，可用 ID 列表指定目标 |
| 手动重置 | 默认启用，只有 AxonHub Owner 能执行 |
| 提醒阈值 | 默认剩余 20%，顶栏显示低额度账号数量 |
| 数据过期时间 | 默认 10 分钟，过期快照保留并标识 |

Sub2API 受限管理密钥：

- 自动发现：`accounts.read`；指定 ID 可用 `accounts.identity.read` 替代列表权限。
- 额度：`accounts.usage.read`。
- Codex 重置次数与操作：`openai.quota.read`、`openai.quota.reset`。
- 当前参考源码的 Claude 重置查询和兑换路由未登记到受限权限目录，需要完整管理 API Key；权限不足会单独显示，不阻断已有额度展示。

插件快照沿用宿主 KV 的可见性：能打开插件页面的登录用户可以查看账号名称、ID 和额度；只有 Owner 能主动查询和重置。上游账号凭证、管理密钥、原始错误响应不会进入快照。

## 重置行为

- Codex：`POST /api/v1/admin/openai/accounts/:id/reset-quota`。
- Claude：`POST /api/v1/admin/accounts/:id/claude/reset-credits/redeem`，携带每次操作唯一的 `Idempotency-Key`。
- 每次点击先重新查询资格，再确认消耗 **1 次**重置机会；服务端提交前再次核验。实际重置窗口由上游决定。
- 普通 `/accounts/:id/reset-quota` 仅重置 Sub2API 本地统计，本插件不使用它。
- 影子账号不提供重置；setup-token 账号可显示用量，但不支持这里的 OAuth 重置。
- 使用同一个 `sync` 任务租约串行执行采集、检查和重置，多个 AxonHub 实例也不能同时执行该任务。
- 请求发出前保存操作标识与账号保护记录。重复提交同一操作不会再次发请求。结果不明或进程中断后保留待核实记录，定时采集不会自动重试重置。
- 用户关闭页面不会取消已确认的服务端任务。超时不能当作操作失败；先在 Sub2API 核实额度及重置记录，确认后使用「已在上游核实」解除保护。解除动作不消耗次数。
- 刷新失败保留上次额度并标识异常；上游不提供百分比时显示未知，不显示为剩余 100%。

## 验证

```sh
node --test plugins/community/sub2api-quota/quota.test.mjs
# Requires the repository frontend Playwright dependency and browser:
node --test plugins/community/sub2api-quota/ui.test.mjs
node --test internal/server/plugin/uisdk/bridge.test.mjs
go test ./internal/server/plugin ./internal/server/gql \
  -run 'Test(Sub2APIQuotaRuntime|FetchHTTPRequiresPinnedIPPort|PluginPageTaskOwnerAndInputs)$'
```

自动化测试使用模拟 Sub2API 响应，不会消耗真实重置次数。

## English

This plugin shows 5-hour and 7-day remaining quota and reset credits for accounts on one Sub2API gateway. It uses server-side scheduled tasks, secret configuration, scoped network grants, and sanitized KV snapshots. Both Chinese and English UI text and host themes are supported.

Package it for the actual gateway with `package.py --gateway IP:port --output /tmp/sub2api-quota.axplugin`, then upload as an Owner, grant the displayed network rules, configure an **admin API key**, and enable it. HTTP is limited to an explicit literal IP and port; HTTPS requires a normally trusted certificate. This package requires the accompanying AxonHub mini host changes for HTTP access and `axonhub.runTask`; those extensions are not present in upstream plugin API v1 alone.

Scheduled collection runs every five minutes. An explicit refresh also checks reset credits. Only Owners can refresh or reset. Reset requests are serialized and recorded before dispatch; ambiguous results block further resets until the operator verifies the result in Sub2API. Claude requests carry an idempotency key. The generic local counter reset endpoint is never used.

For restricted admin keys, grant `accounts.read` (or `accounts.identity.read` with explicit IDs), `accounts.usage.read`, and, for Codex, `openai.quota.read` / `openai.quota.reset`. The referenced Sub2API revision requires a full admin key for Claude reset endpoints. All signed-in users who can open the plugin page can read its sanitized quota snapshots; upstream secrets remain server-side.
