/**
 * 色感記憶（單機繁體中文版）
 * 統一遊戲設定（同時套用於單人遊戲與雙人面對面對戰）：
 * - 關卡數：2 ～ 5 關
 * - 各關讀取顏色時間：3 秒、5 秒、7 秒（可逐關獨立設定）
 * - 各關挑戰時間限制：無時間限制 或 5 ～ 20 秒（可逐關獨立設定）
 */
(() => {
  const MAX_ROUNDS = 5;
  const MEMORIZE_OPTIONS = [3, 5, 7];
  const CHALLENGE_MIN = 5;
  const CHALLENGE_MAX = 20;
  const STORAGE_SETTINGS_KEY = 'color_recall_settings_v1';
  const STORAGE_BEST_AVG_KEY = 'color_recall_solo_best_avg_v2';

  function createDefaultSettings() {
    return {
      roundCount: 5,
      memorizeSeconds: [5, 5, 5, 5, 5],
      challengeSeconds: [10, 15, 20, 20, 20], // 0 表示無時間限制
    };
  }

  function sanitizeSettings(raw) {
    const def = createDefaultSettings();
    if (!raw || typeof raw !== 'object') return def;

    const roundCount = Number.isInteger(raw.roundCount)
      ? Math.max(2, Math.min(MAX_ROUNDS, raw.roundCount))
      : def.roundCount;

    const memorizeSeconds = Array.from({ length: MAX_ROUNDS }, (_, i) => {
      const v = Array.isArray(raw.memorizeSeconds) ? Number(raw.memorizeSeconds[i]) : def.memorizeSeconds[i];
      return MEMORIZE_OPTIONS.includes(v) ? v : def.memorizeSeconds[i];
    });

    const challengeSeconds = Array.from({ length: MAX_ROUNDS }, (_, i) => {
      const v = Array.isArray(raw.challengeSeconds) ? Number(raw.challengeSeconds[i]) : def.challengeSeconds[i];
      if (v === 0) return 0;
      if (Number.isInteger(v) && v >= CHALLENGE_MIN && v <= CHALLENGE_MAX) return v;
      return def.challengeSeconds[i];
    });

    return { roundCount, memorizeSeconds, challengeSeconds };
  }

  function loadSettings() {
    try {
      const text = localStorage.getItem(STORAGE_SETTINGS_KEY);
      return text ? sanitizeSettings(JSON.parse(text)) : createDefaultSettings();
    } catch (_) {
      return createDefaultSettings();
    }
  }

  function saveSettings(cfg) {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(cfg));
    } catch (_) {}
  }

  let settings = loadSettings();
  let draftSettings = null;

  function formatChallengeShort(sec) {
    return sec === 0 ? '不限時' : `${sec}秒`;
  }

  function formatChallengeLong(sec) {
    return sec === 0 ? '無時間限制' : `${sec} 秒`;
  }

  /* ==================== 音效合成器（Web Audio API，免外部音檔） ==================== */
  const Sound = (() => {
    let ctx = null;
    let enabled = true;

    function ensureCtx() {
      if (!enabled) return null;
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) ctx = new AudioCtx();
      }
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function tone(freq, duration = 0.08, type = 'sine', gainVal = 0.08, delay = 0) {
      const c = ensureCtx();
      if (!c) return;
      const now = c.currentTime + delay;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    return {
      isEnabled: () => enabled,
      toggle() {
        enabled = !enabled;
        if (enabled) tone(520, 0.07, 'sine', 0.06);
        return enabled;
      },
      tick(urgent = false) {
        tone(urgent ? 880 : 620, 0.055, 'triangle', urgent ? 0.075 : 0.045);
      },
      startChallenge() {
        tone(440, 0.08, 'sine', 0.06, 0);
        tone(660, 0.12, 'sine', 0.07, 0.07);
      },
      lock() {
        tone(740, 0.07, 'sine', 0.065);
      },
      reveal(score) {
        if (score >= 9.0) {
          tone(523.25, 0.1, 'sine', 0.07, 0);
          tone(659.25, 0.1, 'sine', 0.07, 0.07);
          tone(783.99, 0.18, 'sine', 0.08, 0.14);
        } else if (score >= 7.0) {
          tone(440, 0.1, 'sine', 0.065, 0);
          tone(554.37, 0.14, 'sine', 0.065, 0.08);
        } else {
          tone(330, 0.12, 'triangle', 0.06, 0);
          tone(277.18, 0.16, 'triangle', 0.06, 0.09);
        }
      },
      fanfare() {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
          tone(f, 0.18, 'sine', 0.075, idx * 0.08);
        });
      },
    };
  })();

  /* ==================== 垂直 HSB 滑桿控制器（支援多點觸控 & 180° 旋轉） ==================== */
  class HsbSliderGroup {
    constructor(rootEl, { rotated180 = false, onChange }) {
      this.rootEl = rootEl;
      this.rotated180 = rotated180;
      this.onChange = onChange;
      this.color = { h: 180, s: 50, b: 50 };
      this.enabled = true;

      this.shells = {
        h: rootEl.querySelector('[data-track="h"]'),
        s: rootEl.querySelector('[data-track="s"]'),
        b: rootEl.querySelector('[data-track="b"]'),
      };
      this.thumbs = {
        h: rootEl.querySelector('[data-thumb="h"]'),
        s: rootEl.querySelector('[data-thumb="s"]'),
        b: rootEl.querySelector('[data-thumb="b"]'),
      };
      this.values = {
        h: rootEl.querySelector('[data-value="h"]'),
        s: rootEl.querySelector('[data-value="s"]'),
        b: rootEl.querySelector('[data-value="b"]'),
      };
      this.satBg = rootEl.querySelector('.track-sat');
      this.briBg = rootEl.querySelector('.track-bri');

      this._bindEvents();
      this.render();
    }

    setColor(color) {
      this.color = { h: color.h, s: color.s, b: color.b };
      this.render();
    }

    setEnabled(flag) {
      this.enabled = flag;
    }

    _bindEvents() {
      ['h', 's', 'b'].forEach((ch) => {
        const shell = this.shells[ch];
        let activePointerId = null;

        const updateFromEvent = (e) => {
          const rect = shell.getBoundingClientRect();
          if (rect.height <= 0) return;
          const rawRatio = this.rotated180
            ? (rect.bottom - e.clientY) / rect.height
            : (e.clientY - rect.top) / rect.height;
          const ratio = Math.max(0, Math.min(1, rawRatio));

          if (ch === 'h') {
            this.color.h = Math.round(ratio * 360);
          } else if (ch === 's') {
            this.color.s = Math.round((1 - ratio) * 100);
          } else {
            this.color.b = Math.round((1 - ratio) * 100);
          }
          this.render();
          if (this.onChange) this.onChange({ ...this.color });
        };

        shell.addEventListener('pointerdown', (e) => {
          if (!this.enabled) return;
          e.preventDefault();
          activePointerId = e.pointerId;
          shell.classList.add('dragging');
          try { shell.setPointerCapture(e.pointerId); } catch (_) {}
          updateFromEvent(e);
        });

        shell.addEventListener('pointermove', (e) => {
          if (!this.enabled || activePointerId !== e.pointerId) return;
          e.preventDefault();
          updateFromEvent(e);
        });

        const release = (e) => {
          if (activePointerId !== e.pointerId) return;
          activePointerId = null;
          shell.classList.remove('dragging');
        };
        shell.addEventListener('pointerup', release);
        shell.addEventListener('pointercancel', release);

        shell.addEventListener('keydown', (e) => {
          if (!this.enabled) return;
          const step = e.shiftKey ? 10 : 2;
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            if (ch === 'h') this.color.h = (this.color.h - step + 360) % 360;
            else this.color[ch] = Math.min(100, this.color[ch] + step);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            if (ch === 'h') this.color.h = (this.color.h + step) % 360;
            else this.color[ch] = Math.max(0, this.color[ch] - step);
          } else {
            return;
          }
          this.render();
          if (this.onChange) this.onChange({ ...this.color });
        });
      });
    }

    render() {
      const { h, s, b } = this.color;
      this.thumbs.h.style.top = `${(h / 360) * 100}%`;
      this.thumbs.s.style.top = `${(1 - s / 100) * 100}%`;
      this.thumbs.b.style.top = `${(1 - b / 100) * 100}%`;

      this.values.h.textContent = `${Math.round(h)}°`;
      this.values.s.textContent = `${Math.round(s)}%`;
      this.values.b.textContent = `${Math.round(b)}%`;

      const satTop = ColorMath.hsbToCss({ h, s: 100, b });
      const satBot = ColorMath.hsbToCss({ h, s: 0, b });
      this.satBg.style.background = `linear-gradient(to bottom, ${satTop}, ${satBot})`;

      const briTop = ColorMath.hsbToCss({ h, s, b: 100 });
      this.briBg.style.background = `linear-gradient(to bottom, ${briTop}, #000000)`;
    }
  }

  /* ==================== DOM 參照 ==================== */
  const dom = {
    body: document.body,
    screenHome: document.getElementById('screen-home'),
    screenSolo: document.getElementById('screen-solo'),
    screenVersus: document.getElementById('screen-versus'),
    btnHomeLogo: document.getElementById('btn-home-logo'),
    btnOpenSettingsTop: document.getElementById('btn-open-settings-top'),
    btnOpenSettings: document.getElementById('btn-open-settings'),
    btnExitGame: document.getElementById('btn-exit-game'),
    btnSound: document.getElementById('btn-sound'),
    btnTheme: document.getElementById('btn-theme'),
    homeBestScore: document.getElementById('home-best-score'),
    homeSettingsSummary: document.getElementById('home-settings-summary'),
    homeSoloMeta: document.getElementById('home-solo-meta'),
    homeSoloSub: document.getElementById('home-solo-sub'),
    homeVersusMeta: document.getElementById('home-versus-meta'),
    homeVersusSub: document.getElementById('home-versus-sub'),
    btnStartSolo: document.getElementById('btn-start-solo'),
    btnStartVersus: document.getElementById('btn-start-versus'),

    // 設定彈窗
    settingsModal: document.getElementById('settings-modal'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    btnResetSettings: document.getElementById('btn-reset-settings'),
    btnSaveSettings: document.getElementById('btn-save-settings'),
    settingRoundCount: document.getElementById('setting-round-count'),
    settingPerRoundList: document.getElementById('setting-per-round-list'),

    // 單人模式
    soloPlayCard: document.getElementById('solo-play-card'),
    soloRoundPill: document.getElementById('solo-round-pill'),
    soloPhasePill: document.getElementById('solo-phase-pill'),
    soloTimerDisplay: document.getElementById('solo-timer-display'),
    soloTimerBar: document.getElementById('solo-timer-bar'),
    soloMemorizeView: document.getElementById('solo-memorize-view'),
    soloMemorizeBig: document.getElementById('solo-memorize-big'),
    soloNextChallengeHint: document.getElementById('solo-next-challenge-hint'),
    soloChallengeView: document.getElementById('solo-challenge-view'),
    soloSlidersEl: document.getElementById('solo-sliders'),
    btnSoloSubmit: document.getElementById('btn-solo-submit'),
    soloRoundResult: document.getElementById('solo-round-result'),
    soloRrPill: document.getElementById('solo-rr-pill'),
    soloRrLimit: document.getElementById('solo-rr-limit'),
    soloRrTargetSwatch: document.getElementById('solo-rr-target-swatch'),
    soloRrTargetHsb: document.getElementById('solo-rr-target-hsb'),
    soloRrGuessSwatch: document.getElementById('solo-rr-guess-swatch'),
    soloRrGuessHsb: document.getElementById('solo-rr-guess-hsb'),
    soloRrScore: document.getElementById('solo-rr-score'),
    soloRrCaption: document.getElementById('solo-rr-caption'),
    soloRrMeta: document.getElementById('solo-rr-meta'),
    btnSoloNext: document.getElementById('btn-solo-next'),
    soloFinal: document.getElementById('solo-final'),
    soloFinalGrade: document.getElementById('solo-final-grade'),
    soloFinalTotal: document.getElementById('solo-final-total'),
    soloFinalMax: document.getElementById('solo-final-max'),
    soloFinalAvg: document.getElementById('solo-final-avg'),
    soloFinalRecord: document.getElementById('solo-final-record'),
    soloFinalList: document.getElementById('solo-final-list'),
    btnSoloReplay: document.getElementById('btn-solo-replay'),
    btnSoloHome: document.getElementById('btn-solo-home'),

    // 雙人模式
    versusDividerStatus: document.getElementById('versus-divider-status'),
    btnVersusExit: document.getElementById('btn-versus-exit'),
  };

  function getVersusEls(playerKey) {
    return {
      stage: document.getElementById(`v-${playerKey}-stage`),
      round: document.querySelector(`[data-v-round="${playerKey}"]`),
      timer: document.querySelector(`[data-v-timer="${playerKey}"]`),
      bar: document.querySelector(`[data-v-bar="${playerKey}"]`),
      memorize: document.querySelector(`[data-v-memorize="${playerKey}"]`),
      memBig: document.querySelector(`[data-v-mem-big="${playerKey}"]`),
      memHint: document.querySelector(`[data-v-mem-hint="${playerKey}"]`),
      challenge: document.querySelector(`[data-v-challenge="${playerKey}"]`),
      slidersEl: document.querySelector(`[data-v-sliders="${playerKey}"]`),
      submitBtn: document.querySelector(`[data-v-submit="${playerKey}"]`),
      locked: document.querySelector(`[data-v-locked="${playerKey}"]`),
      rr: document.querySelector(`[data-v-rr="${playerKey}"]`),
      rrTarget: document.querySelector(`[data-v-rr-target="${playerKey}"]`),
      rrTargetHsb: document.querySelector(`[data-v-rr-target-hsb="${playerKey}"]`),
      rrOwn: document.querySelector(`[data-v-rr-own="${playerKey}"]`),
      rrOwnHsb: document.querySelector(`[data-v-rr-own-hsb="${playerKey}"]`),
      rrOutcome: document.querySelector(`[data-v-rr-outcome="${playerKey}"]`),
      rrMyScore: document.querySelector(`[data-v-rr-my-score="${playerKey}"]`),
      rrOppScore: document.querySelector(`[data-v-rr-opp-score="${playerKey}"]`),
      rrCum: document.querySelector(`[data-v-rr-cum="${playerKey}"]`),
      nextBtn: document.querySelector(`[data-v-next="${playerKey}"]`),
      final: document.querySelector(`[data-v-final="${playerKey}"]`),
      finalBanner: document.querySelector(`[data-v-final-banner="${playerKey}"]`),
      finalNums: document.querySelector(`[data-v-final-nums="${playerKey}"]`),
      finalStrip: document.querySelector(`[data-v-final-strip="${playerKey}"]`),
      replayBtn: document.querySelector(`[data-v-replay="${playerKey}"]`),
      homeBtn: document.querySelector(`[data-v-home="${playerKey}"]`),
    };
  }

  const vDom = {
    p1: getVersusEls('p1'),
    p2: getVersusEls('p2'),
  };

  /* ==================== 設定摘要與設定彈窗渲染 ==================== */
  function summarizeArray(arr, formatter) {
    const allSame = arr.every((v) => v === arr[0]);
    if (allSame) return `全部 ${formatter(arr[0])}`;
    return arr.map(formatter).join(' / ');
  }

  function refreshHomeSettingsSummary() {
    const n = settings.roundCount;
    const memSlice = settings.memorizeSeconds.slice(0, n);
    const chalSlice = settings.challengeSeconds.slice(0, n);

    const memText = summarizeArray(memSlice, (v) => `${v}秒`);
    const chalText = summarizeArray(chalSlice, formatChallengeShort);

    dom.homeSettingsSummary.textContent = `${n} 關 · 讀取 ${memText} · 挑戰 ${chalText}`;
    dom.homeSoloMeta.textContent = `${n} 關卡 · 結算總分與平均`;
    dom.homeSoloSub.textContent = `讀取：${memText} · 挑戰：${chalText}`;
    dom.homeVersusMeta.textContent = `${n} 關卡 · 同色較勁 · 上下反轉分割`;
    dom.homeVersusSub.textContent = `讀取：${memText} · 挑戰：${chalText}`;
  }

  function renderSettingsModal() {
    if (!draftSettings) return;

    // 關卡數量按鈕
    dom.settingRoundCount.querySelectorAll('[data-rounds]').forEach((btn) => {
      const val = Number(btn.getAttribute('data-rounds'));
      btn.classList.toggle('active', val === draftSettings.roundCount);
    });

    // 各關卡獨立設定列
    dom.settingPerRoundList.innerHTML = '';
    for (let i = 0; i < draftSettings.roundCount; i++) {
      const memVal = draftSettings.memorizeSeconds[i];
      const chalVal = draftSettings.challengeSeconds[i];

      const row = document.createElement('div');
      row.className = 'per-round-row';

      const memBtnsHtml = MEMORIZE_OPTIONS.map(
        (sec) =>
          `<button class="pr-mem-btn${memVal === sec ? ' active' : ''}" type="button" data-pr-mem="${i}" data-sec="${sec}">${sec}秒</button>`
      ).join('');

      let chalOptsHtml = `<option value="0"${chalVal === 0 ? ' selected' : ''}>無時間限制</option>`;
      for (let s = CHALLENGE_MIN; s <= CHALLENGE_MAX; s++) {
        chalOptsHtml += `<option value="${s}"${chalVal === s ? ' selected' : ''}>${s} 秒</option>`;
      }

      row.innerHTML = `
        <div class="pr-label">第 ${i + 1} 關</div>
        <div class="pr-mem-group">
          <span class="pr-sub-tag">讀取</span>
          ${memBtnsHtml}
        </div>
        <div class="pr-chal-wrap">
          <span class="pr-sub-tag">挑戰</span>
          <select class="pr-chal-select" data-pr-chal="${i}" aria-label="第 ${i + 1} 關挑戰時間">
            ${chalOptsHtml}
          </select>
        </div>
      `;

      dom.settingPerRoundList.appendChild(row);
    }
  }

  function openSettingsModal() {
    draftSettings = sanitizeSettings(JSON.parse(JSON.stringify(settings)));
    renderSettingsModal();
    dom.settingsModal.hidden = false;
  }

  function closeSettingsModal() {
    dom.settingsModal.hidden = true;
    draftSettings = null;
  }

  function commitSettingsModal() {
    if (!draftSettings) return;
    settings = sanitizeSettings(draftSettings);
    saveSettings(settings);
    refreshHomeSettingsSummary();
    closeSettingsModal();
  }

  /* ==================== 計時器管理 ==================== */
  let activeRafId = null;

  function stopTimer() {
    if (activeRafId !== null) {
      cancelAnimationFrame(activeRafId);
      activeRafId = null;
    }
  }

  function startCountdown(durationSec, onTick, onComplete) {
    stopTimer();
    const startMs = performance.now();
    const totalMs = durationSec * 1000;
    let lastWholeSec = Math.ceil(durationSec);

    function frame(now) {
      const elapsed = now - startMs;
      const remainingMs = Math.max(0, totalMs - elapsed);
      const remainingSec = remainingMs / 1000;
      const progress = remainingMs / totalMs;

      const whole = Math.ceil(remainingSec);
      if (whole < lastWholeSec && whole > 0 && whole <= 3) {
        Sound.tick(true);
      }
      lastWholeSec = whole;

      onTick(remainingSec, progress);

      if (remainingMs <= 0) {
        activeRafId = null;
        onComplete();
      } else {
        activeRafId = requestAnimationFrame(frame);
      }
    }

    onTick(durationSec, 1);
    activeRafId = requestAnimationFrame(frame);
  }

  /* ==================== 畫面切換與本機紀錄 ==================== */
  function loadBestAvg() {
    try {
      const val = parseFloat(localStorage.getItem(STORAGE_BEST_AVG_KEY));
      return Number.isFinite(val) ? val : null;
    } catch (_) {
      return null;
    }
  }

  function saveBestAvg(avg) {
    const prev = loadBestAvg();
    if (prev === null || avg > prev) {
      try { localStorage.setItem(STORAGE_BEST_AVG_KEY, avg.toFixed(2)); } catch (_) {}
      refreshBestBadge();
      return true;
    }
    return false;
  }

  function refreshBestBadge() {
    const best = loadBestAvg();
    dom.homeBestScore.textContent = best !== null ? `${best.toFixed(2)} / 10` : '--';
  }

  function showScreen(name) {
    stopTimer();
    dom.screenHome.hidden = name !== 'home';
    dom.screenSolo.hidden = name !== 'solo';
    dom.screenVersus.hidden = name !== 'versus';
    dom.btnExitGame.hidden = name === 'home';
    dom.btnOpenSettingsTop.hidden = name !== 'home';
    dom.body.classList.toggle('in-versus', name === 'versus');
  }

  function applySurfaceColor(el, color) {
    el.style.backgroundColor = ColorMath.hsbToCss(color);
    el.classList.remove('ink-light', 'ink-dark');
    el.classList.add(ColorMath.getInkClass(color));
  }

  /* ==================== 單人模式邏輯 ==================== */
  const soloState = {
    totalRounds: 5,
    memorizePlan: [],
    challengePlan: [],
    targets: [],
    roundIdx: 0,
    phase: 'idle',
    currentGuess: { h: 180, s: 50, b: 50 },
    history: [],
  };

  const soloSliders = new HsbSliderGroup(dom.soloSlidersEl, {
    rotated180: false,
    onChange(color) {
      if (soloState.phase !== 'challenge') return;
      soloState.currentGuess = color;
      applySurfaceColor(dom.soloPlayCard, color);
    },
  });

  function startSoloGame() {
    const n = settings.roundCount;
    soloState.totalRounds = n;
    soloState.memorizePlan = settings.memorizeSeconds.slice(0, n);
    soloState.challengePlan = settings.challengeSeconds.slice(0, n);
    soloState.targets = ColorMath.generateRoundColors(n);
    soloState.roundIdx = 0;
    soloState.history = [];
    showScreen('solo');
    startSoloRound();
  }

  function startSoloRound() {
    const idx = soloState.roundIdx;
    const total = soloState.totalRounds;
    const target = soloState.targets[idx];
    const memSec = soloState.memorizePlan[idx];
    const chalSec = soloState.challengePlan[idx];

    soloState.phase = 'memorize';
    dom.soloPlayCard.hidden = false;
    dom.soloRoundResult.hidden = true;
    dom.soloFinal.hidden = true;

    dom.soloRoundPill.textContent = `關卡 ${idx + 1} / ${total}`;
    dom.soloPhasePill.textContent = `記憶顏色（${memSec} 秒）`;
    dom.soloTimerDisplay.classList.remove('urgent');
    dom.soloNextChallengeHint.textContent =
      chalSec === 0 ? '接下來挑戰時間：無時間限制' : `接下來挑戰時間：${chalSec} 秒`;

    dom.soloMemorizeView.hidden = false;
    dom.soloChallengeView.hidden = true;
    soloSliders.setEnabled(false);

    applySurfaceColor(dom.soloPlayCard, target);

    startCountdown(
      memSec,
      (rem, prog) => {
        dom.soloTimerDisplay.textContent = `${rem.toFixed(2)} 秒`;
        dom.soloMemorizeBig.textContent = rem.toFixed(1);
        dom.soloTimerBar.style.width = `${prog * 100}%`;
      },
      () => beginSoloChallenge()
    );
  }

  function beginSoloChallenge() {
    const idx = soloState.roundIdx;
    const target = soloState.targets[idx];
    const chalSec = soloState.challengePlan[idx];
    const startColor = ColorMath.generateStartColor(target);

    soloState.phase = 'challenge';
    soloState.currentGuess = startColor;

    Sound.startChallenge();
    dom.soloMemorizeView.hidden = true;
    dom.soloChallengeView.hidden = false;

    soloSliders.setColor(startColor);
    soloSliders.setEnabled(true);
    applySurfaceColor(dom.soloPlayCard, startColor);

    if (chalSec === 0) {
      // 無時間限制：不啟動倒數，等待玩家自行送出
      stopTimer();
      dom.soloPhasePill.textContent = '不限時調色';
      dom.soloTimerDisplay.classList.remove('urgent');
      dom.soloTimerDisplay.textContent = '不限時';
      dom.soloTimerBar.style.width = '100%';
    } else {
      dom.soloPhasePill.textContent = `限時 ${chalSec} 秒調色`;
      startCountdown(
        chalSec,
        (rem, prog) => {
          dom.soloTimerDisplay.textContent = `${rem.toFixed(2)} 秒`;
          dom.soloTimerBar.style.width = `${prog * 100}%`;
          dom.soloTimerDisplay.classList.toggle('urgent', rem <= 3);
        },
        () => submitSoloRound()
      );
    }
  }

  function submitSoloRound() {
    if (soloState.phase !== 'challenge') return;
    stopTimer();
    soloState.phase = 'round-result';
    soloSliders.setEnabled(false);

    const idx = soloState.roundIdx;
    const total = soloState.totalRounds;
    const target = soloState.targets[idx];
    const guess = { ...soloState.currentGuess };
    const memSec = soloState.memorizePlan[idx];
    const limitSec = soloState.challengePlan[idx];
    const score = ColorMath.scoreColors(target, guess);

    soloState.history.push({ round: idx + 1, target, guess, score, memSec, limitSec });
    Sound.reveal(score);

    const cumTotal = soloState.history.reduce((sum, r) => sum + r.score, 0);

    dom.soloPlayCard.hidden = true;
    dom.soloRoundResult.hidden = false;
    dom.soloRrPill.textContent = `關卡 ${idx + 1} / ${total} 結果`;
    dom.soloRrLimit.textContent = `讀取 ${memSec}秒 · 挑戰 ${formatChallengeShort(limitSec)}`;

    applySurfaceColor(dom.soloRrTargetSwatch, target);
    dom.soloRrTargetHsb.textContent = ColorMath.formatHsb(target);

    applySurfaceColor(dom.soloRrGuessSwatch, guess);
    dom.soloRrGuessHsb.textContent = ColorMath.formatHsb(guess);

    dom.soloRrScore.textContent = score.toFixed(2);
    dom.soloRrCaption.textContent = ColorMath.getRoundCaption(score);
    dom.soloRrMeta.textContent = `目前累計總分：${cumTotal.toFixed(2)} / ${((idx + 1) * 10).toFixed(0)}`;
    dom.btnSoloNext.textContent = idx + 1 < total ? '下一關' : '查看總成績';
  }

  function showSoloFinal() {
    soloState.phase = 'final';
    dom.soloRoundResult.hidden = true;
    dom.soloFinal.hidden = false;

    const n = soloState.totalRounds;
    const total = soloState.history.reduce((sum, r) => sum + r.score, 0);
    const avg = total / n;
    const isNewRecord = saveBestAvg(avg);

    Sound.fanfare();
    dom.soloFinalGrade.textContent = ColorMath.getFinalGrade(avg);
    dom.soloFinalTotal.textContent = total.toFixed(2);
    dom.soloFinalMax.textContent = `滿分 ${(n * 10).toFixed(2)}`;
    dom.soloFinalAvg.textContent = avg.toFixed(2);
    dom.soloFinalRecord.hidden = !isNewRecord;

    dom.soloFinalList.innerHTML = '';
    soloState.history.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'final-round-row';
      row.innerHTML = `
        <div class="fr-index">第 ${item.round} 關<br /><small>讀${item.memSec}s·${formatChallengeShort(item.limitSec)}</small></div>
        <div class="fr-swatches" title="左：目標色 / 右：你的選擇">
          <span class="fr-swatch" style="background:${ColorMath.hsbToCss(item.target)}"></span>
          <span class="fr-swatch" style="background:${ColorMath.hsbToCss(item.guess)}"></span>
        </div>
        <div class="fr-score">${item.score.toFixed(2)}</div>
      `;
      dom.soloFinalList.appendChild(row);
    });
  }

  /* ==================== 雙人面對面對戰邏輯 ==================== */
  const versusState = {
    totalRounds: 5,
    memorizePlan: [],
    challengePlan: [],
    targets: [],
    roundIdx: 0,
    phase: 'idle',
    players: {
      p1: { guess: { h: 0, s: 50, b: 50 }, locked: false, history: [] },
      p2: { guess: { h: 0, s: 50, b: 50 }, locked: false, history: [] },
    },
  };

  const versusSliders = {
    p1: new HsbSliderGroup(vDom.p1.slidersEl, {
      rotated180: false,
      onChange(color) {
        if (versusState.phase !== 'challenge' || versusState.players.p1.locked) return;
        versusState.players.p1.guess = color;
        applySurfaceColor(vDom.p1.stage, color);
      },
    }),
    p2: new HsbSliderGroup(vDom.p2.slidersEl, {
      rotated180: true,
      onChange(color) {
        if (versusState.phase !== 'challenge' || versusState.players.p2.locked) return;
        versusState.players.p2.guess = color;
        applySurfaceColor(vDom.p2.stage, color);
      },
    }),
  };

  function startVersusGame() {
    const n = settings.roundCount;
    versusState.totalRounds = n;
    versusState.memorizePlan = settings.memorizeSeconds.slice(0, n);
    versusState.challengePlan = settings.challengeSeconds.slice(0, n);
    versusState.targets = ColorMath.generateRoundColors(n);
    versusState.roundIdx = 0;
    versusState.players.p1.history = [];
    versusState.players.p2.history = [];
    showScreen('versus');
    startVersusRound();
  }

  function startVersusRound() {
    const idx = versusState.roundIdx;
    const total = versusState.totalRounds;
    const target = versusState.targets[idx];
    const memSec = versusState.memorizePlan[idx];
    const chalSec = versusState.challengePlan[idx];

    versusState.phase = 'memorize';
    versusState.players.p1.locked = false;
    versusState.players.p2.locked = false;
    dom.versusDividerStatus.textContent = `面對面對戰 · 關卡 ${idx + 1} / ${total} · 記憶 ${memSec} 秒`;

    const hintText = `記住這個顏色（挑戰${formatChallengeLong(chalSec)}）`;

    ['p1', 'p2'].forEach((pk) => {
      const els = vDom[pk];
      els.round.textContent = `關卡 ${idx + 1} / ${total}`;
      els.memHint.textContent = hintText;
      els.timer.classList.remove('urgent');
      els.memorize.hidden = false;
      els.challenge.hidden = true;
      els.locked.hidden = true;
      els.rr.hidden = true;
      els.final.hidden = true;
      versusSliders[pk].setEnabled(false);
      applySurfaceColor(els.stage, target);
    });

    startCountdown(
      memSec,
      (rem, prog) => {
        ['p1', 'p2'].forEach((pk) => {
          vDom[pk].timer.textContent = `${rem.toFixed(2)} 秒`;
          vDom[pk].memBig.textContent = rem.toFixed(1);
          vDom[pk].bar.style.width = `${prog * 100}%`;
        });
      },
      () => beginVersusChallenge()
    );
  }

  function beginVersusChallenge() {
    const idx = versusState.roundIdx;
    const total = versusState.totalRounds;
    const target = versusState.targets[idx];
    const chalSec = versusState.challengePlan[idx];
    const startColor = ColorMath.generateStartColor(target);

    versusState.phase = 'challenge';
    Sound.startChallenge();

    ['p1', 'p2'].forEach((pk) => {
      versusState.players[pk].guess = { ...startColor };
      versusState.players[pk].locked = false;

      const els = vDom[pk];
      els.memorize.hidden = true;
      els.challenge.hidden = false;
      els.locked.hidden = true;
      versusSliders[pk].setColor(startColor);
      versusSliders[pk].setEnabled(true);
      applySurfaceColor(els.stage, startColor);
    });

    if (chalSec === 0) {
      stopTimer();
      dom.versusDividerStatus.textContent = `關卡 ${idx + 1} / ${total} · 不限時同步調色`;
      ['p1', 'p2'].forEach((pk) => {
        vDom[pk].timer.classList.remove('urgent');
        vDom[pk].timer.textContent = '不限時';
        vDom[pk].bar.style.width = '100%';
      });
    } else {
      dom.versusDividerStatus.textContent = `關卡 ${idx + 1} / ${total} · 限時 ${chalSec} 秒同步調色`;
      startCountdown(
        chalSec,
        (rem, prog) => {
          ['p1', 'p2'].forEach((pk) => {
            vDom[pk].timer.textContent = `${rem.toFixed(2)} 秒`;
            vDom[pk].bar.style.width = `${prog * 100}%`;
            vDom[pk].timer.classList.toggle('urgent', rem <= 3);
          });
        },
        () => finishVersusRound()
      );
    }
  }

  function lockVersusPlayer(pk) {
    if (versusState.phase !== 'challenge' || versusState.players[pk].locked) return;
    versusState.players[pk].locked = true;
    versusSliders[pk].setEnabled(false);
    vDom[pk].locked.hidden = false;
    Sound.lock();

    if (versusState.players.p1.locked && versusState.players.p2.locked) {
      finishVersusRound();
    }
  }

  function finishVersusRound() {
    if (versusState.phase !== 'challenge') return;
    stopTimer();
    versusState.phase = 'round-result';

    const idx = versusState.roundIdx;
    const total = versusState.totalRounds;
    const target = versusState.targets[idx];

    const g1 = { ...versusState.players.p1.guess };
    const g2 = { ...versusState.players.p2.guess };
    const s1 = ColorMath.scoreColors(target, g1);
    const s2 = ColorMath.scoreColors(target, g2);

    versusState.players.p1.history.push({ round: idx + 1, target, guess: g1, score: s1 });
    versusState.players.p2.history.push({ round: idx + 1, target, guess: g2, score: s2 });

    const cum1 = versusState.players.p1.history.reduce((sum, r) => sum + r.score, 0);
    const cum2 = versusState.players.p2.history.reduce((sum, r) => sum + r.score, 0);

    Sound.reveal(Math.max(s1, s2));
    dom.versusDividerStatus.textContent = `關卡 ${idx + 1} / ${total} 結果`;

    const renderHalf = (pk, myGuess, myScore, oppScore, myCum, oppCum) => {
      const els = vDom[pk];
      versusSliders[pk].setEnabled(false);
      els.stage.style.backgroundColor = '#14161a';
      els.stage.classList.remove('ink-dark');
      els.stage.classList.add('ink-light');
      els.timer.classList.remove('urgent');
      els.timer.textContent = '本關結束';
      els.bar.style.width = '0%';
      els.challenge.hidden = true;
      els.locked.hidden = true;
      els.rr.hidden = false;

      applySurfaceColor(els.rrTarget, target);
      els.rrTargetHsb.textContent = ColorMath.formatHsb(target);

      applySurfaceColor(els.rrOwn, myGuess);
      els.rrOwnHsb.textContent = ColorMath.formatHsb(myGuess);

      if (Math.abs(myScore - oppScore) < 0.005) {
        els.rrOutcome.textContent = '🤝 本關平手！';
      } else if (myScore > oppScore) {
        els.rrOutcome.textContent = '🎉 本關你領先！';
      } else {
        els.rrOutcome.textContent = '⚡ 對手略勝一籌';
      }

      els.rrMyScore.textContent = myScore.toFixed(2);
      els.rrOppScore.textContent = oppScore.toFixed(2);
      els.rrCum.textContent = `累計總分：你 ${myCum.toFixed(2)} vs 對手 ${oppCum.toFixed(2)}`;
      els.nextBtn.textContent = idx + 1 < total ? '下一關' : '查看最終勝負';
    };

    renderHalf('p1', g1, s1, s2, cum1, cum2);
    renderHalf('p2', g2, s2, s1, cum2, cum1);
  }

  function showVersusFinal() {
    versusState.phase = 'final';
    Sound.fanfare();

    const n = versusState.totalRounds;
    const h1 = versusState.players.p1.history;
    const h2 = versusState.players.p2.history;
    const total1 = h1.reduce((sum, r) => sum + r.score, 0);
    const total2 = h2.reduce((sum, r) => sum + r.score, 0);
    const avg1 = total1 / n;
    const avg2 = total2 / n;

    if (Math.abs(total1 - total2) < 0.005) {
      dom.versusDividerStatus.textContent = '最終結算 · 雙方平手！';
    } else if (total1 > total2) {
      dom.versusDividerStatus.textContent = '最終結算 · 玩家一獲勝！';
    } else {
      dom.versusDividerStatus.textContent = '最終結算 · 玩家二獲勝！';
    }

    const renderFinalHalf = (pk, myHist, myTotal, myAvg, oppTotal, oppAvg) => {
      const els = vDom[pk];
      els.rr.hidden = true;
      els.final.hidden = false;
      els.timer.textContent = '對戰完成';

      if (Math.abs(myTotal - oppTotal) < 0.005) {
        els.finalBanner.textContent = '🤝 雙方平手！旗鼓相當';
      } else if (myTotal > oppTotal) {
        els.finalBanner.textContent = '🏆 你贏了！色感王者';
      } else {
        els.finalBanner.textContent = '🔥 差一點！再來復仇吧';
      }

      els.finalNums.innerHTML = `
        <span>你的總分 <strong>${myTotal.toFixed(2)}</strong> / ${n * 10}（平均 <strong>${myAvg.toFixed(2)}</strong>）</span>
        <span>對手總分 <strong>${oppTotal.toFixed(2)}</strong> / ${n * 10}（平均 <strong>${oppAvg.toFixed(2)}</strong>）</span>
      `;

      els.finalStrip.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
      els.finalStrip.innerHTML = '';
      myHist.forEach((item) => {
        const cell = document.createElement('div');
        cell.className = 'v-strip-item';
        cell.innerHTML = `
          <div class="v-strip-pair">
            <span style="background:${ColorMath.hsbToCss(item.target)}"></span>
            <span style="background:${ColorMath.hsbToCss(item.guess)}"></span>
          </div>
          <div class="v-strip-score">${item.score.toFixed(2)}</div>
        `;
        els.finalStrip.appendChild(cell);
      });
    };

    renderFinalHalf('p1', h1, total1, avg1, total2, avg2);
    renderFinalHalf('p2', h2, total2, avg2, total1, avg1);
  }

  /* ==================== 事件綁定 ==================== */
  dom.btnStartSolo.addEventListener('click', startSoloGame);
  dom.btnStartVersus.addEventListener('click', startVersusGame);
  dom.btnHomeLogo.addEventListener('click', () => showScreen('home'));
  dom.btnExitGame.addEventListener('click', () => showScreen('home'));
  dom.btnVersusExit.addEventListener('click', () => showScreen('home'));

  // 設定彈窗事件
  dom.btnOpenSettings.addEventListener('click', openSettingsModal);
  dom.btnOpenSettingsTop.addEventListener('click', openSettingsModal);
  dom.btnCloseSettings.addEventListener('click', closeSettingsModal);
  dom.btnSaveSettings.addEventListener('click', commitSettingsModal);
  dom.btnResetSettings.addEventListener('click', () => {
    draftSettings = createDefaultSettings();
    renderSettingsModal();
  });

  dom.settingsModal.addEventListener('click', (e) => {
    if (e.target === dom.settingsModal) closeSettingsModal();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dom.settingsModal.hidden) {
      closeSettingsModal();
    }
  });

  dom.settingRoundCount.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rounds]');
    if (!btn || !draftSettings) return;
    draftSettings.roundCount = Number(btn.getAttribute('data-rounds'));
    renderSettingsModal();
  });

  dom.settingsModal.addEventListener('click', (e) => {
    if (!draftSettings) return;

    const batchMem = e.target.closest('[data-batch-mem]');
    if (batchMem) {
      const sec = Number(batchMem.getAttribute('data-batch-mem'));
      draftSettings.memorizeSeconds = draftSettings.memorizeSeconds.map(() => sec);
      renderSettingsModal();
      return;
    }

    const batchChal = e.target.closest('[data-batch-chal]');
    if (batchChal) {
      const sec = Number(batchChal.getAttribute('data-batch-chal'));
      draftSettings.challengeSeconds = draftSettings.challengeSeconds.map(() => sec);
      renderSettingsModal();
      return;
    }

    const perMem = e.target.closest('[data-pr-mem]');
    if (perMem) {
      const idx = Number(perMem.getAttribute('data-pr-mem'));
      const sec = Number(perMem.getAttribute('data-sec'));
      draftSettings.memorizeSeconds[idx] = sec;
      renderSettingsModal();
    }
  });

  dom.settingPerRoundList.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-pr-chal]');
    if (!sel || !draftSettings) return;
    const idx = Number(sel.getAttribute('data-pr-chal'));
    draftSettings.challengeSeconds[idx] = Number(sel.value);
  });

  // 單人按鈕
  dom.btnSoloSubmit.addEventListener('click', submitSoloRound);
  dom.btnSoloNext.addEventListener('click', () => {
    if (soloState.roundIdx + 1 < soloState.totalRounds) {
      soloState.roundIdx += 1;
      startSoloRound();
    } else {
      showSoloFinal();
    }
  });
  dom.btnSoloReplay.addEventListener('click', startSoloGame);
  dom.btnSoloHome.addEventListener('click', () => showScreen('home'));

  // 雙人按鈕
  ['p1', 'p2'].forEach((pk) => {
    vDom[pk].submitBtn.addEventListener('click', () => lockVersusPlayer(pk));
    vDom[pk].nextBtn.addEventListener('click', () => {
      if (versusState.phase !== 'round-result') return;
      if (versusState.roundIdx + 1 < versusState.totalRounds) {
        versusState.roundIdx += 1;
        startVersusRound();
      } else {
        showVersusFinal();
      }
    });
    vDom[pk].replayBtn.addEventListener('click', startVersusGame);
    vDom[pk].homeBtn.addEventListener('click', () => showScreen('home'));
  });

  // 音效開關
  dom.btnSound.addEventListener('click', () => {
    const on = Sound.toggle();
    dom.btnSound.setAttribute('aria-pressed', String(on));
    dom.btnSound.querySelector('.icon-sound-on').hidden = !on;
    dom.btnSound.querySelector('.icon-sound-off').hidden = on;
  });

  // 深淺色主題開關
  dom.btnTheme.addEventListener('click', () => {
    const isDark = dom.body.classList.toggle('theme-dark');
    dom.body.classList.toggle('theme-light', !isDark);
    dom.btnTheme.querySelector('.icon-sun').hidden = isDark;
    dom.btnTheme.querySelector('.icon-moon').hidden = !isDark;
  });

  // 初始化
  refreshBestBadge();
  refreshHomeSettingsSummary();
  showScreen('home');
})();
