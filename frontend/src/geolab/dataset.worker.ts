import { generateDataset } from './dataset'

self.onmessage = ({data}) => {
  try {
    self.postMessage({batch:generateDataset(data.count,data.seed)})
  } catch {
    self.postMessage({error:true})
  }
}
