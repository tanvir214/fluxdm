const DEFAULT_CONFIG = {
  port: 47291,
  token: "",
  interceptDownloads: false,
};

const tabMedia = new Map(); // tabId -> Map<url, { url, fileName, isHls, contentType, size, tabUrl, detectedAt }>

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  return { ...DEFAULT_CONFIG, ...stored };
}

function getBaseUrl(config) {
  return `http://127.0.0.1:${config.port || 47291}`;
}

async function getCookieHeader(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    if (!cookies || cookies.length === 0) return "";
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  } catch {
    return "";
  }
}

function guessNameFromUrl(rawUrl, isHls) {
  try {
    const u = new URL(rawUrl);
    const segs = u.pathname.split("/").filter(Boolean);
    const last = decodeURIComponent(segs[segs.length - 1] || (isHls ? "stream.mp4" : "download.bin"));
    if (isHls) {
      return last.replace(/\.m3u8?$/i, "") + ".mp4";
    }
    return last;
  } catch {
    return isHls ? "stream.mp4" : "download.bin";
  }
}

function updateBadge(tabId) {
  const map = tabMedia.get(tabId);
  const count = map ? map.size : 0;
  chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : "" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#0ea5e9" }).catch(() => {});
}

// Clear sniffed media when a tab navigates to a new top-level page.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabMedia.delete(tabId);
    updateBadge(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

// Sniff HLS (.m3u8) playlists and direct video/audio streams per tab.
chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;

    const url = details.url;
    if (!url.startsWith("http://") && !url.startsWith("https://")) return;

    const headers = details.responseHeaders || [];
    const ctHeader = headers.find((h) => h.name.toLowerCase() === "content-type");
    const clHeader = headers.find((h) => h.name.toLowerCase() === "content-length");
    const contentType = (ctHeader?.value || "").split(";")[0].trim().toLowerCase();
    const contentLength = clHeader ? parseInt(clHeader.value, 10) : null;

    const urlLower = url.toLowerCase().split("?")[0];
    const isHls =
      urlLower.endsWith(".m3u8") ||
      contentType.includes("mpegurl") ||
      contentType.includes("x-mpegurl");

    const isDirectMedia =
      !isHls &&
      (contentType.startsWith("video/") || contentType.startsWith("audio/")) &&
      !urlLower.endsWith(".ts") &&
      !urlLower.endsWith(".m4s") &&
      (contentLength === null || contentLength > 500 * 1024);

    if (!isHls && !isDirectMedia) return;

    if (!tabMedia.has(details.tabId)) {
      tabMedia.set(details.tabId, new Map());
    }
    const map = tabMedia.get(details.tabId);
    if (!map.has(url)) {
      map.set(url, {
        url,
        fileName: guessNameFromUrl(url, isHls),
        isHls,
        contentType,
        size: Number.isFinite(contentLength) ? contentLength : null,
        referer: details.initiator || "",
        detectedAt: Date.now(),
      });
      // Cap list per tab at 25 items.
      if (map.size > 25) {
        const firstKey = map.keys().next().value;
        map.delete(firstKey);
      }
      updateBadge(details.tabId);
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"],
);

async function sendToFluxDM(payload) {
  const config = await getConfig();
  if (!config.token) {
    return {
      ok: false,
      error: "Missing pairing token. Copy it from FluxDM Settings and paste it in this popup.",
    };
  }
  const endpoint = payload.isHls ? "/api/add-hls" : "/api/add";
  try {
    const res = await fetch(`${getBaseUrl(config)}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-FluxDM-Token": config.token,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "FluxDM is not running (could not reach 127.0.0.1)." };
  }
}

// Optional automatic download interception.
chrome.downloads.onCreated.addListener(async (downloadItem) => {
  const config = await getConfig();
  if (!config.interceptDownloads || !config.token) return;

  const url = downloadItem.finalUrl || downloadItem.url;
  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return;
  if (url.startsWith("blob:") || url.startsWith("data:")) return;

  const cookies = await getCookieHeader(url);
  const fileName = downloadItem.filename
    ? downloadItem.filename.split(/[\\/]/).pop()
    : undefined;

  const result = await sendToFluxDM({
    url,
    fileName,
    referer: downloadItem.referrer || undefined,
    userAgent: navigator.userAgent,
    cookies: cookies || undefined,
    startImmediately: true,
  });

  if (result.ok) {
    chrome.downloads.cancel(downloadItem.id).catch(() => {});
    chrome.downloads.erase({ id: downloadItem.id }).catch(() => {});
  }
});

// Messages from popup.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "GET_MEDIA") {
      const map = tabMedia.get(msg.tabId);
      const list = map ? Array.from(map.values()).reverse() : [];
      sendResponse({ ok: true, items: list });
      return;
    }

    if (msg.type === "SEND_ITEM") {
      const cookies = await getCookieHeader(msg.url);
      let fileName = msg.fileName;
      if (msg.tabTitle && msg.isHls) {
        const cleanTitle = msg.tabTitle.replace(/[<>:"/\\|?*]+/g, "_").trim().slice(0, 100);
        if (cleanTitle) fileName = `${cleanTitle}.mp4`;
      }
      const res = await sendToFluxDM({
        url: msg.url,
        fileName,
        referer: msg.referer || msg.tabUrl || undefined,
        userAgent: navigator.userAgent,
        cookies: cookies || undefined,
        isHls: Boolean(msg.isHls),
        startImmediately: true,
      });
      sendResponse(res);
      return;
    }

    if (msg.type === "PING") {
      const config = await getConfig();
      try {
        const r = await fetch(`${getBaseUrl(config)}/api/ping`);
        const d = await r.json();
        sendResponse({ ok: Boolean(d.ok), version: d.version });
      } catch {
        sendResponse({ ok: false });
      }
      return;
    }

    sendResponse({ ok: false, error: "Unknown message" });
  })();
  return true;
});
