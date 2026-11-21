// Scripted demo of the daily caps. Usage: node tools/cap-demo/cap-demo.mjs http://localhost:5198 [count]
// Posts prompts to /api/generate and prints the status and the first response line of each.
// Every request comes from the same client address, so the visitor cap applies to all of them.
const base = (process.argv[2] ?? 'http://localhost:5198').replace(/\/$/, '');
const count = Number(process.argv[3] ?? 6);

for (let n = 1; n <= count; n += 1) {
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: `a small game, request ${n}` }),
  });
  const text = await res.text();
  const first = text.split('\n')[0] ?? '';
  const lastLine = text.trim().split('\n').pop() ?? '';
  let tag = '';
  try {
    const parsed = JSON.parse(lastLine);
    if (parsed.type === 'result') tag = ` offline=${String(parsed.result?.offline)}`;
    if (parsed.code) tag = ` code=${parsed.code}`;
  } catch {
    // Not JSON, print the plain status only.
  }
  console.log(`#${n} status ${res.status}${tag} first line: ${first.slice(0, 100)}`);
}
