import fs from 'node:fs'
const p = 'core/tree/fact-key.mjs'
let s = fs.readFileSync(p, 'utf8')
const anchor = "  [/^\\[model changed:/, 'inject:model-changed'],\n]"
if (!s.includes(anchor)) { console.error('anchor not found'); process.exit(1) }
s = s.replace(anchor, "  [/^\\[model changed:/, 'inject:model-changed'],\n  [/^background job [a-z]+-/i, 'inject:background-job'],\n  [/^\\[curator\\]/, 'inject:curator-any'],\n]")
fs.writeFileSync(p, s, 'utf8')
console.log('patched', s.includes('background-job'))
