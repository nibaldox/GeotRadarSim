import {ensemble} from './flowStudy'
self.onmessage=({data:{b,z,p,n}})=>{
 try{
  const result=ensemble(b,z,p,n,i=>self.postMessage({i}))
  self.postMessage({result})
 }catch{self.postMessage({error:true})}
}
