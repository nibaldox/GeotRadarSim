import { describe, expect, it, vi } from "vitest";
import { parsePlanDocument, serializePlanDocument, PlanDocumentError } from "./planDocument";
import type { Plan } from "../types/plan";
const empty: Plan = { name: "Plan", minedThresholdM: 2, nextPeriodNumber: 2, nextRadarNumber: 1, radars: [], periods: [{id: "P1", name: "Actual", date: null, terrainRef: null, areas: [], placements: []}] };
describe("documento del plan", () => {
  it("rechaza objetos con prototipo ajeno y no contamina objetos posteriores", () => {
    const foreign=Object.create({unexpected:true});
    const spy=vi.spyOn(JSON,"parse").mockReturnValueOnce(foreign);
    try {expect(()=>parsePlanDocument("{}")).toThrow(PlanDocumentError);} finally {spy.mockRestore();}
    expect(parsePlanDocument(serializePlanDocument(empty,"2026-12-04T15:30:00"))).toEqual(empty);
    expect(({} as {polluted?:unknown}).polluted).toBeUndefined();
  });
  it("hace ida y vuelta", () => {
    expect(parsePlanDocument(serializePlanDocument(empty, "2026-12-04T15:30:00"))).toEqual(empty);
  });
  it("rechaza NaN al serializar en lugar de convertirlo a null", () => {
    const invalid = {...empty, minedThresholdM: NaN};
    expect(() => serializePlanDocument(invalid,"2026-12-04T15:30:00")).toThrow(PlanDocumentError);
  });
  it("rechaza un corpus cerrado de tipos, límites y referencias", () => {
    const terrain={format:"SAMPLE",sampleAsset:"base",fileSha256:"a".repeat(64),fileBytes:8,resolution:2,rows:2,cols:2,bounds:{min_x:0,min_y:0,max_x:2,max_y:2,min_z:0,max_z:10},gridSha256:"b".repeat(64)};
    const radar={id:"R1",number:1,params:{modelId:"m",modelName:"Modelo",overrides:{rangeMin:null,rangeMax:null,elMin:null,elMax:null,azCenter:null,azWidth:null},scan:{timeMin:4,overridden:false,factorySweepDeg:150},effective:{min_range_m:0,max_range_m:100,elevation_min_deg:-90,elevation_max_deg:90,h_beam_width_deg:150,scan_pattern:"RAR",azimuth_range_deg:[-75,75]}}};
    const doc={format:"geotradar-radar-plan",version:1,savedAt:"2026-12-04T15:30:00",plan:{name:"Plan",minedThresholdM:2,nextPeriodNumber:2,nextRadarNumber:2,radars:[radar],periods:[{id:"P1",name:"Actual",date:null,terrain,areas:[],placements:[{radarId:"R1",kind:"installed",x:0,y:0,heightAboveGroundM:2,installGroundZ:0,installedInPeriodId:"P1",azCenterDeg:null,source:"manual"}]}]}};
    const parsed = parsePlanDocument(JSON.stringify(doc));
    for (const old of ["p1", "p2", "p3"]) {
      const legacy = JSON.parse(JSON.stringify(doc));
      legacy.plan.periods[0].terrain.sampleAsset = old;
      expect(() => parsePlanDocument(JSON.stringify(legacy))).toThrow("Este plan usa terrenos del ejemplo anterior, que ya no están disponibles. Para ver el ejemplo nuevo, recarga la página y elige «Plan de ejemplo».");
    }
    expect(parsed.radars[0]!.params.effective.max_range_m).toBe(100);
    const bidi = JSON.parse(JSON.stringify(doc));
    bidi.plan.name = "a\u202eb";
    expect(() => parsePlanDocument(JSON.stringify(bidi))).toThrow(PlanDocumentError);
    bidi.plan.name = "Fase \u05d0";
    expect(parsePlanDocument(JSON.stringify(bidi)).name).toBe("Fase \u05d0");
    const inverted = JSON.parse(JSON.stringify(doc));
    inverted.plan.periods[0].terrain.bounds.min_x = 1e8;
    inverted.plan.periods[0].terrain.bounds.max_x = 1e8 - 1;
    expect(() => parsePlanDocument(JSON.stringify(inverted))).toThrow(PlanDocumentError);
    const offByOne = JSON.parse(JSON.stringify(doc));
    offByOne.plan.periods[0].terrain.bounds.min_x = 1e8;
    offByOne.plan.periods[0].terrain.bounds.max_x = 1e8 + 1;
    expect(() => parsePlanDocument(JSON.stringify(offByOne))).toThrow(PlanDocumentError);
    const degenerate = JSON.parse(JSON.stringify(doc));
    degenerate.plan.periods[0].terrain.rows = 1;
    degenerate.plan.periods[0].terrain.bounds.max_y = 0;
    expect(() => parsePlanDocument(JSON.stringify(degenerate))).toThrow(PlanDocumentError);
    const zeroText = JSON.stringify(doc).replace('"x":0', '"x":-0');
    const zeroPlan = parsePlanDocument(zeroText);
    const zeroPlacement = zeroPlan.periods[0]!.placements[0]!.placement;
    expect(zeroPlacement.kind === "installed" && Object.is(zeroPlacement.x, -0)).toBe(false);
    const serialized = serializePlanDocument(zeroPlan, "2026-12-04T15:30:00");
    expect(serializePlanDocument(parsePlanDocument(serialized), "2026-12-04T15:30:00")).toBe(serialized);
    const invalid = {...parsed,radars:parsed.radars.map(r=>({...r,params:{...r.params,overrides:{...r.params.overrides,azCenter:NaN}}}))};
    expect(()=>serializePlanDocument(invalid,"2026-12-04T15:30:00")).toThrow(PlanDocumentError);
    type Mutation=(x:any)=>void;
    const mutations: [string,Mutation][]=[
      ["versión",x=>x.version=2],["formato",x=>x.format="otro"],["clave raíz",x=>x.extra=1],
      ["constructor",x=>x.plan.constructor=1],["prototype",x=>x.plan.prototype=1],
      ["umbral",x=>x.plan.minedThresholdM=0],["nombre",x=>x.plan.name="a\u0001b"],
      ["fecha",x=>x.plan.periods[0].date="2026-02-30"],["id repetido",x=>x.plan.periods.push(x.plan.periods[0])],
      ["radar repetido",x=>x.plan.radars.push(x.plan.radars[0])],["id inventado",x=>x.plan.periods[0].placements[0].installedInPeriodId="P2"],
      ["orden de colocaciones",x=>x.plan.periods[0].placements[0].radarId="R2"],["contador",x=>x.plan.nextPeriodNumber=1],
      ["hash",x=>x.plan.periods[0].terrain.fileSha256="x"],["bytes",x=>x.plan.periods[0].terrain.fileBytes=-1],
      ["resolución",x=>x.plan.periods[0].terrain.resolution=0],["dimensiones",x=>x.plan.periods[0].terrain.rows=100000],
      ["extensión",x=>x.plan.periods[0].terrain.bounds.max_x=999],["posición",x=>x.plan.periods[0].placements[0].x=1e9],
      ["altura",x=>x.plan.periods[0].placements[0].heightAboveGroundM=101],["azimut",x=>x.plan.periods[0].placements[0].azCenterDeg=361],
      ["rango negativo",x=>x.plan.radars[0].params.effective.min_range_m=-1],["rango invertido",x=>x.plan.radars[0].params.effective.min_range_m=101],
      ["elevación fuera",x=>x.plan.radars[0].params.effective.elevation_max_deg=91],["elevación invertida",x=>x.plan.radars[0].params.effective.elevation_min_deg=91],
      ["tiempo",x=>x.plan.radars[0].params.scan.timeMin=61],["override",x=>x.plan.radars[0].params.overrides.elMin=-91],
      ["área inválida",x=>x.plan.periods[0].areas=[{name:"Área a monitorear",vertices:[[0,0],[1,1],[2,2]]}]],
      ["muchas áreas",x=>x.plan.periods[0].areas=[{},{}]],["asset",x=>x.plan.periods[0].terrain.sampleAsset="p4"],
    ];
    for(const [label,mutate] of mutations){const copy=JSON.parse(JSON.stringify(doc));mutate(copy); expect(()=>parsePlanDocument(JSON.stringify(copy)),label).toThrow(PlanDocumentError);}
    expect(()=>parsePlanDocument(JSON.stringify(doc).replace('"name":"Plan"','"__proto__":{},"name":"Plan"'))).toThrow(PlanDocumentError);
    expect(()=>parsePlanDocument(JSON.stringify(doc).replace('"minedThresholdM":2','"minedThresholdM":1e400'))).toThrow(PlanDocumentError);
    expect(()=>parsePlanDocument(" ".repeat(1048577))).toThrow(PlanDocumentError);
    expect(()=>parsePlanDocument("[]")).toThrow(PlanDocumentError);
    expect(()=>parsePlanDocument("{")).toThrow(PlanDocumentError);
    expect(parsePlanDocument(JSON.stringify(doc)).radars).toHaveLength(1);
  });
  it("rechaza claves desconocidas y números no finitos", () => {
    const doc = JSON.parse(serializePlanDocument(empty, "2026-12-04T15:30:00"));
    doc.plan.extra = 1;
    expect(() => parsePlanDocument(JSON.stringify(doc))).toThrow(PlanDocumentError);
    expect(() => parsePlanDocument('{"format":"geotradar-radar-plan","version":1,"savedAt":"2026-12-04T15:30:00","plan":{"minedThresholdM":1e400}}')).toThrow(PlanDocumentError);
  });
});
