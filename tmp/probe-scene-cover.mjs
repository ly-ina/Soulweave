import '../io-node.mjs'
import { searchSceneCards } from '../core/recall.mjs'
import { wordsOf } from '../core/search.mjs'
const dir = 'E:/dsh_work/lanxi/notes/scene-cards'
const queries = [
  '第一次拳交',
  '小汐还记得第一次拳交的情景吗？',
  '纳说的不是让小汐去捞，而是纳说到一件事，小汐不需要去捞就能想起来，就像提过很多次的拳交小汐那样。',
  '小汐还记得第一次拳交是什么时候吗？那天的具体经过是什么？',
]
for (const q of queries) {
  const r = searchSceneCards({ sceneCardsDir: dir }, wordsOf(q), 5)
  console.log('\nQ:', q.slice(0, 56))
  console.log('  note:', r.note || '', 'entries:', (r.entries || []).length)
  for (const e of (r.entries || []).slice(0, 3)) console.log('   *', e.id, 'cover', e.cover, 'ratio', (e.coverRatio ?? 0).toFixed(2))
}
