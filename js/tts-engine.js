/**
 * js/tts-engine.js (평신도용 패키지 v1)
 * - iPhone · iPad (iOS/iPadOS): 기본 저음질 '유나(Yuna)' 대신 설치된 Siri / 향상된 음질(Enhanced) / 프리미엄(Premium) 음성 최우선 자동 선별
 * - Android · Chrome · PC: Google 음성 AI 고품질(Google 한국의, Google UK/US English 등) 최우선 자동 선별
 * - 주일 단위 연속 낭독(speakSequence) 및 반복·한영 교차 재생 지원
 */
(function (global) {
  const EDGE_WSS_BASE =
    "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";

  function detectPlatform() {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    const platform = (typeof navigator !== "undefined" && navigator.platform) || "";
    const maxTouch = (typeof navigator !== "undefined" && navigator.maxTouchPoints) || 0;
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && maxTouch > 1);
    const isAndroid = /Android/i.test(ua);
    return { isIOS, isAndroid };
  }

  class CatechismTTSEngine {
    constructor(options = {}) {
      this.platform = detectPlatform();
      this.config = Object.assign(
        {
          engineMode: "neural_auto",
          englishAccent: "en-GB",
          koVoiceURI: "",
          enGbVoiceURI: "",
          enUsVoiceURI: "",
          googleApiKey: "",
          rate: 0.95
        },
        options
      );
      this.currentAudio = null;
      this.currentWs = null;
      this.cancelRequested = false;
      this.seqToken = 0;
      this.voices = [];
      this.onStatus = options.onStatus || (() => {});
      this.onVoicesReady = options.onVoicesReady || (() => {});
      this._initVoices();
    }

    _initVoices() {
      if (!("speechSynthesis" in window)) return;
      const load = () => {
        const list = window.speechSynthesis.getVoices() || [];
        if (list.length > 0) {
          this.voices = list;
          this.onVoicesReady(list);
        }
      };
      setTimeout(load, 0);
      window.speechSynthesis.onvoiceschanged = load;
      setTimeout(load, 200);
      setTimeout(load, 700);
      setTimeout(load, 1500);
    }

    getVoices() {
      if ("speechSynthesis" in window) {
        const latest = window.speechSynthesis.getVoices() || [];
        if (latest.length > 0) this.voices = latest;
      }
      return this.voices;
    }

    _scoreVoice(v, targetLocale) {
      const name = (v.name || "").toLowerCase();
      const uri = (v.voiceURI || "").toLowerCase();
      const lang = (v.lang || "").toLowerCase().replace("_", "-");
      const norm = (targetLocale || "").toLowerCase();
      let s = 0;

      if (lang === norm) s += 40;
      else if (lang.startsWith(norm.split("-")[0])) s += 15;

      if (this.platform.isIOS) {
        if (name.includes("siri") || uri.includes("siri")) s += 120;
        if (name.includes("premium") || uri.includes("premium")) s += 105;
        if (name.includes("enhanced") || uri.includes("enhanced") || name.includes("향상된")) s += 95;
        if (uri.includes("eloquence") || name.includes("compact")) s -= 40;

        if (norm === "ko-kr") {
          if (name.includes("jian") || name.includes("지안")) s += 70;
          if (name.includes("minsu") || name.includes("민수")) s += 70;
          if (name.includes("sora") || name.includes("소라")) s += 65;
          if (name.includes("hyunsu") || name.includes("현수")) s += 65;
          if (name.includes("yuna") || name.includes("유나")) {
            if (!name.includes("siri") && !name.includes("enhanced") && !name.includes("premium") && !uri.includes("enhanced") && !uri.includes("premium")) {
              s -= 80;
            }
          }
        } else if (norm === "en-gb") {
          if (name.includes("daniel") || name.includes("arthur") || name.includes("stephanie") || name.includes("martha") || name.includes("kate") || name.includes("oliver") || name.includes("serena")) s += 55;
        } else if (norm === "en-us") {
          if (name.includes("ava") || name.includes("allison") || name.includes("samantha") || name.includes("nicky") || name.includes("aaron") || name.includes("alex") || name.includes("tom") || name.includes("zoe")) s += 55;
        }
      } else {
        if (name.includes("google")) s += 110;
        if (name.includes("natural") || name.includes("neural")) s += 90;
        if (name.includes("online")) s += 40;
        if (name.includes("enhanced") || name.includes("premium") || name.includes("siri")) s += 50;
        if (norm === "ko-kr" && (name.includes("google") || name.includes("한국") || name.includes("sunhi") || name.includes("injoon"))) s += 35;
        if (norm === "en-gb" && (name.includes("uk english") || name.includes("sonia") || name.includes("libby") || name.includes("ryan"))) s += 35;
        if (norm === "en-us" && (name.includes("us english") || name.includes("jenny") || name.includes("aria") || name.includes("guy"))) s += 35;
      }

      return s;
    }

    getSortedVoicesForLocale(localeOrPrefix) {
      const target = localeOrPrefix.toLowerCase();
      const baseLang = target.split("-")[0];
      const list = this.getVoices().filter(v => {
        const l = (v.lang || "").toLowerCase().replace("_", "-");
        if (target === "en-gb" || target === "en-us") {
          return l === target;
        }
        return l === target || l.startsWith(baseLang);
      });
      return list.sort((a, b) => this._scoreVoice(b, target) - this._scoreVoice(a, target));
    }

    getVoicesByLocale(prefixOrExact) {
      return this.getSortedVoicesForLocale(prefixOrExact);
    }

    formatVoiceDisplayName(v) {
      let label = v.name || v.voiceURI || "Voice";
      const uri = (v.voiceURI || "").toLowerCase();
      const lower = label.toLowerCase();
      if (this.platform.isIOS) {
        if ((lower.includes("siri") || uri.includes("siri")) && !lower.includes("siri")) {
          label += " [Siri 고품질]";
        } else if ((lower.includes("enhanced") || uri.includes("enhanced")) && !lower.includes("enhanced") && !label.includes("향상")) {
          label += " [향상된 음질]";
        } else if ((lower.includes("premium") || uri.includes("premium")) && !lower.includes("premium")) {
          label += " [프리미엄]";
        } else if ((lower.includes("yuna") || lower.includes("유나")) && !lower.includes("enhanced") && !lower.includes("premium") && !lower.includes("siri")) {
          label += " (기본)";
        }
      } else if (lower.includes("google")) {
        label += " [Google AI]";
      }
      return label;
    }

    updateConfig(partial) {
      Object.assign(this.config, partial);
    }

    getConfig() {
      return { ...this.config };
    }

    stop() {
      this.cancelRequested = true;
      this.seqToken += 1;
      if (this.currentWs) {
        try { this.currentWs.close(); } catch (_) {}
        this.currentWs = null;
      }
      if (this.currentAudio) {
        try {
          this.currentAudio.pause();
          this.currentAudio.src = "";
        } catch (_) {}
        this.currentAudio = null;
      }
      if ("speechSynthesis" in window) {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
    }

    _resolveTarget(langKey) {
      if (langKey === "ko") {
        return {
          locale: "ko-KR",
          selectedURI: this.config.koVoiceURI || "",
          edgeVoice: "ko-KR-SunHiNeural",
          cloudVoice: "ko-KR-Neural2-C",
          label: "한국어"
        };
      }
      const accent = this.config.englishAccent === "en-US" ? "en-US" : "en-GB";
      if (accent === "en-US") {
        return {
          locale: "en-US",
          selectedURI: this.config.enUsVoiceURI || "",
          edgeVoice: "en-US-JennyNeural",
          cloudVoice: "en-US-Neural2-J",
          label: "영어(미국식)"
        };
      }
      return {
        locale: "en-GB",
        selectedURI: this.config.enGbVoiceURI || "",
        edgeVoice: "en-GB-SoniaNeural",
        cloudVoice: "en-GB-Neural2-B",
        label: "영어(영국식)"
      };
    }

    _pickBestVoice(locale, preferredURI) {
      const allVoices = this.getVoices();
      if (!allVoices.length) return null;

      if (preferredURI) {
        const matched = allVoices.find(v => v.voiceURI === preferredURI || v.name === preferredURI);
        if (matched) return matched;
      }

      const exactSorted = this.getSortedVoicesForLocale(locale);
      if (exactSorted.length > 0) return exactSorted[0];

      const fallbackSorted = this.getSortedVoicesForLocale(locale.split("-")[0]);
      return fallbackSorted.length > 0 ? fallbackSorted[0] : null;
    }

    _splitSentences(text) {
      const parts = text
        .replace(/([.?!。])\s+/g, "$1|")
        .split("|")
        .map(s => s.trim())
        .filter(Boolean);
      return parts.length ? parts : [text];
    }

    async _speakSingleNoStop(text, langKey) {
      const cleanText = String(text || "").replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim();
      if (!cleanText || this.cancelRequested) return;

      const target = this._resolveTarget(langKey);

      if (this.config.googleApiKey && this.config.googleApiKey.trim().length > 10) {
        try {
          this.onStatus(`Google Cloud Neural2 (${target.label}) 생성 중...`);
          await this._speakGoogleCloud(cleanText, target);
          return;
        } catch (_) {}
      }

      if (this.config.engineMode === "edge_first") {
        try {
          this.onStatus(`Edge Neural AI (${target.label}) 연결 중...`);
          await this._tryEdgeQuick(cleanText, target, 2000);
          return;
        } catch (_) {}
      }

      await this._speakHighQualityBrowser(cleanText, target);
    }

    async speak(text, langKey) {
      this.stop();
      this.cancelRequested = false;
      await this._speakSingleNoStop(text, langKey);
    }

    /**
     * 연속 낭독 재생 (주일 단위 연속 듣기용)
     * queue: [{ text, lang, label }]
     * options: { repeat: 1 | 3 | 0(무한), onStep: (label, round, repeat) => void, onDone: () => void }
     */
    async speakSequence(queue, options = {}) {
      this.stop();
      this.cancelRequested = false;
      const myToken = this.seqToken;
      const repeat = Number(options.repeat ?? 1);
      const onStep = options.onStep || (() => {});
      const onPauseTick = options.onPauseTick || (() => {});
      const onDone = options.onDone || (() => {});

      let round = 1;
      while (!this.cancelRequested && myToken === this.seqToken) {
        for (let i = 0; i < queue.length; i++) {
          if (this.cancelRequested || myToken !== this.seqToken) return;
          const item = queue[i];
          onStep(item.label || "", round, repeat, i, queue.length);
          if (item.type === "pause") {
            const totalMs = Math.max(500, Number(item.durationMs || 4000));
            const totalSec = Math.ceil(totalMs / 1000);
            const startTs = Date.now();
            while (!this.cancelRequested && myToken === this.seqToken) {
              const elapsed = Date.now() - startTs;
              const remainMs = Math.max(0, totalMs - elapsed);
              const remainSec = Math.ceil(remainMs / 1000);
              onPauseTick(remainSec, totalSec, remainMs, totalMs, item);
              if (remainMs <= 0) break;
              await new Promise(r => setTimeout(r, 100));
            }
            if (this.cancelRequested || myToken !== this.seqToken) return;
            continue;
          }
          await this._speakSingleNoStop(item.text, item.lang);
          if (this.cancelRequested || myToken !== this.seqToken) return;
          await new Promise(r => setTimeout(r, 380));
        }
        if (repeat > 0 && round >= repeat) break;
        round += 1;
        await new Promise(r => setTimeout(r, 650));
      }
      if (!this.cancelRequested && myToken === this.seqToken) {
        this.onStatus("연속 재생 완료");
        onDone();
      }
    }

    async _speakGoogleCloud(text, target) {
      const key = this.config.googleApiKey.trim();
      const res = await fetch(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            input: { text },
            voice: { languageCode: target.locale, name: target.cloudVoice },
            audioConfig: { audioEncoding: "MP3", speakingRate: Number(this.config.rate || 0.95) }
          })
        }
      );
      const data = await res.json();
      if (!res.ok || !data.audioContent) throw new Error("Cloud TTS error");
      return new Promise((resolve, reject) => {
        const audio = new Audio("data:audio/mp3;base64," + data.audioContent);
        this.currentAudio = audio;
        this.onStatus(`Google AI 음성 재생 중 · ${target.label} · ${this.config.rate}x`);
        audio.onended = () => { this.onStatus("재생 완료"); resolve(); };
        audio.onerror = () => reject(new Error("Audio error"));
        audio.play().catch(reject);
      });
    }

    _tryEdgeQuick(text, target, timeoutMs) {
      return new Promise((resolve, reject) => {
        if (typeof WebSocket === "undefined") {
          reject(new Error("No WebSocket"));
          return;
        }
        const reqId = Math.random().toString(16).slice(2, 18) + Math.random().toString(16).slice(2, 18);
        const ws = new WebSocket(`${EDGE_WSS_BASE}&ConnectionId=${reqId}`);
        this.currentWs = ws;
        ws.binaryType = "arraybuffer";
        const chunks = [];
        let done = false;

        const abort = (msg) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { ws.close(); } catch (_) {}
          reject(new Error(msg));
        };

        const timer = setTimeout(() => abort("Timeout"), timeoutMs);

        ws.onopen = () => {
          ws.send(
            `X-Timestamp:${new Date().toString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
            JSON.stringify({ context: { synthesis: { audio: { outputFormat: "audio-24khz-48kbitrate-mono-mp3" } } } })
          );
          const ratePct = Math.round((Number(this.config.rate || 0.95) - 1) * 100);
          const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;
          const safeText = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          ws.send(
            `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n` +
            `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${target.locale}'>` +
            `<voice name='${target.edgeVoice}'><prosody rate='${rateStr}'>${safeText}</prosody></voice></speak>`
          );
        };

        ws.onmessage = (ev) => {
          if (typeof ev.data === "string" && ev.data.includes("Path:turn.end")) {
            clearTimeout(timer);
            ws.close();
            if (!chunks.length) { abort("Empty audio"); return; }
            const blob = new Blob(chunks, { type: "audio/mp3" });
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            this.currentAudio = audio;
            this.onStatus(`Edge Neural 재생 중 · ${target.label} · ${this.config.rate}x`);
            audio.onended = () => {
              URL.revokeObjectURL(url);
              this.onStatus("재생 완료");
              if (!done) { done = true; resolve(); }
            };
            audio.onerror = () => { URL.revokeObjectURL(url); abort("Audio play error"); };
            audio.play().catch(e => abort(e.message));
          } else if (ev.data instanceof ArrayBuffer) {
            const view = new Uint8Array(ev.data);
            if (view.length > 2) {
              const hdrLen = (view[0] << 8) | view[1];
              if (2 + hdrLen < view.length) chunks.push(view.slice(2 + hdrLen));
            }
          }
        };

        ws.onerror = () => abort("WS error");
      });
    }

    _speakHighQualityBrowser(text, target) {
      return new Promise((resolve) => {
        if (!("speechSynthesis" in window)) {
          this.onStatus("이 브라우저는 음성 합성을 지원하지 않습니다.");
          resolve();
          return;
        }

        const sentences = this._splitSentences(text);
        const voice = this._pickBestVoice(target.locale, target.selectedURI);
        const voiceLabel = voice ? this.formatVoiceDisplayName(voice) : target.locale;
        const rateVal = Number(this.config.rate || 0.95);
        const engineTag = this.platform.isIOS ? "iOS 고품질 음성" : "Google AI 음성";

        let idx = 0;
        const speakNext = () => {
          if (this.cancelRequested || idx >= sentences.length) {
            if (!this.cancelRequested) this.onStatus("재생 완료");
            resolve();
            return;
          }
          const utter = new SpeechSynthesisUtterance(sentences[idx]);
          utter.lang = voice ? voice.lang : target.locale;
          if (voice) utter.voice = voice;
          utter.rate = rateVal;
          utter.pitch = 1.0;

          this.onStatus(`${engineTag} 재생 중 · ${target.label} (${voiceLabel}) · ${rateVal}x`);

          utter.onend = () => {
            idx += 1;
            speakNext();
          };
          utter.onerror = (e) => {
            if (e && (e.error === "interrupted" || e.error === "canceled")) {
              resolve();
              return;
            }
            idx += 1;
            speakNext();
          };

          try { window.speechSynthesis.resume(); } catch (_) {}
          window.speechSynthesis.speak(utter);
        };

        setTimeout(speakNext, 35);
      });
    }
  }

  global.CatechismTTSEngine = CatechismTTSEngine;
})(window);
