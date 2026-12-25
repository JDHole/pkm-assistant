# PKM Assistant 2.7.1

**Memory you can trust, and models that answer again** - PKM Assistant 2.7.1

**In plain words.** Several things were going wrong without telling you. Merging memory notes could lose part of what your agent remembered. A note from a No-Go folder still reached the model when you had it open. Some cloud models were switched off by their providers, refused the plugin's requests or mixed up two actions. Long answers simply stopped. This release fixes that. There is nothing new to learn, and your settings stay as they are.

## What is fixed

**Memory**

- **Merging keeps everything.** "Summarize conversations" used to show the model only the beginning of each memory note and then deleted the originals for good. Now the model reads whole notes, and the originals go to the trash. A note that changed in the meantime, for example on your phone, stays where it is.
- When a suggestion from the model does not match your notes, it is dropped and the window says so.

**Privacy**

- **No-Go folders are really invisible.** When a note from such a folder is open, the plugin no longer sends anything about it to the model, not even its name.
- Search and folder lists tell the agent the real number of results, and that number never gives away files the agent may not see.

**Models**

- **Working default models.** If you added a key and never chose a model, the plugin could use one that no longer exists. The defaults for Gemini, Groq, DeepSeek, OpenRouter and xAI are now current ones. A model you chose yourself does not change.
- **OpenAI and Groq** no longer get extra fields that these services can reject.
- **Gemini and Ollama** no longer glue two actions into one broken action.
- **Ollama with a small context window** used to drop the beginning of the conversation in silence, including the agent's rules. A message now says how much the conversation needs, how much the model has and what to change. The conversation goes on as before.
- **Ollama without a chosen model** asks you to choose one instead of asking for an API key.
- **Claude** with an API key should cost a little less after the agent's instructions change, because more of the request is reused.

**Answers**

- **The length limit fits the model.** Before, most answers were cut at 4096 tokens, whatever the settings showed. The fields in Settings now show the limit that really applies.
- **A cut-off answer says so,** and tells you where to change the limit. An action that was cut in half is not carried out.
- The first message the plugin wanted to show after Obsidian started never appeared. Now it does.

**Images**

- OpenAI and Google switched off the image models the plugin used. Choose a current one in Settings → PKM Assistant, in the Image generation section. The plugin suggests names.
- Stability AI closed its image service on December 10, 2026, so that platform no longer works. Choose another one.

## Good to know

- In Settings → Models, an empty "Max response tokens" field means a limit that fits the model. The number 4096 in that field means the same. If you want exactly 4096, type it in the field of the provider.

## Known limitations

- With an **OpenAI API key**, GPT-5 and newer models do not work yet. The default `gpt-4o` works until OpenAI switches it off on January 14, 2027. The next release is meant to bring the newer models. Signing in with ChatGPT is not affected.
- The new image requests for OpenAI and Google follow their documentation, but were not tried with a live key.
- When a sub-agent's report is cut off by the length limit, the main agent is not told yet.
- In a very large vault, search takes a few seconds for an agent with full access.
- Changes to the plugin settings made on two devices at the same time can overwrite each other. Change them on one device at a time.
- Semantic search is unavailable on the phone, and iPhone is untested.
