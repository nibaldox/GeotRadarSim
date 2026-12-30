import {calibrateCost} from './asymmetric'
self.onmessage=({data})=>self.postMessage(calibrateCost(data.ratio))
