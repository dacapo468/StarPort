# Testing a background session

## Six checks with no account

Use a fresh, ordinary Edge or Chrome profile on Windows x64. Start the local guide, load the unpacked extension and pair the practice tab. Grant tab switching only. Verify the local origin and approve the six steps. Open the typing tab from the first page and start.

The worker fills a title, selects a folder, clicks a button, presses Enter, scrolls a list and drags from A to B. Each step needs a new page receipt. The last step takes about nine seconds. Type in the foreground area and move the pointer during the green trace. Never type private data here.

| Observation | Interpretation |
| --- | --- |
| Six receipts and a complete green trace | The paired page received the expected actions. |
| Typing and mouse counts above zero with no recorded focus loss during the drag | Concurrent activity was observed in this run. This does not classify the activity as human. |
| The drag finishes while the typing tab stays idle | The trial must report unconfirmed overlap. |
| Stop during the drag | No subsequent agent action should start. Check the actual page before deciding what to do next. |

Repeat in both browsers. Repeat `start-demo.cmd` with the target window minimized instead of merely covered. Verify the original placement and that the selected tab did not change. Keep the two tests separate. Ignore the startup interval and re-pair for each run.

## Scenario matrix

On a fresh Edge profile, wait for any startup notification about developer extensions before opening the pairing popup. Keep browser warnings enabled. Wait until the document and the task controls have loaded. Mark interruptions during setup separately from failed actions after pairing.

Use only non-sensitive demo data. Check visible results after every action. Leave the browser minimized with a second tab selected. Allow same-origin navigation only for scenarios that require it. For drawing or visual controls, explicitly enable Live view before minimizing. Test links and layouts can change over time.

| Scene | Independent check |
| --- | --- |
| [ProseMirror](https://prosemirror.net/examples/basic/) | Patch one literal run in a plain paragraph. Compare other blocks and their formatting before and after. |
| Quill local mail fixture | Copy a Chinese subject fragment into a body, patch a bold word, save to memory. Check text, recipient and formatting. No send control. |
| Tabulator local order fixture | Edit one quantity from 12 to 24. Check all three saved rows and the new total of 43. |
| [Excalidraw](https://excalidraw.com/) | Use a new empty local canvas. Draw a rectangle, compare screenshots for all four edges. Never share the drawing. |
| [React demo cart](https://react-shopping-cart-67954.firebaseapp.com/) | In a clean profile, add one item, increment and decrement it. No checkout. |
| [BrowserStack demo](https://www.bstackdemo.com/) | Change sort order in both directions. Compare the resulting sequence of prices. |
| [TodoMVC demo](https://demo.playwright.dev/todomvc/) | Add Chinese and English tasks. Complete and clear one task, check the other remains. |
| [Wikipedia](https://en.wikipedia.org/wiki/Graph_theory) | Read, scroll down and back up, search for Eulerian path and verify the new article. |
| [MDN](https://developer.mozilla.org/en-US/docs/Web/Accessibility) | Follow a section link. Verify its heading has entered the viewport. Zoom to 125% and back to 100%. |

These are acceptance procedures. The offline test suite does not visit public sites. The Quill and Tabulator cases are local integrations and do not validate hosted mail systems or commercial spreadsheets. A driver running a scripted MCP client tests the delivery channel. Judge any model's ability to plan and select tools separately.

## Local examples

With Node.js 24 installed, run these commands from the extracted project. Dependencies for these two test pages live in [a separate lockfile](../examples/scenarios/package-lock.json). npm needs registry access for the one-time install. The pages themselves run on the loopback interface.

```powershell
npm ci --prefix examples/scenarios --ignore-scripts --no-audit --no-fund
npm start --prefix examples/scenarios
```

The terminal prints two temporary URLs. Open one at a time. Pair a new tab for each and approve reading and editing existing text. Allow tab switching if hiding the page. Use the normal MCP mode. For the table, enable Live view before minimizing. Do not grant close, frame access or navigation. Keep the terminal open. Press Ctrl+C to stop it. All data is synthetic. Reloading resets the page.

1. **Draft · 邮件草稿**. Set 邮件主题 to `本周进展 · 试验完成 42 项`. Copy `试验完成 42 项` using the agent clipboard. Replace `待补充` in the body with it. Change only the bold word `上周` to `本周`. Click 保存草稿. Verify the greeting, line breaks, bold text, and unchanged `team@example.invalid`. No message can be sent.
2. **Orders · 采购单**. Find the row `T-04`. Edit the quantity from 12 to 24, commit the cell and click 保存表格. Verify the total went from 31 to 43 while `S-01` and `V-12` remain at 16 and 3.

Separate model trial · `ollama-demo.cmd` presents one current set of short references to the local model at a time. After an action without a fresh observation, it offers only inspection. Counts come from the page, never from the model's text. Record partial scores separately from the fixed six-step exercise.

## Record a result

Keep the platform, package hash, browser build, first attempt, retries, page effects and the distinction between real and simulated input. Record observed activation and focus events throughout. A final unfocused state cannot rule out a transient interruption. Track the system clipboard sequence number without reading its contents. A sequence change needs a separate run, even if another program could have changed it. Discard the temporary test profile after review. Never include real pairing information or private page contents in a report.
