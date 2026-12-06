# MemoriMap – Stage 1

A mobile-first, installable web app (PWA) to save, connect and rediscover your memories.

## What works in Stage 1
- Welcome screens, sign up / log in (accounts stored on this device, passwords hashed)
- Add / edit / delete memories: title, description, date, category, people, tags, optional photo, optional location
- Home dashboard, My Memories (search + filters), Timeline, Memory Map, Settings (export, delete data, log out)
- "Ask My Memory": answers only from your saved memories (built-in search, no invented facts)
- Tag / category / people suggestions, summaries, connections between memories, Smart Recall
- Installable on Android, works offline (map tiles need internet)

## What is NOT there yet (Stage 2)
- Accounts and memories synced in the cloud (Supabase) – right now data lives only in this browser
- Real AI model (answers in natural language) through a secure server function

## Files
| File | Role |
|---|---|
| index.html | The structure of all screens |
| styles.css | Colors, rounded cards, animations |
| app.js | All the logic |
| sw.js | Service worker (offline support) |
| manifest.webmanifest | Makes the app installable |
| offline.html | Page shown if nothing is cached |
| icon-*.png | App icons |

## Try it on your computer
The app must be served over http://localhost or https (opening index.html by double-click will not work).

    cd memorimap
    python3 -m http.server 8000

Then open http://localhost:8000

## Publish it (free) so you can install it on your phone
Any static host with HTTPS works: Netlify (drag and drop the folder at app.netlify.com/drop), Cloudflare Pages, or GitHub Pages.
Then open the address in Chrome on Android, and use the menu ⋮ → "Install app" (or the Install button in the app).

## When you change a file
Change `CACHE_VERSION` in sw.js (v1 → v2) so phones download the new version.
