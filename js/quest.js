// js/quest.js
// Pure 2-level Subject/Chapter hierarchy parser and Ebbinghaus forgetting-curve Daily Quest engine (cap 8).

import { parseMastery, shuffle } from "./api.js";

export const QUEST_CAP = 8;
export const SRS_INTERVAL_DAYS = [0, 1, 3, 7, 14, 30]; // count 0..5

const HIERARCHY_SPLIT_RE = /\s+\/\s+/;

/**
 * Splits "교과 / 단원" (space-slash-space) into { subject, chapter, fullUnit }.
 * Preserves tight slashes like "실전 영어 · 개발/협업" as a single-level subject.
 */
export function parseUnitHierarchy(unitStr = "") {
  const fullUnit = String(unitStr || "미분류").trim() || "미분류";
  const parts = fullUnit.split(HIERARCHY_SPLIT_RE);
  if (parts.length >= 2) {
    return {
      subject: parts[0].trim(),
      chapter: parts.slice(1).join(" / ").trim(),
      fullUnit,
    };
  }
  return { subject: fullUnit, chapter: "", fullUnit };
}

export function extractHierarchy(items = []) {
  const subjects = [];
  const chaptersBySubject = new Map();

  for (const item of items) {
    const { subject, chapter } = parseUnitHierarchy(item.unit);
    if (!chaptersBySubject.has(subject)) {
      subjects.push(subject);
      chaptersBySubject.set(subject, []);
    }
    if (chapter) {
      const chList = chaptersBySubject.get(subject);
      if (!chList.includes(chapter)) chList.push(chapter);
    }
  }

  return { subjects, chaptersBySubject };
}

export function filterByHierarchy(items = [], subjectFilter = "전체", chapterFilter = "전체") {
  if (subjectFilter === "전체") return items;
  return items.filter((item) => {
    const { subject, chapter } = parseUnitHierarchy(item.unit);
    if (subject !== subjectFilter) return false;
    if (chapterFilter !== "전체" && chapter !== chapterFilter) return false;
    return true;
  });
}

function toUtcDayMs(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function evaluateSrsStatus(item, todayKst) {
  const { count, date } = parseMastery(item?.mastery);
  const intervalDays = SRS_INTERVAL_DAYS[Math.min(count, SRS_INTERVAL_DAYS.length - 1)];

  if (count === 0 || !date) {
    return {
      status: "new",
      count,
      date: "",
      intervalDays: 0,
      elapsedDays: 0,
      overdueDays: 0,
      badgeText: "✨ 신규 학습",
    };
  }

  const todayMs = toUtcDayMs(todayKst);
  const itemMs = toUtcDayMs(date);
  const elapsedDays =
    todayMs !== null && itemMs !== null ? Math.max(0, Math.floor((todayMs - itemMs) / 86400000)) : 0;
  const overdueDays = elapsedDays - intervalDays;

  if (overdueDays >= 0) {
    return {
      status: "due",
      count,
      date,
      intervalDays,
      elapsedDays,
      overdueDays,
      badgeText: overdueDays > 0 ? `🔁 복습 도래 (+${overdueDays}일)` : "🔁 오늘 복습",
    };
  }

  return {
    status: "upcoming",
    count,
    date,
    intervalDays,
    elapsedDays,
    overdueDays,
    badgeText: `⏳ ${intervalDays - elapsedDays}일 후 복습`,
  };
}

/**
 * Builds Today's 5-Minute Quest (max 8 items):
 * 1) Overdue forgetting-curve reviews first (most overdue -> lowest mastery count)
 * 2) Fill remaining slots up to `cap` with shuffled new (unstudied) items
 */
export function buildDailyQuest(studyItems = [], todayKst, cap = QUEST_CAP) {
  const dueEntries = [];
  const newEntries = [];
  let upcomingCount = 0;

  for (const item of studyItems) {
    const srs = evaluateSrsStatus(item, todayKst);
    if (srs.status === "due") dueEntries.push({ item, srs });
    else if (srs.status === "new") newEntries.push({ item, srs });
    else upcomingCount += 1;
  }

  dueEntries.sort((a, b) => {
    if (b.srs.overdueDays !== a.srs.overdueDays) return b.srs.overdueDays - a.srs.overdueDays;
    return a.srs.count - b.srs.count;
  });

  const pickedDue = dueEntries.slice(0, cap);
  const remaining = Math.max(0, cap - pickedDue.length);
  const pickedNew = shuffle(newEntries).slice(0, remaining);

  const selected = [...pickedDue, ...pickedNew];
  const srsById = new Map(selected.map((e) => [e.item.id, e.srs]));

  return {
    deck: selected.map((e) => e.item),
    srsById,
    totalDue: dueEntries.length,
    totalNew: newEntries.length,
    selectedDue: pickedDue.length,
    selectedNew: pickedNew.length,
    upcomingCount,
  };
}
