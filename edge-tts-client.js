/**
 * Universal Edge-TTS Drop-in Client (v1.0)
 * - 어떤 웹앱이든 <script src="./edge-tts-client.js"></script> 1줄만 추가하면
 *   기존 window.speechSynthesis.speak() 호출을 자동으로 가로채 고품질 Edge-TTS로 재생합니다.
 * - 기본 영어 억양: 영국식 영어 (en-GB-SoniaNeural / 남성 힌트 시 en-GB-RyanNeural)
 * - 기본 한국어 음성: ko-KR-SunHiNeural (남성 힌트 시 ko-KR-InJoonNeural)
 * - iOS Safari/PWA 오디오 잠금 자동 해제, 메모리 캐싱(200개), 프리페치, 오프라인/로컬 자동 폴백 내장
 */
(function () {
  if (typeof window === 'undefined' || window.__EDGE_TTS_UNIVERSAL_LOADED__) return;
  window.__EDGE_TTS_UNIVERSAL_LOADED__ = true;

  const currentScript = document.currentScript;
  const ds = (currentScript && currentScript.dataset) ? currentScript.dataset : {};

  const config = {
    endpoint: ds.endpoint || '/api/tts',
    enVoice: ds.enVoice || 'en-GB-SoniaNeural',
    enMaleVoice: ds.enMaleVoice || 'en-GB-RyanNeural',
    koVoice: ds.koVoice || 'ko-KR-SunHiNeural',
    koMaleVoice: ds.koMaleVoice || 'ko-KR-InJoonNeural',
    defaultEnRate: ds.enRate ? Number(ds.enRate) : 0.95,
    defaultKoRate: ds.koRate ? Number(ds.koRate) : 1.0,
    intercept: ds.intercept !== 'false',
    enabled: true
  };

  const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
  const isIOS = /iPad|iPhone|iPod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const audio = new Audio();
  audio.preload = 'auto';
  audio.playsInline = true;
  audio.setAttribute('playsinline', '');
  audio.setAttribute('webkit-playsinline', '');
  try {
    audio.preservesPitch = true;
    audio.webkitPreservesPitch = true;
  } catch (e) {}

  const audioCache = new Map();
  const inflightMap = new Map();
  let seqId = 0;
  let apiUnavailable = false;
  let audioUnlocked = false;
  let activeUtterance = null;
  let activeAbortCtrl = null;
  let isPlayingNow = false;

  const synth = window.speechSynthesis || null;
  const nativeSpeak = synth && typeof synth.speak === 'function' ? synth.speak.bind(synth) : null;
  const nativeCancel = synth && typeof synth.cancel === 'function' ? synth.cancel.bind(synth) : null;

  function canUseServer() {
    if (!config.enabled || apiUnavailable) return false;
    if (navigator.onLine === false) return false;
    const proto = window.location && window.location.protocol;
    return proto === 'http:' || proto === 'https:';
  }

  function unlockAudioOnce() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV;
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (audio.src === SILENT_WAV) audio.pause();
          audio.muted = false;
        }).catch(() => {
          audio.muted = false;
        });
      } else {
        audio.muted = false;
      }
    } catch (e) {
      try { audio.muted = false; } catch (_) {}
    }
  }

  function primeIOSGesture() {
    if (!isIOS) return;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV;
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (audio.src === SILENT_WAV) audio.pause();
          audio.muted = false;
        }).catch(() => {
          audio.muted = false;
        });
      } else {
        audio.muted = false;
      }
    } catch (e) {
      try { audio.muted = false; } catch (_) {}
    }
  }

  document.addEventListener('touchstart', unlockAudioOnce, { passive: true, capture: true });
  document.addEventListener('pointerdown', unlockAudioOnce, { passive: true, capture: true });

  function detectVoiceAndRate(text, utterance) {
    const langHint = ((utterance && utterance.lang) || (utterance && utterance.voice && utterance.voice.lang) || '').toLowerCase();
    const voiceNameHint = ((utterance && utterance.voice && utterance.voice.name) || '').toLowerCase();
    const hasHangul = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(text);
    const isKorean = langHint.startsWith('ko') || (!langHint && hasHangul);
    const wantsMale = /\b(male|ryan|thomas|daniel|guy|andrew|brian|injoon|hyunsu|남성|남자)\b/i.test(voiceNameHint);

    let voice;
    if (isKorean) {
      voice = wantsMale ? config.koMaleVoice : config.koVoice;
    } else if (langHint.startsWith('en-us') || voiceNameHint.includes('us english')) {
      voice = wantsMale ? 'en-US-AndrewMultilingualNeural' : 'en-US-AvaMultilingualNeural';
    } else {
      voice = wantsMale ? config.enMaleVoice : config.enVoice;
    }

    const rawRate = (utterance && typeof utterance.rate === 'number' && utterance.rate > 0)
      ? utterance.rate
      : (isKorean ? config.defaultKoRate : config.defaultEnRate);
    const rate = Math.max(0.5, Math.min(1.8, Math.round(rawRate * 100) / 100));

    return { voice, rate, isKorean };
  }

  function fetchAudioBlobUrl(text, voice, rate) {
    const key = `${voice}|${rate}|${text}`;
    if (audioCache.has(key)) {
      return Promise.resolve(audioCache.get(key));
    }
    if (inflightMap.has(key)) {
      return inflightMap.get(key);
    }

    const controller = new AbortController();
    activeAbortCtrl = controller;
    const timeout = setTimeout(() => controller.abort(), 7500);

    const req = fetch(config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, rate }),
      signal: controller.signal
    }).then(async (res) => {
      if (res.status === 404 || res.status === 405) {
        apiUnavailable = true;
        throw new Error('EDGE_ENDPOINT_MISSING');
      }
      if (!res.ok) throw new Error('EDGE_TTS_HTTP_' + res.status);
      const blob = await res.blob();
      if (!blob || !blob.size) throw new Error('EMPTY_AUDIO');
      const url = URL.createObjectURL(blob);
      if (audioCache.size >= 200) {
        const oldestKey = audioCache.keys().next().value;
        const oldestUrl = audioCache.get(oldestKey);
        audioCache.delete(oldestKey);
        try { URL.revokeObjectURL(oldestUrl); } catch (e) {}
      }
      audioCache.set(key, url);
      return url;
    }).finally(() => {
      clearTimeout(timeout);
      if (activeAbortCtrl === controller) activeAbortCtrl = null;
      inflightMap.delete(key);
    });

    inflightMap.set(key, req);
    return req;
  }

  function fireUtteranceCallback(utterance, eventName) {
    if (!utterance) return;
    try {
      const fn = utterance['on' + eventName];
      if (typeof fn === 'function') {
        fn.call(utterance, { type: eventName, utterance, target: utterance });
      }
      if (typeof utterance.dispatchEvent === 'function' && typeof Event === 'function') {
        utterance.dispatchEvent(new Event(eventName));
      }
    } catch (e) {}
  }

  function stopPlayback() {
    seqId += 1;
    isPlayingNow = false;
    activeUtterance = null;
    if (activeAbortCtrl) {
      try { activeAbortCtrl.abort(); } catch (e) {}
      activeAbortCtrl = null;
    }
    try {
      audio.pause();
      audio.onplaying = null;
      audio.onended = null;
      audio.onerror = null;
    } catch (e) {}
    if (nativeCancel) {
      try { nativeCancel(); } catch (e) {}
    }
  }

  function speakInternal(text, options) {
    const cleanText = String(text || '').trim();
    const utterance = options && options.utterance ? options.utterance : null;

    if (!cleanText) {
      if (utterance) {
        fireUtteranceCallback(utterance, 'start');
        fireUtteranceCallback(utterance, 'end');
      }
      return Promise.resolve();
    }

    stopPlayback();
    primeIOSGesture();
    const mySeq = ++seqId;
    activeUtterance = utterance;
    isPlayingNow = true;

    const detected = detectVoiceAndRate(cleanText, utterance);
    const voice = (options && options.voice) || detected.voice;
    const rate = (options && options.rate) || detected.rate;

    const fallbackToNative = () => {
      if (mySeq !== seqId) return;
      isPlayingNow = false;
      activeUtterance = null;
      if (nativeSpeak && utterance) {
        nativeSpeak(utterance);
      } else if (nativeSpeak && typeof SpeechSynthesisUtterance !== 'undefined') {
        const u = new SpeechSynthesisUtterance(cleanText);
        u.lang = voice.slice(0, 5);
        u.rate = rate;
        nativeSpeak(u);
      } else if (utterance) {
        fireUtteranceCallback(utterance, 'error');
      }
    };

    if (!canUseServer()) {
      fallbackToNative();
      return Promise.resolve();
    }

    return fetchAudioBlobUrl(cleanText, voice, rate)
      .then((url) => {
        if (mySeq !== seqId) return;
        return new Promise((resolve) => {
          let started = false;
          const finishOk = () => {
            if (mySeq !== seqId) return resolve();
            isPlayingNow = false;
            const u = activeUtterance;
            activeUtterance = null;
            fireUtteranceCallback(u, 'end');
            resolve();
          };
          const handleFail = () => {
            if (mySeq !== seqId) return resolve();
            fallbackToNative();
            resolve();
          };

          audio.muted = false;
          audio.onplaying = () => {
            if (mySeq !== seqId) return;
            if (!started) {
              started = true;
              fireUtteranceCallback(activeUtterance, 'start');
            }
          };
          audio.onended = finishOk;
          audio.onerror = handleFail;
          audio.src = url;
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(handleFail);
          }
        });
      })
      .catch(() => {
        fallbackToNative();
      });
  }

  // 기존 웹앱의 window.speechSynthesis 자동 가로채기
  if (synth && config.intercept) {
    try {
      synth.speak = function (utterance) {
        if (!utterance) return;
        speakInternal(utterance.text || '', { utterance });
      };
      synth.cancel = function () {
        stopPlayback();
      };
      Object.defineProperty(synth, 'speaking', {
        configurable: true,
        get: function () { return isPlayingNow; }
      });
    } catch (e) {}
  }

  // 직접 호출용 공개 API
  window.EdgeTTS = {
    speak: function (text, opts) {
      return speakInternal(text, opts || {});
    },
    stop: stopPlayback,
    prefetch: function (text, opts) {
      const cleanText = String(text || '').trim();
      if (!cleanText || !canUseServer()) return;
      const detected = detectVoiceAndRate(cleanText, opts || {});
      const voice = (opts && opts.voice) || detected.voice;
      const rate = (opts && opts.rate) || detected.rate;
      fetchAudioBlobUrl(cleanText, voice, rate).catch(() => {});
    },
    configure: function (nextOpts) {
      Object.assign(config, nextOpts || {});
    },
    getConfig: function () {
      return Object.assign({}, config);
    }
  };
})();
