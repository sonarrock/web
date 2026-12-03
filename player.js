document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);

  const audio        = $("radioPlayer");
  const playBtn      = $("playBtn");
  const playIcon     = $("playIcon");
  const muteBtn      = $("muteBtn");
  const muteIcon     = $("muteIcon");
  const volumeCtrl   = $("volumeControl");
  const volumeEmoji  = $("volumeEmoji");
  const trackInfo    = $("trackInfo");
  const trackArtist  = $("trackArtist");
  const stationCover = $("stationCover");
  const statusText   = $("statusText");
  const statusDot    = $("statusDot");
  const player       = $("sonarPlayer");
  const historyList  = $("historyList");
  const songToast    = $("songToast");
  const toastSong    = $("toastSong");

  if (!audio || !playBtn || !player) return;

  const STREAM_URL     = "https://giss.tv:667/sonarrock.mp3";
  const API_URL        = "https://sonarrock-api.cmrm1982.workers.dev/";
  const DEFAULT_COVER  = "https://www.sonarrock.com/attached_assets/logo_1749601460841.jpeg";
  const DEFAULT_TRACK  = "Transmitiendo rock sin payola!";
  const DEFAULT_ARTIST = "SONAR ROCK";
  const HISTORY_KEY    = "sonarrock-history";

  const META_INTERVAL   = 10000;
  const SHOW_INTERVAL   = 30000;
  const CONNECT_TIMEOUT = 15000; // espera máxima al conectar
  const STALL_TIMEOUT   = 20000; // espera máxima sin audio ya conectado
  const RETRY_DELAYS    = [1000, 2000, 4000, 8000, 15000, 30000];

  // wantsPlay = lo que quiere el oyente. Es la única fuente de verdad.
  let wantsPlay = false;
  let attempt = 0;          // invalida respuestas de intentos anteriores
  let retries = 0;
  let retryTimer = null;
  let watchdog = null;
  let metaTimer = null;
  let metaBusy = false;
  let toastTimer = null;
  let currentTrack = null;  // { title, artist, cover }
  let coverRequest = "";
  let history = [];

  const STATUS = {
    ready:        ["Listo para reproducir", ""],
    loading:      ["Conectando…", "loading"],
    live:         ["En vivo", "live"],
    buffering:    ["Cargando señal…", "buffering"],
    reconnecting: ["Reconectando…", "buffering"],
    paused:       ["Pausado", ""],
    offline:      ["Sin internet", "error"],
    error:        ["Sin conexión, reintentando…", "error"],
    blocked:      ["Toca ▶ para escuchar", ""],
  };

  function setStatus(key) {
    const [text, dot] = STATUS[key];
    if (statusText) statusText.textContent = text;
    if (statusDot) statusDot.className = `status-dot ${dot}`.trim();
  }

  function updatePlayUI() {
    if (playIcon) playIcon.textContent = wantsPlay ? "❚❚" : "▶";
    player.classList.toggle("playing", wantsPlay);
    playBtn.setAttribute("aria-label", wantsPlay ? "Pausar" : "Reproducir");
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = wantsPlay ? "playing" : "paused";
    }
  }

  // ── CONEXIÓN ───────────────────────────────────────────────
  function clearTimers() {
    clearTimeout(retryTimer);
    clearTimeout(watchdog);
    retryTimer = watchdog = null;
  }

  function armWatchdog(ms) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { watchdog = null; reconnect(); }, ms);
  }

  // Sin "await" antes de play(): iOS exige que salga directo del toque.
  function connect() {
    clearTimers();
    const id = ++attempt;
    audio.src = `${STREAM_URL}?t=${Date.now()}`;
    armWatchdog(CONNECT_TIMEOUT);
    const promise = audio.play();
    if (!promise) return;
    promise.catch(e => {
      if (id !== attempt || !wantsPlay) return;
      console.warn("Play error:", e.name);
      if (e.name === "NotAllowedError") stop("blocked");
      else if (e.name !== "AbortError") reconnect();
    });
  }

  function reconnect() {
    if (!wantsPlay || retryTimer) return;
    clearTimeout(watchdog);
    watchdog = null;

    if (navigator.onLine === false) {
      setStatus("offline"); // el evento "online" reanuda
      return;
    }

    const delay = RETRY_DELAYS[Math.min(retries, RETRY_DELAYS.length - 1)];
    retries++;
    setStatus(retries > RETRY_DELAYS.length ? "error" : "reconnecting");
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
  }

  function play() {
    if (wantsPlay) return;
    wantsPlay = true;
    retries = 0;
    updatePlayUI();
    setStatus("loading");
    connect();
    startMetaLoop();
  }

  function stop(status = "paused") {
    wantsPlay = false;
    attempt++;
    clearTimers();
    stopMetaLoop();
    audio.pause();
    audio.removeAttribute("src"); // corta la descarga del stream
    audio.load();
    updatePlayUI();
    setStatus(status);
    renderCover();
  }

  // ── EVENTOS DE AUDIO ───────────────────────────────────────
  function onAudioFlowing() {
    if (!wantsPlay) return;
    clearTimers();
    retries = 0;
    setStatus("live");
  }

  function onAudioWaiting() {
    if (!wantsPlay || retryTimer) return;
    setStatus(retries ? "reconnecting" : "buffering");
    if (!watchdog) armWatchdog(STALL_TIMEOUT);
  }

  audio.addEventListener("playing", onAudioFlowing);
  audio.addEventListener("timeupdate", () => {
    if (!audio.paused && audio.currentTime > 0 && watchdog) onAudioFlowing();
  });
  audio.addEventListener("waiting", onAudioWaiting);
  audio.addEventListener("stalled", onAudioWaiting);
  audio.addEventListener("ended", reconnect);
  audio.addEventListener("error", () => {
    if (audio.getAttribute("src")) reconnect();
  });
  // Pausa externa: llamada, audífonos desconectados, otra app
  audio.addEventListener("pause", () => {
    if (wantsPlay && audio.paused && !audio.ended && !audio.error && !retryTimer) stop();
  });

  window.addEventListener("online", () => {
    if (!wantsPlay) return;
    retries = 0;
    setStatus("reconnecting");
    connect();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !wantsPlay) return;
    if (audio.paused || audio.error || audio.ended) {
      retries = 0;
      connect();
    }
    fetchMetadata();
  });

  // Radio y Disco de la Semana nunca suenan a la vez
  const disco = $("discoAudio");
  disco?.addEventListener("play", () => { if (wantsPlay) stop(); });
  audio.addEventListener("play", () => disco?.pause());

  // ── PORTADA ────────────────────────────────────────────────
  function getLiveShowImage() {
    const d = new Date();
    if (d.getHours() < 21) return null;
    if (d.getDay() === 3) return "https://www.sonarrock.com/attached_assets/sessions.png";
    if (d.getDay() === 4) return "https://www.sonarrock.com/attached_assets/ladob.jpeg";
    return null;
  }

  function currentCover() {
    return (wantsPlay && currentTrack?.cover) || getLiveShowImage() || DEFAULT_COVER;
  }

  function applyCover(url) {
    if (stationCover) stationCover.src = url;
    player.style.setProperty("--dynamic-bg", `url("${url}")`);
  }

  function renderCover() {
    const showImg = getLiveShowImage();
    const url = currentCover().replace(/^http:\/\//, "https://");
    player.classList.toggle("show-live", !!showImg && !(wantsPlay && currentTrack?.cover));
    if (url === coverRequest) return;
    coverRequest = url;

    const img = new Image();
    img.onload = () => {
      if (url !== coverRequest) return; // llegó tarde: se ignora
      stationCover?.classList.add("cover-changing");
      applyCover(url);
      setTimeout(() => stationCover?.classList.remove("cover-changing"), 450);
    };
    img.onerror = () => {
      if (url === coverRequest) applyCover(DEFAULT_COVER);
    };
    img.src = url;
  }

  // ── HISTORIAL ──────────────────────────────────────────────
  function renderHistory() {
    if (!historyList) return;
    const div = (className, text) => {
      const el = document.createElement("div");
      el.className = className;
      el.textContent = text;
      return el;
    };
    historyList.replaceChildren(
      div("history-title", "Historial musical"),
      ...history.map((t, i) => div(`history-item${i === 0 ? " history-now" : ""}`, t))
    );
  }

  function pushHistory(entry) {
    if (history[0] === entry) return;
    history = [entry, ...history].slice(0, 3);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (e) {}
    renderHistory();
  }

  // ── METADATA ───────────────────────────────────────────────
  function showTrackText(title, artist) {
    if (trackArtist) trackArtist.textContent = artist;
    if (!trackInfo) return;
    trackInfo.classList.remove("marquee-active");
    trackInfo.textContent = title;
    requestAnimationFrame(() => {
      const box = trackInfo.parentElement;
      const extra = box ? trackInfo.scrollWidth - box.clientWidth : 0;
      trackInfo.style.setProperty("--marquee-shift", `${-extra}px`);
      trackInfo.classList.toggle("marquee-active", extra > 0);
    });
  }

  function updateMediaSession() {
    if (!("mediaSession" in navigator) || !window.MediaMetadata) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack?.title || DEFAULT_TRACK,
      artist: currentTrack?.artist || DEFAULT_ARTIST,
      album: "Sonar Rock",
      artwork: [{ src: currentCover() }],
    });
  }

  function showToast(text) {
    if (!songToast || !toastSong) return;
    toastSong.textContent = text;
    songToast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => songToast.classList.remove("show"), 3000);
  }

  async function fetchMetadata() {
    if (metaBusy || !wantsPlay) return;
    metaBusy = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${API_URL}?t=${Date.now()}`, {
        cache: "no-store", signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!wantsPlay) return;

      const previous = currentTrack;
      if (!data?.title || data.title === DEFAULT_TRACK) {
        currentTrack = null;
        showTrackText(DEFAULT_TRACK, DEFAULT_ARTIST);
      } else {
        currentTrack = {
          title: data.title,
          artist: data.artist || DEFAULT_ARTIST,
          cover: data.cover && data.cover !== DEFAULT_COVER ? data.cover : null,
        };
      }

      const changed = previous?.title !== currentTrack?.title ||
                      previous?.artist !== currentTrack?.artist;
      if (changed) {
        if (previous) pushHistory(`${previous.artist} — ${previous.title}`);
        if (currentTrack) {
          showTrackText(currentTrack.title, currentTrack.artist);
          showToast(`${currentTrack.artist} - ${currentTrack.title}`);
        }
      }
      renderCover();
      updateMediaSession();
    } catch (e) {
      console.warn("Metadata:", e.message); // se conserva lo último mostrado
    } finally {
      clearTimeout(timeout);
      metaBusy = false;
    }
  }

  function startMetaLoop() {
    stopMetaLoop();
    updateMediaSession();
    fetchMetadata();
    metaTimer = setInterval(fetchMetadata, META_INTERVAL);
  }

  function stopMetaLoop() {
    clearInterval(metaTimer);
    metaTimer = null;
  }

  // ── CONTROLES ──────────────────────────────────────────────
  playBtn.addEventListener("click", () => (wantsPlay ? stop() : play()));

  function updateVolumeUI() {
    const silent = audio.muted || audio.volume === 0;
    if (muteIcon) muteIcon.textContent = silent ? "🔇" : "🔊";
    if (volumeEmoji) volumeEmoji.textContent = silent ? "🔇" : audio.volume < 0.5 ? "🔉" : "🔊";
  }

  muteBtn?.addEventListener("click", () => {
    audio.muted = !audio.muted;
    updateVolumeUI();
  });

  // En iPhone/iPad el volumen solo se controla con los botones físicos
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  if (volumeCtrl) {
    if (isIOS) {
      volumeCtrl.style.display = "none";
    } else {
      volumeCtrl.addEventListener("input", e => {
        audio.volume = Math.min(1, Math.max(0, parseFloat(e.target.value)));
        audio.muted = false;
        updateVolumeUI();
      });
    }
  }

  if ("mediaSession" in navigator) {
    const handlers = { play, pause: () => stop(), stop: () => stop() };
    for (const [action, handler] of Object.entries(handlers)) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
    }
  }

  // ── INICIO ─────────────────────────────────────────────────
  audio.preload = "none";
  audio.setAttribute("playsinline", "");

  // Adelanta DNS y TLS para que el primer toque conecte antes
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = new URL(STREAM_URL).origin;
  document.head.appendChild(link);

  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY));
    if (Array.isArray(saved)) history = saved.filter(t => typeof t === "string").slice(0, 3);
  } catch (e) {}
  if (history.length) renderHistory();

  showTrackText(DEFAULT_TRACK, DEFAULT_ARTIST);
  setStatus("ready");
  renderCover();
  setInterval(renderCover, SHOW_INTERVAL);
});
