const DEFAULT_EXTENSIONS =
  "zip, rar, 7z, tar, gz, bz2, xz, zst, iso, exe, msi, dmg, deb, rpm, apk, appimage, mp4, mkv, avi, mov, webm, m4v, mp3, flac, wav, aac, ogg, m4a, pdf, epub, doc, docx, xls, xlsx, ppt, pptx";

const DEFAULT_EXCLUDED = "localhost, 127.0.0.1";

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

let toastTimer = null;
function showFeedback(text, isError = false) {
  const el = document.getElementById("feedback");
  el.textContent = text;
  el.className = `feedback${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

function isVideoSite(rawUrl) {
  const low = String(rawUrl || "").toLowerCase();
  return [
    "youtube.com/watch",
    "youtube.com/shorts/",
    "youtube.com/live/",
    "music.youtube.com/watch",
    "youtu.be/",
    "vimeo.com/",
    "tiktok.com/",
    "twitter.com/",
    "x.com/",
    "instagram.com/reel",
    "instagram.com/p/",
    "facebook.com/watch",
    "facebook.com/reel",
    "fb.watch/",
    "twitch.tv/",
    "dailymotion.com/video",
    "bilibili.com/video",
    "reddit.com/r/",
  ].some((p) => low.includes(p));
}

async function init() {
  const pill = document.getElementById("statusPill");
  const dot = document.getElementById("statusDot");
  const statusLabel = document.getElementById("statusLabel");
  const pairDot = document.getElementById("pairDot");
  const pairText = document.getElementById("pairText");
  const repairBtn = document.getElementById("repairBtn");
  const interceptToggle = document.getElementById("interceptToggle");
  const confirmToggle = document.getElementById("confirmToggle");
  const videoBtnToggle = document.getElementById("videoBtnToggle");
  const extFilterToggle = document.getElementById("extFilterToggle");
  const extInput = document.getElementById("extInput");
  const excludeInput = document.getElementById("excludeInput");
  const minSizeInput = document.getElementById("minSizeInput");
  const saveFiltersBtn = document.getElementById("saveFiltersBtn");
  const resetFiltersBtn = document.getElementById("resetFiltersBtn");
  const mediaList = document.getElementById("mediaList");
  const mediaCount = document.getElementById("mediaCount");

  const stored = await chrome.storage.local.get({
    interceptDownloads: true,
    askBeforeDownload: true,
    showVideoButton: true,
    filterByExtension: true,
    allowedExtensions: DEFAULT_EXTENSIONS,
    excludedDomains: DEFAULT_EXCLUDED,
    minSizeKb: 0,
  });

  interceptToggle.checked = Boolean(stored.interceptDownloads);
  confirmToggle.checked = Boolean(stored.askBeforeDownload);
  videoBtnToggle.checked = Boolean(stored.showVideoButton);
  extFilterToggle.checked = Boolean(stored.filterByExtension);
  extInput.value = stored.allowedExtensions;
  excludeInput.value = stored.excludedDomains;
  minSizeInput.value = String(stored.minSizeKb || 0);

  interceptToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ interceptDownloads: interceptToggle.checked });
    showFeedback(interceptToggle.checked ? "Auto-grab enabled" : "Auto-grab paused");
  });

  confirmToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ askBeforeDownload: confirmToggle.checked });
    showFeedback(
      confirmToggle.checked ? "Confirm popup enabled" : "Downloads will start immediately",
    );
  });

  videoBtnToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ showVideoButton: videoBtnToggle.checked });
    showFeedback(
      videoBtnToggle.checked ? "Floating video button enabled" : "Floating video button hidden",
    );
  });

  repairBtn.addEventListener("click", () => {
    pairText.textContent = "Pairing...";
    pairDot.className = "pair-dot";
    chrome.runtime.sendMessage({ type: "REPAIR" }, (res) => {
      if (res && res.ok) {
        pairText.textContent = "Auto-paired with desktop app";
        pairDot.className = "pair-dot ok";
        showFeedback("Re-paired with FluxDM");
      } else {
        pairText.textContent = "Open FluxDM to auto-pair";
        pairDot.className = "pair-dot warn";
        showFeedback("Could not reach FluxDM", true);
      }
    });
  });

  saveFiltersBtn.addEventListener("click", async () => {
    await chrome.storage.local.set({
      filterByExtension: extFilterToggle.checked,
      allowedExtensions: extInput.value.trim(),
      excludedDomains: excludeInput.value.trim(),
      minSizeKb: Math.max(0, parseInt(minSizeInput.value, 10) || 0),
    });
    showFeedback("Filters saved");
  });

  resetFiltersBtn.addEventListener("click", async () => {
    extFilterToggle.checked = true;
    extInput.value = DEFAULT_EXTENSIONS;
    excludeInput.value = DEFAULT_EXCLUDED;
    minSizeInput.value = "0";
    await chrome.storage.local.set({
      filterByExtension: true,
      allowedExtensions: DEFAULT_EXTENSIONS,
      excludedDomains: DEFAULT_EXCLUDED,
      minSizeKb: 0,
    });
    showFeedback("Filters reset to defaults");
  });

  // Ping and auto-pair with FluxDM desktop app.
  chrome.runtime.sendMessage({ type: "PING_AND_PAIR" }, (res) => {
    if (res && res.ok) {
      pill.className = "status-pill online";
      dot.className = "dot online";
      statusLabel.textContent = "Connected";
      pairDot.className = res.paired ? "pair-dot ok" : "pair-dot warn";
      pairText.textContent = res.paired
        ? `Paired · Desktop v${res.version || "0.8"}`
        : "Connected (pairing failed)";
    } else {
      pill.className = "status-pill offline";
      dot.className = "dot offline";
      statusLabel.textContent = "Offline";
      pairDot.className = "pair-dot warn";
      pairText.textContent = "Start FluxDM to auto-pair";
    }
  });

  // Load detected media for current active tab.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  chrome.runtime.sendMessage({ type: "GET_MEDIA", tabId: tab.id }, (res) => {
    const items = [];
    if (tab.url && isVideoSite(tab.url)) {
      const cleanTitle = (tab.title || "video")
        .replace(/\s*-\s*YouTube$/i, "")
        .replace(/[<>:"/\\|?*]+/g, "_")
        .trim()
        .slice(0, 100);
      items.push({
        url: tab.url,
        fileName: `${cleanTitle || "video"}.mp4`,
        isHls: false,
        isYtdlp: true,
        contentType: "Video site · MP4 / MP3",
        size: null,
        referer: tab.url,
      });
    }
    if (res && Array.isArray(res.items)) {
      for (const it of res.items) items.push(it);
    }
    if (items.length === 0) return;

    mediaCount.textContent = String(items.length);
    mediaCount.classList.remove("hidden");
    mediaList.innerHTML = "";

    for (const item of items) {
      const card = document.createElement("div");
      card.className = "media-item";

      const meta = document.createElement("div");
      meta.className = "media-meta";

      const name = document.createElement("div");
      name.className = "media-name";
      name.title = item.url;
      name.textContent = item.fileName;

      const sub = document.createElement("div");
      sub.className = "media-sub";

      const badge = document.createElement("span");
      if (item.isYtdlp) {
        badge.className = "badge badge-yt";
        badge.textContent = "YT";
      } else if (item.isHls) {
        badge.className = "badge badge-hls";
        badge.textContent = "HLS";
      } else {
        badge.className = "badge badge-media";
        badge.textContent = "MEDIA";
      }
      sub.appendChild(badge);

      const infoText = [item.contentType || "", formatBytes(item.size)].filter(Boolean).join(" · ");
      const infoSpan = document.createElement("span");
      infoSpan.textContent = infoText || "stream";
      sub.appendChild(infoSpan);

      meta.appendChild(name);
      meta.appendChild(sub);

      const btn = document.createElement("button");
      btn.className = "btn-primary";
      btn.textContent = "Download";
      btn.addEventListener("click", () => {
        btn.disabled = true;
        btn.textContent = "Sending...";
        chrome.runtime.sendMessage(
          {
            type: "SEND_ITEM",
            url: item.url,
            fileName: item.fileName,
            isHls: Boolean(item.isHls),
            isYtdlp: Boolean(item.isYtdlp),
            referer: item.referer || tab.url,
            tabUrl: tab.url,
            tabTitle: tab.title,
          },
          (sendRes) => {
            if (sendRes && sendRes.ok) {
              btn.textContent = "Sent ✓";
              btn.classList.add("sent");
              showFeedback(`Sent to FluxDM: ${sendRes.data?.fileName || item.fileName}`);
            } else {
              btn.disabled = false;
              btn.textContent = "Download";
              showFeedback(sendRes?.error || "Failed to send", true);
            }
          },
        );
      });

      card.appendChild(meta);
      card.appendChild(btn);
      mediaList.appendChild(card);
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
