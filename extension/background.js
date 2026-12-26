const DEFAULT_EXTENSIONS =
  "zip, rar, 7z, tar, gz, bz2, xz, zst, iso, exe, msi, dmg, deb, rpm, apk, appimage, mp4, mkv, avi, mov, webm, m4v, mp3, flac, wav, aac, ogg, m4a, pdf, epub, doc, docx, xls, xlsx, ppt, pptx";

const DEFAULT_CONFIG = {
  port: 47291,
  token: "",
  interceptDownloads: true,
  askBeforeDownload: true,
  showVideoButton: true,
  filterByExtension: true,
  allowedExtensions: DEFAULT_EXTENSIONS,
  excludedDomains: "localhost, 127.0.0.1",
  minSizeKb: 0,
};

const tabMedia = new Map(); // tabId -> Map<url, MediaEntry>
const handledDownloads = new Set(); // downloadItem.id already processed

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  return { ...DEFAULT_CONFIG, ...stored };
}

function getBaseUrl(config) {
  return `http://127.0.0.1:${config.port || 47291}`;
}

async function autoPair(force = false) {
  const config = await getConfig();
  if (config.token && !force) {
    return config.token;
  }
  try {
    const res = await fetch(`${getBaseUrl(config)}/api/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return "";
    const data = await res.json();
    if (data && data.ok && data.token) {
      await chrome.storage.local.set({ token: data.token });
      return data.token;
    }
  } catch {
    // FluxDM not running yet
  }
  return "";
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

// Exports cookies in standard Netscape cookies.txt format for yt-dlp.
async function exportNetscapeCookies(targetUrl) {
  try {
    const list = [];
    const seen = new Set();
    const pushAll = (arr) => {
      for (const c of arr || []) {
        const key = `${c.domain}|${c.path}|${c.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(c);
      }
    };

    const low = String(targetUrl || "").toLowerCase();
    if (low.includes("youtube.com") || low.includes("youtu.be")) {
      pushAll(await chrome.cookies.getAll({ domain: "youtube.com" }));
      pushAll(await chrome.cookies.getAll({ domain: "google.com" }));
    } else {
      pushAll(await chrome.cookies.getAll({ url: targetUrl }));
    }

    if (list.length === 0) return "";
    const lines = ["# Netscape HTTP Cookie File"];
    for (const c of list) {
      const domain = c.domain || "";
      const includeSub = domain.startsWith(".") ? "TRUE" : "FALSE";
      const path = c.path || "/";
      const secure = c.secure ? "TRUE" : "FALSE";
      const expiry = c.expirationDate ? Math.floor(c.expirationDate) : 0;
      const name = String(c.name || "").replace(/[\t\r\n]/g, "");
      const value = String(c.value || "").replace(/[\t\r\n]/g, "");
      lines.push(`${domain}\t${includeSub}\t${path}\t${secure}\t${expiry}\t${name}\t${value}`);
    }
    return lines.join("\n") + "\n";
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
      // Only reject when we actually know the extension and it's not allowed.
      if (ext && !allowed.has(ext)) {
        return false;
      }
      if (!ext) {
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

function trimFilename(raw, maxLen = 100) {
  const name = String(raw || "download.bin").replace(/[<>:"/\\|?*]+/g, "_").trim();
  if (name.length <= maxLen) return name;
  const dot = name.lastIndexOf(".");
  if (dot > 0 && name.length - dot <= 12) {
    const ext = name.slice(dot);
    return name.slice(0, Math.max(1, maxLen - ext.length)).trim() + ext;
  }
  return name.slice(0, maxLen).trim();
}

function guessNameFromUrl(rawUrl, isHls) {
  try {
    const u = new URL(rawUrl);
    const segs = u.pathname.split("/").filter(Boolean);
    const last = decodeURIComponent(segs[segs.length - 1] || (isHls ? "stream.mp4" : "download.bin"));
    if (isHls) {
      return trimFilename(last.replace(/\.m3u8?$/i, "") + ".mp4");
    }
    return trimFilename(last);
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

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "fluxdm-download-target",
      title: "Download with FluxDM",
      contexts: ["link", "video", "audio", "image"],
    });
    chrome.contextMenus.create({
      id: "fluxdm-download-selected",
      title: "Download selected links with FluxDM",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: "fluxdm-download-all",
      title: "Download all links on page with FluxDM",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: "fluxdm-download-page-media",
      title: "Grab detected video stream with FluxDM",
      contexts: ["page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  void autoPair(false);
});
chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
  void autoPair(false);
});

async function sendToFluxDM(payload, allowRetryPair = true) {
  const config = await getConfig();
  let token = config.token;
  if (!token) {
    token = await autoPair(true);
  }
  if (!token) {
    return { ok: false, error: "FluxDM is not running (could not auto-pair on 127.0.0.1)." };
  }

  const endpoint = payload.isHls ? "/api/add-hls" : "/api/add";
  try {
    const res = await fetch(`${getBaseUrl(config)}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-FluxDM-Token": token,
      },
      body: JSON.stringify(payload),
    });
    // If token was regenerated in FluxDM Settings, automatically re-pair once and retry!
    if (res.status === 401 && allowRetryPair) {
      const fresh = await autoPair(true);
      if (fresh) {
        return sendToFluxDM(payload, false);
      }
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "FluxDM is not running (could not reach 127.0.0.1)." };
  }
}

// Intercept using onDeterminingFilename so Content-Disposition filename is known,
// pause IMMEDIATELY so the browser doesn't download alongside FluxDM, then cancel+erase on success
// (or resume seamlessly if FluxDM is offline!).
chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  // Always let Chrome proceed with its suggested filename decision without blocking UI.
  suggest();

  if (handledDownloads.has(downloadItem.id)) return;
  const url = downloadItem.finalUrl || downloadItem.url;
  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return;

  // Pause synchronously if possible right away to prevent duplicate browser progress.
  (async () => {
    const config = await getConfig();
    if (!config.interceptDownloads) return;
    if (!shouldIntercept(downloadItem, config)) return;
    if (handledDownloads.has(downloadItem.id)) return;
    handledDownloads.add(downloadItem.id);

    // Pause browser download immediately while handing off to FluxDM.
    await chrome.downloads.pause(downloadItem.id).catch(() => {});

    const cookies = await getCookieHeader(url);
    const rawName = downloadItem.filename
      ? downloadItem.filename.split(/[\\/]/).pop()
      : undefined;
    const fileName = rawName ? trimFilename(rawName) : undefined;

    const result = await sendToFluxDM({
      url,
      fileName,
      referer: downloadItem.referrer || undefined,
      userAgent: navigator.userAgent,
      cookies: cookies || undefined,
      isHls: isHlsUrl(url),
      startImmediately: true,
      confirm: Boolean(config.askBeforeDownload),
    });

    if (result.ok) {
      await chrome.downloads.cancel(downloadItem.id).catch(() => {});
      await chrome.downloads.erase({ id: downloadItem.id }).catch(() => {});
    } else {
      // FluxDM offline or rejected — resume browser download so nothing is lost.
      await chrome.downloads.resume(downloadItem.id).catch(() => {});
    }

    setTimeout(() => handledDownloads.delete(downloadItem.id), 30_000);
  })();
});

async function probeInFluxDM(url, referer, cookies, allowRetryPair = true) {
  const config = await getConfig();
  let token = config.token;
  if (!token) token = await autoPair(true);
  if (!token) return { ok: false, error: "FluxDM is offline. Please open FluxDM." };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(`${getBaseUrl(config)}/api/probe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-FluxDM-Token": token,
      },
      body: JSON.stringify({
        url,
        referer: referer || undefined,
        userAgent: navigator.userAgent,
        cookies: cookies || undefined,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.status === 401 && allowRetryPair) {
      const fresh = await autoPair(true);
      if (fresh) return probeInFluxDM(url, referer, cookies, false);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `HTTP ${res.status}` };
    return { ok: true, data };
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === "AbortError") {
      return { ok: false, error: "Probe timed out." };
    }
    return { ok: false, error: "FluxDM is offline. Please open FluxDM." };
  }
}

async function sendBatchToFluxDM(payload, allowRetryPair = true) {
  const config = await getConfig();
  let token = config.token;
  if (!token) token = await autoPair(true);
  if (!token) return { ok: false, error: "FluxDM is offline" };
  try {
    const res = await fetch(`${getBaseUrl(config)}/api/add-batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-FluxDM-Token": token,
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 401 && allowRetryPair) {
      const fresh = await autoPair(true);
      if (fresh) return sendBatchToFluxDM(payload, false);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `HTTP ${res.status}` };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "FluxDM is offline" };
  }
}

async function collectLinksFromTab(tabId, onlySelected) {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    args: [onlySelected],
    func: (selectedOnly) => {
      const seen = new Set();
      const out = [];
      const add = (href, label) => {
        if (!href) return;
        let url;
        try {
          url = new URL(href, window.location.href).href;
        } catch {
          return;
        }
        if (!url.startsWith("http://") && !url.startsWith("https://")) return;
        if (seen.has(url)) return;
        seen.add(url);
        const cleanLabel = String(label || "").trim().replace(/\s+/g, " ").slice(0, 100);
        out.push({
          url,
          fileName: cleanLabel && /\.[a-z0-9]{2,5}$/i.test(cleanLabel) ? cleanLabel : undefined,
          referer: window.location.href,
        });
      };

      if (selectedOnly) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          for (let i = 0; i < sel.rangeCount; i++) {
            const range = sel.getRangeAt(i);
            const anchors = document.querySelectorAll("a[href]");
            for (const a of anchors) {
              try {
                if (range.intersectsNode(a)) {
                  add(a.href, a.textContent);
                }
              } catch {
                // ignore
              }
            }
          }
          // Also capture plain-text URLs highlighted by the user.
          const text = sel.toString();
          const urlMatches = text.match(/https?:\/\/[^\s"'<>]+/gi) || [];
          for (const m of urlMatches) {
            add(m.replace(/[),.;]+$/, ""), "");
          }
        }
      } else {
        const anchors = document.querySelectorAll("a[href]");
        for (const a of anchors) {
          add(a.href, a.textContent);
          if (out.length >= 250) break;
        }
      }
      return out;
    },
  });
  return results?.[0]?.result || [];
}

// Right-click context menus.
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (
    (info.menuItemId === "fluxdm-download-selected" || info.menuItemId === "fluxdm-download-all") &&
    tab?.id >= 0
  ) {
    const onlySelected = info.menuItemId === "fluxdm-download-selected";
    const items = await collectLinksFromTab(tab.id, onlySelected).catch(() => []);
    if (!items || items.length === 0) return;
    const cookies = tab.url ? await getCookieHeader(tab.url) : "";
    await sendBatchToFluxDM({
      items,
      pageUrl: tab.url || undefined,
      cookies: cookies || undefined,
      userAgent: navigator.userAgent,
    });
    return;
  }
  if (info.menuItemId === "fluxdm-download-target") {
    const targetUrl = info.linkUrl || info.srcUrl;
    if (!targetUrl || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) {
      return;
    }
    const isHls = isHlsUrl(targetUrl);
    const cookies = await getCookieHeader(targetUrl);
    let fileName = guessNameFromUrl(targetUrl, isHls);
    if (isHls && tab?.title) {
      fileName = trimFilename(tab.title + ".mp4");
    }
    const config = await getConfig();
    await sendToFluxDM({
      url: targetUrl,
      fileName,
      referer: info.pageUrl || tab?.url || undefined,
      userAgent: navigator.userAgent,
      cookies: cookies || undefined,
      isHls,
      startImmediately: true,
      confirm: Boolean(config.askBeforeDownload),
    });
    return;
  }

  if (info.menuItemId === "fluxdm-download-page-media" && tab?.id >= 0) {
    const map = tabMedia.get(tab.id);
    const config = await getConfig();
    if (!map || map.size === 0) {
      // Fall back to sending page URL to FluxDM (works for YouTube & yt-dlp sites!).
      if (tab.url && (tab.url.startsWith("http://") || tab.url.startsWith("https://"))) {
        const netscapeCookies = await exportNetscapeCookies(tab.url);
        await sendToFluxDM({
          url: tab.url,
          fileName: trimFilename((tab.title || "video").replace(/\s*-\s*YouTube$/i, "") + ".mp4"),
          referer: tab.url,
          userAgent: navigator.userAgent,
          cookies: netscapeCookies || undefined,
          isYtdlp: true,
          startImmediately: true,
          confirm: Boolean(config.askBeforeDownload),
        });
      }
      return;
    }
    const list = Array.from(map.values()).reverse();
    const best = list.find((m) => m.isHls) || list[0];
    const cookies = await getCookieHeader(best.url);
    let fileName = trimFilename(best.fileName);
    if (best.isHls && tab.title) {
      fileName = trimFilename(tab.title + ".mp4");
    }
    await sendToFluxDM({
      url: best.url,
      fileName,
      referer: best.referer || tab.url || undefined,
      userAgent: navigator.userAgent,
      cookies: cookies || undefined,
      isHls: Boolean(best.isHls),
      startImmediately: true,
      confirm: Boolean(config.askBeforeDownload),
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

// Messages from popup and floating video content script.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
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
        const isYtdlp = Boolean(msg.isYtdlp);
        const isHls = !isYtdlp && (Boolean(msg.isHls) || isHlsUrl(url));
        const cookies = isYtdlp
          ? await exportNetscapeCookies(url)
          : await getCookieHeader(url);
        let fileName = trimFilename(msg.fileName || guessNameFromUrl(url, isHls));
        const title = msg.tabTitle || sender?.tab?.title || "";
        if (title && (isHls || isYtdlp)) {
          fileName = trimFilename(title.replace(/\s*-\s*YouTube$/i, "") + ".mp4");
        }
        const config = await getConfig();
        const res = await sendToFluxDM({
          url,
          fileName,
          referer: msg.referer || msg.tabUrl || sender?.tab?.url || undefined,
          userAgent: navigator.userAgent,
          cookies: cookies || undefined,
          isHls,
          isYtdlp,
          ytdlpFormat: msg.ytdlpFormat || undefined,
          startImmediately: true,
          confirm: Boolean(config.askBeforeDownload),
        });
        sendResponse(res);
        return;
      }

      if (msg.type === "PROBE_VIDEO") {
        const netscapeCookies = await exportNetscapeCookies(msg.url);
        const res = await probeInFluxDM(
          msg.url,
          msg.referer || sender?.tab?.url,
          netscapeCookies,
        );
        sendResponse(res);
        return;
      }

      if (msg.type === "PING_AND_PAIR") {
        const config = await getConfig();
        try {
          const r = await fetch(`${getBaseUrl(config)}/api/ping`);
          const d = await r.json();
          if (d && d.ok) {
            const token = await autoPair(false);
            sendResponse({ ok: true, version: d.version, paired: Boolean(token) });
            return;
          }
        } catch {
          // offline
        }
        sendResponse({ ok: false, paired: false });
        return;
      }

      if (msg.type === "REPAIR") {
        const token = await autoPair(true);
        sendResponse({ ok: Boolean(token), token });
        return;
      }

      sendResponse({ ok: false, error: "Unknown message" });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});
