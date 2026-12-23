# PKM Assistant 2.6.1

**The new chat comes to the phone** - PKM Assistant 2.6.1

**In plain words.** In 2.6.0 the computer got a roomier chat and a model you can change in the middle of a conversation. The phone now gets the same. The old row of keys that you had to scroll sideways is gone. One row below the input holds everything, and tapping a button opens a sheet from the bottom of the screen, with rows big enough for a finger.

**This release changes the chat on phones.** On desktop and tablet the layout stays as it was in 2.6.0.

## What is new on the phone

- **Change the model in a conversation.** Tap the model name below the input, or type `/model`. You can also choose the thinking effort. The change applies from your next message and only to that conversation. Above each answer you can see which model wrote it, and a line marks where the model changed.
- **One row below the input.** Add, model, permissions, context, microphone, Send and Stop. Nothing scrolls sideways, and Send never leaves the screen.
- **Sheets from the bottom.** Add, model, permissions, context, the conversation menu and skill questions open as sheets. Close them with a tap outside, by dragging the handle down or with Back.
- **Tabs with a close button,** and "New chat" and "⋯" always in reach.
- **The active-note eye** is a switch in the add sheet. The permissions icon shows when the agent asks.
- **The agent's task list** is a thin bar above the input. Tap it to open or close the list.

## What is fixed

- **The keyboard opens only when you ask for it.** It no longer appears by itself when an answer ends, when you switch tabs or when you remove a queued message.
- **Send and Stop stay on the screen** when a task list, attachments and the keyboard are all open.
- **Answers typed into a skill's questions are kept** when you close the window with Back, the handle or Esc, also on desktop. Choose the same skill again in the same conversation and they are still there.

## Known limitations

- On Obsidian 1.11 and 1.12, Back from a list inside the add sheet closes the whole sheet. On 1.13 and newer it returns to the previous list first.
- Model names are shown exactly as you typed them in Settings.
- "Used since the chat was opened" in the context ring starts from zero after a restart.
- Conversations archived before 2.6.0 do not say whether a local model led them, so automatic consolidation in the cloud (off by default) can still include them.
- If you keep your vault in Git, make sure `.trash/` is listed in `.gitignore`.
- On a phone, "Send to assistant" and "Comment to Assistant" for text selected in a note cannot be opened by touch while the keyboard is visible.
- In rare cases, unusually formatted text can still let a remote image load without a click on Show.
- Redirects are not blocked for requests made through Obsidian's own request function (xAI chat, model list, embeddings, web search, image generation, speech) or for MCP servers over HTTP.
- Semantic search is unavailable on the phone, and iPhone is untested.
