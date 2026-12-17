# PKM Assistant 2.5.1

**Deleting follows your Obsidian settings, and a cleaner plugin under the hood** - PKM Assistant 2.5.1

**In plain words.** This is a small tidy-up release after 2.5.0. When an agent deletes a note, the file now goes where you told Obsidian to put deleted files: the system trash, the vault's `.trash` folder, or permanent deletion. Before this release some deletions always used the system trash, whatever you had chosen. The chat also behaves better when you move it to its own window. The rest is work you will not see: the plugin now passes Obsidian's community checks without remarks, and anyone can rebuild it from source and get exactly the file you install. Your agents, memories and settings stay as they are.

**Check one setting.** Open Obsidian's Settings, Files and links, "Deleted files". If it is set to "Permanently delete", notes deleted by an agent are now permanently deleted too. The agent still asks for approval according to your autonomy and permission settings.

## What changed

- **Deleted files respect your choice.** Deleting notes, removing artifacts and accepting a deletion proposed by a sub-agent all use Obsidian's "Deleted files" setting. The agent no longer claims that a file went to the system trash when it cannot know that.
- **Chat in a separate window.** The autonomy, permissions and tools panels close when you click next to them, also when the chat lives in its own window. Tool tiles and note links are created in the window you are looking at.
- **Phone layout without fragile styling.** Phone dialogs, profiles and panels look the same as in 2.5.0, but no longer depend on a CSS feature that Obsidian's review advises against.
- **Reproducible build.** Building the same source twice gives byte-for-byte identical files, so the published plugin can be compared with the source. The build number shown in diagnostics is now a fingerprint of the file itself instead of a date.
- **Updated libraries.** Dependencies were refreshed and the project has no known reported vulnerabilities at the time of release.

## Known limitations

- On a phone, "Send to assistant" and "Comment to Assistant" for text selected in a note cannot be opened by touch while the keyboard is visible. A fix is planned after this release.
- When the chat is moved to its own window, the menu for selected text does not appear and Escape does not stop a reply; use the stop button.
- In rare cases, unusually formatted text can still let a remote image load without a click on Show.
- Redirects are not blocked for requests made through Obsidian's own request function (xAI chat, model list, embeddings, web search, image generation, speech) or for MCP servers over HTTP.
- Semantic search is unavailable on the phone, and iPhone is untested.
