import logging
import os
import re
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import wraps

import requests
from dotenv import load_dotenv
from flask import (Flask, Response, jsonify, redirect, render_template,
                   request, session, url_for)
from pymongo import MongoClient
from pymongo.errors import DuplicateKeyError, PyMongoError
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from werkzeug.security import check_password_hash, generate_password_hash

# ================= LOAD ENV =================
load_dotenv()
logging.basicConfig(level=logging.INFO)
log = logging.getLogger(__name__)

IS_DEBUG = os.getenv("FLASK_DEBUG", "0") == "1"   # set FLASK_DEBUG=1 in .env for local dev only

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY")
if not app.secret_key:
    raise RuntimeError("FLASK_SECRET_KEY is not set in environment variables")

app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=not IS_DEBUG,   # requires HTTPS when not in local debug
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
)

# ================= TMDb CONFIG =================
# Two official API hosts. If your ISP blocks one, the other is tried automatically.
TMDB_BASES = ["https://api.themoviedb.org/3", "https://api.tmdb.org/3"]
TMDB_IMAGE_BASES = ["https://image.tmdb.org/t/p", "https://image.tmdb.org/t/p"]


def _clean_secret(value):
    return (value or "").strip().strip("\"'").strip()


# Accepts EITHER the long "API Read Access Token" (starts with eyJ)
# OR the short v3 "API Key" (32 hex chars) - whichever you put in .env.
TMDB_TOKEN = _clean_secret(os.getenv("TMDB_READ_ACCESS_TOKEN")) or _clean_secret(os.getenv("TMDB_API_KEY"))
if not TMDB_TOKEN:
    raise RuntimeError("Set TMDB_READ_ACCESS_TOKEN (or TMDB_API_KEY) in your .env file")

TMDB_HEADERS = {"accept": "application/json"}
TMDB_AUTH_PARAMS = {}
if TMDB_TOKEN.startswith("eyJ"):
    TMDB_HEADERS["Authorization"] = f"Bearer {TMDB_TOKEN}"
else:
    TMDB_AUTH_PARAMS["api_key"] = TMDB_TOKEN
    log.info("Using TMDb v3 API key (query-string auth).")

# One shared HTTP session with automatic retries.
http = requests.Session()
_retry = Retry(total=2, connect=2, read=2, backoff_factor=0.6,
               status_forcelist=(500, 502, 503, 504), allowed_methods=("GET",),
               raise_on_status=False)
http.mount("https://", HTTPAdapter(max_retries=_retry))

# Optional: route TMDb traffic through a proxy if your network blocks it.
# Example in .env:  TMDB_PROXY=http://127.0.0.1:8080
_proxy = _clean_secret(os.getenv("TMDB_PROXY"))
if _proxy:
    http.proxies.update({"http": _proxy, "https": _proxy})

LANG_RE = re.compile(r"^[a-z]{2}(-[A-Z]{2})?$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
IMG_SIZES = {"w92", "w154", "w185", "w200", "w342", "w500", "w780", "w1280", "original"}
IMG_NAME_RE = re.compile(r"^[\w.-]+$")

# ================= DATABASE (MongoDB Atlas) =================
MONGO_URI = _clean_secret(os.getenv("MONGO_URI"))
if not MONGO_URI:
    raise RuntimeError("MONGO_URI is not set in environment variables")
MONGO_DB_NAME = _clean_secret(os.getenv("MONGO_DB_NAME")) or "movie_app"

mongo = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
db = mongo[MONGO_DB_NAME]
users = db["users"]

try:
    users.create_index("email", unique=True)
    log.info("Connected to MongoDB database '%s'.", MONGO_DB_NAME)
except PyMongoError:
    # The app still starts; signup/login will report a clear error until the DB is reachable.
    log.exception("Could not connect to MongoDB. Check MONGO_URI and Atlas Network Access.")


# ================= HELPERS =================
def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if "user_id" not in session:
            if request.path.startswith("/api/") or request.path.startswith("/img/"):
                return jsonify(error="Login required"), 401
            return redirect(url_for("login"))
        return view(*args, **kwargs)
    return wrapped


# Simple in-memory brute-force guard (per worker process; use Flask-Limiter/Redis at scale)
FAILED_LOGINS = defaultdict(list)
MAX_FAILS, WINDOW_SECONDS = 5, 15 * 60


def too_many_attempts(key):
    now = time.time()
    FAILED_LOGINS[key] = [t for t in FAILED_LOGINS[key] if now - t < WINDOW_SECONDS]
    return len(FAILED_LOGINS[key]) >= MAX_FAILS


# ---------- TMDb client: host fallback + cache + stale-on-error ----------
CACHE = {}              # key -> (timestamp, data)
CACHE_MAX_ITEMS = 500


def tmdb_get(path, **params):
    """GET from TMDb, trying each host in turn. Raises requests.RequestException if all fail."""
    params = {**TMDB_AUTH_PARAMS, **params}
    last_exc = None
    for base in TMDB_BASES:
        try:
            resp = http.get(f"{base}{path}", params=params, headers=TMDB_HEADERS, timeout=(5, 10))
            if resp.status_code in (401, 403, 404, 422):
                resp.raise_for_status()          # a different host will not help: fail fast
            resp.raise_for_status()
            return resp.json()
        except requests.HTTPError as exc:
            last_exc = exc
            code = exc.response.status_code if exc.response is not None else None
            if code in (401, 403, 404, 422):
                raise
            log.warning("TMDb host %s returned HTTP %s, trying next host", base, code)
        except requests.RequestException as exc:
            last_exc = exc
            log.warning("TMDb host %s failed (%s), trying next host", base, type(exc).__name__)
    raise last_exc


def tmdb_cached(path, ttl, **params):
    """Cached tmdb_get. If TMDb is unreachable, serves the last good (stale) copy."""
    key = path + "?" + "&".join(f"{k}={params[k]}" for k in sorted(params))
    now = time.time()
    hit = CACHE.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]
    try:
        data = tmdb_get(path, **params)
    except requests.RequestException:
        if hit:
            log.warning("TMDb unreachable - serving stale cache for %s", path)
            return hit[1]
        raise
    if len(CACHE) >= CACHE_MAX_ITEMS:
        CACHE.clear()
    CACHE[key] = (now, data)
    return data


def tmdb_failure(exc, what):
    """Log the real reason a TMDb call failed and return a clear JSON error (HTTP 502)."""
    resp = getattr(exc, "response", None)
    status = resp.status_code if resp is not None else None   # a 4xx Response is falsy, so test `is not None`
    if status == 401:
        reason = ("TMDb rejected the token (401). Put the 'API Read Access Token' in "
                  "TMDB_READ_ACCESS_TOKEN (.env) and make sure it was not revoked.")
    elif status == 429:
        reason = "TMDb rate limit reached (429). Wait a moment and try again."
    elif status:
        reason = f"TMDb returned HTTP {status}."
    elif isinstance(exc, requests.Timeout):
        reason = "Timed out while contacting TMDb."
    elif isinstance(exc, requests.ConnectionError):
        reason = ("Cannot connect to TMDb from this server (internet, DNS, firewall or ISP block). "
                  "Try DNS 1.1.1.1 / 8.8.8.8, a VPN, or set TMDB_PROXY in .env.")
    else:
        reason = "TMDb request failed."
    log.error("TMDb %s failed: %s [%s: %s]", what, reason, type(exc).__name__, exc)
    return jsonify(error=reason), 502


def clean_language(value):
    return value if value and LANG_RE.match(value) else "en-US"


def clean_page(value):
    try:
        return max(1, min(int(value), 50))
    except (TypeError, ValueError):
        return 1


# ================= HOME / DASHBOARD =================
@app.route("/")
@login_required
def home():
    return render_template("dashboard.html", username=session.get("username"))


# ================= SIGNUP =================
@app.route("/signup", methods=["GET", "POST"])
def signup():
    if "user_id" in session:
        return redirect(url_for("home"))

    if request.method == "POST":
        username = request.form.get("username", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")

        def fail(message):
            # Re-show the form with what the person already typed (never the password).
            return render_template("signup.html", error=message, username=username, email=email)

        if not username or not email or not password:
            return fail("All fields are required")
        if len(username) > 40:
            return fail("Username is too long")
        if not EMAIL_RE.match(email):
            return fail("Enter a valid email address")
        if len(password) < 8:
            return fail("Password must be at least 8 characters")

        try:
            users.insert_one({
                "username": username,
                "email": email,
                "password": generate_password_hash(password),
                "created_at": datetime.now(timezone.utc),
            })
            return redirect(url_for("login", registered=1))
        except DuplicateKeyError:
            return fail("That email is already registered. Try logging in instead.")
        except PyMongoError:
            log.exception("Signup DB error")
            return fail("Database not connected. Please try again later.")

    return render_template("signup.html", error=None, username="", email="")


# ================= LOGIN (JSON) =================
@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "GET":
        if "user_id" in session:
            return redirect(url_for("home"))
        return render_template("login.html", registered=request.args.get("registered") == "1")

    if not request.is_json:
        return jsonify(success=False, message="Invalid request type"), 400

    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    if not email or not password:
        return jsonify(success=False, message="Email and password required"), 400

    key = f"{request.remote_addr}:{email}"
    if too_many_attempts(key):
        return jsonify(success=False, message="Too many attempts. Try again in 15 minutes."), 429

    try:
        user = users.find_one({"email": email})
    except PyMongoError:
        log.exception("Login DB error")
        return jsonify(success=False, message="Server error"), 500

    # Same message for unknown email and wrong password (no account enumeration)
    if not user or not check_password_hash(user["password"], password):
        FAILED_LOGINS[key].append(time.time())
        return jsonify(success=False, message="Invalid email or password"), 401

    FAILED_LOGINS.pop(key, None)
    session.clear()
    session.permanent = True
    session["user_id"] = str(user["_id"])      # MongoDB ids are ObjectIds, stored as text in the session
    session["username"] = user["username"]
    return jsonify(success=True)


# ================= LOGOUT =================
@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


# ================= TMDb API PROXY (login required) =================
@app.route("/api/trending")
@login_required
def api_trending():
    try:
        return jsonify(tmdb_cached("/trending/movie/week", 1800,
                                   language=clean_language(request.args.get("language")),
                                   page=clean_page(request.args.get("page"))))
    except requests.RequestException as exc:
        return tmdb_failure(exc, "trending")


@app.route("/api/search")
@login_required
def api_search():
    query = request.args.get("query", "").strip()
    if not query:
        return jsonify(error="Missing query"), 400
    try:
        return jsonify(tmdb_cached("/search/movie", 600, query=query[:100],
                                   language=clean_language(request.args.get("language")),
                                   page=clean_page(request.args.get("page")),
                                   include_adult="false"))
    except requests.RequestException as exc:
        return tmdb_failure(exc, "search")


@app.route("/api/providers/<int:movie_id>")
@login_required
def api_providers(movie_id):
    """Legal streaming/rent/buy options (TMDb watch-provider data, supplied by JustWatch)."""
    region = request.args.get("region", "IN")
    if not re.match(r"^[A-Z]{2}$", region):
        region = "IN"
    try:
        data = tmdb_cached(f"/movie/{movie_id}/watch/providers", 3600)
    except requests.RequestException as exc:
        return tmdb_failure(exc, "providers")
    info = data.get("results", {}).get(region, {})
    names = lambda key: [p["provider_name"] for p in info.get(key, [])]
    return jsonify(link=info.get("link"), stream=names("flatrate"),
                   rent=names("rent"), buy=names("buy"))


# ================= MOVIE DETAIL + RECOMMENDATIONS =================
YT_KEY_RE = re.compile(r"^[\w-]{6,20}$")


def slim_movie(m):
    """Keep only what the browser needs for a movie card."""
    return {
        "id": m.get("id"),
        "title": m.get("title"),
        "poster_path": m.get("poster_path"),
        "vote_average": m.get("vote_average"),
        "release_date": m.get("release_date"),
        "original_language": m.get("original_language"),
        "genre_ids": m.get("genre_ids") or [],
    }


def slim_list(items, exclude, limit=12):
    """Drop duplicates, the movie itself, adult titles and entries without a poster."""
    out, seen = [], set(exclude)
    for m in items or []:
        mid = m.get("id")
        if not mid or mid in seen or m.get("adult") or not m.get("title") or not m.get("poster_path"):
            continue
        seen.add(mid)
        out.append(slim_movie(m))
        if len(out) >= limit:
            break
    return out


def safe_results(path, **params):
    """Results list, or None if TMDb failed (so one broken section never breaks the page)."""
    try:
        return tmdb_cached(path, 3600, **params).get("results", [])
    except requests.RequestException as exc:
        log.warning("TMDb %s failed (%s)", path, type(exc).__name__)
        return None


def pick_trailer(videos):
    """Best YouTube trailer key: official trailer > any trailer > teaser."""
    yt = [v for v in videos or [] if v.get("site") == "YouTube" and YT_KEY_RE.match(v.get("key") or "")]
    for kind in ("Trailer", "Teaser"):
        pool = [v for v in yt if v.get("type") == kind]
        pool.sort(key=lambda v: not v.get("official"))
        if pool:
            return pool[0]["key"]
    return None


@app.route("/api/recommend/<int:movie_id>")
@login_required
def api_recommend(movie_id):
    """One call returns the movie's details plus three recommendation lists:
    recommended (TMDb 'because you watched'), similar, and more movies in the selected language."""
    language = clean_language(request.args.get("language"))
    lang2 = language[:2]

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_detail = pool.submit(tmdb_cached, f"/movie/{movie_id}", 3600, language=language,
                               append_to_response="credits,videos",
                               include_video_language=f"en,null,{lang2}")
        f_rec = pool.submit(safe_results, f"/movie/{movie_id}/recommendations", language=language, page=1)
        f_sim = pool.submit(safe_results, f"/movie/{movie_id}/similar", language=language, page=1)

        try:
            d = f_detail.result()
        except requests.HTTPError as exc:
            if exc.response is not None and exc.response.status_code == 404:
                return jsonify(error="Movie not found"), 404
            return tmdb_failure(exc, "movie details")
        except requests.RequestException as exc:
            return tmdb_failure(exc, "movie details")

        genres = d.get("genres") or []
        genre_ids = [g["id"] for g in genres if g.get("id")]

        def discover(ids, sep):
            params = {"language": language, "with_original_language": lang2,
                      "sort_by": "popularity.desc", "include_adult": "false",
                      "vote_count.gte": 10, "page": 1}
            if ids:
                params["with_genres"] = sep.join(str(i) for i in ids)
            return safe_results("/discover/movie", **params)

        f_lang = pool.submit(discover, genre_ids[:2], ",")      # must match both top genres
        rec_raw, sim_raw, lang_raw = f_rec.result(), f_sim.result(), f_lang.result()
        if lang_raw is not None and len(genre_ids) > 1 and len(lang_raw) < 6:
            wider = discover(genre_ids, "|")                    # fall back: match ANY genre
            if wider is not None:
                lang_raw = wider

    # Fall back to English text when the selected language has no translation.
    overview, tagline = d.get("overview") or "", d.get("tagline") or ""
    if (not overview) and language != "en-US":
        try:
            en = tmdb_cached(f"/movie/{movie_id}", 3600, language="en-US")
            overview, tagline = en.get("overview") or "", tagline or en.get("tagline") or ""
        except requests.RequestException:
            pass

    credits = d.get("credits") or {}
    movie = {
        "id": d.get("id"),
        "title": d.get("title"),
        "tagline": tagline,
        "overview": overview,
        "poster_path": d.get("poster_path"),
        "backdrop_path": d.get("backdrop_path"),
        "vote_average": d.get("vote_average"),
        "vote_count": d.get("vote_count"),
        "release_date": d.get("release_date"),
        "runtime": d.get("runtime"),
        "original_language": d.get("original_language"),
        "spoken_languages": [l.get("english_name") for l in d.get("spoken_languages", []) if l.get("english_name")],
        "genres": [{"id": g["id"], "name": g["name"]} for g in genres if g.get("id") and g.get("name")],
        "director": [c["name"] for c in credits.get("crew", []) if c.get("job") == "Director"][:2],
        "cast": [c["name"] for c in credits.get("cast", [])][:5],
        "trailer_key": pick_trailer((d.get("videos") or {}).get("results")),
    }

    recommended = slim_list(rec_raw, {movie_id}) if rec_raw is not None else None
    used = {movie_id} | {m["id"] for m in recommended or []}
    similar = slim_list(sim_raw, used) if sim_raw is not None else None
    used |= {m["id"] for m in similar or []}
    in_language = slim_list(lang_raw, used) if lang_raw is not None else None

    return jsonify(movie=movie, recommended=recommended, similar=similar,
                   in_language=in_language, language=lang2)


# ================= IMAGE PROXY (posters/backdrops) =================
# Posters are fetched by the server, so the browser never needs to reach image.tmdb.org
# (useful when your ISP blocks it).
@app.route("/img/<size>/<name>")
@login_required
def tmdb_image(size, name):
    if size not in IMG_SIZES or not IMG_NAME_RE.match(name):
        return Response(status=404)
    try:
        r = http.get(f"{TMDB_IMAGE_BASES[0]}/{size}/{name}", timeout=(5, 15))
        if r.status_code != 200:
            return Response(status=404)
    except requests.RequestException as exc:
        log.warning("Image fetch failed for %s/%s: %s", size, name, type(exc).__name__)
        return Response(status=502)
    ctype = r.headers.get("Content-Type", "image/jpeg")
    if not ctype.startswith("image/"):
        return Response(status=404)
    return Response(r.content, mimetype=ctype,
                    headers={"Cache-Control": "private, max-age=86400"})


# ================= RUN =================
if __name__ == "__main__":
    app.run(debug=IS_DEBUG)