// js/app.js — Entrypoint controller: Vault, 5-Min Drill, Bridge Quiz, Theme, TTS, and Keyboard Shortcuts.
import { CONFIG, parseMastery, shuffle, isMatch, loadTheme, saveTheme, saveCustomItem, clearLocalProgressAndCustom, fetchItemsWithFallback, recordDrillAttempt, generateClozeChoices, createTtsController } from "./api.js";
import { ITEM_KIND, escapeHtml, parseCloze, buildKnowledgeGraph, linkifyTextToHtml, renderStudyExampleHtml, getConnectionCount, generateBridgeQuestions } from "./knowledge-graph.js";
import { createVaultUI, renderPipsHtml } from "./ui-vault.js";

const els = new Proxy({}, { get: (_, id) => document.getElementById(String(id)) });
const state = {
  items: [], graph: null, dataSource: "local", masteryMap: {}, activeTab: "vault",
  indexOpen: true, mapOpen: true, searchQuery: "", typeFilter: "all", unitFilter: "전체", selectedId: "", historyTrail: [],
  drillSubMode: "cloze", drillUnit: "전체", drillDeck: [], drillIndex: 0, drillChoices: [], drillAnswered: false, drillOutcome: null, drillSelectedChoice: null, isFlipped: false,
  bridgeQuestions: [], bridgeIndex: 0, bridgeAnswered: false, bridgeOutcome: null, bridgeSelectedChoice: null,
};
let isResetConfirming = false;
let resetConfirmTimer = null;
let warmupDone = false;

function openWarmupOverlay() {
  els.warmupFrame.src = "./warmup.html?embed=1";
  els.warmupOverlay.classList.remove("is-hidden");
  els.warmupOverlay.setAttribute("aria-hidden", "false");
}

function closeWarmupOverlay(skipped = false) {
  warmupDone = true;
  els.warmupOverlay.classList.add("is-hidden");
  els.warmupOverlay.setAttribute("aria-hidden", "true");
  els.warmupFrame.src = "about:blank";
  if (!skipped) showToast("✨ 워밍업 완료! 오늘의 5분 드릴을 시작합니다.");
}

function showToast(message) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  els.toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add("is-visible"));
  setTimeout(() => { el.classList.remove("is-visible"); setTimeout(() => el.remove(), 220); }, 2300);
}

const tts = createTtsController(showToast);
const vaultUI = createVaultUI({ state, els, tts, callbacks: { showToast, selectItem, jumpToDrillItem, addCustomEntry } });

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
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  applyTheme(next, true);
  showToast(next === "light" ? "☀️ Warm Paper 라이트 모드로 전환했습니다." : "🌙 Deep Obsidian 다크 모드로 전환했습니다.");
}

function renderSourceBadge() {
  const map = { notion: ["Notion", " is-notion"], fallback: ["Fallback", " is-fallback"], local: ["Local", ""] };
  const [label, cls] = map[state.dataSource] || map.local;
  els.sourceBadge.textContent = label;
  els.sourceBadge.className = `source-badge${cls}`;
}

function rebuildGraph() {
  state.graph = buildKnowledgeGraph(state.items);
  state.items = state.graph.items;
  state.historyTrail = state.historyTrail.filter((id) => state.graph.byId.has(id));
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
  for (const [key, btn, view] of [["vault", els.tabVaultBtn, els.vaultView], ["drill", els.tabDrillBtn, els.drillView], ["bridge", els.tabBridgeBtn, els.bridgeView]]) {
    btn.classList.toggle("is-active", key === tab);
    btn.setAttribute("aria-selected", String(key === tab));
    view.classList.toggle("is-hidden", key !== tab);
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
  Object.assign(state, { searchQuery: "", typeFilter: "all", unitFilter: "전체" });
  els.dictSearchInput.value = "";
  els.clearSearchBtn.classList.add("is-hidden");
  selectItem(newItem.id, true);
  const label = state.graph.byId.get(newItem.id)?.kind === ITEM_KIND.TERM ? "📘 학습 용어" : "💡 꿀팁창고";
  showToast(`${label} 등록 완료! (연결 ${getConnectionCount(state.graph, newItem.id)}건)`);
}

/* --- 5-Minute Drill (Cloze + 3D Flashcard) --- */
const getStudyItems = () => state.items.filter((it) => it.kind === ITEM_KIND.TERM);

function prepareDrillDeck(resetIndex = true) {
  const studyItems = getStudyItems();
  state.drillDeck = shuffle(state.drillUnit === "전체" ? studyItems : studyItems.filter((it) => it.unit === state.drillUnit));
  if (resetIndex || state.drillIndex >= state.drillDeck.length) state.drillIndex = 0;
  resetDrillCardState();
}

function resetDrillCardState() {
  Object.assign(state, { drillAnswered: false, drillOutcome: null, drillSelectedChoice: null, isFlipped: false });
  const item = state.drillDeck[state.drillIndex];
  state.drillChoices = item ? generateClozeChoices(item, getStudyItems()) : [];
}

function jumpToDrillItem(itemId) {
  Object.assign(state, { drillSubMode: "cloze", drillUnit: "전체" });
  prepareDrillDeck(false);
  const idx = state.drillDeck.findIndex((d) => d.id === itemId);
  if (idx >= 0) { state.drillIndex = idx; resetDrillCardState(); }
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
  els.drillUnitBar.innerHTML = "";
  for (const u of ["전체", ...new Set(studyItems.map((it) => it.unit))]) {
    const cnt = u === "전체" ? studyItems.length : studyItems.filter((it) => it.unit === u).length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `filter-chip${state.drillUnit === u ? " is-active" : ""}`;
    btn.innerHTML = `<span>${escapeHtml(u)}</span><span class="chip-num">${cnt}</span>`;
    btn.addEventListener("click", () => { state.drillUnit = u; prepareDrillDeck(true); renderDrillView(); });
    els.drillUnitBar.appendChild(btn);
  }

  const deck = state.drillDeck;
  const pos = deck.length ? Math.min(state.drillIndex + 1, deck.length) : 0;
  const earned = deck.reduce((acc, it) => acc + parseMastery(it.mastery).count, 0);
  const pct = deck.length ? Math.round((earned / (deck.length * CONFIG.MAX_MASTERY)) * 100) : 0;
  els.drillMetaLeft.textContent = tipCount > 0 ? `학습 용어 ${deck.length}개 (숙련도 ${pct}%) · 💡 꿀팁창고 ${tipCount}개 자동 제외` : `학습 용어 ${deck.length}개 · 전체 숙련도 ${pct}%`;
  els.drillMetaRight.textContent = `${pos} / ${deck.length}`;
  els.drillProgressFill.style.width = `${Math.max(pct, earned > 0 ? 4 : 0)}%`;
  if (isCloze) renderClozeCard(); else renderFlashcard();
}

function renderChoiceButtons(choices, answer, selected, answered, attrName) {
  return choices.map((choice, idx) => {
    const isRight = isMatch(choice, answer);
    const cls = !answered ? "choice-btn" : `choice-btn ${isRight ? "is-correct" : selected === choice ? "is-wrong" : "is-dimmed"}`;
    const mark = !answered ? "" : isRight ? "✓" : selected === choice ? "✕" : "";
    return `<button type="button" class="${cls}" ${attrName}="${idx}" ${answered ? "disabled" : ""}><span class="choice-left"><span class="choice-num">${idx + 1}</span><span class="choice-label">${escapeHtml(choice)}</span></span><span style="font-weight:700;">${mark}</span></button>`;
  }).join("");
}

function renderClozeCard() {
  const item = state.drillDeck[state.drillIndex];
  if (!item) { els.drillStage.innerHTML = '<div class="surface-card quiz-card"><div class="empty-state">출제할 학습 용어가 없습니다.</div></div>'; return; }
  const { count, date } = parseMastery(item.mastery);
  const { before, target, after } = parseCloze(item.example, item.term);
  const speechPlan = tts.resolveSpeechPlan(item);
  const pillCls = `blank-pill${state.drillAnswered ? (state.drillOutcome === "correct" ? " is-correct" : state.drillOutcome === "wrong" ? " is-wrong" : "") : ""}`;
  let revealHtml = "";
  if (state.drillAnswered) {
    const [tagCls, tagTxt] = state.drillOutcome === "correct" ? ["is-ok", "정답 · 숙련도 +1"] : state.drillOutcome === "wrong" ? ["is-err", "오답 · 숙련도 유지"] : ["is-info", "정답 확인 · 숙련도 유지"];
    revealHtml = `<div class="reveal-box"><div class="reveal-top"><span class="feedback-tag ${tagCls}">${tagTxt}</span><button type="button" id="drillToVaultBtn" class="jump-link-btn">📚 지식 사전에서 보기 →</button></div><p class="detail-note">${linkifyTextToHtml(item.note, state.graph, item.id)}</p></div><div class="nav-action-row"><button type="button" id="drillPrevBtn" class="btn-ghost">← 이전</button><button type="button" id="drillNextBtn" class="btn-primary">다음 문제 <kbd class="keycap keycap-on-primary desktop-only">Enter</kbd></button></div>`;
  }

  els.drillStage.innerHTML = `<article class="surface-card quiz-card"><div class="quiz-card-meta"><span class="unit-badge">${escapeHtml(item.unit)}</span><div style="display:flex;align-items:center;gap:8px;">${renderPipsHtml(count)}<span class="mono" style="font-size:11.5px;font-weight:600;">${count}/${CONFIG.MAX_MASTERY}</span>${date ? `<span class="mono" style="font-size:11px;color:var(--ink-muted);">· ${escapeHtml(date)}</span>` : ""}</div></div><div class="cloze-sentence">${escapeHtml(before)}<span class="${pillCls}">${escapeHtml(state.drillAnswered ? target : "?")}</span>${escapeHtml(after)}</div><div class="meaning-hint-box"><span style="font-size:11px;font-weight:700;color:var(--ink-muted);flex-shrink:0;">핵심 뜻</span><span>${escapeHtml(item.meaning)}</span></div><div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;"><div style="display:flex;align-items:center;gap:8px;"><div class="audio-pill"><button type="button" id="drillTtsBtn" class="audio-play-btn">🔊 듣기 <kbd class="keycap desktop-only">R</kbd></button><span class="audio-sep"></span><button type="button" id="drillSpeedBtn" class="speed-btn">${tts.getRateLabel()}</button></div><span style="font-size:11px;color:var(--ink-muted);">${escapeHtml(speechPlan.label)}</span></div>${!state.drillAnswered ? '<button type="button" id="drillRevealBtn" class="btn-pill" style="height:31px;">정답 보기 (Space)</button>' : ""}</div><div class="choices-grid">${renderChoiceButtons(state.drillChoices, target, state.drillSelectedChoice, state.drillAnswered, "data-choice-idx")}</div>${revealHtml}</article>`;

  els.drillStage.querySelectorAll("[data-choice-idx]").forEach((btn) => btn.addEventListener("click", () => submitClozeAnswer(state.drillChoices[Number(btn.getAttribute("data-choice-idx"))])));
  els.drillStage.querySelector("#drillTtsBtn")?.addEventListener("click", () => tts.speak(item));
  els.drillStage.querySelector("#drillSpeedBtn")?.addEventListener("click", (e) => { tts.toggleRate(); e.currentTarget.textContent = tts.getRateLabel(); });
  els.drillStage.querySelector("#drillRevealBtn")?.addEventListener("click", revealClozeAnswer);
  els.drillStage.querySelector("#drillToVaultBtn")?.addEventListener("click", () => selectItem(item.id, true));
  els.drillStage.querySelector("#drillPrevBtn")?.addEventListener("click", () => stepDrill(-1));
  els.drillStage.querySelector("#drillNextBtn")?.addEventListener("click", () => stepDrill(1));
}

async function submitClozeAnswer(choice) {
  const item = state.drillDeck[state.drillIndex];
  if (state.drillAnswered || choice === undefined || !item) return;
  const isCorrect = isMatch(choice, parseCloze(item.example, item.term).target);
  Object.assign(state, { drillAnswered: true, drillSelectedChoice: choice, drillOutcome: isCorrect ? "correct" : "wrong" });
  const result = await recordDrillAttempt(item, isCorrect, state.dataSource, state.masteryMap);
  if (result.syncFailed) showToast("원격 노션 저장에 실패해 로컬(LocalStorage)에 우선 저장했습니다.");
  renderDrillView();
}

function revealClozeAnswer() {
  if (state.drillAnswered || !state.drillDeck[state.drillIndex]) return;
  Object.assign(state, { drillAnswered: true, drillOutcome: "revealed" });
  renderDrillView();
}

function renderFlashcard() {
  const item = state.drillDeck[state.drillIndex];
  if (!item) { els.drillStage.innerHTML = '<div class="surface-card quiz-card"><div class="empty-state">표시할 플래시카드가 없습니다.</div></div>'; return; }
  const { count } = parseMastery(item.mastery);
  els.drillStage.innerHTML = `<div style="display:flex;flex-direction:column;gap:14px;"><div class="flip-scene"><div id="flipCardEl" class="flip-card${state.isFlipped ? " is-flipped" : ""}"><div class="surface-card flip-face"><div class="quiz-card-meta"><span class="unit-badge">${escapeHtml(item.unit)}</span><span class="mastery-badge">숙련도 ${count}/${CONFIG.MAX_MASTERY}</span></div><div class="flash-front-center"><h2 class="flash-term">${escapeHtml(item.term)}</h2><p class="flash-example">${renderStudyExampleHtml(item.example, state.graph, item.id)}</p><div class="audio-pill"><button type="button" id="flashTtsBtn" class="audio-play-btn">🔊 듣기</button><span class="audio-sep"></span><button type="button" id="flashSpeedBtn" class="speed-btn">${tts.getRateLabel()}</button></div></div><div class="flash-cue">카드 클릭 또는 Space로 뒷면 확인</div></div><div class="surface-card flip-face flip-back"><div class="quiz-card-meta"><strong style="font-size:18px;">${escapeHtml(item.term)}</strong><button type="button" id="flashToVaultBtn" class="jump-link-btn">📚 지식 사전 →</button></div><div style="margin:auto 0;display:flex;flex-direction:column;gap:14px;padding:12px 0;"><div><p class="section-eyebrow">핵심 뜻</p><p class="detail-meaning">${escapeHtml(item.meaning)}</p></div><div><p class="section-eyebrow">뉘앙스 · 메모</p><p class="detail-note">${linkifyTextToHtml(item.note, state.graph, item.id)}</p></div></div><div class="flash-cue">플래시카드 복습은 숙련도 카운트를 변경하지 않습니다</div></div></div></div><div class="nav-action-row"><button type="button" id="flashPrevBtn" class="btn-ghost">← 이전</button><button type="button" id="flashFlipBtn" class="btn-ghost">카드 뒤집기 (Space)</button><button type="button" id="flashNextBtn" class="btn-primary">다음 →</button></div></div>`;

  const flipEl = els.drillStage.querySelector("#flipCardEl");
  const toggleFlip = () => { state.isFlipped = !state.isFlipped; flipEl?.classList.toggle("is-flipped", state.isFlipped); };
  flipEl?.addEventListener("click", (e) => { if (!e.target.closest("button")) toggleFlip(); });
  els.drillStage.querySelector("#flashTtsBtn")?.addEventListener("click", (e) => { e.stopPropagation(); tts.speak(item); });
  els.drillStage.querySelector("#flashSpeedBtn")?.addEventListener("click", (e) => { e.stopPropagation(); tts.toggleRate(); e.currentTarget.textContent = tts.getRateLabel(); });
  els.drillStage.querySelector("#flashToVaultBtn")?.addEventListener("click", (e) => { e.stopPropagation(); selectItem(item.id, true); });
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
function resetBridgeCardState() { state.bridgeAnswered = false; state.bridgeOutcome = null; state.bridgeSelectedChoice = null; }

function renderBridgeView() {
  const total = state.bridgeQuestions.length;
  const pos = total ? state.bridgeIndex + 1 : 0;
  els.bridgeMetaLeft.textContent = `명시 연결 + 0-스키마 자동 연결 기반 관계 문제 ${total}개`;
  els.bridgeMetaRight.textContent = `${pos} / ${total}`;
  els.bridgeProgressFill.style.width = total ? `${Math.round((pos / total) * 100)}%` : "0%";

  const q = state.bridgeQuestions[state.bridgeIndex];
  if (!q) {
    els.bridgeStage.innerHTML = `<div class="surface-card quiz-card"><div class="empty-state"><p>아직 항목 간 연결 데이터가 없어 관계 브리지 문제를 만들 수 없습니다.<br>예시 꿀팁을 추가하거나 노션 메모에 다른 용어를 언급하면 자동으로 연결됩니다.</p><button type="button" id="bridgeSeedTipBtn" class="btn-primary">✨ 예시 꿀팁 추가해 브리지 체험하기</button></div></div>`;
    els.bridgeStage.querySelector("#bridgeSeedTipBtn")?.addEventListener("click", () => vaultUI.openModal(true));
    return;
  }

  let revealHtml = "";
  if (state.bridgeAnswered) {
    const tagCls = state.bridgeOutcome === "correct" ? "is-ok" : state.bridgeOutcome === "wrong" ? "is-err" : "is-info";
    const tagTxt = state.bridgeOutcome === "correct" ? "연결 정답!" : state.bridgeOutcome === "wrong" ? "오답 — 개념 간 연결을 확인해 보세요" : "정답 확인";
    revealHtml = `<div class="reveal-box"><div class="reveal-top"><span class="feedback-tag ${tagCls}">${tagTxt}</span><button type="button" id="bridgeToVaultBtn" class="jump-link-btn">🕸️ 지식맵에서 보기 →</button></div><p class="detail-note">${linkifyTextToHtml(q.explanation, state.graph, "__bridge__")}</p></div><div class="nav-action-row"><button type="button" id="bridgePrevBtn" class="btn-ghost">← 이전</button><button type="button" id="bridgeNextBtn" class="btn-primary">다음 관계 문제 <kbd class="keycap keycap-on-primary desktop-only">Enter</kbd></button></div>`;
  }

  const badgeLabel = q.mode === "tip-auto" ? "💡 꿀팁 × 개념 자동 연결" : q.mode === "explicit" ? "🔗 명시 지식 브리지" : "✨ 문맥 자동 연결";
  els.bridgeStage.innerHTML = `<article class="surface-card quiz-card"><div class="quiz-card-meta"><span class="type-badge ${q.mode === "tip-auto" ? "is-tip" : "is-study"}">${badgeLabel}</span><span class="unit-badge">${escapeHtml(q.sourceItem.unit)} → ${escapeHtml(q.targetItem.unit)}</span></div><div class="bridge-diagram"><span class="bridge-node">${q.sourceItem.kind === ITEM_KIND.TIP ? "💡" : "📘"} ${escapeHtml(q.sourceItem.term)}</span><span class="bridge-arrow">── ${escapeHtml(q.relation)} ──▶</span><span class="bridge-node${state.bridgeAnswered ? "" : " is-blank"}">${state.bridgeAnswered ? `📘 ${escapeHtml(q.answer)}` : "?"}</span></div><p class="bridge-prompt">${escapeHtml(q.prompt)}</p><div class="choices-grid">${renderChoiceButtons(q.choices, q.answer, state.bridgeSelectedChoice, state.bridgeAnswered, "data-bridge-idx")}</div>${revealHtml}</article>`;

  els.bridgeStage.querySelectorAll("[data-bridge-idx]").forEach((btn) => btn.addEventListener("click", () => submitBridgeAnswer(q.choices[Number(btn.getAttribute("data-bridge-idx"))])));
  els.bridgeStage.querySelector("#bridgeToVaultBtn")?.addEventListener("click", () => {
    selectItem(q.sourceItem.id, true);
    if (window.innerWidth >= CONFIG.MOBILE_BREAKPOINT && !state.mapOpen) vaultUI.toggleMapPanel(true);
  });
  els.bridgeStage.querySelector("#bridgePrevBtn")?.addEventListener("click", () => stepBridge(-1));
  els.bridgeStage.querySelector("#bridgeNextBtn")?.addEventListener("click", () => stepBridge(1));
}

function submitBridgeAnswer(choice) {
  const q = state.bridgeQuestions[state.bridgeIndex];
  if (state.bridgeAnswered || choice === undefined || !q) return;
  Object.assign(state, { bridgeAnswered: true, bridgeSelectedChoice: choice, bridgeOutcome: isMatch(choice, q.answer) ? "correct" : "wrong" });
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
  els.tabDrillBtn.addEventListener("click", () => {
    setActiveTab("drill");
    if (!warmupDone) openWarmupOverlay();
  });
  els.tabBridgeBtn.addEventListener("click", () => setActiveTab("bridge"));
  els.replayWarmupBtn.addEventListener("click", openWarmupOverlay);
  window.addEventListener("message", (e) => {
    if (e.origin === window.location.origin && e.data?.type === "slime-warmup-done") {
      closeWarmupOverlay(Boolean(e.data.skipped));
    }
  });
  els.themeLightBtn.addEventListener("click", () => applyTheme("light", true));
  els.themeDarkBtn.addEventListener("click", () => applyTheme("dark", true));

  els.resetDataBtn.addEventListener("click", async () => {
    if (!isResetConfirming) {
      isResetConfirming = true;
      els.resetDataBtn.classList.add("is-confirming");
      els.resetDataBtn.textContent = "초기화 확인?";
      resetConfirmTimer = setTimeout(() => { isResetConfirming = false; els.resetDataBtn.classList.remove("is-confirming"); els.resetDataBtn.textContent = "초기화"; }, 3500);
      return;
    }
    clearTimeout(resetConfirmTimer);
    isResetConfirming = false;
    els.resetDataBtn.classList.remove("is-confirming");
    els.resetDataBtn.textContent = "초기화";
    clearLocalProgressAndCustom();
    await loadAndRender();
    showToast(state.dataSource === "notion" ? "테스트 항목을 비우고 노션 원본 데이터로 새로고침했습니다." : "로컬 진도와 테스트 항목을 초기화했습니다.");
  });

  els.drillSubClozeBtn.addEventListener("click", () => { state.drillSubMode = "cloze"; resetDrillCardState(); renderDrillView(); });
  els.drillSubFlashBtn.addEventListener("click", () => { state.drillSubMode = "flashcard"; resetDrillCardState(); renderDrillView(); });
  els.shuffleBridgeBtn.addEventListener("click", () => {
    state.bridgeQuestions = shuffle(state.bridgeQuestions);
    state.bridgeIndex = 0;
    resetBridgeCardState();
    renderBridgeView();
    showToast("관계 브리지 문제 순서를 섞었습니다.");
  });

  document.addEventListener("click", (e) => {
    const wikiBtn = e.target.closest(".wiki-link[data-wiki-id]");
    if (wikiBtn) { e.stopPropagation(); vaultUI.openWikiPopover(wikiBtn.getAttribute("data-wiki-id"), wikiBtn); }
    else if (!e.target.closest("#wikiPopover")) vaultUI.closePopover();
  });

  document.addEventListener("keydown", (e) => {
    if (!els.warmupOverlay.classList.contains("is-hidden")) {
      if (e.key === "Escape") closeWarmupOverlay(true);
      return;
    }
    if (e.key === "Escape") {
      vaultUI.closePopover();
      if (els.entryModalScrim.classList.contains("is-open")) vaultUI.closeModal();
      else vaultUI.closeMobileDrawers();
      return;
    }
    if (els.entryModalScrim.classList.contains("is-open")) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); if (state.activeTab !== "vault") setActiveTab("vault"); vaultUI.focusSearch(); return; }
    if (e.key === "[" && state.activeTab === "vault") { e.preventDefault(); vaultUI.toggleIndexPanel(); return; }
    if (e.key === "]" && state.activeTab === "vault") { e.preventDefault(); vaultUI.toggleMapPanel(); return; }
    if (e.code === "KeyT" || e.key === "t" || e.key === "T") { toggleTheme(); return; }
    if (e.code === "KeyR" || e.key === "r" || e.key === "R") {
      const cur = state.activeTab === "vault" ? state.graph?.byId.get(state.selectedId) : state.activeTab === "drill" ? state.drillDeck[state.drillIndex] : state.bridgeQuestions[state.bridgeIndex]?.sourceItem;
      if (cur) tts.speak(cur);
      return;
    }

    const digitIdx = ["1", "2", "3"].indexOf(e.key);
    if (state.activeTab === "drill") {
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (state.drillSubMode === "flashcard") { state.isFlipped = !state.isFlipped; els.drillStage.querySelector("#flipCardEl")?.classList.toggle("is-flipped", state.isFlipped); }
        else if (!state.drillAnswered) revealClozeAnswer();
        else stepDrill(1);
      } else if (e.key === "Enter" && (state.drillSubMode === "flashcard" || state.drillAnswered)) { e.preventDefault(); stepDrill(1); }
      else if (state.drillSubMode === "cloze" && !state.drillAnswered && digitIdx >= 0) { e.preventDefault(); submitClozeAnswer(state.drillChoices[digitIdx]); }
    } else if (state.activeTab === "bridge") {
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (!state.bridgeAnswered && state.bridgeQuestions[state.bridgeIndex]) { state.bridgeAnswered = true; state.bridgeOutcome = "revealed"; renderBridgeView(); }
        else stepBridge(1);
      } else if (e.key === "Enter" && state.bridgeAnswered) { e.preventDefault(); stepBridge(1); }
      else if (!state.bridgeAnswered && digitIdx >= 0) { e.preventDefault(); submitBridgeAnswer(state.bridgeQuestions[state.bridgeIndex]?.choices[digitIdx]); }
    }
  });
}

async function loadAndRender() {
  Object.assign(state, await fetchItemsWithFallback());
  if (state.dataSource === "fallback") showToast("원격 서버 연결에 실패해 로컬 seed.json으로 자동 전환했습니다.");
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
  try { await loadAndRender(); } catch (err) {
    els.detailCard.innerHTML = '<div class="empty-state">데이터를 불러오지 못했습니다. 로컬 HTTP 서버로 열었는지 확인해 주세요.</div>';
    console.error("[my-study-drill] Init error:", err);
  }
}

init();
