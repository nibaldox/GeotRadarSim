import { caseLabels, failureCase, type CaseName } from './failureCases'
import { backtest } from './backtestEngine'

const seeds = [901, 907, 911, 919, 929]
export function matrix(speedMin: number, fitMin: number) {
  return (Object.keys(caseLabels) as CaseName[]).map(name => {
    const stochastic = !['clean','linear','stable'].includes(name)
    const runs = (stochastic ? seeds : [901]).map(seed => {
      const { observed, truth } = failureCase(name,24,seed)
      const data = observed.filter(r=>r.time<=20)
      const result = backtest(data, truth, speedMin, fitMin)
      return {seed,...result}
    })
    const control = runs[0]!.truthH === null
    const cuts = runs.flatMap(r=>r.records.filter(p=>p.attempted))
    const errors = cuts.flatMap(c=>c.errorMin===null?[]:[Math.abs(c.errorMin)])
    const issued = cuts.filter(c=>c.failureH!==null).length
    const last = runs.flatMap(r=>{
      const at20=r.records[r.records.length-1]?.failureH
      return at20==null?[]:[at20]
    })
    return {name,control,runs,issued,total:cuts.length, falseCuts:control?issued:null,
      mae:errors.length?errors.reduce((a,b)=>a+b,0)/errors.length:null,
      last:last.length?last.reduce((a,b)=>a+b,0)/last.length:null,lastCount:last.length}
  })
}
export function matrixCsv(data: ReturnType<typeof matrix>,speedMin:number,fitMin:number) {
  const lines=['case_id,seed,speed_min,fit_min,cut_h,reference_h,status,forecast_h,error_min,r2']
  for (const group of data) for (const run of group.runs) for (const p of run.records) {
    lines.push([group.name,run.seed,speedMin,fitMin,p.cutH,run.truthH,
      !p.attempted?'excluded':p.failureH===null?'abstained':group.control?'false':'issued',
      p.failureH,p.errorMin,p.r2].join(','))
  }
  return lines.join('\r\n')+'\r\n'
}
