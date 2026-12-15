"""Refresh the local phrase index from the rulebook and selected public RP sources.
Run offline from deployment using Python 3, requests and beautifulsoup4.
No player inputs are used. Persist only short digests and source attribution.
"""
import hashlib, json, re, unicodedata
from pathlib import Path
import requests
from bs4 import BeautifulSoup
here = Path(__file__).resolve().parent
sources = {
    "Vega City": "https://www.vegacity.in/rules",
    "Horizon RP": "https://horizonrp.in/rules",
    "CMG": "https://www.cmgstudios.net/rules.html",
    "KFCRP": "https://www.kfcrp.com/guides/server-rules.html",
}
def fingerprints(text):
    words = re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).lower())
    return {hashlib.sha256(" ".join(words[i:i+8]).encode()).hexdigest()[:20]
            for i in range(len(words)-7)}

rules = (here.parents[1] / "Frontend/src/pages/RulesPage.jsx").read_text(encoding="utf-8")
local = set().union(*(fingerprints(p) for p in re.findall(r'content="([^"]+)"',rules)))
out = [{"name": "LSReborn rules", "url": None, "phrases": sorted(local)}]
for name,url in sources.items():
    try:
        res = requests.get(url,timeout=12)
        res.raise_for_status()
        soup = BeautifulSoup(res.content, "html.parser")
        for el in soup.select("nav,header,footer,script,style,aside"):
            el.decompose()
        text = soup.get_text(" ", strip=True)
        if not re.search(r"meta.?gaming|power.?gaming|roleplay rules", text, re.I):
            raise ValueError("rule text missing")
        phrases = fingerprints(text)
        if len(phrases) < 120:
            raise ValueError("insufficient text")
        out.append({"name":name,"url":url,"phrases":sorted(phrases)})
    except (ValueError, requests.RequestException) as err:
        print(name, type(err).__name__)
print([(s["name"], len(s["phrases"])) for s in out])
if len(out)<2:
    raise RuntimeError("No external sources indexed. Keeping previous copy.")
(here / "sources.json").write_text(json.dumps(out,separators=(",",":"))+"\n",encoding="utf-8")
