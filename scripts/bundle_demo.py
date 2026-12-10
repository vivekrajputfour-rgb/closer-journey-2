#!/usr/bin/env python3
"""Inlines css + js into one HTML file (demo mode). Usage: python3 scripts/bundle_demo.py out.html"""
import re, sys
from pathlib import Path
root = Path(__file__).resolve().parent.parent / "site"
h = (root / "index.html").read_text()
h = h.replace('<link rel="stylesheet" href="app.css">', "<style>" + (root / "app.css").read_text() + "</style>")
h = re.sub(r'<script src="([^"]+)"></script>', lambda m: "<script>" + ("window.__CONFIG__={supabaseUrl:'',supabaseAnonKey:''};" if m.group(1) == "config.js" else (root / m.group(1)).read_text().replace("</script>", "<\\/script>")) + "</script>", h)
Path(sys.argv[1]).write_text(h)
print("wrote", sys.argv[1], len(h) // 1024, "KB")
