# PKM Assistant 2.6.0

**A roomier chat, and a model you can change mid-conversation** - PKM Assistant 2.6.0

**In plain words.** The narrow toolbar next to the chat is gone. It took space from the conversation and, in a side panel of the default width, it covered the Send and Stop buttons. Everything now sits in one row below the input, with names instead of tiny icons. The biggest addition is the model button: pick another model, or another thinking effort, in the middle of a conversation. The change applies from your next message and only to that conversation. Above each answer you can see which model wrote it. This release also fixes several ways in which a message or an answer could get lost or saved twice.

**This release changes the chat on desktop and tablet.** The phone keeps its current layout for now, but it gets the fixes too.

## What is new

- **Change the model in a conversation.** Use the button below the input or type `/model`. Two chat tabs can use two different models, and the choice is remembered on this device after a restart. You can also switch between providers.
- **Thinking effort.** Models that support it can think less or more. More means slower and more expensive.
- **A question before the cloud.** When a conversation was led by a model on your computer, the plugin asks before sending it to a cloud provider. The same rule covers shortening the conversation and automatic memory consolidation.
- **One row below the input.** Add (files, notes, skills, sub-agents, artifacts, tools), model, active-note eye, permissions, context, microphone, Send and Stop. Permissions and "when it asks" now share one button.
- **One context ring.** It shows how full the conversation is, what takes the room, and what the agent and its sub-agents have used. "Shorten the conversation now" is inside and tells you the result in numbers.
- **A handoff to the next conversation.** When you archive a conversation, the agent can leave a few lines about what is still open. You see them first and can edit or reject them.

## What is fixed

- **Messages sent while the agent is answering are no longer lost.** They wait in a visible queue, one for each conversation, and you can remove any of them.
- **Archiving never drops an answer.** The conversation leaves the window only after the whole of it is in the file. If the disk refuses, nothing is archived and you are told why.
- **Each tab keeps its own unsent text,** attachments and mentions.
- **Returning to a tab** no longer shows the conversation twice, and an answer interrupted with Stop is saved once.
- **A skill with questions** adds to what you typed instead of replacing it.
- **Esc in an Obsidian window or menu** no longer stops the agent.
- **A conversation with a deleted agent stays yours to read and copy.** It no longer goes to another agent and its model, also when the agent is deleted on another device. Renaming an agent keeps its open conversation.
- **Changing your mind after declining.** When you decline an action and then ask for it again, the plugin shows the approval window again instead of refusing for 15 minutes.
- **A conversation opens at its end** after a restart and when you come back to its tab. If you were reading higher up, you return to the same message.
- **Line breaks in your own messages** are visible in the chat.
- **Memory notes saved on Windows** keep their description in the memory index, and shortening a conversation no longer rewrites that index when new notes only wait for your approval.
- **Gemini 3 with tools and DeepSeek** accept conversations that they rejected before, and long xAI answers are no longer cut off when another provider is your default.

## Known limitations

- Model names are shown exactly as you typed them in Settings.
- "Used since the chat was opened" in the context ring starts from zero after a restart.
- Conversations archived before this release do not say whether a local model led them, so automatic consolidation in the cloud (off by default) can still include them.
- If you keep your vault in Git, make sure `.trash/` is listed in `.gitignore`.
- On a phone, "Send to assistant" and "Comment to Assistant" for text selected in a note cannot be opened by touch while the keyboard is visible.
- In rare cases, unusually formatted text can still let a remote image load without a click on Show.
- Redirects are not blocked for requests made through Obsidian's own request function (xAI chat, model list, embeddings, web search, image generation, speech) or for MCP servers over HTTP.
- Semantic search is unavailable on the phone, and iPhone is untested.
