import {runCalibration} from './calibration'
self.onmessage=({data})=>self.postMessage(runCalibration(data))
