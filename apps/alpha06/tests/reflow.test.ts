import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutIssues, modes } from '../scripts/reflowCases.mjs'

test('reflow covers narrower layouts separately from text-only enlargement',()=>{
  assert.deepEqual(modes.filter(([, , ,scale])=>scale===1).map(([,w,h])=>[w,h]),[[640,512],[320,256]])
  assert.deepEqual(modes.filter(([, , ,scale])=>scale===2).map(([,w])=>w),[390,1366])
})

test('measure against the requested viewport, even if a mobile browser expanded innerWidth',()=>{
  const sheet={label:'help',width:388,scrollWidth:388,height:500,scrollHeight:900,scrollable:true}
  assert.deepEqual(layoutIssues(390,390,[sheet]),[])
  assert.deepEqual(layoutIssues(390,497,[sheet]),['page width 497 exceeds 390'])
  assert.deepEqual(layoutIssues(390,390,[{...sheet,scrollWidth:411}]),['help'])
  assert.deepEqual(layoutIssues(390,390,[{...sheet,scrollable:false}]),['help'])
  assert.deepEqual(layoutIssues(390,390,[{...sheet,width:0}]),[])
})
