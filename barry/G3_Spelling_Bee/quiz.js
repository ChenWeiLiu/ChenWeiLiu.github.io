/* Barry G3 Spelling Bee (2027) — Interactive Quiz Engine */
(function () {
  "use strict";

  const DATA = window.G3_SPELLING_BEE_DATA;
  const CFG = window.G3_QUIZ_CONFIG || {};
  if (!DATA || !CFG.date) {
    console.error("G3 Spelling Bee data or quiz config missing.");
    return;
  }

  const allWords = DATA.words;
  const wordByNum = new Map(allWords.map(w => [w.num, w]));
  const schedule = DATA.schedule;
  const sessionIdx = schedule.findIndex(s => s.date === CFG.date);
  const session = schedule[sessionIdx];
  if (!session) {
    console.error("Session not found for date:", CFG.date);
    return;
  }

  const isReviewSession = session.type === "review";
  const isTotalReview = isReviewSession && session.wordNums.length === allWords.length;
  const drawSize = session.quizCount || (isReviewSession ? 10 : 5);
  const sessionRangeWords = session.wordNums
    .map(n => wordByNum.get(n))
    .filter(Boolean);

  // Daily/weekend pages default to full range; review pages default to random draw
  let poolMode = isReviewSession ? "draw" : "all";
  let sessionPool = [];
  let availableWords = [];
  let selectedWords = [];
  let testedWords = [];
  let currentWordObj = null;

  let revealCurrentWord = false;
  let showListSpellings = false;
  let showDefinitionHint = true;
  let isAnswerKeyOpen = false;
  let bankPickerOpen = false;
  let bankShowSpellings = true;
  let bankSemesterFilter = "all";
  let bankQuery = "";

  let usVoice = null;
  let availableVoices = [];
  let isAutoQuizRunning = false;
  let autoQuizTimeouts = [];
  let autoQuizWordsQueue = [];
  let phonicsTimeouts = [];

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function maskWordInText(text, word) {
    if (!text || !word) return escapeHtml(text || "");
    const pattern = new RegExp("\\b" + escapeRegex(word) + "(s|es|ed|ing)?\\b", "gi");
    return escapeHtml(text).replace(pattern, "______");
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function parsePos(def) {
    const m = String(def || "").match(/^(n\.|v\.|adj\.|adv\.|prep\.|conj\.)/i);
    return m ? m[1].toLowerCase() : "word";
  }

  function parsePosType(def) {
    const p = parsePos(def);
    if (p === "v.") return "verb";
    if (p === "adj.") return "adjective";
    if (p === "adv.") return "adverb";
    if (p === "prep.") return "preposition";
    if (p === "conj.") return "conjunction";
    return "noun";
  }

  function shortenDef(def, word, hideSpelling) {
    const raw = hideSpelling ? maskWordInText(def, word) : escapeHtml(def);
    return raw.length > 72 ? raw.slice(0, 72) + "…" : raw;
  }

  function buildSessionPool(mode) {
    poolMode = mode;
    if (mode === "draw") {
      const count = Math.min(drawSize, sessionRangeWords.length);
      sessionPool = shuffleArray(sessionRangeWords)
        .slice(0, count)
        .sort((a, b) => a.num - b.num);
    } else {
      sessionPool = sessionRangeWords.slice();
    }
    availableWords = sessionPool.slice();
    selectedWords = [];
    testedWords = [];
    currentWordObj = null;
    revealCurrentWord = false;
    document.body.classList.remove("quiz-completed");
  }

  // ============= Speech Synthesis (iOS & Desktop Compatible) =============
  function loadVoices() {
    if (typeof speechSynthesis === "undefined") return;
    const voices = speechSynthesis.getVoices() || [];
    let enVoices = voices.filter(v => v.lang === "en-US" || v.lang === "en_US");
    if (enVoices.length === 0) {
      enVoices = voices.filter(v => /^en/i.test(v.lang));
    }
    if (enVoices.length === 0) {
      enVoices = voices;
    }

    availableVoices = enVoices;
    const selector = document.getElementById("voiceSelector");
    if (!selector) return;
    selector.innerHTML = "";

    if (enVoices.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "System Default (en-US)";
      selector.appendChild(opt);
      usVoice = null;
      return;
    }

    enVoices.forEach((voice, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = voice.name + (voice.lang ? " (" + voice.lang + ")" : "");
      selector.appendChild(opt);
    });

    const preferred =
      enVoices.find(v => v.name === "Google US English") ||
      enVoices.find(v => v.name === "Samantha") ||
      enVoices.find(v => v.name === "Flo") ||
      enVoices.find(v => v.name === "Aaron") ||
      enVoices.find(v => v.name.includes("Zira")) ||
      enVoices.find(v => v.lang === "en-US") ||
      enVoices[0];

    usVoice = preferred || null;
    const idx = enVoices.indexOf(preferred);
    if (idx >= 0) selector.selectedIndex = idx;
  }

  function changeVoice() {
    const selector = document.getElementById("voiceSelector");
    if (!selector) return;
    const idx = Number(selector.value);
    if (!Number.isNaN(idx) && availableVoices[idx]) {
      usVoice = availableVoices[idx];
    }
  }

  function primeSpeech() {
    if (typeof speechSynthesis === "undefined") return;
    try {
      speechSynthesis.resume();
      const primer = new SpeechSynthesisUtterance(" ");
      primer.lang = "en-US";
      primer.volume = 0.01;
      primer.rate = 2;
      if (usVoice) primer.voice = usVoice;
      speechSynthesis.speak(primer);
    } catch (e) {
      // ignore speech priming errors
    }
  }

  function clearPhonicsTimers() {
    phonicsTimeouts.forEach(id => clearTimeout(id));
    phonicsTimeouts = [];
  }

  function speakOnce(text, rate) {
    if (typeof speechSynthesis === "undefined") return;
    try {
      speechSynthesis.cancel();
      speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = "en-US";
      utter.rate = typeof rate === "number" ? rate : 0.78;
      utter.pitch = 1.0;
      if (usVoice) utter.voice = usVoice;
      utter.onerror = function () {
        if (utter.voice) {
          const fallback = new SpeechSynthesisUtterance(String(text));
          fallback.lang = "en-US";
          fallback.rate = utter.rate;
          speechSynthesis.speak(fallback);
        }
      };
      speechSynthesis.speak(utter);
    } catch (e) {
      console.warn("Speech playback unavailable:", e);
    }
  }

  function speakWithPromise(text, rate) {
    return new Promise(resolve => {
      if (!isAutoQuizRunning || typeof speechSynthesis === "undefined") {
        resolve();
        return;
      }
      const speakRate = typeof rate === "number" ? rate : 0.78;
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = "en-US";
      utter.rate = speakRate;
      utter.pitch = 1.0;
      if (usVoice) utter.voice = usVoice;

      let resolved = false;
      const safeResolve = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      utter.onend = safeResolve;
      utter.onerror = safeResolve;

      const wordsCount = String(text).trim().split(/\s+/).length;
      const baseMs = Math.max(850, wordsCount * 620);
      const fallbackMs = Math.ceil(baseMs / speakRate) + 600;
      const fallbackId = setTimeout(safeResolve, fallbackMs);
      autoQuizTimeouts.push(fallbackId);

      try {
        speechSynthesis.speak(utter);
      } catch (e) {
        safeResolve();
        return;
      }

      const keepAliveId = setInterval(() => {
        if (resolved || !isAutoQuizRunning) {
          clearInterval(keepAliveId);
          return;
        }
        try {
          if (speechSynthesis.paused) speechSynthesis.resume();
        } catch (e) {
          // ignore
        }
      }, 2500);
      autoQuizTimeouts.push(keepAliveId);
    });
  }

  function waitMs(ms) {
    return new Promise(resolve => {
      const id = setTimeout(resolve, ms);
      autoQuizTimeouts.push(id);
    });
  }

  // ============= Rendering =============
  function renderPager() {
    const pager = document.getElementById("sessionPager");
    if (!pager) return;
    const links = [];
    if (sessionIdx > 0) {
      const prev = schedule[sessionIdx - 1];
      links.push(
        `<a class="pager-link" href="${prev.date}.html">← 上一回 ${escapeHtml(prev.md)}</a>`
      );
    }
    if (sessionIdx < schedule.length - 1) {
      const next = schedule[sessionIdx + 1];
      links.push(
        `<a class="pager-link" href="${next.date}.html">下一回 ${escapeHtml(next.md)} →</a>`
      );
    }
    pager.innerHTML = links.join("");
  }

  function renderScopeBar() {
    const info = document.getElementById("scopeBarInfo");
    const drawBtn = document.getElementById("mockDrawBtn");
    const fullBtn = document.getElementById("fullScopeBtn");
    const totalCount = sessionRangeWords.length;

    if (info) {
      if (poolMode === "draw") {
        const previewNums = sessionPool.slice(0, 5).map(w => "#" + w.num).join("、");
        const ellipsis = sessionPool.length > 5 ? "…" : "";
        info.textContent = isReviewSession
          ? `🎲 隨機抽考模式：已從本區 ${totalCount} 字抽出 ${sessionPool.length} 字（${previewNums}${ellipsis}）`
          : `🎲 模擬抽考模式：已從本回 ${totalCount} 字隨機抽出 ${sessionPool.length} 字（${previewNums}${ellipsis}）`;
      } else {
        info.textContent = isReviewSession
          ? `📚 練習本區全部：載入本區全部 ${totalCount} 個單字（#${session.range.replace("-", "–")}）`
          : `📚 練習本回全部：載入本回全部 ${totalCount} 字（#${session.range.replace("-", "–")}｜小考規則抽考 ${drawSize} 字）`;
      }
    }

    if (drawBtn) {
      drawBtn.classList.toggle("btn-mode-active", poolMode === "draw");
      if (!isReviewSession) {
        drawBtn.textContent =
          poolMode === "draw"
            ? `🎲 重新模擬抽考（抽 ${drawSize} 字）`
            : `🎲 模擬抽考（抽 ${drawSize} 字）`;
      }
    }

    if (fullBtn) {
      fullBtn.classList.toggle("btn-mode-active", poolMode === "all");
    }
  }

  function renderModeBanner() {
    const banner = document.getElementById("modeBanner");
    const listToggleBtn = document.getElementById("toggleListSpellingBtn");
    if (!banner) return;

    const spoilerFree = !showListSpellings && !isAnswerKeyOpen;
    if (spoilerFree) {
      banner.classList.remove("revealed");
      document.getElementById("modeBannerText").innerHTML =
        "🙈 <strong>防破題測驗模式</strong>：出題與清單皆隱藏英文拼字，點擊「揭曉這題答案」或完成測驗後顯示完整拼字、音節與音標。";
    } else {
      banner.classList.add("revealed");
      document.getElementById("modeBannerText").innerHTML =
        "👁️ <strong>已開啟拼字顯示</strong>：方便選字或核對解答；按下「🎯 自動測驗模式」會自動切回防破題模式。";
    }

    if (listToggleBtn) {
      listToggleBtn.textContent = showListSpellings ? "🙈 隱藏清單拼字" : "👁️ 顯示清單拼字";
    }
  }

  function renderCurrentPrompt() {
    const box = document.getElementById("currentWordDisplay");
    const revealBtn = document.getElementById("revealBtn");
    if (!box) return;

    if (!currentWordObj) {
      const total = selectedWords.length > 0 ? selectedWords.length : availableWords.length;
      box.innerHTML = `<div class="prompt-empty">按下 <strong>▶️ Next Word</strong> 聽音作答，或按 <strong>🎯 自動測驗模式</strong> 連續聽寫（目前待測 ${total} 字）。</div>`;
      if (revealBtn) revealBtn.textContent = "👁️ 揭曉這題答案";
      return;
    }

    const w = currentWordObj;
    const qIndex = testedWords.findIndex(item => item.num === w.num);
    const totalCount =
      testedWords.length + (selectedWords.length > 0 ? selectedWords.length : availableWords.length);
    const qLabel = qIndex >= 0 ? `第 ${qIndex + 1} 題 / 共 ${totalCount} 題` : "進行中";

    if (revealBtn) {
      revealBtn.textContent = revealCurrentWord ? "🙈 隱藏這題答案" : "👁️ 揭曉這題答案";
    }

    if (!revealCurrentWord) {
      const maskedDef = maskWordInText(w.definition, w.word);
      const hintBlock = showDefinitionHint
        ? `<div class="prompt-def">
             <button type="button" class="inline-speak-btn" onclick="window.__g3SpeakDef()">🔊 聽釋義</button>
             <strong>釋義提示：</strong>${maskedDef}
           </div>`
        : `<div class="prompt-def" style="color:#64748b;">🔇 已隱藏釋義提示（純聽音模式），需要提示可勾選上方「顯示英文釋義提示」。</div>`;

      box.innerHTML = `
        <div class="prompt-head">
          <span class="prompt-badge">${qLabel} · 單字 #${w.num}</span>
          <span class="prompt-masked-word" aria-label="拼字隱藏中">______</span>
        </div>
        ${hintBlock}
      `;
    } else {
      const chips = (w.phonicsSounds || [])
        .map(s => `<span class="phonics-chip">${escapeHtml(s)}</span>`)
        .join("");
      const dupBlock = w.duplicateNote
        ? `<div class="prompt-note">🔁 ${escapeHtml(w.duplicateNote)}</div>`
        : "";

      box.innerHTML = `
        <div class="prompt-head">
          <span class="prompt-badge">${qLabel} · 單字 #${w.num}</span>
          <span class="prompt-revealed-word">${escapeHtml(w.word)}</span>
        </div>
        <div class="phonics-meta">
          <span class="breakdown-pill">${escapeHtml(w.breakdown)}</span>
          <span class="ipa-pill">${escapeHtml(w.ipa)}</span>
        </div>
        <div class="phonics-chips">
          <strong style="font-size:14px; color:#475569;">拼讀拆音：</strong>${chips}
        </div>
        <div class="prompt-def">
          <button type="button" class="inline-speak-btn" onclick="window.__g3SpeakDef()">🔊 聽釋義</button>
          <strong>英文釋義：</strong>${escapeHtml(w.definition)}
        </div>
        ${dupBlock}
      `;
    }
  }

  function renderLists() {
    const leftList = document.getElementById("leftList");
    const rightList = document.getElementById("rightList");
    const selectedContainer = document.getElementById("selectedWordsList");
    const studyCount = document.getElementById("studyCount");
    const testedCount = document.getElementById("testedCount");
    const selectedCount = document.getElementById("selectedCount");
    const clearSelBtn = document.getElementById("clearSelectedBtn");

    if (studyCount) studyCount.textContent = `${availableWords.length} 字`;
    if (testedCount) testedCount.textContent = `${testedWords.length} 字`;
    if (selectedCount) selectedCount.textContent = `${selectedWords.length} 字`;
    if (clearSelBtn) clearSelBtn.hidden = selectedWords.length === 0;

    if (leftList) {
      if (availableWords.length === 0) {
        leftList.innerHTML = `<li class="empty-hint" style="padding:10px 4px;">目前沒有待測單字。</li>`;
      } else {
        leftList.innerHTML = availableWords
          .map(w => {
            const title = showListSpellings
              ? `#${w.num} ${escapeHtml(w.word)}`
              : `#${w.num}（點擊選入抽考）`;
            const sub = showListSpellings
              ? `${escapeHtml(w.breakdown)} · ${escapeHtml(w.ipa)} — ${shortenDef(w.definition, w.word, false)}`
              : shortenDef(w.definition, w.word, true);
            return `
              <li class="word-item" onclick="window.__g3ToggleSelect(${w.num})">
                <div class="word-item-main">
                  <div class="word-item-title">${title}</div>
                  <div class="word-item-sub">${sub}</div>
                </div>
                <span class="word-item-action">+ 選字</span>
              </li>`;
          })
          .join("");
      }
    }

    if (rightList) {
      if (testedWords.length === 0) {
        rightList.innerHTML = `<li class="empty-hint" style="padding:10px 4px;">尚未測驗單字，按 Next Word 或自動測驗開始。</li>`;
      } else {
        const showTestedSpellings = showListSpellings || isAnswerKeyOpen;
        rightList.innerHTML = testedWords
          .map((w, idx) => {
            const title = showTestedSpellings
              ? `${idx + 1}. #${w.num} ${escapeHtml(w.word)}`
              : `${idx + 1}. 單字 #${w.num}（已測驗）`;
            const sub = showTestedSpellings
              ? `${escapeHtml(w.breakdown)} · ${escapeHtml(w.ipa)}`
              : shortenDef(w.definition, w.word, true);
            return `
              <li class="word-item tested" onclick="window.__g3SpeakByNum(${w.num})">
                <div class="word-item-main">
                  <div class="word-item-title">${title}</div>
                  <div class="word-item-sub">${sub}</div>
                </div>
                <span class="word-item-action">🔊 重播</span>
              </li>`;
          })
          .join("");
      }
    }

    if (selectedContainer) {
      if (selectedWords.length === 0) {
        selectedContainer.innerHTML = `<span class="empty-hint">未指定特定單字（將從下方 Words To Study 全部出題；點擊任何項目即可加入這裡）。</span>`;
      } else {
        selectedContainer.innerHTML = selectedWords
          .map(w => {
            const label = showListSpellings
              ? `#${w.num} ${escapeHtml(w.word)}`
              : `#${w.num} (${escapeHtml(parsePos(w.definition))})`;
            return `<button type="button" class="selected-word-tag" onclick="window.__g3RemoveSelected(${w.num})">${label} ×</button>`;
          })
          .join("");
      }
    }

    if (isReviewSession && bankPickerOpen) {
      renderBankPicker();
    }
  }

  function renderAnswerCards() {
    const grid = document.getElementById("answerCardsGrid");
    const heading = document.getElementById("answerKeyTitle");
    if (!grid) return;

    const listToShow =
      testedWords.length > 0 && availableWords.length === 0 && selectedWords.length === 0
        ? testedWords
        : selectedWords.length > 0
          ? selectedWords.concat(testedWords)
          : sessionPool;

    const seen = new Set();
    const uniqueWords = [];
    listToShow.forEach(w => {
      if (!seen.has(w.num)) {
        seen.add(w.num);
        uniqueWords.push(w);
      }
    });

    if (heading) {
      heading.textContent = `📋 本回單字解答與音標總覽（共 ${uniqueWords.length} 字）`;
    }

    grid.innerHTML = uniqueWords
      .map(w => {
        const dup = w.duplicateNote
          ? `<div class="answer-dup">🔁 ${escapeHtml(w.duplicateNote)}</div>`
          : "";
        return `
          <article class="answer-card">
            <div class="answer-card-top">
              <div class="answer-word"><span class="answer-num">#${w.num}</span> ${escapeHtml(w.word)}</div>
              <button type="button" class="inline-speak-btn" style="margin:0;" onclick="window.__g3SpeakByNum(${w.num})">🔊 唸</button>
            </div>
            <div class="answer-phonics">${escapeHtml(w.breakdown)} &nbsp;·&nbsp; ${escapeHtml(w.ipa)}</div>
            <div class="answer-def">${escapeHtml(w.definition)}</div>
            ${dup}
          </article>`;
      })
      .join("");
  }

  function openAnswerSection(scrollIntoView) {
    isAnswerKeyOpen = true;
    const content = document.getElementById("answerKeyContent");
    const btn = document.getElementById("toggleAnswerKeyBtn");
    renderAnswerCards();
    if (content) content.hidden = false;
    if (btn) {
      btn.setAttribute("aria-expanded", "true");
      btn.textContent = "🙈 隱藏解答區";
    }
    renderModeBanner();
    renderLists();
    if (scrollIntoView && content) {
      const sec = document.getElementById("answerReviewSection");
      if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function closeAnswerSection() {
    isAnswerKeyOpen = false;
    const content = document.getElementById("answerKeyContent");
    const btn = document.getElementById("toggleAnswerKeyBtn");
    if (content) content.hidden = true;
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      btn.textContent = "👁️ 開啟本回解答區";
    }
    renderModeBanner();
    renderLists();
  }

  // ============= Scope Switch & Review Bank Picker =============
  function switchToDrawMode() {
    if (isAutoQuizRunning) stopAutoQuiz(true);
    clearPhonicsTimers();
    buildSessionPool("draw");
    closeAnswerSection();
    document.getElementById("autoQuizStatus").textContent = "";
    document.getElementById("statusBox").textContent = isReviewSession
      ? `🔄 已從本區 ${sessionRangeWords.length} 字重新隨機抽出 ${sessionPool.length} 個單字！`
      : `🎲 已進入模擬抽考：從本回 ${sessionRangeWords.length} 字隨機抽出 ${sessionPool.length} 個單字！`;
    renderScopeBar();
    renderCurrentPrompt();
    renderLists();
  }

  function switchToFullScopeMode() {
    if (isAutoQuizRunning) stopAutoQuiz(true);
    clearPhonicsTimers();
    buildSessionPool("all");
    closeAnswerSection();
    document.getElementById("autoQuizStatus").textContent = "";
    document.getElementById("statusBox").textContent = isReviewSession
      ? `📚 已切換為練習本區全部 ${sessionPool.length} 個單字！`
      : `📚 已切換為練習本回全部 ${sessionPool.length} 個單字！`;
    renderScopeBar();
    renderCurrentPrompt();
    renderLists();
  }

  function renderBankPicker() {
    const grid = document.getElementById("bankGrid");
    const countEl = document.getElementById("bankMatchCount");
    const toggleSpellingBtn = document.getElementById("bankSpellingToggleBtn");
    if (!grid) return;

    if (toggleSpellingBtn) {
      toggleSpellingBtn.textContent = bankShowSpellings ? "🙈 字庫隱藏拼字" : "👁️ 字庫顯示拼字";
    }

    const q = bankQuery.trim().toLowerCase();
    const selectedNums = new Set(selectedWords.map(w => w.num));
    const filtered = sessionRangeWords.filter(w => {
      if (isTotalReview) {
        if (bankSemesterFilter === "s1" && w.num > 180) return false;
        if (bankSemesterFilter === "s2" && w.num <= 180) return false;
      }
      if (!q) return true;
      return (
        String(w.num) === q ||
        w.word.toLowerCase().includes(q) ||
        w.definition.toLowerCase().includes(q)
      );
    });

    if (countEl) {
      countEl.textContent = `顯示 ${filtered.length} / ${sessionRangeWords.length} 字（已選 ${selectedWords.length} 字）`;
    }

    grid.innerHTML = filtered
      .map(w => {
        const isSel = selectedNums.has(w.num);
        const label = bankShowSpellings
          ? `#${w.num} ${escapeHtml(w.word)}`
          : `#${w.num} ${escapeHtml(parsePos(w.definition))}`;
        return `
          <button type="button" class="bank-chip ${isSel ? "is-selected" : ""}" onclick="window.__g3ToggleBankWord(${w.num})">
            <span class="bank-chip-text">${label}</span>
            <span>${isSel ? "✓" : "+"}</span>
          </button>`;
      })
      .join("");
  }

  // ============= Word Selection Actions =============
  function toggleWordSelection(num) {
    const idx = availableWords.findIndex(w => w.num === num);
    if (idx === -1) return;
    const wordObj = availableWords.splice(idx, 1)[0];
    if (!selectedWords.some(w => w.num === num)) {
      selectedWords.push(wordObj);
    }
    renderCurrentPrompt();
    renderLists();
  }

  function removeFromSelected(num) {
    const idx = selectedWords.findIndex(w => w.num === num);
    if (idx === -1) return;
    const wordObj = selectedWords.splice(idx, 1)[0];
    if (
      sessionPool.some(w => w.num === num) &&
      !availableWords.some(w => w.num === num) &&
      !testedWords.some(w => w.num === num)
    ) {
      availableWords.push(wordObj);
      availableWords.sort((a, b) => a.num - b.num);
    }
    renderCurrentPrompt();
    renderLists();
  }

  function toggleBankWord(num) {
    const wordObj = wordByNum.get(num);
    if (!wordObj) return;
    const selIdx = selectedWords.findIndex(w => w.num === num);
    if (selIdx !== -1) {
      removeFromSelected(num);
      return;
    }
    const availIdx = availableWords.findIndex(w => w.num === num);
    if (availIdx !== -1) availableWords.splice(availIdx, 1);
    selectedWords.push(wordObj);
    renderCurrentPrompt();
    renderLists();
  }

  function clearSelectedWords() {
    while (selectedWords.length > 0) {
      const w = selectedWords.pop();
      if (
        sessionPool.some(item => item.num === w.num) &&
        !availableWords.some(item => item.num === w.num) &&
        !testedWords.some(item => item.num === w.num)
      ) {
        availableWords.push(w);
      }
    }
    availableWords.sort((a, b) => a.num - b.num);
    renderCurrentPrompt();
    renderLists();
  }

  // ============= Core Quiz Actions =============
  function finishQuiz(message) {
    document.getElementById("statusBox").textContent =
      message || "🎉 本回所有單字都測驗完成！以下已自動開啟完整解答。";
    document.body.classList.add("quiz-completed");
    revealCurrentWord = true;
    renderCurrentPrompt();
    openAnswerSection(true);
  }

  function nextWord() {
    if (isAutoQuizRunning) stopAutoQuiz(true);
    clearPhonicsTimers();

    const pool = selectedWords.length > 0 ? selectedWords : availableWords;
    if (pool.length === 0) {
      finishQuiz("🎉 所有單字都考完了！Great job, Barry!");
      return;
    }

    const randIdx = Math.floor(Math.random() * pool.length);
    currentWordObj = pool[randIdx];
    revealCurrentWord = false;

    const aIdx = availableWords.findIndex(w => w.num === currentWordObj.num);
    if (aIdx !== -1) availableWords.splice(aIdx, 1);
    const sIdx = selectedWords.findIndex(w => w.num === currentWordObj.num);
    if (sIdx !== -1) selectedWords.splice(sIdx, 1);

    testedWords.push(currentWordObj);
    renderCurrentPrompt();
    renderLists();
    document.getElementById("statusBox").textContent =
      `🔊 正在播放第 ${testedWords.length} 題（單字 #${currentWordObj.num}，拼字隱藏中）...`;
    speakOnce(currentWordObj.word, 0.78);
  }

  function replayWord() {
    if (!currentWordObj) {
      document.getElementById("statusBox").textContent = "尚未出題，請先按 Next Word！";
      return;
    }
    clearPhonicsTimers();
    document.getElementById("statusBox").textContent = `🔊 重播單字 #${currentWordObj.num} 發音...`;
    speakOnce(currentWordObj.word, 0.78);
  }

  function showPhonics() {
    if (!currentWordObj) {
      document.getElementById("statusBox").textContent = "尚未出題，請先按 Next Word！";
      return;
    }
    clearPhonicsTimers();
    const parts =
      currentWordObj.phonicsSounds && currentWordObj.phonicsSounds.length
        ? currentWordObj.phonicsSounds
        : currentWordObj.breakdown.split(" - ");
    document.getElementById("statusBox").textContent =
      `🔤 播放單字 #${currentWordObj.num} 拆音拼讀（${parts.length} 音節）...`;

    let delay = 0;
    parts.forEach(part => {
      const id = setTimeout(() => speakOnce(part, 0.72), delay);
      phonicsTimeouts.push(id);
      delay += 950;
    });
    const finalId = setTimeout(() => speakOnce(currentWordObj.word, 0.8), delay);
    phonicsTimeouts.push(finalId);
  }

  function toggleCurrentReveal() {
    if (!currentWordObj) {
      document.getElementById("statusBox").textContent = "請先按 Next Word 出題！";
      return;
    }
    revealCurrentWord = !revealCurrentWord;
    renderCurrentPrompt();
  }

  function resetQuiz() {
    if (isAutoQuizRunning) stopAutoQuiz(true);
    clearPhonicsTimers();
    availableWords = sessionPool.slice();
    selectedWords = [];
    testedWords = [];
    currentWordObj = null;
    revealCurrentWord = false;
    document.body.classList.remove("quiz-completed");
    closeAnswerSection();
    document.getElementById("autoQuizStatus").textContent = "";
    document.getElementById("statusBox").textContent = "已重置本回測驗狀態。";
    renderCurrentPrompt();
    renderLists();
  }

  // ============= Auto Quiz Mode (Anti-Spoiler) =============
  async function autoQuizWord(wordObj, index) {
    if (!isAutoQuizRunning) return;

    currentWordObj = wordObj;
    revealCurrentWord = false;

    const aIdx = availableWords.findIndex(w => w.num === wordObj.num);
    if (aIdx !== -1) availableWords.splice(aIdx, 1);
    const sIdx = selectedWords.findIndex(w => w.num === wordObj.num);
    if (sIdx !== -1) selectedWords.splice(sIdx, 1);
    if (!testedWords.some(w => w.num === wordObj.num)) {
      testedWords.push(wordObj);
    }

    document.getElementById("autoQuizStatus").textContent =
      `🎯 自動測驗第 ${index + 1} / ${autoQuizWordsQueue.length} 題（#${wordObj.num}，拼字隱藏中）`;
    renderCurrentPrompt();
    renderLists();

    await speakWithPromise(`Word number ${index + 1}`, 0.92);
    if (!isAutoQuizRunning) return;
    await waitMs(350);

    for (let cycle = 0; cycle < 2; cycle++) {
      if (!isAutoQuizRunning) return;
      const rate = cycle === 0 ? 0.52 : 0.92;

      await speakWithPromise(wordObj.word, rate);
      if (!isAutoQuizRunning) return;
      await waitMs(380);

      const parts =
        wordObj.phonicsSounds && wordObj.phonicsSounds.length
          ? wordObj.phonicsSounds
          : wordObj.breakdown.split(" - ");
      for (const part of parts) {
        if (!isAutoQuizRunning) return;
        await speakWithPromise(part, rate);
        await waitMs(280);
      }
      if (!isAutoQuizRunning) return;
      await waitMs(280);

      await speakWithPromise(wordObj.word, rate);
      if (!isAutoQuizRunning) return;
      await waitMs(500);
    }
  }

  async function runAutoQuiz() {
    const wordsToQuiz = selectedWords.length > 0 ? selectedWords.slice() : availableWords.slice();
    autoQuizWordsQueue = shuffleArray(wordsToQuiz);

    if (autoQuizWordsQueue.length === 0) {
      document.getElementById("autoQuizStatus").textContent = "目前沒有待測單字，請按「↺ 重新開始」！";
      stopAutoQuiz(true);
      return;
    }

    document.getElementById("autoQuizStatus").textContent =
      `🎯 開始自動測驗，共 ${autoQuizWordsQueue.length} 個單字（防破題模式）`;
    await waitMs(900);

    for (let i = 0; i < autoQuizWordsQueue.length; i++) {
      if (!isAutoQuizRunning) break;
      await autoQuizWord(autoQuizWordsQueue[i], i);
      if (!isAutoQuizRunning) break;
      if (i < autoQuizWordsQueue.length - 1) {
        await waitMs(1000);
      }
    }

    if (isAutoQuizRunning) {
      isAutoQuizRunning = false;
      document.getElementById("autoQuizBtn").style.display = "inline-flex";
      document.getElementById("stopQuizBtn").style.display = "none";
      document.getElementById("autoQuizStatus").textContent = "🎉 自動測驗全部完成！已自動揭曉本回解答。";
      finishQuiz("🎉 所有單字都考完了！請核對下方完整解答與音標。");
    }
  }

  function startAutoQuiz() {
    clearPhonicsTimers();
    if (isAutoQuizRunning) stopAutoQuiz(true);

    // Ensure strict anti-spoiler during auto quiz
    showListSpellings = false;
    closeAnswerSection();
    revealCurrentWord = false;
    renderModeBanner();
    renderLists();

    isAutoQuizRunning = true;
    document.getElementById("autoQuizBtn").style.display = "none";
    document.getElementById("stopQuizBtn").style.display = "inline-flex";

    primeSpeech();
    const id = setTimeout(() => {
      if (isAutoQuizRunning) runAutoQuiz();
    }, 300);
    autoQuizTimeouts.push(id);
  }

  function stopAutoQuiz(silent) {
    isAutoQuizRunning = false;
    if (typeof speechSynthesis !== "undefined") {
      try {
        speechSynthesis.cancel();
      } catch (e) {}
    }
    autoQuizTimeouts.forEach(id => {
      clearTimeout(id);
      clearInterval(id);
    });
    autoQuizTimeouts = [];
    const autoBtn = document.getElementById("autoQuizBtn");
    const stopBtn = document.getElementById("stopQuizBtn");
    if (autoBtn) autoBtn.style.display = "inline-flex";
    if (stopBtn) stopBtn.style.display = "none";
    if (!silent) {
      const statusEl = document.getElementById("autoQuizStatus");
      if (statusEl && statusEl.textContent.indexOf("🎉") === -1) {
        statusEl.textContent = "⏹ 自動測驗已停止";
      }
    }
  }

  // ============= Handwriting Exam Integration =============
  function startHandwritingExam() {
    let sourceWords = [];
    if (selectedWords.length > 0) {
      sourceWords = selectedWords;
    } else if (availableWords.length > 0) {
      sourceWords = availableWords;
    } else if (testedWords.length > 0) {
      sourceWords = testedWords;
    } else {
      sourceWords = sessionPool;
    }

    const mappedWords = sourceWords.map(w => ({
      word: w.word,
      pos: `G3 #${w.num} (${parsePos(w.definition)})`,
      posType: parsePosType(w.definition),
      translation: `聽音拼寫 #${w.num}`,
      definition: maskWordInText(w.definition, w.word)
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'"),
      sentence: "Press 🔊 to hear the word and write it on the lines.",
      breakdown: w.breakdown,
      ipa: w.ipa
    }));

    const modeTag =
      selectedWords.length > 0
        ? `自選 ${mappedWords.length} 字`
        : poolMode === "draw"
          ? `抽考 ${mappedWords.length} 字`
          : `全範圍 ${mappedWords.length} 字`;

    const payload = {
      title: `${session.title}（${modeTag}）`,
      words: mappedWords,
      student: "Barry",
      returnUrl: window.location.href
    };

    sessionStorage.setItem("handwriting_active_exam", JSON.stringify(payload));
    window.location.href = "../../English/Handwriting_Practice.html?from=exam";
  }

  // ============= Bind Events & Boot =============
  window.__g3ToggleSelect = toggleWordSelection;
  window.__g3RemoveSelected = removeFromSelected;
  window.__g3ToggleBankWord = toggleBankWord;
  window.__g3SpeakByNum = function (num) {
    const w = wordByNum.get(num);
    if (w) speakOnce(w.word, 0.78);
  };
  window.__g3SpeakDef = function () {
    if (!currentWordObj) return;
    const text = revealCurrentWord
      ? currentWordObj.definition
      : currentWordObj.definition.replace(
          new RegExp("\\b" + escapeRegex(currentWordObj.word) + "(s|es|ed|ing)?\\b", "gi"),
          "blank"
        );
    speakOnce(text, 0.88);
  };

  function bindUI() {
    const $ = id => document.getElementById(id);
    if ($("nextWordBtn")) $("nextWordBtn").addEventListener("click", nextWord);
    if ($("replayWordBtn")) $("replayWordBtn").addEventListener("click", replayWord);
    if ($("showPhonicsBtn")) $("showPhonicsBtn").addEventListener("click", showPhonics);
    if ($("revealBtn")) $("revealBtn").addEventListener("click", toggleCurrentReveal);
    if ($("autoQuizBtn")) $("autoQuizBtn").addEventListener("click", startAutoQuiz);
    if ($("stopQuizBtn")) $("stopQuizBtn").addEventListener("click", () => stopAutoQuiz(false));
    if ($("handwritingBtn")) $("handwritingBtn").addEventListener("click", startHandwritingExam);
    if ($("resetQuizBtn")) $("resetQuizBtn").addEventListener("click", resetQuiz);
    if ($("voiceSelector")) $("voiceSelector").addEventListener("change", changeVoice);
    if ($("clearSelectedBtn")) $("clearSelectedBtn").addEventListener("click", clearSelectedWords);

    if ($("mockDrawBtn")) $("mockDrawBtn").addEventListener("click", switchToDrawMode);
    if ($("fullScopeBtn")) $("fullScopeBtn").addEventListener("click", switchToFullScopeMode);

    if ($("defHintCheckbox")) {
      $("defHintCheckbox").checked = showDefinitionHint;
      $("defHintCheckbox").addEventListener("change", e => {
        showDefinitionHint = Boolean(e.target.checked);
        renderCurrentPrompt();
      });
    }

    if ($("toggleListSpellingBtn")) {
      $("toggleListSpellingBtn").addEventListener("click", () => {
        showListSpellings = !showListSpellings;
        renderModeBanner();
        renderLists();
      });
    }

    if ($("toggleAnswerKeyBtn")) {
      $("toggleAnswerKeyBtn").addEventListener("click", () => {
        if (isAnswerKeyOpen) closeAnswerSection();
        else openAnswerSection(false);
      });
    }

    if (isReviewSession) {
      if ($("toggleBankPickerBtn")) {
        $("toggleBankPickerBtn").addEventListener("click", () => {
          bankPickerOpen = !bankPickerOpen;
          const picker = $("bankPicker");
          if (picker) picker.hidden = !bankPickerOpen;
          $("toggleBankPickerBtn").textContent = bankPickerOpen
            ? `▲ 收合字庫選字（共 ${sessionRangeWords.length} 字）`
            : `📚 瀏覽／選定特定單字（${sessionRangeWords.length} 字）`;
          if (bankPickerOpen) renderBankPicker();
        });
      }
      if ($("bankSearchInput")) {
        $("bankSearchInput").addEventListener("input", e => {
          bankQuery = e.target.value || "";
          renderBankPicker();
        });
      }
      if ($("bankSpellingToggleBtn")) {
        $("bankSpellingToggleBtn").addEventListener("click", () => {
          bankShowSpellings = !bankShowSpellings;
          renderBankPicker();
        });
      }
      document.querySelectorAll("[data-bank-filter]").forEach(btn => {
        btn.addEventListener("click", () => {
          bankSemesterFilter = btn.getAttribute("data-bank-filter") || "all";
          document.querySelectorAll("[data-bank-filter]").forEach(b => b.classList.remove("active"));
          btn.classList.add("active");
          renderBankPicker();
        });
      });
    }
  }

  buildSessionPool(poolMode);
  renderPager();
  bindUI();
  renderScopeBar();
  renderModeBanner();
  renderCurrentPrompt();
  renderLists();

  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.onvoiceschanged = loadVoices;
    loadVoices();
  }
})();
