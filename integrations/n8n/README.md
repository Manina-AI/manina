# n8n template: phone screenshot to next tap

English · [简体中文](README.zh-CN.md)

An [n8n](https://n8n.io) workflow that sends one phone screenshot to the [Manina AI](https://manina.ai) phone-use
API and branches on the answer:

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

## Quick start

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

## Cost

`/v1/act` and `/v1/locate` cost $0.0003 per answered call (HTTP 200); one run of this workflow makes one of each.
`/v1/status`, `/v1/balance`, `/v1/report` and every error are free. The two Manina nodes retry 3 times, 1 s apart,
which covers `503 busy`.

## Checked

Imported with `n8n import:workflow` into n8n 3.5.6 and run with `n8n execute`: against a local stand-in that answers
like the API, every end node was reached once (TAP, TYPE, OPEN, DONE, a swipe, a low-confidence answer, and a control
not on screen); against `https://llm.manina.ai`, **Check Gateway Status** answered and both Manina nodes sent the header
credential and the screenshot.

Docs: [quickstart](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [errors](https://manina.ai/docs/api-errors)
