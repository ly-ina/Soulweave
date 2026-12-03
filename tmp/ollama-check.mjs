const r = await fetch('http://127.0.0.1:11434/api/tags');
const j = await r.json();
console.log(j.models?.map(m=>m.name).join('\n') || JSON.stringify(j).slice(0,300));
