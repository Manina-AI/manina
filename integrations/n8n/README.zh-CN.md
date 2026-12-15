# Manina AI 的 n8n 模板

[English](README.md) · 简体中文

两个 [n8n](https://n8n.io) 工作流：

- [**用真 iPhone 把视频发到 Instagram Reels 或 TikTok**](#用真-iphone-把视频发到-instagram-reels-或-tiktok)
  （[`manina-publish-video.json`](manina-publish-video.json)）：通过 [Manina CLI](https://manina.ai/docs/manina-cli)
  操作你自己的 iPhone，发布一条做好的视频；发布前等人确认。
- [**手机截图 → 下一步点哪里**](#手机截图--下一步点哪里)（[`manina-phone-use.json`](manina-phone-use.json)）：
  调两次 Manina AI 手机操作 API，不需要手机。

## 用真 iPhone 把视频发到 Instagram Reels 或 TikTok

Instagram 和 TikTok 没有给个人账号用的上传 API。这个工作流像你自己动手一样发：用你自己的手机、你自己的账号；
Manina 的模型看屏幕、决定点哪里（`manina run`、`manina find --tap`），没有一步依赖固定的 x、y 坐标。
把任何生成视频的工作流接在它前面即可。

```
When Clicking Execute Workflow → Get Work Folder → Download Sample Video → Set Post Details → Save Video to Disk
  → Route by App → Define Instagram Reels Intent | Define TikTok Intent → Build Phone Steps
  → Loop Over Steps ⇄ Run Manina Command → Check Step Result → If Step Succeeded
       └ 没做成 → Capture Phone Screen → Read Screen Picture → Hand Back to a Person
  → Collect Step Results → Route by Phase → Wait for Approval → Route by Decision
       ├ Publish / Save as Draft → Build Finish Steps → Loop Over Steps → Build Published Result | Build Draft Saved Result
       └ Cancel → Build Cancelled Result
```

手机上发生的事：

1. `manina push` 把视频放到 iPhone 上；Manina 在「文件」App 里搜到它，存进「照片」。
2. `manina run --steps` 打开 App、开始发帖；`manina find --tap` 选中最新的视频和文案输入框；`manina type` 输入文案。
3. `manina find` 确认发布按钮在屏幕上。工作流停在这里，等人确认。
4. 确认的人打开表单链接，选 **Publish**（发布）、**Save as draft**（存草稿）或 **Cancel**（取消）。选发布就点发布按钮，
   之后再看一次屏幕核对。
5. 任何一步没做成，工作流就停在 **Hand Back to a Person**，带上哪里不对和一张手机当前屏幕的截图。

### 快速上手

1. **安装 Manina CLI**（装在运行 n8n 的电脑上：`curl -fsSL https://manina.ai/install.sh | sh` 或 `npm i -g manina`），
   `manina login` 登录，`manina iphone pair` 配对 iPhone（[说明](https://manina.ai/docs/manina-cli)）。`manina doctor` 应显示 Ready。
2. **在 iPhone 上**登录 Instagram 和 TikTok，允许两个 App 访问照片，保持手机解锁。
3. **自托管启动 n8n，打开 Execute Command。** n8n 2.0 起默认不加载这个节点，要这样启动：
   `NODES_EXCLUDE="[]" n8n start`（Docker：`-e NODES_EXCLUDE="[]"`）。n8n Cloud 跑不了。
4. **导入** [`manina-publish-video.json`](manina-publish-video.json)：**Workflows → Import from File**，或
   `n8n import:workflow --input=manina-publish-video.json`。
5. **Set Post Details**：`app` 填 `instagram` 或 `tiktok`，`caption` 填文案。连了多台手机时，`phone` 填 `--phone` 的值（`iphone:NAME`）。
6. **Execute workflow。** 停在 **Wait for Approval** 时，打开这个节点输出里的表单链接，看一眼手机，再选。

要发你自己的视频，把 **Download Sample Video** 换成生成视频的工作流：任何输出二进制字段 `data` 的节点都行。在
**Set Post Details** 里把 `caption`（和 `app`）映射到它的数据。

### 步骤怎么写（intent）

一个 App 需要的所有东西都是数据，放在它的 **Define ... Intent** 节点里；其他节点不认识任何 App。一个 intent 有三个
列表：`prepare`（做到发布按钮前）、`publish`、`draft`。每一步是下面之一：

| `do` | Manina CLI 命令 | 什么时候算做成 |
|---|---|---|
| `run` | `manina run "GOAL" --steps -`，`steps` 每行一步 | run 以 done 结束，或 `check` 在屏幕上 |
| `tap` | `manina find "WHAT" --tap` | `what` 在屏幕上（并点了） |
| `see` | `manina find "WHAT"` | `what` 在屏幕上 |
| `type` | `manina type -- "TEXT"`（`{{caption}}` 是文案） | 文字输入了 |

`tap` 和 `see` 没找到时会再找，最多 3 次、间隔 1.5 秒（弹出中的面板）。可选字段：

- `"optional": true`：目标不在时也继续（某些 App 只第一次弹的说明页）。
- `"check": "WHAT"`：点完后 `WHAT` 必须在屏幕上（点开的那一页）；不在就再点一次。
- `"once": true`：绝不重点。凡是下一页有发布按钮的那一下都要加，免得重点时点到发布按钮。
- `"then": "WHAT"`：紧接着再点一下，用于只显示一会儿的控件（视频播放器的按钮）。

intent 要从已知的界面开始（App 会回到上次离开的地方），每一下点击都用 `check` 写明它打开的那一页，这样走错页面会停在那里，
不会继续乱点。要加一个 App，加一个 **Define ... Intent** 节点，再在 **Route by App** 里加一条规则，不用改代码。

`what` 像给人描述控件那样写，用小写（"the reel tab at the bottom"，不要写 "the REEL tab"）：在我们的测试手机上，
大写的词找不到，小写的能找到。

### 限制

- 自托管 n8n，跑在 Mac、Linux，或带 POSIX shell 的 Windows（Git Bash、WSL）上：命令都是 shell 命令。Manina 的服务可以在另一台电脑上：
  给 n8n 设置 `MANINA_URL` 和 `MANINA_TOKEN`（[远程访问](https://manina.ai/docs/manina-cli)）。
- 视频经手机浏览器和「文件」传过去，所以手机和运行 Manina 的电脑要在同一个 Wi-Fi 下。
- 一台手机同一时间只发一条。App 的界面会变：某一步对不上了，就改 intent 里这一步的描述。

### 验证情况

在我们的测试 iPhone 15 上，Mac 上的 n8n 2.50 通过一台 Windows PC 上的 Manina 服务操作手机：Instagram Reels 和 TikTok 都从 App 走到发布按钮前，等人审批后存成草稿，没有发出去。教程视频：[youtu.be/Flj8l4-J1ow](https://youtu.be/Flj8l4-J1ow)。_ZH

## 手机截图 → 下一步点哪里

把一张手机截图发给 [Manina AI](https://manina.ai) 手机操作 API，按返回结果分支：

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

### 快速上手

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

### 费用

`/v1/act` 和 `/v1/locate` 每次成功应答（HTTP 200）$0.0003；这个工作流跑一次各调一次。`/v1/status`、`/v1/balance`、
`/v1/report` 和所有错误都免费。两个 Manina 节点失败后重试 3 次、间隔 1 秒，可覆盖 `503 busy`。

### 验证情况

用 `n8n import:workflow` 导入 n8n 3.5.6，用 `n8n execute` 运行：对一个按 API 格式应答的本地替身，每个末端节点都走到过一次
（TAP、TYPE、OPEN、DONE、滑动、把握不够、控件不在屏幕上）；对 `https://llm.manina.ai`，**Check Gateway Status** 正常返回，两个 Manina
节点都带上了 Header 凭据和截图。

文档：[快速上手](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [错误码](https://manina.ai/docs/api-errors)
