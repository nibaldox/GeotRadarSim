import {predict,type Observation} from './forecast'
import {fitVoight} from './voight'

export function compareModels(rows:readonly Observation[]){
 const inv=predict(rows,60,180)
 const fixed=fitVoight(rows,true)
 const free=fitVoight(rows)
 return [
  {model:'Inversa lineal',failureH:inv.failureH,alpha:2,rmse:null,reason:inv.reason},
  {model:'Voight · α fijo',failureH:fixed?.failureH??null,alpha:2,rmse:fixed?.rmse??null,reason:fixed?'Ajuste integrado':'Ajuste no admisible'},
  {model:'Voight · α libre',failureH:free?.failureH??null,alpha:free?.alpha??null,rmse:free?.rmse??null,reason:free?'Ajuste integrado':'Ajuste no admisible'},
 ]
}
