# PKM Assistant - Quick Start Guide

> **For beta testers**
> Installation time: ~5 minutes. Configuration time: ~10 minutes.

> **NOTE:** This project is 100% vibe-coded by a non-coder (JDHole) with Claude Opus 4.6 via Claude Code (VS Code). Bugs or suboptimal solutions may occur. Report them to the author!

---

## Table of Contents

1. [Installation](#1-installation)
2. [Connecting an AI Model](#2-connecting-an-ai-model)
3. [First Chat with Jaskier](#3-first-chat-with-jaskier)
4. [Interface - What's Where](#4-interface--whats-where)
5. [Main Features - How to Use](#5-main-features--how-to-use)
6. [Autonomy](#6-autonomy)
7. [Agents - Creating and Managing](#7-agents--creating-and-managing)
8. [Skills - Agent Abilities](#8-skills--agent-abilities)
9. [Memory System](#9-memory-system)
10. [Advanced - Sub-agents and MCP Servers](#10-advanced--sub-agents-and-mcp-servers)
11. [Settings Worth Knowing](#11-settings-worth-knowing)
12. [Troubleshooting](#12-troubleshooting)
13. [How to Report a Bug](#13-how-to-report-a-bug)

---

## 1. Installation

### Step by step

1. **Download the plugin files** from the author. You need 3 files:
   - `main.js` (~2.3 MB)
   - `manifest.json`
   - `styles.css`

2. **Find the Obsidian plugins folder:**
   - Open Obsidian → Settings → Community Plugins
   - Click the folder icon next to "Installed plugins" (opens `.obsidian/plugins/`)
   - If you don't see the icon: manually navigate to `YourVault/.obsidian/plugins/`

3. **Create the plugin folder:**
   - In the `plugins/` folder, create a new folder named `pkm-assistant`
   - Copy the 3 downloaded files into `pkm-assistant/`

4. **Enable the plugin:**
   - In Obsidian: Settings → Community Plugins
   - Find "PKM Assistant" in the list → toggle it on
   - The plugin should appear in the list without errors

5. **Verify:** In the left ribbon (sidebar with icons), 2 new icons should appear:
   - Chat icon (opens PKM Assistant Chat)
   - Agent icon (opens Agent Manager)

> **Not working?** See: [Troubleshooting](#12-troubleshooting)

---

## 2. Connecting an AI Model

The plugin needs a model to talk to: your ChatGPT plan, an API key from an AI provider, or a model on your computer. **Without one of them, the chat won't work.**

### Option A: Your ChatGPT plan (no API key)

Why: if you already have ChatGPT, your agents can use the same plan. Not every ChatGPT account can do this; if yours cannot, the plugin tells you, and you can use any other option below.

**On a computer:**

1. Settings → PKM Assistant → Połączenie z AI (AI connection)
2. Click **Continue with ChatGPT**. Your browser opens
3. Sign in and allow PKM Assistant to use your plan
4. Go back to Obsidian. The window closes on its own. If it does not, click **Nothing happened? Paste the address** and paste the address from the browser

**On a phone:**

1. Settings → PKM Assistant → Połączenie z AI (AI connection) → **Continue with ChatGPT**
2. Tap **Open the ChatGPT sign-in**, then sign in and allow the use of your plan
3. The browser then shows an error page. This is expected
4. Tap the address bar, copy the whole address and go back to Obsidian
5. Tap **Paste from clipboard**, then **Done**. If you closed the window, tap **Finish signing in** in Settings

**Good to know:**

- You sign in separately on each device.
- After the first sign-in up to three models are switched on. In the same place you can switch models on and off, choose the default one and pick a model for sub-agents.
- On a phone the whole answer appears at once, so a long one can take a minute or two.
- Your plan does not cover semantic search, image generation or speech-to-text. For those add an API key; semantic search also works with a local model.
- When the limit of your plan is used up, a message in the chat says so. **Manage usage** opens your usage page.

### Option B: DeepSeek

Why: Cheap (fraction of Claude/GPT price), good quality, supports reasoning.

1. Sign up at [platform.deepseek.com](https://platform.deepseek.com)
2. Top up your account (min. $2, enough for weeks of testing)
3. Copy your API key
4. In Obsidian: Settings → PKM Assistant → Połączenie z AI (AI connection)
5. Find the "DeepSeek" row (under Cloud Platforms) and paste your key there
6. In the "Modele" (Models) section, select:
   - **Main model:** `deepseek-flash` (thinks and reads images) or `deepseek-v4-pro` (stronger, more expensive, text only)
   - **Sub-agent model:** `deepseek-flash` (cheaper, for background work)

### Option C: Ollama (FREE, local, no internet needed)

Why: Zero cost, privacy, works offline. Requires RAM (min. 8GB for small models).

1. Install [Ollama](https://ollama.ai)
2. In terminal: `ollama pull llama3.1:8b` (or another model)
3. Run Ollama (should listen on `http://localhost:11434`)
4. In Obsidian: Settings → PKM Assistant → Połączenie z AI (AI connection)
5. Under "Local Platforms", find the "Ollama (local)" row and type the server address: `http://localhost:11434` (that's the default - type it even though it also shows as greyed-out placeholder text; an empty field means Ollama won't show up as a model platform). This is a host address, not an API key.
6. In the "Modele" (Models) section, select Ollama as the platform and choose a model

### Option D: Claude (Anthropic)

1. Account at [console.anthropic.com](https://console.anthropic.com)
2. Add credits ($5+)
3. Copy your API key
4. Settings → PKM Assistant → Połączenie z AI (AI connection) → find the "Anthropic (Claude)" row and paste your key there
5. Model: `claude-sonnet-5-5` (good price/quality ratio)

### Option E: OpenAI, Gemini, Groq, OpenRouter, LM Studio, xAI

The plugin supports 10 platforms. Each requires an API key (except ChatGPT and Ollama/LM Studio). "OpenAI" here means an API key, which is paid separately from a ChatGPT plan. Configuration is similar - paste the key, choose a model.

---

## 3. First Chat with Jaskier

1. Click the chat icon in the left ribbon (or `Ctrl+P` → "PKM Assistant: Open chat")
2. You should see a chat window with "Jaskier" at the top
3. Type anything, e.g.: *"Hey, who are you?"*
4. Jaskier should respond - this is your first AI agent in Obsidian!

### What Jaskier can do right away:
- **Read your notes** - "Read my note about..."
- **Search the vault** - "Find notes about topic X"
- **Create notes** - "Write a note about..."
- **Remember** - "Remember that I like coffee" → "What do you know about me?"
- **Plan** - "Create a plan for project X"
- **Delegate** - "Research topic Y" (delegates to a sub-agent)

---

## 4. Interface - What's Where

### Chat Window (left panel)

```
+--------------------------------------+
| [Jaskier x] [+]      [New chat] [...]|  <- Tabs, new chat, conversation menu
+--------------------------------------+
|                                      |
|  Message area                        |  <- Conversation appears here
|  (bubbles, tool calls, thinking)     |
|                                      |
+--------------------------------------+
| Write, / or @                        |  <- Input
| [+] [Model] [Eye] [Shield]  (14%) [>]|  <- One row: add, model, eye, permissions, context, send
+--------------------------------------+
```

### Agent Manager (right sidebar)

Click the agent icon in the ribbon. You'll see:
- **Home screen** - agent cards + sections (communicator, backstage)
- **Agent profile** - click a card → 9 tabs (Overview, Persona, Skills...)
- **Backstage** - templates for skills and sub-agents, MCP connectors

---

## 5. Main Features - How to Use

### 5.1 Chat with AI

Type a message → Enter (or click Send). The agent responds, and you'll see:
- **Message bubbles** - yours (right) and the agent's (left, with crystal avatar)
- **Tool calls** - colored blocks showing what the agent is doing (reading a note, searching, writing...)
- **Thinking blocks** - if the model supports reasoning (DeepSeek Reasoner, Claude), you'll see "Thinking..."

### 5.2 Reading and Writing Notes

The agent has access to your vault through MCP tools:
- **"Read note X"** → `vault_read` - agent reads the file
- **"What's in folder Y?"** → `vault_list` - agent lists files
- **"Write a note about Z"** → `vault_write` - agent creates/edits a file
- **"Delete note X"** → `vault_delete` - agent deletes a file (with confirmation!)
- **"Find notes about topic X"** → `vault_search` - semantic search

> **IMPORTANT:** When writing/deleting, the plugin asks for approval (unless the chat's autonomy is set to YOLO - see section 6).

### 5.3 @ Mentions (referencing notes)

In the message input, type `@` - a dropdown will appear with notes and folders:
- `@note_name` - attaches a reference to the note (path and size), not its content; the agent reads it with the `read` tool when it needs it, or delegates the reading to a sub-agent
- `@folder:name/` - attaches a reference to the folder (path and note count); the agent lists and reads what it needs
- Fuzzy search works (no need to type the full name)
- To put the full text of a file into the message itself, use an attachment (section 5.4) - a chip with the name and size appears before you send

### 5.4 Attachments

- Press **+** below the input → **Add a file or an image**
- Or **drag & drop** a file onto the chat window
- Or **Ctrl+V** to paste an image from clipboard
- Supported: images (PNG/JPG → vision), PDF (text extraction), text files (MD/TXT/JS/JSON...)

### 5.5 Eye (Active Note Awareness)

The **Eye** button below the input:
- **On (default):** Agent sees what you have open in the editor and responds contextually
- **Off:** Agent doesn't know what you're editing

### 5.6 Web Search

The agent can search the internet:
- *"Search the web for latest info about..."*
- Jina (the default provider) works out of the box without a key, rate-limited; add a free Jina API key (configured in Settings) to raise the limit
- Tavily, Brave Search, and Serper.dev each require their own API key

### 5.7 Artifacts (Todo + Plans)

The agent creates interactive widgets in chat:
- **Todo lists** - "Make me a task list for today" → clickable widget with checkboxes
- **Creation plans** - "Plan project X" → numbered steps with subtasks and statuses
- Artifacts are **global** - they survive restarts, agent switches, new sessions
- Your agent's artifacts: **+** below the input → **Artifacts**

### 5.8 Approval System

By default, the agent asks for permission to:
- Write to vault (`vault_write`)
- Delete files (`vault_delete`)
- Search the web

**When it asks** (per chat, under the shield below the input): pick **Never asks** to let the agent act without asking. See section 6. Default autonomy for new chats is configurable in Settings.

---

## 6. Autonomy

Autonomy controls **when the agent asks you before acting** - it does NOT change what the agent is allowed to do (that's Permissions). Three levels:

| Autonomy | Icon | What it does |
|----------|------|--------------|
| **Never asks** (YOLO) | Rocket | Never asks - no approval prompts, no diff previews. Fastest, least safe. |
| **Asks when it matters** (Ask at the edge) | Shield | Asks only for "edge" actions: writing, deleting, web, sending, delegation, MCP, commands, building agents. **Default.** |
| **Asks about everything** | Magnifier | Asks before every tool (except asking you questions). Maximum control. |

Change it: the shield below the input → **When it asks**. The same window has **What is allowed**: ready-made sets and switches saved in the agent. When it asks is per-chat - each tab remembers its own. Even **YOLO never bypasses** No-Go zones, protected files, your whitelist, or the agent's permissions - it only removes the questions.

---

## 7. Agents - Creating and Managing

### Jaskier (built-in)

Jaskier is the default mentor agent. He cannot be deleted (only edited). He knows about:
- Obsidian and PKM
- Creating new agents
- Teaching you how to use the plugin

### Creating a new agent

**Method 1 - through UI:**
1. Agent Manager → "New agent"
2. A blank agent is created instantly - open its profile and fill in: name, emoji, personality (legacy `archetype`/`role` fields are ignored by the runtime)
3. Save → agent ready for chat

**Method 2 - through conversation with Jaskier:**
- *"Jaskier, help me create a new agent for writing blog posts"*
- Jaskier will guide you through the process step by step

### Switching agents

In the chat header: click the agent name → dropdown with list → select another. Each agent has a **separate tab** - you can talk to multiple agents simultaneously!

### Agent profile (9 tabs)

1. **Overview** - hero card: name, emoji/crystal color, description, quick stats
2. **Persona** - a single free-text field defining who the agent is
3. **Skills** - assigned skills by category + connectors (external MCP servers)
4. **Team** - this agent's own sub-agents (tiles, add/edit)
5. **Permissions** - one tool on/off axis, workspace (focus folders / No-Go zones), and when it asks (autonomy + per-tool approval)
6. **Memory** - brain notes, "For now" section, sessions, L1/L2/L3 summaries
7. **Artifacts** - this agent's live plans/todos + which artifact types it may create
8. **Prompt** - Inspector (preview the full system prompt) + Editor (this agent's rules + background texts)
9. **Advanced** - model, temperature, language, memory automation, service actions

---

## 8. Skills - Agent Abilities

Skills are ready-made "recipes" that an agent can execute. Like macros, but intelligent.

### Using a skill

1. Click the skill name in the **skill bar** (below the chat area)
2. If the skill has **pre-questions** - fill out the form
3. The skill's prompt is inserted into the input → send

### The plugin ships no skills

There are no factory/starter skills - there is no skill bar until you create a skill and
assign it to an agent. A few ideas to start from: a daily review, vault organization and
cleanup, turning a loose idea into a note, a weekly summary.

### Creating your own skills

Agent Manager → agent profile → **Skills** tab → "+ new skill from scratch". The recipe is created and assigned to that agent right away. "From template" casts a skill from a Backstage template instead (Backstage itself only stores templates). An agent can help you draft the recipe text in chat, but it does not write skill files for you.

---

## 9. Memory System

Each agent has its own memory:

### brain.md (long-term)
- Agent remembers facts about you: *"User has a dog named Buddy"*
- Automatically extracted from conversations by MemoryExtractor
- Commands: *"Remember that..."*, *"What do you know about me?"*, *"Forget about..."*

### Sessions (short-term)
- Each conversation is a session saved to a file
- Automatically compressed into summaries (L1 = 5 sessions → 1 summary)

### How it works in practice
- Agent **always** sees your brain.md in the system prompt
- Agent **can search** memory semantically (tools: `memory_brain`, `memory_sessions`, `memory_summaries`)

---

## 10. Advanced - Sub-agents and MCP Servers

### Sub-agents (delegating work)

An agent can delegate tasks to sub-agents - specialized versions running on cheaper AI models:

- **Generic worker** - delegating without naming a specific sub-agent runs a built-in "pkm-sub" worker (search/list/read/web search - a cheap, researcher-level toolset). Always available; shown as a read-only card in Backstage.
- Build custom sub-agents yourself with your own tools and instructions (Agent profile → Team, or Backstage → Sub-agents).
- Visible as "Sub-agent working..." blocks in chat.

### MCP Servers (extensible tools)

MCP servers are tool packages that agents can dynamically load:
- **connect_to_server()** - no arguments = catalog, with argument = connect
- Servers live in `.pkm-assistant/mcp-servers/` in your vault
- You can create your own servers (ask Jaskier for help!)

### Extended Thinking

If the model supports reasoning (DeepSeek Reasoner, Claude, Gemini 2.5, etc.):
- Enable in Settings → PKM Assistant → "Show AI thinking"
- "Thinking..." blocks show the model's reasoning process
- Works on all 10 AI platforms

### Model Configuration

Settings → PKM Assistant → Modele (Models):
- **Main model** - for conversation (e.g., DeepSeek Chat, Claude Sonnet)
- **Sub-agent model** - cheaper, for background work (e.g., DeepSeek Chat, Haiku)
- **Embedding model** - for vectors (e.g., Ollama + snowflake-arctic-embed2)

---

## 11. Settings Worth Knowing

Settings → PKM Assistant:

| Setting | Where | What it does |
|---------|-------|-------------|
| **When it asks** | Shield below the chat input | Per-chat: when the agent asks before acting |
| **Model** | Model button below the chat input | Model and thinking effort for this conversation only |
| **Default autonomy** | Advanced | Autonomy level new chats start with |
| **Show AI thinking** | Appearance | Shows "Thinking..." blocks with reasoning |
| **Eye** | Memory | Active note awareness |
| **Prompt Inspector** | Agent Profile → Prompt tab | Preview the FULL system prompt and add rules for this agent |
| **Your rules for all agents** | Settings → PKM Assistant, Agent instructions | Rules every agent gets, on top of the built-in instructions |
| **Crystal Soul** | Appearance | Regenerate color theme |

---

## 12. Troubleshooting

### Plugin doesn't load
- Check that you have 3 files in `.obsidian/plugins/pkm-assistant/` (main.js, manifest.json, styles.css)
- Check your Obsidian version (min. 1.11.0)
- Open console (`Ctrl+Shift+I`) → check for errors (red)

### Chat doesn't respond
- For ChatGPT: check in Settings → PKM Assistant → Połączenie z AI (AI connection) that this device is signed in and that plan use is allowed
- Check the API key in Settings → PKM Assistant → Połączenie z AI (AI connection)
- Check that you selected a model in Settings → PKM Assistant → Modele (Models)
- For Ollama: check that the server is running (`ollama list` in terminal)
- For Ollama: the host field (Połączenie z AI → Local Platforms) can't be empty - Ollama won't show up as a model platform until it has an address (default `http://localhost:11434`)

### Agent "loops" (repeats tools)
- This is a known issue with short prompts on weaker models
- Try a better model (DeepSeek Reasoner, Claude Sonnet)
- Or switch mode to "Conversation" (limits available tools)

### Search doesn't work (vault_search)
- Check if embeddings have been indexed (status bar → "Indexing X/Y")
- Embedding requires Ollama + snowflake-arctic-embed2 (or another provider)
- If no embedding model → fallback to keyword search (lower quality)

### Error "Cannot read property..." / crash
- Open console (`Ctrl+Shift+I`), take a screenshot, send to the author
- Try restarting Obsidian
- Try disabling and re-enabling the plugin

### Build size (~2.3 MB)
- This is normal - it's the plugin's own code (agents, memory, tools, chat, models).
- The old base framework the plugin started from was removed early in the v2 refactor.

---

## 13. How to Report a Bug

Send the author (JDHole) a message with:

1. **What you were doing** - step by step
2. **What happened** - exact description / screenshot
3. **What should have happened** - expected behavior
4. **Console** - `Ctrl+Shift+I` → Console tab → screenshot of red errors
5. **AI model** - which provider and model (e.g., DeepSeek Chat)

### Known issues (don't report these)
- Settings UI overwhelming → we know, improvements planned

---

> **Thank you for testing!** Every piece of feedback is invaluable.
> This plugin is proof that non-coder + AI = something real.
>
> *All code generated by Claude Opus 4.6 via Claude Code (VS Code)*
> *Author: JDHole - vision, prompt engineering, testing*
