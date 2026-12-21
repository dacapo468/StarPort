'use strict';

globalThis.StarportVoiceCapture = (() => {
  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  const discard = () => {};

  async function microphonePermission() {
    // Some browsers support capture but not microphone permission queries.
    try { return await navigator.permissions?.query({ name: 'microphone' }); }
    catch { return null; }
  }

  // Ask for the stream in the original gesture. Observing permission is only
  // for guidance. It must never grant access or delay the native prompt.
  function openMicrophone({ signal, onStage, audio = true }) {
    return new Promise((resolve, reject) => {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('voice_insecure');
      let pending = true, deadline, hint, permission;
      const settle = (error, stream) => {
        // getUserMedia can return long after cancellation or a chat change.
        if (!pending) { stopTracks(stream); return; }
        pending = false;
        clearTimeout(deadline);
        clearTimeout(hint);
        signal.removeEventListener('abort', abort);
        permission?.removeEventListener?.('change', changed);
        if (error) reject(error);
        else resolve(stream);
      };
      const abort = () => settle(signal.reason);
      const changed = () => {
        if (!pending) return;
        clearTimeout(hint);
        clearTimeout(deadline);
        if (permission?.state === 'denied') {
          settle(new DOMException('Microphone denied', 'NotAllowedError'));
          return;
        }
        const granted = permission?.state === 'granted';
        if (granted) onStage('opening');
        else hint = setTimeout(() => onStage('permission'), permission ? 250 : 1200);
        deadline = setTimeout(() => settle(Error(granted ? 'voice_open' : 'voice_permission_timeout')),
          granted ? 12000 : 30000);
      };
      if (signal.aborted) { abort(); return; }
      onStage('opening');
      const access = navigator.mediaDevices.getUserMedia({ audio, video: false });
      signal.addEventListener('abort', abort, { once: true });
      access.then(stream => settle(null, stream), error => settle(error));
      changed();
      microphonePermission().then(result => {
        if (!pending || !result) return;
        permission = result;
        permission.addEventListener?.('change', changed);
        changed();
      });
    });
  }

  function record({ onSamples, onFailure, onReady, onStage }) {
    if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext ||
        !globalThis.AudioWorkletNode) throw Error('voice_insecure');
    let context;
    try { context = new AudioContext({ sampleRate: 16000 }); }
    catch { context = new AudioContext(); }
    const controller = new AbortController();
    let stream, source, node, closing, disposed = false, finish, ducked = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      controller.abort();
      stopTracks(stream);
      node?.port.close();
      node?.disconnect();
      source?.disconnect();
      void context.close().catch(discard);
      if (ducked) globalThis.StarportVoiceMix?.set(false);
      finish?.();
    };
    const lost = code => () => { if (!disposed && !closing) onFailure(Error(code)); };
    const audioFailure = () => { throw Error('voice_audio'); };

    async function setup() {
      const access = openMicrophone({ signal: controller.signal, onStage, audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      } }).then(async result => {
        if (disposed) { stopTracks(result); return; }
        stream = result;
        onStage('audio');
        for (const track of stream.getAudioTracks()) track.addEventListener('ended', lost('voice_device'), { once: true });
        // With a native hotkey there may have been no earlier click inside
        // this WebView. A live capture stream can now unblock Web Audio.
        if (context.state !== 'running') await context.resume().catch(audioFailure);
      });
      if (context.state !== 'running') void context.resume().catch(discard);
      await Promise.all([access, context.audioWorklet.addModule('/voice-pcm.js').catch(audioFailure)]);
      if (disposed) return;
      if (stream?.getAudioTracks()[0]?.readyState !== 'live') throw Error('voice_device');
      if (context.state !== 'running') throw Error('voice_audio');
      node = new AudioWorkletNode(context, 'starport-voice-pcm', { numberOfInputs: 1, numberOfOutputs: 1,
        channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] });
      node.port.onmessage = ({ data }) => {
        if (disposed) return;
        if (data === 'flushed') finish?.();
        else onSamples(data);
      };
      node.onprocessorerror = lost('voice_audio');
      source = context.createMediaStreamSource(stream);
      source.connect(node);
      // The worklet's output contains only zeros. Never monitor a live microphone.
      node.connect(context.destination);
      ducked = true;
      globalThis.StarportVoiceMix?.set(true);
      onReady();
    }
    setup().catch(error => {
      if (!disposed) {
        dispose();
        onFailure(error);
      }
    });
    return {
      cancel: dispose,
      stop() {
        if (disposed || !node) { dispose(); return Promise.resolve(); }
        if (!closing) {
          closing = new Promise(resolve => {
            const timeout = setTimeout(resolve, 300);
            finish = () => { clearTimeout(timeout); resolve(); };
            node.port.postMessage('stop');
          }).finally(dispose);
          stopTracks(stream);
        }
        return closing;
      },
    };
  }
  return { record, openMicrophone, microphonePermission };
})();
