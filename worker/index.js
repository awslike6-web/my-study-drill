const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

// CORS 허용 Origin (경로 제외 Origin만 명시, 와일드카드 * 절대 금지)
const ALLOWED_ORIGINS = new Set([
  "https://awslike6-web.github.io",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

const ALLOWED_METHODS = new Set(["GET", "PATCH", "OPTIONS"]);
const PAGE_ID_REGEX = /^[0-9a-fA-F-]{32,36}$/;
const MASTERY_REGEX = /^\d+\|\d{4}-\d{2}-\d{2}$/;
const MAX_MASTERY_LENGTH = 20;
const MAX_PAGINATION_LOOPS = 20;

// 걸린 시간으로 열쇠를 맞혀 가지 못하게, 틀려도 끝까지 견준다
function sameKey(a, b) {
  const [x, y] = [a, b].map((s) => new TextEncoder().encode(s));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function normalizeId(value) {
  return String(value || "").replace(/-/g, "").trim().toLowerCase();
}

function buildCorsHeaders(origin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Key",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(origin),
    },
  });
}

function extractPlainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return "";
  return richTextArr.map((t) => t?.plain_text || "").join("").trim();
}

function mapNotionPageToItem(page) {
  const props = page?.properties || {};
  return {
    id: page.id,
    term: extractPlainText(props["표현 / 개념"]?.title),
    unit: props["단원"]?.select?.name || "미분류",
    meaning: extractPlainText(props["핵심 뜻"]?.rich_text),
    example: extractPlainText(props["예문"]?.rich_text),
    note: extractPlainText(props["뉘앙스"]?.rich_text),
    mastery: extractPlainText(props["숙련도"]?.rich_text),
    source: extractPlainText(props["출처"]?.rich_text),
    links: extractPlainText(props["연결"]?.rich_text),
  };
}

async function callNotion(env, endpoint, options = {}) {
  const res = await fetch(`${NOTION_API_BASE}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    // 내부 토큰·DB ID·원본 에러 상세를 응답으로 절대 흘리지 않음
    const err = new Error("UPSTREAM_ERROR");
    err.upstreamStatus = res.status;
    throw err;
  }
  return res.json();
}

async function handleGetItems(env, origin) {
  const dbId = normalizeId(env.NOTION_DATABASE_ID);
  const items = [];
  let startCursor = undefined;

  for (let loop = 0; loop < MAX_PAGINATION_LOOPS; loop += 1) {
    const body = {
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    };
    if (startCursor) body.start_cursor = startCursor;

    const data = await callNotion(env, `/databases/${dbId}/query`, {
      method: "POST",
      body,
    });

    for (const page of data.results || []) {
      if (page.archived || page.in_trash) continue;
      const mapped = mapNotionPageToItem(page);
      if (!mapped.term && !mapped.example && !mapped.meaning) continue;
      items.push(mapped);
    }

    if (!data.has_more || !data.next_cursor) break;
    startCursor = data.next_cursor;
  }

  return jsonResponse({ items }, 200, origin);
}

async function handlePatchMastery(request, env, pageId, origin) {
  if (!PAGE_ID_REGEX.test(pageId)) {
    return jsonResponse({ error: "Invalid item ID" }, 400, origin);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, origin);
  }

  // 보안 점검 ⑤-1: 오직 mastery 필드 하나만 허용 (다른 속성 변조 시도 차단)
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Invalid request payload" }, 400, origin);
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "mastery") {
    return jsonResponse({ error: "Only mastery field is allowed" }, 400, origin);
  }

  // 보안 점검 ⑤-2: 숙련도 포맷 ^\d+\|\d{4}-\d{2}-\d{2}$ 엄격 검증
  const mastery = typeof body.mastery === "string" ? body.mastery.trim() : "";
  if (mastery.length > MAX_MASTERY_LENGTH || !MASTERY_REGEX.test(mastery)) {
    return jsonResponse({ error: "Invalid mastery format" }, 400, origin);
  }

  // 보안 점검 ⑤-3: PATCH 전 GET으로 대상 페이지의 parent.database_id 확인 (하이픈 제거 후 비교)
  let page;
  try {
    page = await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, {
      method: "GET",
    });
  } catch (err) {
    if (err.upstreamStatus === 404) {
      return jsonResponse({ error: "Item not found" }, 404, origin);
    }
    throw err;
  }

  const targetDbId = normalizeId(env.NOTION_DATABASE_ID);
  const pageDbId =
    page?.parent?.type === "database_id"
      ? normalizeId(page.parent.database_id)
      : "";

  if (!pageDbId || pageDbId !== targetDbId || page.archived || page.in_trash) {
    return jsonResponse({ error: "Forbidden target page" }, 403, origin);
  }

  // 숙련도 속성만 명시적으로 구성해 PATCH 전송
  await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, {
    method: "PATCH",
    body: {
      properties: {
        "숙련도": {
          rich_text: [{ text: { content: mastery } }],
        },
      },
    },
  });

  return jsonResponse({ ok: true, id: pageId, mastery }, 200, origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const method = request.method.toUpperCase();
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    // 보안 점검 ②: Origin 헤더가 있는데 허용 목록에 없으면 즉시 차단
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origin not allowed" }, 403, null);
    }

    // 보안 점검 ④: 허용된 HTTP 메서드(GET, PATCH, OPTIONS) 외 차단
    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse({ error: "Method not allowed" }, 405, origin);
    }

    // 허용된 지정 경로만 라우팅 (/items 또는 /items/:id)
    const isItemsRoot = pathname === "/items";
    const itemMatch = pathname.match(/^\/items\/([^/]+)$/);
    if (!isItemsRoot && !itemMatch) {
      return jsonResponse({ error: "Not found" }, 404, origin);
    }

    // CORS Preflight 처리
    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin),
      });
    }

    // 필수 시크릿 누락 방어 (키 이름은 노출하지 않음)
    // 열쇠를 넣는 것을 잊었을 때도 열어 두지 않고 닫는다
    const accessKey = (env.APP_ACCESS_KEY || "").trim();
    if (!env.NOTION_TOKEN || !env.NOTION_DATABASE_ID || !accessKey) {
      return jsonResponse({ error: "Server configuration error" }, 500, origin);
    }

    // Origin 확인은 브라우저 밖의 요청을 막지 못하므로, 읽기와 쓰기 모두 열쇠를 확인한다
    if (!sameKey(request.headers.get("X-App-Key") || "", accessKey)) {
      return jsonResponse({ error: "Access key required" }, 401, origin);
    }

    try {
      if (method === "GET" && isItemsRoot) {
        return await handleGetItems(env, origin);
      }
      if (method === "PATCH" && itemMatch) {
        return await handlePatchMastery(request, env, decodeURIComponent(itemMatch[1]), origin);
      }
      return jsonResponse({ error: "Method not allowed for this route" }, 405, origin);
    } catch {
      // 보안 점검 ③: 노션 오류 시 토큰·내부 키·상세 메시지 노출 금지
      return jsonResponse({ error: "Upstream service unavailable" }, 502, origin);
    }
  },
};
