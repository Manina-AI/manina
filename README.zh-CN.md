# manina

[English](README.md) · 简体中文

私有仓库。Manina AI 命令行：用 manina.ai 账号登录，让 Manina 在你的手机上执行任务（Android 走 adb，iPhone 走 ESP32
Agent 板子），意图和定时与 [manina.ai/app](https://manina.ai/app) 共用，定时任务在后台运行，不用开着浏览器。

执行循环和网页 Playground 的「Run a task」一样：规划器（`/api/playground/plan`）写步骤，Manina
（`/api/playground/act`）看屏幕选每一步动作，手机执行。调用按账号计费，和网页版相同。

## 编译

```sh
go build -ldflags "-X manina.ai/cli/internal/api.Version=0.1.0" -o manina ./cmd/manina
```

发布二进制：先在 [CHANGELOG.md](CHANGELOG.md) 加 `## X.Y.Z` 一节并提交，再在 Mac 上跑 `scripts/release.sh X.Y.Z`。
它把 macOS（arm64、x86_64）和 Linux（x86_64、arm64）的 tar 包和 `SHA256SUMS` 打到 `dist/X.Y.Z/`（macOS 的蓝牙需要
cgo，所以不在 CI 里跑）。暂时没有 Windows 版。`manina version` 显示版本号。

Android 需要 `adb`（platform-tools），手机打开 USB 调试。Android 上输入中文等非 ASCII 文字需要装
[ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard)。iPhone 需要已配对的 ESP32 Agent 板子（`manina iphone pair`）。

## 快速上手

```sh
manina login                      # 打开 manina.ai/cli/login，点允许
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30
manina schedule install           # 定时任务从此在后台运行（launchd / systemd）
manina history
```

`login --env sandbox` 用预览站和 Sandbox Worker。任何命令加 `--json` 输出 JSON。`MANINA_CONFIG_DIR` 改配置目录（登录、
历史、锁）；`MANINA_DEBUG=目录` 打印每步的 history，并把发给模型的图存进该目录。

## 命令

| 命令 | |
|---|---|
| `login [--env live\|sandbox] [--no-browser]`、`logout`、`whoami` | 这台电脑上的账号、余额和赠送额度 |
| `devices [--iphone]` | adb 连着的 Android 手机；`--iphone` 同时列出 ESP32 Agent 板子 |
| `run "目标" [--steps 文件\|-] [--phone android[:序列号]\|iphone[:板子]] [--yes] [--max-steps N] [--save 名称]` | 执行一个任务；只有结果是 `done` 才返回 0 |
| `find "要找的" [--tap] [--phone P]` | 当前屏幕上某个东西的位置（一次 Locate 调用，和 Playground 的 Find 一样计费）；`--tap` 直接点它 |
| `intents [list]`、`intents add 名称 "目标" [--steps 文件] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`、`intents run 名称`、`intents rm 名称` | 保存的意图，和 /app 里是同一份 |
| `schedule [list]`、`schedule install\|uninstall`、`schedule run` | 这台电脑上的定时任务 |
| `history [list]`、`history show ID\|latest`、`history export [--output 文件]` | 运行记录，只存在这台电脑上 |
| `iphone ...` | esp32agent 的全部命令（pair、screenshot、io、net 等），`upgrade` 除外 |

一次运行的结果是 `done`、`needs`（Manina 把一步交还给人：没把握，或手机做不到；在终端里会改为直接问你）、`error`、
`stopped`（Ctrl-C）或 `max_steps`。同一台手机同时只能有一个运行，第二个会被拒绝。

iPhone 细节：Home 是从底部横条上滑；点按带 aim（daemon 找到指针后校正再点）；打开 App 时在 Spotlight 里搜 iOS 显示的
英文名（设置 → Settings），只有 Locate 在结果里找到这个 App 才点，否则按 Esc 交还给人（盲按回车会打开网页搜索）；
板子命令失败会重试一次；镜像卡住会直接报出来。

## 上限

- `--max-steps` 默认 **100**：实测任务 3 到 10 步，100 是最长任务的 10 倍。只用来在任务原地打转（比如模型循环）时
  及早停下、少花钱，并会说明原因。`--max-steps 0` 取消。

## 代码复用

`third_party/esp32agent` 是开源 esp32agent CLI（MIT，onehumanbeing/esp32-iphone-agent 的 `cli/`），由
`scripts/sync-esp32agent.sh [仓库] [commit]` 拷贝并改写 import 路径。不要在这里改：改上游再同步，`UPSTREAM` 记录了
commit。`manina iphone` 就是原样的那个 CLI，`manina run --phone iphone` 通过它的 daemon 驱动板子（配对和校准与
`esp32agent` 共用）。

`internal/act` 和 `internal/run` 移植自 Playground 的 `site/src/lib/locate/act.ts`、`adb-apps.ts` 和
`site/src/scripts/playground-task.ts`（manina 主仓库），两边要保持一致。

## 登录

`manina login` 在 `127.0.0.1` 上起一个一次性服务，打开 `/cli/login?port=&state=`。你点允许后，页面把 Firebase 登录态
（refresh token、公开的 web key、邮箱）以表单 POST 给这个服务。CLI 存进配置目录的 `session.json`（权限 0600），用它
换 1 小时有效的 ID token，直接调 API Worker（`api.manina.ai`），和网站代理的做法一样。`manina logout` 删除它。
