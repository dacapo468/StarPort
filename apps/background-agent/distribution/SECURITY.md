# Permissions and privacy

## Choose a boundary

Authorize a single, ordinary tab in a trusted profile or one supported window. Prefer a test account, a non-sensitive document and a fresh tab. Keep the panel visible and start with per-action approval. The displayed client name is self-reported. Every model sharing the same stdio connection can use its grant. This service cannot restrict other tools a client may have.

The local panel owns approvals. The MCP tool list provides no way to approve, extend a grant or enumerate unpaired Windows windows. Switching to another tab, changing origin, navigating or losing the connection can end the grant. An optional switch permits same-origin navigation in the paired tab. This covers every page on that origin. Closing and resizing are separate decisions. A page can still open a prompt or another window. Stop when results are unclear.

## Know what leaves the page

The browser extension uses active tab access, scripting in an isolated world, navigation events and Chromium's debugger. An optional video track for a paired tab uses tab capture and an offscreen document. It does not share computer audio. Screenshots can show cross-origin content. Page text, results, images and arguments may be sent to and retained by the MCP client or model provider. Treat all page content as untrusted. Keep financial, medical, login, password, payment and recovery information out of scope.

The explicit Copy buttons in the panel and guide change the Windows clipboard. The agent's private copy and paste tools store plain text in memory for the grant. They do not read or replace that clipboard. Web pages may implement their own copy and paste handlers. Never send a pairing code to an agent. It is single-use and expires after two minutes.

The walkthrough uses a disposable local address, an in-process client and a fixed set of six steps on the matching exercise page. The typing tab only counts activity during the drag. Its text is not sent to the local guide. Close both exercise tabs when done. To stop the guide close its console. It also expires after 15 minutes.

## Stop and remove

Disconnect in the extension, use the local Stop button or press Escape while the Windows panel has focus. A stop cancels future delivery. It cannot undo actions already delivered. Remove the client configuration and the unpacked extension separately. Removing the extracted folder does not clear a client's history, the system clipboard or optional desktop runtime files.

## Report privately

Use GitHub's private vulnerability reporting feature for this repository when enabled. If unavailable, open an issue requesting a private contact channel without including sensitive details. Give the tool and browser versions, platform, intended permission scope and a description using fictitious data. Omit personal screenshots, codes, session data and logs from real work.
