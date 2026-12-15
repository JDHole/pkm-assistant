# PKM Assistant 2.5.0

**Your agents on the phone, a team that picks its helpers, and a safer vault** - PKM Assistant 2.5.0

**In plain words.** PKM Assistant now runs on Obsidian Mobile: you can chat, attach photos and files, and use your agents on a phone, with the screen and keyboard laid out for touch. When the lead agent delegates work, it can pick the right helper from your team by itself and show you who it chose and why. A security audit also tightened several habits you will notice: old "Always allow" rules ask again, API keys are really kept in the encrypted vault, and remote images and other remote content wait for your click before loading. A few everyday repairs come along too, including Ollama working on default settings, smoother memory after sync conflicts, and faster turns on a phone. No existing agents or memories are rewritten; the only manual step is re-adding an old folder assignment that the old format could not save.

## Phone (Obsidian Mobile)

- **Chat on a phone.** A phone-sized conversation drawer, a touch selection menu (Quote / Add as context), popups and decision dialogs adapted for small screens, and the chat input stays above the on-screen keyboard.
- **Attachments from the phone.** The paperclip offers Camera, Photo gallery and File, and rejects HEIC/HEIF photos it cannot read. Text from PDF attachments is read with Obsidian's built-in PDF library on both phone and desktop.
- **Readable agent panels and settings.** Phone profiles, agent cards, the agent list, the communicator and settings tabs wrap long text and use larger touch targets.
- **Models and diagnostics per device.** An optional per-device model choice replaces agent model settings on that device only, and a diagnostics command reports startup stages and device facts without sending anything out.
- **Local memory and safe sync.** Active conversations belong to one device, and memory recovers from Git conflicts safely after synchronization.
- **Sub-agent drafts on the phone.** Sub-agents can work on drafts through the vault adapter on mobile, with review before anything is accepted.
- **Phone awareness.** The plugin knows when it is running on a phone, tells agents about the device, and quietly skips desktop-only features.

## Sub-agents and new tools

- **Automatic choice from your team.** The lead agent can pick a helper from your team based on its description, records why it chose it, and shows the chosen helper live and in history.
- **Shared conversations.** A sub-agent can start from the current conversation and continue in a shared thread, only after a one-time consent if it runs on another provider.
- **Tree of sub-tasks.** Delegation beyond one level shows as a tree, supports background grandchildren and waking the parent, can stop a whole branch, and queues runs per conversation.
- **More control over sub-agents.** Each sub-agent can have its own reasoning effort, and dependency plans coordinate when tasks are ready.
- **Tools from other plugins.** Other installed plugins can publish their own tools to PKM Assistant through a small public interface, with the same permissions and approvals as external MCP servers.
- **New built-in tools.** Agents can move or copy vault files, view images, and check JavaScript and JSON syntax; an opt-in Obsidian workspace navigation tool and an experimental rendered-note check are available as user switches.
- **Images in tool results.** Tool results that contain images can be delivered to vision-capable providers.

## Security and privacy

- **Old remembered approvals stop working.** "Always allow" rules saved in the old form for write, read, memory and delegation no longer match; you will be asked again. They are listed as inactive in Settings and can be removed with one button.
- **One mode per approval.** A remembered write approval is tied to one tool, one risk level and one operation mode: saving memory no longer covers deleting it, and creating no longer covers appending.
- **Scoped sub-agents are never admins.** A sub-agent with a narrowed folder scope never gains admin access, including for hidden folders, No-Go zones and other agents' mailboxes.
- **The API key vault now really protects keys.** Keys are encrypted at rest and writes go through the vault; turning it on recovers old encrypted keys, and a wrong master password at startup shows a message. Secrets of external MCP servers are not covered by the vault.
- **Remote content waits for Show.** Remote images and other remote resources in replies, memory previews, skills and sub-agent previews are blocked until you click Show.
- **No redirects to other hosts.** Requests to any address other than this computer do not follow HTTP redirects; a provider behind a redirecting proxy now returns a message asking for the final address instead.
- **Dotted folder assignments work.** A folder with a dot in its name, such as `v2.0` or `Project.Alpha`, works when assigned to an agent. Old entries of this kind saved without a trailing slash must be added again in Settings.
- **Disabled prompt sections stay out.** A prompt section switched off in an agent profile no longer reaches the model.
- **Artifact summons are checked.** Summoning an agent from an artifact verifies the agent, refuses unknown or malformed ones before anything is written, and shows the target agent on the button.
- **Semantic search pauses cleanly.** A missing model or rejected key stops indexing after the first batch with one notice, and indexing resumes after you fix the settings, rebuild, or retry later.
- **Smaller safety fixes.** Adding text to an image never overwrites an existing file, the microphone is released when recording is cancelled, and a turn reads fewer files (faster on a phone).
- **Updated MCP library.** The MCP library was updated to fix an HTTP transport issue where headers and body could be forwarded to another origin.

## Fixes

- **Ollama works on default settings.** The plugin no longer sends an extra request header that stopped chats with a local Ollama, and it retries once without the thinking option when a model does not support it.
- **Provider fixes.** Gemini tool results and vision decisions were corrected, and newer vision models such as GPT-6 are recognised.
- **Chat tabs and drafts.** Closing the last tab starts a fresh session, stale results no longer leak into another tab, queued messages keep their draft, and edits stay with their tab.
- **Memory and drafts.** Memory repairs conflicted session logs and the brain index with a verified backup, appends cost records natively, and draft review respects your file deletion settings.
- **Dialog and lifecycle fixes.** Patch previews are labelled, the question card stays above the input panel, and closing or reloading the plugin stops stale startup work cleanly.

## Known limitations

- Redirects are not blocked for requests made through Obsidian's own request function (xAI chat, model list, embeddings, web search, image generation, speech) or for MCP servers over HTTP.
- In rare cases, unusually formatted text can still let a remote image load without a click on Show. A fix is planned for the next release.
- The phone version was checked on Android (emulator); iPhone is untested.
- Semantic search is unavailable on the phone.
- On the phone, Obsidian's bottom bar covers the bottom of the chat input when the keyboard is hidden; tapping the input reveals it.
