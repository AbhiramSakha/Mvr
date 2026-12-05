// No API keys here: every TMDb request goes through the Flask backend (/api/... and /img/...).
const POSTER_PLACEHOLDER =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300">' +
    '<rect width="100%" height="100%" fill="#2a2d3a"/>' +
    '<text x="50%" y="50%" fill="#999" font-family="sans-serif" font-size="16" text-anchor="middle">No Image</text></svg>'
  );

const GENRES = {
  28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
  99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
  27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance",
  878: "Sci-Fi", 10770: "TV Movie", 53: "Thriller", 10752: "War", 37: "Western"
};

const LANG_NAMES = {
  en: "English", hi: "Hindi", te: "Telugu", ta: "Tamil", kn: "Kannada",
  ml: "Malayalam", bn: "Bengali", mr: "Marathi", pa: "Punjabi", gu: "Gujarati",
  or: "Odia", fr: "French", es: "Spanish", de: "German", zh: "Chinese",
  ja: "Japanese", ko: "Korean"
};

// ---------- helpers ----------
// Builds elements without parsing HTML, so movie titles can never inject markup.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

// Only accept TMDb-style image paths such as "/abc123.jpg".
// Images are loaded through our own server (/img/<size>/<file>) so a blocked
// image.tmdb.org on the visitor's network cannot break the page.
function tmdbImage(path, size) {
  return /^\/[\w.-]+$/.test(path || "") ? `/img/${size}${path}` : null;
}

function posterUrl(movie, size = "w200") {
  return tmdbImage(movie.poster_path, size) || POSTER_PLACEHOLDER;
}

// If a poster fails to load, swap in the placeholder (once).
function withFallback(img) {
  img.addEventListener("error", () => {
    if (img.src !== POSTER_PLACEHOLDER) img.src = POSTER_PLACEHOLDER;
  }, { once: true });
  return img;
}

function showMessage(container, text, isError) {
  const p = el("p", { textContent: text });
  if (isError) p.style.color = "#e50914";
  container.replaceChildren(p);
}

async function getJSON(url) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (response.status === 401) {          // session expired
    window.location.href = "/login";
    throw new Error("Not logged in");
  }
  if (!response.ok) {
    let detail = String(response.status);
    try { detail = (await response.json()).error || detail; } catch (_) { /* not JSON */ }
    throw new Error(detail);          // the server's reason shows up in the browser console
  }
  return response.json();
}

function storyMeta(movie) {
  const parts = [];
  const rating = Number(movie.vote_average);
  if (rating > 0) parts.push(`⭐ ${rating.toFixed(1)}`);
  if (movie.release_date) parts.push(movie.release_date.slice(0, 4));
  const lang = LANG_NAMES[movie.original_language];
  if (lang) parts.push(lang);
  return parts.join(" • ");
}

function excerpt(text, max = 220) {
  const t = (text || "").trim();
  if (!t) return "No description available yet.";
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

function trailerUrl(movie) {
  if (movie.trailer_key && /^[\w-]{6,20}$/.test(movie.trailer_key)) {
    return "https://www.youtube.com/watch?v=" + movie.trailer_key;
  }
  return "https://www.youtube.com/results?search_query=" + encodeURIComponent(movie.title + " trailer");
}

function trailerLink(movie, className) {
  return el("a", {
    href: trailerUrl(movie),
    target: "_blank", rel: "noopener noreferrer", className, textContent: "Watch Trailer"
  });
}

// ================= WHERE TO WATCH (legal providers) =================
async function showProviders(movie, button, output) {
  button.disabled = true;
  button.textContent = "Checking...";
  try {
    const d = await getJSON(`/api/providers/${movie.id}`);
    const parts = [];
    if (d.stream.length) parts.push("Stream: " + d.stream.join(", "));
    if (d.rent.length) parts.push("Rent: " + d.rent.join(", "));
    if (d.buy.length) parts.push("Buy: " + d.buy.join(", "));
    output.textContent = parts.length ? parts.join(" • ") : "Not listed on any service in India.";
    if (d.link && d.link.startsWith("https://")) {
      output.append(" ", el("a", { href: d.link, target: "_blank", rel: "noopener noreferrer", textContent: "Details" }));
    }
    button.remove();
  } catch (err) {
    console.error(err);
    output.textContent = "Could not load availability.";
    button.disabled = false;
    button.textContent = "Where to watch";
  }
}

// ================= TRENDING: NEWS-HIGHLIGHT LAYOUT =================
const HL = { stories: [], index: 0, timer: null, paused: false };
const HL_TOP = 5;            // stories in the lead slider + numbered list
const HL_INTERVAL = 7000;    // ms between automatic slides

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function highlightMessage(text) {
  const featured = document.getElementById("hl-featured");
  featured.querySelector(".hl-slide")?.remove();
  const p = el("p", { textContent: text });
  p.style.color = "#e50914";
  featured.prepend(el("div", { className: "hl-slide hl-loading" }, p));
}

function buildTicker(movies) {
  const track = document.getElementById("ticker-track");
  if (!track) return;
  const items = movies.map(m => {
    const rating = Number(m.vote_average);
    return el("span", { className: "ticker-item",
      textContent: rating > 0 ? `${m.title}  ⭐ ${rating.toFixed(1)}` : m.title });
  });
  // Duplicate once so the CSS loop (translateX -50%) is seamless.
  const copies = items.map(n => {
    const c = n.cloneNode(true);
    c.setAttribute("aria-hidden", "true");
    return c;
  });
  track.replaceChildren(...items, ...copies);
}

function buildSlide(movie, rank) {
  const backdrop = tmdbImage(movie.backdrop_path, "w1280") || tmdbImage(movie.poster_path, "w780");
  const genre = (movie.genre_ids || []).map(id => GENRES[id]).find(Boolean);

  const where = el("p", { className: "hl-where" });
  const whereBtn = el("button", { type: "button", className: "watch-btn", textContent: "Where to watch" });
  whereBtn.addEventListener("click", () => showProviders(movie, whereBtn, where));

  const badges = el("div", { className: "hl-badges" },
    el("span", { className: "hl-badge", textContent: `TRENDING #${rank}` }));
  if (genre) badges.append(el("span", { className: "hl-badge hl-badge-alt", textContent: genre.toUpperCase() }));

  const content = el("div", { className: "hl-content" },
    badges,
    el("h2", { className: "hl-title", textContent: movie.title }),
    el("p", { className: "hl-meta", textContent: storyMeta(movie) }),
    el("p", { className: "hl-overview", textContent: excerpt(movie.overview) }),
    el("div", { className: "hl-actions" }, trailerLink(movie, "watch-btn"), whereBtn, detailsButton(movie)),
    where
  );

  const slide = el("div", { className: "hl-slide" });
  if (backdrop) {
    const bg = el("img", { className: "hl-bg", src: backdrop, alt: "", loading: rank === 1 ? "eager" : "lazy" });
    bg.addEventListener("error", () => bg.remove(), { once: true });   // no backdrop -> plain dark slide
    slide.append(bg);
  }
  slide.append(content);
  return slide;
}

function setActive(i) {
  const n = HL.stories.length;
  if (!n) return;
  HL.index = (i + n) % n;
  const featured = document.getElementById("hl-featured");
  featured.querySelector(".hl-slide")?.remove();
  featured.prepend(buildSlide(HL.stories[HL.index], HL.index + 1));
  document.querySelectorAll(".hl-item, .hl-dot").forEach(node => {
    node.setAttribute("aria-current", String(Number(node.dataset.k) === HL.index));
  });
}

function stopAutoplay() {
  clearInterval(HL.timer);
  HL.timer = null;
}

function startAutoplay() {
  stopAutoplay();
  if (prefersReducedMotion() || HL.stories.length < 2) return;
  HL.timer = setInterval(() => {
    if (!HL.paused && !document.hidden) setActive(HL.index + 1);
  }, HL_INTERVAL);
}

function goTo(i) {
  setActive(i);
  startAutoplay();   // restart the countdown after a manual change
}

function buildListItem(movie, k) {
  const btn = el("button", { type: "button", className: "hl-item" },
    el("span", { className: "hl-num", textContent: String(k + 1) }),
    withFallback(el("img", { className: "hl-thumb", src: posterUrl(movie, "w92"), alt: "", loading: "lazy" })),
    el("span", { className: "hl-item-text" },
      el("span", { className: "hl-item-title", textContent: movie.title }),
      el("span", { className: "hl-item-meta", textContent: storyMeta(movie) }))
  );
  btn.dataset.k = String(k);
  btn.addEventListener("click", () => goTo(k));
  return el("li", {}, btn);
}

function buildDot(_, k) {
  const dot = el("button", { type: "button", className: "hl-dot" });
  dot.dataset.k = String(k);
  dot.setAttribute("aria-label", `Show story ${k + 1}`);
  dot.addEventListener("click", () => goTo(k));
  return dot;
}

function makeClickable(node, handler) {
  node.setAttribute("role", "button");
  node.addEventListener("click", handler);
  node.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handler(); }
  });
  return node;
}

// ================= MORE TRENDING: ANIMATED MARQUEE =================
const MQ_DIRECTION = "right";   // "right" = slides left -> right, "left" = right -> left
const MQ_MIN_CARDS = 8;         // repeat short lists so the loop never shows a gap
const MQ_SECONDS_PER_CARD = 3.5;

function buildMarqueeCard(movie, rank, isCopy) {
  const genre = (movie.genre_ids || []).map(id => GENRES[id]).find(Boolean);
  const card = el("div", { className: "mq-card", tabIndex: isCopy ? -1 : 0 },
    el("span", { className: "mq-rank", textContent: `#${rank}` }),
    el("img", { src: posterUrl(movie, "w342"), alt: isCopy ? "" : movie.title }),
    el("div", { className: "mq-info" },
      el("p", { className: "mq-title", textContent: movie.title }),
      el("small", { className: "mq-meta", textContent: [storyMeta(movie), genre].filter(Boolean).join(" • ") })
    )
  );
  withFallback(card.querySelector("img"));
  if (isCopy) card.setAttribute("aria-hidden", "true");   // the 2nd half is only for the seamless loop
  return makeClickable(card, () => openMovie(movie.id, true));
}

function buildMore(movies) {
  const section = document.getElementById("hl-more");
  const viewport = document.getElementById("hl-more-row");
  const track = document.getElementById("mq-track");
  if (!section || !viewport || !track || !movies.length) return;

  // Build one "half" (at least MQ_MIN_CARDS cards), then a second identical half.
  let half = movies;
  while (half.length < MQ_MIN_CARDS) half = half.concat(movies);
  const rankOf = i => HL_TOP + (i % movies.length) + 1;

  track.replaceChildren(
    ...half.map((m, i) => buildMarqueeCard(m, rankOf(i), false)),
    ...half.map((m, i) => buildMarqueeCard(m, rankOf(i), true))
  );
  track.classList.toggle("mq-right", MQ_DIRECTION === "right");
  track.style.setProperty("--mq-duration", `${Math.max(30, half.length * MQ_SECONDS_PER_CARD)}s`);

  const toggle = document.getElementById("mq-toggle");
  if (toggle) {
    toggle.onclick = () => {
      const paused = viewport.classList.toggle("is-paused");
      toggle.textContent = paused ? "▶ Play" : "⏸ Pause";
      toggle.setAttribute("aria-pressed", String(paused));
    };
  }
  section.hidden = false;
}

async function fetchTrendingMovies() {
  const featured = document.getElementById("hl-featured");
  if (!featured) return;

  const dateEl = document.getElementById("hl-date");
  if (dateEl) {
    dateEl.textContent = new Date().toLocaleDateString(undefined,
      { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  }

  try {
    const data = await getJSON("/api/trending");
    const movies = (data.results || []).filter(m => m && m.title);
    if (!movies.length) {
      highlightMessage("No trending stories right now.");
      return;
    }

    HL.stories = movies.slice(0, HL_TOP);
    buildTicker(movies);
    document.getElementById("hl-list").replaceChildren(...HL.stories.map(buildListItem));
    document.getElementById("hl-dots").replaceChildren(...HL.stories.map(buildDot));
    buildMore(movies.slice(HL_TOP));

    document.getElementById("hl-prev").onclick = () => goTo(HL.index - 1);
    document.getElementById("hl-next").onclick = () => goTo(HL.index + 1);

    // Pause the slider while the reader is hovering or focused inside it.
    const grid = document.getElementById("hl-grid");
    const pause = () => { HL.paused = true; };
    const resume = () => { HL.paused = false; };
    grid.addEventListener("mouseenter", pause);
    grid.addEventListener("mouseleave", resume);
    grid.addEventListener("focusin", pause);
    grid.addEventListener("focusout", resume);

    setActive(0);
    startAutoplay();
  } catch (err) {
    console.error(err);
    // Show the server's real reason (e.g. "TMDb rejected the token") instead of a vague message.
    highlightMessage(err.message && err.message !== "Not logged in"
      ? `Could not load trending movies: ${err.message}`
      : "Error fetching trending movies.");
  }
}

// ================= MOVIE DETAIL + RECOMMENDATIONS =================
const REC = { current: null, request: 0 };

function selectedLanguage() {
  const sel = document.getElementById("languageSelect");
  const opt = sel.options[sel.selectedIndex];
  return { code: sel.value, name: opt ? opt.textContent : "" };
}

function chip(text, extra = "") {
  return el("span", { className: ("chip " + extra).trim(), textContent: text });
}

function formatRuntime(min) {
  const m = Number(min);
  if (!m) return "";
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function detailsButton(movie, label = "Details & similar") {
  const b = el("button", { type: "button", className: "watch-btn", textContent: label });
  b.addEventListener("click", () => openMovie(movie.id, true));
  return b;
}

function infoLine(label, value) {
  return el("p", { className: "detail-line" }, el("b", { textContent: label + ": " }), value);
}

// 1-3: the searched movie, its description + ratings, genre + language
function buildDetail(movie) {
  const backdrop = tmdbImage(movie.backdrop_path, "w1280");
  const rating = Number(movie.vote_average);
  const langName = LANG_NAMES[movie.original_language] || (movie.original_language || "").toUpperCase();

  const where = el("p", { className: "hl-where" });
  const whereBtn = el("button", { type: "button", className: "watch-btn", textContent: "Where to watch" });
  whereBtn.addEventListener("click", () => showProviders(movie, whereBtn, where));

  const stats = el("div", { className: "chips" });
  stats.append(chip(rating > 0
    ? `⭐ ${rating.toFixed(1)} / 10` + (movie.vote_count ? ` (${Number(movie.vote_count).toLocaleString()} votes)` : "")
    : "⭐ Not rated yet", "chip-rating"));
  if (movie.release_date) stats.append(chip(movie.release_date.slice(0, 4)));
  const runtime = formatRuntime(movie.runtime);
  if (runtime) stats.append(chip(runtime));
  if (langName) stats.append(chip("Language: " + langName, "chip-lang"));

  const genres = el("div", { className: "chips" },
    ...(movie.genres || []).map(g => chip(g.name, "chip-genre")));

  const info = el("div", { className: "detail-info" },
    el("span", { className: "hl-badge", textContent: "SELECTED MOVIE" }),
    el("h2", { className: "detail-title", textContent: movie.title }),
    stats, genres
  );
  if (movie.tagline) info.append(el("p", { className: "detail-tagline", textContent: movie.tagline }));
  info.append(el("p", { className: "detail-overview", textContent: excerpt(movie.overview, 700) }));
  if (movie.director && movie.director.length) info.append(infoLine("Director", movie.director.join(", ")));
  if (movie.cast && movie.cast.length) info.append(infoLine("Cast", movie.cast.join(", ")));
  const spoken = (movie.spoken_languages || []).filter(n => n !== (LANG_NAMES[movie.original_language] || ""));
  if (spoken.length) info.append(infoLine("Also available in", spoken.join(", ")));
  info.append(el("div", { className: "hl-actions" }, trailerLink(movie, "watch-btn"), whereBtn), where);

  const hero = el("div", { className: "detail-hero" });
  if (backdrop) {
    const bg = el("img", { className: "detail-bg", src: backdrop, alt: "" });
    bg.addEventListener("error", () => bg.remove(), { once: true });
    hero.append(bg);
  }
  hero.append(
    withFallback(el("img", { className: "detail-poster", src: posterUrl(movie, "w342"), alt: `${movie.title} poster` })),
    info
  );
  return hero;
}

function buildRecCard(m, currentGenres) {
  const shared = (m.genre_ids || []).filter(id => currentGenres.has(id)).map(id => GENRES[id]).filter(Boolean).slice(0, 2);
  const card = el("div", { className: "rec-card", tabIndex: 0 },
    withFallback(el("img", { src: posterUrl(m, "w185"), alt: m.title, loading: "lazy" })),
    el("p", { className: "rec-title", textContent: m.title }),
    el("small", { textContent: storyMeta(m) })
  );
  if (shared.length) card.append(el("small", { className: "rec-shared", textContent: shared.join(" • ") }));
  return makeClickable(card, () => openMovie(m.id, true));
}

// 4-5: rows of recommended movies
function buildRail(title, movies, currentGenres, emptyText) {
  const section = el("section", { className: "rec-section" }, el("h4", { textContent: title }));
  if (movies === null) {
    section.append(el("p", { className: "rec-empty", textContent: "Couldn’t load this section right now." }));
  } else if (!movies.length) {
    section.append(el("p", { className: "rec-empty", textContent: emptyText }));
  } else {
    section.append(el("div", { className: "rec-row" }, ...movies.map(m => buildRecCard(m, currentGenres))));
  }
  return section;
}

function renderDetail(panel, data, lang) {
  const movie = data.movie;
  const genreIds = new Set((movie.genres || []).map(g => g.id));
  const langLabel = lang.name || "selected language";
  panel.replaceChildren(
    buildDetail(movie),
    buildRail(`Because you searched “${movie.title}”`, data.recommended, genreIds,
      "No recommendations are available for this movie yet."),
    buildRail("Similar movies", data.similar, genreIds, "No similar movies found."),
    buildRail(`More ${langLabel} movies in this genre`, data.in_language, genreIds,
      `No other ${langLabel} movies found for these genres.`)
  );
}

async function openMovie(id, scroll = true) {
  const panel = document.getElementById("movie-detail");
  if (!panel) return;
  const ticket = ++REC.request;          // ignore answers that arrive after a newer click
  REC.current = id;
  const lang = selectedLanguage();

  panel.hidden = false;
  showMessage(panel, "Loading movie details and recommendations…", false);
  if (scroll) panel.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });

  try {
    const data = await getJSON(`/api/recommend/${encodeURIComponent(id)}?language=${encodeURIComponent(lang.code)}`);
    if (ticket !== REC.request) return;
    renderDetail(panel, data, lang);
  } catch (err) {
    if (ticket !== REC.request) return;
    console.error(err);
    showMessage(panel, `Could not load movie details: ${err.message}`, true);
  }
}

// ================= SEARCH MOVIE =================
function buildResultCard(movie) {
  const where = el("p", { className: "movie-where" });
  const whereBtn = el("button", { type: "button", className: "watch-btn", textContent: "Where to watch" });
  whereBtn.addEventListener("click", () => showProviders(movie, whereBtn, where));

  const card = el("div", { className: "movie", tabIndex: 0 },
    withFallback(el("img", { src: posterUrl(movie), alt: movie.title, loading: "lazy" })),
    el("p", { className: "movie-title", title: movie.title }, el("b", { textContent: movie.title })),
    el("p", { className: "movie-meta", textContent: storyMeta(movie) || "No details yet" }),
    el("div", { className: "movie-buttons" }, trailerLink(movie, "watch-btn"), whereBtn, detailsButton(movie)),
    where
  );
  // Clicking the poster or title also opens the details + recommendations view.
  card.addEventListener("click", e => { if (!e.target.closest("a, button")) openMovie(movie.id, true); });
  card.addEventListener("keydown", e => { if (e.target === card && e.key === "Enter") openMovie(movie.id, true); });
  return card;
}

async function searchMovie() {
  const query = document.getElementById("movieSearch").value.trim();
  const language = document.getElementById("languageSelect").value;
  const results = document.getElementById("movie-results");
  const heading = document.getElementById("results-heading");
  const panel = document.getElementById("movie-detail");

  if (heading) heading.hidden = true;
  if (!query) {
    alert("Please enter a movie name!");
    results.replaceChildren();
    return;
  }
  showMessage(results, "Loading...", false);

  try {
    const data = await getJSON(
      `/api/search?query=${encodeURIComponent(query)}&language=${encodeURIComponent(language)}`
    );
    const movies = (data.results || []).filter(m => m && m.title);
    if (!movies.length) {
      REC.request++; REC.current = null;
      if (panel) { panel.hidden = true; panel.replaceChildren(); }
      showMessage(results, "No results found.", false);
      return;
    }
    if (heading) {
      heading.textContent = `${movies.length} match${movies.length > 1 ? "es" : ""} for “${query}”`;
      heading.hidden = false;
    }
    results.replaceChildren(...movies.map(buildResultCard));
    openMovie(movies[0].id, true);        // best match first: details + recommendations
  } catch (err) {
    console.error(err);
    showMessage(results, "Error fetching movie data.", true);
  }
}

function handleKeyPress(event) {
  if (event.key === "Enter") searchMovie();
}

// ================= LANGUAGE PICKER =================
// Replaces the plain <select id="languageSelect"> with a styled, searchable, keyboard-friendly
// dropdown. The real <select> stays in the page (hidden) and is kept in sync, so the rest of the
// code that reads languageSelect.value keeps working unchanged.
const LANG_NATIVE = {
  "en-US": "English", "hi-IN": "हिन्दी", "te-IN": "తెలుగు", "ta-IN": "தமிழ்", "kn-IN": "ಕನ್ನಡ",
  "ml-IN": "മലയാളം", "bn-IN": "বাংলা", "mr-IN": "मराठी", "pa-IN": "ਪੰਜਾਬੀ", "gu-IN": "ગુજરાતી",
  "or-IN": "ଓଡ଼ିଆ", "fr-FR": "Français", "es-ES": "Español", "de-DE": "Deutsch",
  "zh-CN": "中文", "ja-JP": "日本語", "ko-KR": "한국어"
};
const LANG_STORE_KEY = "mvr-language";

function initLanguagePicker() {
  const select = document.getElementById("languageSelect");
  if (!select || select.dataset.enhanced) return;
  select.dataset.enhanced = "1";

  // Restore the language the visitor picked last time.
  try {
    const saved = localStorage.getItem(LANG_STORE_KEY);
    if (saved && [...select.options].some(o => o.value === saved)) select.value = saved;
  } catch (_) { /* storage blocked: ignore */ }

  const options = [...select.options].map(o => ({
    value: o.value,
    english: o.textContent.trim(),
    native: LANG_NATIVE[o.value] || o.textContent.trim(),
    group: o.value.endsWith("-IN") ? "Indian languages" : "International languages"
  }));
  // Keep each group together: Indian languages first, then international (stable sort keeps the rest in order).
  options.sort((a, b) => (a.group === b.group ? 0 : a.group === "Indian languages" ? -1 : 1));

  const hideFromAT = node => { node.setAttribute("aria-hidden", "true"); return node; };

  // ---- trigger button ----
  const curNative = el("span", { className: "lang-native" });
  const curEnglish = el("small");
  const trigger = el("button", { type: "button", className: "lang-trigger", id: "lang-trigger" },
    hideFromAT(el("span", { className: "lang-globe", textContent: "🌐" })),
    el("span", { className: "lang-current" },
      el("span", { className: "sr-only", textContent: "Language: " }), curNative, curEnglish),
    hideFromAT(el("span", { className: "lang-chevron", textContent: "▾" }))
  );
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "lang-list");

  // ---- dropdown menu ----
  const filter = el("input", { type: "search", className: "lang-filter", placeholder: "Search language…", autocomplete: "off" });
  filter.setAttribute("aria-label", "Search languages");
  filter.setAttribute("aria-controls", "lang-list");
  const list = el("ul", { className: "lang-list", id: "lang-list" });
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Languages");
  const empty = el("p", { className: "lang-empty", textContent: "No language found.", hidden: true });
  const menu = el("div", { className: "lang-menu", hidden: true }, filter, list, empty);
  const picker = el("div", { className: "lang-picker" }, trigger, menu);

  select.after(picker);
  select.hidden = true;                       // the custom control replaces it visually

  let visible = [];                           // <li> options currently shown
  let active = -1;

  function syncTrigger() {
    const cur = options.find(o => o.value === select.value) || options[0];
    curNative.textContent = cur.native;
    curEnglish.textContent = cur.english;
    curEnglish.hidden = cur.native === cur.english;     // don't repeat "English / English"
  }

  function setActive(i) {
    visible[active]?.classList.remove("is-active");
    active = visible.length ? Math.max(0, Math.min(i, visible.length - 1)) : -1;
    const li = visible[active];
    if (li) {
      li.classList.add("is-active");
      filter.setAttribute("aria-activedescendant", li.id);
      li.scrollIntoView({ block: "nearest" });
    } else {
      filter.removeAttribute("aria-activedescendant");
    }
  }

  function render(query = "") {
    const q = query.trim().toLowerCase();
    list.replaceChildren();
    visible = [];
    active = -1;
    let lastGroup = null;
    for (const o of options) {
      if (q && !o.english.toLowerCase().includes(q) && !o.native.toLowerCase().includes(q)) continue;
      if (o.group !== lastGroup) {
        const g = el("li", { className: "lang-group", textContent: o.group });
        g.setAttribute("role", "presentation");
        list.append(g);
        lastGroup = o.group;
      }
      const li = el("li", { className: "lang-option", id: `lang-opt-${o.value}` },
        el("span", { className: "lang-native", textContent: o.native }),
        el("small", { textContent: o.english }),
        hideFromAT(el("span", { className: "lang-check", textContent: "✓" }))
      );
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(o.value === select.value));
      li.dataset.value = o.value;
      li.addEventListener("click", () => choose(o.value));
      li.addEventListener("mousemove", () => { if (visible[active] !== li) setActive(visible.indexOf(li)); });
      list.append(li);
      visible.push(li);
    }
    empty.hidden = visible.length > 0;
    const selected = q ? -1 : visible.findIndex(li => li.dataset.value === select.value);
    setActive(selected >= 0 ? selected : 0);
  }

  function open() {
    menu.hidden = false;
    picker.classList.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    filter.value = "";
    render();
    // Only auto-focus the search box where there is a physical keyboard (avoids covering a phone screen).
    if (window.matchMedia && window.matchMedia("(hover: hover)").matches) filter.focus();
  }

  function close(returnFocus) {
    menu.hidden = true;
    picker.classList.remove("is-open");
    trigger.setAttribute("aria-expanded", "false");
    if (returnFocus) trigger.focus();
  }

  function choose(value) {
    const changed = select.value !== value;
    select.value = value;
    try { localStorage.setItem(LANG_STORE_KEY, value); } catch (_) { /* ignore */ }
    syncTrigger();
    close(true);
    if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  trigger.addEventListener("click", () => (menu.hidden ? open() : close(false)));
  trigger.addEventListener("keydown", e => {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && menu.hidden) { e.preventDefault(); open(); }
  });
  filter.addEventListener("input", () => render(filter.value));
  filter.addEventListener("keydown", e => {
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); setActive(active + 1); break;
      case "ArrowUp":   e.preventDefault(); setActive(active - 1); break;
      case "Home":      e.preventDefault(); setActive(0); break;
      case "End":       e.preventDefault(); setActive(visible.length - 1); break;
      case "Enter":     e.preventDefault(); if (visible[active]) choose(visible[active].dataset.value); break;
      case "Escape":    e.preventDefault(); close(true); break;
      case "Tab":       close(false); break;
    }
  });
  document.addEventListener("pointerdown", e => {
    if (!menu.hidden && !picker.contains(e.target)) close(false);
  });

  syncTrigger();
}

document.addEventListener("DOMContentLoaded", () => {
  initLanguagePicker();
  fetchTrendingMovies();
  // Changing the language re-loads the "more movies in <language>" row for the open movie.
  document.getElementById("languageSelect")?.addEventListener("change", () => {
    if (REC.current) openMovie(REC.current, false);
  });
});