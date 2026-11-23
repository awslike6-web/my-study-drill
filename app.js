(() => {
  "use strict";

  const CONFIG = {
    API_BASE_URL: "https://my-study-drill-api.awslike6.workers.dev",
    SEED_URL: "./seed.json",
    STORAGE_KEY_MASTERY: "my-study-drill:mastery:v1",
    STORAGE_KEY_RATE: "my-study-drill:tts-rate:v1",
    MAX_MASTERY: 5,
    TTS_RATES: [1.0, 0.85],
    MASTERY_REGEX: /^\d+\|\d{4}-\d{2}-\d{2}$/,
    BLANK_REGEX: /\[([^\[\]]+)\]/g,
    KOREAN_REGEX: /[가-힣]/,
  };

  const ALL_UNIT = "__ALL__";

  const state = {
    allItems: [],
    invalidClozeIds: new Set(),
    units: [],
    selectedUnit: ALL_UNIT,
    mode: "cloze", // "cloze" | "flashcard"
    queue: [],
    currentIndex: 0,
    // Cloze state
    currentChoices: [],
    currentBlankAnswer: "",
    answered: false,
    // Flashcard state
    flipped: false,
    // Audio state
    ttsRate: loadTtsRate(),
    voicesLoaded: false,
    enUsVoice: null,
    fallbackEnVoice: null,
    // Source / notice state
    dataSource: "local", // "local" | "notion" | "fallback"
    masteryMap: loadLocalMastery(),
    validationWarning: "",
    ttsWarning: "",
    transientNotice: "",
  };

  const dom = {
    sourceBadge: document.getElementById("source-badge"),
    progressSummary: document.getElementById("progress-summary"),
    resetProgressBtn: document.getElementById("reset-progress-btn"),
    noticeBanner: document.getElementById("notice-banner"),

    modeClozeBtn: document.getElementById("mode-cloze"),
    modeFlashcardBtn: document.getElementById("mode-flashcard"),
    ttsRateBtn: document.getElementById("tts-rate-btn"),
    ttsRateLabel: document.getElementById("tts-rate-label"),
    unitChips: document.getElementById("unit-chips"),

    cardUnit: document.getElementById("card-unit"),
    cardCounter: document.getElementById("card-counter"),
    masteryIndicator: document.getElementById("mastery-indicator"),
    ttsPlayBtn: document.getElementById("tts-play-btn"),

    clozeView: document.getElementById("cloze-view"),
    clozeSentence: document.getElementById("cloze-sentence"),
    clozeChoices: document.getElementById("cloze-choices"),
    clozeFeedback: document.getElementById("cloze-feedback"),
    feedbackStatus: document.getElementById("feedback-status"),
    feedbackTerm: document.getElementById("feedback-term"),
    feedbackMeaning: document.getElementById("feedback-meaning"),
    feedbackNote: document.getElementById("feedback-note"),
    feedbackSource: document.getElementById("feedback-source"),
    clozeRevealBtn: document.getElementById("cloze-reveal-btn"),
    clozeNextBtn: document.getElementById("cloze-next-btn"),

    flashcardView: document.getElementById("flashcard-view"),
    flashcardSurface: document.getElementById("flashcard-surface"),
    flashcardSideLabel: document.getElementById("flashcard-side-label"),
    flashcardFront: document.getElementById("flashcard-front"),
    flashcardBack: document.getElementById("flashcard-back"),
    fcTerm: document.getElementById("fc-term"),
    fcExample: document.getElementById("fc-example"),
    fcBackTerm: document.getElementById("fc-back-term"),
    fcMeaning: document.getElementById("fc-meaning"),
    fcNote: document.getElementById("fc-note"),
    fcSource: document.getElementById("fc-source"),
    fcPrevBtn: document.getElementById("fc-prev-btn"),
    fcFlipBtn: document.getElementById("fc-flip-btn"),
    fcNextBtn: document.getElementById("fc-next-btn"),

    emptyState: document.getElementById("empty-state"),
    emptyMessage: document.getElementById("empty-message"),
  };

  /* ------------------------------------------------------------------
   * Date & Mastery Utilities (Local KST only — never toISOString().slice)
   * ------------------------------------------------------------------ */

  function getKstDateString(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const map = {};
    for (const part of parts) {
      map[part.type] = part.value;
    }
    return `${map.year}-${map.month}-${map.day}`;
  }

  function parseMastery(raw) {
    if (typeof raw !== "string" || !CONFIG.MASTERY_REGEX.test(raw.trim())) {
      return { count: 0, date: "" };
    }
    const [countStr, dateStr] = raw.trim().split("|");
    const parsed = Number.parseInt(countStr, 10);
    return {
      count: Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(CONFIG.MAX_MASTERY, parsed)),
      date: dateStr,
    };
  }

  function formatMastery(count, dateStr) {
    const clamped = Math.max(0, Math.min(CONFIG.MAX_MASTERY, count));
    return `${clamped}|${dateStr}`;
  }

  function loadLocalMastery() {
    try {
      const raw = window.localStorage.getItem(CONFIG.STORAGE_KEY_MASTERY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveLocalMastery() {
    try {
      window.localStorage.setItem(
        CONFIG.STORAGE_KEY_MASTERY,
        JSON.stringify(state.masteryMap)
      );
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }

  function getItemMastery(item) {
    const localVal = state.masteryMap[item.id];
    const effectiveRaw =
      typeof localVal === "string" && CONFIG.MASTERY_REGEX.test(localVal)
        ? localVal
        : item.mastery;
    return parseMastery(effectiveRaw);
  }

  async function incrementMastery(item) {
    const current = getItemMastery(item);
    const nextCount = Math.min(CONFIG.MAX_MASTERY, current.count + 1);
    const todayKst = getKstDateString();
    const nextValue = formatMastery(nextCount, todayKst);

    item.mastery = nextValue;
    state.masteryMap[item.id] = nextValue;
    saveLocalMastery();

    // 4단계 Worker 연동 시 원격 동기화 (실패해도 로컬 진도 유지)
    if (CONFIG.API_BASE_URL && state.dataSource === "notion") {
      try {
        const res = await fetch(
          `${CONFIG.API_BASE_URL.replace(/\/+$/, "")}/items/${encodeURIComponent(item.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mastery: nextValue }),
          }
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch {
        setTransientNotice("원격 숙련도 저장에 실패해 로컬(LocalStorage)에 우선 저장했습니다.");
      }
    }
  }

  /* ------------------------------------------------------------------
   * Data Loading, Validation & Shuffle
   * ------------------------------------------------------------------ */

  function shuffleArray(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function normalizeText(value) {
    return String(value || "").trim().toLowerCase();
  }

  function extractSingleBlank(example) {
    if (typeof example !== "string") return null;
    const matches = [...example.matchAll(CONFIG.BLANK_REGEX)];
    if (matches.length !== 1) return null;
    const inner = matches[0][1].trim();
    if (!inner) return null;
    return {
      fullMatch: matches[0][0],
      answer: inner,
      index: matches[0].index,
    };
  }

  function validateItems(items) {
    state.invalidClozeIds.clear();
    const invalidTerms = [];

    for (const item of items) {
      const blank = extractSingleBlank(item.example);
      if (!blank) {
        state.invalidClozeIds.add(item.id);
        invalidTerms.push(item.term || item.id);
      }
    }

    if (invalidTerms.length > 0) {
      state.validationWarning = `예문에 [ ] 빈칸이 정확히 1개가 아닌 항목(${invalidTerms.length}건: ${invalidTerms.slice(0, 3).join(", ")})은 문맥 빈칸 출제에서 제외됩니다.`;
      console.warn("[my-study-drill] Invalid Cloze items:", invalidTerms);
    } else {
      state.validationWarning = "";
    }
  }

  async function loadItems() {
    let items = null;

    if (CONFIG.API_BASE_URL) {
      try {
        const res = await fetch(`${CONFIG.API_BASE_URL.replace(/\/+$/, "")}/items`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = await res.json();
        items = Array.isArray(payload) ? payload : payload.items;
        if (!Array.isArray(items)) throw new Error("Invalid payload");
        state.dataSource = "notion";
      } catch {
        state.dataSource = "fallback";
        setTransientNotice("원격 서버 연결에 실패해 로컬 seed.json으로 자동 전환했습니다.");
      }
    }

    if (!items) {
      const res = await fetch(CONFIG.SEED_URL, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`seed.json 로드 실패 (HTTP ${res.status})`);
      }
      items = await res.json();
      if (!CONFIG.API_BASE_URL) {
        state.dataSource = "local";
      }
    }

    state.allItems = items
      .map((raw, idx) => ({
        id: String(raw.id || `item-${idx + 1}`),
        unit: String(raw.unit || "미분류").trim(),
        term: String(raw.term || "").trim(),
        meaning: String(raw.meaning || "").trim(),
        example: String(raw.example || "").trim(),
        note: String(raw.note || "").trim(),
        mastery: String(raw.mastery || "").trim(),
        source: String(raw.source || "").trim(),
      }))
      // 노션 새 DB에 기본 생성되는 빈 행(내용 없는 행)은 자동 제외
      .filter((item) => item.term || item.example || item.meaning);

    // Merge remote mastery into local cache when Notion is live
    if (state.dataSource === "notion") {
      for (const item of state.allItems) {
        if (CONFIG.MASTERY_REGEX.test(item.mastery)) {
          state.masteryMap[item.id] = item.mastery;
        }
      }
      saveLocalMastery();
    }

    // Dynamically extract units in appearance order (no hardcoding)
    const seenUnits = new Set();
    state.units = [];
    for (const item of state.allItems) {
      if (!seenUnits.has(item.unit)) {
        seenUnits.add(item.unit);
        state.units.push(item.unit);
      }
    }

    validateItems(state.allItems);
  }

  /* ------------------------------------------------------------------
   * Cloze Question Builder (Same-unit distractors + case-insensitive)
   * ------------------------------------------------------------------ */

  function buildChoices(item, blankAnswer) {
    const answerNorm = normalizeText(blankAnswer);
    const usedNorms = new Set([answerNorm]);
    const distractors = [];

    const sameUnitPool = shuffleArray(
      state.allItems.filter(
        (cand) => cand.id !== item.id && cand.unit === item.unit
      )
    );

    for (const cand of sameUnitPool) {
      if (distractors.length >= 2) break;
      const candNorm = normalizeText(cand.term);
      if (!candNorm || usedNorms.has(candNorm)) continue;
      usedNorms.add(candNorm);
      distractors.push(cand.term);
    }

    // Edge-case fallback if a custom unit has fewer than 3 distinct items
    if (distractors.length < 2) {
      const otherUnitPool = shuffleArray(
        state.allItems.filter(
          (cand) => cand.id !== item.id && cand.unit !== item.unit
        )
      );
      for (const cand of otherUnitPool) {
        if (distractors.length >= 2) break;
        const candNorm = normalizeText(cand.term);
        if (!candNorm || usedNorms.has(candNorm)) continue;
        usedNorms.add(candNorm);
        distractors.push(cand.term);
      }
    }

    return shuffleArray([blankAnswer, ...distractors]);
  }

  /* ------------------------------------------------------------------
   * TTS (Web Speech API, en-US, Korean/English Auto-Branching)
   * ------------------------------------------------------------------ */

  function loadTtsRate() {
    try {
      const saved = Number.parseFloat(window.localStorage.getItem(CONFIG.STORAGE_KEY_RATE));
      if (CONFIG.TTS_RATES.includes(saved)) return saved;
    } catch {
      // ignore
    }
    return 1.0;
  }

  function saveTtsRate(rate) {
    try {
      window.localStorage.setItem(CONFIG.STORAGE_KEY_RATE, String(rate));
    } catch {
      // ignore
    }
  }

  function refreshVoices() {
    if (!("speechSynthesis" in window)) {
      state.voicesLoaded = true;
      state.enUsVoice = null;
      state.fallbackEnVoice = null;
      state.ttsWarning = "이 브라우저는 내장 음성 재생(speechSynthesis)을 지원하지 않습니다.";
      renderNoticeBanner();
      return;
    }

    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return;

    state.voicesLoaded = true;
    const normalizedLang = (v) => String(v.lang || "").toLowerCase().replace("_", "-");

    state.enUsVoice =
      voices.find((v) => normalizedLang(v) === "en-us") ||
      voices.find((v) => normalizedLang(v).startsWith("en-us")) ||
      null;

    state.fallbackEnVoice =
      state.enUsVoice ||
      voices.find((v) => normalizedLang(v).startsWith("en")) ||
      null;

    if (!state.enUsVoice) {
      state.ttsWarning =
        "이 기기에 en-US 영어 음성이 없어 기본 음성으로 대체 재생됩니다. (OS/브라우저 음성 설정 확인)";
    } else {
      state.ttsWarning = "";
    }
    renderNoticeBanner();
  }

  function getTtsText(item) {
    if (!item) return "";
    // 예문에 한글이 포함되면 영문 용어(term)만 읽고, 영문 예문이면 대괄호 제거 후 문장 전체 읽기
    if (CONFIG.KOREAN_REGEX.test(item.example)) {
      return item.term;
    }
    return item.example.replace(/[\[\]]/g, "").trim();
  }

  function speakCurrentItem() {
    const item = getCurrentItem();
    if (!item) return;

    if (!("speechSynthesis" in window)) {
      state.ttsWarning = "이 브라우저는 내장 음성 재생(speechSynthesis)을 지원하지 않습니다.";
      renderNoticeBanner();
      return;
    }

    if (!state.voicesLoaded) {
      refreshVoices();
      if (!state.enUsVoice && window.speechSynthesis.getVoices().length === 0) {
        setTransientNotice("기기의 en-US 음성을 불러오는 중이거나 지원되지 않습니다.");
      }
    }

    const text = getTtsText(item);
    if (!text) return;

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = state.ttsRate;
    if (state.enUsVoice) {
      utterance.voice = state.enUsVoice;
    } else if (state.fallbackEnVoice) {
      utterance.voice = state.fallbackEnVoice;
    }

    utterance.onstart = () => dom.ttsPlayBtn.classList.add("is-speaking");
    utterance.onend = () => dom.ttsPlayBtn.classList.remove("is-speaking");
    utterance.onerror = () => dom.ttsPlayBtn.classList.remove("is-speaking");

    window.speechSynthesis.speak(utterance);
  }

  function toggleTtsRate() {
    const nextIdx = (CONFIG.TTS_RATES.indexOf(state.ttsRate) + 1) % CONFIG.TTS_RATES.length;
    state.ttsRate = CONFIG.TTS_RATES[nextIdx];
    saveTtsRate(state.ttsRate);
    renderTtsRate();
  }

  /* ------------------------------------------------------------------
   * Queue & Navigation
   * ------------------------------------------------------------------ */

  function getFilteredItems() {
    const unitFiltered =
      state.selectedUnit === ALL_UNIT
        ? state.allItems
        : state.allItems.filter((item) => item.unit === state.selectedUnit);

    if (state.mode === "cloze") {
      return unitFiltered.filter((item) => !state.invalidClozeIds.has(item.id));
    }
    return unitFiltered;
  }

  function rebuildQueue(keepNotice = false) {
    const items = getFilteredItems();
    state.queue = shuffleArray(items);
    state.currentIndex = 0;
    if (!keepNotice) {
      state.transientNotice = "";
    }
    prepareCurrentCard();
    renderAll();
  }

  function getCurrentItem() {
    if (state.queue.length === 0) return null;
    return state.queue[state.currentIndex] || null;
  }

  function prepareCurrentCard() {
    state.answered = false;
    state.flipped = false;
    state.currentChoices = [];
    state.currentBlankAnswer = "";

    const item = getCurrentItem();
    if (!item) return;

    if (state.mode === "cloze") {
      const blank = extractSingleBlank(item.example);
      if (blank) {
        state.currentBlankAnswer = blank.answer;
        state.currentChoices = buildChoices(item, blank.answer);
      }
    }
  }

  function goNextCard() {
    if (state.queue.length === 0) return;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (state.currentIndex + 1 >= state.queue.length) {
      state.queue = shuffleArray(getFilteredItems());
      state.currentIndex = 0;
      setTransientNotice("한 바퀴를 완료해 카드를 새로 섞었습니다.", true);
    } else {
      state.currentIndex += 1;
      state.transientNotice = "";
    }
    prepareCurrentCard();
    renderCard();
    renderNoticeBanner();
  }

  function goPrevCard() {
    if (state.queue.length === 0) return;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    state.currentIndex =
      (state.currentIndex - 1 + state.queue.length) % state.queue.length;
    prepareCurrentCard();
    renderCard();
  }

  /* ------------------------------------------------------------------
   * User Interactions (Cloze & Flashcard)
   * ------------------------------------------------------------------ */

  function handleSelectChoice(choiceIndex) {
    if (state.mode !== "cloze" || state.answered) return;
    const item = getCurrentItem();
    if (!item) return;

    const chosen = state.currentChoices[choiceIndex];
    if (chosen === undefined) return;

    state.answered = true;
    const isCorrect =
      normalizeText(chosen) === normalizeText(state.currentBlankAnswer);

    if (isCorrect) {
      incrementMastery(item);
    }

    renderClozeResult(isCorrect ? "correct" : "wrong", choiceIndex);
    renderHeaderStats();
    renderMasteryIndicator(item);
  }

  function handleRevealCloze() {
    if (state.mode !== "cloze" || state.answered) return;
    const item = getCurrentItem();
    if (!item) return;

    state.answered = true;
    renderClozeResult("revealed", -1);
  }

  function handleFlipFlashcard() {
    if (state.mode !== "flashcard" || !getCurrentItem()) return;
    state.flipped = !state.flipped;
    renderFlashcardFlipState();
  }

  function setMode(nextMode) {
    if (state.mode === nextMode) return;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    state.mode = nextMode;
    rebuildQueue();
  }

  function setUnit(unitKey) {
    if (state.selectedUnit === unitKey) return;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    state.selectedUnit = unitKey;
    rebuildQueue();
  }

  function handleResetProgress() {
    if (!window.confirm("로컬에 저장된 숙련도 기록을 초기화할까요?")) return;
    state.masteryMap = {};
    saveLocalMastery();
    for (const item of state.allItems) {
      item.mastery = "";
    }
    setTransientNotice("로컬 숙련도 기록을 초기화했습니다.", true);
    renderHeaderStats();
    renderMasteryIndicator(getCurrentItem());
    renderNoticeBanner();
  }

  /* ------------------------------------------------------------------
   * Rendering (DOM-safe, textContent only)
   * ------------------------------------------------------------------ */

  let noticeIsInfo = false;

  function setTransientNotice(message, isInfo = false) {
    state.transientNotice = message;
    noticeIsInfo = isInfo;
    renderNoticeBanner();
  }

  function renderNoticeBanner() {
    const messages = [];
    if (state.validationWarning) messages.push(state.validationWarning);
    if (state.ttsWarning) messages.push(state.ttsWarning);
    if (state.transientNotice) messages.push(state.transientNotice);

    if (messages.length === 0) {
      dom.noticeBanner.hidden = true;
      dom.noticeBanner.textContent = "";
      return;
    }

    dom.noticeBanner.hidden = false;
    dom.noticeBanner.classList.toggle(
      "is-info",
      !state.validationWarning && !state.ttsWarning && noticeIsInfo
    );
    dom.noticeBanner.textContent = messages.join(" · ");
  }

  function renderSourceBadge() {
    dom.sourceBadge.classList.remove("badge-muted", "badge-live", "badge-fallback");
    if (state.dataSource === "notion") {
      dom.sourceBadge.textContent = "Notion";
      dom.sourceBadge.classList.add("badge-live");
    } else if (state.dataSource === "fallback") {
      dom.sourceBadge.textContent = "Fallback";
      dom.sourceBadge.classList.add("badge-fallback");
    } else {
      dom.sourceBadge.textContent = "Local";
      dom.sourceBadge.classList.add("badge-muted");
    }
  }

  function renderHeaderStats() {
    const total = state.allItems.length;
    let practiced = 0;
    let mastered = 0;

    for (const item of state.allItems) {
      const { count } = getItemMastery(item);
      if (count > 0) practiced += 1;
      if (count >= CONFIG.MAX_MASTERY) mastered += 1;
    }

    dom.progressSummary.textContent =
      mastered > 0
        ? `학습 ${practiced}/${total} · 완료 ${mastered}`
        : `학습 ${practiced} / ${total}`;
  }

  function renderModeTabs() {
    const isCloze = state.mode === "cloze";
    dom.modeClozeBtn.classList.toggle("is-active", isCloze);
    dom.modeClozeBtn.setAttribute("aria-selected", String(isCloze));
    dom.modeFlashcardBtn.classList.toggle("is-active", !isCloze);
    dom.modeFlashcardBtn.setAttribute("aria-selected", String(!isCloze));
  }

  function renderTtsRate() {
    dom.ttsRateLabel.textContent = `${state.ttsRate.toFixed(state.ttsRate === 1 ? 1 : 2)}x`;
  }

  function renderUnitChips() {
    dom.unitChips.textContent = "";

    const chipEntries = [
      { key: ALL_UNIT, label: "전체", count: state.allItems.length },
      ...state.units.map((unit) => ({
        key: unit,
        label: unit,
        count: state.allItems.filter((item) => item.unit === unit).length,
      })),
    ];

    for (const entry of chipEntries) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      if (state.selectedUnit === entry.key) {
        btn.classList.add("is-active");
      }

      const labelSpan = document.createElement("span");
      labelSpan.textContent = entry.label;

      const countSpan = document.createElement("span");
      countSpan.className = "chip-count";
      countSpan.textContent = String(entry.count);

      btn.append(labelSpan, countSpan);
      btn.addEventListener("click", () => setUnit(entry.key));
      dom.unitChips.appendChild(btn);
    }
  }

  function renderMasteryIndicator(item) {
    dom.masteryIndicator.textContent = "";
    if (!item) return;

    const { count, date } = getItemMastery(item);
    const pips = document.createElement("span");
    pips.className = "mastery-pips";
    pips.title = date ? `최근 학습: ${date}` : "미학습";

    for (let i = 0; i < CONFIG.MAX_MASTERY; i += 1) {
      const pip = document.createElement("span");
      pip.className = "pip";
      if (i < count) pip.classList.add("is-filled");
      pips.appendChild(pip);
    }

    const label = document.createElement("span");
    label.textContent = `${count}/${CONFIG.MAX_MASTERY}`;

    dom.masteryIndicator.append(pips, label);
  }

  function renderClozeSentence(example, blankDisplayText, blankStateClass) {
    dom.clozeSentence.textContent = "";
    const blank = extractSingleBlank(example);
    if (!blank) {
      dom.clozeSentence.textContent = example;
      return;
    }

    const before = example.slice(0, blank.index);
    const after = example.slice(blank.index + blank.fullMatch.length);

    if (before) dom.clozeSentence.appendChild(document.createTextNode(before));

    const slot = document.createElement("span");
    slot.className = "cloze-blank";
    if (blankStateClass) slot.classList.add(blankStateClass);
    slot.textContent = blankDisplayText;
    dom.clozeSentence.appendChild(slot);

    if (after) dom.clozeSentence.appendChild(document.createTextNode(after));
  }

  function renderClozeCard(item) {
    dom.clozeView.hidden = false;
    dom.flashcardView.hidden = true;
    dom.emptyState.hidden = true;

    renderClozeSentence(item.example, "________", "");

    dom.clozeChoices.textContent = "";
    state.currentChoices.forEach((choiceText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice-btn";
      btn.dataset.choiceIndex = String(idx);

      const kbd = document.createElement("kbd");
      kbd.className = "kbd";
      kbd.textContent = String(idx + 1);

      const textSpan = document.createElement("span");
      textSpan.className = "choice-text";
      textSpan.textContent = choiceText;

      btn.append(kbd, textSpan);
      btn.addEventListener("click", () => handleSelectChoice(idx));
      dom.clozeChoices.appendChild(btn);
    });

    dom.clozeFeedback.hidden = true;
    dom.clozeRevealBtn.hidden = false;
    dom.clozeNextBtn.hidden = true;
  }

  function renderClozeResult(outcome, chosenIndex) {
    const item = getCurrentItem();
    if (!item) return;

    const blankClass =
      outcome === "correct"
        ? "is-correct"
        : outcome === "wrong"
          ? "is-wrong"
          : "is-revealed";

    renderClozeSentence(item.example, state.currentBlankAnswer, blankClass);

    const answerNorm = normalizeText(state.currentBlankAnswer);
    const buttons = dom.clozeChoices.querySelectorAll(".choice-btn");
    buttons.forEach((btn, idx) => {
      btn.disabled = true;
      const choiceNorm = normalizeText(state.currentChoices[idx]);
      if (choiceNorm === answerNorm) {
        btn.classList.add("is-correct");
      } else if (idx === chosenIndex) {
        btn.classList.add("is-wrong");
      } else {
        btn.classList.add("is-dimmed");
      }
    });

    dom.feedbackStatus.className = "feedback-status";
    if (outcome === "correct") {
      dom.feedbackStatus.textContent = "정답 · 숙련도 +1";
      dom.feedbackStatus.classList.add("is-correct");
    } else if (outcome === "wrong") {
      dom.feedbackStatus.textContent = "오답 · 다시 기억해 두세요";
      dom.feedbackStatus.classList.add("is-wrong");
    } else {
      dom.feedbackStatus.textContent = "정답 확인";
      dom.feedbackStatus.classList.add("is-revealed");
    }

    dom.feedbackTerm.textContent = item.term;
    dom.feedbackMeaning.textContent = item.meaning;
    dom.feedbackNote.textContent = item.note;
    dom.feedbackNote.hidden = !item.note;
    dom.feedbackSource.textContent = item.source ? `출처 · ${item.source}` : "";
    dom.feedbackSource.hidden = !item.source;

    dom.clozeFeedback.hidden = false;
    dom.clozeRevealBtn.hidden = true;
    dom.clozeNextBtn.hidden = false;
  }

  function renderFlashcardExample(example) {
    dom.fcExample.textContent = "";
    const blank = extractSingleBlank(example);
    if (!blank) {
      dom.fcExample.textContent = example.replace(/[\[\]]/g, "");
      return;
    }

    const before = example.slice(0, blank.index);
    const after = example.slice(blank.index + blank.fullMatch.length);

    if (before) dom.fcExample.appendChild(document.createTextNode(before));
    const highlight = document.createElement("span");
    highlight.className = "fc-highlight";
    highlight.textContent = blank.answer;
    dom.fcExample.appendChild(highlight);
    if (after) dom.fcExample.appendChild(document.createTextNode(after));
  }

  function renderFlashcardFlipState() {
    dom.flashcardFront.hidden = state.flipped;
    dom.flashcardBack.hidden = !state.flipped;
    dom.flashcardSurface.setAttribute("aria-pressed", String(state.flipped));
    dom.flashcardSideLabel.textContent = state.flipped
      ? "뒷면 · 핵심 뜻 & 뉘앙스"
      : "앞면 · 표현 & 예문";
  }

  function renderFlashcardCard(item) {
    dom.clozeView.hidden = true;
    dom.flashcardView.hidden = false;
    dom.emptyState.hidden = true;

    dom.fcTerm.textContent = item.term;
    renderFlashcardExample(item.example);

    dom.fcBackTerm.textContent = item.term;
    dom.fcMeaning.textContent = item.meaning;
    dom.fcNote.textContent = item.note;
    dom.fcNote.hidden = !item.note;
    dom.fcSource.textContent = item.source ? `출처 · ${item.source}` : "";
    dom.fcSource.hidden = !item.source;

    renderFlashcardFlipState();
  }

  function renderCard() {
    const item = getCurrentItem();

    if (!item) {
      dom.cardUnit.textContent = "";
      dom.cardCounter.textContent = "0 / 0";
      dom.masteryIndicator.textContent = "";
      dom.ttsPlayBtn.disabled = true;
      dom.clozeView.hidden = true;
      dom.flashcardView.hidden = true;
      dom.emptyState.hidden = false;
      return;
    }

    dom.ttsPlayBtn.disabled = false;
    dom.cardUnit.textContent = item.unit;
    dom.cardCounter.textContent = `${state.currentIndex + 1} / ${state.queue.length}`;
    renderMasteryIndicator(item);

    if (state.mode === "cloze") {
      renderClozeCard(item);
    } else {
      renderFlashcardCard(item);
    }
  }

  function renderAll() {
    renderSourceBadge();
    renderHeaderStats();
    renderModeTabs();
    renderTtsRate();
    renderUnitChips();
    renderNoticeBanner();
    renderCard();
  }

  /* ------------------------------------------------------------------
   * Event Binding & Keyboard Shortcuts
   * ------------------------------------------------------------------ */

  function bindEvents() {
    dom.modeClozeBtn.addEventListener("click", () => setMode("cloze"));
    dom.modeFlashcardBtn.addEventListener("click", () => setMode("flashcard"));
    dom.ttsRateBtn.addEventListener("click", toggleTtsRate);
    dom.ttsPlayBtn.addEventListener("click", speakCurrentItem);
    dom.resetProgressBtn.addEventListener("click", handleResetProgress);

    dom.clozeRevealBtn.addEventListener("click", handleRevealCloze);
    dom.clozeNextBtn.addEventListener("click", goNextCard);

    dom.flashcardSurface.addEventListener("click", handleFlipFlashcard);
    dom.fcFlipBtn.addEventListener("click", handleFlipFlashcard);
    dom.fcPrevBtn.addEventListener("click", goPrevCard);
    dom.fcNextBtn.addEventListener("click", goNextCard);

    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      // Space: 페이지 스크롤 방지 필수 + 정답확인 / 카드 뒤집기
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (state.mode === "cloze") {
          if (!state.answered) {
            handleRevealCloze();
          }
        } else {
          handleFlipFlashcard();
        }
        return;
      }

      // 1~3: Cloze 보기 선택
      if (state.mode === "cloze" && !state.answered) {
        if (e.code === "Digit1" || e.code === "Numpad1" || e.key === "1") {
          e.preventDefault();
          handleSelectChoice(0);
          return;
        }
        if (e.code === "Digit2" || e.code === "Numpad2" || e.key === "2") {
          e.preventDefault();
          handleSelectChoice(1);
          return;
        }
        if (e.code === "Digit3" || e.code === "Numpad3" || e.key === "3") {
          e.preventDefault();
          handleSelectChoice(2);
          return;
        }
      }

      // R: 음성 다시 듣기 (한글 입력기 상태에서도 KeyR로 작동)
      if (e.code === "KeyR" || e.key.toLowerCase() === "r") {
        e.preventDefault();
        speakCurrentItem();
        return;
      }

      // Enter: 다음 문제
      if (e.key === "Enter") {
        if (state.mode === "cloze") {
          if (state.answered) {
            e.preventDefault();
            goNextCard();
          }
        } else {
          e.preventDefault();
          goNextCard();
        }
      }
    });

    if ("speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
    }
  }

  /* ------------------------------------------------------------------
   * Bootstrap
   * ------------------------------------------------------------------ */

  async function init() {
    bindEvents();
    refreshVoices();

    try {
      await loadItems();
      rebuildQueue(true);
    } catch (err) {
      dom.emptyState.hidden = false;
      dom.clozeView.hidden = true;
      dom.flashcardView.hidden = true;
      dom.emptyMessage.textContent =
        "데이터를 불러오지 못했습니다. 로컬 웹 서버(http://localhost)로 열었는지 확인해 주세요.";
      console.error("[my-study-drill] Init error:", err);
    }
  }

  init();
})();
