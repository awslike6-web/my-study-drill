// js/knowledge-graph.js
// 0-schema auto-linking, bidirectional backlinks, 1-hop ego graph, and bridge quiz generator (zero DOM dependency).

export const ITEM_KIND = {
  TERM: "term",
  TIP: "tip",
};

const CLOZE_SINGLE_RE = /\[([^\[\]]+)\]/g;
const CLOZE_ANY_RE = /\[[^\[\]]+\]/;

export function escapeHtml(str = "") {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAsciiWordChar(ch) {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Safe item classification:
 * 1) unit === '꿀팁창고' (or contains '꿀팁') -> always 'tip' even if code contains [...]
 * 2) Otherwise if example has exactly 1 non-empty [...] blank -> 'term'
 * 3) Otherwise -> 'tip'
 */
export function classifyItem(item) {
  const unit = String(item?.unit || "").trim();
  if (unit === "꿀팁창고" || unit.includes("꿀팁")) {
    return ITEM_KIND.TIP;
  }
  const matches = [...String(item?.example || "").matchAll(CLOZE_SINGLE_RE)];
  if (matches.length === 1 && matches[0][1].trim().length > 0) {
    return ITEM_KIND.TERM;
  }
  return ITEM_KIND.TIP;
}

export function parseCloze(example, fallbackTerm = "") {
  const src = String(example || "");
  const matches = [...src.matchAll(CLOZE_SINGLE_RE)];
  if (matches.length !== 1 || !matches[0][1].trim()) {
    return { before: src, target: fallbackTerm, after: "", valid: false };
  }
  const match = matches[0];
  return {
    before: src.slice(0, match.index),
    target: match[1].trim(),
    after: src.slice(match.index + match[0].length),
    valid: true,
  };
}

/**
 * Parses explicit links like "Origin:검증 | CORS:정책" or comma/newline separated entries.
 */
export function parseExplicitLinks(raw = "") {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[|,\n]+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const idx = chunk.indexOf(":");
      if (idx === -1) return { targetName: chunk, relation: "연관" };
      return {
        targetName: chunk.slice(0, idx).trim(),
        relation: chunk.slice(idx + 1).trim() || "연관",
      };
    })
    .filter((entry) => entry.targetName.length > 0);
}

function buildMatchers(items) {
  const tokenMap = new Map();
  for (const item of items) {
    const clean = String(item.term || "").trim();
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (!tokenMap.has(key)) {
      tokenMap.set(key, {
        token: clean,
        itemId: item.id,
        isTip: classifyItem(item) === ITEM_KIND.TIP,
      });
    }
  }

  const sorted = [...tokenMap.values()].sort((a, b) => b.token.length - a.token.length);
  const pattern = sorted.length
    ? new RegExp(sorted.map((m) => escapeRegExp(m.token)).join("|"), "gi")
    : null;

  return { sorted, tokenMap, pattern };
}

/**
 * Finds non-overlapping term matches with ASCII word-boundary protection
 * so 'GET'/'RAG' never false-match inside 'target'/'storage', while Korean particles match cleanly.
 */
export function findMatchesInText(text, currentId, matchers) {
  const src = String(text || "");
  if (!src || !matchers?.pattern) return [];

  const hits = [];
  const regex = new RegExp(matchers.pattern.source, "gi");
  let match;

  while ((match = regex.exec(src)) !== null) {
    const matchedText = match[0];
    const start = match.index;
    const end = start + matchedText.length;
    const entry = matchers.tokenMap.get(matchedText.toLowerCase());
    if (!entry || entry.itemId === currentId) continue;

    const prevChar = start > 0 ? src[start - 1] : "";
    const nextChar = end < src.length ? src[end] : "";
    if (isAsciiWordChar(matchedText[0]) && isAsciiWordChar(prevChar)) continue;
    if (isAsciiWordChar(matchedText[matchedText.length - 1]) && isAsciiWordChar(nextChar)) continue;

    hits.push({ start, end, text: matchedText, targetId: entry.itemId, isTip: entry.isTip });
  }

  return hits;
}

export function buildKnowledgeGraph(rawItems = []) {
  const items = rawItems
    .filter((it) => String(it?.term || "").trim().length > 0)
    .map((it, idx) => ({
      ...it,
      id: String(it.id || `item-${idx + 1}`),
      kind: classifyItem(it),
    }));

  const byId = new Map();
  const byLowerTerm = new Map();
  const nodeIndex = new Map();

  for (const item of items) {
    byId.set(item.id, item);
    byLowerTerm.set(item.term.trim().toLowerCase(), item);
    nodeIndex.set(item.id, { item, kind: item.kind, explicitOut: [], autoOut: [], backlinks: [] });
  }

  const matchers = buildMatchers(items);

  for (const item of items) {
    const entry = nodeIndex.get(item.id);
    const explicitIds = new Set();

    for (const { targetName, relation } of parseExplicitLinks(item.links)) {
      const target = byLowerTerm.get(targetName.toLowerCase());
      if (!target || target.id === item.id || explicitIds.has(target.id)) continue;
      explicitIds.add(target.id);
      entry.explicitOut.push({ targetId: target.id, label: relation, kind: "explicit" });
    }

    const scanText = [
      item.meaning || "",
      entry.kind === ITEM_KIND.TERM ? String(item.example || "").replace(/[\[\]]/g, "") : String(item.example || ""),
      item.note || "",
    ].join(" \n ");

    const autoIds = new Set();
    for (const hit of findMatchesInText(scanText, item.id, matchers)) {
      if (!explicitIds.has(hit.targetId) && !autoIds.has(hit.targetId)) {
        autoIds.add(hit.targetId);
        entry.autoOut.push({ targetId: hit.targetId, label: "자동 감지", kind: "auto" });
      }
    }
  }

  for (const srcItem of items) {
    const srcEntry = nodeIndex.get(srcItem.id);
    for (const edge of [...srcEntry.explicitOut, ...srcEntry.autoOut]) {
      const targetEntry = nodeIndex.get(edge.targetId);
      if (!targetEntry) continue;
      const alreadyOut = targetEntry.explicitOut.some((e) => e.targetId === srcItem.id);
      const alreadyBack = targetEntry.backlinks.some((b) => b.targetId === srcItem.id);
      if (!alreadyOut && !alreadyBack) {
        targetEntry.backlinks.push({
          targetId: srcItem.id,
          label: edge.kind === "explicit" ? `${edge.label}←` : "언급됨",
          kind: "backlink",
        });
      }
    }
  }

  return { items, byId, byLowerTerm, matchers, nodeIndex };
}

export function getEgoGraph(graph, centerId, maxNodes = 8) {
  const entry = graph?.nodeIndex?.get(centerId);
  if (!entry) return { center: null, satellites: [], totalCount: 0, overflow: 0 };

  const seen = new Set();
  const satellites = [];
  const pushEdge = (edge) => {
    if (seen.has(edge.targetId)) return;
    const target = graph.byId.get(edge.targetId);
    if (!target) return;
    seen.add(edge.targetId);
    satellites.push({
      item: target,
      isTip: target.kind === ITEM_KIND.TIP,
      label: edge.label,
      kind: edge.kind,
    });
  };

  entry.explicitOut.forEach(pushEdge);
  entry.backlinks.forEach(pushEdge);
  entry.autoOut.forEach(pushEdge);

  return {
    center: entry.item,
    satellites: satellites.slice(0, maxNodes),
    totalCount: satellites.length,
    overflow: Math.max(0, satellites.length - maxNodes),
  };
}

export function getConnectionCount(graph, itemId) {
  const entry = graph?.nodeIndex?.get(itemId);
  if (!entry) return 0;
  return new Set([
    ...entry.explicitOut.map((e) => e.targetId),
    ...entry.autoOut.map((e) => e.targetId),
    ...entry.backlinks.map((e) => e.targetId),
  ]).size;
}

export function linkifyTextToHtml(rawText = "", graph, currentId = null) {
  const src = String(rawText || "");
  if (!src) return "";
  const hits = findMatchesInText(src, currentId, graph?.matchers);
  if (!hits.length) return escapeHtml(src);

  let html = "";
  let cursor = 0;
  for (const h of hits) {
    if (h.start < cursor) continue;
    html += escapeHtml(src.slice(cursor, h.start));
    const tipCls = h.isTip ? " is-tip-target" : "";
    html += `<button type="button" class="wiki-link${tipCls}" data-wiki-id="${escapeHtml(h.targetId)}">${escapeHtml(h.text)}</button>`;
    cursor = h.end;
  }
  html += escapeHtml(src.slice(cursor));
  return html;
}

export function renderStudyExampleHtml(example, graph, currentId = null) {
  const src = String(example || "");
  const parsed = parseCloze(src, "");
  if (!parsed.valid) return linkifyTextToHtml(src, graph, currentId);
  return `${linkifyTextToHtml(parsed.before, graph, currentId)}<span class="cloze-highlight">${escapeHtml(parsed.target)}</span>${linkifyTextToHtml(parsed.after, graph, currentId)}`;
}

export function analyzeDraft(draft, graph) {
  const kind = classifyItem(draft);
  const tipProtectedBrackets = kind === ITEM_KIND.TIP && CLOZE_ANY_RE.test(String(draft?.example || ""));

  const explicitTargets = [];
  const explicitIds = new Set();
  for (const { targetName, relation } of parseExplicitLinks(draft?.links)) {
    const target = graph?.byLowerTerm?.get(targetName.toLowerCase());
    if (target && !explicitIds.has(target.id)) {
      explicitIds.add(target.id);
      explicitTargets.push({ item: target, label: relation });
    }
  }

  const scanText = [
    draft?.meaning || "",
    kind === ITEM_KIND.TERM ? String(draft?.example || "").replace(/[\[\]]/g, "") : String(draft?.example || ""),
    draft?.note || "",
  ].join(" \n ");

  const autoIds = new Set();
  const autoTargets = [];
  for (const hit of findMatchesInText(scanText, "__draft__", graph?.matchers)) {
    if (!explicitIds.has(hit.targetId) && !autoIds.has(hit.targetId)) {
      autoIds.add(hit.targetId);
      const target = graph.byId.get(hit.targetId);
      if (target) autoTargets.push(target);
    }
  }

  return { kind, tipProtectedBrackets, explicitTargets, autoTargets };
}

export function generateBridgeQuestions(graph, limit = 20) {
  if (!graph?.items?.length) return [];
  const termItems = graph.items.filter((it) => it.kind === ITEM_KIND.TERM);
  const poolSource = termItems.length >= 3 ? termItems : graph.items;
  const preferTermOnly = termItems.length >= 3;

  const pickChoices = (targetItem) => {
    const sameUnit = shuffle(
      poolSource.filter((it) => it.id !== targetItem.id && it.unit === targetItem.unit).map((it) => it.term)
    );
    const otherUnit = shuffle(
      poolSource.filter((it) => it.id !== targetItem.id && it.unit !== targetItem.unit).map((it) => it.term)
    );
    const distractors = [];
    const targetNorm = targetItem.term.trim().toLowerCase();
    for (const term of [...sameUnit, ...otherUnit]) {
      if (distractors.length >= 2) break;
      const norm = term.trim().toLowerCase();
      if (norm !== targetNorm && !distractors.some((d) => d.trim().toLowerCase() === norm)) {
        distractors.push(term);
      }
    }
    return distractors.length >= 2 ? shuffle([targetItem.term, ...distractors]) : null;
  };

  const candidates = [];
  for (const item of graph.items) {
    const entry = graph.nodeIndex.get(item.id);
    if (!entry) continue;

    for (const edge of entry.explicitOut) {
      const target = graph.byId.get(edge.targetId);
      if (!target || (preferTermOnly && target.kind !== ITEM_KIND.TERM)) continue;
      candidates.push({ mode: "explicit", sourceItem: item, targetItem: target, relation: edge.label });
    }

    for (const edge of entry.autoOut) {
      const target = graph.byId.get(edge.targetId);
      if (!target || (preferTermOnly && target.kind !== ITEM_KIND.TERM)) continue;
      const isTip = item.kind === ITEM_KIND.TIP;
      candidates.push({
        mode: isTip ? "tip-auto" : "auto",
        sourceItem: item,
        targetItem: target,
        relation: isTip ? "실전 적용" : "문맥 연관",
      });
    }
  }

  const ordered = [
    ...shuffle(candidates.filter((c) => c.mode === "explicit")),
    ...shuffle(candidates.filter((c) => c.mode === "tip-auto")),
    ...shuffle(candidates.filter((c) => c.mode === "auto")),
  ];

  const seenPairs = new Set();
  const questions = [];

  for (const c of ordered) {
    if (questions.length >= limit) break;
    const key = `${c.sourceItem.id}->${c.targetItem.id}`;
    if (seenPairs.has(key)) continue;
    const choices = pickChoices(c.targetItem);
    if (!choices) continue;
    seenPairs.add(key);

    const prompt =
      c.mode === "tip-auto"
        ? `꿀팁 “${c.sourceItem.term}” (${c.sourceItem.meaning})이 직접 다루는 핵심 개념은?`
        : c.mode === "explicit"
          ? `‘${c.sourceItem.term}’와(과) [${c.relation}] 관계로 직접 연결되는 핵심 개념은?`
          : `‘${c.sourceItem.term}’의 설명·예문 맥락에서 함께 쓰이는 핵심 개념은?`;

    questions.push({
      id: `br-${c.mode}-${c.sourceItem.id}-${c.targetItem.id}`,
      mode: c.mode,
      sourceItem: c.sourceItem,
      targetItem: c.targetItem,
      relation: c.relation,
      prompt,
      answer: c.targetItem.term,
      choices,
      explanation: c.mode === "tip-auto"
        ? (c.sourceItem.note || c.targetItem.meaning)
        : `${c.sourceItem.term} → (${c.relation}) → ${c.targetItem.term}: ${c.targetItem.meaning}`,
    });
  }

  return questions;
}
