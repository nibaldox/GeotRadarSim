import {runCalibration} from './calibration'
import {runValidation} from './validation'
self.onmessage=({data})=>{
 const calibration=runCalibration({seed:23,coverage:.9,noiseSigma:.05})
 self.postMessage(runValidation(calibration,data))
}
