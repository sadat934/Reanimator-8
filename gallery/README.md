# Gallery

Games that load instantly, with no network call and no model. Each `*.json` file in this folder is one entry. The page reads them at build time (`src/ui/gallery-data.ts`) and shows each one with the label from its `provenance` field.

## Schema
```json
{
  "title": "Dodge",
  "prompt": "slide left and right to dodge falling blocks",
  "source": "# the Octo source text ...",
  "romBase64": "En3A...",
  "provenance": "hand-written example",
  "provider": "gemini",
  "note": "optional note shown next to the label"
}
```
| Field | Type | Rules |
|---|---|---|
| `title` | string | Not empty. Unique in the gallery. |
| `prompt` | string | The request that produced the game, or a short description. Not empty. |
| `source` | string | The Octo source. Not empty. |
| `romBase64` | string | The compiled ROM as base64. Must decode to 1 to 3584 bytes. A test checks that it equals `compile(source).rom` and passes the headless harness. |
| `provenance` | `"pre-generated"` or `"hand-written example"` | Required. This exact text is the label in the UI. Any other value makes the entry invalid. |
| `provider` | string | Required for `pre-generated` (the model that wrote it, for example `gemini`). Absent for `hand-written example`. Never `mock` or `offline`. |
| `note` | string, optional | Shown next to the label. When there is no note, a `pre-generated` entry shows `via <provider>`. |

Invalid files are skipped and reported by `loadGallery`, they never break the page.

## Provenance rules
- `hand-written example`: a person wrote the Octo source. The nine entries shipped now are all of this kind. Their sources live in `gallery/sources/*.8o` and are listed in `gallery/sources/manifest.json`. Bounce, Catch, Etch and Runner are copies of `examples/*.8o` (the originals stay in `examples/`, the prompts use them). Dodge, Squash, Target, Chase and Hopper are new.
- `pre-generated`: a live model (Gemini, Mistral or Groq) wrote the source through the reanimate loop and the harness accepted it. Only `npm run gallery:generate` writes this value, and it needs real keys. No entry is labeled `pre-generated` until that has run.
- The offline stand-in is never stored as an entry.

## Commands
```
npm run gallery:build
```
Compiles every source in the manifest, runs each ROM through the headless harness, and writes `gallery/<name>.json` with provenance `hand-written example`. It stops with a clear message on a compile error or a failed harness run. Entries that already have provenance `pre-generated` are only re-verified (recompile the stored source and compare the ROM). They are never overwritten or relabeled. A JSON file that is not in the manifest and is not `pre-generated` is an error.

```
npm run gallery:generate
```
Same as `npm run gallery:build -- --generate`. (PowerShell drops the `--`, so use `gallery:generate` there, or run the `--` form from cmd.) Put at least one key and its model name in `.env` first (see `.env.example`). For each prompt in the manifest's `generate` list it runs the reanimate loop (3 attempts), refuses any answer from the offline stand-in, and writes `gallery/<slug>.json` with provenance `pre-generated` and the provider name. An existing file with the same slug is skipped. With no live provider it prints that nothing was generated, writes nothing, and exits with code 1. Run `npm run gallery:build` afterwards to re-verify everything.
