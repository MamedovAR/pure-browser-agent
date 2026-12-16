# Pure Browser Agent

A Firefox browser extension with a voice AI agent: it understands commands, controls tabs and pages, and reads and saves web pages.

## Key points

- **Does not require OpenClaw or any other agent.**
- **Does not require npm, Node.js, or a build step.** Only a browser (Firefox 109+) is needed.
- Runs as a regular extension: either from the unpacked files or from the ready-made `pure-browser-agent.xpi`.
- Connects to any OpenAI-style LLM/STT/TTS endpoints (URL + API key).

## Installation

1. Download `pure-browser-agent.xpi`.
2. Open `about:debugging` → "This Firefox" → "Load Temporary Add-on" → select `pure-browser-agent.xpi`.

## Setup

Open the **Settings** tab in the popup and fill in:

1. **LLM**: URL (`.../v1/chat/completions`), API key, model.
2. **STT**: URL (`.../v1/audio/transcriptions`), API key, model.
3. **Keyword**: URL and API key for trigger-word recognition, model.
4. **TTS**: URL, API key, model.
5. **Trigger word** — the word that starts recording (you can also use the microphone button).
6. Optionally enable **Continuous listening** and choose the **theme** and **interface language** (RU/EN/ZH).
7. Click **Save**.

Keys are stored locally in `browser.storage.local` and sent as `Authorization: Bearer <key>`.

## Features

- Voice input (STT), spoken replies (TTS), and trigger-word detection.
- Page control: clicking, typing, scrolling, reading, searching, and navigation.
- Tab management: list, switch, open a new tab, and screenshots.
- Saving pages locally and reading saved pages back through the agent.
- Remote database access via an sqld HTTP server (read-only): query, list tables, describe table schema.
- Custom tools using the extension's own flat tool format (see below).

## Remote database (sqld)

In **Settings** fill in:

- **Database URL** — the sqld HTTP endpoint (e.g. `http://localhost:8080`) that accepts `POST` with `{"statements": ["..."]}` and returns JSON results.
- **Database token** — optional; sent as `Authorization: Bearer <token>`.
- **Max rows** — default row limit (100, capped at 1000 per call).

The agent gets three built-in tools:

- `db_query` — run a read-only SQL query (`SELECT`, `WITH`, `EXPLAIN`, `PRAGMA`). Mutating statements and multiple statements are rejected.
- `db_list_tables` — list tables and views.
- `db_describe_table` — describe table columns (name, type, notnull, default, pk).

For stronger protection, use a read-only token/database on the sqld server side as well.

## Custom tool format

Tools added on the **Tools** tab must be a single JSON object in this exact flat format:

```json
{
  "name": "page_title",
  "description": "Return the title of the current page",
  "parameters": {
    "type": "object",
    "properties": {},
    "required": []
  },
  "scripts": "return document.title;"
}
```

Fields:

- `name` (required) — 1–64 characters matching `^[a-zA-Z0-9_-]{1,64}$`, unique, and not equal to a built-in tool name.
- `description` (required) — what the tool does; shown to the model.
- `parameters` (required) — JSON Schema object describing the tool arguments.
- `scripts` (optional) — a string or an array of strings with JavaScript code. The code runs in the active tab's page context and receives the model's arguments in the `args` variable. Use `return` for the result; `await` is supported. If an array is given, the scripts run in order and their results are returned as an array. Without `scripts` the tool can be stored and shown to the model, but calling it fails with an error.

This flat import format is specific to this extension and is **not** directly compatible with other tool formats.

## License

MIT. See [LICENSE](LICENSE).
