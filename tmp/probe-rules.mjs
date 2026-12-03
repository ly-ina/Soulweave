import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true });
const q = (s, ...a) => db.prepare(s).all(...a);
const RULES = [
  ['ps-one-shot', /^只做一件事：调用/],
  ['memory-dream', /^请调用 memory_dream/],
  ['mem-patrol', /^\[记忆巡检\]/],
  ['rule-memdb', /^记忆库在 \.dsh-meow/],
  ['rule-soulweave', /^魂织是人格层插件，路径/],
  ['rule-vault', /^vault 打不开是设计不是损坏/],
  ['rule-draw', /^画图只有一套/],
  ['rule-bili', /^判断视频内容读字幕原文/],
  ['garden-channel', /^\[花园通道\]/],
  ['screen-event', /^\[看屏幕\]/],
  ['subagent-done', /^Background subagent .* finished/],
  ['agent-msg', /^Agent session-.* sent a message/],
  ['sys-prompt-en', /earlier messages as well when a finding changes/],
  ['dsml', /｜｜DSML｜｜/],
  ['thinking-xml', /<thinking>/],
  ['img-placeholder', /^（伊纳发来 \d+ 张图片，已存为 /],
  ['skill-inject', /^<skill|^<system|^<context/],
];
const frags = q(`select id, text, role, sid from frag`);
const hit = new Map();
for (const r of frags) {
  for (const [name, re] of RULES) if (re.test(r.text)) { let a = hit.get(name); if (!a) hit.set(name, a = { n: 0, sids: new Set(), ex: r.text.slice(0,50) }); a.n++; a.sids.add(r.sid); break; }
}
for (const [k, v] of [...hit.entries()].sort((a,b)=>b[1].n-a[1].n)) console.log(k, 'frags=' + v.n, 'sids=' + v.sids.size, '|', v.ex.replace(/\s+/g,' '));
console.log('total hit frags', [...hit.values()].reduce((a,b)=>a+b.n,0), '/', frags.length);
// summaries on hit frags
const ids = new Set(frags.filter(r => RULES.some(([,re]) => re.test(r.text))).map(r=>r.id));
console.log('summary rows on hit frags', q(`select count(*) c from summary where primary_frag_id in (${[...ids].map(()=>'?').join(',')})`, ...ids)[0].c);
