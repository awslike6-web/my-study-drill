// js/ui-vault.js — Collapsible 3-column Vault (Index, Reading Card, 1-Hop SVG Map), Wiki Popover, and Test Modal.
import { CONFIG, parseMastery, loadPanelState, savePanelState, toCsvRow } from "./api.js";
import {
  ITEM_KIND, escapeHtml, classifyItem, getEgoGraph,
  getConnectionCount, linkifyTextToHtml, renderStudyExampleHtml, analyzeDraft,
} from "./knowledge-graph.js";
import { parseUnitHierarchy, extractHierarchy, filterByHierarchy } from "./quest.js";

const SLOT_PRESETS = {
  1: [[210, 56]],
  2: [[210, 54], [210, 386]],
  3: [[210, 50], [84, 344], [336, 344]],
  4: [[86, 76], [334, 76], [86, 364], [334, 364]],
  5: [[210, 44], [80, 146], [340, 146], [90, 356], [330, 356]],
  6: [[210, 42], [80, 126], [340, 126], [80, 314], [340, 314], [210, 398]],
  7: [[210, 38], [80, 108], [340, 108], [78, 168], [342, 278], [84, 346], [336, 346]],
  8: [[210, 36], [80, 100], [340, 100], [76, 162], [344, 162], [76, 282], [344, 282], [210, 402]],
};

const trunc = (s, n) => (String(s || "").length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ""));

export async function copyTextSafe(text) {
  const str = String(text ?? "");
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(str); return true; } catch { /* fallback */ }
  }
  const ta = document.createElement("textarea");
  ta.value = str;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

export function renderPipsHtml(count) {
  let html = '<span class="mastery-pips">';
  for (let i = 1; i <= CONFIG.MAX_MASTERY; i += 1) html += `<span class="pip${i <= count ? " is-filled" : ""}"></span>`;
  return `${html}</span>`;
}

export function createVaultUI({ state, els, tts, callbacks }) {
  let lastWasMobile = window.innerWidth < CONFIG.MOBILE_BREAKPOINT;
  const isMobile = () => window.innerWidth < CONFIG.MOBILE_BREAKPOINT;

  function initPanelStates() {
    if (isMobile()) { state.indexOpen = false; state.mapOpen = false; return; }
    const saved = loadPanelState();
    state.indexOpen = saved.indexOpen;
    state.mapOpen = saved.mapOpen;
  }

  function applyPanelStates(persist = true) {
    const mobile = isMobile();
    els.leftIndexCol.classList.toggle("is-collapsed", !state.indexOpen);
    els.rightMapCol.classList.toggle("is-collapsed", !state.mapOpen);
    els.vaultLayout.classList.toggle("both-collapsed", !state.indexOpen && !state.mapOpen);
    els.toggleIndexBtn.classList.toggle("is-active", state.indexOpen);
    els.toggleIndexBtn.setAttribute("aria-pressed", String(state.indexOpen));
    els.toggleMapBtn.classList.toggle("is-active", state.mapOpen);
    els.toggleMapBtn.setAttribute("aria-pressed", String(state.mapOpen));
    els.focusModeIndicator.classList.toggle("is-hidden", state.indexOpen || state.mapOpen || mobile);
    els.mobilePanelScrim.classList.toggle("is-visible", mobile && (state.indexOpen || state.mapOpen));
    if (persist && !mobile) savePanelState({ indexOpen: state.indexOpen, mapOpen: state.mapOpen });
  }

  function toggleIndexPanel(force) {
    state.indexOpen = typeof force === "boolean" ? force : !state.indexOpen;
    if (isMobile() && state.indexOpen) state.mapOpen = false;
    applyPanelStates(true);
  }

  function toggleMapPanel(force) {
    state.mapOpen = typeof force === "boolean" ? force : !state.mapOpen;
    if (isMobile() && state.mapOpen) state.indexOpen = false;
    applyPanelStates(true);
  }

  function closeMobileDrawers() {
    if (isMobile() && (state.indexOpen || state.mapOpen)) {
      state.indexOpen = false;
      state.mapOpen = false;
      applyPanelStates(false);
    }
  }

  function focusSearch() {
    if (!state.indexOpen) toggleIndexPanel(true);
    setTimeout(() => els.dictSearchInput.focus(), 40);
  }

  function renderBreadcrumbs() {
    const valid = state.historyTrail.map((id) => state.graph?.byId.get(id)).filter(Boolean);
    els.breadcrumbBar.innerHTML = '<span style="margin-right:3px;">경로:</span>';
    valid.forEach((it, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.textContent = "→";
        sep.style.opacity = "0.45";
        els.breadcrumbBar.appendChild(sep);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `crumb-btn${it.id === state.selectedId ? " is-current" : ""}`;
      btn.textContent = it.term;
      btn.addEventListener("click", () => callbacks.selectItem(it.id));
      els.breadcrumbBar.appendChild(btn);
    });
  }

  function renderFilters() {
    const total = state.items.length;
    const studyCount = state.items.filter((it) => classifyItem(it) === ITEM_KIND.TERM).length;
    const typeDefs = [
      { key: "all", label: "전체", count: total },
      { key: ITEM_KIND.TERM, label: "📘 학습 용어", count: studyCount },
      { key: ITEM_KIND.TIP, label: "💡 꿀팁창고", count: total - studyCount },
    ];
    els.typeFilterRow.innerHTML = "";
    for (const t of typeDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-chip${state.typeFilter === t.key ? " is-active" : ""}`;
      btn.innerHTML = `<span>${t.label}</span><span class="chip-num">${t.count}</span>`;
      btn.addEventListener("click", () => { state.typeFilter = t.key; renderVault(); });
      els.typeFilterRow.appendChild(btn);
    }

    const { subjects, chaptersBySubject } = extractHierarchy(state.items);
    if (state.subjectFilter !== "전체" && !chaptersBySubject.has(state.subjectFilter)) {
      state.subjectFilter = "전체";
      state.unitFilter = "전체";
    }
    els.subjectFilterRow.innerHTML = "";
    for (const s of ["전체", ...subjects]) {
      const cnt = s === "전체" ? total : filterByHierarchy(state.items, s, "전체").length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-chip${state.subjectFilter === s ? " is-active" : ""}`;
      btn.innerHTML = `<span>${escapeHtml(s)}</span><span class="chip-num">${cnt}</span>`;
      btn.addEventListener("click", () => { state.subjectFilter = s; state.unitFilter = "전체"; renderVault(); });
      els.subjectFilterRow.appendChild(btn);
    }

    const chapters = state.subjectFilter === "전체" ? [] : (chaptersBySubject.get(state.subjectFilter) || []);
    els.unitFilterRow.classList.toggle("is-hidden", chapters.length === 0);
    els.unitFilterRow.innerHTML = "";
    if (chapters.length > 0) {
      if (state.unitFilter !== "전체" && !chapters.includes(state.unitFilter)) state.unitFilter = "전체";
      const subjItems = filterByHierarchy(state.items, state.subjectFilter, "전체");
      for (const ch of ["전체", ...chapters]) {
        const cnt = ch === "전체" ? subjItems.length : subjItems.filter((it) => parseUnitHierarchy(it.unit).chapter === ch).length;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `filter-chip${state.unitFilter === ch ? " is-active" : ""}`;
        btn.innerHTML = `<span>${escapeHtml(ch)}</span><span class="chip-num">${cnt}</span>`;
        btn.addEventListener("click", () => { state.unitFilter = ch; renderVault(); });
        els.unitFilterRow.appendChild(btn);
      }
    }
  }

  function renderIndexList() {
    const q = state.searchQuery.trim().toLowerCase();
    const scoped = filterByHierarchy(state.items, state.subjectFilter, state.unitFilter);
    const filtered = scoped.filter((it) => {
      const kind = classifyItem(it);
      if (state.typeFilter !== "all" && kind !== state.typeFilter) return false;
      return !q || `${it.term} ${it.unit} ${it.meaning} ${it.example} ${it.note} ${it.source || ""}`.toLowerCase().includes(q);
    });

    els.indexCountPill.textContent = String(filtered.length);
    els.indexList.innerHTML = "";
    if (!filtered.length) {
      els.indexList.innerHTML = '<div class="empty-state">검색 조건에 맞는 항목이 없습니다.</div>';
      return;
    }

    for (const item of filtered) {
      const isTip = classifyItem(item) === ITEM_KIND.TIP;
      const connCount = getConnectionCount(state.graph, item.id);
      const { count } = parseMastery(item.mastery);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `index-item${item.id === state.selectedId ? " is-selected" : ""}${isTip ? " is-tip" : ""}`;
      btn.innerHTML = `<div class="index-item-top"><span class="index-term-wrap"><span aria-hidden="true">${isTip ? "💡" : "📘"}</span><span class="index-term">${escapeHtml(item.term)}</span></span><span class="index-badges"><span class="mini-badge${isTip ? " is-tip" : ""}">${isTip ? "팁" : `${count}/${CONFIG.MAX_MASTERY}`}</span><span class="mini-links" title="연결 수">🔗${connCount}</span></span></div><div class="index-sub"><span>${escapeHtml(item.unit)}</span><span class="index-sub-meaning">${escapeHtml(item.meaning)}</span></div>`;
      btn.addEventListener("click", () => callbacks.selectItem(item.id));
      els.indexList.appendChild(btn);
    }
  }

  function renderDetailCard() {
    const entry = state.graph?.nodeIndex.get(state.selectedId);
    if (!entry) { els.detailCard.innerHTML = '<div class="empty-state">표시할 항목이 없습니다.</div>'; return; }
    const item = entry.item;
    const isTip = entry.kind === ITEM_KIND.TIP;
    const { count, date } = parseMastery(item.mastery);
    const meaningHtml = linkifyTextToHtml(item.meaning, state.graph, item.id);
    const noteHtml = linkifyTextToHtml(item.note, state.graph, item.id);

    const exampleBlock = isTip
      ? `<div><p class="section-eyebrow">실전 스니펫 · 명령어 (원클릭 복사)</p><div class="snippet-box"><div class="snippet-bar"><span>꿀팁 코드 · ${escapeHtml(item.unit)}</span><button type="button" id="copySnippetBtn" class="snippet-copy-btn">📋 복사</button></div><pre class="snippet-code">${escapeHtml(item.example || "(스니펫 없음)")}</pre></div></div>`
      : `<div><p class="section-eyebrow">문맥 예문 (빈칸 드릴 출제)</p><div class="example-box">${renderStudyExampleHtml(item.example, state.graph, item.id)}</div></div>`;

    const connSection = (label, list, relCls) => {
      if (!list.length) return "";
      const pills = list.map((e) => {
        const target = state.graph.byId.get(e.targetId);
        if (!target) return "";
        return `<button type="button" class="conn-pill${relCls === "is-back" ? " is-back" : ""}" data-jump-id="${escapeHtml(target.id)}"><span>${target.kind === ITEM_KIND.TIP ? "💡" : "📘"} ${escapeHtml(target.term)}</span><span class="conn-rel ${relCls}">${escapeHtml(e.label)}</span></button>`;
      }).join("");
      return `<div class="conn-row"><span class="conn-label">${label}</span><div class="conn-pills">${pills}</div></div>`;
    };

    const connRows = connSection("직접 연결", entry.explicitOut, "") + connSection("자동 감지된 용어", entry.autoOut, "is-auto") + connSection("이 항목을 언급한 곳", entry.backlinks, "is-back");

    els.detailCard.innerHTML = `<div class="detail-header"><div class="detail-title-col"><div class="detail-badges"><span class="type-badge ${isTip ? "is-tip" : "is-study"}">${isTip ? "💡 꿀팁창고" : "📘 학습 용어"}</span><span class="unit-badge">${escapeHtml(item.unit)}</span>${item.source ? `<span class="unit-badge">${escapeHtml(item.source)}</span>` : ""}</div><h2 class="detail-term">${escapeHtml(item.term)}</h2>${!isTip ? `<div class="mastery-bar-row"><span>숙련도</span>${renderPipsHtml(count)}<span class="mastery-badge">${count}/${CONFIG.MAX_MASTERY}${date ? ` · ${escapeHtml(date)}` : ""}</span></div>` : `<div class="mastery-bar-row"><span>빈칸 드릴 자동 제외 · 관계 브리지 자동 연동</span></div>`}</div><div class="detail-tools"><div class="audio-pill"><button type="button" id="cardTtsBtn" class="audio-play-btn" title="발음 듣기 (R)">🔊 듣기</button><span class="audio-sep"></span><button type="button" id="cardSpeedBtn" class="speed-btn" title="속도 전환">${tts.getRateLabel()}</button></div>${!isTip ? '<button type="button" id="cardDrillBtn" class="btn-pill" style="height:33px;">⚡ 바로 드릴</button>' : ""}</div></div><div><p class="section-eyebrow">핵심 뜻 · 요약</p><p class="detail-meaning">${meaningHtml}</p></div>${exampleBlock}${item.note ? `<div><p class="section-eyebrow">뉘앙스 · 실전 메모 (밑줄 클릭 시 미리보기)</p><p class="detail-note">${noteHtml}</p></div>` : ""}<div class="connections-box">${connRows || '<span style="font-size:12.5px;color:var(--ink-muted);">연결된 항목이 아직 없습니다. `+ 새 항목 테스트`에서 기존 용어를 언급해 보세요.</span>'}</div>`;

    els.detailCard.querySelector("#cardTtsBtn")?.addEventListener("click", () => tts.speak(item));
    els.detailCard.querySelector("#cardSpeedBtn")?.addEventListener("click", (e) => {
      tts.toggleRate();
      e.currentTarget.textContent = tts.getRateLabel();
      callbacks.showToast(`음성 속도: ${tts.getRateLabel()}`);
    });
    els.detailCard.querySelector("#cardDrillBtn")?.addEventListener("click", () => callbacks.jumpToDrillItem(item.id));
    els.detailCard.querySelector("#copySnippetBtn")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (await copyTextSafe(item.example || "")) {
        btn.textContent = "복사됨 ✓";
        btn.classList.add("is-copied");
        callbacks.showToast("스니펫을 클립보드에 복사했습니다.");
        setTimeout(() => { btn.textContent = "📋 복사"; btn.classList.remove("is-copied"); }, 1800);
      } else {
        callbacks.showToast("복사에 실패했습니다. 텍스트를 직접 선택해 복사해 주세요.");
      }
    });
    els.detailCard.querySelectorAll("[data-jump-id]").forEach((el) => {
      el.addEventListener("click", () => callbacks.selectItem(el.getAttribute("data-jump-id")));
    });
  }

  function renderEgoMap() {
    const { center, satellites, totalCount, overflow } = getEgoGraph(state.graph, state.selectedId, 8);
    if (!center) { els.mapConnPill.textContent = "0건"; els.egoMapSvg.innerHTML = ""; return; }
    els.mapConnPill.textContent = `${totalCount}건`;
    const centerIsTip = center.kind === ITEM_KIND.TIP;
    const { count: masteryCount } = parseMastery(center.mastery);
    const [cx, cy, centerW, centerH, nodeW, nodeH] = [210, 220, 148, 52, 128, 30];
    const coords = SLOT_PRESETS[satellites.length] || [];
    let edgesSvg = "";
    let nodesSvg = "";

    satellites.forEach((n, idx) => {
      const [nx, ny] = coords[idx];
      const ctrlX = (cx + nx) * 0.5 + (nx < cx ? -10 : nx > cx ? 10 : 0);
      const ctrlY = (cy + ny) * 0.5 + (ny < cy ? -8 : 8);
      const strokeCol = n.kind === "explicit" ? "var(--map-edge-explicit)" : n.kind === "backlink" ? "var(--map-edge-back)" : "var(--map-edge-auto)";
      const dash = n.kind === "explicit" ? "" : 'stroke-dasharray="4 4"';
      edgesSvg += `<path d="M ${cx} ${cy} Q ${ctrlX} ${ctrlY} ${nx} ${ny}" fill="none" stroke="${strokeCol}" stroke-width="${n.kind === "explicit" ? "2" : "1.4"}" ${dash} stroke-linecap="round" />`;

      const labelShort = trunc(n.label, 5);
      const pillW = Math.max(34, labelShort.length * 8.5 + 12);
      const pillTextCol = n.kind === "explicit" ? "var(--accent-indigo)" : n.kind === "backlink" ? "var(--accent-tip)" : "var(--ink-secondary)";
      edgesSvg += `<g transform="translate(${(cx + (nx - cx) * 0.54).toFixed(1)}, ${(cy + (ny - cy) * 0.54).toFixed(1)})"><rect x="${(-pillW / 2).toFixed(1)}" y="-9" width="${pillW.toFixed(1)}" height="18" rx="9" fill="var(--map-pill-bg)" stroke="${strokeCol}" stroke-width="1" /><text x="0" y="3.2" text-anchor="middle" font-size="9.2" font-weight="600" fill="${pillTextCol}">${escapeHtml(labelShort)}</text></g>`;

      const { count: nm } = parseMastery(n.item.mastery);
      nodesSvg += `<g class="svg-node${n.isTip ? " is-tip" : ""}" data-map-id="${escapeHtml(n.item.id)}" transform="translate(${nx}, ${ny})"><rect class="node-box" x="${-nodeW / 2}" y="${-nodeH / 2}" width="${nodeW}" height="${nodeH}" rx="10" fill="var(--map-node-bg)" stroke="var(--map-node-stroke)" stroke-width="1.2" /><circle cx="${-nodeW / 2 + 12}" cy="0" r="3.6" fill="${n.isTip ? "var(--accent-tip)" : "var(--accent-indigo)"}" /><text x="${-nodeW / 2 + 21}" y="3.6" font-size="10.5" font-weight="600" fill="var(--ink-primary)">${escapeHtml(trunc(n.item.term, 11))}</text><text x="${nodeW / 2 - 8}" y="3.2" text-anchor="end" font-size="9" font-family="var(--font-mono)" font-weight="600" fill="var(--ink-muted)">${n.isTip ? "팁" : `${nm}/${CONFIG.MAX_MASTERY}`}</text></g>`;
    });

    if (!satellites.length) edgesSvg += `<text x="${cx}" y="${cy + 66}" text-anchor="middle" font-size="11.5" fill="var(--ink-muted)">연결된 노드가 아직 없습니다.</text>`;

    const r = 13;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - (centerIsTip ? 1 : masteryCount / CONFIG.MAX_MASTERY));
    const ringStroke = centerIsTip ? "var(--accent-tip)" : "var(--accent-sage)";
    const centerSvg = `<g transform="translate(${cx}, ${cy})"><rect x="${-centerW / 2 - 4}" y="${-centerH / 2 - 4}" width="${centerW + 8}" height="${centerH + 8}" rx="17" fill="${centerIsTip ? "var(--accent-tip-soft)" : "var(--accent-indigo-soft)"}" /><rect x="${-centerW / 2}" y="${-centerH / 2}" width="${centerW}" height="${centerH}" rx="14" fill="var(--surface-card)" stroke="${centerIsTip ? "var(--accent-tip)" : "var(--accent-indigo)"}" stroke-width="2" /><g transform="translate(${-centerW / 2 + 23}, 0)"><circle cx="0" cy="0" r="${r}" fill="none" stroke="var(--surface-inset)" stroke-width="3" /><circle cx="0" cy="0" r="${r}" fill="none" stroke="${ringStroke}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90)" /><text x="0" y="3.4" text-anchor="middle" font-size="${centerIsTip ? "10.5" : "9"}" font-family="var(--font-mono)" font-weight="700" fill="${ringStroke}">${centerIsTip ? "💡" : `${masteryCount}/${CONFIG.MAX_MASTERY}`}</text></g><text x="${-centerW / 2 + 44}" y="-2.5" font-size="11.5" font-weight="700" fill="var(--ink-primary)">${escapeHtml(trunc(center.term, 12))}</text><text x="${-centerW / 2 + 44}" y="12.5" font-size="9.5" fill="var(--ink-muted)">${escapeHtml(trunc(center.unit, 12))}</text></g>`;
    const overflowSvg = overflow > 0 ? `<g transform="translate(${cx}, 426)"><rect x="-46" y="-9" width="92" height="18" rx="9" fill="var(--surface-card)" stroke="var(--border-strong)" /><text x="0" y="3.2" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--ink-secondary)">+${overflow}개 더 연결됨</text></g>` : "";

    els.egoMapSvg.innerHTML = edgesSvg + nodesSvg + centerSvg + overflowSvg;
    els.egoMapSvg.querySelectorAll("[data-map-id]").forEach((el) => el.addEventListener("click", () => callbacks.selectItem(el.getAttribute("data-map-id"))));
  }

  function closePopover() { els.wikiPopover.classList.add("is-hidden"); }

  function openWikiPopover(targetId, anchorEl) {
    const item = state.graph?.byId.get(targetId);
    if (!item) return;
    const isTip = item.kind === ITEM_KIND.TIP;
    const { count } = parseMastery(item.mastery);
    const connCount = getConnectionCount(state.graph, item.id);
    els.wikiPopover.innerHTML = `<div class="popover-top"><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><span class="type-badge ${isTip ? "is-tip" : "is-study"}">${isTip ? "💡 꿀팁" : "📘 용어"}</span><span class="unit-badge">${escapeHtml(item.unit)}</span></div><button type="button" class="popover-close" id="closePopBtn" aria-label="닫기">×</button></div><div class="popover-term">${escapeHtml(item.term)}</div><div class="popover-meaning">${escapeHtml(item.meaning)}</div><div class="popover-footer"><span class="mono" style="font-size:11px;color:var(--ink-muted);">${isTip ? `연결 ${connCount}건` : `숙련도 ${count}/${CONFIG.MAX_MASTERY} · 연결 ${connCount}건`}</span><button type="button" class="jump-link-btn" id="popJumpBtn">사전으로 이동 →</button></div>`;
    els.wikiPopover.classList.remove("is-hidden");

    const rect = anchorEl.getBoundingClientRect();
    const popRect = els.wikiPopover.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, rect.left + rect.width / 2 - popRect.width / 2));
    const top = rect.bottom + 8 + popRect.height > window.innerHeight - 12 ? Math.max(12, rect.top - popRect.height - 8) : rect.bottom + 8;
    els.wikiPopover.style.left = `${Math.round(left)}px`;
    els.wikiPopover.style.top = `${Math.round(top)}px`;
    els.wikiPopover.querySelector("#closePopBtn")?.addEventListener("click", closePopover);
    els.wikiPopover.querySelector("#popJumpBtn")?.addEventListener("click", () => callbacks.selectItem(item.id, true));
  }

  function readDraftFromForm() {
    return {
      term: els.inputTerm.value.trim(),
      unit: els.inputUnit.value.trim() || CONFIG.TIP_UNIT_NAME,
      meaning: els.inputMeaning.value.trim(),
      example: els.inputExample.value.trim(),
      note: els.inputNote.value.trim(),
      links: els.inputLinks.value.trim(),
      source: els.inputSource.value.trim() || "직접 추가",
      mastery: "",
    };
  }

  function updateLiveDraftPreview() {
    const draft = readDraftFromForm();
    const analysis = analyzeDraft(draft, state.graph);
    const isStudy = analysis.kind === ITEM_KIND.TERM;
    els.liveTypeBadge.className = `type-badge ${isStudy ? "is-study" : "is-tip"}`;
    els.liveTypeBadge.textContent = isStudy ? "📘 학습 용어 (사전 + 퀴즈)" : "💡 꿀팁·메모 (퀴즈 자동 제외)";
    const lines = [];
    if (analysis.tipProtectedBrackets) lines.push(`🛡️ 단원이 <strong>${escapeHtml(draft.unit)}</strong>이므로 코드 속 <code>[...]</code>가 빈칸 퀴즈로 오분류되지 않고 보호됩니다.`);
    if (analysis.autoTargets.length) lines.push(`✨ 자동 감지된 연결 <strong>${analysis.autoTargets.length}건</strong>: ${analysis.autoTargets.map((it) => `<span class="preview-chip">${escapeHtml(it.term)}</span>`).join("")}`);
    if (analysis.explicitTargets.length) lines.push(`🔗 명시 연결 ${analysis.explicitTargets.length}건: ${analysis.explicitTargets.map((x) => `<span class="preview-chip is-explicit">${escapeHtml(x.item.term)}:${escapeHtml(x.label)}</span>`).join("")}`);
    els.liveLinksPreview.innerHTML = lines.length ? lines.join('<div style="margin-top:5px;"></div>') : "내용에 기존 용어(예: <strong>trade-off</strong>, <strong>Context Window</strong>, <strong>RAG</strong>)를 언급하면 연결 칸이 비어 있어도 자동 연결됩니다.";
  }

  function fillExampleTip() {
    els.inputTerm.value = "PowerShell npx.cmd 우회 & AI 가드레일";
    els.inputUnit.value = CONFIG.TIP_UNIT_NAME;
    els.inputMeaning.value = "실행 정책 차단을 피하는 임시 우회책과 Context Window 기반 검증 습관";
    els.inputExample.value = '$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine"); npx.cmd wrangler deploy';
    els.inputNote.value = "npx.cmd는 실무에서 유용한 workaround이며, AI 응답의 Hallucination을 막으려면 RAG 근거 대조와 Guardrail 안전장치가 함께 필요합니다.";
    els.inputLinks.value = "";
    els.inputSource.value = "로컬 테스트 노트";
    updateLiveDraftPreview();
    callbacks.showToast("✨ 예시 꿀팁을 채웠습니다. 대괄호 보호와 자동 연결 감지를 확인해 보세요!");
  }

  function openModal(prefillTip = false) {
    closePopover();
    els.entryModalScrim.classList.add("is-open");
    els.entryModalScrim.setAttribute("aria-hidden", "false");
    if (prefillTip) fillExampleTip();
    else updateLiveDraftPreview();
    setTimeout(() => els.inputTerm.focus(), 100);
  }

  function closeModal() {
    els.entryModalScrim.classList.remove("is-open");
    els.entryModalScrim.setAttribute("aria-hidden", "true");
  }

  function handleSubmitDraft() {
    const draft = readDraftFromForm();
    if (!draft.term || !draft.meaning) {
      callbacks.showToast("표현/제목과 핵심 뜻(한 줄 요약)을 입력해 주세요.");
      (draft.term ? els.inputMeaning : els.inputTerm).focus();
      return;
    }
    callbacks.addCustomEntry(draft);
    els.entryForm.reset();
    closeModal();
  }

  function updateUnitDatalist() {
    const units = [...new Set([CONFIG.TIP_UNIT_NAME, ...state.items.map((it) => it.unit)])];
    els.unitDatalist.innerHTML = units.map((u) => `<option value="${escapeHtml(u)}"></option>`).join("");
  }

  function renderVault() { renderBreadcrumbs(); renderFilters(); renderIndexList(); renderDetailCard(); renderEgoMap(); }

  function bindVaultEvents() {
    els.toggleIndexBtn.addEventListener("click", () => toggleIndexPanel());
    els.toggleMapBtn.addEventListener("click", () => toggleMapPanel());
    els.collapseLeftBtn.addEventListener("click", () => toggleIndexPanel(false));
    els.collapseRightBtn.addEventListener("click", () => toggleMapPanel(false));
    els.mobilePanelScrim.addEventListener("click", closeMobileDrawers);
    window.addEventListener("scroll", closePopover, { passive: true });
    window.addEventListener("resize", () => {
      const nowMobile = isMobile();
      if (nowMobile !== lastWasMobile) { lastWasMobile = nowMobile; initPanelStates(); applyPanelStates(false); }
    });
    els.dictSearchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      els.clearSearchBtn.classList.toggle("is-hidden", !state.searchQuery);
      renderIndexList();
    });
    els.clearSearchBtn.addEventListener("click", () => {
      state.searchQuery = "";
      els.dictSearchInput.value = "";
      els.clearSearchBtn.classList.add("is-hidden");
      renderIndexList();
      els.dictSearchInput.focus();
    });
    els.openModalBtn.addEventListener("click", () => openModal(false));
    els.closeModalBtn.addEventListener("click", closeModal);
    els.entryModalScrim.addEventListener("click", (e) => { if (e.target === els.entryModalScrim) closeModal(); });
    els.fillExampleTipBtn.addEventListener("click", fillExampleTip);
    els.entryForm.addEventListener("submit", (e) => { e.preventDefault(); handleSubmitDraft(); });
    els.submitEntryBtn.addEventListener("click", handleSubmitDraft);
    els.copyCsvRowBtn.addEventListener("click", async () => {
      const draft = readDraftFromForm();
      if (!draft.term) { callbacks.showToast("복사할 표현/제목을 먼저 입력해 주세요."); return; }
      callbacks.showToast((await copyTextSafe(toCsvRow(draft))) ? "📋 노션 가져오기용 CSV 1행을 복사했습니다." : "복사에 실패했습니다.");
    });
    [els.inputTerm, els.inputUnit, els.inputMeaning, els.inputExample, els.inputNote, els.inputLinks].forEach((el) => el.addEventListener("input", updateLiveDraftPreview));
  }

  return { initPanelStates, applyPanelStates, toggleIndexPanel, toggleMapPanel, closeMobileDrawers, focusSearch, openWikiPopover, closePopover, openModal, closeModal, updateUnitDatalist, renderVault, bindVaultEvents };
}
