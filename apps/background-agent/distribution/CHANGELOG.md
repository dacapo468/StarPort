# Changes

## 0.6.0-beta.1

- The Windows authorization panel follows the Windows display language on launch. Chinese display languages use Chinese. Other display languages use English. Switch between the two in the panel.

- First release under the name QuietUse. The MCP server and skill are both called `quiet-use`. Optional desktop runtime files live in `%LOCALAPPDATA%\QuietUse`.
- Added a local setup guide, generated MCP configuration previews, explicit pairing-code copy and an opt-in two-tab exercise. The exercise measures front-tab activity during the background drag.
- Extension 1.9.0 adds a bilingual popup, groups optional frame and window permissions and updates the pairing state while a tab loads.
- Allowed Enter on verified, readable, nonempty single-line web text and search inputs. Pressing Enter can submit a form.
- Added bounded literal edits to eligible plain paragraphs in mixed documents. Edits to surrounding images, markup and linked content are outside this feature.
- Standalone source now includes the browser tests, build and verification scripts, Windows CI, dependency notices and guides in English and Chinese.
- Confirmed tab closure ends the authorization even if the browser no longer sends its disconnect event.
- Optional local Ollama exercises use per-observation references and a progress checklist. Added separate developer examples for draft editing and quantity changes.

### Upgrading

Keep the old folder until your first trial succeeds. Disconnect existing grants. Point the unpacked extension and MCP entry to the new folder. Save unsent work before refreshing any tab. Check for version 1.9.0 in the browser extension list. Use a new pairing code. No migration of a profile or stored grant is required.
