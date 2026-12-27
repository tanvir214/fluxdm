(() => {
  if (window.__fluxdmInjected) return;
  window.__fluxdmInjected = true;

  let enabled = true;
  let activeVideo = null;
  let hideTimer = null;
  let dismissedFor = new WeakSet();
  let dropdownOpen = false;
  const probeCache = new Map(); // normalizedUrl -> { ts, opts }

  function cleanVideoUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.hostname.includes("youtube.com") && u.pathname === "/watch") {
        const v = u.searchParams.get("v");
        if (v) return `https://www.youtube.com/watch?v=${v}`;
      }
      return rawUrl;
    } catch {
      return rawUrl;
    }
  }

  chrome.storage.local.get({ showVideoButton: true }, (res) => {
    enabled = Boolean(res.showVideoButton);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.showVideoButton) {
      enabled = Boolean(changes.showVideoButton.newValue);
      if (!enabled) hideOverlay();
    }
  });

  // Shadow DOM host keeps FluxDM button isolated from website CSS.
  const host = document.createElement("div");
  host.id = "fluxdm-floating-host";
  host.style.cssText =
    "position:fixed;z-index:2147483646;pointer-events:none;top:0;left:0;display:none;";
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    .wrap {
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      font-size: 12px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(11, 15, 23, 0.94);
      color: #e2e8f0;
      border: 1px solid rgba(56, 189, 248, 0.45);
      border-radius: 7px;
      padding: 5px 8px 5px 9px;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
      cursor: pointer;
      user-select: none;
      backdrop-filter: blur(8px);
      transition: background 0.15s, border-color 0.15s;
    }
    .pill:hover {
      background: rgba(17, 25, 38, 0.98);
      border-color: rgba(56, 189, 248, 0.85);
    }
    .icon {
      width: 14px;
      height: 14px;
      color: #38bdf8;
      flex-shrink: 0;
    }
    .label {
      font-weight: 600;
      font-size: 11px;
      white-space: nowrap;
    }
    .close {
      margin-left: 2px;
      padding: 0 3px;
      border-radius: 4px;
      color: #94a3b8;
      font-size: 13px;
      line-height: 1;
      border: none;
      background: transparent;
      cursor: pointer;
    }
    .close:hover {
      color: #f8fafc;
      background: rgba(255, 255, 255, 0.12);
    }
    .menu {
      margin-top: 5px;
      min-width: 220px;
      max-width: 300px;
      background: rgba(13, 18, 28, 0.97);
      border: 1px solid #26344d;
      border-radius: 8px;
      padding: 4px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      display: none;
      flex-direction: column;
      gap: 2px;
      max-height: 220px;
      overflow-y: auto;
    }
    .menu.open {
      display: flex;
    }
    .menu-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: #e2e8f0;
      text-align: left;
      cursor: pointer;
      font-size: 11px;
    }
    .menu-item:hover {
      background: rgba(56, 189, 248, 0.14);
    }
    .menu-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .badge {
      background: rgba(56, 189, 248, 0.18);
      color: #38bdf8;
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 4px;
      padding: 1px 4px;
      font-size: 9px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .status {
      padding: 6px 8px;
      color: #94a3b8;
      font-size: 11px;
    }
  `;

  const wrap = document.createElement("div");
  wrap.className = "wrap";

  const pill = document.createElement("div");
  pill.className = "pill";
  pill.innerHTML = `
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 3v12"></path>
      <path d="m7 10 5 5 5-5"></path>
      <path d="M5 21h14"></path>
    </svg>
    <span class="label" id="lbl">Download with FluxDM</span>
    <button class="close" id="cls" title="Hide for this video">×</button>
  `;

  const menu = document.createElement("div");
  menu.className = "menu";

  wrap.appendChild(pill);
  wrap.appendChild(menu);
  shadow.appendChild(style);
  shadow.appendChild(wrap);

  const labelEl = shadow.getElementById("lbl");
  const closeEl = shadow.getElementById("cls");

  function ensureMounted() {
    if (!host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function positionOver(video) {
    const rect = video.getBoundingClientRect();
    if (
      rect.width < 200 ||
      rect.height < 120 ||
      rect.bottom < 0 ||
      rect.right < 0 ||
      rect.top > window.innerHeight ||
      rect.left > window.innerWidth
    ) {
      hideOverlay();
      return;
    }
    ensureMounted();
    host.style.display = "block";
    const rightGap = Math.max(8, window.innerWidth - rect.right + 10);
    const topPos = Math.max(8, rect.top + 10);
    host.style.top = `${topPos}px`;
    host.style.left = "auto";
    host.style.right = `${rightGap}px`;
  }

  function hideOverlay() {
    dropdownOpen = false;
    menu.classList.remove("open");
    host.style.display = "none";
    activeVideo = null;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!dropdownOpen) hideOverlay();
    }, 350);
  }

  function isVideoSitePage(rawUrl) {
    const low = String(rawUrl || "").toLowerCase();
    const patterns = [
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
    ];
    return patterns.some((p) => low.includes(p));
  }

  function sendSelected(item) {
    labelEl.textContent = "Sending...";
    chrome.runtime.sendMessage(
      {
        type: "SEND_ITEM",
        url: item.url,
        fileName: item.fileName,
        isHls: Boolean(item.isHls),
        isYtdlp: Boolean(item.isYtdlp),
        ytdlpFormat: item.ytdlpFormat || undefined,
        referer: item.referer || window.location.href,
        tabUrl: window.location.href,
        tabTitle: document.title,
      },
      (res) => {
        if (res && res.ok) {
          labelEl.textContent = "Sent to FluxDM!";
        } else {
          labelEl.textContent = res?.error?.includes("Offline") || res?.error?.includes("running")
            ? "FluxDM Offline"
            : "Error sending";
        }
        menu.classList.remove("open");
        dropdownOpen = false;
        setTimeout(() => {
          labelEl.textContent = "Download with FluxDM";
        }, 2200);
      },
    );
  }

  function getDirectVideoSrc(video) {
    if (!video) return null;
    const src = video.currentSrc || video.src;
    if (src && (src.startsWith("http://") || src.startsWith("https://"))) {
      return {
        url: src,
        fileName:
          (document.title || "video")
            .replace(/[<>:"/\\|?*]+/g, "_")
            .trim()
            .slice(0, 100) + ".mp4",
        isHls: src.toLowerCase().split("?")[0].endsWith(".m3u8"),
        size: null,
      };
    }
    return null;
  }

  closeEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (activeVideo) dismissedFor.add(activeVideo);
    hideOverlay();
  });

  function renderMenuItems(list) {
    menu.innerHTML = "";
    for (const c of list) {
      const btn = document.createElement("button");
      btn.className = "menu-item";
      const nameSpan = document.createElement("span");
      nameSpan.className = "menu-name";
      nameSpan.textContent = c.label || c.fileName || "stream";
      nameSpan.title = c.url;
      btn.appendChild(nameSpan);

      const tag = document.createElement("span");
      tag.className = "badge";
      tag.textContent = c.badge || (c.isYtdlp ? "YT" : c.isHls ? "HLS" : formatBytes(c.size) || "MEDIA");
      btn.appendChild(tag);

      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        sendSelected(c);
      });
      menu.appendChild(btn);
    }
  }

  pill.addEventListener("click", (e) => {
    if (e.target === closeEl) return;
    e.stopPropagation();

    if (dropdownOpen) {
      dropdownOpen = false;
      menu.classList.remove("open");
      return;
    }

    const pageUrl = window.location.href;

    // On YouTube & supported video sites, fetch real quality options + sizes directly (IDM-style)!
    if (isVideoSitePage(pageUrl)) {
      const targetUrl = cleanVideoUrl(pageUrl);
      const cleanTitle = (document.title || "video")
        .replace(/\s*-\s*YouTube$/i, "")
        .replace(/[<>:"/\\|?*]+/g, "_")
        .trim()
        .slice(0, 100);
      const baseName = `${cleanTitle || "video"}.mp4`;

      const fallbackPresets = (note) => {
        menu.innerHTML = "";
        if (note) {
          const n = document.createElement("div");
          n.className = "status";
          n.style.color = "#f59e0b";
          n.textContent = note;
          menu.appendChild(n);
        }
        const list = [
          { url: targetUrl, fileName: baseName, label: "Best Quality · MP4", badge: "HD", isYtdlp: true, ytdlpFormat: "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b" },
          { url: targetUrl, fileName: baseName, label: "1080p HD · MP4", badge: "MP4", isYtdlp: true, ytdlpFormat: "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/bv*+ba/b" },
          { url: targetUrl, fileName: baseName, label: "720p HD · MP4", badge: "MP4", isYtdlp: true, ytdlpFormat: "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/bv*+ba/b" },
          { url: targetUrl, fileName: baseName, label: "480p · MP4", badge: "MP4", isYtdlp: true, ytdlpFormat: "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/bv*[height<=480]+ba/bv*+ba/b" },
          { url: targetUrl, fileName: baseName.replace(/\.mp4$/i, ".mp3"), label: "Audio Only · MP3", badge: "MP3", isYtdlp: true, ytdlpFormat: "audio:mp3" },
        ];
        for (const c of list) {
          const btn = document.createElement("button");
          btn.className = "menu-item";
          const nameSpan = document.createElement("span");
          nameSpan.className = "menu-name";
          nameSpan.textContent = c.label;
          btn.appendChild(nameSpan);
          const tag = document.createElement("span");
          tag.className = "badge";
          tag.textContent = c.badge;
          btn.appendChild(tag);
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            sendSelected(c);
          });
          menu.appendChild(btn);
        }
      };

      // Serve immediately from in-memory cache if available (< 5 min old).
      const cached = probeCache.get(targetUrl);
      if (cached && Date.now() - cached.ts < 300_000) {
        renderMenuItems(cached.opts);
        dropdownOpen = true;
        menu.classList.add("open");
        return;
      }

      menu.innerHTML = `<div class="status">Loading quality options...</div>`;
      dropdownOpen = true;
      menu.classList.add("open");

      let settled = false;
      const safetyTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        fallbackPresets("Quick presets (FluxDM probe slow/offline):");
      }, 10000);

      try {
        chrome.runtime.sendMessage(
          { type: "PROBE_VIDEO", url: targetUrl, referer: pageUrl },
          (probeRes) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);

            if (chrome.runtime.lastError) {
              fallbackPresets("Refresh this tab or reopen FluxDM:");
              return;
            }
            if (
              probeRes &&
              probeRes.ok &&
              probeRes.data &&
              Array.isArray(probeRes.data.hlsVariants) &&
              probeRes.data.hlsVariants.length > 0
            ) {
              const fileTitle = probeRes.data.fileName || baseName;
              const opts = probeRes.data.hlsVariants.map((v) => ({
                url: targetUrl,
                fileName: v.url === "audio:mp3" ? fileTitle.replace(/\.mp4$/i, ".mp3") : fileTitle,
                label: v.label,
                badge: v.url === "audio:mp3" ? "MP3" : "MP4",
                isHls: false,
                isYtdlp: true,
                ytdlpFormat: v.url,
              }));
              probeCache.set(targetUrl, { ts: Date.now(), opts });
              renderMenuItems(opts);
            } else {
              const msg = probeRes?.error ? `${probeRes.error}` : "Quick presets:";
              fallbackPresets(msg);
            }
          },
        );
      } catch {
        settled = true;
        clearTimeout(safetyTimer);
        menu.innerHTML = `<div class="status" style="color:#f59e0b">Extension updated — please refresh this tab.</div>`;
      }
      return;
    }

    chrome.runtime.sendMessage({ type: "GET_MEDIA" }, (res) => {
      const candidates = [];
      const seen = new Set();

      if (res && Array.isArray(res.items)) {
        for (const it of res.items) {
          if (!seen.has(it.url)) {
            seen.add(it.url);
            candidates.push(it);
          }
        }
      }
      const direct = getDirectVideoSrc(activeVideo);
      if (direct && !seen.has(direct.url)) {
        candidates.unshift(direct);
      }

      if (candidates.length === 0) {
        labelEl.textContent = "No stream detected yet";
        setTimeout(() => {
          labelEl.textContent = "Download with FluxDM";
        }, 2000);
        return;
      }

      if (candidates.length === 1) {
        sendSelected(candidates[0]);
        return;
      }

      renderMenuItems(candidates);
      dropdownOpen = true;
      menu.classList.add("open");
    });
  });

  wrap.addEventListener("mouseenter", () => {
    clearTimeout(hideTimer);
  });
  wrap.addEventListener("mouseleave", () => {
    scheduleHide();
  });

  document.addEventListener(
    "mouseover",
    (e) => {
      if (!enabled) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const video = target.tagName === "VIDEO" ? target : target.closest("video");
      if (!video || dismissedFor.has(video)) return;
      clearTimeout(hideTimer);
      activeVideo = video;
      positionOver(video);
    },
    true,
  );

  // Throttled mousemove check using live HTMLCollection (near-zero CPU on pages without <video>).
  let lastMouseCheck = 0;
  document.addEventListener(
    "mousemove",
    (e) => {
      if (!enabled) return;
      const now = Date.now();
      if (now - lastMouseCheck < 100) return;
      lastMouseCheck = now;
      if (host.contains(e.target)) return;
      const videos = document.getElementsByTagName("video");
      if (videos.length === 0) return;
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        if (dismissedFor.has(v)) continue;
        const r = v.getBoundingClientRect();
        if (
          r.width >= 200 &&
          r.height >= 120 &&
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        ) {
          clearTimeout(hideTimer);
          activeVideo = v;
          positionOver(v);
          return;
        }
      }
      if (activeVideo && !dropdownOpen) scheduleHide();
    },
    { passive: true },
  );

  window.addEventListener(
    "scroll",
    () => {
      if (activeVideo) positionOver(activeVideo);
    },
    { passive: true },
  );

  window.addEventListener("resize", () => {
    if (activeVideo) positionOver(activeVideo);
  });
})();
