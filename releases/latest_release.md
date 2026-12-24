# PKM Assistant 2.7.0

**Use your own ChatGPT plan, without an API key** - PKM Assistant 2.7.0

**In plain words.** Until now you needed an API key to talk to your agents through a cloud model, and most providers charge for its use. Now you can sign in with your ChatGPT account and your agents use the plan you already have. It works on the computer and on the phone. Your API keys and local models work as before.

**It depends on your account.** Not every ChatGPT account can use its plan in other apps, and OpenAI can change this. What your agents use counts towards your plan and its limits.

## How to start

- **On the computer:** open Settings → PKM Assistant → AI connection and press **Continue with ChatGPT**. Sign in in your browser and allow the use of your plan. The window notices when you are back.
- **On the phone:** press the same button and sign in. The browser then shows an error page. This is expected: copy the whole address from the address bar, go back to Obsidian and paste it.
- You sign in separately on each device. The sign-in stays on that device and never goes into your vault.

## What is new

- **Models from your account.** After the first sign-in up to three are switched on. In Settings you choose which ones appear in the chat, which one is the default and which one sub-agents use. A default model that already works stays as it is.
- **You can see when your plan is used.** With a ChatGPT model the chat shows "Using ChatGPT plan" above the input, with a link to your usage.
- **Clear messages instead of surprises.** When the limit is used up or the sign-in has ended, a tile in the conversation says what to do. The plugin never switches to another model or to a paid API key on its own.
- **"API Keys" is now "AI connection"** and comes first in Settings.

## Known limitations

- On the phone a ChatGPT answer arrives all at once, not word by word. A counter shows how long you have been waiting. Stop hides the answer, but OpenAI may still count it.
- The plan does not cover semantic search (you need an API key or a local model), image generation or speech-to-text (you need an API key).
- Changes to the plugin settings made on two devices at the same time can overwrite each other. Change them on one device at a time.
- A long thinking effort can take more than a minute before the answer appears.
- The sign-in is kept in Obsidian's secret storage on Obsidian 1.11.4 and newer. On older versions it is in Obsidian's local storage, which is not encrypted. Other plugins in the same Obsidian can read both places.
- iPhone is untested.
