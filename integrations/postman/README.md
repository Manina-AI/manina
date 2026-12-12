# Postman collection: Manina AI phone-use API

English · [简体中文](README.zh-CN.md)

A Postman collection (v2.1) for the five endpoints of the [Manina AI](https://manina.ai) API, with an environment
and saved example responses, including the errors.

| Request | Endpoint | Cost |
|---|---|---|
| Status | `GET /v1/status` (no key) | free |
| Balance | `GET /v1/balance` | free |
| Act: one step for a goal / with a plan and history / draft the plan on turn 1 | `POST /v1/act` | $0.0003 per HTTP 200 |
| Locate: is it on screen | `POST /v1/locate` | $0.0003 per HTTP 200 |
| Report a bad answer | `POST /v1/report` | free |

## Quick start

1. **Get a key.** Sign up at [manina.ai/login](https://manina.ai/login) (new accounts get $0.10 of free credit) and
   create a key at [manina.ai/account/api-keys](https://manina.ai/account/api-keys).
2. **Import** [`manina-api.postman_collection.json`](manina-api.postman_collection.json) and
   [`manina-api.postman_environment.json`](manina-api.postman_environment.json) (**Import** in Postman, drop both files).
3. **Select the `Manina AI` environment** and set `apiKey` to your `hsk_live_...` key. `baseUrl` is
   `https://llm.manina.ai` (nearest region); `https://us.llm.manina.ai` and `https://sg.llm.manina.ai` pin one.
4. **Send Status**, then **Act** or **Locate**. They download [a sample Settings screen](../n8n/sample-screen.jpg)
   from `screenshotUrl` into `screenshotBase64` once; put your own base64 screenshot in `screenshotBase64` to use it
   instead. **Report** sends the id of the last Act or Locate answer.

From the command line: `npx newman run manina-api.postman_collection.json -e manina-api.postman_environment.json
--env-var apiKey=hsk_live_...`

## Checked

Valid against the Postman v2.1 collection schema. Run with Newman 6: against a local stand-in that answers like the
API, all 7 requests passed their tests and sent well-formed bodies; against `https://llm.manina.ai`, Status answered
200 and the keyed requests answered with the same `401 key_invalid` body as the saved example when given a made-up key.

Docs: [quickstart](https://manina.ai/docs/quickstart) · [act](https://manina.ai/docs/api-act) ·
[locate](https://manina.ai/docs/api-locate) · [report & balance](https://manina.ai/docs/api-report) ·
[errors](https://manina.ai/docs/api-errors)
