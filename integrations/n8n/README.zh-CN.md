# n8n 模板：手机截图 → 下一步点哪里

[English](README.md) · 简体中文

一个 [n8n](https://n8n.io) 工作流：把一张手机截图发给 [Manina AI](https://manina.ai) 手机操作 API，按返回结果分支：

- **`POST /v1/act`**：为一个目标给出下一步操作（`TAP`、`TYPE`、`OPEN`、`DONE`、滑动等）和要点的像素位置。只有把握够时才继续
  （`op_prob >= 0.75`；有目标框时 `present_prob >= 0.5`；`step` 不是 `other`），否则交回给人处理。
- **`POST /v1/locate`**：描述的某个控件在不在当前屏幕上（`on_screen`），在哪里。

```
When Clicking Execute Workflow → Set Goal and Screenshot URL → Check Gateway Status
  → Download Screenshot → Convert Screenshot to Base64
  ├─ Ask Manina for Next Action → If Answer Is Confident
  │    ├ yes → Route by Operation → Build Tap Step | Build Type Text Step | Build Open App Step
  │    │                            | Build Goal Done Result | Build Other Operation Step
  │    └ no  → Hand Back to a Person
  └─ Ask Manina to Locate Target → If Target Is on Screen → Build Tap Target Step | Build Not on Screen Result
```

## 快速上手

1. **拿到 key。** 在 [manina.ai/login](https://manina.ai/login) 注册（新账户送 $0.10 额度），在
   [manina.ai/account/api-keys](https://manina.ai/account/api-keys) 创建 key。
2. **导入工作流。** n8n 里 **Workflows → Import from File**（或直接粘贴）→
   [`manina-phone-use.json`](manina-phone-use.json)。自托管也可用命令行：`n8n import:workflow --input=manina-phone-use.json`。
3. **添加凭据。** **Credentials → New → Header Auth**：Name 填 `Authorization`，Value 填 `Bearer hsk_live_...`。
   在 **Ask Manina for Next Action** 和 **Ask Manina to Locate Target** 两个节点里选中它。
4. **运行。** 点 **Execute workflow**。默认截图是[一张设置页示例](sample-screen.jpg)：act 分支应走到 **Build Tap Step**（Wi-Fi），
   locate 分支应走到 **Build Tap Target Step**（蓝牙）。

在 **Set Goal and Screenshot URL** 节点里改成你自己的 `goal`、`target` 和 `screenshotUrl`；也可以把 **Download Screenshot** 换成任何输出二进制字段
`data` 的节点（Read/Write Files from Disk、表单上传、聊天应用里的图片）。要在手机上执行，在末端节点后面接一个节点，例如
**Execute Command** 运行 `adb shell input tap X Y`，或用 [Manina CLI](https://manina.ai/docs/manina-cli)：
`manina screen /tmp/phone.jpg` 截图，`manina tap X Y` 点击。

## 费用

`/v1/act` 和 `/v1/locate` 每次成功应答（HTTP 200）$0.0003；这个工作流跑一次各调一次。`/v1/status`、`/v1/balance`、
`/v1/report` 和所有错误都免费。两个 Manina 节点失败后重试 3 次、间隔 1 秒，可覆盖 `503 busy`。

## 验证情况

用 `n8n import:workflow` 导入 n8n 3.5.6，用 `n8n execute` 运行：对一个按 API 格式应答的本地替身，每个末端节点都走到过一次
（TAP、TYPE、OPEN、DONE、滑动、把握不够、控件不在屏幕上）；对 `https://llm.manina.ai`，**Check Gateway Status** 正常返回，两个 Manina
节点都带上了 Header 凭据和截图。

文档：[快速上手](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [错误码](https://manina.ai/docs/api-errors)
