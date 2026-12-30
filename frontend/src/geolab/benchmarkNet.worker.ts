import {benchmarkNet} from './benchmarkNet'
self.onmessage=({data})=>self.postMessage(benchmarkNet(data.sigma,data.length))
