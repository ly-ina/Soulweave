import fs from 'node:fs'
let s = fs.readFileSync('core/tree/fact-key.mjs','utf8')
s = s.replace("  [/^<skill|^<system|^<context/a, 'inject:xml-block'],", "  [/^<skill|^<system|^<context/a, 'inject:xml-block'],\n  [/^\\[curator\\] 上下文 \\d+%/a, 'inject:curator-metric'],\n  [/^L1 整页缩略：\\d+px/a, 'inject:l1-thumb'],\n  [/^\\[model changed:/a, 'inject:model-changed'],")
s = s.replace("/a, 'inject", "/, 'inject")
fs.writeFileSync('core/tree/fact-key.mjs', s, 'utf8')
console.log('patched')
