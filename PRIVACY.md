# TopSkip privacy policy

Effective date: 29 December 2026

TopSkip is a Chrome extension that skips sponsor and promo blocks in YouTube
videos. It is developed by [maximtop](https://github.com/maximtop). This policy
covers the extension and the TopSkip server it uses.

## Summary

- TopSkip has two analysis modes. **Server mode** is the default. **Private
  BYOK** (bring your own key) uses your own OpenRouter or OpenAI key.
- In Server mode, the extension sends the video ID, caption language, and timed
  caption text to the TopSkip server, which has a language model analyze them
  through OpenRouter.
- In Private BYOK, the extension sends nothing to the TopSkip server.
- TopSkip has no user accounts, asks for no name or email address, and contains
  no analytics or advertising. Your data is not sold.

## When captions are sent

Analysis is automatic. While TopSkip is turned on, opening a YouTube video page
(`youtube.com/watch`) makes the extension capture that video's captions and
analyze them in the selected mode, unless your browser already holds a result
for the same captions. To capture them, TopSkip reads what the YouTube player
loads and may switch captions on. If the player loaded a translated track,
TopSkip requests the original-language track from YouTube.

To stop the analysis, turn TopSkip off in its popup. To stop sending captions to
the TopSkip server, switch to Private BYOK on the options page.

## Server mode

### What the extension sends

| Data | Why |
| --- | --- |
| YouTube video ID, caption language, timed caption text, and video duration when known | To find promo blocks and reuse results |
| Extension version and supported features | To keep the extension and server compatible |
| Anonymous installation token | To authorize requests and limit abuse |
| IP address and standard HTTP headers, which come with any web request | To deliver the request and limit abuse |

The TopSkip server does not receive your Google or YouTube account details,
your cookies, your provider API keys, or your debug log. It does receive the IDs
and captions of the videos it analyzes for you.

### Language model provider

The TopSkip server sends the video ID, caption language, and timed caption text
to [OpenRouter](https://openrouter.ai/privacy) together with fixed analysis
instructions. The model is currently DeepSeek V4.1 Flash. The server does not
send your IP address or installation token. OpenRouter and the model providers
it routes requests to handle this data under their own policies.

### Installation token

On first use, the server issues a random token that is valid for 90 days. The
extension stores it in `browser.storage.local` and gets a new one when needed.
The server stores only a SHA-256 hash of the token with its creation and expiry
times, and deletes that record 30 days after the token expires. The token is not
tied to your identity.

### IP addresses

The server does not store your IP address. It stores a keyed hash
(HMAC-SHA-256) of it with a timestamp for about 24 hours, to limit
registrations and new analyses. It keeps similar short-lived entries for the
installation token hash.

### What the server keeps

| Data | How long |
| --- | --- |
| Analysis record: video ID, caption language, timed captions, a fingerprint of the captions, the model's response, detected promo blocks or failure, timing, and model usage and cost | Up to 30 days |
| Failure record: support ID, error code, video ID, job ID, server and extension versions, and time | Up to 30 days |
| Installation token hash | 90 days of validity plus 30 days |
| Rate-limit entries: token hash or IP hash with a timestamp | About 24 hours |
| Server logs: request ID, route, status, duration, video ID, job ID, model usage and cost, and support ID | Until overwritten by newer logs |

Expired records are removed by a cleanup that runs while the server is handling
requests. Older analysis records can be removed sooner to limit storage. Server
logs rotate by size, not by age.

Analysis records, failure records, and server logs contain neither your
installation token or its hash nor your IP address or its hash. If someone else
submits exactly the same captions for the same video, the server can reuse the
saved result. They receive the promo block times, not the stored record.

## Private BYOK

In Private BYOK, the extension makes no analysis, registration, configuration,
cache, or status requests to the TopSkip server.

- The extension sends timed caption text and analysis instructions directly to
  the provider you choose, [OpenRouter](https://openrouter.ai/privacy) or
  [OpenAI](https://openai.com/policies/privacy-policy/), using your key and the
  model you selected. The video ID is not included.
- Requests to OpenAI ask it not to store responses (`store: false`). The
  provider's own policy applies to everything it receives.
- Testing a key or loading a model list sends the key to that provider.
- Your keys and model choices are stored in `browser.storage.local`. Each key is
  sent only to its provider, never to the TopSkip server.
- Access to each provider is optional. TopSkip requests it only when you choose
  **Allow access**. Revoking access keeps the saved key but blocks requests.

## What stays in your browser

The extension's background service worker owns stored data and all requests to
the TopSkip server and to model providers.

| Stored data | How long |
| --- | --- |
| Preferences: on or off, analysis mode, model, and theme | Until you remove the extension |
| Provider API keys and model names | Until you change them or remove the extension |
| Installation token and server settings | Until replaced or you remove the extension |
| Saved results: video ID, caption language, caption fingerprint, and promo block times, without caption text | Until found to be expired or outdated, or you remove the extension |
| Status of videos in open tabs | Until the browser is closed |
| Debug log, if you turn it on | See below |

TopSkip does not use browser sync. Removing the extension deletes the data it
stored in your browser.

## Debug log

Debug logging is off by default in published builds. If you turn it on in
**Options → Diagnostics**, TopSkip keeps a local log in
`browser.storage.local`, up to 5 MiB, replacing the oldest entries.

- The log includes YouTube video IDs and technical events such as timings and
  errors. An exported log also describes your browser version, operating system
  family, language, and selected mode and model.
- It excludes transcripts, API keys, installation tokens, cookies, page URLs,
  and raw provider responses. Incognito windows are not logged.
- Turning logging off keeps the log. Turning it on again deletes the old log.
- The extension never uploads the log. It leaves your browser only if you use
  **Copy log** or **Download log** and share it yourself.

## Problem reports on GitHub

For some failures, the popup can open a prefilled GitHub issue with the error
code, support ID, versions, and time. It contains no video ID or caption text.
Opening the page sends those fields to GitHub as part of the address. The issue
is published only if you submit it, and issues are public. The developer can
use the support ID to find the matching failure record, which includes the video
ID.

## Browser permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Stores the data listed in [What stays in your browser](#what-stays-in-your-browser) |
| `scripting` and `activeTab` | Used only to re-inject TopSkip's YouTube scripts into the tab you opened the popup on, for example after an update |
| `unlimitedStorage` | Backs the optional local debug log, so it does not use up the space needed for preferences and saved results |
| Access to the TopSkip server | Server mode requests |
| Optional access to `openrouter.ai` and `api.openai.com` | Private BYOK requests to the provider you allow |

TopSkip declares its content scripts in the manifest for `www.youtube.com` only.
They read the video ID, captions, and playback position, and move playback past
promo blocks.

## How data is used and shared

Data is used only to find and skip promo blocks and to run, protect, and
troubleshoot the service. It is shared only as follows:

- with OpenRouter and its model providers in Server mode, or with the provider
  you choose in Private BYOK;
- with [Cloudflare](https://www.cloudflare.com/privacypolicy/), which carries
  all traffic to the TopSkip server and processes it, including your IP address;
- with the company that hosts the TopSkip server;
- with GitHub, when you open a problem report;
- when required by law.

Data is not sold, used for advertising, or used to assess creditworthiness.
The developer reads stored captions or results only for security or abuse
prevention, to comply with the law, or to investigate a failure you report.

TopSkip's use of the information it handles complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/),
including the Limited Use requirements.

## Changes

Changes to this policy are published in this file. Its history is available on
GitHub.

## Contact

Open an issue at <https://github.com/maximtop/topskip/issues>. Issues are
public, so do not include personal data or caption text.
