import {runAdverse} from './adverse'
import {calibrateCost} from './asymmetric'
self.onmessage=({data})=>{
 const {advanceH}=calibrateCost(3)
 const rows=runAdverse(data.seed,data.count)
 self.postMessage({rows,advanceH})
}
