# Submission checklist

Maps each item of `reanimator.md` section 12 to a status. Only items verified in this repo are marked done.
Status: **done** (evidence given), **needs-user** (only the owner can do it), **later-deployment** (waits for a hosting choice).

| Item | Status | Evidence or next step |
|---|---|---|
| Live URL works for a first-time visitor with no login | later-deployment | Nothing is hosted yet. The app runs locally with `npm run dev`. `server/generate.ts` is portable and ready to wrap on a host. |
| Gallery works with zero API calls | done | Nine entries in `gallery/*.json` load in the browser with no request. `tools/browser-check/check.mjs` plays one with empty keys. |
| Live generation works, with rate limits and graceful failure | partly done | Rate limits, 429 messages and the offline stand-in are tested (`tests/api/`) and shown by `tools/cap-demo/run-demo.mjs`. Generation with real Gemini, Mistral or Groq keys has not been run: needs-user (add keys to `.env`). A hosted deployment needs a persistent store: later-deployment. |
| ROM download runs correctly in an independent CHIP-8 emulator | needs-user | The download produces a `.ch8` file. Nobody has tried it in another emulator yet. |
| Public repo with `.kiro/` visible, clear README, `THIRD_PARTY.md`, `.env.example` | partly done | `.kiro/` (six spec folders, steering, two hooks) is tracked and not ignored. README, `THIRD_PARTY.md` and `.env.example` exist. The repo is public only if the owner has set it so: needs-user. |
| README explains how Kiro was used, with examples | done | See the "How Kiro was used" section of `README.md`. |
| Demo video (about 3 minutes) | needs-user | Not recorded. |
| Submission text matches the official required fields, category Frankenstein | needs-user | The official rules and fields have not been checked against this repo. |
| No secrets in git history | done | Scan below. |

Other items not yet checked: the exact `.kiro/` requirement in the official rules (`reanimator.md` section 2 says to confirm it).

## Secret scan
Run with `git log -p --all` searched for `AIza[0-9A-Za-z_-]{20,}`, `gsk_[A-Za-z0-9]{20,}`, `sk-[A-Za-z0-9]{20,}` and `API_KEY\s*=\s*\S+`, plus `git grep` of the tree for the first three patterns and `git ls-files` for env files.
- Key-shaped strings in history: 0 for each of the three patterns.
- Key-shaped strings in the tree: 0.
- `API_KEY=` matches in history are empty assignments or code that sets an empty value. No value follows any of them.
- Tracked env files: only `.env.example`, and its three `*_API_KEY` lines are blank.
- No `.env` is tracked. `.gitignore` ignores `.env` and `.env.*` except `.env.example`.
