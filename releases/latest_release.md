# PKM Assistant 2.8.0

**Clearer instructions for your agents, and conversations that stay in place** - PKM Assistant 2.8.0

**In plain words.** Every agent works from built-in instructions that you rarely see. They had grown long and in places contradicted themselves. This release replaces them with shorter ones: an agent should do what you asked, check your notes before changing them and say honestly what it did. It also fixes conversations that got mixed up or stuck after archiving, and lets newer OpenAI models work with your API key.

## What is new

- **New instructions for every agent.** They are shorter, and an agent only gets the parts for the tools it has. By default they are in English, because models follow them better and at a lower cost. Your agents still answer in your language. You can change this in Settings under "Instruction language".
- **Your rules for all agents.** In Settings you can write rules that every agent gets. They take priority over the built-in instructions.
- **Safer changes to notes.** An agent has to read a whole note before it replaces it. When a note changes while you are still deciding, nothing is overwritten.
- **Links that work.** Click a note name in an agent's answer and the note opens. A link to a note that does not exist is marked and does not create one.
- **Newer OpenAI models with an API key.** GPT-5 and GPT-6 models now work, also with tools. If you never chose an OpenAI model, the default is now `gpt-6.2-sol`. OpenAI turns `gpt-4o` off on January 14, 2027.

## What is fixed

**Conversations**

- After "Archive and close chat" you can open the same agent again and start fresh. Before, it showed the archived conversation and refused every message.
- Two or more chats with the same agent no longer mix.
- Text you left in the input when archiving no longer comes back in an extra tab.

**Sub-agents**

- After a restart, the work of a sub-agent no longer looks like an answer from your agent. Older conversations are fixed when you open them.
- A result that was ready when you closed Obsidian is not lost. It arrives once, with your next message. If you archive first, it goes into the archive.
- When a conversation cannot take a result, for example because another device took it over, the chat says so once instead of filling with errors.

**Privacy**

- "Comment to Assistant" and "Send to assistant" refuse text from a No-Go folder right away and say where to change it. Only an agent with full access still gets it.
- The comment window closes only after the chat has taken your comment, so the text is not lost.

**ChatGPT and OpenAI**

- ChatGPT sign-in opens in your default browser, also when Obsidian's Web viewer is on.
- When an OpenAI account has no credits left, you see the error right away.

## Good to know

- **If you changed the built-in instructions before,** your texts did not disappear. They work as extra rules, and in Settings under "Your older versions" you can keep them or switch to the new ones.
- Your agents may answer in a slightly different way than before. If something bothers you, write it down as a rule.
- OpenAI models from GPT-5 onward ignore the temperature slider.

## Known limitations

- The new way of talking to OpenAI with an API key follows OpenAI's documentation, but was not yet tried on an account with credits. Signing in with ChatGPT is not affected.
- When a sub-agent's report is cut off by the length limit, the main agent is not told yet.
- In a very large vault, search takes a few seconds for an agent with full access.
- Changes to the plugin settings made on two devices at the same time can overwrite each other. Change them on one device at a time.
- Semantic search is unavailable on the phone, and iPhone is untested.
