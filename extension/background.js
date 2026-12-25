const DEFAULT_EXTENSIONS =
  "zip, rar, 7z, tar, gz, bz2, xz, zst, iso, exe, msi, dmg, deb, rpm, apk, appimage, mp4, mkv, avi, mov, webm, m4v, mp3, flac, wav, aac, ogg, m4a, pdf, epub, doc, docx, xls, xlsx, ppt, pptx";

const DEFAULT_CONFIG = {
  port: 47291,
  token: "",
  interceptDownloads: false,
  showVideoButton: true,
  filterByExtension: true,
  allowedExtensions: DEFAULT_EXTENSIONS,
  excludedDomains: "localhost, 127.0.0.1",
  minSizeKb: 0,
};

const tabMedia = new Map(); // tabId -> Map<url, MediaEntry>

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

function parseList(raw) {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
}

function getExtension(urlOrName) {
  if (!urlOrName) return "";
  try {
    const clean = urlOrName.split("?")[0].split("#")[0];
    const last = clean.split(/[\\/]/).pop() || "";
    const dot = last.lastIndexOf(".");
    if (dot <= 0 || dot === last.length - 1) return "";
    return last.slice(dot + 1).toLowerCase();
  } catch {
    return "";
  }
}

function hostnameOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isDomainExcluded(url, referrer, excludedRaw) {
  const excluded = parseList(excludedRaw);
  if (excluded.length === 0) return false;
  const hosts = [hostnameOf(url), hostnameOf(referrer)].filter(Boolean);
  return hosts.some((h) => excluded.some((ex) => h === ex || h.endsWith(`.${ex}`)));
}

function shouldIntercept(downloadItem, config) {
  const url = downloadItem.finalUrl || downloadItem.url;
  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return false;
  if (url.startsWith("blob:") || url.startsWith("data:")) return false;

  if (isDomainExcluded(url, downloadItem.referrer || "", config.excludedDomains)) {
    return false;
  }

  const minBytes = Math.max(0, Number(config.minSizeKb) || 0) * 1024;
  if (minBytes > 0 && downloadItem.totalBytes > 0 && downloadItem.totalBytes < minBytes) {
    return false;
  }

  if (config.filterByExtension) {
    const allowed = new Set(parseList(config.allowedExtensions));
    if (allowed.size > 0) {
      const extFromFile = getExtension(downloadItem.filename || "");
      const extFromUrl = getExtension(url);
      const ext = extFromFile || extFromUrl;
      if (!ext || !allowed.has(ext)) {
        return false;
      }
    }
  }

  return true;
}

function isHlsUrl(rawUrl) {
  if (!rawUrl) return false;
  const clean = rawUrl.toLowerCase().split("?")[0];
  return clean.endsWith(".m3u8") || clean.endsWith(".m3u");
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

// Create right-click context menus cleanly on install / startup.
function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "fluxdm-download-target",
      title: "Download with FluxDM",
      contexts: ["link", "video", "audio", "image"],
    });
    chrome.contextMenus.create({
      id: "fluxdm-download-page-media",
      title: "Grab detected video stream with FluxDM",
      contexts: ["page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(registerContextMenus);
chrome.runtime.onStartup.addListener(registerContextMenus);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "fluxdm-download-target") {
    const targetUrl = info.linkUrl || info.srcUrl;
    if (!targetUrl || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
      return;
    }
    const isHls = isHlsUrl(targetUrl);
    const cookies = await getCookieHeader(targetUrl);
    let fileName = guessNameFromUrl(targetUrl, isHls);
    if (isHls && tab?.title) {
      const clean = tab.title.replace(/[<>:"/\\|?*]+/g, "_").trim().slice(0, 100);
      if (clean) fileName = `${clean}.mp4`;
    }
    await sendToFluxDM({
      url: targetUrl,
      fileName,
      referer: info.pageUrl || tab?.url || undefined,
      userAgent: navigator.userAgent,
      cookies: cookies || undefined,
      isHls,
      startImmediately: true,
    });
    return;
  }

  if (info.menuItemId === "fluxdm-download-page-media" && tab?.id >= 0) {
    const map = tabMedia.get(tab.id);
    if (!map || map.size === 0) return;
    const list = Array.from(map.values()).reverse();
    // Prefer HLS playlists first, else newest detected media.
    const best = list.find((m) => m.isHls) || list[0];
    const cookies = await getCookieHeader(best.url);
    let fileName = best.fileName;
    if (best.isHls && tab.title) {
      const clean = tab.title.replace(/[<>:"/\\|?*]+/g, "_").trim().slice(0, 100);
      if (clean) fileName = `${clean}.mp4`;
    }
    await sendToFluxDM({
      url: best.url,
      fileName,
      referer: best.referer || tab.url || undefined,
      userAgent: navigator.userAgent,
      cookies: cookies || undefined,
      isHls: Boolean(best.isHls),
      startImmediately: true,
    });
  }
});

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
      urlLower.endsWith(".m3u") ||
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
      error: "Missing pairing token. Copy it from FluxDM Settings and paste it in the extension popup.",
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

// Optional automatic download interception with extension, domain, and size filters.
chrome.downloads.onCreated.addListener(async (downloadItem) => {
  const config = await getConfig();
  if (!config.interceptDownloads || !config.token) return;
  if (!shouldIntercept(downloadItem, config)) return;

  const url = downloadItem.finalUrl || downloadItem.url;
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
    isHls: isHlsUrl(url),
    startImmediately: true,
  });

  if (result.ok) {
    chrome.downloads.cancel(downloadItem.id).catch(() => {});
    chrome.downloads.erase({ id: downloadItem.id }).catch(() => {});
  }
});

// Messages from popup and floating video content script.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const targetTabId = typeof msg.tabId === "number" ? msg.tabId : sender?.tab?.id;

    if (msg.type === "GET_MEDIA") {
      const map = targetTabId >= 0 ? tabMedia.get(targetTabId) : null;
      const list = map ? Array.from(map.values()).reverse() : [];
      sendResponse({ ok: true, items: list });
      return;
    }

    if (msg.type === "SEND_ITEM") {
      const url = msg.url;
      if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
        sendResponse({ ok: false, error: "Invalid URL" });
        return;
      }
      const isHls = Boolean(msg.isHls) || isHlsUrl(url);
      const cookies = await getCookieHeader(url);
      let fileName = msg.fileName || guessNameFromUrl(url, isHls);
      const title = msg.tabTitle || sender?.tab?.title || "";
      if (title && isHls) {
        const cleanTitle = title.replace(/[<>:"/\\|?*]+/g, "_").trim().slice(0, 100);
        if (cleanTitle) fileName = `${cleanTitle}.mp4`;
      }
      const res = await sendToFluxDM({
        url,
        fileName,
        referer: msg.referer || msg.tabUrl || sender?.tab?.url || undefined,
        userAgent: navigator.userAgent,
        cookies: cookies || undefined,
        isHls,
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
