# PKM Assistant 2.5.2

**Discard really discards, and summaries read the whole conversation** - PKM Assistant 2.5.2

**In plain words.** When you closed a chat and chose Discard, the plugin promised to remove the conversation for good, but quietly kept it in a hidden folder inside your vault. Now the conversation goes to the trash, and the window says so. The second fix is about memory: when an agent summarized several past conversations, it only read the beginning of each one, so a summary could claim that a question was never answered when the answer simply came later. Summaries now read every conversation to the end. Your agents, memories and settings stay as they are.

**Conversations you discarded earlier are still there.** This release does not touch them. They are in `.pkm-assistant/agents/<agent>/memory/sessions/active/.discarded/` inside your vault. Delete them yourself if you no longer want them, especially if you sync or publish the vault.

## What changed

- **Discard moves the conversation to the trash.** It uses the system trash. Where there is none, for example on a phone, the file goes to the vault's `.trash` folder. If neither works, the conversation stays open and you get a message instead of a silent failure.
- **Summaries of past conversations are complete.** The model receives everything you and the agent said, without tool results. A conversation that is too long for one request is summarized in parts, and nothing is cut off silently. An answer you interrupted with Stop is included and marked as interrupted.
- **Existing summaries are not rewritten.** Only summaries made from now on use the whole conversation.
- **Loading an old conversation as a summary.** If no summary exists yet, one is written on the spot. If that fails, the whole conversation is loaded and you are told about it.
- **Conversations with sync conflicts can be discarded** instead of blocking a new chat, and the session list refreshes after you take a conversation over from another device.

## Known limitations

- Summaries can send more text to the model than before. If you use a local model with a small context window, lower the context limit in the plugin settings to match your model.
- If you keep your vault in Git, make sure `.trash/` is listed in `.gitignore`.
- Summaries made before this release may still contain gaps.
- On a phone, "Send to assistant" and "Comment to Assistant" for text selected in a note cannot be opened by touch while the keyboard is visible.
- When the chat is moved to its own window, the menu for selected text does not appear and Escape does not stop a reply; use the stop button.
- In rare cases, unusually formatted text can still let a remote image load without a click on Show.
- Redirects are not blocked for requests made through Obsidian's own request function (xAI chat, model list, embeddings, web search, image generation, speech) or for MCP servers over HTTP.
- Semantic search is unavailable on the phone, and iPhone is untested.
