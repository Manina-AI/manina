# Postman 集合：Manina AI 手机操作 API

[English](README.md) · 简体中文

[Manina AI](https://manina.ai) API 五个接口的 Postman 集合（v2.1），带环境变量和保存好的示例响应（包括错误响应）。

| 请求 | 接口 | 费用 |
|---|---|---|
| Status | `GET /v1/status`（不需要 key） | 免费 |
| Balance | `GET /v1/balance` | 免费 |
| Act：单步 / 带 plan 和 history / 第一轮让服务端起草 plan | `POST /v1/act` | 每次 HTTP 200 $0.0003 |
| Locate：在不在屏幕上 | `POST /v1/locate` | 每次 HTTP 200 $0.0003 |
| Report a bad answer | `POST /v1/report` | 免费 |

## 快速上手

1. **拿到 key。** 在 [manina.ai/login](https://manina.ai/login) 注册（新账户送 $0.10 额度），在
   [manina.ai/account/api-keys](https://manina.ai/account/api-keys) 创建 key。
2. **导入** [`manina-api.postman_collection.json`](manina-api.postman_collection.json) 和
   [`manina-api.postman_environment.json`](manina-api.postman_environment.json)（Postman 里点 **Import**，两个文件一起拖进去）。
3. **选中 `Manina AI` 环境**，把 `apiKey` 设为你的 `hsk_live_...` key。`baseUrl` 默认 `https://llm.manina.ai`（就近区域）；
   `https://us.llm.manina.ai`、`https://sg.llm.manina.ai` 固定区域。
4. **先发 Status**，再发 **Act** 或 **Locate**。它们会从 `screenshotUrl` 下载一次[设置页示例截图](../n8n/sample-screen.jpg)
   存进 `screenshotBase64`；想用自己的截图，把 base64 填进 `screenshotBase64` 即可。**Report** 会带上最近一次 Act 或 Locate 返回的 id。

命令行：`npx newman run manina-api.postman_collection.json -e manina-api.postman_environment.json --env-var apiKey=hsk_live_...`

## 验证情况

通过 Postman v2.1 集合 JSON Schema 校验。用 Newman 6 运行：对一个按 API 格式应答的本地替身，7 个请求的测试全部通过、请求体格式正确；
对 `https://llm.manina.ai`，Status 返回 200，用一个编造的 key 时，带 key 的请求返回的 `401 key_invalid` 与保存的示例一致。

文档：[快速上手](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [report 与 balance](https://manina.ai/docs/api-report) ·
[错误码](https://manina.ai/docs/api-errors)
