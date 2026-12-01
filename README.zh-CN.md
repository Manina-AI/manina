# manina

[English](README.md) · 简体中文

**手机版 opencode。** 登录后说一句要做什么，Manina 就在终端里替你操作手机。不需要额外硬件：登录即可直接控制手机。

<!-- 官网、文档、演示视频链接预留，发布时补上。 -->

```sh
manina login
manina run "打开设置，进入 WLAN"
```

每一步由规划器写计划，Manina 根据当前屏幕选下一个动作，手机执行。保存的意图和定时任务跟着账号走，定时任务在后台运行，不用开浏览器。

## 支持的手机

| 手机 | 连接方式 | 硬件 |
|---|---|---|
| Android | USB 调试，通过 `adb`（platform-tools） | 无 |
| iPhone | 免硬件模式开发中；目前通过已配对的 ESP32 Agent 板子（`manina iphone pair`） | 暂时需要 ESP32 Agent 板子 |

Android 输入中文等非 ASCII 字符需要 [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard)。

## 安装

发布时提供预编译二进制和 npm 包。从源码构建（Go 1.26+）：

```sh
go build -ldflags "-X manina.ai/cli/internal/api.Version=0.1.0" -o manina ./cmd/manina
```

支持 macOS（arm64、x86_64）和 Linux（x86_64、arm64），暂无 Windows 版。`manina version` 输出版本号。

## 快速上手

```sh
manina login                      # 在浏览器打开登录页，允许这台电脑
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30
manina schedule install           # 定时任务开始在后台运行（launchd / systemd）
manina history
```

所有命令加 `--json` 输出 JSON。`MANINA_CONFIG_DIR` 改配置目录（会话、历史、锁）；`MANINA_DEBUG=DIR` 把每一步记录和发给模型的图片存到 DIR。

## 命令

| 命令 | |
|---|---|
| `login [--no-browser]`、`logout`、`whoami` | 这台电脑上登录的账号 |
| `devices [--iphone]` | adb 连接的 Android 手机；`--iphone` 同时列出 ESP32 Agent 板子 |
| `run "目标" [--steps FILE\|-] [--phone android[:SERIAL]\|iphone[:BOARD]] [--yes] [--max-steps N] [--save NAME]` | 执行一个任务；只有以 `done` 结束才返回 0 |
| `find "目标" [--tap] [--phone P]` | 当前屏幕上某个东西在哪；`--tap` 直接点它 |
| `intents [list]`、`intents add NAME "目标" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`、`intents run NAME`、`intents rm NAME` | 保存的意图，跟账号同步 |
| `schedule [list]`、`schedule install\|uninstall`、`schedule run` | 这台电脑上的定时任务 |
| `history [list]`、`history show ID\|latest`、`history export [--output FILE]` | 运行记录，只存在本机 |
| `iphone ...` | esp32agent 的全部命令（pair、screenshot、io、net 等），`upgrade` 除外 |

一次运行以 `done`、`needs`（Manina 把某一步交还给你：不确定，或手机做不到；在终端里会直接问你）、`error`、`stopped`（Ctrl-C）或 `max_steps` 结束。每台手机同时只跑一个任务，第二个会被拒绝。

## 限制

- `--max-steps` 默认 **100**：我们测试中任务需要 3 到 10 步，100 是最长任务的 10 倍。它只拦住原地打转的运行（比如模型死循环），在花掉太多之前停下并说明原因。`--max-steps 0` 取消限制。

## 登录

`manina login` 在 `127.0.0.1` 起一个一次性服务并打开登录页。你允许后，页面把会话（refresh token、公开的 web key、邮箱）提交给这个服务。CLI 把它存在配置目录的 `session.json`（权限 0600），从中换取 1 小时有效的 ID token。`manina logout` 删除它。

## 开发

发版：在 [CHANGELOG.md](CHANGELOG.md) 加 `## X.Y.Z` 一节并提交，然后在 Mac 上运行 `scripts/release.sh X.Y.Z`（macOS 蓝牙需要 cgo）。压缩包和 `SHA256SUMS` 输出到 `dist/X.Y.Z/`。

`third_party/esp32agent` 是开源的 esp32agent CLI（MIT，[esp32-iphone-agent](https://github.com/onehumanbeing/esp32-iphone-agent) 的 `cli/`），由 `scripts/sync-esp32agent.sh [REPO] [COMMIT]` 复制并改写 import 路径。不要在这里改：去上游改再同步。`UPSTREAM` 记录对应提交。
