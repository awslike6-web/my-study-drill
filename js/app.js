// js/app.js
// Main application controller: Vault, 5-Min Drill, Bridge Quiz, Theme, TTS, and Keyboard Shortcuts.

import {
  CONFIG,
  parseMastery,
  shuffle,
  isMatch,
  loadTheme,
  saveTheme,
  saveCustomItem,
  clearLocalProgressAndCustom,
  fetchItemsWithFallback,
  recordDrillAttempt,
  generateClozeChoices,
  createTtsController,
} from "./api.js";
import {
  ITEM_KIND,
  escapeHtml,
  parseCloze,
  buildKnowledgeGraph,
  linkifyTextToHtml,
  renderStudyExampleHtml,
  getConnectionCount,
  generateBridgeQuestions,
} from "./knowledge-graph.js";
import { createVaultUI, renderPipsHtml } from "./ui-vault.js";

const $ = (id) => document.getElementById(id);

const els = {
  sourceBadge: $("sourceBadge"),
  tabVaultBtn: $("tabVaultBtn"),
  tabDrillBtn: $("tabDrillBtn"),
  tabBridgeBtn: $("tabBridgeBtn"),
  openModalBtn: $("openModalBtn"),
  resetDataBtn: $("resetDataBtn"),
  themeLightBtn: $("themeLightBtn"),
  themeDarkBtn: $("themeDarkBtn"),

  vaultView: $("vaultView"),
  toggleIndexBtn: $("toggleIndexBtn"),
  toggleMapBtn: $("toggleMapBtn"),
  focusModeIndicator: $("focusModeIndicator"),
  breadcrumbBar: $("breadcrumbBar"),
  mobilePanelScrim: $("mobilePanelScrim"),
  vaultLayout: $("vaultLayout"),
  leftIndexCol: $("leftIndexCol"),
  rightMapCol: $("rightMapCol"),
  collapseLeftBtn: $("collapseLeftBtn"),
  collapseRightBtn: $("collapseRightBtn"),
  indexCountPill: $("indexCountPill"),
  dictSearchInput: $("dictSearchInput"),
  clearSearchBtn: $("clearSearchBtn"),
  typeFilterRow: $("typeFilterRow"),
  unitFilterRow: $("unitFilterRow"),
  indexList: $("indexList"),
  detailCard: $("detailCard"),
  mapConnPill: $("mapConnPill"),
  egoMapSvg: $("egoMapSvg"),

  drillView: $("drillView"),
  drillSubClozeBtn: $("drillSubClozeBtn"),
  drillSubFlashBtn: $("drillSubFlashBtn"),
  drillUnitBar: $("drillUnitBar"),
  drillMetaLeft: $("drillMetaLeft"),
  drillMetaRight: $("drillMetaRight"),
  drillProgressFill: $("drillProgressFill"),
  drillStage: $("drillStage"),

  bridgeView: $("bridgeView"),
  bridgeMetaLeft: $("bridgeMetaLeft"),
  bridgeMetaRight: $("bridgeMetaRight"),
  shuffleBridgeBtn: $("shuffleBridgeBtn"),
  bridgeProgressFill: $("bridgeProgressFill"),
  bridgeStage: $("bridgeStage"),

  wikiPopover: $("wikiPopover"),
  entryModalScrim: $("entryModalScrim"),
  closeModalBtn: $("closeModalBtn"),
  fillExampleTipBtn: $("fillExampleTipBtn"),
  entryForm: $("entryForm"),
  inputTerm: $("inputTerm"),
  inputUnit: $("inputUnit"),
  unitDatalist: $("unitDatalist"),
  inputMeaning: $("inputMeaning"),
  inputExample: $("inputExample"),
  inputNote: $("inputNote"),
  inputLinks: $("inputLinks"),
  inputSource: $("inputSource"),
  liveTypeBadge: $("liveTypeBadge"),
  liveLinksPreview: $("liveLinksPreview"),
  copyCsvRowBtn: $("copyCsvRowBtn"),
  submitEntryBtn: $("submitEntryBtn"),
  toastHost: $("toastHost"),
};

const state = {
  items: [],
  graph: null,
  dataSource: "local",
  masteryMap: {},
  activeTab: "vault",
  indexOpen: true,
  mapOpen: true,
  searchQuery: "",
  typeFilter: "all",
  unitFilter: "전체",
  selectedId: "",
  historyTrail: [],
  drillSubMode: "cloze",
  drillUnit: "전체",
  drillDeck: [],
  drillIndex: 0,
  drillChoices: [],
  drillAnswered: false,
  drillOutcome: null,
  drillSelectedChoice: null,
  isFlipped: false,
  bridgeQuestions: [],
  bridgeIndex: 0,
  bridgeAnswered: false,
  bridgeOutcome: null,
  bridgeSelectedChoice: null,
};

let isResetConfirming = false;
let resetConfirmTimer = null;

function showToast(message) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  els.toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add("is-visible"));
  setTimeout(() => {
    el.classList.remove("is-visible");
    setTimeout(() => el.remove(), 220);
  }, 2300);
}

const tts = createTtsController(showToast);

const vaultUI = createVaultUI({
  state,
  els,
  tts,
  callbacks: {
    showToast,
    selectItem,
    jumpToDrillItem,
    addCustomEntry,
  },
});

function applyTheme(theme, persist = true) {
  const isDark = theme === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  els.themeLightBtn.classList.toggle("is-active", !isDark);
  els.themeLightBtn.setAttribute("aria-pressed", String(!isDark));
  els.themeDarkBtn.classList.toggle("is-active", isDark);
  els.themeDarkBtn.setAttribute("aria-pressed", String(isDark));
  if (persist) saveTheme(isDark ? "dark" : "light");
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  applyTheme(next, true);
  showToast(next === "light" ? "☀️ Warm Paper 라이트 모드로 전환했습니다." : "🌙 Deep Obsidian 다크 모드로 전환했습니다.");
}

function renderSourceBadge() {
  els.sourceBadge.className = "source-badge";
  if (state.dataSource === "notion") {
    els.sourceBadge.textContent = "Notion";
    els.sourceBadge.classList.add("is-notion");
  } else if (state.dataSource === "fallback") {
    els.sourceBadge.textContent = "Fallback";
    els.sourceBadge.classList.add("is-fallback");
  } else {
    els.sourceBadge.textContent = "Local";
  }
}

function rebuildGraph() {
  state.graph = buildKnowledgeGraph(state.items);
  if (!state.graph.byId.has(state.selectedId) && state.items.length) {
    state.selectedId = state.items[0].id;
    state.historyTrail = [state.selectedId];
  }
  state.bridgeQuestions = generateBridgeQuestions(state.graph, 20);
  state.bridgeIndex = 0;
  resetBridgeCardState();
  vaultUI.updateUnitDatalist();
}

function setActiveTab(tab) {
  vaultUI.closePopover();
  state.activeTab = tab;
  const tabs = [
    ["vault", els.tabVaultBtn, els.vaultView],
    ["drill", els.tabDrillBtn, els.drillView],
    ["bridge", els.tabBridgeBtn, els.bridgeView],
  ];
  for (const [key, btn, view] of tabs) {
    const active = key === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
    view.classList.toggle("is-hidden", !active);
  }
  renderActiveView();
}

function renderActiveView() {
  if (state.activeTab === "vault") vaultUI.renderVault();
  else if (state.activeTab === "drill") renderDrillView();
  else renderBridgeView();
}

function selectItem(itemId, switchToVault = false) {
  if (!state.graph?.byId.has(itemId)) return;
  vaultUI.closePopover();
  state.selectedId = itemId;
  if (state.historyTrail[state.historyTrail.length - 1] !== itemId) {
    state.historyTrail.push(itemId);
    if (state.historyTrail.length > 5) state.historyTrail.shift();
  }
  vaultUI.closeMobileDrawers();
  if (switchToVault && state.activeTab !== "vault") setActiveTab("vault");
  else vaultUI.renderVault();
}

function addCustomEntry(draft) {
  const newItem = { id: `custom-${Date.now()}`, ...draft };
  state.items.unshift(newItem);
  saveCustomItem(newItem);
  rebuildGraph();
  prepareDrillDeck(false);

  state.searchQuery = "";
  els.dictSearchInput.value = "";
  els.clearSearchBtn.classList.add("is-hidden");
  state.typeFilter = "all";
  state.unitFilter = "전체";
  selectItem(newItem.id, true);

  const connCount = getConnectionCount(state.graph, newItem.id);
  const label = state.graph.byId.get(newItem.id)?.kind === ITEM_KIND.TERM ? "📘 학습 용어" : "💡 꿀팁창고";
  showToast(`${label} 등록 완료! (연결 ${connCount}건)`);
}

/* --- 5-Minute Drill (Cloze + 3D Flashcard) --- */
const getStudyItems = () => state.items.filter((it) => it.kind === ITEM_KIND.TERM);

function prepareDrillDeck(resetIndex = true) {
  const studyItems = getStudyItems();
  const filtered = state.drillUnit === "전체" ? studyItems : studyItems.filter((it) => it.unit === state.drillUnit);
  state.drillDeck = shuffle(filtered);
  if (resetIndex || state.drillIndex >= state.drillDeck.length) state.drillIndex = 0;
  resetDrillCardState();
}

function resetDrillCardState() {
  state.drillAnswered = false;
  state.drillOutcome = null;
  state.drillSelectedChoice = null;
  state.isFlipped = false;
  const item = state.drillDeck[state.drillIndex];
  state.drillChoices = item ? generateClozeChoices(item, getStudyItems()) : [];
}

function jumpToDrillItem(itemId) {
  state.drillSubMode = "cloze";
  state.drillUnit = "전체";
  prepareDrillDeck(false);
  const idx = state.drillDeck.findIndex((d) => d.id === itemId);
  if (idx >= 0) {
    state.drillIndex = idx;
    resetDrillCardState();
  }
  setActiveTab("drill");
}

function renderDrillView() {
  const isCloze = state.drillSubMode === "cloze";
  els.drillSubClozeBtn.classList.toggle("is-active", isCloze);
  els.drillSubClozeBtn.setAttribute("aria-selected", String(isCloze));
  els.drillSubFlashBtn.classList.toggle("is-active", !isCloze);
  els.drillSubFlashBtn.setAttribute("aria-selected", String(!isCloze));

  const studyItems = getStudyItems();
  const tipCount = state.items.length - studyItems.length;
  const units = ["전체", ...new Set(studyItems.map((it) => it.unit))];

  els.drillUnitBar.innerHTML = "";
  for (const u of units) {
    const cnt = u === "전체" ? studyItems.length : studyItems.filter((it) => it.unit === u).length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `filter-chip${state.drillUnit === u ? " is-active" : ""}`;
    btn.innerHTML = `<span>${escapeHtml(u)}</span><span class="chip-num">${cnt}</span>`;
    btn.addEventListener("click", () => {
      state.drillUnit = u;
      prepareDrillDeck(true);
      renderDrillView();
    });
    els.drillUnitBar.appendChild(btn);
  }

  const deck = state.drillDeck;
  const total = deck.length || 1;
  const pos = deck.length ? Math.min(state.drillIndex + 1, deck.length) : 0;
  const earned = deck.reduce((acc, it) => acc + parseMastery(it.mastery).count, 0);
  const pct = deck.length ? Math.round((earned / (total * CONFIG.MAX_MASTERY)) * 100) : 0;

  els.drillMetaLeft.textContent = tipCount > 0
    ? `학습 용어 ${deck.length}개 (숙련도 ${pct}%) · 💡 꿀팁창고 ${tipCount}개 자동 제외`
    : `학습 용어 ${deck.length}개 · 전체 숙련도 ${pct}%`;
  els.drillMetaRight.textContent = `${pos} / ${deck.length}`;
  els.drillProgressFill.style.width = `${Math.max(pct, earned > 0 ? 4 : 0)}%`;

  if (isCloze) renderClozeCard();
  else renderFlashcard();
}

function renderClozeCard() {
  const item = state.drillDeck[state.drillIndex];
  if (!item) {
    els.drillStage.innerHTML = '<div class="surface-card quiz-card"><div class="empty-state">출제할 학습 용어가 없습니다.</div></div>';
    return;
  }
  const { count, date } = parseMastery(item.mastery);
  const { before, target, after } = parseCloze(item.example, item.term);
  const speechPlan = tts.resolveSpeechPlan(item);

  let pillCls = "blank-pill";
  let pillTxt = "?";
  if (state.drillAnswered) {
    pillTxt = target;
    if (state.drillOutcome === "correct") pillCls += " is-correct";
    else if (state.drillOutcome === "wrong") pillCls += " is-wrong";
  }

  const choicesHtml = state.drillChoices
    .map((choice, idx) => {
      const isSel = state.drillSelectedChoice === choice;
      const isRight = isMatch(choice, target);
      let cls = "choice-btn";
      let mark = "";
      if (state.drillAnswered) {
        if (isRight) { cls += " is-correct"; mark = "✓"; }
        else if (isSel) { cls += " is-wrong"; mark = "✕"; }
        else cls += " is-dimmed";
      }
      return `<button type="button" class="${cls}" data-choice-idx="${idx}" ${state.drillAnswered ? "disabled" : ""}>
          <span class="choice-left"><span class="choice-num">${idx + 1}</span><span class="choice-label">${escapeHtml(choice)}</span></span>
          <span style="font-weight:700;">${mark}</span>
        </button>`;
    })
    .join("");

  let revealHtml = "";
  if (state.drillAnswered) {
    const noteHtml = linkifyTextToHtml(item.note, state.graph, item.id);
    const tagCls = state.drillOutcome === "correct" ? "is-ok" : state.drillOutcome === "wrong" ? "is-err" : "is-info";
    const tagTxt = state.drillOutcome === "correct" ? "정답 · 숙련도 +1" : state.drillOutcome === "wrong" ? "오답 · 숙련도 유지" : "정답 확인 · 숙련도 유지";
    revealHtml = `
      <div class="reveal-box">
        <div class="reveal-top">
          <span class="feedback-tag ${tagCls}">${tagTxt}</span>
          <button type="button" id="drillToVaultBtn" class="jump-link-btn">📚 지식 사전에서 보기 →</button>
        </div>
        <p class="detail-note">${noteHtml}</p>
      </div>
      <div class="nav-action-row">
        <button type="button" id="drillPrevBtn" class="btn-ghost">← 이전</button>
        <button type="button" id="drillNextBtn" class="btn-primary">다음 문제 <kbd class="keycap keycap-on-primary desktop-only">Enter</kbd></button>
      </div>`;
  }

  els.drillStage.innerHTML = `
    <article class="surface-card quiz-card">
      <div class="quiz-card-meta">
        <span class="unit-badge">${escapeHtml(item.unit)}</span>
        <div style="display:flex;align-items:center;gap:8px;">
          ${renderPipsHtml(count)}
          <span class="mono" style="font-size:11.5px;font-weight:600;">${count}/${CONFIG.MAX_MASTERY}</span>
          ${date ? `<span class="mono" style="font-size:11px;color:var(--ink-muted);">· ${escapeHtml(date)}</span>` : ""}
        </div>
      </div>
      <div class="cloze-sentence">${escapeHtml(before)}<span class="${pillCls}">${escapeHtml(pillTxt)}</span>${escapeHtml(after)}</div>
      <div class="meaning-hint-box"><span style="font-size:11px;font-weight:700;color:var(--ink-muted);flex-shrink:0;">핵심 뜻</span><span>${escapeHtml(item.meaning)}</span></div>
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;">
          <div class="audio-pill">
            <button type="button" id="drillTtsBtn" class="audio-play-btn">🔊 듣기 <kbd class="keycap desktop-only">R</kbd></button>
            <span class="audio-sep"></span>
            <button type="button" id="drillSpeedBtn" class="speed-btn">${tts.getRateLabel()}</button>
          </div>
          <span style="font-size:11px;color:var(--ink-muted);">${escapeHtml(speechPlan.label)}</span>
        </div>
        ${!state.drillAnswered ? '<button type="button" id="drillRevealBtn" class="btn-pill" style="height:31px;">정답 보기 (Space)</button>' : ""}
      </div>
      <div class="choices-grid">${choicesHtml}</div>
      ${revealHtml}
    </article>`;

  els.drillStage.querySelectorAll("[data-choice-idx]").forEach((btn) => {
    btn.addEventListener("click", () => submitClozeAnswer(state.drillChoices[Number(btn.getAttribute("data-choice-idx"))]));
  });
  els.drillStage.querySelector("#drillTtsBtn")?.addEventListener("click", () => tts.speak(item));
  els.drillStage.querySelector("#drillSpeedBtn")?.addEventListener("click", (e) => {
    tts.toggleRate();
    e.currentTarget.textContent = tts.getRateLabel();
  });
  els.drillStage.querySelector("#drillRevealBtn")?.addEventListener("click", revealClozeAnswer);
  els.drillStage.querySelector("#drillToVaultBtn")?.addEventListener("click", () => selectItem(item.id, true));
  els.drillStage.querySelector("#drillPrevBtn")?.addEventListener("click", () => stepDrill(-1));
  els.drillStage.querySelector("#drillNextBtn")?.addEventListener("click", () => stepDrill(1));
}

async function submitClozeAnswer(choice) {
  if (state.drillAnswered) return;
  const item = state.drillDeck[state.drillIndex];
  if (!item) return;

  const { target } = parseCloze(item.example, item.term);
  const isCorrect = isMatch(choice, target);
  state.drillAnswered = true;
  state.drillSelectedChoice = choice;
  state.drillOutcome = isCorrect ? "correct" : "wrong";

  const result = await recordDrillAttempt(item, isCorrect, state.dataSource, state.masteryMap);
  if (result.syncFailed) {
    showToast("원격 노션 저장에 실패해 로컬(LocalStorage)에 우선 저장했습니다.");
  }
  renderDrillView();
}

function revealClozeAnswer() {
  if (state.drillAnswered) return;
  if (!state.drillDeck[state.drillIndex]) return;
  state.drillAnswered = true;
  state.drillOutcome = "revealed";
  renderDrillView();
}

function renderFlashcard() {
  const item = state.drillDeck[state.drillIndex];
  if (!item) {
    els.drillStage.innerHTML = '<div class="surface-card quiz-card"><div class="empty-state">표시할 플래시카드가 없습니다.</div></div>';
    return;
  }
  const { count } = parseMastery(item.mastery);
  const exHtml = renderStudyExampleHtml(item.example, state.graph, item.id);
  const noteHtml = linkifyTextToHtml(item.note, state.graph, item.id);

  els.drillStage.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px;">
      <div class="flip-scene">
        <div id="flipCardEl" class="flip-card${state.isFlipped ? " is-flipped" : ""}">
          <div class="surface-card flip-face">
            <div class="quiz-card-meta">
              <span class="unit-badge">${escapeHtml(item.unit)}</span>
              <span class="mastery-badge">숙련도 ${count}/${CONFIG.MAX_MASTERY}</span>
            </div>
            <div class="flash-front-center">
              <h2 class="flash-term">${escapeHtml(item.term)}</h2>
              <p class="flash-example">${exHtml}</p>
              <div class="audio-pill">
                <button type="button" id="flashTtsBtn" class="audio-play-btn">🔊 듣기</button>
                <span class="audio-sep"></span>
                <button type="button" id="flashSpeedBtn" class="speed-btn">${tts.getRateLabel()}</button>
              </div>
            </div>
            <div class="flash-cue">카드 클릭 또는 Space로 뒷면 확인</div>
          </div>
          <div class="surface-card flip-face flip-back">
            <div class="quiz-card-meta">
              <strong style="font-size:18px;">${escapeHtml(item.term)}</strong>
              <button type="button" id="flashToVaultBtn" class="jump-link-btn">📚 지식 사전 →</button>
            </div>
            <div style="margin:auto 0;display:flex;flex-direction:column;gap:14px;padding:12px 0;">
              <div><p class="section-eyebrow">핵심 뜻</p><p class="detail-meaning">${escapeHtml(item.meaning)}</p></div>
              <div><p class="section-eyebrow">뉘앙스 · 메모</p><p class="detail-note">${noteHtml}</p></div>
            </div>
            <div class="flash-cue">플래시카드 복습은 숙련도 카운트를 변경하지 않습니다</div>
          </div>
        </div>
      </div>
      <div class="nav-action-row">
        <button type="button" id="flashPrevBtn" class="btn-ghost">← 이전</button>
        <button type="button" id="flashFlipBtn" class="btn-ghost">카드 뒤집기 (Space)</button>
        <button type="button" id="flashNextBtn" class="btn-primary">다음 →</button>
      </div>
    </div>`;

  const flipEl = els.drillStage.querySelector("#flipCardEl");
  const toggleFlip = () => {
    state.isFlipped = !state.isFlipped;
    flipEl?.classList.toggle("is-flipped", state.isFlipped);
  };
  flipEl?.addEventListener("click", (e) => {
    if (!e.target.closest("button")) toggleFlip();
  });
  els.drillStage.querySelector("#flashTtsBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    tts.speak(item);
  });
  els.drillStage.querySelector("#flashSpeedBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    tts.toggleRate();
    e.currentTarget.textContent = tts.getRateLabel();
  });
  els.drillStage.querySelector("#flashToVaultBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    selectItem(item.id, true);
  });
  els.drillStage.querySelector("#flashFlipBtn")?.addEventListener("click", toggleFlip);
  els.drillStage.querySelector("#flashPrevBtn")?.addEventListener("click", () => stepDrill(-1));
  els.drillStage.querySelector("#flashNextBtn")?.addEventListener("click", () => stepDrill(1));
}

function stepDrill(delta) {
  const len = state.drillDeck.length;
  if (!len) return;
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  if (delta > 0 && state.drillIndex + 1 >= len) {
    state.drillDeck = shuffle(state.drillDeck);
    state.drillIndex = 0;
    showToast("한 바퀴를 완료해 카드를 새로 섞었습니다.");
  } else {
    state.drillIndex = (state.drillIndex + delta + len) % len;
  }
  resetDrillCardState();
  renderDrillView();
}

/* --- Bridge Quiz --- */
function resetBridgeCardState() {
  state.bridgeAnswered = false;
  state.bridgeOutcome = null;
  state.bridgeSelectedChoice = null;
}

function renderBridgeView() {
  const total = state.bridgeQuestions.length;
  const pos = total ? state.bridgeIndex + 1 : 0;
  els.bridgeMetaLeft.textContent = `명시 연결 + 0-스키마 자동 연결 기반 관계 문제 ${total}개`;
  els.bridgeMetaRight.textContent = `${pos} / ${total}`;
  els.bridgeProgressFill.style.width = total ? `${Math.round((pos / total) * 100)}%` : "0%";

  const q = state.bridgeQuestions[state.bridgeIndex];
  if (!q) {
    els.bridgeStage.innerHTML = `
      <div class="surface-card quiz-card">
        <div class="empty-state">
          <p>아직 항목 간 연결 데이터가 없어 관계 브리지 문제를 만들 수 없습니다.<br>예시 꿀팁을 추가하거나 노션 메모에 다른 용어를 언급하면 자동으로 연결됩니다.</p>
          <button type="button" id="bridgeSeedTipBtn" class="btn-primary">✨ 예시 꿀팁 추가해 브리지 체험하기</button>
        </div>
      </div>`;
    els.bridgeStage.querySelector("#bridgeSeedTipBtn")?.addEventListener("click", () => vaultUI.openModal(true));
    return;
  }

  const srcIcon = q.sourceItem.kind === ITEM_KIND.TIP ? "💡" : "📘";
  const choicesHtml = q.choices
    .map((choice, idx) => {
      const isSel = state.bridgeSelectedChoice === choice;
      const isRight = isMatch(choice, q.answer);
      let cls = "choice-btn";
      let mark = "";
      if (state.bridgeAnswered) {
        if (isRight) { cls += " is-correct"; mark = "✓"; }
        else if (isSel) { cls += " is-wrong"; mark = "✕"; }
        else cls += " is-dimmed";
      }
      return `<button type="button" class="${cls}" data-bridge-idx="${idx}" ${state.bridgeAnswered ? "disabled" : ""}>
          <span class="choice-left"><span class="choice-num">${idx + 1}</span><span class="choice-label">${escapeHtml(choice)}</span></span>
          <span style="font-weight:700;">${mark}</span>
        </button>`;
    })
    .join("");

  let revealHtml = "";
  if (state.bridgeAnswered) {
    const tagCls = state.bridgeOutcome === "correct" ? "is-ok" : state.bridgeOutcome === "wrong" ? "is-err" : "is-info";
    const tagTxt = state.bridgeOutcome === "correct" ? "연결 정답!" : state.bridgeOutcome === "wrong" ? "오답 — 개념 간 연결을 확인해 보세요" : "정답 확인";
    const expHtml = linkifyTextToHtml(q.explanation, state.graph, "__bridge__");
    revealHtml = `
      <div class="reveal-box">
        <div class="reveal-top">
          <span class="feedback-tag ${tagCls}">${tagTxt}</span>
          <button type="button" id="bridgeToVaultBtn" class="jump-link-btn">🕸️ 지식맵에서 보기 →</button>
        </div>
        <p class="detail-note">${expHtml}</p>
      </div>
      <div class="nav-action-row">
        <button type="button" id="bridgePrevBtn" class="btn-ghost">← 이전</button>
        <button type="button" id="bridgeNextBtn" class="btn-primary">다음 관계 문제 <kbd class="keycap keycap-on-primary desktop-only">Enter</kbd></button>
      </div>`;
  }

  const badgeLabel = q.mode === "tip-auto" ? "💡 꿀팁 × 개념 자동 연결" : q.mode === "explicit" ? "🔗 명시 지식 브리지" : "✨ 문맥 자동 연결";
  els.bridgeStage.innerHTML = `
    <article class="surface-card quiz-card">
      <div class="quiz-card-meta">
        <span class="type-badge ${q.mode === "tip-auto" ? "is-tip" : "is-study"}">${badgeLabel}</span>
        <span class="unit-badge">${escapeHtml(q.sourceItem.unit)} → ${escapeHtml(q.targetItem.unit)}</span>
      </div>
      <div class="bridge-diagram">
        <span class="bridge-node">${srcIcon} ${escapeHtml(q.sourceItem.term)}</span>
        <span class="bridge-arrow">── ${escapeHtml(q.relation)} ──▶</span>
        <span class="bridge-node${state.bridgeAnswered ? "" : " is-blank"}">${state.bridgeAnswered ? `📘 ${escapeHtml(q.answer)}` : "?"}</span>
      </div>
      <p class="bridge-prompt">${escapeHtml(q.prompt)}</p>
      <div class="choices-grid">${choicesHtml}</div>
      ${revealHtml}
    </article>`;

  els.bridgeStage.querySelectorAll("[data-bridge-idx]").forEach((btn) => {
    btn.addEventListener("click", () => submitBridgeAnswer(q.choices[Number(btn.getAttribute("data-bridge-idx"))]));
  });
  els.bridgeStage.querySelector("#bridgeToVaultBtn")?.addEventListener("click", () => {
    selectItem(q.sourceItem.id, true);
    if (window.innerWidth >= CONFIG.MOBILE_BREAKPOINT && !state.mapOpen) vaultUI.toggleMapPanel(true);
  });
  els.bridgeStage.querySelector("#bridgePrevBtn")?.addEventListener("click", () => stepBridge(-1));
  els.bridgeStage.querySelector("#bridgeNextBtn")?.addEventListener("click", () => stepBridge(1));
}

function submitBridgeAnswer(choice) {
  if (state.bridgeAnswered) return;
  const q = state.bridgeQuestions[state.bridgeIndex];
  if (!q) return;
  state.bridgeAnswered = true;
  state.bridgeSelectedChoice = choice;
  state.bridgeOutcome = isMatch(choice, q.answer) ? "correct" : "wrong";
  renderBridgeView();
}

function stepBridge(delta) {
  const len = state.bridgeQuestions.length;
  if (!len) return;
  state.bridgeIndex = (state.bridgeIndex + delta + len) % len;
  resetBridgeCardState();
  renderBridgeView();
}

/* --- Global Events & Bootstrap --- */
function bindGlobalEvents() {
  els.tabVaultBtn.addEventListener("click", () => setActiveTab("vault"));
  els.tabDrillBtn.addEventListener("click", () => setActiveTab("drill"));
  els.tabBridgeBtn.addEventListener("click", () => setActiveTab("bridge"));
  els.themeLightBtn.addEventListener("click", () => applyTheme("light", true));
  els.themeDarkBtn.addEventListener("click", () => applyTheme("dark", true));

  els.resetDataBtn.addEventListener("click", async () => {
    if (!isResetConfirming) {
      isResetConfirming = true;
      els.resetDataBtn.classList.add("is-confirming");
      els.resetDataBtn.textContent = "초기화 확인?";
      resetConfirmTimer = setTimeout(() => {
        isResetConfirming = false;
        els.resetDataBtn.classList.remove("is-confirming");
        els.resetDataBtn.textContent = "초기화";
      }, 3500);
      return;
    }
    clearTimeout(resetConfirmTimer);
    isResetConfirming = false;
    els.resetDataBtn.classList.remove("is-confirming");
    els.resetDataBtn.textContent = "초기화";
    clearLocalProgressAndCustom();
    await loadAndRender();
    showToast("로컬 진도와 테스트 항목을 초기화했습니다.");
  });

  els.drillSubClozeBtn.addEventListener("click", () => {
    state.drillSubMode = "cloze";
    resetDrillCardState();
    renderDrillView();
  });
  els.drillSubFlashBtn.addEventListener("click", () => {
    state.drillSubMode = "flashcard";
    resetDrillCardState();
    renderDrillView();
  });
  els.shuffleBridgeBtn.addEventListener("click", () => {
    state.bridgeQuestions = shuffle(state.bridgeQuestions);
    state.bridgeIndex = 0;
    resetBridgeCardState();
    renderBridgeView();
    showToast("관계 브리지 문제 순서를 섞었습니다.");
  });

  document.addEventListener("click", (e) => {
    const wikiBtn = e.target.closest(".wiki-link[data-wiki-id]");
    if (wikiBtn) {
      e.stopPropagation();
      vaultUI.openWikiPopover(wikiBtn.getAttribute("data-wiki-id"), wikiBtn);
      return;
    }
    if (!e.target.closest("#wikiPopover")) vaultUI.closePopover();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      vaultUI.closePopover();
      if (els.entryModalScrim.classList.contains("is-open")) {
        vaultUI.closeModal();
        return;
      }
      vaultUI.closeMobileDrawers();
      return;
    }
    if (els.entryModalScrim.classList.contains("is-open")) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === "/") {
      e.preventDefault();
      if (state.activeTab !== "vault") setActiveTab("vault");
      vaultUI.focusSearch();
      return;
    }
    if (e.key === "[" && state.activeTab === "vault") { e.preventDefault(); vaultUI.toggleIndexPanel(); return; }
    if (e.key === "]" && state.activeTab === "vault") { e.preventDefault(); vaultUI.toggleMapPanel(); return; }
    if (e.code === "KeyT" || e.key === "t" || e.key === "T") { toggleTheme(); return; }
    if (e.code === "KeyR" || e.key === "r" || e.key === "R") {
      const current = state.activeTab === "vault"
        ? state.graph?.byId.get(state.selectedId)
        : state.activeTab === "drill"
          ? state.drillDeck[state.drillIndex]
          : state.bridgeQuestions[state.bridgeIndex]?.sourceItem;
      if (current) tts.speak(current);
      return;
    }

    if (state.activeTab === "drill") {
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (state.drillSubMode === "flashcard") {
          state.isFlipped = !state.isFlipped;
          els.drillStage.querySelector("#flipCardEl")?.classList.toggle("is-flipped", state.isFlipped);
        } else if (!state.drillAnswered) {
          revealClozeAnswer();
        } else {
          stepDrill(1);
        }
        return;
      }
      if (e.key === "Enter" && (state.drillSubMode === "flashcard" || state.drillAnswered)) {
        e.preventDefault();
        stepDrill(1);
        return;
      }
      if (state.drillSubMode === "cloze" && !state.drillAnswered && ["1", "2", "3"].includes(e.key)) {
        const choice = state.drillChoices[Number(e.key) - 1];
        if (choice) submitClozeAnswer(choice);
      }
    } else if (state.activeTab === "bridge") {
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (!state.bridgeAnswered && state.bridgeQuestions[state.bridgeIndex]) {
          state.bridgeAnswered = true;
          state.bridgeOutcome = "revealed";
          renderBridgeView();
        } else {
          stepBridge(1);
        }
        return;
      }
      if (e.key === "Enter" && state.bridgeAnswered) { e.preventDefault(); stepBridge(1); return; }
      if (!state.bridgeAnswered && ["1", "2", "3"].includes(e.key)) {
        const q = state.bridgeQuestions[state.bridgeIndex];
        const choice = q?.choices[Number(e.key) - 1];
        if (choice) submitBridgeAnswer(choice);
      }
    }
  });
}

async function loadAndRender() {
  const { items, dataSource, masteryMap } = await fetchItemsWithFallback();
  state.items = items;
  state.dataSource = dataSource;
  state.masteryMap = masteryMap;
  if (dataSource === "fallback") {
    showToast("원격 서버 연결에 실패해 로컬 seed.json으로 자동 전환했습니다.");
  }
  renderSourceBadge();
  rebuildGraph();
  prepareDrillDeck(true);
  renderActiveView();
}

async function init() {
  applyTheme(loadTheme(), false);
  vaultUI.initPanelStates();
  vaultUI.bindVaultEvents();
  bindGlobalEvents();
  vaultUI.applyPanelStates(false);

  try {
    await loadAndRender();
  } catch (err) {
    els.detailCard.innerHTML = '<div class="empty-state">데이터를 불러오지 못했습니다. 로컬 HTTP 서버로 열었는지 확인해 주세요.</div>';
    console.error("[my-study-drill] Init error:", err);
  }
}

init();
