# Hermes Agent 的 Manina 插件

[English](README.md) · 简体中文

一个 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 插件，让 Agent 通过 [manina](https://github.com/Manina-AI/manina) 命令行使用一部真实的 iPhone 或 Android 手机。不需要额外硬件：iPhone 通过 AirPlay 把屏幕镜像到你的 Mac 或 Windows 电脑，并通过蓝牙接收点击；Android 手机通过 adb 连接。它是一个可移植的 Agent Plugins v1 包，提供：

- `manina` MCP 服务器（`npx -y manina mcp`）：把任务交给 Manina 自己的手机模型的 `run` / `runs` / `stop`，用文字描述点一个东西的 `find_tap`，以及 `screen`、`type`、`swipe`、`back`、`home`、`wait`、`find`、`tap`（按 x, y 点，备用）、`press`、`drag`、`push`（把这台电脑上的文件放到手机上）和 `devices`。工具在 Hermes 里显示为 `mcp__manina__<tool>`；`screen` 返回屏幕上的文字，加 `picture: true` 才返回截图。每个工具都对应同名的 `manina` 命令（[docs/mcp.md](../../docs/mcp.md)）。
- `manina:phone` 技能：看屏幕、操作、再看的循环，以及什么时候必须停下来问你。内容和 [`skills/phone`](../../skills/phone) 相同。

## 快速上手

1. **在连接手机的电脑上安装命令行：**

   ```sh
   npm i -g manina          # 或者：curl -fsSL https://manina.ai/install.sh | sh
   ```

2. **连接手机。** iPhone：`manina iphone pair`（Mac 或 Windows 电脑，和手机在同一个 Wi-Fi）。Android：打开 USB 调试并插上电脑。然后运行 `manina doctor`，它会告诉你还缺什么，以及每一项下一步怎么做。
3. **登录：** `manina login`（符合条件的新账号可获 $0.10 注册额度）。`find`（技能里点击的方式）和 `run`（由 Manina 的模型完成整个目标）使用你的 Manina 账户，按次或按步计费。其他工具不需要账户。
4. **安装插件**，然后开一个新的 Hermes 会话：

   ```sh
   hermes plugins install Manina-AI/manina/integrations/hermes --enable
   ```

5. **在 Hermes 里试一个小任务：**

   > 用 manina 工具操作我的手机。先看一下屏幕，然后打开设置，告诉我手机连的是哪个 Wi-Fi。最后回到主屏幕。

确认已加载：`hermes plugins list` 显示 `manina` 已启用，会话开始时列出 `manina` 的 MCP 工具。连着多部手机时，工具可以传 `phone`（`iphone:名字`、`android:序列号`；见 `manina devices`）。

## 它运行、发送和下载什么

- `npx -y manina@<版本>` 安装 npm 包 `manina`，它是一个启动器。第一次启动时，它从同一版本的 [GitHub Release](https://github.com/Manina-AI/manina/releases) 下载适合这台电脑的程序，并用 npm 包里自带的 `SHA256SUMS` 校验。这个文件由发版流程根据它上传的压缩包生成，然后才发布 npm 包；之后 Release 里的文件即使被替换，也对不上校验和，启动器会拒绝安装。npm 包带 npm provenance，压缩包带构建溯源证明：`gh attestation verify manina-darwin-arm64.tar.gz -R Manina-AI/manina`。
- 直接操作的工具（`screen`、`tap`、`type`、`swipe` 等）从你的电脑直接控制手机，经过一个只监听 `127.0.0.1` 的本地服务（令牌存在配置目录，权限 0600），不会发给 Manina 的模型。`screen` 的截图（`picture: true`）会发给 Hermes 使用的模型。
- `find` 会把屏幕截图和描述目标的文字发给 Manina 的服务（Manina-4B-Lite），由它找出目标位置；技能把 `find --tap` 作为点击的方式。`run` 会把目标和屏幕截图发给 Manina 的服务，由它规划并选择操作。两者都需要 `manina login`，从你的 Manina 账户计费（[价格](https://manina.ai/docs/models)）。
- `push` 读取 Agent 指定的这台电脑上的文件并放到手机上：Android 通过 adb；iPhone 由这台电脑在本地 Wi-Fi 上用一个猜不到的地址提供一次下载，由手机浏览器保存。
- 插件启动服务时关闭了使用统计和每日新版本检查（`mcp.json` 里的 `MANINA_TELEMETRY=0`、`MANINA_NO_UPDATE_CHECK=1`）。这样启动的服务不发送统计，在它重启之前，你自己在终端输入的命令也一样。不会自动更新：版本就是 `mcp.json` 里固定的那个。你自己运行命令行时会发送什么：[docs/data.md](../../docs/data.md)。
- `find` 和 `run` 使用你通过 `manina login` 登录的 Manina 账户；命令行把这个会话存在它自己配置目录的 `auth.json`（权限 0600）里。插件不读取任何其他凭据。

## 安全

这些工具操作的是一部真实的手机，Hermes 默认不会每一步都问你。`phone` 技能要求 Agent 在发送、发布、付款、购买、删除或退出登录之前停下来问你（除非这正是你要它做的事），并且绝不越过锁屏密码、密码、面容 ID、发给你的验证码或人机验证。在给 Agent 开放式任务之前，请先看一遍这个[技能](skills/phone/SKILL.md)。

想每一步都由你批准，可以在 `config.yaml` 里覆盖这个服务器（同名条目会替换插件里的）：

```yaml
mcp_servers:
  manina:
    command: npx
    args: [-y, manina@0.2.50, mcp]
    env: { MANINA_TELEMETRY: "0", MANINA_NO_UPDATE_CHECK: "1" }
    timeout: 1800
    trust: untrusted   # 每次调用工具前 Hermes 都会问你
```

只读工具（`devices`、`screen`、`wait`、`runs`）都标了 `readOnlyHint`。会碰到 App 里控件的工具（`tap`、`press`、`drag`、`type`、`swipe`、`back`、`push`、`find`、`find_tap`、`run`）和 `stop`
标了 `destructiveHint`：它们碰到的东西可能会发送、购买或删除。

## 开发

`skills/phone/` 的正文和 `references/` 与仓库根目录的 [`skills/phone/`](../../skills/phone) 相同（插件无法引用自己目录以外的文件），只有 frontmatter 不同，因为 Agent Skills 的 metadata 只能是扁平的字符串。改了其中任何一个，都要运行 `./check-skill-sync.sh`。`mcp.json` 和上面示例里的 `manina@` 版本跟随发版版本（`apps/cli/test/mcp-registry.test.ts` 会检查），和其他清单文件一起升。

```sh
hermes plugins validate integrations/hermes
```

## 许可

[BUSL-1.1](../../LICENSE)。支持：[issues](https://github.com/Manina-AI/manina/issues) · support@manina.ai。
