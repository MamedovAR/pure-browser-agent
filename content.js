// Pure Browser Agent -- Content Script
// Runs on every page: microphone, trigger detection, agent actions

(function () {
  'use strict';

  if (window.__aiAgentInjected) return;
  window.__aiAgentInjected = true;

  // Report any script error so a crash doesn't stay silent. This also surfaces
  // into the popup debug tab (via TOOL_DEBUG), making a dead content script
  // diagnosable instead of just "debug empty".
  window.addEventListener('error', function (ev) {
    var msg = (ev && ev.message) || 'unknown error';
    try {
      browser.runtime.sendMessage({
        type: 'TOOL_DEBUG', tool: 'content-script', args: {}, ok: false,
        text: 'Unhandled error: ' + msg + ' (file: ' + ((ev && ev.filename) || '') + ':' + ((ev && ev.lineno) || '') + ')',
        time: Date.now()
      });
    } catch (_) {}
  });

  var state = {
    listening: false,
    listeningWanted: false,
    reconnectTimer: null,
    heartbeatTimer: null,
    reconnectInProgress: false,
    audioContext: null,
    mediaStream: null,
    micSource: null,
    recorder: null,
    triggerWord: 'dodecahedron',
    isRecordingCommand: false,
    commandAudioChunks: [],
    commandRecordTimer: null,
    commandLastSpeech: 0,
    commandVADTimer: null,
    errorHideTimer: null,
    continuousTimer: null,
  };

  // UI
  // Wrapped in try/catch: if DOM setup ever fails (no body, restricted page),
  // we must still reach the message-listener registration below so the voice
  // handler and tools keep working rather than the whole script dying silently.
  try {
    var statusEl = document.createElement('div');
    statusEl.id = 'ai-agent-status';
    statusEl.innerHTML = '<span class="dot"></span><span class="label">Pure Browser Agent</span>';
    (document.body || document.documentElement).appendChild(statusEl);

    var actionOverlay = document.createElement('div');
    actionOverlay.id = 'ai-agent-action-overlay';
    (document.body || document.documentElement).appendChild(actionOverlay);
  } catch (_) {}

  function setStatus(text, className) {
    if (!statusEl) return;
    statusEl.querySelector('.label').textContent = text;
    statusEl.className = className || '';
    // Auto-hide error pills after 5 seconds
    if (isErrorStatus(text)) {
      clearTimeout(state.errorHideTimer);
      state.errorHideTimer = setTimeout(function () {
        statusEl.style.opacity = '0';
        setTimeout(function () { statusEl.style.opacity = ''; }, 500);
      }, 5000);
    } else {
      clearTimeout(state.errorHideTimer);
      statusEl.style.opacity = '';
    }
  }

  function isErrorStatus(text) {
    if (!text) return false;
    var t = String(text);
    return /ошибк|недоступ|не найден|не удалось|ошибка/i.test(t);
  }

  function flashAction(text) {
    if (!actionOverlay) return;
    actionOverlay.textContent = text;
    actionOverlay.classList.add('visible');
    setTimeout(function () { actionOverlay.classList.remove('visible'); }, 2500);
  }

  // ---------------------------------------------------------------------------
  // Audio helpers
  // ---------------------------------------------------------------------------
  function encodeWAV(samples, sampleRate) {
    var numChannels = 1, bps = 16;
    var byteRate = sampleRate * numChannels * bps / 8;
    var blockAlign = numChannels * bps / 8;
    var dataSize = samples.length * blockAlign;
    var buf = new ArrayBuffer(44 + dataSize);
    var v = new DataView(buf);
    function ws(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    ws(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); ws(8, 'WAVE');
    ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, numChannels, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, byteRate, true); v.setUint16(32, blockAlign, true);
    v.setUint16(34, bps, true); ws(36, 'data'); v.setUint32(40, dataSize, true);
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function resample(samples, fromRate, toRate) {
    if (fromRate === toRate) return samples;
    var ratio = fromRate / toRate;
    var outLen = Math.round(samples.length / ratio);
    var r = new Float32Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var pos = i * ratio, idx = Math.floor(pos), f = pos - idx;
      r[i] = (samples[idx] || 0) + f * ((samples[idx + 1] || 0) - (samples[idx] || 0));
    }
    return r;
  }

  function cleanAudio(samples, sr) {
    var rc = 1.0 / (2.0 * Math.PI * 100), dt = 1.0 / sr, alpha = rc / (rc + dt);
    var hp = new Float32Array(samples.length);
    hp[0] = samples[0];
    for (var i = 1; i < samples.length; i++) hp[i] = alpha * (hp[i - 1] + samples[i] - samples[i - 1]);
    var gated = new Float32Array(hp.length);
    for (var i = 0; i < hp.length; i++) {
      var s = Math.max(0, i - 160), e = 0;
      for (var j = s; j < i; j++) e += hp[j] * hp[j];
      e /= (i - s + 1);
      gated[i] = e > 0.0004 ? hp[i] : 0;
    }
    var peak = 0;
    for (var i = 0; i < gated.length; i++) { var a = Math.abs(gated[i]); if (a > peak) peak = a; }
    if (peak < 1e-6) return gated;
    var gain = 0.9 / peak;
    var out = new Float32Array(gated.length);
    for (var i = 0; i < gated.length; i++) out[i] = gated[i] * gain;
    return out;
  }

  function concatChunks(chunks) {
    var len = 0;
    for (var c = 0; c < chunks.length; c++) len += chunks[c].length;
    var r = new Float32Array(len), off = 0;
    for (var c = 0; c < chunks.length; c++) { r.set(chunks[c], off); off += chunks[c].length; }
    return r;
  }

  // ---------------------------------------------------------------------------
  // Microphone
  // ---------------------------------------------------------------------------
  function ensureMicrophone() {
    if (state.mediaStream && state.mediaStream.getTracks().some(function (t) { return t.readyState === 'live'; })) return Promise.resolve(true);
    releaseMicrophone();
    var gUM = navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia;
    if (typeof gUM !== 'function') {
      console.error('[Pure Browser Agent] getUserMedia unavailable');
      return Promise.resolve(false);
    }
    return gUM.call(navigator.mediaDevices, { audio: true }).then(function (stream) {
      state.mediaStream = stream;
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      state.micSource = state.audioContext.createMediaStreamSource(stream);
      stream.getTracks().forEach(function (t) { t.addEventListener('ended', handleMicTrackEnded); });
      return true;
    }).catch(function (e) {
      console.error('[Pure Browser Agent] mic error:', e);
      return false;
    });
  }

  // The microphone track ended (browser freed the mic, another tab grabbed it,
  // or the OS dropped it). Clean up and, if the user still wants continuous
  // listening, try to reconnect automatically so the trigger does not silently die.
  function handleMicTrackEnded() {
    // Only tear down the mic if we actually still held one for this stream.
    // Guarding avoids cascading release/re-create loops when a second 'ended'
    // fires on an already-stopped track. Reconnection is gated by listeningWanted.
    var hadLiveStream = !!(state.mediaStream && state.mediaStream.getTracks().some(function (t) { return t.readyState === 'live'; }));
    if (hadLiveStream) {
      // If a command was being recorded, finalize it now (while the audio
      // context is still valid) instead of silently dropping the capture.
      if (state.isRecordingCommand) {
        try { finishCommandRecording(); } catch (_) {}
      }
      releaseMicrophone();
      state.listening = false;
      if (state.continuousTimer) { clearInterval(state.continuousTimer); state.continuousTimer = null; }
      continuousChunks = [];
      keywordCheckInFlight = false;
      updateStatusUI();
    }
    if (state.listeningWanted) scheduleMicReconnect(1);
  }

  function scheduleMicReconnect(attempt) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(function () {
      if (!state.listeningWanted) return;
      tryListenRestore();
      if (!state.listening && state.listeningWanted) scheduleMicReconnect(attempt + 1);
      else clearTimeout(state.reconnectTimer);
    }, Math.min(1500 * attempt, 15000));
  }

  // Single guarded entry point to (re)start listening. Used by the ended-event
  // reconnect AND the heartbeat, so parallel recovery attempts never overlap.
  // Returns a promise resolving true when listening became active.
  function tryListenRestore() {
    if (state.reconnectInProgress) return Promise.resolve(state.listening);
    if (state.listening) return Promise.resolve(true);
    state.reconnectInProgress = true;
    var p;
    try {
      p = startContinuousListening();
    } catch (e) {
      // A synchronous throw here (e.g. navigator.mediaDevices missing) would
      // leave reconnectInProgress stuck forever, silently killing the eager
      // restore/heartbeat — only the "Save" button would ever recover it.
      console.error('[Pure Browser Agent] tryListenRestore threw:', e);
      state.reconnectInProgress = false;
      return Promise.resolve(false);
    }
    return Promise.resolve(p).then(function () {
      state.reconnectInProgress = false;
      return state.listening;
    }).catch(function () {
      state.reconnectInProgress = false;
      return false;
    });
  }

  // Heartbeat: because the 'ended' event is unreliable under load, periodically
  // check that continuous listening is actually active when it is desired. If it
  // went silent without an ended event (rare but happens), recover. This never
  // tears down a healthy mic (listening stays true -> no-op).
  function ensureHeartbeat() {
    if (state.heartbeatTimer) return;
    state.heartbeatTimer = setInterval(function () {
      if (!state.listeningWanted) return;
      if (state.listening || state.isRecordingCommand) return;
      tryListenRestore();
    }, 4000);
  }

  function releaseMicrophone() {
    keywordCheckInFlight = false;
    if (state.recorder) { state.recorder.disconnect(); state.recorder.onaudioprocess = null; state.recorder = null; }
    if (state.micSource) { state.micSource.disconnect(); state.micSource = null; }
    if (state.audioContext) { state.audioContext.close().catch(function () {}); state.audioContext = null; }
    if (state.mediaStream) { state.mediaStream.getTracks().forEach(function (t) { t.stop(); }); state.mediaStream = null; }
  }

  // ---------------------------------------------------------------------------
  // Keyword detection -- delegated to background (server-side, port 8086)
  // ---------------------------------------------------------------------------
  function runWhisperInference(audioFloat32) {
    // Transcribe a segment via the server-side keyword endpoint and return text.
    var wavBlob = encodeWAV(audioFloat32, 16000);
    return browser.runtime.sendMessage({ type: 'KEYWORD_CHECK', audioBlob: wavBlob }).then(function (response) {
      return (response && response.text) || '';
    }).catch(function () { return ''; });
  }

  // ---------------------------------------------------------------------------
  // Continuous listening
  // ---------------------------------------------------------------------------
  var continuousChunks = [];
  var keywordCheckInFlight = false;
  var keywordInFlightSince = 0;
  // Cooldown window (ms) after a trigger hit. The trigger is blocked for a
  // full 5 s after it fires so the overlapping tail of the just-triggered
  // window cannot immediately fire again.
  var TRIGGER_COOLDOWN_MS = 5000;
  var triggerCooldownUntil = 0;
  // Whether THIS tab holds the cross-tab trigger lock (see onTriggerDetected /
  // finishCommandRecording).
  var triggerLockHeld = false;

  function startContinuousListening() {
    // Always start capture immediately, independent of the (async, fallible)
    // background GET_CONFIG round-trip — otherwise the recorder might never be
    // wired and the trigger silently dies although the microphone is on.
    state.listeningWanted = true;
    clearTimeout(state.reconnectTimer);
    ensureHeartbeat();
    keywordCheckInFlight = false;
    keywordInFlightSince = 0;
    if (state.continuousTimer) { clearInterval(state.continuousTimer); state.continuousTimer = null; }
    continuousChunks = [];
    return ensureCommandRecorder().then(function (ok) {
      if (!ok) return;
      // Defensive: if the recorder could not be wired up (e.g. the mic stream
      // was lost in the race between ensureCommandRecorder and here), do NOT
      // claim to be listening. Keeping state.listening = false lets the
      // heartbeat / reconnect logic retry instead of getting stuck "on".
      if (!state.recorder || !state.micSource) { state.listening = false; return; }
      state.listening = true;
      state.recorder.onaudioprocess = function (e) {
        if (!state.listening || state.isRecordingCommand) return;
        continuousChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      state.continuousTimer = setInterval(function () {
        // Only run one keyword check at a time. If a check is already in flight
        // (or we are recording a command), discard this window rather than piling
        // up overlapping requests that can overwhelm the single-threaded server.
        if (state.isRecordingCommand || continuousChunks.length === 0) return;
        // Self-heal: if a keyword check has been "in flight" for far longer than
        // the background's own 12s timeout (e.g. it got wedged behind heavy tool
        // LLM work on the shared server), force-clear the gate so the trigger is
        // not lost forever. "Save" (START_LISTENING) also resets this, but the
        // trigger should recover on its own during/after tool runs.
        if (keywordCheckInFlight) {
          if (Date.now() - keywordInFlightSince > 20000) {
            keywordCheckInFlight = false;
            keywordInFlightSince = 0;
          } else {
            return;
          }
        }
        // Take everything accumulated since the last tick, but keep the trailing
        // ~1 second of it in the buffer so it is also sent again at the start of
        // the next window. This overlap prevents a trigger word whose utterance
        // straddles two windows from being split and misrecognized.
        var all = continuousChunks;
        var keepChunks = [];
        var nativeRate = state.audioContext ? state.audioContext.sampleRate : 44100;
        var nativeKeep = nativeRate; // 1 second of native-rate samples
        var kept = 0;
        for (var ki = all.length - 1; ki >= 0; ki--) {
          if (kept + all[ki].length > nativeKeep) break;
          keepChunks.unshift(all[ki]);
          kept += all[ki].length;
        }
        continuousChunks = keepChunks;
        keywordCheckInFlight = true;
        keywordInFlightSince = Date.now();
        var p;
        try { p = processContinuousChunk(all); } catch (e) { keywordCheckInFlight = false; keywordInFlightSince = 0; return; }
        p.catch(function () {}).then(function () { keywordCheckInFlight = false; keywordInFlightSince = 0; });
      }, 3000);
      updateStatusUI();
      // Refresh the trigger word in the background; do not block capture on it.
      browser.runtime.sendMessage({ type: 'GET_CONFIG' }).then(function (response) {
        var tw = (response && response.config && response.config.triggerWord) || state.triggerWord;
        state.triggerWord = String(tw).toLowerCase();
      }).catch(function () {});
    });
  }

  function stopContinuousListening() {
    state.listening = false;
    state.listeningWanted = false;
    clearTimeout(state.reconnectTimer);
    if (state.heartbeatTimer) { clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
    state.reconnectInProgress = false;
    if (state.continuousTimer) { clearInterval(state.continuousTimer); state.continuousTimer = null; }
    continuousChunks = [];
    keywordCheckInFlight = false;
    keywordInFlightSince = 0;
    releaseMicrophone();
    updateStatusUI();
  }

  function processContinuousChunk(chunks) {
    var actx = state.audioContext;
    if (!actx) return Promise.resolve();
    var all = concatChunks(chunks);
    var resampled = resample(all, actx.sampleRate, 16000);
    if (!resampled.length) return Promise.resolve();
    var maxSamples = 16000 * 30;
    var offset = 0;
    function processNext() {
      if (offset >= resampled.length) return;
      var end = Math.min(offset + maxSamples, resampled.length);
      var segment = resampled.slice(offset, end);
      offset = end;
      return runWhisperInference(segment).then(function (text) {
        var tw = state.triggerWord;
        if (tw && text && text.toLowerCase().indexOf(tw) >= 0) {
          // Ignore hits inside the cooldown so the same utterance that straddles
          // two windows doesn't fire the trigger twice in a row.
          if (Date.now() >= triggerCooldownUntil) {
            onTriggerDetected();
          }
          return;
        }
        return processNext();
      }).catch(function (e) {
        console.warn('[Pure Browser Agent] keyword detection error:', e);
      });
    }
    return processNext();
  }

  // ---------------------------------------------------------------------------
  // Trigger -> record command -> send to server STT
  // ---------------------------------------------------------------------------
  // Audio cue played when the trigger word is recognized.
  function playTriggerBeep() {
    var actx = state.audioContext;
    if (!actx) return;
    try {
      var now = actx.currentTime;
      // Two quick ascending tones: "da-ding"
      var freq = [880, 1174.66];
      [0, 1].forEach(function (i) {
        var osc = actx.createOscillator();
        var gain = actx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq[i];
        gain.gain.setValueAtTime(0.0001, now + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.3, now + i * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.2);
        osc.connect(gain);
        gain.connect(actx.destination);
        osc.start(now + i * 0.12);
        osc.stop(now + i * 0.12 + 0.22);
      });
    } catch (e) {
      console.warn('[Pure Browser Agent] beep error:', e);
    }
  }

  function onTriggerDetected() {
    if (state.isRecordingCommand) return;
    if (Date.now() < triggerCooldownUntil) return;
    // Arm the local cooldown immediately so this tab cannot fire again while the
    // cross-tab acquire round-trip is in flight.
    triggerCooldownUntil = Date.now() + TRIGGER_COOLDOWN_MS;
    // The content script runs in every tab and each tab hears the same utterance,
    // so ask the background for the single global "handling a trigger" slot.
    // Without this, every open tab would record the same phrase and send it to
    // STT — the repeated-firing bug.
    browser.runtime.sendMessage({ type: 'ACQUIRE_TRIGGER' }).then(function (resp) {
      if (!resp || !resp.granted) return; // another tab is already handling it
      triggerLockHeld = true;
      // Drop the overlap tail that contains the trigger word. While the command
      // is being recorded the buffer is frozen, and it would otherwise be sent
      // to the keyword server again when the recording ends (often after the
      // cooldown expired), re-firing the trigger.
      continuousChunks = [];
      playTriggerBeep();
      setStatus('Триггер! Говорите...', 'whisper-active');
      flashAction('Триггер: "' + state.triggerWord + '"');
      startCommandRecording();
    }).catch(function () {});
  }

  // Audio cue played when the recorded phrase has been sent to the server for
  // recognition. Deliberately distinct from playTriggerBeep (start of capture):
  // this is a single descending tone ("doo...") vs the ascending "da-ding".
  function playSentBeep() {
    var actx = state.audioContext;
    if (!actx) return;
    try {
      var now = actx.currentTime;
      var osc = actx.createOscillator();
      var gain = actx.createGain();
      osc.type = 'sine';
      var t0 = now + 0.02;
      // Descend 1046.5 -> 784 over ~0.35s (C6 to G5): clearly different from the
      // start-of-recording tone.
      osc.frequency.setValueAtTime(1046.5, t0);
      osc.frequency.exponentialRampToValueAtTime(784, t0 + 0.35);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.35, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.4);
      osc.connect(gain);
      gain.connect(actx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.42);
    } catch (e) {
      console.warn('[Pure Browser Agent] sent beep error:', e);
    }
  }

  // VAD: stop after this many ms of silence, but only once speech was detected.
  var VAD_SILENCE_MS = 2000;
  // If no speech at all is detected within this time after the trigger, stop:
  // a stray trigger must not keep the microphone open for the whole hard cap.
  var VAD_NO_SPEECH_MS = 5000;
  // Hard cap regardless of speech.
  var VAD_MAX_MS = 60000;
  // Cheap mic with high, roughly stationary self-noise: gate speech as a
  // multiple of a learned noise floor rather than a fixed level.
  var VAD_THRESHOLD_RATIO = 3.0;  // speech must exceed this many times the floor
  var VAD_MIN_ABS = 0.0015;       // absolute lower bound for the gate

  // High-pass + RMS for VAD (see startCommandRecording).
  function chunkRms(samples) {
    var sum = 0, n = samples.length;
    for (var i = 0; i < n; i++) { var v = samples[i]; sum += v * v; }
    return Math.sqrt(sum / n);
  }

  // Push-to-talk / trigger: begin capturing a command immediately
  function startCommandRecording() {
    state.isRecordingCommand = true;
    state.commandAudioChunks = [];
    state.commandLastSpeech = Date.now();

    // VAD for a noisy cheap microphone. The ambient noise floor is learned
    // online: it settles quickly down to quieter frames (the true noise level)
    // but creeps up only slowly, so speech cannot inflate it. Speech is anything
    // well above that floor. Unlike the original code, the floor is not seeded
    // as a fixed "truth" from the first frame — it keeps adapting.
    var hpAlpha = 0.15;
    var noiseFloor = null;
    var speechDetected = false;

    state.recorder.onaudioprocess = function (e) {
      if (!state.isRecordingCommand) return;
      var chunk = new Float32Array(e.inputBuffer.getChannelData(0));
      state.commandAudioChunks.push(chunk);

      // High-pass filter the chunk to remove low-frequency room noise/hum.
      var hp = new Float32Array(chunk.length);
      var prevIn = 0, prevOut = 0;
      for (var i = 0; i < chunk.length; i++) {
        var x = chunk[i];
        prevOut = hpAlpha * (prevOut + x - prevIn);
        prevIn = x;
        hp[i] = prevOut;
      }

      var rms = chunkRms(hp);
      // Learn the noise floor: settle down toward quieter frames, creep up slowly.
      if (noiseFloor === null) noiseFloor = rms;
      else if (rms < noiseFloor) noiseFloor = noiseFloor * 0.8 + rms * 0.2;
      else noiseFloor = Math.min(rms, noiseFloor + 0.0005);

      var threshold = Math.max(noiseFloor * VAD_THRESHOLD_RATIO, VAD_MIN_ABS);
      if (rms >= threshold) {
        speechDetected = true;
        state.commandLastSpeech = Date.now();
      }
    };

    // Hard cap: stop recording after 60s regardless of speech.
    state.commandRecordTimer = setTimeout(finishCommandRecording, VAD_MAX_MS);

    // Watchdog: if recording somehow gets stuck (finishCommandRecording never ran
    // due to an unexpected error), force-clear the recording state after a grace
    // period so the trigger keeps working later.
    var watchdogTimer = setTimeout(function () {
      if (state.isRecordingCommand) {
        console.warn('[Pure Browser Agent] recording watchdog triggered; forcing stop');
        finishCommandRecording();
      }
    }, VAD_MAX_MS + 5000);

    // VAD poll. Before speech, give up after VAD_NO_SPEECH_MS (a stray trigger
    // must not record for the full 60 s). After speech, stop once the user has
    // been silent for VAD_SILENCE_MS.
    if (state.commandVADTimer) clearInterval(state.commandVADTimer);
    state.commandVADTimer = setInterval(function () {
      if (!state.isRecordingCommand) return;
      var silenceLimit = speechDetected ? VAD_SILENCE_MS : VAD_NO_SPEECH_MS;
      if (Date.now() - state.commandLastSpeech >= silenceLimit) {
        clearInterval(state.commandVADTimer);
        state.commandVADTimer = null;
        finishCommandRecording();
      }
    }, 250);

    notifyCommandState(true);
  }

  // Let the popup know the recording state changed (so the mic button lights up
  // green whether recording started via trigger word or the button itself).
  function notifyCommandState(active) {
    try {
      browser.runtime.sendMessage({ type: 'COMMAND_STATE', active: !!active }).catch(function () {});
    } catch (_) {}
  }

  // Ensure recorder + audio graph are wired up so command capture works even
  // when continuous listening is off (mic button as trigger alternative).
  function ensureCommandRecorder() {
    return ensureMicrophone().then(function (ok) {
      if (!ok) { setStatus('Микрофон недоступен', ''); return false; }
      // Create the recorder FIRST, even while the AudioContext is still
      // 'suspended'. Nodes can be created and connected on a suspended context;
      // they simply produce no data until it is resumed. Doing this before
      // resume() is essential: previously the recorder stayed null while we
      // awaited resume(), and callers that immediately assigned
      // state.recorder.onaudioprocess threw — which killed continuous listening
      // on the very first (programmatic) start until the user pressed "Save".
      if (!state.recorder) {
        state.recorder = state.audioContext.createScriptProcessor(4096, 1, 1);
        state.recorder.onaudioprocess = function (e) {
          if (!state.listening || state.isRecordingCommand) return;
          continuousChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        };
        state.micSource.connect(state.recorder);
        state.recorder.connect(state.audioContext.destination);
      }
      // Browsers may create the AudioContext suspended until a user gesture.
      // Just resume it in place — never tear down the mic here, or the
      // microphone icon will flicker as the stream is re-created in a loop.
      if (state.audioContext.state === 'suspended') {
        return state.audioContext.resume().then(function () { return true; }).catch(function () { return true; });
      }
      return true;
    });
  }

  function finishCommandRecording() {
    if (!state.isRecordingCommand) return;
    state.isRecordingCommand = false;
    // Release the cross-tab trigger lock so other tabs can trigger again.
    if (triggerLockHeld) {
      triggerLockHeld = false;
      browser.runtime.sendMessage({ type: 'RELEASE_TRIGGER' }).catch(function () {});
    }
    if (state.commandRecordTimer) { clearTimeout(state.commandRecordTimer); state.commandRecordTimer = null; }
    if (state.commandVADTimer) { clearInterval(state.commandVADTimer); state.commandVADTimer = null; }
    notifyCommandState(false);
    // Start the next listening window from clean audio. The overlap tail kept
    // during the command is stale (it may still contain the trigger word) and
    // would re-fire once the cooldown has expired; also hold the trigger off
    // briefly so the very next window cannot re-trigger on the command tail.
    continuousChunks = [];
    triggerCooldownUntil = Math.max(triggerCooldownUntil, Date.now() + 1500);
    if (!state.recorder) { updateStatusUI(); return; }
    state.recorder.onaudioprocess = function (e) {
      if (!state.listening || state.isRecordingCommand) return;
      continuousChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    if (state.commandAudioChunks.length === 0 || !state.audioContext) { updateStatusUI(); return; }
    setStatus('Распознавание на сервере...', 'whisper-active');
    playSentBeep();
    var all = concatChunks(state.commandAudioChunks);
    var resampled = resample(all, state.audioContext.sampleRate, 16000);
    var cleaned = cleanAudio(resampled, 16000);
    var wavBlob = encodeWAV(cleaned, 16000);
    browser.runtime.sendMessage({ type: 'STT_RESULT', audioBlob: wavBlob }, function (response) {
      if (response && response.text) flashAction('Команда: "' + response.text + '"');
      else flashAction('Не распознано');
      updateStatusUI();
    });
  }

  // highlightElement is in content-tools.js

  // ---------------------------------------------------------------------------
  // Status UI
  // ---------------------------------------------------------------------------
  function updateStatusUI() {
    if (state.listening) {
      setStatus('Слушаю...', 'whisper-active listening');
    } else {
      setStatus('Pure Browser Agent', '');
    }
  }

  // ---------------------------------------------------------------------------
  // Message handler from background/popup
  // ---------------------------------------------------------------------------
  browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    try {
      return handleContentMessage(msg, sender, sendResponse);
    } catch (e) {
      // A synchronous throw here would reach the background/tool caller as the
      // opaque Firefox error "An unexpected error occurred". Return a real one.
      try { sendResponse({ error: (e && e.message) || String(e) }); } catch (_) {}
      return false;
    }
  });

  function handleContentMessage(msg, sender, sendResponse) {
    switch (msg.type) {
      case 'CONFIG_UPDATED':
        if (msg.config) {
          state.triggerWord = (msg.config.triggerWord || 'dodecahedron').toLowerCase();
        }
        sendResponse({ ok: true });
        break;
      case 'START_LISTENING':
        startContinuousListening().then(function () { sendResponse({ ok: true }); });
        return true;
      case 'STOP_LISTENING':
        stopContinuousListening();
        sendResponse({ ok: true });
        break;
      case 'START_COMMAND':
        ensureCommandRecorder().then(function (ok) {
          if (!ok) { sendResponse({ ok: false, error: 'mic', active: false }); return; }
          playTriggerBeep();
          startCommandRecording();
          setStatus('Говорите...', 'whisper-active');
          flashAction('Микрофон: слушаю команду...');
          sendResponse({ ok: true, active: true });
        });
        return true;
      case 'STOP_COMMAND':
        finishCommandRecording();
        sendResponse({ ok: true, active: false });
        break;
      case 'TOGGLE_COMMAND':
        // The mic button can stop a recording no matter how it was started
        // (trigger or button). Content is the source of truth for state.
        if (state.isRecordingCommand) {
          finishCommandRecording();
          sendResponse({ ok: true, active: false });
        } else {
          ensureCommandRecorder().then(function (ok) {
            if (!ok) { sendResponse({ ok: false, error: 'mic', active: false }); return; }
            playTriggerBeep();
            startCommandRecording();
            setStatus('Говорите...', 'whisper-active');
            flashAction('Микрофон: слушаю команду...');
            sendResponse({ ok: true, active: true });
          });
          return true;
        }
        break;
      case 'GET_RECORDING_STATE':
        sendResponse({ active: !!state.isRecordingCommand });
        break;
      case 'GET_PAGE_TEXT':
        sendResponse({ text: (document.body.innerText || document.body.textContent || '').substring(0, 10000) });
        break;
      default:
        sendResponse({ error: 'Unknown' });
    }
  }

  // Restore state on load. Wrapped so any earlier init hiccup (UI/DOM setup)
  // cannot prevent the message listener above from staying registered.
  try {
    browser.runtime.sendMessage({ type: 'GET_CONFIG' }, function (response) {
      if (response && response.config && response.config.listeningEnabled) startContinuousListening();
    });
  } catch (_) {}
})();
