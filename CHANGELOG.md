# Changelog

All notable user-facing changes to PKM Assistant are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project
adheres to [Semantic Versioning](https://semver.org/).

## Unreleased

### Added
- Sign in with ChatGPT and let your agents use your own ChatGPT plan, without an API key, on a computer and on a phone. Not every ChatGPT account can do this. You sign in separately on each device, and the sign-in never goes into your vault.
- After the first sign-in up to three models from your account are switched on. In Settings you choose which ones appear in the chat, which one is the default and which one sub-agents use. A default model that already works stays as it is.
- With a ChatGPT model the chat shows "Using ChatGPT plan" above the input, with a link to your usage. When the limit is used up, the sign-in has ended or plan use is not allowed, a tile says what to do. The plugin never switches to another model or to an API key on its own.
- The phone gets the same chat layout as the computer: tabs with a close button, "New chat" and "⋯" always in reach, and one row below the input with add, model, permissions, context, microphone and Send. Nothing scrolls sideways any more.
- On a phone you can pick the model and thinking effort for each conversation, also with `/model`. Every answer shows the model that wrote it, and a line marks where the model changed.
- On a phone the windows for add, model, permissions, context, menu, skill questions and a new agent open as sheets from the bottom. Drag the handle, tap outside or press Back to close them. On Obsidian 1.13 and newer, Back from a sub-list returns to the list first; on 1.11 and 1.12 it closes the whole sheet.
- Answers typed into a skill's questions are kept when you close the window with Esc, Back or the handle. Choose the same skill again in the same conversation and they are still there, until you press Cancel or Use.
- A conversation can have its own model and thinking effort. Type `/model` and part of a name; the change applies from the next message, belongs to that conversation only and is remembered on this device. Compression, note proposals, worker sub-agents without their own model and other sub-agents with no sub-agent model set follow it. When the chosen model becomes unavailable, the plugin says so instead of using another one.
- New chat layout on desktop and tablet. The side toolbar is gone, the conversation takes the whole width, and one row below the input holds everything: add, model, active-note eye, permissions, context, microphone and Send. Send and Stop stay visible at every panel width.
- A model button below the input: pick the model and thinking effort for this conversation. The plugin asks before a conversation that stayed on your computer is sent to a cloud provider.
- Each answer shows the model that wrote it, and a line marks where the model changed.
- The plus lists skills, sub-agents, artifacts and tools with names and short descriptions, and works while the agent is answering.
- One permissions button instead of two shields, with "When it asks" and "What is allowed" in one window that stays open while you choose.
- "Discard the conversation", "Agent profile" and "Settings" in the conversation menu, and a close button on every tab.
- Agent answers remember which provider and model wrote them, also after the conversation is reopened.
- Archiving a conversation can leave the agent a few lines about what is still open and where to start. You see and can edit or reject them in the save window. Each new conversation with that agent gets them at the start, until you archive again.
- Agents use team descriptions to choose a sub-agent. Delegation receipts and the sub-agent panel show who made the choice and the model's reason, when available.
- Public tool provider API v1 for installed Obsidian plugins, including local Android execution, per-agent opt-in, MCP approval gates, cancellation and timeouts.
- Chat, profile and other plugin views keep their look in a separate Obsidian window.
- Read-only plugin providers in MCP settings, agent connector selection, and provider count/IDs in diagnostics.
- "Your rules for all agents" in Settings: rules every agent gets, which take priority over the built-in instructions.
- Links to notes in an agent's answer open the note. A link to a note that does not exist is marked and never creates one.
- "Instruction language" in Settings: agents get their instructions in English by default, because models follow them better and at a lower cost, and still answer in your language.

### Changed
- Agents have new, shorter built-in instructions and tool descriptions. An agent gets instructions only for the tools it has.
- Instruction sections you changed in an earlier version keep working as extra rules under "Your older versions", where you can keep them or switch to the new ones.
- The time and the note you have open travel with your message instead of changing the agent's instructions, so more of a conversation can be reused from the provider's cache.
- An agent has to read a whole note before it replaces it, and a note that changed while you were deciding is not overwritten.
- A vault search that finds nothing tries again with the stem of the first word, and tells the agent what to try next.
- OpenAI with an API key now talks to OpenAI's newer Responses API, so GPT-5 and GPT-6 models work, also with tools. If you never picked an OpenAI model, the default is now `gpt-6.2-sol` instead of `gpt-4o`, which OpenAI turns off on January 14, 2027. A custom server address keeps the old requests. OpenAI models from GPT-5 onward ignore the temperature slider.
- The "API Keys" section in Settings is now called "AI connection" and comes first. Your keys work as before.
- On a phone the active-note eye is a switch in the add window, the permissions icon shows when the agent asks, and the agent's task list is a thin bar above the input that opens and closes with a tap.
- On a phone "Save session", "Close chat", "Summarize chat", "Artifacts" and "Token Context" are gone from the menu: conversations save themselves, tabs have a close button, and the rest is in the add and context windows.
- "Shorten the conversation now" (also `/compress`) always summarizes older messages after one confirmation and says from how many to how many tokens. It no longer pretends to be an emergency.
- The context ring replaces the token counters: percentage, what takes the room, usage of the agent and its sub-agents, and details on request.
- The save window has one "Archive session" button; a clean conversation always follows.
- "Save session" is gone on desktop, because conversations save themselves.
- Chat tabs restored after a restart show the agent and a short local date; the tooltip has the full name and the first words of the conversation.
- The same things have the same names in the chat, the agent profile, settings and notices, and file names and jargon gave way to plain words. "Memory consolidation" is now "Conversation summaries".
- Obsidian notices appear below the chat tabs instead of covering them.

### Fixed
- ChatGPT sign-in and "Manage usage" open in your default browser even when Obsidian's Web viewer is turned on.
- After "Archive and close chat" the same agent can be opened again and starts a new conversation. Before, it showed the archived conversation and refused every message.
- Several chats with the same agent no longer mix. After you archived or discarded one of them, its next messages could end up in the file of another one, and that chat could not be opened or lost its draft.
- After a restart, the work of a sub-agent no longer comes back as an extra answer of your agent, and the model no longer gets it as its own words. Conversations saved by earlier versions are fixed as soon as you open them.
- A sub-agent result that was ready but had not reached your agent before Obsidian closed is no longer lost. After a restart it waits for your next message and arrives once, together with it, so your agent does not start a turn on its own. Archiving adds it to the archive.
- When a conversation cannot take a sub-agent result, for example because another device took the conversation over or the disk is full, the chat says so once instead of filling with error tiles. The result waits and arrives after your next message, once the conversation can be saved on this device again.
- Archiving a conversation while the agent is still answering keeps the work of the sub-agent it stops.
- When you move a conversation to another device and back, a sub-agent result your agent already got there does not arrive again.
- A sub-agent result that waits for your next message still arrives after you rename the agent.
- A sub-agent result added to the archive looks like a sub-agent result when you open the archive again, not like a message you wrote.
- Text left in the input when you archive a conversation no longer comes back in an extra tab after you have sent, changed or deleted it.
- "Chat" on an agent's card stays in the conversation with that agent you already have open, instead of jumping to the first one.
- In conversations saved by 2.5.2 and earlier, an answer stopped while a sub-agent was working is shown once, not twice.
- When an OpenAI API account has no credits left or has reached its spend limit, the error shows right away instead of after three more tries.
- Merging memory notes shows the model whole notes instead of the first 1500 characters, and the originals go to the trash instead of being deleted for good. A note that changed after the suggestion stays. Suggestions that name notes outside the list are dropped, and the window says so.
- When a note from a No-Go folder is open, nothing about it reaches the model, not even its name.
- "Comment to Assistant" and "Send to assistant" refuse a selection from a No-Go folder before you start typing and say where to change No-Go folders. Only an agent with full access still gets it.
- The "Comment to Assistant" window closes only after the chat has taken your comment. Before, the text was lost when the chat was still loading or could not take it. A second tap on a phone no longer sends the comment twice.
- `list` and `search` report the real number of results and say when the list is cut, without giving away files the agent may not see. `read` and `memory_delete` accept memory paths the way the memory index shows them (`brain/note.md`).
- Default models for Gemini, Groq, DeepSeek, OpenRouter and xAI are current ones. Ollama without a chosen model asks you to choose one instead of asking for an API key.
- OpenAI and Groq requests no longer carry the agent name or, for Groq, `reasoning_content`, which these services can reject.
- Gemini and Ollama no longer join two tool calls into one. Ollama says when the conversation does not fit in the context window of the model.
- The response limit fits the model instead of always being 4096, and Settings shows the limit that applies. A cut-off answer says so, and a cut-off tool call is not carried out.
- Image generation with OpenAI and Google uses current models, which you choose in Settings. Stability AI closed its image API, and the plugin says so.
- The first notice after Obsidian starts is shown.
- On a phone, Send and Stop stay on the screen when the task list, attachments and the keyboard are all open, and also when the chat is open in a main tab.
- On a phone the cursor no longer jumps to the input when an answer ends or you switch tabs, so the keyboard stays closed until you tap the input.
- After you decline a write or another action, your next message to that agent makes the plugin ask again, instead of refusing on its own for 15 minutes.
- Memory notes saved with Windows line endings or a byte order mark keep their description and type, instead of showing the file name in the memory index.
- Shortening a conversation no longer rewrites the agent's memory index when the new notes are only waiting for your approval.
- On a computer and a tablet, a conversation opens at its end after a restart and when you come back to its tab, also when images or long answers appear a moment later. If you were reading higher up, you come back to the same message.
- Line breaks in your own messages are visible in the chat bubble on a computer and a tablet. Before, the lines ran together into one.
- A conversation with a deleted agent no longer goes to another agent and its model. It stays open for reading and copying, says that the agent was deleted, and sends, summarizes and saves nothing. A running answer and queued messages stop, and your unsent text stays in the input. The same happens when the agent is deleted on another device.
- Renaming an agent keeps its open conversation. The conversation, its running answer and unsent text move to the new name, also when you rename the agent on another device.
- After Stop, the buttons under the interrupted answer are visible without scrolling, unless you scrolled up yourself.
- When the copy of an agent's memory fails while you delete the agent, no incomplete folder is left in `archive/`.
- Deleting an agent with "Archive memory" stops when the copy fails, instead of deleting the agent anyway.
- Copies of the settings made before a migration (`settings.pre-migration.json`) or from a damaged file (`settings.corrupt-*.json`) can hold API keys. Agents can no longer open them, and the plugin adds them to the vault's `.gitignore`. If your vault is in Git, check whether an older copy was committed.
- Skill and sub-agent templates, the vault map and the copy of an agent's folder are also safe from an interrupted save. When the vault map cannot be saved, a message says why.
- Merging memory notes without a model no longer leaves the technical header of the second note inside the merged one. Its name and description stay as text.
- The agent profile says how many conversations and summaries make one summary at each level. The number is the one from Settings, and both places now show the same.
- An answer interrupted by Stop has buttons to copy it and to generate it again.
- A long address or path in an agent's answer wraps inside the bubble in a narrow chat panel instead of being cut off.
- On a computer, unsent text also survives a crash or a killed Obsidian. It could lose the last minute; now it is at most about two seconds.
- After a restart every conversation asks for permission the way its own agent is set, not the way the default agent is.
- After a restart the chat opens on the tab you left, and the tabs keep their order. Before, a conversation with another agent could be in front, and it was easy to write to the wrong one.
- Closing Obsidian no longer empties a conversation file. A write interrupted by closing, a crash or a killed app leaves the whole previous or the whole new content. This also protects agent memory, agent state and settings.
- Messages waiting in the queue and text you have not sent survive closing the chat panel and Obsidian. They come back to the input of their conversation, in order, and are kept on this device only. Attachments stay when you close the panel; after a restart one sentence says which files to add again.
- A change that arrives from another device while a file is being saved is no longer overwritten. The plugin reads the file again and adds its own change.
- When an interrupted save no longer fits the file, its content is kept as a copy in the backups folder instead of being deleted. An empty conversation whose full content is on another device says so and comes back when you open Obsidian there.
- Agent mail, hand-edited memory notes, sub-agents and skills are also safe from an interrupted save, and a deleted agent, note or message no longer comes back.
- Unsent text for a deleted agent says whose it was, and several unsent texts come back in the order you wrote them. The README describes what is kept on this device.
- Text typed after a command that takes none, for example `/save and something else`, is no longer lost. Nothing runs, the text stays in the input and a message says why.
- A short error can be read in full in a narrow chat panel, without an empty frame under it.
- `/save` says that the conversation was saved, that there is nothing to save, or why it failed.
- "Save and finish" works during the first answer, and with a model on your computer it says that it waits for the current answer before the analysis starts. Waiting is no longer reported as a model that stopped responding.
- A message sent with a text file or PDF shows the file name in its bubble.
- An error before the model wrote anything no longer adds an empty "Partial result of this turn" tile.
- A note mention can be searched with several words, for example `@Meeting notes`.
- Two conversations of one agent started in the same minute have different tab names.
- The compression tile says that the agent also has the last messages above it in full.
- The queue bar shows whole messages, and the buttons in an artifact note no longer touch.
- A conversation file that is already empty no longer disappears without a word. It comes back from a copy when the plugin has one; otherwise one message names the conversation and the file stays untouched.
- Messages sent while the agent is working are no longer lost. Each conversation has its own queue, shown above the input with a button to remove any message. After the answer they go out in the order you sent them, together with their own attachments, and commands run in their place. Stop, archiving, closing the tab and a model error put your messages back into the input. A message prepared by the plugin, for example by an artifact button, is not put there; a notice says what was not sent.
- Stop saves the interrupted answer once. Conversations saved twice by earlier versions show one tile, and the archive keeps every interrupted answer.
- A shortened conversation shows its summary tile when you return to its tab, and stays shortened after a restart instead of being sent to the model in full again.
- A conversation longer than the context window, opened from the agent profile, is summarized once, not at every opening.
- When the model fails while preparing notes for the archive, the save window says so and offers to try again or continue without notes. "No new notes" now always means that the model found nothing to save.
- When the disk refuses a write during an answer and then recovers, the missing messages go to the conversation file with the next write and in the right order, also those that a summary has replaced in the meantime. When the file cannot be completed, a message says so.
- Tool work finished just before Stop stands in the conversation file before your next question, not after it.
- A message that is already in the conversation file is not written there again.
- After two devices change the same conversation, its summary never hides a message it does not cover. In doubt the whole conversation comes back.
- A chat tab closed with its button no longer comes back after a restart. The conversation stays active, and "Open in chat" in the agent profile (Persona, Active sessions) returns to it, together with the text you had not sent, also when it was the last tab.
- A conversation closed here and taken back from another device keeps its tab after a restart.
- After you send a message, the chat always shows it and follows the answer until you scroll up yourself.
- An error about your message is scrolled into view. An error in another tab shows a notice and waits in that tab.
- The line that marks a model change stands above the question the new model answered, also after tools were used.
- Buttons in an artifact note, the refresh button on a pinned artifact and a comment to the assistant from a note no longer replace what you were typing. Your draft, attachments and mentions stay and are not sent with their message. While the agent is answering, the message waits in that conversation's queue, also for the refresh button.
- "Regenerate" no longer replaces what you were typing. It sends the same question again with its own attachments and mentions, and your draft stays in the input. If it fails, the question and the answer stay in the conversation.
- Editing a message no longer loses the draft that was in the input. The draft comes back when you cancel the edit or send the correction.
- A write tile says that a file was written only after it was, and says so when it was not.
- An artifact note that is open when Obsidian starts gets its buttons by itself.
- "Workspace" in the profile and "The whole vault" in the chat permissions show what the agent can really see.
- Token usage of sub-agents counts every sub-agent, including background runs and runs started by other sub-agents. Unknown usage is no longer shown as zero.
- Esc that closes an Obsidian window, menu or suggestion list no longer stops the agent's answer.
- A conversation started with one provider can continue with another: tool call IDs (their length too), leftover reasoning and DeepSeek's thinking history no longer break the request.
- Gemini 3 keeps its thought signatures during tool use.
- A conversation led by a local model asks once before its content goes to a cloud model you did not choose, for example after the default model changed or on another device.
- When a sub-agent result or question waits for your consent to use a cloud model, a message says so.
- Automatic memory consolidation in the cloud skips conversations led by a local model. The manual one tells you how many there are and asks once.
- Compression no longer sends a conversation led by a local model to a cloud summary model you did not agree to. The local model summarizes it, and only when that fails manual compression asks about that cloud model.
- Regenerating an answer or editing a message no longer removes anything when the model is unavailable.
- The silence watchdog and token calibration follow the provider that actually answers, not the global setting, so xAI answers are no longer cut off.
- A slash command typed while the agent is working runs after the turn instead of being sent to the model as text.
- When the summary model does not answer, compression tries the conversation's model.
- Returning to a chat tab no longer shows the conversation twice.
- Stop works at once when compression starts while a message is being sent and the summary model is silent.
- A file that loads slowly and dictated text go to the conversation where you started them, not to the tab you switched to.
- Each chat tab keeps its own unsent text, attachments and `@` mentions.
- A skill with questions adds its text after what you already typed instead of replacing it. Inserting a skill, sub-agent or tool brings the input field back when the to-do list covers it.
- "New chat" asks before it stops an answer in progress. Cancel interrupts nothing.
- Consolidation and "New chat" keep your unsent text, also after Cancel, and a queued message returns to the input when its conversation is archived.
- While a conversation is being archived it takes no messages and starts no answers. A message sent at that moment stays in the input for the new conversation.
- Trying again after a failed archive no longer creates a second copy of the same note.
- Archiving saves the whole conversation first, with deleted messages left out. When the disk refuses, nothing is archived or remembered and the conversation stays in the window.
- Archiving a conversation always starts a clean one in that tab, so the same conversation is no longer saved and remembered twice.
- Memory consolidation reports what really happened: archived, cancelled or failed.
- You get a message when a conversation could not be saved, once per series of errors.
- Closing a chat tab tells you that the conversation is saved and where to find it.
- Opening an artifact from the chat returns to its open tab instead of adding another one.
- The permission icon changes as soon as you pick a permission set.
- Only one compression runs per conversation. Messages added meanwhile stay, and pressing Stop ends it without asking another model.
- Closing the last chat tab starts a fresh session. Pending sub-agent results stay with their original conversation, and sending while a result is reserved preserves the queued message and draft.
- Restored sessions omit incomplete tool exchanges. Memory-save approval shows the destination path and applies to that target.
- External tool approval previews show the complete arguments instead of truncating at 1500 characters.

## 2.4.0 - 2026-10-27

Sub-agents you can follow and continue: see their progress, stop individual runs, and return to
partial work in a later run.

- Fix newly saved sub-agents without a tool list receiving no tools until reload.
- Fix deletion of custom sub-agents and their templates and skill templates on Obsidian 1.14.5.
- Settle background receipts by run ID when result tiles are rendered, preserving reading position.
- User-stopped sub-agent results wait for a later user turn, and thread continuation respects the latest stop.

- Sub-agent strip shows live steps and counts for larger groups, tool chips use readable action labels, and template deletion names the template.
### Added
- U9: queued sub-agent tasks are visible and can be stopped before their run starts.
- S4b: sub-agent result frames use shared outcome labels, identify empty results, preserve work beside errors, and keep unstructured history text as text; interrupted background runs are identified after restart.

- Active chat sessions now store a validated random epoch in their frontmatter without migrating older files.
- Chat turns now carry the session epoch and a trusted user or machine turn kind to tool execution.
- Background sub-agent results with a session epoch return only to a tab with the same session path and epoch.
- Sub-agent threads can continue within the same session, with frozen permissions, bounded transcripts, and lifecycle events.
- Sub-agent thread limits (runs per thread, transcript size, idle time, idle threads per session, context token budget) are configurable.
- Sub-agents hide delegation tools and receive a self-execution instruction at the configured depth limit.
- Sub-agent YAML iteration and tool-result limits are clamped to `LIMIT_SPECS` ceilings.
- Partial sub-agent runs preserve an ordered, masked handoff with effects, the last response, and recent tool results.
- Sub-agent handoff masks configured API keys before shortening tool previews, including runs that end with a synthesis error.
- Sub-agent runs now record their classified outcome, tool effects, and checked target state in the run result and registry.
- The tools module exposes effect descriptions and target checks for built-in and external MCP tool calls.
- Background sub-agent notifications report outcome and completeness, prefer the handoff to the snapshot for partial results, and include effects even when the result is empty.
- Delegation approval masks secrets before shortening the task description and preview.
- Completed run cards show the end reason and completeness, including for empty runs.
- Restored frames no longer present an empty-result message as work or offer continuation of a missing thread.
- A sub-agent tool write no longer starts after the run times out while waiting for approval.
- Closed sub-agent threads are removed when their retained runs are evicted or their session is cleaned up.
- The lead can message, continue, stop, close, and list owned sub-agent threads with `sub_agent`.
- Delegate responses expose reusable thread IDs and preserve them in background acknowledgements.
- Sub-agent thread actions use the delegate permission and approval toggle, with action-specific risk levels.
- Blocking delegate results now use the same result block in live chat and restored history, including partial work and actual duration.
- Background sub-agent results now match chat tabs by session path before falling back to an agent tab.
- Closing a chat tab or chat view now marks sub-agent stops as system initiated.
- `MCPClient.executeToolCall` supports an execution-start callback after its permission and approval gates.
- Ending a chat session closes its sub-agent threads, with running threads closing after their run ends.
- Plugin unload closes all sub-agent threads after requesting that active runs stop.
- Background sub-agent results tell the model which reusable sub ID can receive a follow-up task.
- Approval prompts for delegation now show the sub-agent and task, with a bounded task preview.
- Approval prompts for sub-agent tasks and messages now show the target sub-agent and submitted text.
- Chat now renders blocking `sub_agent` tasks as sub-agent result tiles and other thread actions as status-aware tool chips.
- The sub-agent strip groups thread runs, shows thread states and run details, and supports stopping an individual run.
- The sub-agent strip now shows a two-line chip and a vertical card for every run in an expanded thread, with collapsible steps for completed runs.
- Failed sub-agent runs now show saved partial work separately from the failure reason in the chat strip.
- The sub-agent strip no longer attributes a previous run's effects and missing targets to a newly started run.

### Changed

- Delegate reports success only for runs with `unconfirmed` completeness; incomplete runs preserve partial work, and task lists include completion counts.
- Sub-agent template editing can rename the display name without changing its slug or folder. Both success messages show the saved name, and the editor selects the `sub_worker` model slot for workers, validates iteration limits, and groups advanced settings separately.
- Sub-agent scope guidance now explains that folders are a hard boundary while frontmatter, sections, and pinned notes do not block access.
- Template deletion confirms that existing agent copies remain active and lists copies identified by their `from_template` metadata.

### Fixed

- Continued sub-agent tasks keep the thread's original model when defaults change and refuse a removed model before starting a run.
- Continued worker tasks keep an agent's explicit main model when that model is absent from the library.
- Legacy `mcp:false` migration now disables `sub_agent` with the other delegation tools.
- Delegate ignores model supplied background overrides, preserving the parallel run limit.
- Delegate ignores model supplied continuation fields, so only `sub_agent` can resume an owned thread after the user stops it.
- Sub-agent message approval follows `action` even when an extra `mode` field is supplied.
- Blocking delegate task lists now include reusable `sub_id` values and continuation notes on incomplete results.
- Failed assignment after creating a sub-agent template copy now triggers best-effort cleanup and reports the error; cleanup failures are logged.

## 2.3.3 - 2026-10-19

Current Claude models, honest tool descriptions: the Anthropic provider works with Claude Opus 4.7
and later, Sonnet 5 and 5.5, Haiku 5.5 and Fable again, and the built-in instructions and tool
descriptions tell agents what their tools really do.

### Changed

- Anthropic requests now use the thinking and temperature fields supported by each Claude model family, and the default Anthropic model is Claude Sonnet 5.5.
- The default Anthropic output limit is 16,384 tokens, including adaptive thinking.

### Fixed

- Corrected built-in tool descriptions and prompts to match current access, search, memory, delegation, and file operation behavior in English and Polish.
- A chat turn with available delegates now receives at most one delegation reminder.
- The save-session prompt no longer requests the unused `brain_updates` field.

## 2.3.2 - 2026-10-19

Reads to the end, turns that never hang: agents read long files completely and search code and
data files for exact text, and a stalled or interrupted turn ends within seconds with an honest
partial result.

### Added

- `read` returns long documents page by page (`next_offset`, `has_more`), tied to the file version, so the agent can continue to the end; sub-agents read the same way.
- `search` with `mode: "text"` scans `.js`, `.json` and `.md` files in a folder with a pattern or one exact file, checks access per file and reports a complete, partial or stopped scan.
- A turn stopped by model silence, the tool-round limit, the summary budget or Stop ends with a partial result naming the tools that ran, their results and the reason; a tool result with an uncertain effect ends the turn instead of repeating the action.

### Changed

- The partial result shows the tool-response note only when there are tool results, names both causes when the tool rounds and then the summary budget ran out, and shows JSON results with line breaks and a clipping mark.
- A successful background sub-agent tile uses the success colour instead of error red.
- The stream end diagnostic logs a natural end as completed, a Stop or supersession as aborted and a transport failure as error.
- Releases are checked against a pinned harness commit, and a published release's files can no longer be replaced.

### Fixed

- A sub-agent whose role has no model of its own gets its own instance of the main model, so Stop or a timeout of one sub-agent no longer stops the chat or another sub-agent.
- A memory summary or consolidation stream that goes silent is reported as stalled, never as a success.
- Files the agent may read are no longer refused by the literal text search.
- Removed the `preferred_tools` and `permissions.mcp` settings fields, which never had an effect; older agent profiles that contain them still load.

## 2.3.1 - 2026-09-25

Honest failures and tighter keys: the chat reports what failed instead of claiming success, and
three security promises hold again after the base-layer rewrite.

### Fixed

- Manual compression and the token viewer presets report a failed summary instead of success.
- Attachments that are too many, too large or of an unsupported type show a notice with the reason.
- A refused clipboard write from the selection menu shows an error notice.
- The session save window shows a human sentence (interrupted, timeout, other error) instead of the raw error.
- The `/` trigger popup and its pending timer are closed when a chat tab closes or re-renders; the previous `@` autocomplete is destroyed before a new one is created; the note opener no longer retains a closed view.

### Security

- Provider error bodies and stream error events are redacted by the exact API key used in the request (plain, URL-encoded and `Bearer` forms) and then masked by pattern before they become a normalized error; the pattern mask no longer damages an already redacted token.
- A tool call naming an agent that no longer exists is refused instead of running as the active agent; a call with no agent at all is refused; approval windows are signed with the agent whose permissions were checked.
- The vault `.gitignore` protection compares whole lines and writes entries one after another, logging any entry that fails.

## 2.3.0 - 2026-09-24

Chat without walls of text: one tile for every agent action, bubbles in the speaker's colour, an
agent column with crystals, clickable notes everywhere, text selection with Copy / Add as
context / Quote, and one popup per trigger.

### Changed

- **One tile for every action** (thinking, tool calls, sub-agent results, task list, past
  questions, stream errors, background notifications, artifact cards): human title, status dot,
  details on click, nothing technical in the header; failure is a red icon and a red dot.
- **Bubbles.** Your message spans the full width in your colour from Settings; the agent's reply
  is a bubble in the agent's colour with the crystal and without the name.
- **Agent column with crystals.** The agent's crystal sits next to every tile and bubble, joined
  by a connector line that is redrawn when tiles expand or collapse and while a reply streams.
- **Clickable notes everywhere.** Note names in tiles, mentions, the note-saved line and the
  artifact card open the note in a new main-area tab.
- **Select, copy, quote.** Text in bubbles and tiles can be selected; a selection menu offers
  Copy, Add as context and Quote.
- **Triggers.** `/` opens commands, skills, sub-agents and the tools of external MCP servers;
  `@` opens note suggestions only.
- **Small things.** Typing-indicator dots appear in sequence; a queued message stays visible
  with the task-list panel open; delegation to another agent is dormant.

### Fixed

- Enter inside the `/` popup picked an item and also sent the message.
- The MCP section of the `/` popup listed the agent's built-in tools as if they were servers,
  and picking a server inserted a marker for a tool that does not exist.
- Typing `@` opened two popups at once.
- Quote from the selection menu could leave the caret at the start of the input.

## 2.2.9 - 2026-09-23

Semantic index in a compact binary format, optional memory consolidation, session-scoped write
approval, brain file and artifact statuses in the interface language.

### Changed

- **Semantic index v2.** The index is stored as a small meta file plus immutable Float32 segments
  instead of one JSON dump rewritten on every edit. A save after an edit writes only the changed
  notes; segments are compacted when they pile up. On a real 5,200-note vault the files shrink
  from about 122 MB to about 22 MB and the save after an edit drops from over a second to a few
  milliseconds. The old index migrates itself on first start; the old file is deleted only after
  the new one has been written and read back.
- **Automatic memory consolidation is off by default.** Two switches (sessions and summaries,
  brain notes), threshold controls in Settings, and a declined proposal resets the counter.
- **New brain files are born in the interface language** and parsers know both Polish and English
  headings; artifact types created under English have English statuses.
- **The plugin no longer builds code from text at runtime.** Checking a result an external MCP
  server sends back now uses a small library (MIT license) instead of the previous one, which
  compiled a piece of JavaScript on the fly for every check. The bundled plugin is about 120 KB
  smaller as a result.
- **Factory texts and prompts use plain hyphens instead of dashes.** Interface strings, prompt
  skeletons, the built-in persona and other factory-written text no longer contain em or en
  dashes.

### Added

- **Remember write approval for this session** checkbox in the approval and diff dialogs.
- **Embedding request timeout** field in Settings → Models → Embedding.
- Notices when the index is migrated, rebuilt after a model or vector-size change, or found
  corrupt; the self-test reports the last such event.

### Fixed

- A change of the embedding vector size no longer makes the indexer retry forever; a wrong API
  key or model name ends the scan with a visible error instead of rescanning the vault in a loop.
- Concurrent writes to the same file from one model turn no longer overwrite each other.
- A first scan that fails half-way no longer retries on a partially filled index.

### Removed

- **The dead `preferred_tools` agent field.** It had no effect since the tool cluster rewrite
  (2.2.6) and no editor in the agent profile; it is no longer tracked or written to a profile
  export. The `default_permissions.mcp` permission switch, dead for the same reason, was
  already absent from the profile's permission toggles. Existing agent YAML files with either
  field keep loading unchanged.

Downgrade warning: after the index migration, 2.2.8 or older rebuilds the index from scratch.

## 2.2.8 - 2026-09-20

Memory first, no bundled skills.

### Changed

- **`search` without a scope looks in the calling agent's memory**; user notes need an explicit
  `scope: "vault"`. Sub-agents, agents without the memory permission and agents without memory
  still default to the vault. A result from the default scope carries a `scope_hint`.
- **No starter skills.** A fresh vault gets no skill files and the built-in agent starts with no
  skills assigned; Backstage templates are unchanged.
- Jaskier's persona and the chat welcome hint no longer promise things that are not there; the
  quick start describes where a skill is actually created.

## 2.2.7 - 2026-09-19

Maintenance release: empty team for a new agent and interface-language leftovers.

### Changed

- **A new agent starts with an empty team.** The automatic "prep" sub-agent is gone.

### Fixed

- Built-in MCP server descriptions, the image tools, the save-session review window, artifact
  statuses in the note block, agent profile and `@` picker, and memory note types in the
  consolidation review follow the interface language.
- "What's new" always ends with the author's note; the Filesystem preset shows a `<PATH>` placeholder.

## 2.2.6 - 2026-09-17

Nine bug fixes from the post-release review, no new features.

### Fixed

- **Restarting Obsidian no longer loses tool calls from the restored chat.** The active session
  file (format v3) keeps `tool_call_id` and `tool_calls`, so restored tool results are no longer
  dropped as orphans. An empty tool result is restored too.
- **Session secrets stay out of the log file.** `cookie` / `set-cookie` (also camelCase) are
  masked by the field-name mask like API keys.
- **Artifacts with a numeric `pkm-artefakt` id** are found by the registry, the disk fallback
  and the read tool.
- **"Export profile"** copies YAML instead of `[object Object]`.
- **Regenerating a message with an attachment** pastes its text instead of `[object Object]`.
- **A new chat clears the todo panel** and removes the discarded session's todo file.
- **Token counter** no longer throws for an agent without a model.
- **Sidebar views and artifact summon** route async failures to the friendly error path.
- **Brain shard** in the agent presentation shows the brain note count; a new agent shows 0 and stays dim.

Known limits: `preferred_tools` and `default_permissions.mcp` are legacy fields with no effect.

Downgrade warning: do not open 2.2.6 active sessions with an older build; archive or discard
them first (see `modules/memory/CLAUDE.md`).

## 2.2.5 - 2026-09-13

The whole first session follows the interface language: an English user no longer meets
Polish in the built-in agent, the artifact templates or the system prompt. Polish users see
exactly what they saw before.

### Fixed

- **Jaskier, the built-in agent, speaks the interface language.** English persona by default,
  Polish when the interface language is Polish; your overrides file is untouched.
- **Factory artifact templates follow the interface language.** New vaults get English section
  names (Goal / Steps / Risks and assumptions / User notes; Content; TL;DR / Findings / Blind
  spots / Sources). An untouched factory template is switched on the next start; edited ones are
  left alone. Type ids, statuses and frontmatter keys are unchanged.
- **Prompt rules and factory work prompts** (save session, archive, summaries, compression) and the sub-agent frame prompt are
  English for English users; your own prompt overrides still win.
- **Renaming a freshly created agent** removes the old YAML file and the sidebar keeps showing
  the agent instead of "Agent not found".
- Command palette entries are named "PKM Assistant: Chat" and "PKM Assistant: What's new";
  the first-run banner, sub-agent editor labels and model-settings descriptions are translated;
  a "{{count}}" placeholder no longer leaks into a chat notice.

Known limits: `brain.md` keeps its section headings; the `<agent>-prep` sub-agent keeps the
name it got at creation.

Never picked a language? The plugin has always used English for its interface, and from 2.2.5
Jaskier, the templates and the prompts follow it too. To keep everything Polish, set Settings →
PKM Assistant → Appearance → Language to Polski.

Upgrade notes: no migration, no settings changes. Untouched factory artifact templates may be
rewritten in the interface language.

## 2.2.4 - 2026-09-13

A small follow-up to 2.2.3 for the community catalogue: settings and first-run messages
follow the interface language everywhere. Behaviour is otherwise identical to 2.2.3.

### Fixed

- **Settings navigation follows the interface language.** The section labels Models, Memory,
  Limits, Advanced, API Keys and Information were shown in Polish regardless of the language
  setting; they now use the built-in translations.
- **First-run messages are translated.** The welcome notice for new users, the "embedding
  provider not configured" notice and the retired Connections command use the interface language.
- **API key rows keep their platform names in a narrow settings pane.** The key field wraps
  below the label instead of squeezing the name out of view.

Upgrade notes: no migration. Settings and agent files are untouched.

## 2.2.3 - 2026-09-12

A maintenance release prepared for the community catalogue review. The sources pass the
catalogue's static checks without warnings; behaviour matches 2.2.2 apart from the fixes below.

### Fixed

- **Manual notes in the "Current" section of an agent's brain file survive memory saves.**
  Previously every memory save rebuilt the file and dropped what you had written there.
- **Custom configuration folders are respected.** Access rules and the plugin folder
  migration use the configuration folder Obsidian reports instead of assuming `.obsidian`.
- **The log file keeps the full details of a failed model request** (error code, HTTP status,
  provider details), not only the message.

### Changed

- Sidebar and chat crystal animations use transforms instead of clip paths; same shapes,
  rendered on every Obsidian build.
- Less console output: only debug, warning and error messages are logged.

Upgrade notes: no migration. Settings and agent files are untouched.

## 2.2.2 - 2026-09-09

A source-hygiene release before the community catalogue listing. No functional changes
apart from the renamed backup file listed below.

### Changed

- **Source comments and developer documentation describe the current behaviour only.**
  Internal audit and sprint identifiers, dates and references to planning documents that
  never lived in this repository are gone; the reasoning behind each decision stays.
- **Changelog and release notes are in English** and list only what a user can notice.
- **The settings backup written before the first save after an upgrade is now
  `.pkm-assistant/settings.pre-migration.json`.** An older backup under the previous name,
  if present, is left untouched.
- A few interface texts and one on-disk marker file lost stray internal references.

Upgrade notes: no migration. Settings and agent files are untouched.

## 2.2.1 - 2026-09-07

A housekeeping release for the Obsidian community plugin catalogue. No new features: the
plugin does exactly what 2.2.0 does, but it follows the catalogue policies, ships fewer
dependencies and is built and signed by CI.

### Changed

- **Releases are built by GitHub Actions.** The release files (`main.js`, `manifest.json`,
  `styles.css`) are built on GitHub from exactly the tagged commit and signed with a build
  provenance attestation, so anyone can verify that the download matches the sources. A
  release now contains only those three files.
- **Fewer dependencies.** YAML is read and written with Obsidian's built-in functions
  instead of a bundled library, several development packages were dropped, and three known
  vulnerabilities in the MCP SDK server dependencies were closed.
- **Internal tidy-up with no change in behaviour.** Timers and window access go through a
  single place, promises are no longer left unhandled, and unused variables are gone.
- **The README now describes what the plugin does outside your vault:** which services it
  talks to, when it starts a local process, the single file it reads outside the vault, and
  when it touches the clipboard.

### Removed

- **Unused code that could disable and re-enable the plugin from inside itself.** Obsidian's
  plugin policies forbid this outright. A permanent test now guards against it coming back,
  together with a ban on `eval` / `new Function` and on reaching for `globalThis`.

Upgrade notes: no migration. Settings and agent files are untouched.

## 2.2.0 - 2026-09-06

The plugin is now called PKM Assistant everywhere (`pkm-assistant`), it stopped promising
things it did not do, and it lost a third of its weight.

### Added

- **External MCP server client on the real protocol** (stdio and HTTP), replacing the old
  runner that executed custom JavaScript from the vault. In Settings: a preview of the
  server's tool list *before* you save the configuration, an on/off switch per server,
  ready-made presets for five popular servers (filesystem, github, memory, fetch, blender),
  an *Import from Claude Desktop* window that reads existing server definitions, and a
  readable message on a 401 response instead of an opaque failure.
- **Agent mail v3.** Every message is its own file in the mailbox, with three simple actions
  (send / list / read), the option to hide an agent from the mail system, cleanup of read
  messages one by one or in bulk, and a global switch in Settings -> Advanced (on by default).
- **Deep Research.** Two skill templates that build an in-depth research report; the result
  is saved as a new "report" document type in your vault.
- **Sub-agent runs panel.** A sidebar tab (plus a Home tile with a counter) showing running,
  pending and finished sub-agent jobs, with expandable steps and a Stop button for each. You
  can send a running sub-agent an extra message while it works.
- **Three new tabs in the agent backstage:** Skills, Sub-agents and Connectors - a store for
  your own skill templates and sub-agents, including a global sub-agent for delegated tasks.
- **Memory pulse** - a window showing live progress of memory consolidation, plus a refreshed
  indicator for archived sessions.
- **Stronger web search:** summarising fetched pages with a cheaper model while keeping
  verbatim source quotes, daily and monthly search usage counters, an allowed/blocked domain
  filter, and PDF support when reading pages.
- **New windows in the agent profile:** a persona starter-prompt generator (role, tone and
  rules, live preview, result inserted into the Personality field), a *Brain entry log* card
  with the last 50 real changes to durable memory, and a panel of active sessions with quick
  access to the conversation file.
- **Retention for the memory session archive** - a number of days and a maximum number of
  files (no limit by default). Sessions not yet covered by a summary are never deleted,
  whatever the settings say.
- **Generate artifact Bases view command** - creates a `.base` file with ready-made table
  views (All / Open) for the artifacts folder, using Obsidian's native Bases feature.
- **A holding area for rescued memory.** Fragments cut out when a conversation is compacted
  land in a durable holding area and are offered for review in the session save window
  instead of disappearing for good.
- **A global timeout for a single model call in chat** (Settings -> Limits, can be turned
  off) as a last line of defence against a conversation that hangs forever.
- **Artifact types assigned to an agent are enforced** when a new artifact is created:
  creating a disallowed type fails with a readable refusal instead of being silently ignored.

### Changed

- **The core layer was rebuilt from scratch.** HTTP and streaming transport (fetch with
  SSE/NDJSON, no more XMLHttpRequest), the plugin runtime (start-up, hardened settings,
  notices, status bar), nine chat model providers and four embedding providers were written
  from the ground up against written-down behaviours and tests. Settings keys inherited from
  the earlier code base are rewritten automatically to the plugin's own keys
  (`pkmAssistant.chat.*`, `pkmAssistant.embedding.*`, `pkmAssistant.notices.*`): platform,
  models, hosts, API keys and the embedding model all carry over at start-up, and a backup
  copy of the previous settings file is written before the first save in the new shape. Dead
  keys from years back are deleted.
- **The plugin identifier and name are now `pkm-assistant`** across the plugin folder,
  settings, logs and CSS classes. Data, API keys and settings migrate automatically on first
  start - see Upgrade notes below.
- **Settings live in your vault** at `.pkm-assistant/settings.json`.
- **Command names in the palette no longer repeat the plugin name** (Open chat, Random note,
  Open agent panel, Self-test, Generate artifact Bases view). Obsidian adds the plugin name
  itself. Hotkeys keep working, because the command ids did not change.
- **The minimum required Obsidian version is now 1.11.0** (previously declared as 1.2.3 even
  though the plugin already used newer API) - an honest declaration instead of a silent risk
  on older versions.
- **One name for the helper:** it is *Sub-agent* everywhere in the interface.
- **Delegating a task to a sub-agent always runs in the background.** The chat gets an
  immediate confirmation instead of freezing until the run ends, and the result comes back as
  an automatic turn once it is ready. The default budget of consecutive automatic turns after
  sub-agent tasks went up from 5 to 10, so sending out several tasks at once no longer
  exhausts it immediately.
- **Higher sub-agent limits so work is not cut in half:** prompt budget, delegation context,
  iteration count (worker 12 to 25), total run time (up to 900 s), time to write the final
  summary (45 s to 120 s) and result length (15k to 60k characters, configurable, can be
  switched off). All of it in Settings -> Limits.
- **Two built-in sub-agent profiles** in the delegation tool: a fast, cheap *explorer*
  (read-only) and a *worker* (full permissions and a model in the main agent's class). Your
  own sub-agent with the same name takes precedence.
- **A tool step in the sub-agent run view shows the concrete detail** (which file, which
  query), and expanding a row reveals the delegated task and a frame with the result (errors
  in red) - no more "something is happening but you cannot tell what".
- **One mechanism for the Thinking block** across LM Studio, Groq, custom OpenAI-compatible
  endpoints and OpenRouter.
- **The bottom bar of the chat holds two views in one place:** the input field and the agent's
  task list. It switches automatically as the list appears or disappears, the switch shows a
  counter of completed tasks, and the bar reserves exactly as much room as it needs, so it
  stops covering message content.
- **Clicking an artifact row no longer sends a state snapshot to the agent.** It pins the
  artifact and opens the note in a new tab. Sending the state by hand still works from the
  button in the note or the refresh icon on the chip.
- **Agent memory session files are versioned in the vault's git repository again**, so they
  travel between machines. Any secrets in session content are masked at write time.
- **Internal cleanup with no change in behaviour:** the whole source moved to TypeScript in
  strict mode, imports between modules were untangled, dead code and unused CSS rules were
  removed, inline styles became CSS classes, and the translation files were tidied (unused
  keys removed, missing ones translated).

### Fixed

- **The microphone (speech to text) sees your Groq / OpenAI / Gemini key again.** After
  entering a key in Settings, recording ended with "No API key", because the microphone
  button looked in an old location instead of the same key pool the chat uses. The
  missing-key message now tells you to enter it in Settings instead of quoting an internal
  field name.
- **No more false "a new version is available".** The version comparison that announced an
  update on every start was fixed, and then the whole GitHub update check was removed - see
  Removed.
- **Conversations no longer hang forever.** A turn that froze because the model stopped
  responding mid-generation is fixed, a sub-agent stuck on a dead stream has its own silence
  watchdog (not confused with a model that is simply slow), and opening a new chat session no
  longer kills a running conversation in another tab.
- **Stop really interrupts generation**, including while a tool is running and when the chat
  panel is closed. An interrupted turn could previously come back to life or finish anyway.
- **The final agent message refreshes correctly** once the answer ends: no visible rollback of
  the Thinking block and no leftover hallucinated tool markers.
- **Thinking is back where it was missing:** Ollama (qwen3, deepseek-r1) lost the model's
  internal reasoning, and the `<think>` marker parser in LM Studio and Ollama deleted the rest
  of the answer when the marker was truncated at the end.
- **DeepSeek no longer truncates its own answer** on a fragment of content that looks like an
  end-of-stream marker. A rare collision of tool call identifiers (several calls in the same
  millisecond) was fixed too.
- **Active memory sessions stopped disappearing.** Closing the chat tab waits for the write to
  finish, autosave appends only the missing tail instead of overwriting the whole file
  (previously, after the context window was compacted, it could permanently cut the history
  down to the summary alone), and crash recovery reads the new file format correctly.
- **The memory archive tells the truth:** corrected session save date, restored summary status
  badge, a consolidation counter that no longer shows a false threshold for an archive smaller
  than one batch, and the save-session command no longer leaves an invalid session path
  attached to the tab.
- **Memory consolidation respects your manual edits.** Sections you added by hand to
  `brain.md` stopped vanishing on save (they stay in the file, moved below the generated
  content), your edits survive consolidation, the progress window leaves nothing behind when
  closed, an "in progress" state is recognised as a still-running pass, and Cancel simply
  stops the operation instead of pretending the stream hung. The emergency memory dump now
  writes the real note content instead of an empty file.
- **The memory migrator from format v2 to v3 was rewritten:** it counts every section and
  every paragraph of the old file (no more sentences cut in half or fragments lost), notes
  with colliding names get a unique suffix instead of overwriting an existing file, and Cancel
  in the migration window really cancels.
- **Settings and API keys survive degraded disk reads.** The plugin will not overwrite the
  settings backup with corrupted content (which used to cost you settings and keys on
  restart), and start-up will not write defaults over your file. Reads of memory and session
  files on cloud-synchronised drives are no longer mistaken for "file does not exist".
- **Agent profile permissions finally work.** The four switches (reading and editing notes,
  creating and deleting files) were saved but never checked. The Safe / Standard / Full
  presets no longer change the "assigned folders only" mode, where picking *Full* could
  paradoxically narrow the agent down to a folder whitelist.
- **Artifacts keep their structure.** A model inserting an extra section heading in the body
  no longer orphans the original section - the attempt is rejected with a readable error;
  heading recognition works for both Markdown styles; the interactive artifact block
  (Approve / Reject) works only in the artifact's own note, not in a copy; and the missing
  "blind spots" section was added to the report template.
- **A tool failure is visible and consistent:** the status in the bubble, the "open the saved
  file" link and the conversation history all agree on whether the operation actually
  succeeded. A failed sub-agent task no longer disappears from restored history, and a model
  error inside a sub-agent (a wrong API key, say) gives a red error frame instead of a false
  green "done".
- **Sub-agents do not lose their work when they run out of time** just before writing the
  summary: they get one extra window to finish, and an interrupted run returns a condensed
  digest of what it gathered instead of an empty placeholder. Parallel sub-agents under the
  same label are now distinguishable.
- **Disabling or updating the plugin stops running sub-agent tasks.** They could previously
  keep grinding for up to 30 minutes after the plugin was turned off.
- **Skills:** deleting a skill by name or by technical identifier removes the whole folder (no
  leftovers on disk), and a skill's intake questions are no longer lost when it is reloaded.
- **Agent mail:** missing translations were added (you see the message instead of a bare key),
  and a failed mailbox read is reported as an error instead of falsely marking the message as
  read.
- **Counters finally count the right thing.** The token preview shows one consistent number
  for context window usage, tokens recovered from the model cache are shown separately instead
  of hidden, the Sub-agent tab no longer shows zero despite real usage, labels are translated,
  and usage data from Anthropic models is not lost. LLM costs now include the single call
  behind the save-session command and real token usage for DeepSeek and OpenAI-style
  platforms.
- **Semantic search over your notes is sturdier:** the index status shows the real document
  count and tells an empty index apart from an error, the index no longer locks up for the
  whole session after an embedding provider failure, and notes rejected by a rate limit are
  retried instead of being marked permanently unprocessed.
- **Polish command names reach the command palette.** Commands registered before the plugin
  set the language, so the palette showed English names even with a Polish interface.
- **Confirmation dialogs look like the rest of Obsidian**, not like a browser popup: closing a
  session, deleting a skill or a sub-agent and removing an external MCP server all ask through
  the same modal window as everything else.
- **Interface details:** the mail cleanup and open-session windows got their missing styles,
  the Triggers tab in the sidebar finds an open chat again, tool hints in the chat list the
  tools that are actually available, saving an agent profile no longer overwrites the model
  field or loses the chosen language, text with a dollar sign in a substituted value renders
  correctly, memory notes no longer carry stray English label sentences, and an empty but
  valid search response is no longer taken for an unreadable binary file.
- **Parallel writes of todo lists and other files in the same turn** no longer overwrite one
  another.
- **The token preview marks estimates as approximate** when the model provider returned no
  real usage data, so the numbers are no longer presented as a certainty they are not.
- **Overrides of the built-in agent save only the real difference** from the factory template
  rather than its whole configuration, so the override file in your vault stays small and
  readable even after a small tweak.

### Removed

- **The GitHub update check.** The plugin no longer polls api.github.com every three hours
  looking for a new version; updates arrive through Obsidian's community plugin catalogue or
  through BRAT, just like installation did. After a version bump you still get the local
  "what's new" window with the release notes, with no network traffic at all.
- **ComfyUI in full** - the generation preview and the bundled workflows. Image generation
  stays available through cloud providers.
- **The sandbox that executed custom JavaScript for MCP servers**, replaced by the real MCP
  protocol over external processes and services.
- **Project Hub in agent mail** (projects, threads, briefs and their 12 tools), replaced by
  three simple mail tools.
- **The "who can write to me" field (`can_message`)** in the agent definition. Every agent can
  write to every agent; the restriction never worked as an access list anyway.
- **The blanket "MCP tools" switch in the agent profile.** Access to external servers is set
  per server.
- **The "leave as draft" option when closing a chat session.** There had been no way back to a
  saved draft for a long time, so it only wrote files nothing ever returned to. *Archive* and
  *Discard* remain.
- **The duplicate "Summarize summaries" button in the agent profile.** One *Summarize
  conversations* button remains (both did the same thing), with a description that covers the
  whole L1 to L2 to L3 consolidation.
- **Dead fields and settings with no effect:** the master/minion instruction overrides in the
  agent profile, "keep last sessions after L1", the L3 threshold, the brief prompt, and
  leftovers of the old v2 settings panel.

### Security

- **External MCP servers are under control:** a new server needs explicit consent before its
  first tool call (with an "always allow" option per tool), the consent dialog shows the full
  call arguments, you can preview the server's tool list before saving the configuration, and
  a kill switch per server hides its tools without deleting the configuration.
- **File paths are compared in one consistent form at every stage of a permission check**,
  which closes ways around forbidden zones and protected files through different spellings of
  the same path (`./`, double character encoding, letter case differences on Windows and
  macOS).
- **A disabled tool is really blocked** when something tries to use it, not merely hidden from
  the list. Write, delete and create actions with an empty "target" field are rejected instead
  of slipping through without a consent prompt.
- **Content from notes, agent memory and tool results is uniformly marked in the prompt as
  data, not instructions**, so the model cannot be fooled by a heading or a command smuggled
  into note text. Text generated by the agent itself does not get the privileges of a message
  written by a human (it will not fire a `/` command or a skill trigger unasked), and a web
  address suggested by the model is not treated as a link you trusted.
- **Reading web pages (`web_read`) has its own separate consent window.** It used to share one
  with the search tool, so a single approval quietly unlocked fetching arbitrary addresses.
- **Background work started from a chat tab uses the memory, model and autonomy mode of the
  agent that ordered it**, not of whichever agent happens to be on screen, closing a leak of
  data and permissions between agents.
- **Delegation is hard-limited:** a depth limit for further delegation (no further delegation
  by default, up to three levels in Settings), a ceiling of five parallel tasks per call, an
  enforced folder scope for the sub-agent, and inheritance of the intersection of parent and
  child permissions. A sub-agent with a narrow scope could previously hand a further
  delegation full access to the vault.
- **Agent mail resists spam loops:** a limit of 20 messages per 10 minutes between the same
  pair of agents, and a bounce counter in a reply chain (after three hand-offs the agent is
  told to break the loop and hand the matter back to you). Sending and its limits behave
  correctly under many parallel sends.
- **API keys are masked in logs by field name, not only by recognised format**, which covers
  OpenRouter, Groq, xAI and the newer OpenAI key format. Errors returned by sub-agents and a
  failed model response stream (a DNS or proxy error, for instance) are masked too; the latter
  could write a key into the error message.
- **Saving settings is protected** against a failed write wiping the existing contents of the
  settings file.
- **Image generation and adding text to an image run the full permission check on the source
  file too.** An agent with access to a public folder could previously copy a file out of a
  forbidden one this way. Artifact field content goes through the same content filter as the
  rest of the artifact.
- **An agent in "assigned folders only" mode got web search, page fetching, mail and
  delegation back.** A bug rejected every such call as "outside the workspace" even though it
  involved no vault path at all.
- **Fail-closed where things used to half-work:** rebuilding the search index, the skin change
  cycle, reading the agent mailbox and the memory inspector now refuse openly instead of
  quietly continuing on incomplete data. Renaming an agent is resilient to errors
  mid-operation: it neither deletes memory under the old name nor takes over someone else's
  mailbox.
- **An agent access policy is now enforced**, limiting what an agent actually reaches for in
  the vault.
- **13 XSS holes in the interface were fixed**, including code injection through a tool name
  coming from an external MCP server.
- **Dependencies:** vulnerabilities patched in `js-yaml` (an old version with an unsafe default
  loading mode, so a crafted note header could potentially execute code) and in `fast-uri`.
  The version release script no longer prints a GitHub token to the console on error.

### Performance

- **Plugin start-up went from about 8 seconds to a fraction of a second.** First by cutting
  two hard-coded, unjustified start-up delays inherited from the earlier code base (about 8 s
  to about 0.2 s), then by further polishing (176 ms to 52 ms under production conditions).
- **The plugin slimmed down from 3.0 MB to 2.16 MB.**
- **Note mention suggestions after typing `@`** are far faster; every keystroke used to search
  the entire vault from scratch.
- **The artifact list in the chat** is no longer rebuilt from a full vault scan on every turn.
- **Searching agent memory is noticeably faster** (a capped number of candidates per query),
  and memory consolidation (L1/L2/L3) reads from disk once instead of repeatedly when there
  are many sessions.
- **The session file is appended to** rather than rewritten in full on every change.
- **Answer text is throttled while streaming** instead of repainted on every frame, which
  makes scrolling smoother during long answers.
- **The agent mail sidebar** refreshes mailbox headers from cached data instead of reading
  every mail file on each render.
- **The register of addresses fetched by `web_read` has a ceiling** (2000 entries); past that
  the oldest address is dropped, so the list cannot grow without bound in long sessions.

### Upgrade notes

- **The plugin identifier changed.** Settings, API keys and data migrate automatically the
  first time the new version starts: the settings namespace is repointed along with the key
  vault references, and the plugin's data file is copied into the new plugin folder. Nothing
  has to be retyped by hand. After the update:
  - **Hotkeys have to be assigned again.** Obsidian stores them as
    `<plugin-id>:<command-id>`, and both halves changed.
  - **The plugin list may show two "PKM Assistant" entries** (the old, inactive one and the
    new one). This is harmless.
  - **Delete the old plugin folder by hand** once you have confirmed the new version works.
    The plugin does not remove it.
- **Settings move into the vault** at `.pkm-assistant/settings.json`. Nothing to do by hand.
- **After the removal of Project Hub, the old agent mail files** (projects, threads, briefs and
  the old `inbox_<agent>.md` mailbox format) stay in your vault unused. The plugin neither sees
  nor deletes them; remove them yourself if you want to.

### Known limitations

- **Desktop only.** The plugin is marked desktop-only and will not start on a phone. Semantic
  indexing in particular is desktop-first.
- **API keys sit in plain text in `.pkm-assistant/settings.json`**, that is, inside your vault,
  until you turn on the secure store (AES-GCM encryption with a master password). The file is
  added to the vault's `.gitignore` automatically, but synchronisation services replicate it
  along with the vault.

## 2.1.0 - 2026-07-21

No new features outside the core: this release is about the plugin no longer pretending. What
it promises, it actually does.

### Added

- **Semantic vault search that genuinely works.** A meaning-based index of the vault is built
  at start-up, follows changes as they happen, and is kept on disk, so a restart does not
  recompute it. Status and a *Re-index* button live in Settings. Desktop-first: on a phone you
  get an honest message instead of a silent failure. Agent memories and No-Go zones are hard
  excluded from the index.
- **All agent limits in one place**, editable in Settings -> Limits.
- **Diagnostics:** a plugin log written to a file, plus a self-test command with a health
  report.

### Changed

- **The plugin slimmed down from 8.35 MB to 3.0 MB.** Token counters show real usage reported
  by the API, and estimates are honestly marked as approximate and calibrate themselves.
- **The tool loop has a real hard stop:** the last round runs without tools, so the model has
  to answer in text. Tool results are trimmed before they can blow up the context.
- **Agent mail was put to sleep behind a kill switch** for the duration of the rework. Data was
  left untouched; bringing it back is a single flag.
- **ESLint enforces module boundaries**, and the project documentation was reviewed for
  freshness so it tells the truth about the state of the code.

### Removed

- **Dead code:** the Cohere provider, old tools and legacy formats.

### Security

- **Fail-closed in the places that matter.** An agent with a missing or broken tool whitelist
  gets the minimal set of tools, not all of them, and a sub-agent cannot run a tool outside the
  intersection of permissions by any route.
- **`web_read` only fetches addresses of known origin** - a search result, or a link you gave
  it yourself.
- **`.pkm-assistant/` is out of reach of the vault tools.**
- **Parallel memory writes no longer overwrite one another** (one queue per file).
- **An XSS hole in the model settings was fixed**, and you now get a warning when API keys are
  stored unencrypted.

## 2.0.0 - 2026-05-17

The stable release of the v2 line.

### Added

- **Memory v3:** a short brain index plus durable memory notes, a live session file and a
  session archive, with consolidation driven by the model rather than by hard-coded rules.
- **Sub-agents** with core roles, inline triggers, `@` and `/` popups and a sidebar trigger
  tab.
- **Agent mail**, replacing the older messaging module.
- **Artifacts v2** and a registry of slash commands.
- **Prompt caching** for Anthropic, OpenAI, xAI and Ollama, with cache telemetry in the
  interface.
- **Token context viewer** with a breakdown per category and per model.
- **Plugin skins:** Default, Crystal Soul and a custom option.
- **Rebuilt settings and agent backstage**, with skills split per profile.
- **Semantic retrieval on Orama**, replacing the previous embedding stack.
- **MCP:** built-in and user servers separated, permissions per agent and per role, server
  templates and a settings interface.
- **Roles v2** defined in YAML.

### Changed

- **A security pass** brought stronger path sanitisation, secrets stored behind a master
  password and secret masking in logs.

### Removed

- **The old base runtime and the connections panel.**
- **`plan_action`** - use plan review, idea review or the chat todo tool instead.
- **The legacy `minion` / `master` role names**, replaced by researcher and strategist.
- **The onboarding wizard**, deferred to a later version.

Upgrade notes: settings from 1.x are migrated automatically on first start.

## 2.0.0-rc.1 - 2026-05-09

Release candidate for 2.0.0. Same scope as the 2.0.0 entry above, minus Memory v3 and the
fixes that came with it.

## 1.2.1 - 2026-03-25

First public release, installable from GitHub Releases and through BRAT.

### Added

- **Multi-modal support:** vision input, image generation across seven platforms, and speech
  to text across six platforms.
- **Bilingual interface** (Polish and English) with roughly 1000 translation keys and a
  language picker in settings.
- **Onboarding:** a three-step wizard plus a built-in mentor agent that explains the system.
- **Security hardening:** path sanitisation, a sensitive-data guard and protected paths.
- **Built-in MCP servers** for agent building, bug tracking and vault building.
- **Sub-agent system** with shared and per-agent sub-agents.
- **Work modes:** talk, or act.
- **Memory** with brain, sessions, summaries and save tools.
- **Skills** in a plain markdown format, with a guard for skill mode.
- **Extended thinking** across all nine platforms.
- **Plan and todo interface overhaul**, including a plan review window and an action bar.
- **Web search and page reading** with a short-lived cache.

### Changed

- **All external dependencies were pulled into the plugin's own source tree.**
- **Licence:** GPL-3.0-or-later.

## 1.1.0 and earlier

Pre-release development history, before the first public release.

## Links

- Repository and releases: https://github.com/JDHole/pkm-assistant
