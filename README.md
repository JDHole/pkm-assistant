# PKM Assistant

**Build your own AI agents inside Obsidian - with full transparency and control over every part of the prompt.**

[![Version](https://img.shields.io/badge/version-2.4.1-blue)]() [![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-green)](LICENSE) [![Tests](https://img.shields.io/badge/tests-4992%20PASS-brightgreen)]() [![CI](https://github.com/JDHole/pkm-assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/JDHole/pkm-assistant/actions/workflows/ci.yml)

![An agent creates a plan as a living note with approve and send-back buttons](assets/pkm-chat.png)

Send a plan back with notes and the agent revises it in place:

![Send back with notes - the agent revises the plan](assets/pkm-send-back.gif)

> [!NOTE]
> **A note from the author.** PKM Assistant is built by one person - a non-programmer with Claude Code doing the typing, a solo "vibe-dev" project. It is early days: rough edges exist, and fixes ship continuously as you report them, but each one takes time. If the plugin helps you, the best support is a bug report, an idea, a star on the repo, or a word of patience. Thank you for being here at the start of the road.

---

Phone support is under development; some features are available only on desktop.

## What is this?

PKM Assistant is an Obsidian plugin that lets you create, customize, and run AI agents directly inside your vault. Each agent has its own personality, memory, skills, and tools - and you can see and edit **every piece of text** that gets sent to the AI model.

Most AI tools hide what happens under the hood. PKM Assistant says: *"There is no magic here. Your agent is a prompt. Here is what it is made of. Change whatever you want."*

Everything the agent sends to the model - system prompt, memory, tools, skills - is assembled from parts you can read, and your rules, memory and skills are yours to change. No hidden middle layer.

---

## Screenshots

| Chat View | Agent Panel |
|:-:|:-:|
| ![Chat and living artifact](assets/pkm-chat.png) | ![Agents panel](assets/pkm-agents.png) |

| Agent Profile | Prompt Inspector |
|:-:|:-:|
| ![Agent profile](assets/pkm-profile.png) | ![Prompt inspector](assets/pkm-prompt-inspector.png) |

---

## Key Features

**Multi-Agent System** - Create multiple agents, each with a unique personality, role, and capabilities. Switch between them with tabs. Jaskier (built-in mentor) guides you from day one - then build your own.

**10 AI Platforms** - ChatGPT (your own plan, no API key), Anthropic, OpenAI, Google Gemini, DeepSeek, Groq, OpenRouter, xAI, Ollama, LM Studio. Use cloud models or run fully offline.

**Full Prompt Transparency** - The Prompt Inspector shows every section of the system prompt with token counts. Add your own rules for one agent or for all of them. No black boxes.

**Built-in MCP Tools** - Read/write notes, memory, skills, delegation, live artifacts, web search (5 providers), viewing vault images with a vision model, image generation, audio STT, agent-to-agent mail, and opt-in `obsidian_app` for workspace tabs and opening notes. The app tool is disabled by default. Plus external MCP servers (stdio/HTTP) you connect yourself.

**Sub-Agent Delegation** - Agents delegate research and strategy tasks to cheaper/smaller models, saving tokens while maintaining quality.

**Skills & Playbooks** - Teach your agents reusable procedures. Skills are markdown files - easy to create, share, and version.

**Deep Research** - Two factory skill templates (web + vault) orchestrate parallel research workers and deliver a living report note with verbatim quotes: URLs for web research, wikilinks (plus knowledge blind spots) for vault research. Reports are artifacts - reopen one and summon the agent to dig deeper.

**Persistent Memory v3** - Each agent has its own brain index, durable memory notes, session archive, and cascading summaries (L1/L2/L3). Context carries across sessions.

**Multi-Modal** - Vision input, image generation (6 platforms), audio speech-to-text (6 platforms).

**Orama Retrieval** - Semantic and text search across your vault using the v2 embedding module and Orama.

**Security** - AccessGuard, path traversal protection, sensitive data masking, per-agent approval system.

**Extended Thinking** - Thinking/reasoning blocks across all supported platforms.

**Bilingual UI** - Full Polish and English interface with ~1000 translation keys.

---

## Installation

### Option A: Community plugins (recommended)

1. Open Settings → Community plugins (turn off Restricted mode if it is on)
2. Click **Browse** and search for **PKM Assistant**
3. Click **Install**, then **Enable**

Obsidian keeps the plugin up to date from its community catalogue.

### Option B: BRAT

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) from Obsidian Community Plugins
2. In BRAT settings, click **Add Beta Plugin**
3. Enter: `https://github.com/JDHole/pkm-assistant`
4. Enable **PKM Assistant** in Settings → Community Plugins

BRAT installs releases straight from GitHub. Use it only if you prefer that over the catalogue.

### Option C: Manual (ZIP)

1. Download the latest release from [Releases](https://github.com/JDHole/pkm-assistant/releases)
2. Extract `main.js`, `manifest.json`, and `styles.css` into:
   ```
   your-vault/.obsidian/plugins/pkm-assistant/
   ```
3. Restart Obsidian
4. Enable **PKM Assistant** in Settings → Community Plugins

### Requirements

- Obsidian 1.11.0+
- One of these: a ChatGPT account whose plan can be used in other apps (this depends on the account), an API key for at least one AI platform, or [Ollama](https://ollama.com/) for fully local, free operation
- For local embeddings: Ollama with `snowflake-arctic-embed2` model

---

## Quick Start

1. **Set up a model** - There's no first-launch wizard: on first start you'll see a short notice pointing you to Settings. Open Settings → PKM Assistant → Połączenie z AI (AI connection). There you can sign in with ChatGPT, add a key for a cloud platform (OpenRouter, DeepSeek, Anthropic, or any supported platform), or set a local Ollama/LM Studio server address for fully local, free operation.

2. **Meet Jaskier** - Your default mentor agent. He knows the entire system and will walk you through the features, help you configure models, and create your first custom agent.

3. **Explore the sidebar** - Agents, Communicator (agent-to-agent mail, stored as plain Markdown in your vault - local only, nothing leaves your machine), Backstage (skill and sub-agent templates, connectors).

4. **Start chatting** - Type anything. Use `@` to point the agent at a note or folder from your vault (it reads what it needs), or press the plus below the input to attach a file or to pick a skill, sub-agent, artifact or tool by name. The model button changes the model for this conversation, and the shield decides when the agent asks before acting and what it is allowed to do.

---

## Built-in Agent

**Jaskier** (Mentor) - your default orchestrator. He knows the entire system, guides you through features, helps configure models, and walks you through creating your first custom agent.

From there, create unlimited custom agents with their own personalities, roles, skills, memory, and tool access.

---

## Network Use, Accounts & Privacy

**No telemetry.** This plugin collects no analytics and sends nothing to the author. It never checks for or installs its own updates - that is handled by Obsidian's community plugin catalogue (or by BRAT, if you installed it that way). Background connections happen only for features you have configured yourself: vault indexing when you select a cloud embedding provider, external MCP servers you marked as autostart, and, after you sign in with ChatGPT, renewing the sign-in and reloading the list of models. Everything else is the direct result of an action you take.

**Your content goes only to providers you configure.** When you use chat, semantic search indexing, web search, speech-to-text, or image generation, the relevant content (chat messages, note excerpts, attachments, search queries, audio) is sent to the provider you explicitly selected in settings. Until you configure a provider and use a feature, nothing leaves your vault.

Screenshot functionality is prepared but disabled in this version; no screenshot is sent.

Depending on your configuration, the plugin can connect to:

- **ChatGPT account:** `auth.openai.com` and `api.openai.com`, only after you start a sign-in (details below).
- **Chat models with an API key:** Anthropic, OpenAI, Google Gemini, DeepSeek, Groq, OpenRouter, xAI - or local Ollama / LM Studio (`localhost`).
- **Embeddings (semantic search):** OpenAI, Google Gemini - or local Ollama / LM Studio.
- **Web search:** Jina AI (works without an API key), Tavily, Brave Search, Serper.dev, or a self-hosted SearXNG instance. Page reading via Jina Reader.
- **Speech-to-text:** OpenAI Whisper, Groq, Google Speech, Deepgram, AssemblyAI - or local Ollama.
- **Image generation:** OpenAI, Replicate, Google Gemini, xAI, OpenRouter.

**Fully local operation is possible:** chat and embeddings via Ollama or LM Studio, web search via self-hosted SearXNG - no cloud account required.

**API keys** are stored locally in the plugin's settings file inside your vault (`.pkm-assistant/settings.json`, with a `settings.last-good.json` fallback and daily backups in `.pkm-assistant/backups/`) and are sent only to the corresponding provider. Treat your vault folder as sensitive if you sync or share it.

**Signing in with ChatGPT** (optional) lets your agents use your own ChatGPT plan instead of an API key:

- **Whether it works depends on your account.** Not every ChatGPT account can use its plan in other apps, and OpenAI can change this. The use counts towards your plan and its limits. The plugin does not know when a limit resets; "Manage usage" opens your usage page on chatgpt.com.
- **You sign in on OpenAI's page in your browser.** The plugin never sees your password. It talks to `auth.openai.com` to sign you in, renew the sign-in and sign you out, and to `api.openai.com` for the list of models and the answers.
- **What OpenAI receives at sign-in:** the app name "PKM Assistant" and a random identifier of this device. The plugin gets back your account ID and email address, and keeps them on the device to show who is signed in.
- **What OpenAI receives when an agent uses a ChatGPT model:** the same as any chat provider. That is your messages, the agent's instructions and memory, the parts of notes the agent reads, attachments, and the list of tools with their results. If you choose a ChatGPT model for sub-agents, or your default model is from ChatGPT, their work and conversation summaries go there too.
- **On a computer** the plugin listens on `127.0.0.1` (this computer only) while a sign-in is in progress, at most 10 minutes, so that the browser can hand the sign-in back. On a phone there is no listening: you paste the address from the browser.
- **Where the sign-in is kept:** only on this device, never in your vault, settings file or logs. On Obsidian 1.11.4 and newer it is in Obsidian's secret storage; on older versions it is in Obsidian's local storage, which is not encrypted. Other plugins in the same Obsidian can read both places.
- **Each device signs in separately.** The list of models you chose is part of the settings and travels with your vault. On a device without a sign-in those models are shown as unavailable.
- **What your plan does not cover here:** semantic search (needs an API key or a local model), image generation and speech-to-text (need an API key).
- **When the sign-in ends or the limit is used up**, the plugin says so and stops. It does not switch to another model or to an API key on its own.

**Accounts & payment:** other cloud providers require your own account and API key; most are paid (some offer free tiers). The plugin itself is free and open source (GPL-3.0).

**External MCP servers (advanced, opt-in):** you can connect external MCP tool servers - local processes (stdio) or remote endpoints (HTTP). These run outside the plugin's control; install only servers you trust.

**What the plugin does outside your vault** (this is the complete list, and every item happens only when you click the corresponding button):

- **Opens your browser** for the ChatGPT sign-in and for "Manage usage", and listens on `127.0.0.1` during a sign-in on a computer, as described above.
- **Starts local processes** only for stdio MCP servers you added yourself (the `command` you configured). Nothing is spawned otherwise.
- **Reads one file outside the vault:** Claude Desktop's `claude_desktop_config.json` (from its default location, `%APPDATA%\Claude` on Windows; otherwise a file picker opens), only when you click *Import from Claude* in the external MCP servers settings, to copy your existing server definitions. The file is read, never written.
- **Uses the system clipboard** only for explicit actions: copying a chat message, an agent's prompt, or an exported agent profile, and reading it once when you press "Paste from clipboard" in the ChatGPT sign-in window.

Everything else - notes, memory, settings, indexes - stays inside your vault folder, except for a few small items described below.

**What the plugin keeps on this device, outside the vault** (in Obsidian's local storage, which is not synced and not in your files):

- **Text you have not sent yet:** what is in a chat input or waiting in the queue, mentioned notes and names of attached files. It survives closing Obsidian. On a computer it is written to disk within about two seconds, so a crash loses at most the last words. It is stored exactly as you typed it, not encrypted, and API keys in it are not masked, because masking would change your text. Do not leave passwords or keys in the input. An entry disappears when you send the text or clear the input, and, once it is 90 days old, the next time you open the chat.
- A random device identifier, the model chosen for a conversation, which chat tabs were open, in what order, and which ones you closed.
- After you sign in with ChatGPT: the sign-in (see above), the account's list of models, and a note that the welcome window was shown.

Uninstalling the plugin does not remove these items. To leave no unsent text behind, clear the chat inputs first. If you signed in with ChatGPT, choose "Sign out" first: it removes the sign-in from this device and asks OpenAI to end it.

**After an interrupted save** the plugin may keep the unfinished content in `.pkm-assistant/pending-writes/` until the next start on the same device, or a copy in `.pkm-assistant/backups/` (at most 20 copies, up to 90 days). Settings with API keys are never stored this way.

---

## Security

- **ChatGPT sign-in** kept only on the device, never in the vault (details in [core/SECURITY.md](core/SECURITY.md))
- **API keys** stored in the vault's `.pkm-assistant/settings.json` (not in plugin code)
- **AccessGuard** protects system folders (`.obsidian`, `.trash`)
- **No arbitrary code execution** - executable custom JS tools were removed in v2.2. Custom tools run as external MCP servers (separate processes or HTTP endpoints) that you explicitly configure - install only servers you trust.
- **Path traversal protection** - blocks `../`, URL-encoded sequences, null bytes, zero-width unicode
- **Sensitive data masking** - API keys detected and masked in logs
- **Agents cannot access** the OS filesystem or spawn processes; network access is limited to your configured providers. External MCP servers you explicitly add run as separate OS processes.
- **Approval system** - per-tool notifications with context, per-agent toggles

### Why the Adapter API

All agent data (profiles, skills, memory, sessions, artifacts, settings) lives in a hidden
folder inside your vault: `.pkm-assistant/`. Obsidian's `Vault` API does not index dotted
folders, so `getAbstractFileByPath()` returns `null` for every file there - the plugin has to
read and write them through `app.vault.adapter`, which is the supported API for exactly this
case. Regular user notes are still handled through the normal `Vault` API.

Because the adapter takes raw strings instead of `TFile` objects, every path an agent or a
tool call supplies goes through the plugin's own `sanitizePath()` first.
It is stricter than Obsidian's `normalizePath()`: it rejects `../` traversal (including
URL-encoded and double-encoded forms), null bytes, zero-width unicode, Windows reserved
names, over-long paths and segments, and it blocks a fixed list of protected paths
(settings file, backups, logs, agent session folders) from ever being opened by a tool.

---

## Architecture

```
core/                # Foundation: plugin base class, runtime, HTTP transport, security, i18n, utils
modules/
├── agent-loop/      # Shared tool-calling loop (used by chat + sub-agents)
├── agents/          # Agent profiles, AgentManager, Jaskier (built-in mentor)
├── artifacts/       # Live plans/todos with an approval flow
├── chat/            # Chat view, streaming, rolling memory window, inline triggers
├── crystal-soul/    # Design system (SVG icons, skins, color generation)
├── embedding/       # Orama vector index + embedding providers
├── komunikator/     # Agent-to-agent mail (plain Markdown files, local only)
├── memory/          # Per-agent Memory v3 (brain index, durable notes, sessions, summaries)
├── models/          # Chat model providers (10 platforms) + provider registry
├── multimodal/      # Vision input, image generation, audio speech-to-text
├── onboarding/      # Setup-wizard code (disabled since v2.0; kept as a skeleton for v3)
├── prompts/         # PromptBuilder + user rules (agent instructions)
├── shell/           # Settings tab, sidebar, misc modals
├── skills/          # Skill engine (reusable agent procedures, Markdown-based)
├── sub-agents/      # Sub-agent delegation: loader, runner, templates
├── tools/           # built-in MCP tools + external MCP client (stdio/HTTP)
├── ui-components/   # Shared chat UI primitives (tool calls, thinking blocks, attachments)
└── web/             # Web search providers + URL provenance tracking
src/
├── main.ts          # Composition root (plugin entry point)
└── styles.css
```

Agent data lives in your vault:
```
.pkm-assistant/
├── agents/          # Agent YAML profiles + playbooks + per-agent memory and sessions
├── sub-agents/      # Sub-agent configs + knowledge bases
├── skills/          # Skill markdown files
├── mcp-servers/     # External MCP server definitions
├── komunikator/     # Agent-to-agent mail
├── artifacts/       # Live plans and research reports
├── skins/           # Custom UI skins
├── logs/            # Plugin log files
├── backups/         # Daily settings backups
└── settings.json    # Plugin settings (API keys)
```

---

## Building from Source

```bash
git clone https://github.com/JDHole/pkm-assistant.git
cd PKM-Assistant
npm install
npm run build        # Production build → main.js
npm run dev          # Watch mode for development
npm test             # Run 4992 unit tests (AVA)
npm run typecheck    # tsc --noEmit (TypeScript strict)
```

`npm test` needs one more thing: a clone of
[pkm-assistant-harness](https://github.com/JDHole/pkm-assistant-harness) next to this repo (or a
`PKM_ASSISTANT_HARNESS` environment variable pointing at one). The `obsidian` module stub and DOM
shim that the unit tests run against live there, not in this repo's `test-support/` - a small
locator script under that same path finds the clone and hands off to it. Missing it fails fast
with a message naming exactly what to clone.

The integration harness (the real plugin booted in Node without Obsidian - offline agent loop,
55 scenario tests) lives in its own repository:
[pkm-assistant-harness](https://github.com/JDHole/pkm-assistant-harness). Clone it next to this
one and follow its README.

The production bundle is a single `main.js` of roughly 2.1 MB; the plugin boots in about
0.1 s (measured with the offline harness dry-boot).

---

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Language | TypeScript, strict mode (100% of the source) |
| Platform | Obsidian Plugin API (Electron/Node.js) |
| Bundler | esbuild (single `main.js`, ~2.1 MB) |
| Tests | AVA (4992 unit tests) + an offline harness that boots the real plugin in Node |
| AI Protocol | MCP (Model Context Protocol) |
| Design | Crystal Soul v2 (SVG + CSS variables, 62 colors) |
| Embeddings | Ollama + snowflake-arctic-embed2 (local, 1024 dims) |

---

## Roadmap

### Near-term
- Manual test plan completion (202 tests)
- ZIP/repo distribution for Discord beta testers
- README, onboarding improvements

### Future
- Mobile (responsive UI, touch, lazy loading)
- Advanced memory (adaptive retrieval, cross-agent memory)
- Agent debates (multiple agents in one chat)
- Marketplace (agents, skills, MCP servers)

---

## How it was built

This project is 100% **vibe-coded**. The author (JDHole) is not a programmer. All code - 413 TypeScript source files (tests excluded), 23 built-in tools, 19 modules - was written across ~114 sessions working with AI, primarily **Claude** via the **Claude Code** extension for VS Code.

---

## Bug Reports

1. What you were doing (step by step)
2. What happened vs. what should have happened
3. Console output: `Ctrl+Shift+I` → Console tab → screenshot of errors (red)
4. Which AI model you were using

File issues at [GitHub Issues](https://github.com/JDHole/pkm-assistant/issues).

---

## Credits

- **Author:** [JDHole](https://github.com/JDHole) (concept, vision, prompt engineering, testing)
- **AI Developer:** Claude (Anthropic) via Claude Code

---

## License

Copyright (C) 2026 Jakub Dziura

PKM Assistant is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed WITHOUT ANY WARRANTY; see the full text in [LICENSE](LICENSE) (GPL-3.0-or-later).

Licences of the libraries bundled into `main.js`: [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

The **Run device diagnostics** command (also in Settings > Information) saves a private device report in `.pkm-assistant/diagnostics/`, with an optional model connection test requiring explicit consent.

The built-in vault server can move or copy files, including binary attachments, with the `move` tool.
