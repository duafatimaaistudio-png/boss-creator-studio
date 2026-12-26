import {readFileSync} from 'node:fs'
import {insights} from './insights.mjs'
try {
  const raw=readFileSync(0,'utf8').replace(/^\uFEFF/,'')
  if(raw.length>1000000)throw new Error('Limit input to 1 million characters.')
  const input=JSON.parse(raw)
  console.log(JSON.stringify(insights(process.argv[2],input),null,2))
} catch(error) {
  console.error(error instanceof SyntaxError?'Invalid JSON.':error.message)
  process.exitCode=2
}
