import {checkTie} from './checkTie'
self.onmessage=({data})=>self.postMessage(checkTie(data.sigma))
