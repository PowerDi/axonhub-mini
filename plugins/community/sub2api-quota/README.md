# Sub2API 账号额度 / Account quota

查询一个 Sub2API 网关中授权账号的 **5h、7day 剩余额度、窗口 token 与请求数、重置时间、重置次数**，支持 Codex/OpenAI OAuth 与 Claude OAuth 的手动上游额度重置。UI 提供侧栏页面与顶栏弹窗，跟随 AxonHub 的明暗主题和中英文语言。

## 宿主要求

需要此分支新增的两项 AxonHub mini 能力：

- `axonhub.runTask(key, input)`：Owner 可从插件页面调用本插件已声明的任务，服务端读取 secret 配置。页面操作预算为 120 秒，定时任务保持 30 秒。
- 配置型网络授权：`originConfig` 引用设置中的 `gateway`，宿主根据已保存的地址和声明的接口路径限制请求。支持 HTTP **IP:端口** 与 HTTPS；证书须通过正常校验。

原版 upstream 的 `pluginApiVersion: 1` 并不包含上述扩展。先将宿主改动合入并部署，再安装插件。安装包不包含宿主代码。

0.2.1 及后续版本的顶栏入口使用 `gauge` 仪表盘图标；宿主须支持此图标值，再升级插件包。

## 打包和安装

**同一个安装包可安装到不同服务器，打包时不需要网关地址或密钥。** 没有依赖安装或构建步骤：

```sh
python3 plugins/community/sub2api-quota/package.py \
  --output /tmp/sub2api-quota.axplugin
```

支持 `http://192.168.1.20:8080`、`http://[::1]:8080`、`https://gateway.example.com:8443`。地址是 **AxonHub 服务端** 能访问的地址；Docker 中 `127.0.0.1` 指向 AxonHub 自身容器。地址不含 `/v1`、`/api` 或其他路径前缀。HTTP 不支持主机名，必须显式写 IP 和端口。

1. Owner 在 AxonHub「插件」页上传 `.axplugin`，授予包内两条引用 `gateway` 配置的网络规则。
2. 保存插件配置：网关地址、Sub2API **管理 API Key**、可选账号 ID 列表。不是用于模型调用的普通 API Key。
3. 启用插件，打开「上游账号额度」即开始查询；也可点击「刷新额度」或在插件详情中立即运行 `sync`。
4. 打开页面立即查询；自动刷新可选关闭、5 / 10 / 30 / 60 秒，默认 60 秒。后台仍每 5 分钟采集一次。

**更换网关：在插件设置修改网关地址和对应密钥并保存即可，无需重新打包、重新安装或重复授予网络规则。** 包内不含默认 IP，启用前必须填写有效地址。后续任务使用新配置，已经开始的任务继续使用启动时的地址和密钥；不同网关的额度快照不会混用。更换地址前先处理已有的待核实重置。旧页面的操作携带原网关标识，地址变化后会拒绝提交并提示重新打开页面，避免重置新网关的同号账号。

从 0.1.0 升级至通用包 0.2.0 时，需要一次性确认新增的配置型网络授权，原有配置保留。此后更换地址只需保存设置。包含配置型网络授权的插件，其设置仅允许 Owner 修改。

## 页面刷新与窗口 token

- 打开页面先显示已有数据，Owner 随即查询 Sub2API。手动刷新与自动刷新使用同一套查询，不传强制绕过缓存参数，不修改 Sub2API。
- 自动刷新默认 60 秒，可选关闭、5 / 10 / 30 / 60 秒。Owner 的选择保存到插件 KV，供此插件后续打开时使用；不依赖沙箱中不可用的 localStorage。非 Owner 只能按间隔读取已保存的快照，不会查询上游。
- 间隔从上次查询完成后开始计算。页面隐藏、关闭、查询未完成或重置确认框打开时暂停；恢复可见且自动刷新开启时立即检查一次。
- 前台通过 `/accounts/:id/usage?source=active` 查询，最多同时查询 4 个账号；Sub2API 决定上游缓存是否过期。后台采集保留批量接口。
- 每个 5h / 7day 窗口展示该响应的 `window_stats.tokens` 和 `window_stats.requests`。这是 Sub2API 在对应窗口内记录的调用，不能代表账号在其他客户端的全部使用量，也不会按额度百分比反推 token。
- 窗口 token 和请求数分列显示，沿用 AxonHub 仪表盘的 K / M / B 缩写，最多保留一位小数。悬停、键盘聚焦或手机点击数值可查看完整计数；重置倒计时同样可查看完整日期。
- 未返回窗口统计、权限不足或数据无效时显示“未提供”；真实的 0 显示为 0。查询失败时保留已有数据并提示异常。
- “最近检查”表示插件成功读取该账号数据的时间，不代表官方额度刚刚更新。Sub2API 的额度与窗口统计可能来自缓存。
- 额度自动刷新不额外查询重置次数。需要次数时点击“查询次数”；执行重置前仍会核验资格。

## 配置和权限

| 配置 | 含义 |
| --- | --- |
| 网关地址 | 安装后填写，支持 IP:端口 或 HTTPS 地址；保存后用于后续任务 |
| 管理密钥 | secret 字段，页面仅拿到掩码 |
| 账号 ID | 字符串列表，留空自动发现授权范围内的 OpenAI/Anthropic OAuth 或 setup-token 账号 |
| 自动发现上限 | 默认 50，最大 200；超过时明确提示，可用 ID 列表指定目标 |
| 手动重置 | 默认启用，只有 AxonHub Owner 能执行 |
| 提醒阈值 | 默认剩余 20%，顶栏显示低额度账号数量 |
| 数据过期时间 | 默认 10 分钟，过期快照保留并标识 |

Sub2API 受限管理密钥：

- 自动发现：`accounts.read`；指定 ID 可用 `accounts.identity.read` 替代列表权限。
- 额度：`accounts.usage.read`。
- 窗口 token、请求数：`accounts.stats.read`；缺少此权限时 Sub2API 会省略窗口统计。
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
node --test plugins/community/sub2api-quota/quota.test.mjs plugins/community/sub2api-quota/package.test.mjs
# Requires the repository frontend Playwright dependency and browser:
node --test plugins/community/sub2api-quota/ui.test.mjs
node --test internal/server/plugin/uisdk/bridge.test.mjs
go test ./internal/server/plugin ./internal/server/gql \
  -run 'Test(Sub2APIQuotaRuntime|FetchHTTPRequiresPinnedIPPort|PluginPageTaskOwnerAndInputs)$'
```

自动化测试使用模拟 Sub2API 响应，不会消耗真实重置次数。

## English

Version 0.2.1 and later use the `gauge` icon in the header. Update to a host that supports this icon before upgrading the plugin package.

This plugin shows 5-hour and 7-day remaining quota, window token/request statistics, and reset credits for accounts on one Sub2API gateway. It uses server-side scheduled tasks, secret configuration, scoped network grants, and sanitized KV snapshots. Both Chinese and English UI text and host themes are supported.

Create one universal package with `package.py --output /tmp/sub2api-quota.axplugin`. Upload it as an Owner, grant the rules bound to the `gateway` setting, enter the gateway and **admin API key**, then enable it. To change gateways, save a new address and key in settings. No repackaging or reinstall is needed. Operations from a stale page are rejected after a gateway change; reopen the page before resetting. The package contains no default IP or credentials. Upgrading from 0.1.0 requires one approval of the new config-bound grants; saved settings are preserved. HTTP is limited to an explicit literal IP and port; HTTPS requires a normally trusted certificate. This package requires the accompanying AxonHub mini host changes for config-bound network access and `axonhub.runTask`; those extensions are not present in upstream plugin API v1 alone.

Opening the page immediately queries Sub2API for Owners, after displaying the saved snapshot. Auto refresh offers Off / 5 / 10 / 30 / 60 seconds, defaults to 60 seconds, and saves the Owner's choice in plugin KV for later visits. Manual and automatic refresh use the same active usage endpoint with up to four concurrent account queries and respect Sub2API caches. The interval starts after the previous query finishes. Hidden or closed pages, pending requests and open reset confirmations pause refresh. Non-Owners only read saved snapshots.

Each 5-hour / 7-day window displays its own token and request counts from Sub2API's `window_stats`. These cover calls recorded by that gateway, not the subscription's usage elsewhere. Token and request counts use the dashboard’s K / M / B notation with at most one decimal. Hover, focus or tap a value for its exact count, or the reset countdown for its full timestamp. Missing or invalid statistics remain unknown; zero stays zero. “Last checked” means the plugin read the data, not that the provider just updated it. Failed queries retain previous values with an error indicator.

Scheduled collection still runs every five minutes. Refreshing quota does not separately query reset credits; use “Check credits” when needed. Only Owners can refresh or reset. Reset requests are serialized and recorded before dispatch; ambiguous results block further resets until the operator verifies the result in Sub2API. Claude requests carry an idempotency key. The generic local counter reset endpoint is never used.

For restricted admin keys, grant `accounts.read` (or `accounts.identity.read` with explicit IDs), `accounts.usage.read`, `accounts.stats.read` for window token/request statistics, and, for Codex, `openai.quota.read` / `openai.quota.reset`. The referenced Sub2API revision requires a full admin key for Claude reset endpoints. All signed-in users who can open the plugin page can read its sanitized quota snapshots; upstream secrets remain server-side.
