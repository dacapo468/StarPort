# Dictation

Place the cursor in the workbench composer and click the microphone beside Send. On first use, choose **Install dictation**. The one-time offline download on Windows x64 is about 137 MiB. After installation you can dictate without internet access.

When installation finishes, click **Start dictation**. If you already closed the settings window, click the microphone in the composer. In the Windows desktop app, choose **Allow** in the microphone prompt at the **top left** of the window. In a browser or on a phone, follow the device's permission prompt. Start speaking when you see **Listening**. If you missed the prompt, click **Retry** in the composer. If you blocked microphone access, allow it in your system or browser settings first.

## Dictate and edit

- Click once to start and again to finish, or hold to speak and release to finish. The default shortcut `Ctrl+Alt+M` supports both actions. Press `Esc` to cancel. Each recording can last up to 10 minutes.
- Speak when the meter starts moving. StarPort buffers speech in memory while the model loads, shows partial text during offline recognition, and temporarily lowers the music and Little Planet sounds.
- The result goes to the cursor or replaces the selected text. Review it before sending. Changing chats cancels dictation. If the draft changes during recording, copy the result from the preview.
- The recording bar shows the mode for this recording. Use **Restore original** and **Use edited text** to switch between versions before editing the draft or changing chats. Neither action changes the default mode.

## Dictation mode and cleanup model

When the offline plugin and recognition model are first ready, StarPort enables **Smart cleanup** using local rules. No extra model download is needed. If you already saved a mode, StarPort keeps it even after reinstallation.

Open **Settings → General → Dictation settings** or right-click the microphone. Click **Done** to save your choices for the next recording.

- **Dictation mode** marks the current choice with a checkmark. **Verbatim** preserves your words and adds punctuation. **Smart cleanup** removes obvious fillers and repeats, keeps clear numeric corrections and breaks long paragraphs at topic transitions. Your alternatives, concerns and requests to discuss first stay in the draft.
- On a computer, select **Smart cleanup** to choose a companion model under **Cleanup model** for punctuation and paragraph breaks. StarPort checks the wording in order. If the model rewrites or omits words or times out, StarPort uses local cleanup. Local rules work without a model.

## Enhance a prompt manually

Type or finish dictating a draft, then click the **Enhance prompt** wand beside the microphone. You can use this feature without the voice plugin.

1. Check the model at the top. StarPort uses the conversation's main model, or the current selection in a new chat. **Include recent messages** uses up to six completed messages in this chat, taking only the beginning and end of long messages. Clear it to use only the draft.
2. Click **Preview** to call the model. Charges may apply. StarPort leaves out recordings, attachment contents, other chats and tool logs. Close the dialog or press Esc to cancel.
3. Compare both drafts. Check wording about discussion, consent and conditions. Highlights call attention to some potential changes in intent. Review the rest as well. Optional questions stay separate.
4. Choose **Keep original** or **Use draft**. Neither action sends or queues a message. Switching conversations or editing the draft invalidates the preview.

## Settings and vocabulary

To change the shortcut in the same dialog, click the current combination and press `Ctrl+Alt` or `Ctrl+Shift` with a letter.

StarPort includes the names of companions, workflows and projects, along with common technical terms. Add up to 80 more names or terms in **Custom vocabulary**, one per line. Vocabulary guides offline recognition and helps with English spelling. Review homophones before sending.

In the native Windows app, turn on **Dictate in other apps** and choose **Done**. This checks microphone access. Use the shortcut with the target field focused, even while StarPort is minimized. Keep focus in that field. Switching windows cancels dictation. Password fields, read-only areas, elevated windows and some custom editors may reject input. If necessary, check the field and copy the result from StarPort. Global input sends a single line of text. It never presses Enter or automatically changes the clipboard.

## Where speech goes

| Selection | Processing |
| --- | --- |
| Default offline recognition and local cleanup | Your computer processes the audio. StarPort saves no recordings. The recognition process exits after about 90 seconds of inactivity. Normal draft storage applies to inserted text. |
| Optional AI cleanup | Smart cleanup sends the transcript to the selected model without chat history, attachments, vocabulary lists or tools. Provider charges may apply. Timeouts and unusable results fall back to local cleanup. |
| Optional OpenAI transcription | Stopping uploads this recording to the [OpenAI transcription API](https://developers.openai.com/api/docs/guides/speech-to-text). Charges may apply. The meter shows volume during recording. Text arrives after you stop. Press Esc before stopping to cancel the upload. |
| Paired phone | Your phone sends audio to your paired computer for offline recognition and local cleanup. Use HTTPS, grant microphone access and use a browser or WebView with AudioWorklet support. |

Compatible companion presets with an explicit model include Ollama, DeepSeek Harness account or official service, and Claude with a dedicated API key. Local cleanup works independently. To make cloud transcription available, set `STARPORT_VOICE_OPENAI_API_KEY` on the computer that starts StarPort, restart it, then select OpenAI in dictation settings. Keep credentials out of project files and chats.

## Offline files and disk space

Use [Workshop](plugins.md) to disable, uninstall or reinstall **Offline dictation**. Uninstalling the plugin preserves downloaded models. To free space, use **Remove model** in dictation settings before removing the plugin.

You can also place the two unmodified archives in `StarPort-Workshop/voice/` under the application folder. Source builds with the development plugins look under `output/StarPort-Workshop/voice/` instead. These files supply the model and runtime only. The release still checks the official plugin signature.

For offline setup, download the original archives on a connected computer and keep their names unchanged. Windows x64 uses the [sherpa-onnx runtime](https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-2.0.4.tgz) and the [Chinese and English X-ASR model](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2). See the [archive list](../src/voice-input/sources.mjs) for other platforms. Set `STARPORT_VOICE_ARCHIVES` to their absolute local directory before launching StarPort, or place them in `StarPort-Workshop/voice/` next to the installer with the signed Workshop catalog. Choose Install as usual. StarPort checks the SHA-256 digests of archives and extracted files. Replace any files that fail verification.
