// js/api.js
// Worker API communication, seed.json/LocalStorage fallback, KST mastery sync, and TTS controller.

import { ITEM_KIND, classifyItem, parseCloze } from "./knowledge-graph.js";

export const CONFIG = {
  API_BASE_URL: "https://my-study-drill-api.awslike6.workers.dev",
  SEED_URL: "./seed.json",
  MAX_MASTERY: 5,
  TIP_UNIT_NAME: "꿀팁창고",
  MOBILE_BREAKPOINT: 960,
  TTS_RATES: [1.0, 0.85],
  MASTERY_REGEX: /^\d+\|\d{4}-\d{2}-\d{2}$/,
  KOREAN_REGEX: /[가-힣]/,
  STORAGE_KEYS: {
    MASTERY: "my-study-drill:mastery:v1",
    RATE: "my-study-drill:tts-rate:v1",
    THEME: "my-study-drill:theme:v1",
    PANELS: "my-study-drill:panels:v1",
    CUSTOM_ITEMS: "my-study-drill:custom-items:v1",
  },
};

export function getKstDateString(date = new Date()) {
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

export function parseMastery(raw) {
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

export function formatMastery(count, dateStr) {
  return `${Math.max(0, Math.min(CONFIG.MAX_MASTERY, count))}|${dateStr}`;
}

export function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function isMatch(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

export function loadMasteryMap() {
  try {
    const raw = window.localStorage.getItem(CONFIG.STORAGE_KEYS.MASTERY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveMasteryMap(map) {
  try {
    window.localStorage.setItem(CONFIG.STORAGE_KEYS.MASTERY, JSON.stringify(map));
  } catch {
    // Ignore quota or private-mode errors
  }
}

export function loadCustomItems() {
  try {
    const raw = window.localStorage.getItem(CONFIG.STORAGE_KEYS.CUSTOM_ITEMS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomItem(item) {
  const list = loadCustomItems();
  list.unshift(item);
  try {
    window.localStorage.setItem(CONFIG.STORAGE_KEYS.CUSTOM_ITEMS, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalProgressAndCustom() {
  try {
    window.localStorage.removeItem(CONFIG.STORAGE_KEYS.MASTERY);
    window.localStorage.removeItem(CONFIG.STORAGE_KEYS.CUSTOM_ITEMS);
  } catch {
    // Ignore
  }
}

export function loadTheme() {
  try {
    const t = window.localStorage.getItem(CONFIG.STORAGE_KEYS.THEME);
    return t === "dark" || t === "light" ? t : "light";
  } catch {
    return "light";
  }
}

export function saveTheme(theme) {
  try {
    window.localStorage.setItem(CONFIG.STORAGE_KEYS.THEME, theme === "dark" ? "dark" : "light");
  } catch {
    // Ignore
  }
}

export function loadPanelState() {
  try {
    const raw = window.localStorage.getItem(CONFIG.STORAGE_KEYS.PANELS);
    if (!raw) return { indexOpen: true, mapOpen: true };
    const parsed = JSON.parse(raw);
    return {
      indexOpen: typeof parsed?.indexOpen === "boolean" ? parsed.indexOpen : true,
      mapOpen: typeof parsed?.mapOpen === "boolean" ? parsed.mapOpen : true,
    };
  } catch {
    return { indexOpen: true, mapOpen: true };
  }
}

export function savePanelState(panels) {
  try {
    window.localStorage.setItem(
      CONFIG.STORAGE_KEYS.PANELS,
      JSON.stringify({ indexOpen: Boolean(panels.indexOpen), mapOpen: Boolean(panels.mapOpen) })
    );
  } catch {
    // Ignore
  }
}

export function normalizeRawItem(raw, idx = 0) {
  return {
    id: String(raw?.id || `item-${idx + 1}`),
    unit: String(raw?.unit || "미분류").trim(),
    term: String(raw?.term || "").trim(),
    meaning: String(raw?.meaning || "").trim(),
    example: String(raw?.example || "").trim(),
    note: String(raw?.note || "").trim(),
    mastery: String(raw?.mastery || "").trim(),
    source: String(raw?.source || "").trim(),
    links: String(raw?.links || "").trim(),
  };
}

export async function fetchItemsWithFallback() {
  let rawItems = null;
  let dataSource = "local";

  window.AccessKey.hideBar();
  if (CONFIG.API_BASE_URL && !window.AccessKey.has()) {
    dataSource = "locked"; // 열쇠가 없으면 서버를 부르지 않고 예시 자료를 보여 준다
    window.AccessKey.showBar(false);
  } else if (CONFIG.API_BASE_URL) {
    try {
      const res = await fetch(`${CONFIG.API_BASE_URL.replace(/\/+$/, "")}/items`, { cache: "no-store", headers: window.AccessKey.headers() });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const payload = await res.json();
      rawItems = Array.isArray(payload) ? payload : payload?.items;
      if (!Array.isArray(rawItems)) throw new Error("Invalid payload");
      dataSource = "notion";
    } catch (err) {
      dataSource = err.status === 401 ? "locked" : "fallback";
      if (dataSource === "locked") window.AccessKey.showBar(true);
    }
  }

  if (!rawItems) {
    const res = await fetch(CONFIG.SEED_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`seed.json 로드 실패 (HTTP ${res.status})`);
    rawItems = await res.json();
  }

  const masteryMap = loadMasteryMap();
  const baseItems = rawItems
    .map((raw, idx) => normalizeRawItem(raw, idx))
    .filter((it) => it.term || it.example || it.meaning);

  if (dataSource === "notion") {
    for (const item of baseItems) {
      if (CONFIG.MASTERY_REGEX.test(item.mastery)) {
        masteryMap[item.id] = item.mastery;
      }
    }
    saveMasteryMap(masteryMap);
  }

  const customItems = loadCustomItems().map((raw, idx) => normalizeRawItem(raw, idx));
  const items = [...customItems, ...baseItems].map((it) => {
    const localVal = masteryMap[it.id];
    return {
      ...it,
      mastery: typeof localVal === "string" && CONFIG.MASTERY_REGEX.test(localVal) ? localVal : it.mastery,
    };
  });

  return { items, dataSource, masteryMap };
}

export async function recordDrillAttempt(item, isCorrect, dataSource, masteryMap) {
  if (!isCorrect) {
    return { updated: false, mastery: item.mastery, syncFailed: false };
  }

  const current = parseMastery(item.mastery);
  const nextCount = Math.min(CONFIG.MAX_MASTERY, current.count + 1);
  const nextValue = formatMastery(nextCount, getKstDateString());

  item.mastery = nextValue;
  masteryMap[item.id] = nextValue;
  saveMasteryMap(masteryMap);

  const isLocalSandboxItem = String(item.id).startsWith("custom-");
  if (!CONFIG.API_BASE_URL || dataSource !== "notion" || isLocalSandboxItem) {
    return { updated: true, mastery: nextValue, syncFailed: false };
  }

  try {
    const res = await fetch(
      `${CONFIG.API_BASE_URL.replace(/\/+$/, "")}/items/${encodeURIComponent(item.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...window.AccessKey.headers() },
        body: JSON.stringify({ mastery: nextValue }),
      }
    );
    if (res.status === 401) window.AccessKey.showBar(true); // 공부하는 사이 열쇠가 바뀜
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { updated: true, mastery: nextValue, syncFailed: false };
  } catch {
    return { updated: true, mastery: nextValue, syncFailed: true };
  }
}

export function generateClozeChoices(targetItem, studyItems) {
  const { target } = parseCloze(targetItem.example, targetItem.term);
  const getSubj = (u) => String(u || "").split(/\s+\/\s+/)[0].trim();
  const targetSubj = getSubj(targetItem.unit);
  const notTarget = (it) =>
    it.id !== targetItem.id && !isMatch(it.term, target) && !isMatch(it.term, targetItem.term);
  const sameUnit = shuffle(studyItems.filter((it) => it.unit === targetItem.unit && notTarget(it)).map((it) => it.term));
  const sameSubj = shuffle(studyItems.filter((it) => it.unit !== targetItem.unit && getSubj(it.unit) === targetSubj && notTarget(it)).map((it) => it.term));
  const otherUnits = shuffle(studyItems.filter((it) => getSubj(it.unit) !== targetSubj && notTarget(it)).map((it) => it.term));
  const distractors = [];
  for (const term of [...sameUnit, ...sameSubj, ...otherUnits]) {
    if (distractors.length >= 2) break;
    if (!distractors.some((d) => isMatch(d, term))) distractors.push(term);
  }
  return shuffle([target, ...distractors]);
}

export function toCsvRow(item) {
  const cols = [
    item.term || "",
    item.unit || CONFIG.TIP_UNIT_NAME,
    item.meaning || "",
    item.example || "",
    item.note || "",
    item.mastery || "",
    item.source || "직접 추가",
    item.links || "",
  ];
  return cols
    .map((val) => {
      const s = String(val).replace(/\r?\n/g, " ");
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    })
    .join(",");
}

export function createTtsController(onNotice) {
  let rate = 1.0;
  try {
    const saved = Number.parseFloat(window.localStorage.getItem(CONFIG.STORAGE_KEYS.RATE));
    if (CONFIG.TTS_RATES.includes(saved)) rate = saved;
  } catch {
    // ignore
  }

  let voices = [];
  let enUsVoice = null;
  let fallbackEnVoice = null;

  const refreshVoices = () => {
    if (!("speechSynthesis" in window)) return;
    voices = window.speechSynthesis.getVoices() || [];
    const norm = (v) => String(v.lang || "").toLowerCase().replace("_", "-");
    enUsVoice = voices.find((v) => norm(v) === "en-us") || voices.find((v) => norm(v).startsWith("en-us")) || null;
    fallbackEnVoice = enUsVoice || voices.find((v) => norm(v).startsWith("en")) || null;
  };

  if ("speechSynthesis" in window) {
    refreshVoices();
    window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
  }

  function resolveSpeechPlan(item) {
    const isTip = classifyItem(item) === ITEM_KIND.TIP;
    if (isTip) {
      const enTokens = String(item.term || "").match(/[A-Za-z][A-Za-z0-9.\-_]*/g);
      if (enTokens?.length) {
        return { text: enTokens.join(" "), lang: "en-US", label: "영문 키워드 발음" };
      }
      return { text: item.term, lang: "ko-KR", label: "한국어 제목 발음" };
    }
    if (CONFIG.KOREAN_REGEX.test(item.example || "")) {
      const hasEn = /[A-Za-z]{2,}/.test(item.term || "");
      return { text: item.term, lang: hasEn ? "en-US" : "ko-KR", label: hasEn ? "영문 용어 발음" : "한국어 용어 발음" };
    }
    return {
      text: String(item.example || item.term).replace(/[\[\]]/g, "").trim(),
      lang: "en-US",
      label: "영문 예문 발음",
    };
  }

  function speak(item) {
    if (!item) return;
    if (!("speechSynthesis" in window)) {
      onNotice?.("이 브라우저는 음성 재생(speechSynthesis)을 지원하지 않습니다.");
      return;
    }
    refreshVoices();
    const plan = resolveSpeechPlan(item);
    if (!plan.text) return;

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(plan.text);
    utter.lang = plan.lang;
    utter.rate = rate;

    if (plan.lang === "en-US") {
      if (enUsVoice) utter.voice = enUsVoice;
      else if (fallbackEnVoice) utter.voice = fallbackEnVoice;
      else if (voices.length > 0) {
        onNotice?.("기기에 영어(en-US) 음성 팩이 없어 기본 음성으로 재생합니다.");
      }
    } else {
      const koVoice = voices.find((v) => String(v.lang || "").toLowerCase().startsWith("ko"));
      if (koVoice) utter.voice = koVoice;
    }

    window.speechSynthesis.speak(utter);
  }

  return {
    getRateLabel: () => (rate === 1.0 ? "1.0x" : "0.85x"),
    toggleRate: () => {
      rate = rate === 1.0 ? 0.85 : 1.0;
      try {
        window.localStorage.setItem(CONFIG.STORAGE_KEYS.RATE, String(rate));
      } catch {
        // ignore
      }
      return rate;
    },
    resolveSpeechPlan,
    speak,
  };
}
