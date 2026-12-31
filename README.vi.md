<p align="center"><img src="assets/logo.png" width="96" alt="Manina"></p>

<div align="center">

<h1>manina</h1>

**AI điều khiển điện thoại thật — mở ra là dùng.**

Điều khiển một điện thoại thật hoặc nhiều điện thoại bằng mô hình điều khiển điện thoại của chính Manina — đăng nhập và tự dùng, hoặc giao cho các coding agent và agent cá nhân (`manina skill install`).

**[API lưu trữ sẵn & bảng giá → manina.ai/llm](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-vi-top-api)**: gửi một ảnh chụp màn hình điện thoại và một câu mô tả, nhận vị trí cần chạm trong 100~300 ms. $0.30 cho mỗi 1.000 lượt gọi, $0.10 tín dụng đăng ký nếu đủ điều kiện. [Thử trên trình duyệt](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-vi-intro).

<p>
  <a href="https://github.com/Manina-AI/manina/stargazers"><img src="https://img.shields.io/github/stars/Manina-AI/manina?style=flat-square&color=111111&logo=github" alt="GitHub stars"></a>
  <a href="https://manina.ai/llm?utm_source=github&amp;utm_medium=readme&amp;utm_content=manina-vi-badge"><img src="https://img.shields.io/badge/Th%E1%BB%AD%20tr%C3%AAn%20tr%C3%ACnh%20duy%E1%BB%87t-manina.ai%2Fllm-111111?style=flat-square" alt="Thử Manina-4B trên trình duyệt"></a>
  <a href="https://www.npmjs.com/package/manina"><img src="https://img.shields.io/npm/v/manina?style=flat-square&color=111111&logo=npm" alt="npm"></a>
  <a href="https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme_badge&utm_campaign=manina-cli"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20HF-Manina--4B--HD--2.0-111111?style=flat-square" alt="Hugging Face model: Manina-4B-HD-2.0"></a>
  <a href="https://arxiv.org/abs/2612.00985"><img src="https://img.shields.io/badge/arXiv-2612.00985-111111?style=flat-square" alt="arXiv: 2612.00985"></a>
  <a href="https://paperswithcode.co/api/v1/papers/2612.00985/leaderboard-badge-link?eval=51835"><img src="https://img.shields.io/badge/ScreenSpot--v2%20mobile%20%C2%B7%20HD--1.0-96.81%25-111111?style=flat-square" alt="ScreenSpot-v2 mobile, Manina-4B-HD-1.0: 96.81%"></a>
  <img src="https://img.shields.io/badge/iPhone-AirPlay-111111?style=flat-square&logo=apple" alt="iPhone over AirPlay">
  <img src="https://img.shields.io/badge/Android-adb-111111?style=flat-square&logo=android" alt="Android over adb">
</p>

[manina.ai](https://manina.ai) · [English](README.md) · [简体中文](README.zh-CN.md) · Tiếng Việt

</div>

<p align="center">
  <img src="assets/promo-demo.gif" width="100%" alt="Các lượt chạy thật trên iPhone 15 với Manina-4B-Lite: so sánh giá gói 4 chiếc AirTag ở Amazon, Walmart, Target và Best Buy, chọn Walmart vì giao vào ngày hôm sau, và thêm vào giỏ hàng">
</p>
<p align="center"><sub>Các lượt chạy thật trên iPhone 15 do Manina-4B-Lite điều khiển (đã tăng tốc): so sánh giá ở bốn cửa hàng và thêm lựa chọn giao nhanh nhất vào giỏ hàng.</sub></p>

## Bắt đầu nhanh: định vị một phần tử trong 5 dòng

Lấy một khóa API tại [manina.ai/llm](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-vi-quickstart), rồi gửi một ảnh chụp màn hình và một mục tiêu mô tả bằng ngôn ngữ tự nhiên tới `POST /v1/locate`:

```python
import base64, requests
img = base64.b64encode(open("screenshot.png", "rb").read()).decode()
r = requests.post("https://llm.manina.ai/v1/locate", json={"image": img, "text": "nút Đăng nhập màu xanh"},
                  headers={"Authorization": "Bearer hsk_live_..."}).json()
print(r["point"] if r["on_screen"] else "không có trên màn hình")  # {'x': 1203, 'y': 330}
```

`point` là điểm chạm tính theo pixel của ảnh chụp màn hình bạn đã gửi; đừng chạm khi `on_screen` là `false`. $0.0003 cho mỗi lượt gọi được trả lời, lỗi miễn phí, $0.10 tín dụng đăng ký. Tham chiếu đầy đủ: [Locate API](https://manina.ai/docs/api-locate).

## Vì sao dùng Manina

Manina nhìn vào video trực tiếp của màn hình điện thoại, không phải ảnh chụp màn hình, và hành động bằng một mô hình được huấn luyện cho điện thoại.

| | **Manina** | Agent điện thoại dựa trên ảnh chụp màn hình<br><sub>adb screencap, WebDriverAgent / XCUITest</sub> |
|---|---|---|
| **Màn hình Android** | **Luồng video H.264** (máy chủ của [scrcpy](https://github.com/Genymobile/scrcpy)): **khoảng 40 ms mỗi khung hình** | `adb screencap`: 400 đến 1400 ms mỗi ảnh chụp màn hình |
| **Chạm trên Android** | **Màn hình cảm ứng riêng** (UHID): chạm tới như ngón tay thật, không có sự kiện tiêm vào | Sự kiện `input tap` được tiêm vào |
| **Màn hình iPhone** | **Phản chiếu AirPlay trực tiếp** tới Mac hoặc PC Windows của bạn | Ảnh chụp màn hình từ trình hỗ trợ gỡ lỗi đã ký (WebDriverAgent) |
| **Chuẩn bị iPhone** | **Ghép nối một lần** qua Bluetooth, phản chiếu từ Trung tâm điều khiển | Xcode, Chế độ nhà phát triển, một ứng dụng hỗ trợ đã ký |
| **Mô hình** | **Mô hình điện thoại của chính Manina**, được huấn luyện để định vị và hành động trên màn hình điện thoại | Mô hình thị giác đa năng |
| **Coding agent** | `manina skill install` cho Claude Code và Codex, hoặc máy chủ MCP `manina mcp` | Tuỳ trường hợp |

<sub>Thời gian khung hình Android: cùng một tác vụ chạy bốn lần trên Redmi Note 11, luân phiên ABBA ([cách đo](docs/phones.md)).</sub>

## Mô hình

| Mô hình | Là gì | Liên kết |
|---|---|---|
| **Manina&#8209;4B&#8209;Lite&#8209;1.0** | Mô hình chạy các tác vụ của bạn: Locate & Act cho các bước trực tiếp trên điện thoại, phục vụ qua tài khoản Manina của bạn. | [Bảng giá](https://manina.ai/docs/models?ref=github-manina) · [Playground](https://manina.ai/llm?ref=github-manina) |
| **Manina&#8209;4B&#8209;HD&#8209;2.0** | Mô hình grounding 4B công khai trọng số dựa trên Qwen3.5-4B, cho màn hình điện thoại, web và máy tính 4K. Chạy được trong `transformers`, vLLM, llama.cpp, Ollama và LM Studio. Với AutoZoom (hai lượt): **95.21%** trên ScreenSpot-v2 mobile, **76.60%** trên OSWorld-G-Refined, **70.46%** trên ScreenSpot-Pro. GGUF chính thức Q4_K_M (2,7 GB): 94.34% trên toàn bộ 1.272 mục ScreenSpot-v2. | [🤗&nbsp;Trọng số](https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;GGUF](https://huggingface.co/manina-ai/Manina-4B-HD-2.0-GGUF?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-2.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) |
| **Manina&#8209;4B&#8209;HD&#8209;1.0** | Mô hình grounding 4B công khai trọng số, một lượt suy luận với ngân sách thị giác 1.280 token: **96.81%** trên ScreenSpot-v2 mobile (số liệu trong báo cáo arXiv). | [🤗&nbsp;Trọng số](https://huggingface.co/manina-ai/Manina-4B-HD-1.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-1.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [📄&nbsp;arXiv](https://arxiv.org/abs/2612.00985) |

## Cài đặt

Trên macOS (13 Ventura trở lên) hoặc Linux:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

Hoặc bằng [Homebrew](https://brew.sh), trên macOS hoặc Linux (`brew upgrade manina` sẽ cập nhật):

```sh
brew install Manina-AI/tap/manina
```

Trên Windows 10 hoặc 11 (x64), trong PowerShell:

```powershell
irm https://manina.ai/install.ps1 | iex
```

Sau đó Windows sẽ hỏi quyền quản trị viên một lần, để cho màn hình iPhone đi qua tường lửa.

Hoặc từ npm, trên mọi hệ thống có Node.js 18 trở lên: `npm i -g manina`. Về sau `manina update` sẽ cập nhật lên bản phát hành mới nhất.

## Bắt đầu

```sh
manina
```

Lần đầu tiên, nó dẫn bạn qua ba bước trong một danh sách, và mỗi bước tự nhường chỗ cho bước tiếp theo: phím Enter mở trang đăng nhập, rồi hướng dẫn điện thoại cho biết việc tiếp theo, rồi bạn gõ mục tiêu.

```
Welcome to Manina   step 2 of 3

    ✓ 1  Sign in               you@example.com
    ⠋ 2  Connect your iPhone   advances automatically
         ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
         ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
         No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself, no pairing. Or try the Phone-Use LLM on a screenshot at https://manina.ai/llm/screenshot-to-coordinates
    · 3  Give it a goal        in a sentence: “Open Settings and go to Wi-Fi”
```

Các tác vụ chạy trên mô hình của chính Manina, tính phí vào tài khoản Manina của bạn ([bảng giá](https://manina.ai/docs/models)). Một tài khoản mới được $0.50 tín dụng đăng ký, dùng trước mọi thứ khác, để bạn thử Manina trước khi trả tiền.
`manina login` đăng nhập ngoài giao diện, và `manina auth` cho biết những gì đang kết nối.

Chưa có điện thoại trong tay? Trên máy Mac có Xcode, hãy khởi động một Trình mô phỏng iOS (trong Xcode, hoặc `open -a Simulator`): Manina tự dùng nó, không cần ghép đôi ([Trình mô phỏng iOS](#trình-mô-phỏng-ios)). Trên máy tính nào cũng được, hãy thử the Phone-Use LLM với ảnh chụp màn hình của bạn tại [manina.ai/llm/screenshot-to-coordinates](https://manina.ai/llm/screenshot-to-coordinates?utm_source=github&utm_medium=readme&utm_content=manina-vi-no-phone).

## Kết nối điện thoại

### iPhone

Hướng dẫn cài đặt từng bước cho iPhone và Android: [manina.ai/docs/manina-cli#set-up-your-phone](https://manina.ai/docs/manina-cli#set-up-your-phone).

Một iPhone cần một máy Mac, hoặc một PC Windows có Bluetooth (hầu hết laptop đều có; không cần thêm gì, và điện thoại không cần Chế độ nhà phát triển). Trong `manina` trên máy tính, sau khi bạn đã đăng nhập và chưa có điện thoại nào sẵn sàng, hướng dẫn sẽ hiện bước hiện tại.
Dùng `/connect` để xem lại, hoặc `manina iphone pair` để xem danh sách đầy đủ.

```
Connect your iPhone
    ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
    ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
```

Lần đầu tiên, hãy làm theo thứ tự này trên iPhone: bật Zoom, bắt đầu Phản chiếu màn hình, cuối cùng mới ghép nối trong **Settings → Bluetooth**. Bluetooth đứng cuối vì Manina kiểm tra thao tác chạm ngay khi kết nối, và iPhone không bật Zoom hoặc AssistiveTouch có thể bị từ chối.
Để dùng thao tác chạm, hãy bật **Settings → Accessibility → Zoom** (Cài đặt → Trợ năng → Thu phóng), để độ phóng ở **1.0×** và ẩn Bộ điều khiển thu phóng (Zoom Controller). Manina gửi các thao tác của mô hình dưới dạng chạm mà không cần nút AssistiveTouch.
Hãy kiểm tra độ phóng trên chính điện thoại. Màn hình phản chiếu có thể trông bình thường trong khi điện thoại đang phóng to.
Manina có thể thu nhỏ lại khi thấy menu Zoom tiếng Anh có mục **Zoom Out** lúc kết nối.
Nếu không, hãy chọn Zoom Out trên điện thoại nếu đang bị phóng to. Manina không bao giờ tự bật Zoom giúp bạn.
Nếu lần chạm đầu tiên không có tác dụng thấy được sau một giây, Manina sẽ ghi nhớ phương án dự phòng dùng con trỏ cho iPhone này.
Nó thử lại một lần chạm thông thường bằng con trỏ nếu trang vẫn đứng yên tại chỗ.
Hãy bật **Accessibility → Touch → AssistiveTouch** (Trợ năng → Cảm ứng → AssistiveTouch) cho con trỏ. Nếu `manina doctor` báo ghép nối cũ, hãy quên máy tính trong cài đặt Bluetooth và ghép nối lại để bật cảm ứng.
Nếu Bluetooth đang tắt hoặc chưa được cấp quyền trên Mac, Cài đặt hệ thống sẽ mở đúng mục đó. Trong mục Bluetooth, iPhone liệt kê máy tính theo tên riêng của nó (tên của Mac hoặc PC, không phải "Manina"), và các bước hướng dẫn nói rõ phải chạm vào tên nào và chọn bộ thu nào trong Phản chiếu màn hình. PC Windows cũng hỏi: hãy chấp nhận mã trên PC. Điện thoại và máy tính ở cùng một mạng Wi-Fi.
Ghép nối chỉ cần một lần; sau đó, Manina có thể dùng điện thoại bất cứ khi nào nó đang phản chiếu, và dòng chữ dưới khung sẽ hiện `iPhone ready`, hoặc cho biết còn thiếu gì và bước tiếp theo là gì. Sau khi đã ghép nối, iPhone tự kết nối lại qua Bluetooth: những ngày sau chỉ cần bắt đầu Phản chiếu màn hình, và đừng đụng vào Settings → Bluetooth (máy tính có thể vẫn nằm ở đó trong mục Other Devices; chạm vào chỉ hiện "Pairing took too long", còn ghép nối vẫn hoạt động). Bộ thu của Manina ("Manina NAME") chỉ xuất hiện trong Phản chiếu màn hình khi `manina iphone pair` đã chạy (trước lần ghép nối đầu tiên) hoặc khi máy chủ của Manina đang chạy; tên riêng của Mac ở đó là bộ thu của macOS, không phải của Manina.
Hoạt động với iPhone không có nút Home (iPhone X trở lên). Để thêm một iPhone khác, chạy `manina iphone pair TÊN`, rồi dùng `--phone iphone:TÊN` ([xem thêm](docs/cli.md#pairing-an-iphone)).

### Android

Từ Mac hoặc PC Windows (màn hình truyền về dạng luồng video), hoặc từ Linux (ảnh chụp màn hình; chưa thử).
Chưa có adb? `manina android setup` sẽ tải [platform-tools](https://developer.android.com/tools/adb) của Google cho Manina. Bật Gỡ lỗi USB, cắm điện thoại vào và chạm **Allow** (Cho phép) trên hộp thoại hiện ra (`manina doctor` sẽ cho biết còn thiếu gì). Hoặc qua Wi-Fi (Android 11 trở lên), bằng mã từ **Gỡ lỗi không dây**:

```sh
manina android pair HOST:PORT CODE
manina android connect HOST:PORT
```

### Trình mô phỏng iOS

Trên Mac có Xcode, một trình mô phỏng đã khởi động cũng là một điện thoại: thêm `--phone simulator` vào lệnh. Khi nó là điện thoại duy nhất ở đây, một lệnh hoặc một lượt chạy không có `--phone` sẽ dùng nó. Xcode trong /Applications vẫn được dùng ngay cả khi `xcode-select` trỏ tới Command Line Tools.

`manina push FILE` đưa một tệp từ máy tính này lên điện thoại: trên Android vào thư mục Download, trên iPhone vào ứng dụng Tệp qua trình duyệt mặc định của nó (Safari: mục Tải về; Chrome: Trên iPhone của tôi → Chrome) (điện thoại và máy tính cùng một mạng Wi-Fi). Trên trình mô phỏng, ảnh hoặc video được đưa vào Ảnh (Photos); với tệp khác, hãy kéo tệp vào cửa sổ của nó.

`manina devices` liệt kê các điện thoại máy tính này kết nối được, và `manina doctor` cho biết điều gì đang cản trở, kèm bước tiếp theo cho từng mục.

## Tác vụ đầu tiên

Trong `manina`, hãy gõ việc cần làm trong một câu, và xem kế hoạch cùng từng bước hiện ra. Khi nó đang chạy, gõ để thay đổi; nhấn Esc hai lần để dừng; `/help` liệt kê phần còn lại. Hoặc trong một dòng:

```sh
manina run "Mở Cài đặt và vào Wi-Fi"
```

`manina web` hiển thị điều tương tự trong trình duyệt, với màn hình điện thoại bên cạnh tác vụ.

## Dùng từ coding agent

```sh
manina skill install      # cho Claude Code và Codex; chỉ một ứng dụng thì dùng `manina skill install claude`
```

Rồi mở một phiên Claude Code hoặc Codex mới và hỏi: "Mở Cài đặt trên iPhone của tôi và cho tôi biết phiên bản iOS."

Codex chạy lệnh trong sandbox không có mạng, còn `manina` cần nói chuyện với máy chủ cục bộ của nó: thêm
`network_access = true` dưới `[sandbox_workspace_write]` trong `~/.codex/config.toml`, hoặc dùng máy chủ MCP bên dưới.

Một agent khác đọc được skill (Cursor, Gemini CLI, OpenClaw và các ứng dụng khác) sẽ nhận cùng skill đó bằng `npx skills add Manina-AI/manina`.

Sau một tác vụ từ hai bước trở lên, skill hiển thị một ảnh xem lại các bước đặt cạnh nhau, tạo bằng `manina storyboard`
(ảnh chụp màn hình của từng bước, có đánh dấu chỗ chạm hoặc kéo; nhãn tiếng Anh hoặc tiếng Trung). Nói “no storyboard”
để bỏ qua. Với bánh xe chọn (picker) hoặc danh sách cuộn bên trong trang, nó kéo bằng `manina drag … --scroll`.

<details>
<summary>Hoặc thêm dưới dạng plugin Claude Code</summary>

Gõ dòng này trong Claude Code, không phải trong shell của bạn, sau khi đã cài Manina ở trên. Plugin sẽ cập nhật theo kho mã này.

```text
/plugin marketplace add Manina-AI/manina
/plugin install manina@manina-ai
```

Trên Claude Code 2.1.275 trở lên, một dòng làm cả hai: `/plugin install manina --marketplace Manina-AI/manina` ([xem thêm](docs/claude-plugin.md), tiếng Anh).

</details>

<details>
<summary>Hoặc thêm dưới dạng máy chủ MCP (Claude Code, Codex, Cursor và các ứng dụng khác)</summary>

`manina mcp` cung cấp cùng các lệnh dưới dạng công cụ MCP, mô hình của Manina đi đầu: `run` một tác vụ, `find_tap` một thứ được mô tả bằng lời, đọc `screen` dưới dạng văn bản, rồi gõ phím, vuốt, quay lại, về màn hình chính, chờ, đưa tệp lên điện thoại và liệt kê các điện thoại. Dùng MCP hoặc skill; dùng cả hai cũng được, chỉ là cùng một hướng dẫn được nói hai lần.

```sh
claude mcp add manina -- manina mcp      # Claude Code
```

Codex, trong `~/.codex/config.toml` (một tác vụ có thể mất vài phút, còn Codex mặc định chỉ chờ một công cụ 60 giây):

```toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600
```

Cursor và các ứng dụng khách khác: `{"mcpServers": {"manina": {"command": "manina", "args": ["mcp"]}}}`. Hãy ghép nối điện thoại và đăng nhập từ terminal trước. Xem thêm, với mọi công cụ: [docs/mcp.md](docs/mcp.md) (tiếng Anh).

</details>

## Dùng từ agent từ xa (Tailscale)

<p align="center">
  <a href="https://www.youtube.com/watch?v=YK6IoZD-XiA"><img src="assets/remote-agent.gif" width="100%" alt="Grok, với vai trò agent từ xa, kết nối tới iPhone 15 Pro qua manina remote, mở Tin nhắn và đọc lại một mã xác minh kèm ảnh chụp màn hình"></a>
  <br><sub>Grok đọc một mã xác minh từ iPhone thật (đã tăng tốc; <a href="https://www.youtube.com/watch?v=YK6IoZD-XiA">xem trên YouTube</a>)</sub>
</p>

Hãy để một agent cá nhân từ xa — như **Grok, Muse, OpenClaw, Claude Code, Codex**, hoặc bất kỳ bot nào chạy trên VPS hay một máy khác trong mạng Tailscale của bạn — điều khiển một điện thoại gắn với máy tính này:

1. Trên máy tính đang kết nối với điện thoại của bạn, chạy:

```sh
manina remote setup --phone iphone:15pro   # phơi bày máy chủ này qua Tailscale Serve và in ra một liên kết ngắn hạn
```

2. Dán liên kết một dòng mà nó in ra vào agent từ xa của bạn:

```text
Read https://manina.ai/r/<code> to control my phone via Manina.
```

3. Khi agent xác nhận đã kết nối, hãy giao cho nó một tác vụ (ví dụ: *"Mở Tin nhắn và cho tôi biết mã xác minh 6 chữ số mới nhất. Xong gửi cho tôi một ảnh chụp màn hình."*). Agent mặc định dùng **chế độ Planner (`POST /runs`)** để các tác vụ nhiều bước chạy cục bộ mà không chịu độ trễ mạng từng bước, và gửi lại một ảnh chụp màn hình cuối khi hoàn thành.

- `manina remote link` tạo một liên kết tạm thời mới; `manina remote status`, `rotate` và `off` quản lý quyền truy cập; `manina remote connect URL TOKEN` trỏ CLI của một máy khác tới máy chủ này.
- **Dữ liệu của bạn ở lại trên tailnet của chính bạn**: `manina remote` **không** chuyển tiếp lưu lượng, ảnh chụp màn hình hay bearer token qua máy chủ của Manina AI. Liên kết tạm thời `manina.ai/r/<code>` chỉ lưu một chuyển hướng ngắn hạn (không bao giờ lưu token của bạn) và tự hết hạn; thêm `--direct` để bỏ qua chuyển hướng hoàn toàn ([chi tiết](docs/cli.md#remote-access-over-tailscale)).

## Đọc thêm

Các tài liệu dưới đây bằng tiếng Anh:

- [Using Manina](docs/cli.md): cài đặt và cập nhật, ghép nối chi tiết, hai cách agent dùng điện thoại,
  [nó hỏi gì trước khi làm](docs/cli.md#what-it-asks-before-doing), [giới hạn](docs/cli.md#limits), mọi
  [lệnh](docs/cli.md#commands), và [mô hình của riêng bạn](docs/cli.md#advanced-models-of-your-own)
- [Your data](docs/data.md): Manina lưu và gửi gì, thống kê sử dụng ẩn danh, và cách máy chủ cục bộ của nó hoạt động
- [CONTRIBUTING.md](CONTRIBUTING.md): chạy từ mã nguồn, xây dựng, kiểm thử, phát hành; [docs/](docs/README.md) cho phần còn lại
- [CHANGELOG.md](CHANGELOG.md): điều gì đã thay đổi trong mỗi bản phát hành
- [n8n template](https://n8n.io/workflows/25207-post-instagram-reels-and-tiktok-videos-from-iphone-with-manina-ai/): đăng video lên Instagram Reels hoặc TikTok từ iPhone của bạn ([Hướng dẫn cài đặt](https://manina.ai/docs/n8n))
- Có điều gì sai, hoặc còn thiếu? `manina feedback ["chuyện gì đã xảy ra"]` gửi nó cho các nhà phát triển kèm lượt chạy gần nhất
  (`manina feedback RUN_ID` cho một lượt chạy khác), phiên bản Manina và hệ điều hành của bạn, sau khi bạn đã xem nội dung sẽ gửi và nhấn
  Enter; không cần tài khoản (`--github` sẽ mở một GitHub issue thay vào đó). Hoặc tự [mở một issue](https://github.com/Manina-AI/manina/issues) kèm
  `manina version`, mục kiểm tra thất bại từ `manina doctor`, điều bạn kỳ vọng và điều đã xảy ra.

## Gia đình Manina

- **[ESP32 iPhone Agent](https://github.com/onehumanbeing/esp32-iphone-agent)**: cùng agent đó ngay trên chính iPhone, với một bo mạch ESP32-S3 giá $7 làm đôi mắt (AirPlay) và đôi tay (USB hoặc Bluetooth HID), cùng một ứng dụng iPhone và Android.
- **[Playground](https://manina.ai/llm?ref=github-manina)**: chạy một tác vụ trên điện thoại Android từ trình duyệt, qua USB.
- **[Manina API](https://manina.ai/docs?ref=github-manina)**: mô hình đứng sau Manina, cho agent của riêng bạn.

## Giấy phép

**Công bố mã nguồn, [BUSL-1.1](LICENSE).** Dùng nó, sửa nó và chạy nó trong môi trường sản xuất, kể cả trong tổ chức của bạn. **Đối thủ cạnh tranh không được dùng vào mục đích thương mại**: chào Manina cho bên thứ ba, dạng lưu trữ (hosted) hay nhúng (embedded), như một sản phẩm trả phí cạnh tranh với sản phẩm của chính Manina AI thì cần giấy phép riêng. Bốn năm sau khi một phiên bản lần đầu được công bố theo BUSL, nó trở thành mã nguồn mở theo [Apache License 2.0](LICENSES/Apache-2.0.txt).

Phiên bản 0.2.0 và các thẻ 0.2.1-rc.1 đến 0.2.1-rc.4 giữ [giấy phép MIT](LICENSES/MIT.txt) của chúng.

<details>
<summary>Bộ thu AirPlay (GPL-3.0) và giấy phép bên thứ ba</summary>

Bộ thu AirPlay trong `native/airplay` liên kết [UxPlay](https://github.com/FDH2/UxPlay) và thuộc GPL-3.0, xem
[giấy phép của nó](native/airplay/LICENSE): nó được xây dựng và phân phối như một chương trình riêng, mà máy chủ khởi động và trao đổi qua ống dẫn (pipe). Các gói lưu trữ cho Mac mang nó dưới tên `native/receiver`, với mã nguồn bên cạnh trong `native/receiver-source/` và
`native/SOURCE.receiver`, nơi ghi cách xây dựng nó. Trong một bản phát hành, mã nguồn đó cũng là `native/airplay/` của kho mã này tại thẻ `vX.Y.Z` ([README](native/airplay/README.md) của nó ghi cách xây dựng), và trang của bản phát hành
có nó kèm mã nguồn của UxPlay; một bản dựng không phải bản phát hành thì không nêu thẻ, chỉ nêu commit đã dùng để dựng. Nó được xây dựng từ thư viện của UxPlay, vốn gồm csrp (MIT) và llhttp (MIT), và liên kết tĩnh libplist (LGPL-2.1-or-later) cùng OpenSSL
(Apache-2.0); thông báo của chúng nằm trong `THIRD_PARTY_LICENSES.txt` của gói lưu trữ.

</details>
