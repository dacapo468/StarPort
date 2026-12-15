# Codex session isolation

Starport keeps its conversation separately from the native Codex thread. Importing a Codex conversation copies saved messages using read-only history APIs. The first continuation creates an independent native thread with Starport's current permissions and context tools. It does not resume, rename, interrupt or delete the imported source. This is a text-history branch, rather than a native fork that inherits the source's runtime state.

Native threads created by Starport are named `StarPort · <conversation title>`. Unnamed older Starport threads receive this name when resumed; a custom native name is preserved. Older servers that cannot set names can still run the conversation.

If another client holds the writer for a Starport thread, an exact `thread/resume` writer refusal is known to happen before any user turn is sent. Starport keeps the native ID and last successful cursor, records that the request was not delivered, and holds queued messages. The latest failure offers:

- **Retry connection:** resume the same native thread after the other client releases it. Reuse the saved user message and its attachments.
- **Continue in an independent session:** create a fresh native thread in the same Starport conversation and hand over its saved history, subject to the normal context budget and summarization rules. Keep the current workspace and permissions. The other client's task is not stopped, and unsaved native progress is not transferred. Native goal accounting is separate in the new thread.

Recovery never inserts a second copy of the user message. Stale receipts, changed bindings, concurrent clicks and running turns cannot silently replay a request. A timeout, disconnect, or failure after `turn/start` has uncertain delivery and does not receive these recovery actions. Starport never removes native writer locks or terminates another client's process to regain access.

Independent sessions can still access the same working folder. Use one writer at a time for changes to the same files. Naming makes Starport threads recognizable in native clients; it does not make Codex's single-writer protection unnecessary.

Protocol reference: [Codex App Server](https://learn.chatgpt.com/docs/app-server#threads).
