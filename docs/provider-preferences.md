# Tool settings

[简体中文](zh-CN/provider-preferences.md)

Each conversation remembers its settings separately for each tool, including model, reasoning effort and permissions. Switching tools, reloading the page or restarting Starport preserves those settings. Changing permissions does not reset the saved model or effort.

New conversations inherit each tool's most recently selected or used permissions. These defaults are stored in Starport's local database and survive restarts; signing in to a model provider does not synchronize them to another computer. Existing conversations keep their own choices. Models, effort, goals and worktrees are not copied from a different conversation.

Choices made for several tools before sending the first message are saved together when the conversation is created. Imported conversations and internal companion tasks do not update personal permission defaults. The underlying tool still checks whether the requested permission mode is available; Starport never silently substitutes a different mode.
