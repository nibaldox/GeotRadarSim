import {runPairs} from './paired'
self.onmessage=({data})=>self.postMessage(runPairs(data.seed,data.count))
