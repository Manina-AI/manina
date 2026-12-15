# n8n templates for Manina AI

English · [简体中文](README.zh-CN.md)

Two [n8n](https://n8n.io) workflows:

- [**Publish a video to Instagram Reels or TikTok from a real iPhone**](#publish-a-video-to-instagram-reels-or-tiktok-from-a-real-iphone)
  ([`manina-publish-video.json`](manina-publish-video.json)): drives your own iPhone through
  [Manina CLI](https://manina.ai/docs/manina-cli) to post a finished video, and waits for a person before publishing.
- [**Phone screenshot to next tap**](#phone-screenshot-to-next-tap) ([`manina-phone-use.json`](manina-phone-use.json)):
  two calls to the Manina AI phone-use API, no phone needed.

## Publish a video to Instagram Reels or TikTok from a real iPhone

Instagram and TikTok have no upload API for personal accounts. This workflow posts the way you would by hand, on
your own phone and your own account: Manina's model reads the screen and decides where to tap (`manina run`,
`manina find --tap`), so no step depends on fixed x, y positions. Put any workflow that makes a video in front of it.

```
When Clicking Execute Workflow → Get Work Folder → Download Sample Video → Set Post Details → Save Video to Disk
  → Route by App → Define Instagram Reels Intent | Define TikTok Intent → Build Phone Steps
  → Loop Over Steps ⇄ Run Manina Command → Check Step Result → If Step Succeeded
       └ not done → Capture Phone Screen → Read Screen Picture → Hand Back to a Person
  → Collect Step Results → Route by Phase → Wait for Approval → Route by Decision
       ├ Publish / Save as Draft → Build Finish Steps → Loop Over Steps → Build Published Result | Build Draft Saved Result
       └ Cancel → Build Cancelled Result
```

What happens on the phone:

1. `manina push` puts the video on the iPhone; Manina finds it with the Files app's search and saves it to Photos.
2. `manina run --steps` opens the app and starts a post; `manina find --tap` picks the newest video and the caption
   field; `manina type` types the caption.
3. `manina find` checks that the publish button is on the screen. The workflow stops there and waits for a person.
4. The person opens the form link: **Publish**, **Save as draft** or **Cancel**. Publish taps the button and checks
   the screen afterwards.
5. A step that is not done stops the workflow at **Hand Back to a Person**, with what was wrong and a picture of the
   phone's screen.

### Quick start

1. **Install Manina CLI** on the computer that runs n8n (`curl -fsSL https://manina.ai/install.sh | sh`, or
   `npm i -g manina`), sign in with `manina login`, and pair the iPhone with `manina iphone pair`
   ([guide](https://manina.ai/docs/manina-cli)). `manina doctor` should say Ready.
2. **On the iPhone**, sign in to Instagram and TikTok, allow both to use Photos, and keep the phone unlocked.
3. **Start n8n self-hosted with Execute Command on.** n8n 2.0 and later leave that node out unless told:
   `NODES_EXCLUDE="[]" n8n start` (Docker: `-e NODES_EXCLUDE="[]"`). n8n Cloud cannot run it.
4. **Import** [`manina-publish-video.json`](manina-publish-video.json): **Workflows → Import from File**, or
   `n8n import:workflow --input=manina-publish-video.json`.
5. **Set Post Details**: `app` is `instagram` or `tiktok`, `caption` is the text. With several phones, `phone` is the
   `--phone` value (`iphone:NAME`).
6. **Execute workflow.** When it stops at **Wait for Approval**, open the form link in that node's output, look at the
   phone, and choose.

To post your own video, replace **Download Sample Video** with the workflow that makes it: anything that outputs a
binary field `data`. Map `caption` (and `app`) from its data in **Set Post Details**.

### How a step is written (intents)

Everything an app needs is data in its **Define ... Intent** node. The other nodes know no app. An intent has three
lists: `prepare` (up to the publish button), `publish` and `draft`. Each step is one of:

| `do` | Manina CLI command | Goes on when |
|---|---|---|
| `run` | `manina run "GOAL" --steps -` with `steps`, one per line | the run ends done, or `check` is on the screen |
| `tap` | `manina find "WHAT" --tap` | `what` is on the screen (and was tapped) |
| `see` | `manina find "WHAT"` | `what` is on the screen |
| `type` | `manina type -- "TEXT"` (`{{caption}}` is the caption) | the text was typed |

A `tap` or `see` looks again up to 3 times, 1.5 s apart, for a sheet that is still sliding in. Optional fields:

- `"optional": true`: go on when the target is not there (a sheet an app shows only the first time).
- `"check": "WHAT"`: after the tap, `WHAT` must be on the screen (the page it opens); if not, the tap is made again.
- `"once": true`: never make the tap again. Use it on every tap whose next page has the publish button, so a
  repeated tap can never land on that button.
- `"then": "WHAT"`: a second tap right after the first, for controls that show only for a moment (a video player's).

Start an intent from a screen you know (an app reopens where it was left), and give each tap a `check` of the page
it opens, so a step that lands somewhere else stops there instead of tapping on. To add an app, add a
**Define ... Intent** node and a rule in **Route by App**; no code changes.

Write `what` the way you would describe the control to a person, in lower case ("the reel tab at the bottom",
not "the REEL tab"): on our test phone the upper-case word was not found and the lower-case one was.

### Limits

- Self-hosted n8n on a Mac, Linux or a Windows PC with a POSIX shell (Git Bash, WSL): the commands are shell
  commands. Manina's server can run on another computer: set `MANINA_URL` and `MANINA_TOKEN` for n8n
  ([remote access](https://manina.ai/docs/manina-cli)).
- The video goes through the phone's browser and Files, so the phone and the computer running Manina must be on the
  same Wi-Fi.
- One post at a time per phone. Apps change their screens: when a step stops matching, change its words in the intent.

### Checked

On our test iPhone 15, from n8n 2.50 on a Mac driving the phone through a Windows PC's Manina server: Instagram Reels and TikTok each went from the app to the publish button, waited for approval and saved a draft. Nothing was published. Walkthrough video: [youtu.be/Flj8l4-J1ow](https://youtu.be/Flj8l4-J1ow).

## Phone screenshot to next tap

Sends one phone screenshot to the [Manina AI](https://manina.ai) phone-use API and branches on the answer:

- **`POST /v1/act`**: the next operation for a goal (`TAP`, `TYPE`, `OPEN`, `DONE`, swipes, ...) and the pixel to
  tap. A step goes on only when the answer is confident (`op_prob >= 0.75`, `present_prob >= 0.5` when there is a
  target, and `step` is not `other`); otherwise it is handed back to a person.
- **`POST /v1/locate`**: whether one described control is on the screen, and where (`on_screen`).

```
When Clicking Execute Workflow → Set Goal and Screenshot URL → Check Gateway Status
  → Download Screenshot → Convert Screenshot to Base64
  ├─ Ask Manina for Next Action → If Answer Is Confident
  │    ├ yes → Route by Operation → Build Tap Step | Build Type Text Step | Build Open App Step
  │    │                            | Build Goal Done Result | Build Other Operation Step
  │    └ no  → Hand Back to a Person
  └─ Ask Manina to Locate Target → If Target Is on Screen → Build Tap Target Step | Build Not on Screen Result
```

### Quick start

1. **Get a key.** Sign up at [manina.ai/login](https://manina.ai/login) (new accounts get $0.10 of free credit)
   and create a key at [manina.ai/account/api-keys](https://manina.ai/account/api-keys).
2. **Import the workflow.** In n8n: **Workflows → Import from File** (or paste) →
   [`manina-phone-use.json`](manina-phone-use.json). Self-hosted from the command line:
   `n8n import:workflow --input=manina-phone-use.json`.
3. **Add the credential.** **Credentials → New → Header Auth**: name `Authorization`, value
   `Bearer hsk_live_...`. Select it in **Ask Manina for Next Action** and **Ask Manina to Locate Target**.
4. **Run it.** **Execute workflow**. The default screenshot is [a sample Settings screen](sample-screen.jpg):
   the act branch should end in **Build Tap Step** (Wi-Fi) and the locate branch in **Build Tap Target Step** (Bluetooth).

Edit the **Set Goal and Screenshot URL** node for your own `goal`, `target` and `screenshotUrl`, or replace **Download Screenshot** with
any node that outputs a binary field `data` (Read/Write Files from Disk, a form upload, a chat app's photo). To act
on a phone, add a node after the end nodes, for example **Execute Command** with `adb shell input tap X Y`, or with
[Manina CLI](https://manina.ai/docs/manina-cli): `manina screen /tmp/phone.jpg` for the picture and
`manina tap X Y` for the tap.

### Cost

`/v1/act` and `/v1/locate` cost $0.0003 per answered call (HTTP 200); one run of this workflow makes one of each.
`/v1/status`, `/v1/balance`, `/v1/report` and every error are free. The two Manina nodes retry 3 times, 1 s apart,
which covers `503 busy`.

### Checked

Imported with `n8n import:workflow` into n8n 3.5.6 and run with `n8n execute`: against a local stand-in that answers
like the API, every end node was reached once (TAP, TYPE, OPEN, DONE, a swipe, a low-confidence answer, and a control
not on screen); against `https://llm.manina.ai`, **Check Gateway Status** answered and both Manina nodes sent the header
credential and the screenshot.

Docs: [quickstart](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [errors](https://manina.ai/docs/api-errors)
