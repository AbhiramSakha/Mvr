"""Run:  python check_tmdb.py
Checks your .env token and your connection to TMDb. Never prints the token itself."""
import os
import socket

import requests
from dotenv import load_dotenv

load_dotenv()
token = (os.getenv("TMDB_READ_ACCESS_TOKEN") or "").strip()

print("1) .env token ........", end=" ")
if not token:
    raise SystemExit("MISSING - add TMDB_READ_ACCESS_TOKEN to .env (no spaces around '=') and run again")
print(f"found ({len(token)} chars){'' if token.startswith('eyJ') else '  <-- does NOT start with eyJ: this looks like the API Key, not the Read Access Token'}")

print("2) DNS lookup ........", end=" ")
try:
    print(socket.gethostbyname("api.themoviedb.org"))
except OSError as e:
    raise SystemExit(f"FAILED ({e}) - no internet/DNS, or your network blocks TMDb. Try mobile hotspot or Google DNS 8.8.8.8")

print("3) TMDb request ......", end=" ")
try:
    r = requests.get("https://api.themoviedb.org/3/trending/movie/week",
                     headers={"Authorization": f"Bearer {token}", "accept": "application/json"}, timeout=10)
except requests.RequestException as e:
    raise SystemExit(f"FAILED ({type(e).__name__}) - the connection to TMDb is blocked or timing out")
if r.status_code == 200:
    print(f"OK - {len(r.json().get('results', []))} trending movies returned. Your token works.")
elif r.status_code == 401:
    print("401 Unauthorized - token is wrong or revoked. Generate a new 'API Read Access Token' at "
          "themoviedb.org > Settings > API and put it in .env")
else:
    print(f"HTTP {r.status_code}: {r.text[:200]}")