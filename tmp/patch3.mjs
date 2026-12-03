import fs from 'node:fs'
const p = 'core/tree/fact-key.mjs'
let s = fs.readFileSync(p, 'utf8')
const anchor = "  [/^<skill|^<system|^<context/, 'inject:xml-block'],\n]"
if (!s.includes(anchor)) { console.error('anchor not found'); process.exit(1) }
const add = "  [/^<skill|^<system|^<context/, 'inject:xml-block'],\n  [/^\\[curator\\] 上下文 \\d+%/, 'inject:curator-metric'],\n  [/^L1 整页缩略：\\d+px/, 'inject:l1-thumb'],\n  [/^\\[model changed:/, 'inject:model-changed'],\n]"
s = s.replace(anchor, add)
fs.writeFileSync(p, s, 'utf8')
console.log('patched', s.includes('curator-metric'))
