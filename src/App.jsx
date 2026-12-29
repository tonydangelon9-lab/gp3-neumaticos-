import { useState, useMemo, useEffect, useRef } from "react";
import FIN2027_HTML from "./finanzas2027.html?raw";

const C = {
red:"#E8001D",dark:"#f4f5f8",dark2:"#ffffff",dark3:"#ffffff",dark4:"#eceef3",
border:"#e3e5ec",border2:"#d2d5e0",white:"#ffffff",text:"#16161d",gray:"#5c5c70",gray2:"#9a9ab0",
green:"#00a884",orange:"#ef6c00",yellow:"#c8920a",
};

const ADMIN_PIN    = "A2030";
const VERSION = "v2026.12.29-A";
const VENDEDOR_PIN = "N2030";
const ENTRADAS_PIN = "E2030";
const MERCH_PIN = "M2030";
const INSCRIPCION_PIN = "I2030";
const PRESENTACION_PIN = "P2030";
// MODO MOTO4: el PIN NO vive aquí — se valida en el servidor (Apps Script MOTO4 COSTOS).
const MOTO4_URL = "https://script.google.com/macros/s/AKfycbw1Rli-JROb--WxbPkpbHlgyCBPbGAgkpqOraNiN1Wf-1dcpZ5hzPjc0E7sIgEkyUoA/exec";
const EMAIL_DESTINO = "Francisca@gp3chile.cl";
const SHEETS_URL   = "https://script.google.com/macros/s/AKfycbxh0cN7SV9tZtR0bgvZH6ysGzxQgApFiKn7O4C9mN7HUV8h3hWpLbq2fqYbw5XV1Jk3/exec";
const FOTO_URL     = "https://pkpass-34330692548.southamerica-east1.run.app/foto";
// ⚠️ PENDIENTE: pegar aquí el valor real de PANEL_KEY (Apps Script "NEUMÁTICOS" → Propiedades del script).
// Sin este valor, el backend responde "unauthorized" a casi toda lectura/escritura (ver auditoría 4-ago-2026).
// Igual que los PIN de arriba, esta clave queda visible en el código público del panel: no es secreta
// frente a quien abra el archivo, solo evita que cualquier bot anónimo golpee el endpoint.
const PANEL_KEY = "8sOf6WB4RZ4IvccD1R1JEaS9lTu7IAlf";

// Ronda 17: entrada directa desde los íconos del teléfono. panel.gp3sports.lat/moto4 muestra solo la clave de Moto4 y
// panel.gp3sports.lat/admin solo la clave de Admin (y abre «⚡ Rápido»). Las claves se siguen pidiendo cada vez.
const APP_ENTRADA=(()=>{try{const p=String(window.location.pathname||"").replace(/\/+$/,"").toLowerCase();return p==="/moto4"?"moto4":p==="/admin"?"admin":null;}catch(e){return null;}})();

// Agrega ?key=... (o &key=... si ya hay otros parámetros) a cualquier URL del backend NEUMÁTICOS.
function withKey(url) {
  return url + (url.indexOf("?") === -1 ? "?" : "&") + "key=" + encodeURIComponent(PANEL_KEY);
}

// OJO: la clave va en la URL (withKey), NO solo en el cuerpo. Motivo: en "set_config" el cuerpo
// ya usa el campo "key" para el NOMBRE de la config (ej. "aranceles_json") y pisaría la clave —
// eso hacía que el servidor rechazara como "unauthorized" todos los guardados de Gestión/Administración
// (bug detectado en vivo el 5-ago-2026). El backend acepta la clave por URL para todos los POST.
// v2026.11.13-D: cada teléfono se identifica (id corto + versión) para que el registro de stock (hoja Stock_Log) diga quién hizo cada movimiento.
const DEV_ID=(()=>{try{let d=localStorage.getItem("gp3_dev_id");if(!d){d="tel-"+Math.random().toString(36).slice(2,7);localStorage.setItem("gp3_dev_id",d);}return d;}catch(e){return "tel-?";}})();
async function syncSheets(type, data) {
try {
 await fetch(withKey(SHEETS_URL), {
   method:"POST", mode:"no-cors",
   headers:{"Content-Type":"application/json"},
   body:JSON.stringify({type,key:PANEL_KEY,dispositivo:DEV_ID+" "+VERSION,...data})
 });
} catch(e){console.log("Sync error:",e);}
}

async function syncAllVentas(ventas) {
try {
 await fetch(withKey(SHEETS_URL), {
   method:"POST", mode:"no-cors",
   headers:{"Content-Type":"application/json"},
   body:JSON.stringify({type:"reset_ventas",key:PANEL_KEY,ventas})
 });
} catch(e){console.log("Sync error:",e);}
}

// Guarda una clave de Config (set_config) y, después, vuelve a leerla del servidor para confirmar
// que realmente quedó guardada — en vez de asumir éxito apenas se dispara el pedido.
// Devuelve {ok:true} o {ok:false, motivo}. payload DEBE incluir _ts (para comparar contra lo leído).
async function guardarConfigVerificado(configKey, payload) {
  await syncSheets("set_config", { key: configKey, value: JSON.stringify(payload) });
  await new Promise((r) => setTimeout(r, 900));
  try {
    const res = await fetch(withKey(SHEETS_URL + "?t=" + Date.now()));
    const json = await res.json();
    if (!json || !json.ok) return { ok: false, motivo: "sin_autorizacion" };
    const raw = json.config && json.config[configKey];
    if (!raw) return { ok: false, motivo: "no_encontrado" };
    let remote;
    try { remote = JSON.parse(raw); } catch (e) { return { ok: false, motivo: "json_invalido" }; }
    if ((remote._ts || 0) === payload._ts) return { ok: true };
    return { ok: false, motivo: "no_coincide" };
  } catch (e) {
    return { ok: false, motivo: "error_red" };
  }
}

// Vuelve a leer las ventas desde el servidor y confirma que una venta con este id realmente está ahí
// (se usa después de cobrar o editar un pago de inscripción, para no confiar en el éxito optimista).
async function verificarVentaGuardada(id) {
  try {
    const res = await fetch(withKey(SHEETS_URL + "?t=" + Date.now()));
    const json = await res.json();
    if (!json || !json.ok || !Array.isArray(json.ventas)) return false;
    return json.ventas.some((row) => row && String(row[0]) === String(id));
  } catch (e) {
    return false;
  }
}

// Vuelve a leer desde el servidor y confirma que una venta BORRADA realmente quedó borrada ahí
// (venta_delete viaja no-cors: el cliente nunca sabe si el POST llegó de verdad al backend).
// Antes solo se verificaba el alta de la venta nueva, nunca la baja de la vieja — si el borrado
// fallaba en silencio, la venta pendiente vieja quedaba viva en la planilla y volvía a aparecer
// (reporte de Antonio, 12-ago-2026: "hice el pago... volvió a aparecer que no estaba pagado").
async function verificarVentaBorrada(id) {
  try {
    const res = await fetch(withKey(SHEETS_URL + "?t=" + Date.now()));
    const json = await res.json();
    if (!json || !json.ok) return false;
    const borr = new Set((json.borrados || []).map((x) => Number(x)).filter(Boolean));
    if (borr.has(Number(id))) return true;
    if (Array.isArray(json.ventas) && !json.ventas.some((row) => row && String(row[0]) === String(id))) return true;
    return false;
  } catch (e) {
    return false;
  }
}

// Lee SOLO el stock del servidor y lo devuelve normalizado {pid:{bodega,transito,flotante}}, o null si
// la lectura falla. Se usa antes de escribir stock (para partir del dato real) y para verificar después.
async function leerStockServidor() {
  try {
    // Con tope de 8 s: un fetch colgado (cambio wifi↔4G) no puede dejar una venta sin descuento ni la pestaña Stock bloqueada.
    let signal; try { signal = AbortSignal.timeout ? AbortSignal.timeout(8000) : (() => { const c = new AbortController(); setTimeout(() => c.abort(), 8000); return c.signal; })(); } catch (e) { signal = undefined; }
    const res = await fetch(withKey(SHEETS_URL + "?t=" + Date.now()), signal ? { signal } : undefined);
    const json = await res.json();
    if (!json || !json.ok || !Array.isArray(json.stock)) return null;
    const out = {};
    for (let i = 1; i < json.stock.length; i++) {
      const row = json.stock[i];
      const id = (row && row[0] != null) ? row[0].toString().trim() : "";
      if (!id) continue;
      out[id] = { bodega: Number(row[3]) || 0, transito: Number(row[4]) || 0, flotante: Number(row[5]) || 0 };
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch (e) {
    return null;
  }
}

// Barra reutilizable: botón Guardar + estado real (no optimista) para las pestañas de configuración.
function GuardarBar({ estado, onGuardar, label, hora }) {
  const txt =
    estado === "guardando" ? "Guardando…" :
    estado === "ok" ? "✓ Guardado en Google" + (hora ? " · " + hora.toLocaleTimeString("es-AR") : "") :
    estado === "error" ? "✗ No se pudo guardar — prueba de nuevo (revisa conexión / PANEL_KEY)" :
    "Hay cambios sin guardar — toca Guardar";
  const color = estado === "ok" ? "#00a884" : estado === "error" ? "#E8001D" : "#5c5c70";
  return (
    <div style={{ display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#eceef3",border:`1px solid ${color}55`,borderRadius:8,padding:"8px 10px",marginTop:10 }}>
      <span style={{ flex:1,minWidth:150,fontSize:11,color,fontWeight:600 }}>{txt}</span>
      <button
        onClick={onGuardar}
        disabled={estado === "guardando"}
        style={{ background: estado==="error" ? "#E8001D" : "#00a884", color:"#06141c", border:"none", borderRadius:8, padding:"8px 16px", cursor: estado==="guardando" ? "wait" : "pointer", fontFamily:"'Barlow Condensed',sans-serif", fontWeight:700, fontSize:13, letterSpacing:1, textTransform:"uppercase", opacity: estado==="guardando" ? 0.6 : 1 }}
      >💾 Guardar {label}</button>
    </div>
  );
}

// Caché de códigos VIP emitidos (para validar el QR en la puerta).
let _vipCache={ts:0,set:null,info:{}};
async function fetchVipCodes(){
const now=Date.now();
if(_vipCache.set&&now-_vipCache.ts<60000)return _vipCache;
try{
 const r=await fetch(withKey(SHEETS_URL+"?tipo=vip_codes&t="+now));
 const j=await r.json();
 if(j&&j.ok&&Array.isArray(j.codes)){
   const set=new Set();const info={};
   j.codes.forEach(c=>{const k=(""+(c.code||"")).trim();if(k){set.add(k);info[k]=c;}});
   _vipCache={ts:now,set,info};
 }
}catch(e){}
return _vipCache;
}

const PRODUCTOS = [
{id:"m110sc1",  tipo:"Delantero", label:"Modelo 110 SC1",  precios:{USD:500, ARS:700000}},
{id:"m140sc1",  tipo:"Trasero",   label:"Modelo 140 SC1",  precios:{USD:500, ARS:700000}},
{id:"m120sc1",  tipo:"Delantero", label:"Modelo 120 SC1",  precios:{USD:300, ARS:415000}},
{id:"m180sc2",  tipo:"Trasero",   label:"Modelo 180 SC2",  precios:{USD:400, ARS:555000}},
{id:"m200sc1",  tipo:"Trasero",   label:"Modelo 200 SC1",  precios:{USD:400, ARS:555000}},
{id:"m200sc2",  tipo:"Trasero",   label:"Modelo 200 SC2",  precios:{USD:400, ARS:555000}},
{id:"m200sc3",  tipo:"Trasero",   label:"Modelo 200 SC3",  precios:{USD:400, ARS:555000}},
{id:"m120rain", tipo:"Delantero", label:"Modelo 120 RAIN", precios:{USD:300, ARS:415000}},
{id:"m200rain", tipo:"Trasero",   label:"Modelo 200 RAIN", precios:{USD:400, ARS:555000}},
];

const STOCK0 = {
m110sc1: {bodega:13,transito:0,flotante:0},
m140sc1: {bodega:13,transito:0,flotante:0},
m120sc1: {bodega:38,transito:0,flotante:0},
m180sc2: {bodega:6, transito:0,flotante:0},
m200sc1: {bodega:80,transito:0,flotante:0},
m200sc2: {bodega:0, transito:0,flotante:0},
m200sc3: {bodega:0, transito:0,flotante:0},
m120rain:{bodega:0, transito:0,flotante:0},
m200rain:{bodega:0, transito:0,flotante:0},
};

const CIRCUITOS_BASE = [
{id:"f1",num:"1ª",nombre:"Termas de Río Hondo",      inicio:"2026-04-03",fin:"2026-04-05"},
{id:"f2",num:"2ª",nombre:"Toay",                     inicio:"2026-05-22",fin:"2026-05-24"},
{id:"f3",num:"3ª",nombre:"San Nicolás",               inicio:"2026-06-19",fin:"2026-06-21"},
{id:"f4",num:"4ª",nombre:"Concordia",                 inicio:"2026-08-07",fin:"2026-08-09",sinJueves:true},
{id:"f5",num:"5ª",nombre:"San Juan Villicum",         inicio:"2026-09-04",fin:"2026-09-06"},
{id:"f6",num:"6ª",nombre:"Termas de Río Hondo 2",    inicio:"2026-10-09",fin:"2026-10-11"},
{id:"f7",num:"7ª",nombre:"San Juan Villicum — Final", inicio:"2026-11-13",fin:"2026-11-15"},
// TEMPORADA 2027 (v2026.12.21-T): solo CAV. Calendario confirmado por Antonio el 21-12-2026 como vigente «por ahora».
// Códigos nuevos (27f1…27f8) y nombres únicos: así nada de 2027 se mezcla con 2026 (antes se buscaba también por nombre).
// Las fechas 2026 (f1…f7) quedan exactamente iguales.
{id:"27f1",num:"1ª",nombre:"Buenos Aires (mar 2027)",           inicio:"2027-03-19",fin:"2027-03-21",temp:2027},
{id:"27f2",num:"2ª",nombre:"San Juan Villicum (may 2027)",      inicio:"2027-05-14",fin:"2027-05-16",temp:2027},
{id:"27f3",num:"3ª",nombre:"Termas de Río Hondo (jun 2027)",    inicio:"2027-06-25",fin:"2027-06-27",temp:2027},
{id:"27f4",num:"4ª",nombre:"Buenos Aires (ago 2027)",           inicio:"2027-08-20",fin:"2027-08-22",temp:2027},
{id:"27f5",num:"5ª",nombre:"Termas de Río Hondo (sep 2027)",    inicio:"2027-09-17",fin:"2027-09-19",temp:2027},
{id:"27f6",num:"6ª",nombre:"San Juan Villicum (oct 2027)",      inicio:"2027-10-22",fin:"2027-10-24",temp:2027},
{id:"27f7",num:"7ª",nombre:"San Juan Villicum (nov 2027)",      inicio:"2027-11-12",fin:"2027-11-14",temp:2027},
{id:"27f8",num:"8ª",nombre:"Buenos Aires — Final (dic 2027)",   inicio:"2027-12-10",fin:"2027-12-12",temp:2027},
];
// Temporada de una fecha. Lo que no es una fecha 2027 (f1…f7, "superbike", "sanjuan", vacío) cuenta como 2026, igual que hoy.
const TEMP_DE=c=>(c&&c.temp)||2026;
const tempDeId=id=>{const c=CIRCUITOS_BASE.find(x=>x.id===id);if(c)return TEMP_DE(c);const m=/^t(20\d\d)-/.exec(String(id||""));return m?Number(m[1]):2026;};
const circsDeTemp=t=>CIRCUITOS_BASE.filter(c=>TEMP_DE(c)===t);
const TEMPORADAS=[...new Set(CIRCUITOS_BASE.map(TEMP_DE))].sort();
// Preinscripción de temporada (formulario 2027: circ_id "t2027-cav"): el piloto se preinscribe UNA vez y aparece en
// cada fecha 2027 para cobrarle. El cobro se guarda con el código de la fecha (27f1…), no con el de la temporada.
const preTempDe=fid=>{const t=tempDeId(fid);return (t>=2027&&CIRCUITOS_BASE.some(c=>c.id===fid))?("t"+t+"-cav"):null;};
const _nomPil=p=>String(((p&&p.nombre)||"")+" "+((p&&p.apellido)||"")).normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
// Mismo piloto: mismo DNI, o mismo nombre cuando a alguno de los dos le falta el DNI (dos DNI distintos = dos pilotos).
const _dniPil=p=>String((p&&p.dni)||"").toUpperCase().replace(/[^0-9K]/g,"");
const _setPil=arr=>{const st={d:new Set(),n:new Map()};(arr||[]).forEach(p=>{const d=_dniPil(p),n=_nomPil(p);if(d)st.d.add(d);if(n){if(!st.n.has(n))st.n.set(n,new Set());st.n.get(n).add(d);}});return st;};
const _yaEsta=(st,p)=>{const d=_dniPil(p),n=_nomPil(p);if(d&&st.d.has(d))return true;if(!n||!st.n.has(n))return false;const ds=st.n.get(n);return !d||ds.has("");};
const _esTempId=id=>/^t20\d\d-/.test(String(id||""));
// Preinscritos de una fecha: los de la fecha + los de la temporada (sin repetir al mismo piloto).
const inscDeFecha=(arr,fid)=>{const c=CIRCUITOS_BASE.find(x=>x.id===fid);const base=(arr||[]).filter(p=>p&&(p.circ_id===fid||(c&&p.circuito===c.nombre)));const pt=preTempDe(fid);if(!pt)return base;const ya=_setPil(base);return base.concat((arr||[]).filter(p=>p&&p.circ_id===pt&&!_yaEsta(ya,p)));};

const COSTO_NETO_ARS = {
m110sc1:211769, m140sc1:239338, m120sc1:221891, m180sc2:286408,
m200sc1:292350, m200sc2:292350, m200sc3:292350, m120rain:221891, m200rain:292350,
};

const COSTOS_DEFAULT = {
m110sc1: {valor:211769,moneda:"ARS"},
m140sc1: {valor:239338,moneda:"ARS"},
m120sc1: {valor:221891,moneda:"ARS"},
m180sc2: {valor:286408,moneda:"ARS"},
m200sc1: {valor:292350,moneda:"ARS"},
m200sc2: {valor:0,moneda:"ARS"},
m200sc3: {valor:0,moneda:"ARS"},
m120rain:{valor:0,moneda:"ARS"},
m200rain:{valor:0,moneda:"ARS"},
};

const ADMIN_DEFAULT = {
iva:21, tc:1400,
estructura:[
 {id:"e1",nombre:"Patricia",valor:0,pctGP3:60},
 {id:"e2",nombre:"Francisca",valor:0,pctGP3:50},
 {id:"e3",nombre:"Arriendo de local",valor:0,pctGP3:100},
],
fechas:{
 f1:{ivaMode:"neto",estPct:30,insc:21470000,track:1837000,entr:2970000,neuManual:{on:true,venta:87925000,costo:47300000},costos:[
  {id:"t1",nombre:"Autódromo",valor:14000000,factura:true},
  {id:"t2",nombre:"Camod",valor:10000000,factura:false},
  {id:"t3",nombre:"Rendición Antonio",valor:7860655,factura:false},
  {id:"t4",nombre:"TV (total)",valor:9400000,factura:true},
  {id:"t5",nombre:"Banderilleros",valor:2693031,factura:false},
  {id:"t6",nombre:"Rescatista",valor:2511281,factura:false},
  {id:"t7",nombre:"Meta Add",valor:1879832,factura:true},
  {id:"t8",nombre:"Rendición Paty",valor:1426826,factura:false},
  {id:"t9",nombre:"Francisca",valor:939916,factura:false},
  {id:"t10",nombre:"Locución",valor:602709,factura:false},
  {id:"t11",nombre:"Bomberos",valor:600000,factura:false},
  {id:"t12",nombre:"Hotel TV",valor:580000,factura:true},
  {id:"t13",nombre:"Guardia Nocturna",valor:562527,factura:false},
  {id:"t14",nombre:"Sonido",valor:401805,factura:false},
  {id:"t15",nombre:"Staff (Ivonne/Martín/Juan Pablo/Agustín)",valor:1801506,factura:false},
 ]},
 f2:{ivaMode:"neto",estPct:25,insc:13620000,track:6760000,entr:3955000,neuManual:{on:true,venta:52000000,costo:27500000},costos:[
  {id:"y1",nombre:"Camod",valor:10000000,factura:false},
  {id:"y2",nombre:"Autódromo + saldo",valor:9184338,factura:true},
  {id:"y3",nombre:"TV (total)",valor:8900000,factura:true},
  {id:"y4",nombre:"Ambulancias",valor:6734625,factura:true},
  {id:"y5",nombre:"Banderilleros",valor:4235500,factura:false},
  {id:"y6",nombre:"Guardia Nocturna",valor:2613600,factura:false},
  {id:"y7",nombre:"Meta Add",valor:1877095,factura:true},
  {id:"y8",nombre:"Policía",valor:1712652,factura:true},
  {id:"y9",nombre:"Hotel staff",valor:1550000,factura:false},
  {id:"y10",nombre:"Camión a Toay",valor:1200000,factura:false},
  {id:"y11",nombre:"Guardia Diurna",valor:1197900,factura:false},
  {id:"y12",nombre:"Bomberos",valor:1141767,factura:true},
  {id:"y13",nombre:"Rendición Paty",valor:1050500,factura:false},
  {id:"y14",nombre:"Hotel Banderilleros",valor:960000,factura:false},
  {id:"y15",nombre:"Francisca",valor:942000,factura:false},
  {id:"y16",nombre:"Hotel TV",valor:750000,factura:false},
  {id:"y17",nombre:"Limpieza",valor:500000,factura:false},
  {id:"y18",nombre:"Periodista",valor:469274,factura:false},
  {id:"y19",nombre:"Rendición Francisca",valor:372100,factura:false},
  {id:"y20",nombre:"Otros (fotografía/andamios/flyer/gomería/desayunos)",valor:712000,factura:false},
 ]},
 f3:{ivaMode:"neto",estPct:15,insc:0,track:0,entr:0,neuManual:{on:false,venta:0,costo:0},costos:[]},
 f4:{ivaMode:"neto",estPct:10,insc:0,track:0,entr:0,neuManual:{on:false,venta:0,costo:0},costos:[]},
 f5:{ivaMode:"neto",estPct:10,insc:0,track:0,entr:0,neuManual:{on:false,venta:0,costo:0},costos:[]},
 f6:{ivaMode:"neto",estPct:5, insc:0,track:0,entr:0,neuManual:{on:false,venta:0,costo:0},costos:[]},
 f7:{ivaMode:"neto",estPct:5, insc:0,track:0,entr:0,neuManual:{on:false,venta:0,costo:0},costos:[]},
},
};

circsDeTemp(2027).forEach(c=>{ADMIN_DEFAULT.fechas[c.id]={ivaMode:"neto",estPct:0,insc:0,track:0,entr:0,sponsor:0,neuManual:{on:false,venta:0,costo:0},costos:[]};});

// HOY en hora de Argentina (antes era UTC: después de las 21:00 ART el panel ya "pasaba" al día
// siguiente y el domingo a la noche saltaba a la fecha siguiente del calendario). Fix 29-sep-2026.
function hoyArgentina(){
 try{
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/Argentina/Buenos_Aires",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const g=t=>(parts.find(p=>p.type===t)||{}).value||"";
  const s=g("year")+"-"+g("month")+"-"+g("day");
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
 }catch(e){}
 // Respaldo sin Intl: Argentina es UTC-3 todo el año (sin horario de verano).
 return new Date(Date.now()-3*3600*1000).toISOString().slice(0,10);
}
const HOY = hoyArgentina();
function getCircuitosVendedor(){return CIRCUITOS_BASE.filter(c=>c.fin>=HOY);}
function getCircuitoActivo(){
const a=CIRCUITOS_BASE.find(c=>HOY>=c.inicio&&HOY<=c.fin);
if(a)return a;
const prox=CIRCUITOS_BASE.find(c=>c.inicio>HOY);
if(prox)return prox;
return CIRCUITOS_BASE[CIRCUITOS_BASE.length-1];
}

const PILOTOS_BASE = [
{num:"111",nombre:"Augusto Caviglia",cat:"GP3 Amateur"},
{num:"87", nombre:"Javier Alvarez",cat:"GP3 Amateur"},
{num:"99", nombre:"Lucas Brizuela",cat:"GP3 Amateur"},
{num:"69", nombre:"Jose Ignacio Sartor",cat:"GP3 Amateur"},
{num:"11", nombre:"Santiago Zinno",cat:"GP3 Amateur"},
{num:"73", nombre:"Agustin Gagliardo",cat:"GP3 Amateur"},
{num:"24", nombre:"Fabricio Avalos",cat:"GP3 Amateur"},
{num:"96", nombre:"Nicolas Gomez Pontecorvo",cat:"GP3 Amateur"},
{num:"49", nombre:"Federico Marquez",cat:"GP3 Experto"},
{num:"29", nombre:"Mariano Villalobos",cat:"GP3 Experto"},
{num:"86", nombre:"Jose Maria Plaja Maidana",cat:"GP3 Experto"},
{num:"22", nombre:"Santiago Gossa",cat:"GP3 Experto"},
{num:"13", nombre:"Ariel Gavarini",cat:"GP3 Experto"},
{num:"47", nombre:"Virginia Guidetti",cat:"GP3 Experto"},
{num:"64", nombre:"Facundo Romero",cat:"GP3 Promocional"},
{num:"23", nombre:"Pablo Tarantino",cat:"GP3 Promocional"},
{num:"37", nombre:"Manuel Barrionuevo",cat:"GP3 Promocional"},
{num:"16", nombre:"Mauro Finco",cat:"SBK Promocional"},
{num:"22", nombre:"Sebastian Pablo",cat:"SBK Promocional"},
{num:"24", nombre:"Tomas Calvan",cat:"SBK Promocional"},
{num:"94", nombre:"Miguel Rubiolo",cat:"SBK Promocional"},
{num:"17", nombre:"Francisco Velez",cat:"SBK Experto"},
{num:"22", nombre:"Felipe Gini",cat:"SBK Experto"},
{num:"21", nombre:"Gaston Rosato",cat:"SBK Experto"},
{num:"85", nombre:"Alejandro Dalbon",cat:"SBK Experto"},
{num:"9",  nombre:"Javier De Buono",cat:"SBK Experto"},
{num:"80", nombre:"Valentin Romero",cat:"SBK Experto"},
{num:"7",  nombre:"Ariel Quse",cat:"SBK Experto"},
{num:"82", nombre:"Leonardo Villegas",cat:"SBK Experto"},
{num:"128",nombre:"Cristian Albinana",cat:"SBK Experto"},
{num:"169",nombre:"Mauricio Hidalgo",cat:"SBK Experto"},
{num:"13", nombre:"Jorge Gauna",cat:"SBK Senior"},
{num:"53", nombre:"Gerardo Crisafulli",cat:"SBK Senior"},
{num:"12", nombre:"Alexis Varlan",cat:"SBK Senior"},
{num:"27", nombre:"Pablo Gamberini",cat:"SBK Senior"},
{num:"21", nombre:"Walter Paez",cat:"SBK Senior"},
{num:"19", nombre:"Pedro Arrebola",cat:"SBK Senior"},
{num:"28", nombre:"Elgar Eliot",cat:"SBK Senior"},
{num:"45", nombre:"Luis Martinez",cat:"SBK Senior"},
{num:"56", nombre:"Rodrigo Fontecilla",cat:"SBK Senior"},
{num:"65", nombre:"Miguel Solorza",cat:"SBK Senior"},
{num:"98", nombre:"Alejandro Bonello",cat:"SBK Senior"},
{num:"2",  nombre:"Walter Rebolledo",cat:"SBK Senior"},
{num:"43", nombre:"Sergio Cocha",cat:"SBK Amateur"},
{num:"22", nombre:"Gabriel Juan",cat:"SBK Amateur"},
{num:"121",nombre:"Gaston Martinez",cat:"Sportbike"},
{num:"34", nombre:"Ignacio Lemos",cat:"Sportbike"},
{num:"32", nombre:"Valentin Valor",cat:"Sportbike"},
{num:"28", nombre:"Mateo Bongiovanni",cat:"SBK Pro"},
{num:"11", nombre:"Claudio Lopez",cat:"SBK Pro"},
{num:"73", nombre:"Tomas Cassano",cat:"SBK Pro"},
{num:"52", nombre:"Juan Solorza",cat:"SBK Pro"},
{num:"123",nombre:"Maximiliano Rocha",cat:"SBK Pro"},
{num:"33", nombre:"Alberto Auad Cavallotti",cat:"SBK Pro"},
{num:"26", nombre:"Maximiliano Fontecilla",cat:"SBK Pro"},
{num:"21", nombre:"Guillermo Chamorro",cat:"SBK Pro"},
{num:"36", nombre:"Hernan Buezas",cat:"SBK Pro"},
];

const CATS_BASE=[...new Set(PILOTOS_BASE.map(p=>p.cat))];
// Lista OFICIAL de categorías (a nivel global para que la use tanto el cobro como la tabla de
// Aranceles en Gestión). Incluye "600 SSP", que antes faltaba en la tabla de aranceles. Debe
// coincidir con la CATS interna de InscripcionesPanel.
const CATS_OFICIAL=["GP3 Amateur","GP3 Experto","GP3 Promocional","SBK Pro","SBK Experto","SBK Senior","SBK Promocional","SBK Amateur","Sportbike","600 SSP"];

function getPrecio(prod,moneda,preciosEdit){
if(!prod)return 0;
const p=preciosEdit?.[prod.id]||prod.precios;
return moneda==="ARS"?p.ARS:p.USD;
}
function fmt(val,moneda){
const n=Number(val).toLocaleString("es-AR");
return moneda==="ARS"?"$ "+n:"USD "+n;
}
const MET_LABELS={efectivo_usd:"Efectivo USD",efectivo_ars:"Efectivo ARS",transferencia:"Transferencia",debito:"Débito/Crédito",post:"Post de pago",dolar:"Dólar billete",otro:"Otro",pendiente:"⏳ Pendiente de pago"};
function metLabel(m){return MET_LABELS[m]||m;}
// Texto corto de cómo se pagó (lista de inscripciones, al lado de "✓ Pagado"). Fix 29-sep-2026.
const MET_CORTO={efectivo_ars:"Efvo $",efectivo_usd:"Efvo USD",transferencia:"Transf.",debito:"Tarjeta",mercadopago:"MP",post:"Post",otro:"Otro",pendiente:"Pend.",bonificado:"Bonif."};
// Seguro por piloto (11-nov-2026, pedido de Patricia). Valores que dio CAMOD; se pueden cambiar en ⚙️ Gestión
// (se guardan en la misma tabla de aranceles, con claves "Seguro 4 días efectivo", etc.).
const SEG_DEF={"4d":{efectivo:160000,transferencia:180000,USD:100},"3d":{efectivo:125000,transferencia:140000,USD:80}};
const SEG_LBL={"4d":"4 días (jue–dom)","3d":"3 días (vie–dom)"};
// Precio del Track Day si en Gestión no está guardado (12-nov: faltaba en el servidor y salían Tracks en $0).
const TRACK_DEF_ARS=300000;
// Dólares "redondos" para cobrar rápido (Antonio, 13-nov): a la decena más cercana. 345→350, 342→340, 361→360.
// Valores fijos en US$ si en Gestión no hay otros (13-nov, redondos a TC 1.600): GP3 $350.000 ≈ US$ 220, SBK/600/Sportbike $560.000 = US$ 350, Track $300.000 ≈ US$ 190.
const USD_DEF={chica:220,grande:350,trackday:190};
function usdFijoDe(UF,k){const n=Number((UF||{})[k])||0;return n>0?Math.round(n):(USD_DEF[k]||0);}
function usd10(x){const v=Number(x)||0;return v>=10?Math.round(v/10)*10:Math.round(v);}
// Día (AAAA-MM-DD, hora de Argentina) de una venta: usa su fecha; si no sirve, la hora de creación (id).
const _fmtDiaAR=(()=>{try{return new Intl.DateTimeFormat("en-US",{timeZone:"America/Argentina/Buenos_Aires",year:"numeric",month:"2-digit",day:"2-digit"});}catch(e){return null;}})();
function diaDe(v){const s=(""+((v&&v.fecha)||"")).trim();if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;const m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);if(m)return m[3]+"-"+("0"+m[2]).slice(-2)+"-"+("0"+m[1]).slice(-2);let d=null;if(s){const t=new Date(s);if(!isNaN(t))d=t;}if(!d&&v&&v.id)d=new Date(Number(v.id));if(!d||isNaN(d))return "";if(_fmtDiaAR){const pt={};_fmtDiaAR.formatToParts(d).forEach(x=>{pt[x.type]=x.value;});if(pt.year&&pt.month&&pt.day)return pt.year+"-"+pt.month+"-"+pt.day;}const a=new Date(d.getTime()-3*3600000);return a.toISOString().slice(0,10);}
const segClave=(plan,k)=>"Seguro "+(plan==="4d"?"4 días":"3 días")+" "+k;
function segValor(ARA,plan,k){const a=(ARA||{})[segClave(plan,k)];const n=a?Number(a.valor):NaN;return n>0?n:((SEG_DEF[plan]||SEG_DEF["3d"])[k]||0);}
function segPrecioDe(ARA,plan,met){if(met==="efectivo_usd")return {monto:Math.round(segValor(ARA,plan,"USD")),moneda:"USD"};if(met==="efectivo_ars")return {monto:Math.round(segValor(ARA,plan,"efectivo")),moneda:"ARS"};return {monto:Math.round(segValor(ARA,plan,"transferencia")),moneda:"ARS"};}
function metCorto(v){try{return "· "+getPagos(v).map(p=>(MET_CORTO[p.metodo]||p.metodo)+(p.moneda!==(v.moneda||"ARS")?(" "+(p.moneda==="USD"?"US$ ":"$ ")+(Math.round((Number(p.monto)||0)*100)/100).toLocaleString("es-AR")):"")).join(" + ");}catch(e){return "";}}
// getPagos: devuelve la lista de pagos de una venta. Compatible con ventas viejas (un solo metodo/moneda).
let _ultIdVenta=0;function nuevoIdVenta(){const t=Date.now();_ultIdVenta=t>_ultIdVenta?t:_ultIdVenta+1;return _ultIdVenta;}
function getPagos(v){
if(v&&Array.isArray(v.pagos)&&v.pagos.length>0)return v.pagos.map(p=>({metodo:p.metodo||"otro",moneda:p.moneda||v.moneda||"ARS",monto:Number(p.monto)||0}));
return [{metodo:v.metodo||"otro",moneda:v.moneda||"ARS",monto:Number(v.total_monto)||0}];
}
// Codifica/decodifica los pagos divididos dentro de la columna "metodo" de la planilla,
// para que el desglose se respalde en Google sin tocar el Apps Script.
// ventaMoneda (opcional, fix 29-sep-2026): si hay UNA sola línea pero en otra moneda que la venta
// (p. ej. inscripción de $555.000 pagada con US$ 370), se guarda igual en formato split: para no
// perder la moneda ni el monto. Si la línea está en la misma moneda que la venta, queda como antes.
// Los montos en USD se guardan con centavos (antes se redondeaban al dólar).
function _montoTok(p){const m=Number(p.monto)||0;return p.moneda==="USD"?Math.round(m*100)/100:Math.round(m);}
function encodeMetodo(pagosClean,ventaMoneda){
const unaMismaMoneda=pagosClean&&pagosClean.length===1&&(!ventaMoneda||!pagosClean[0].moneda||pagosClean[0].moneda===ventaMoneda);
if(!pagosClean||pagosClean.length===0||unaMismaMoneda)return (pagosClean&&pagosClean[0]?.metodo)||"otro";
return "split:"+pagosClean.map(p=>`${p.metodo}~${_montoTok(p)}~${p.moneda}`).join("|");
}
// Moneda que corresponde a cada método (fix 29-sep-2026): el efectivo en dólares va en USD y
// efectivo en pesos, transferencia, débito/crédito, post y MercadoPago van en pesos. "Otro",
// "Pendiente" y "Dólar billete" no cambian la moneda de la línea.
const METODO_MONEDA={efectivo_usd:"USD",efectivo_ars:"ARS",transferencia:"ARS",debito:"ARS",post:"ARS",mercadopago:"ARS"};
// Devuelve la línea de pago con el método nuevo; si cambia la moneda, convierte lo que falta
// cubrir del total (igual que el botón ARS/USD de la línea).
function lineaConMetodo(pagos,idx,metodo,total,monedaVenta,conv,usdEntero){
 const p=pagos[idx]||{};const nm=METODO_MONEDA[metodo];
 const rU=x=>(usdEntero&&nm==="USD")?usd10(x):Math.round(x*100)/100; // usdEntero: dólares sin decimales (Inscripciones, 11-nov-2026)
 if(!nm||nm===p.moneda)return {...p,metodo};
 // Sin total todavía (cobro manual sin categoría): convierte el monto que ya tenga la línea.
 if(!((Number(total)||0)>0))return {...p,metodo,moneda:nm,monto:rU(conv(Number(p.monto)||0,p.moneda||monedaVenta,nm))};
 const otras=pagos.reduce((s,q,j)=>j===idx?s:s+conv(Number(q.monto)||0,q.moneda,monedaVenta),0);
 const faltaT=Math.max(0,Math.round(((Number(total)||0)-otras)*100)/100);
 return {...p,metodo,moneda:nm,monto:rU(conv(faltaT,monedaVenta,nm))};
}
function decodeMetodo(metodoStr,monedaFallback,totalFallback){
const s=(metodoStr||"").toString();
if(s.indexOf("split:")===0){
 const pagos=s.slice(6).split("|").map(tok=>{const p=tok.split("~");return p.length>=3?{metodo:p[0],monto:Number(p[1])||0,moneda:p[2]}:null;}).filter(Boolean);
 if(pagos.length===1)return {metodo:pagos[0].metodo,pagos};
 if(pagos.length>0)return {metodo:"mixto",pagos};
}
return {metodo:s||"otro",pagos:[{metodo:s||"otro",moneda:monedaFallback||"ARS",monto:Number(totalFallback)||0}]};
}
function lsGet(key,def){try{const v=localStorage.getItem(key);return v?JSON.parse(v):def;}catch{return def;}}
function lsSet(key,val){try{localStorage.setItem(key,JSON.stringify(val));}catch{}}

function normTxt(s){return (s||"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}
function parseMontoAR(s){s=(""+s).trim();const neg=s.startsWith("(")&&s.endsWith(")");s=s.replace(/[()]/g,"").replace(/\./g,"").replace(/,/g,".").replace(/[^\d.-]/g,"");let v=parseFloat(s);if(isNaN(v))v=0;return neg?-v:v;}
function _esMoneda(c){return /[(),]/.test(c)&&/\d/.test(c);}
function parseCartolaText(text){
 const out=[];const lines=(text||"").split(/\r?\n/);
 for(const ln of lines){
   if(!ln.trim())continue;
   let cols=ln.split("\t");
   if(cols.length<2)cols=ln.split(/ {2,}|;/);
   const fIdx=cols.findIndex(c=>/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test((c||"").trim()));
   if(fIdx<0)continue;
   const fecha=cols[fIdx].trim();
   const monCols=[];for(let k=fIdx+1;k<cols.length;k++){if(_esMoneda(cols[k]))monCols.push(k);}
   if(monCols.length===0)continue;
   const impIdx=monCols.length>=2?monCols[monCols.length-2]:monCols[monCols.length-1];
   const monto=parseMontoAR(cols[impIdx]);
   if(monto===0)continue;
   let concepto="";for(let k=fIdx+1;k<impIdx;k++){const t=(cols[k]||"").trim();if(!_esMoneda(t)&&!/^\d+$/.test(t)&&t.length>concepto.length)concepto=t;}
   concepto=concepto.replace(/\s+/g," ").trim();
   if(concepto.toLowerCase()==="concepto")continue;
   out.push({id:"k"+out.length+"_"+Date.now(),fecha,concepto,monto:Math.abs(monto),tipo:monto<0?"out":"in"});
 }
 return out;
}

function exportCSV(ventas,stock,productosActivos){
const prods=productosActivos||PRODUCTOS;
const S=";",BOM="\uFEFF";
const metLabels={"efectivo_usd":"Efectivo USD","transferencia":"Transferencia","efectivo_ars":"Efectivo ARS","transferencia_ars":"Transferencia ARS","debito":"Débito/Crédito","pendiente":"Pendiente de pago"};
const colsDetalle=["ID Venta","Fecha","Circuito","N° Piloto","Piloto","Categoría","Email","Factura","CUIT","Empresa","Método de Pago","Moneda","Modelo","Tipo","Cantidad","Precio Unit.","Subtotal","Total Venta"];
const rowsDetalle=[];
ventas.forEach(v=>{
 const c=CIRCUITOS_BASE.find(x=>x.id===v.circ_id);
 v.items.forEach((item,idx)=>{
   const esTrack=(""+(item.prod_id||"")).indexOf("trackday")===0||v.tipo_venta==="trackday";
   const esSeg=(""+(item.prod_id||"")).indexOf("seguro_")===0||v.tipo_venta==="seguro";
   const esLic=(""+(item.prod_id||"")).indexOf("licencia_")===0||v.tipo_venta==="licencia";
   if(esLic)return; // licencia CAMOD: sin monto, no va al detalle de ventas
   const p=(esTrack||esSeg)?null:prods.find(x=>x.id===item.prod_id);
   rowsDetalle.push([v.id,v.fecha,c?.nombre||"",v.num_piloto||"",v.piloto,v.categoria,v.email_cliente,v.tipo_factura==="FAC"?"Factura":"CF",v.cuit||"",v.empresa||"",getPagos(v).map(pg=>(metLabels[pg.metodo]||pg.metodo)+" "+Math.round(pg.monto).toLocaleString("es-AR")+" "+pg.moneda).join(" + "),v.moneda,esTrack?"Track Day":esSeg?"Seguro (CAMOD)":(p?.label||item.prod_id),esTrack?"Track Day":esSeg?"Seguro (CAMOD)":(p?.tipo||""),item.cantidad,item.precio_unit||"",item.total||"",idx===0?v.total_monto:""].join(S));
 });
});
const metodos={};
ventas.forEach(v=>{if(v.tipo_venta==="licencia")return;getPagos(v).forEach(pg=>{const k=pg.metodo;if(!metodos[k])metodos[k]={label:metLabels[k]||k,usd:0,ars:0,cnt:0,uni:0};if(pg.moneda==="USD")metodos[k].usd+=pg.monto;else metodos[k].ars+=pg.monto;metodos[k].cnt++;});metodos[getPagos(v)[0].metodo]&&(metodos[getPagos(v)[0].metodo].uni+=(v.total_unidades||0));});
const totUSD=ventas.reduce((s,v)=>s+getPagos(v).filter(p=>p.moneda==="USD"&&p.metodo!=="pendiente").reduce((a,p)=>a+p.monto,0),0);
const totARS=ventas.reduce((s,v)=>s+getPagos(v).filter(p=>p.moneda==="ARS"&&p.metodo!=="pendiente").reduce((a,p)=>a+p.monto,0),0);
const resumenRows=[["RESUMEN DE CAJA","","","",""],[""],["Método de Pago","N° Ventas","Unidades","Total USD","Total ARS"],...Object.values(metodos).map(m=>[m.label,m.cnt,m.uni,m.usd>0?m.usd:"",m.ars>0?m.ars:""]),[""],["TOTALES GENERALES","","","",""],["Total USD","","",totUSD,""],["Total ARS","","","",totARS],["Total clientes","",ventas.filter(v=>v.tipo_venta!=="licencia").length,"",""],["Total neumáticos","",ventas.reduce((s,v)=>s+(v.tipo_venta==="licencia"?0:(v.total_unidades||0)),0),"",""],["Facturas Empresa","",ventas.filter(v=>v.tipo_factura==="FAC").length,"",""],["Consumidor Final","",ventas.filter(v=>v.tipo_factura==="CF").length,"",""]].map(r=>r.join(S));
const stkRows=prods.map(p=>{const s=stock[p.id]||{bodega:0,transito:0,flotante:0};const tot=(s.transito||0)+(s.bodega||0)+(s.flotante||0);return[p.label,p.tipo||"",s.transito||0,s.bodega||0,s.flotante||0,tot].join(S);});
const csv=BOM+["DETALLE DE VENTAS — GP3 Sports LATAM — CAV "+([...new Set((ventas||[]).map(v=>tempDeId(v.circ_id)))].sort().join("-")||tempDeId(getCircuitoActivo().id)),colsDetalle.join(S),...rowsDetalle,"","",...resumenRows,"","","STOCK AL CIERRE",["Producto","Tipo","Tránsito","Bodega","Flotante","Total"].join(S),...stkRows].join("\n");
try{const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="GP3_Cierre_"+HOY+".csv";document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){alert("Error al exportar");}
}

const GS=`
@import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700;800;900&family=Barlow:wght@400;500;600;700&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
html,body,#root{height:100%;background:#f4f5f8;}
body{font-family:'Barlow',sans-serif;color:#16161d;-webkit-font-smoothing:antialiased;}
input,select,button{font-family:'Barlow',sans-serif;}
input:-webkit-autofill{-webkit-box-shadow:0 0 0 30px #ffffff inset!important;-webkit-text-fill-color:#16161d!important;}
::-webkit-scrollbar{width:4px;height:4px;}
::-webkit-scrollbar-track{background:#e6e8ee;}
::-webkit-scrollbar-thumb{background:#c2c5d0;border-radius:2px;}
@keyframes fadeIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
@keyframes slideUp{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.5}}
@media(max-width:640px){.desktop-grid{grid-template-columns:1fr!important;}}
.anim-in{animation:fadeIn .25s ease forwards;}
.slide-up{animation:slideUp .3s ease forwards;}
`;

function Logo({size="md"}){
const [err,setErr]=useState(false);
const h=size==="sm"?26:size==="lg"?46:34;
if(!err){return(<img src="/gp3-logo.png" alt="GP3 Sports Latam" style={{height:h,objectFit:"contain",display:"block"}} onError={()=>setErr(true)}/>);}
const s=size==="sm"?{gp:22,n3:28,sub:7,gap:6}:size==="lg"?{gp:32,n3:40,sub:9,gap:8}:{gp:26,n3:32,sub:8,gap:7};
return(<div style={{display:"flex",alignItems:"center",gap:s.gap}}><div style={{display:"flex",alignItems:"stretch"}}><div style={{background:"#fff",borderRadius:"6px 0 0 6px",padding:"3px 8px",display:"flex",alignItems:"center"}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:s.gp,fontWeight:900,color:"#0a0a0f",letterSpacing:-1,lineHeight:1}}>GP</span></div><div style={{background:C.red,borderRadius:"0 6px 6px 0",padding:"0 8px",display:"flex",alignItems:"center",transform:"skewX(-6deg)",marginLeft:-2}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:s.n3,fontWeight:900,color:"#fff",letterSpacing:-2,lineHeight:1,display:"inline-block",transform:"skewX(6deg)"}}> 3</span></div></div><div style={{display:"flex",flexDirection:"column",gap:1}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:s.sub+2,fontWeight:700,color:C.text,letterSpacing:3,textTransform:"uppercase",lineHeight:1}}>SPORTS LATAM</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:s.sub,fontWeight:600,color:C.red,letterSpacing:2,textTransform:"uppercase",lineHeight:1}}>PIRELLI PARTNER</span></div></div>);
}
function Badge({children,color=C.red,small}){return(<span style={{display:"inline-flex",alignItems:"center",padding:small?"2px 6px":"3px 8px",borderRadius:3,background:color+"22",border:`1px solid ${color}44`,color,fontSize:small?9:10,fontWeight:700,letterSpacing:1,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",whiteSpace:"nowrap"}}>{children}</span>);}
function Pill({children,active,color=C.red,onClick}){return(<button onClick={onClick} style={{padding:"6px 14px",borderRadius:20,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:1,border:`1px solid ${active?color:C.border2}`,background:active?color+"22":"transparent",color:active?C.text:C.gray,transition:"all .2s",whiteSpace:"nowrap"}}>{children}</button>);}
function Card({children,style}){return(<div style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:12,overflow:"hidden",...style}}>{children}</div>);}
function CardHeader({children}){return(<div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:C.red,borderRadius:2,flexShrink:0}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>{children}</span></div>);}
function StatBox({label,value,color=C.text,sub}){return(<div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px",flex:1,minWidth:80,borderTop:`2px solid ${color}`}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:24,fontWeight:900,color,lineHeight:1,letterSpacing:-1}}>{value}</div>{sub&&<div style={{fontSize:10,color,fontWeight:700,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1,marginTop:1}}>{sub}</div>}<div style={{fontSize:10,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginTop:3,fontFamily:"'Barlow Condensed',sans-serif"}}>{label}</div></div>);}
function Input({style,...props}){return(<input style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"11px 14px",fontSize:15,outline:"none",width:"100%",transition:"border .2s",fontFamily:"'Barlow',sans-serif",...style}} {...props} onFocus={e=>e.target.style.borderColor=C.red} onBlur={e=>e.target.style.borderColor=C.border2}/>);}
function Select({children,style,...props}){return(<select style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"11px 14px",fontSize:15,outline:"none",width:"100%",appearance:"none",fontFamily:"'Barlow',sans-serif",...style}} {...props}>{children}</select>);}
function Btn({children,onClick,color=C.red,outline,full,small,disabled,style}){return(<button onClick={onClick} disabled={disabled} style={{display:"flex",alignItems:"center",justifyContent:"center",gap:6,padding:small?"8px 14px":"12px 20px",borderRadius:8,cursor:disabled?"not-allowed":"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:small?13:15,fontWeight:700,letterSpacing:1,width:full?"100%":undefined,border:`2px solid ${outline?color:"transparent"}`,background:outline?"transparent":disabled?C.dark4:color,color:outline?color:disabled?C.gray:"#fff",transition:"all .2s",opacity:disabled?.5:1,textTransform:"uppercase",...style}}>{children}</button>);}
function Toast({msg,err}){return(<div style={{position:"fixed",top:16,left:"50%",transform:"translateX(-50%)",zIndex:9999,padding:"12px 20px",borderRadius:10,fontWeight:700,fontSize:14,color:"#fff",background:err?"#cc1133":"#00a878",boxShadow:"0 8px 32px rgba(0,0,0,.6)",fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1,whiteSpace:"nowrap",maxWidth:"90vw",textAlign:"center",animation:"slideUp .2s ease"}}>{msg}</div>);}
function Label({children}){return <div style={{fontSize:10,color:C.gray,letterSpacing:2,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",marginBottom:6,fontWeight:600}}>{children}</div>;}
function Field({label,children}){return <div style={{display:"flex",flexDirection:"column",marginBottom:14}}><Label>{label}</Label>{children}</div>;}
function Divider(){return <div style={{height:1,background:C.border,margin:"8px 0"}}/>;}

function NumInput({value,onChange,color,align="right",width}){
return <input value={(value||0).toLocaleString("es-AR")} onChange={e=>{const r=e.target.value.replace(/[^\d]/g,"");onChange(r===""?0:parseInt(r,10));}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:color||C.yellow,borderRadius:8,padding:"9px 12px",fontSize:14,outline:"none",width:width||"100%",textAlign:align,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}/>;
}

function CavLogo(){
const [err,setErr]=useState(false);
const CAV="#1f93bf";
if(err)return(<span style={{display:"inline-flex",alignItems:"center"}}><span style={{background:"#fff",color:"#0a0a0f",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:22,padding:"2px 8px",borderRadius:"6px 0 0 6px",lineHeight:1}}>GP</span><span style={{background:CAV,color:"#0a0a0f",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:27,padding:"0 8px",borderRadius:"0 6px 6px 0",transform:"skewX(-6deg)",marginLeft:-3,lineHeight:1}}>3</span></span>);
return(<img src="/cav-logo.png" alt="CAV" style={{height:44,objectFit:"contain"}} onError={()=>setErr(true)}/>);
}

function DesglosePagos({ventas,tc,titulo,sinFactura}){
 const T=tc||1400;
 const acc={};const norm=m=>{m=(""+(m||"")).toLowerCase();if(m.includes("pendient"))return "pendiente";if(m.includes("efectivo")||m.includes("dolar")||m==="usd")return "efectivo";if(m.includes("transfer"))return "transferencia";if(m.includes("debito")||m.includes("credito"))return "debito";if(m.includes("mercado"))return "mercadopago";if(m.includes("post"))return "post";if(m.includes("vip"))return "vip_qr";if(m.includes("ticketera"))return "ticketera";if(m.includes("invitado"))return "invitado";if(m.includes("gratu"))return "gratuito";return m||"otro";};
 (ventas||[]).forEach(v=>{getPagos(v).forEach(p=>{const moneda=p.moneda||"ARS";const metodo=norm(p.metodo);const k=metodo+"|"+moneda;if(!acc[k])acc[k]={metodo,moneda,monto:0,cnt:0};acc[k].monto+=Number(p.monto)||0;acc[k].cnt++;});});
 const MET={efectivo_usd:"💵 Efectivo",efectivo_ars:"💵 Efectivo",transferencia:"🏦 Transferencia",debito:"💳 Débito/Crédito",mercadopago:"📱 MercadoPago",post:"🧾 Post de pago",otro:"💰 Otro",vip_qr:"⭐ VIP",gratuito:"🎁 Gratis",bonificado:"🎁 Bonificado",invitado:"🎟 Invitado",ticketera:"🎫 Ticketera",mixto:"🔀 Mixto",pendiente:"⏳ Pendiente de cobro"};
 const esFact=m=>{m=(""+(m||"")).toLowerCase();return m.includes("transfer")||m.includes("debito")||m.includes("credito")||m.includes("mercado")||m.includes("post");};
 const todas=Object.values(acc).map(x=>({...x,label:(MET[x.metodo]||x.metodo)+" "+(x.moneda==="USD"?"USD":"ARS"),ars:x.moneda==="USD"?x.monto*T:x.monto,fact:!sinFactura&&esFact(x.metodo)})).sort((a,b)=>b.ars-a.ars);
 if(todas.length===0)return null;
 // "pendiente" (venta entregada, cobro pendiente) queda AFUERA del total de caja: esa plata todavía
 // no entró. Se muestra en su propia línea aparte, para no mezclar lo cobrado con lo que aún deben.
 const lineas=todas.filter(x=>x.metodo!=="pendiente");
 const pendientes=todas.filter(x=>x.metodo==="pendiente");
 const totalARS=lineas.reduce((s,x)=>s+x.ars,0);
 const factARS=lineas.filter(x=>x.fact).reduce((s,x)=>s+x.ars,0);
 const fmtM=(n,m)=>(m==="USD"?"USD ":"$ ")+Math.round(n||0).toLocaleString("es-AR");
 return(<div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px"}}>
   <div style={{fontSize:11,color:C.gray,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif",marginBottom:8}}>{titulo||"💰 CÓMO INGRESÓ EL DINERO"}</div>
   <div style={{display:"flex",flexDirection:"column",gap:6}}>
     {lineas.map((x,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",fontSize:13}}>
       <span style={{color:C.text,fontWeight:600}}>{x.label} <span style={{color:C.gray2,fontSize:11}}>· {x.cnt}</span>{x.fact&&<span style={{marginLeft:6,fontSize:9,color:"#2b8fd0",fontWeight:700,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1,border:"1px solid #2b8fd055",borderRadius:4,padding:"1px 5px"}}>🧾 A FACTURAR</span>}</span>
       <span style={{display:"flex",gap:8,alignItems:"center"}}>
         <b style={{fontFamily:"'Barlow Condensed',sans-serif",color:x.moneda==="USD"?C.green:C.yellow}}>{fmtM(x.monto,x.moneda)}</b>
         {x.moneda==="USD"&&<span style={{fontSize:10,color:C.gray}}>(≈ {fmtM(x.ars,"ARS")})</span>}
       </span>
     </div>))}
   </div>
   {factARS>0&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:8,marginTop:8,borderTop:`1px dashed ${C.border}`}}>
     <span style={{fontSize:12,color:"#2b8fd0",fontWeight:700,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>🧾 A FACTURAR (transfer. + débito)</span>
     <b style={{fontFamily:"'Barlow Condensed',sans-serif",color:"#2b8fd0",fontSize:15}}>{fmtM(factARS,"ARS")}</b>
   </div>)}
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:8,marginTop:8,borderTop:`1px solid ${C.border}`}}>
     <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>TOTAL EN PESOS</span>
     <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:18}}>{fmtM(totalARS,"ARS")}</span>
   </div>
   {pendientes.length>0&&(<div style={{marginTop:10,paddingTop:10,borderTop:`1px dashed ${C.orange}`,display:"flex",flexDirection:"column",gap:6}}>
     {pendientes.map((x,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",fontSize:13}}>
       <span style={{color:C.orange,fontWeight:700}}>{x.label} <span style={{color:C.gray2,fontSize:11,fontWeight:400}}>· {x.cnt}</span></span>
       <b style={{fontFamily:"'Barlow Condensed',sans-serif",color:C.orange}}>{fmtM(x.monto,x.moneda)}</b>
     </div>))}
     <div style={{fontSize:10,color:C.gray}}>No incluido en el total de arriba — todavía no entró esta plata.</div>
   </div>)}
   <div style={{fontSize:10,color:C.gray,marginTop:6}}>Dólares pasados a pesos con tu TC {Math.round(T).toLocaleString("es-AR")} (Administración).</div>
 </div>);
}
// PendientesPago: ventas de neumáticos ya entregadas (el stock ya bajó) pero que quedaron con una
// línea de pago "pendiente" (cobro pendiente). Se listan SIN importar la fecha o el evento activo —
// tienen que seguir apareciendo aquí hasta que se cobren o se borren ("arrastrando"), no solo hoy.
function PendientesPago({ventas,onCobrar,onBorrar}){
 const [abierto,setAbierto]=useState(null);
 const [cf,setCf]=useState({metodo:"efectivo_ars",moneda:"ARS",monto:0,circId:""});
 const pendientes=(ventas||[]).filter(v=>getPagos(v).some(p=>p.metodo==="pendiente"));
 if(pendientes.length===0)return null;
 const lineasPend=v=>getPagos(v).filter(p=>p.metodo==="pendiente");
 const montoPend=v=>lineasPend(v).reduce((s,p)=>s+(p.monto||0),0);
 const monedaPend=v=>(lineasPend(v)[0]||{}).moneda||"ARS";
 const abrir=v=>{const mo=monedaPend(v);setAbierto(v.id);setCf({metodo:mo==="USD"?"efectivo_usd":"efectivo_ars",moneda:mo,monto:montoPend(v),circId:v.circ_id||""});};
 // Elegir "Efectivo USD"/"Efectivo ARS" fija la moneda automáticamente — antes se podía elegir
 // "Efectivo USD" y la moneda se quedaba en ARS (quedaban desalineados: el pago se guardaba
 // etiquetado en dólares pero contado como pesos). Para Transferencia/Débito/Otro la moneda no
 // cambia sola (puede ser en cualquiera), pero queda visible y editable en el resumen de abajo.
 const setMetodo=m=>{const mo=(m==="efectivo_usd")?"USD":(m==="efectivo_ars")?"ARS":cf.moneda;setCf(f=>({...f,metodo:m,moneda:mo}));};
 return(<Card style={{border:`1px solid ${C.orange}77`}}><CardHeader>⏳ Pagos Pendientes — {pendientes.length}</CardHeader>
   <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
     <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Neumáticos ya entregados (el stock ya bajó), todavía sin cobrar. No importa la fecha: quedan aquí hasta que se cobren o se borren.</div>
     {pendientes.map((v,i)=>{const c=CIRCUITOS_BASE.find(x=>x.id===v.circ_id);const mp=montoPend(v);const mo=monedaPend(v);
       const cEleg=CIRCUITOS_BASE.find(x=>x.id===cf.circId);
       const seReasigna=abierto===v.id&&cf.circId&&cf.circId!==v.circ_id;
       return(
     <div key={v.id||i} style={{background:C.dark4,border:`1px solid ${C.orange}55`,borderRadius:8,padding:"10px 12px"}}>
       <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
         <div><span style={{color:C.red,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,marginRight:6}}>#{v.num_piloto||"—"}</span><span style={{fontWeight:700}}>{v.piloto}</span><div style={{fontSize:11,color:C.gray}}>{c?.nombre||"—"} · {v.fecha} · {v.total_unidades} u.</div></div>
         <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.orange,fontSize:16}}>{fmt(mp,mo)}</span>
       </div>
       {abierto===v.id?(<div style={{marginTop:8,paddingTop:8,borderTop:`1px dashed ${C.border}`,display:"flex",flexDirection:"column",gap:8}}>
         <div>
           <Label>¿A qué fecha va este cobro? (así queda el margen)</Label>
           <Select value={cf.circId} onChange={e=>setCf(f=>({...f,circId:e.target.value}))} style={{padding:"8px 9px",fontSize:12}}>
             {CIRCUITOS_BASE.map(cc=><option key={cc.id} value={cc.id}>{cc.num} {cc.nombre}{cc.id===v.circ_id?" (fecha original)":""}</option>)}
           </Select>
           {seReasigna&&<div style={{fontSize:11,color:C.orange,marginTop:4,fontWeight:600}}>⚠ Este cobro y su margen van a quedar en {cEleg?.num} {cEleg?.nombre}, no en {c?.nombre||"la fecha original"}.</div>}
         </div>
         <div style={{display:"grid",gridTemplateColumns:"1fr 100px auto auto",gap:6,alignItems:"center"}}>
           <Select value={cf.metodo} onChange={e=>setMetodo(e.target.value)} style={{padding:"8px 9px",fontSize:12}}>
             <option value="efectivo_usd">💵 Efectivo USD</option>
             <option value="efectivo_ars">🇦🇷 Efectivo ARS</option>
             <option value="transferencia">🏦 Transferencia</option>
             <option value="debito">💳 Débito/Crédito</option>
             <option value="post">🧾 Post de pago</option>
             <option value="otro">💰 Otro</option>
           </Select>
           <NumInput value={cf.monto} color={C.green} onChange={val=>setCf(f=>({...f,monto:val}))}/>
           <Btn small color={C.green} onClick={()=>{onCobrar(v,cf);setAbierto(null);}}>✓ Cobrado</Btn>
           <Btn small outline onClick={()=>setAbierto(null)}>Cancelar</Btn>
         </div>
         <div style={{fontSize:11,color:C.gray,background:C.dark3||C.dark4,borderRadius:6,padding:"6px 9px"}}>Vas a registrar <b style={{color:C.text}}>{fmt(cf.monto,cf.moneda)}</b> por <b style={{color:C.text}}>{metLabel(cf.metodo)}</b>, en <b style={{color:C.text}}>{cEleg?.num} {cEleg?.nombre||"—"}</b>.</div>
       </div>):(<div style={{display:"flex",gap:6,marginTop:8,justifyContent:"flex-end"}}>
         <Btn small color={C.green} onClick={()=>abrir(v)}>💰 Marcar pagado</Btn>
         <button onClick={()=>onBorrar(v)} style={{background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,padding:"6px 10px",cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>🗑 Borrar</button>
       </div>)}
     </div>);})}
   </div>
 </Card>);
}
// ── Superbike Latinoamericano (Buenos Aires 2027): lista de preinscritos, solo lectura ──
const SBK_URL = "https://script.google.com/macros/s/AKfycbw44FU_73jNiqE7Q4f5NcFfnb10w87g_oIPST4v_ultDOIU-gVjvOTiXMsc66uX9UwFhA/exec";
const sbkKeyGet=()=>{try{return localStorage.getItem("sbk_key")||"";}catch(e){return "";}};
function SuperbikeLista(){
 const [rows,setRows]=useState([]);
 const [estado,setEstado]=useState("cargando");
 const [ts,setTs]=useState(null);
 const [q,setQ]=useState("");
 const [clave,setClave]=useState(sbkKeyGet());
 const [claveIn,setClaveIn]=useState("");
 const cargar=async()=>{
  const k=sbkKeyGet();
  if(!k){setEstado("sinclave");return;}
  try{
   const res=await fetch(SBK_URL+"?tipo=listar&key="+encodeURIComponent(k));
   const j=await res.json();
   if(j&&j.error==="no autorizado"){try{localStorage.removeItem("sbk_key");}catch(e){} setClave("");setRows([]);setEstado("sinclave");return;}
   if(!j||!j.ok)throw new Error("x");
   const arr=(Array.isArray(j.filas)?j.filas:[]).filter(r=>r&&typeof r==="object");
   setRows(arr);setTs(new Date());setEstado(arr.length?"ok":"vacio");
  }catch(e){setEstado(prev=>prev==="ok"?"ok":"error");}
 };
 useEffect(()=>{cargar();const id=setInterval(()=>{if(!document.hidden)cargar();},60000);return()=>clearInterval(id);},[]);
 const guardarClave=()=>{const v=claveIn.trim();if(!v)return;try{localStorage.setItem("sbk_key",v);}catch(e){} setClave(v);setClaveIn("");setEstado("cargando");cargar();};
 const fil=q.trim().length>1?rows.filter(r=>[r.nombre,r.apellido,r.nacionalidad,r.pais,r.email,r.marca,r.modelo,r.equipo].join(" ").toLowerCase().includes(q.trim().toLowerCase())):rows;
 const paises=new Set(rows.map(r=>(r.pais||"").trim().toLowerCase()).filter(Boolean)).size;
 const okMail=r=>/^ok/i.test(r.aviso||"")&&/^(ok|omitida)/i.test(r.confirmacion||"");
 const conAviso=rows.filter(r=>!okMail(r)).length;
 const exportar=()=>{
  const S=";",BOM="﻿";
  const cols=["Fecha","Nombre","Apellido","Tipo doc","Edad","Nacionalidad","País","Email","WhatsApp","Marca","Modelo","Año","cc","Equipo","Experiencia"];
  const cel=v=>{let t=String(v==null?"":v).replace(/[\r\n]+/g," ").replace(/"/g,'""');if(/^[=@\t]/.test(t)||/^[+\-]\D/.test(t))t="'"+t;return '"'+t+'"';};
  const lines=fil.map(r=>[r.fecha,r.nombre,r.apellido,r.tipo_doc,r.edad,r.nacionalidad,r.pais,r.email,r.whatsapp,r.marca,r.modelo,r.anio,r.cc,r.equipo,r.experiencia].map(cel).join(S));
  const csv=BOM+["PREINSCRIPCIÓN LATINO SUPERBIKE BUENOS AIRES 2027 — GP3 SPORTS LATAM",cols.join(S),...lines].join("\n");
  try{const b=new Blob([csv],{type:"text/csv;charset=utf-8;"});const u=URL.createObjectURL(b);const a=document.createElement("a");a.href=u;a.download="GP3_Superbike_BA2027_"+new Date().toISOString().slice(0,10)+".csv";document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(u),1000);}catch(e){alert("Error al exportar");}
 };
 const th={padding:"8px",fontSize:10,color:C.gray,letterSpacing:1,textTransform:"uppercase",textAlign:"left",whiteSpace:"nowrap",fontFamily:"'Barlow Condensed',sans-serif"};
 const td={padding:"9px 8px",fontSize:12,verticalAlign:"top"};
 const waLink=t=>{const o=String(t||"");if(/[\/,;]/.test(o))return null;const d=o.replace(/[^\d]/g,"").replace(/^00/,"");return d.length>=8&&d.length<=15?"https://wa.me/"+d:null;};
 return(
  <div style={{display:"flex",flexDirection:"column",gap:16}}>
   <div style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap"}}>
    <div style={{lineHeight:1.1}}>
     <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20,letterSpacing:-0.5}}>Superbike Latinoamericano · Buenos Aires 2027</div>
     <div style={{fontSize:10,color:"#1f93bf",letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>Preinscripción · En vivo · Cierre martes 20 de octubre</div>
    </div>
    <div style={{marginLeft:"auto",display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
     <Btn small outline onClick={cargar}>↻ Actualizar</Btn>
     <Btn small color={C.green} onClick={exportar} disabled={fil.length===0}>{q.trim().length>1?"⬇ Excel (filtrado)":"⬇ Excel"}</Btn>
    </div>
   </div>
   {ts&&<div style={{fontSize:11,color:C.gray,marginTop:-8}}>Actualizado {ts.toLocaleTimeString("es-AR")}</div>}
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:12}}>
    <StatBox label="Preinscritos" value={rows.length} color="#1f93bf"/>
    <StatBox label="Países" value={paises} color={C.green}/>
    <StatBox label="Correo con problema" value={conAviso} color={conAviso>0?C.orange:C.gray}/>
   </div>
   {estado==="sinclave"&&(<Card><div style={{padding:20,display:"flex",flexDirection:"column",gap:10,alignItems:"flex-start"}}>
    <div style={{fontSize:13,color:C.text,fontWeight:700}}>Clave de lectura</div>
    <div style={{fontSize:12,color:C.gray}}>Escríbela una sola vez; queda guardada en este navegador.</div>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
     <input type="password" aria-label="Clave de lectura" value={claveIn} onChange={e=>setClaveIn(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")guardarClave();}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"8px 10px",fontSize:16,outline:"none",minWidth:220}}/>
     <Btn small color="#1f93bf" onClick={guardarClave}>Entrar</Btn>
    </div>
   </div></Card>)}
   {estado==="error"&&(<Card><div style={{padding:20,textAlign:"center",color:C.gray,fontSize:13}}>No se pudo leer la lista todavía.<div style={{marginTop:10}}><Btn small outline onClick={cargar}>Reintentar</Btn></div></div></Card>)}
   {estado==="cargando"&&(<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando preinscripciones...</div></Card>)}
   {estado==="vacio"&&(<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Todavía no hay preinscripciones.</div></Card>)}
   {rows.length>0&&(<Card>
    <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
     <div style={{width:3,height:16,background:"#1f93bf",borderRadius:2}}/>
     <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>Lista ({fil.length})</span>
     <input value={q} onChange={e=>setQ(e.target.value)} aria-label="Buscar piloto" placeholder="Buscar piloto, país, marca, equipo..." style={{marginLeft:"auto",background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"7px 10px",fontSize:16,outline:"none",minWidth:200}}/>
    </div>
    <div style={{overflowX:"auto"}}>
     <table style={{width:"100%",borderCollapse:"collapse",minWidth:900}}>
      <thead><tr style={{background:C.dark4}}>{["#","Fecha","Piloto","Nacionalidad / País","Contacto","Moto","Equipo","Experiencia","Correo"].map(h=>(<th key={h} style={th}>{h}</th>))}</tr></thead>
      <tbody>
       {fil.map((r,i)=>{const wa=waLink(r.whatsapp);return(
        <tr key={i} style={{borderTop:`1px solid ${C.border}`}}>
         <td style={{...td,color:C.gray}}>{i+1}</td>
         <td style={{...td,color:C.gray,whiteSpace:"nowrap"}}>{r.fecha}</td>
         <td style={{...td,fontWeight:700}}>{r.nombre} {r.apellido}<div style={{fontSize:10,color:C.gray,fontWeight:400}}>{r.tipo_doc} · {r.edad} años</div></td>
         <td style={td}>{r.nacionalidad}<div style={{fontSize:10,color:C.gray}}>{r.pais}</div></td>
         <td style={td}><div>{r.email}</div>{wa?(<a href={wa} target="_blank" rel="noopener noreferrer" style={{fontSize:11,color:C.green,fontWeight:700}}>{r.whatsapp}</a>):(<div style={{fontSize:11,color:C.gray}}>{r.whatsapp}</div>)}</td>
         <td style={td}>{r.marca} {r.modelo}<div style={{fontSize:10,color:C.gray}}>{r.anio} · {r.cc} cc</div></td>
         <td style={td}>{r.equipo}</td>
         <td style={{...td,maxWidth:260,color:C.gray}}>{r.experiencia}</td>
         <td style={{...td,fontSize:10,color:okMail(r)?C.green:C.orange}}>{r.confirmacion||"—"}</td>
        </tr>);})}
      </tbody>
     </table>
    </div>
   </Card>)}
  </div>
 );
}

function InscripcionesPanel({eventoActivo,aranceles,tcApp,onPagar,onEditarPago,inscPagadas,inscVentas,onBorrarVenta,pilotosDB,onNuevoPiloto,onCrearPreinscripcion,usdFijos,onPagarTrack,onEditarPagoTrack,trackPagadas,onPagarSeguro,onEditarPagoSeguro,seguroPagadas,trackVentas,seguroVentas,licenciaPagadas,onRegistrarLicencia}){
const CAV="#1f93bf";
const CATS=["GP3 Amateur","GP3 Experto","GP3 Promocional","SBK Pro","SBK Experto","SBK Senior","SBK Promocional","SBK Amateur","Sportbike","600 SSP"];
// Pedido de Antonio (23-oct-2026): botón de pago "Track Day" por piloto, independiente de la
// inscripción. "Moto chica" = las 3 categorías GP3; "moto grande" = el resto (SBK/Sportbike/600 SSP).
const TRACKDAY_CAT="Track Day"; // clave propia dentro de ARA (aranceles) solo para el valor ARS de Track Day
const UF=usdFijos||{};
const grupoCat=cat=>{const ix=CATS.indexOf(cat);if(ix===-1)return null;return ix<3?"chica":"grande";};
const selSt={background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"11px 14px",fontSize:15,outline:"none",width:"100%",fontFamily:"'Barlow',sans-serif"};
const lblIn={fontSize:9,color:C.gray,letterSpacing:1,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:600,marginBottom:3,display:"block"};
const [data,setData]=useState([]);
const [estado,setEstado]=useState("cargando");
const [ts,setTs]=useState(null);
const [q,setQ]=useState("");
const [editId,setEditId]=useState(null);
const [ed,setEd]=useState({});
const [fFecha,setFFecha]=useState(eventoActivo||"todas");
const [tempI,setTempI]=useState(tempDeId(eventoActivo));
useEffect(()=>{if(eventoActivo){setFFecha(eventoActivo);setTempI(tempDeId(eventoActivo));}},[eventoActivo]);
const ARA=aranceles||{};const PAG=inscPagadas||{};const PAGT=trackPagadas||{};const PAGS=seguroPagadas||{};const PAGL=licenciaPagadas||{};
const normNom=s=>(""+(s||"")).normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
const ventaDe=p=>{const nom=normNom((p.nombre||"")+" "+(p.apellido||""));return PAG[nom+"|"+(p.circ_id||"")]||null;};
const ventaDeTrack=p=>{const nom=normNom((p.nombre||"")+" "+(p.apellido||""));return PAGT[nom+"|"+(p.circ_id||"")]||null;};
// ===== Pago de Track Day (independiente del pago de inscripci\u00f3n) =====
const [pagarTrack,setPagarTrack]=useState(null); // piloto para el que est\u00e1 abierto el modal de Track Day
const [pagoTrackEdit,setPagoTrackEdit]=useState(null); // venta vieja de trackday si se est\u00e1 editando
const [trackMoneda,setTrackMoneda]=useState("ARS");
const [trackMetodo,setTrackMetodo]=useState("efectivo_ars");
const [trackMonto,setTrackMonto]=useState(0);
const [trackMotivo,setTrackMotivo]=useState(""); // motivo del Track bonificado (11-nov-2026)
const [cajaDia,setCajaDia]=useState(""); // día elegido en «Caja total» ("" = hoy, "todo" = toda la fecha)
// Track Day y Seguro dentro de la ficha de pago (12-nov-2026): "no" | "si" | "bon"  y  "no" | "4d" | "3d"
const [fTrack,setFTrack]=useState("no");const [fTrackMet,setFTrackMet]=useState("efectivo_ars");const [fTrackMot,setFTrackMot]=useState("");
const [fSeg,setFSeg]=useState("no");const [fSegMet,setFSegMet]=useState("efectivo_ars");const [soloTrack,setSoloTrack]=useState(false);
const [pagar,setPagar]=useState(null);
const [pagos,setPagos]=useState([]);
const [pagoEdit,setPagoEdit]=useState(null);
const [pTarget,setPTarget]=useState({total:0,moneda:"ARS"});
const [manualMode,setManualMode]=useState(false);
const [manualPil,setManualPil]=useState({nombre:"",categoria:"",numero:""});
const [pilQ,setPilQ]=useState("");
const [showPilSug,setShowPilSug]=useState(false);
const [pulseraPiloto,setPulseraPiloto]=useState("");
const [pulserasAcomp,setPulserasAcomp]=useState([]);
  /* ===== Foto del piloto (almacenamiento propio, NO Drive) ===== */
  const [fotoVer,setFotoVer]=useState(0);        // cache-buster para recargar la imagen
  const [fotoEstado,setFotoEstado]=useState(""); // "", "subiendo", "ok", "error", "vacia"
  const fotoInputRef=useRef(null);
  const fotoIdDe=p=>((p&&(p.dni||p.doc||p.documento))||"").toString().replace(/\D/g,"");
  const fotoSrc=p=>{const id=fotoIdDe(p);return id?(FOTO_URL+"?id="+id+"&v="+fotoVer):"";};
  const cambiarFotoClick=()=>{if(fotoInputRef.current)fotoInputRef.current.click();};
  const subirFoto=async(ev,p)=>{
    const file=ev.target.files&&ev.target.files[0];ev.target.value="";
    if(!file)return;
    const id=fotoIdDe(p);
    if(!id){setFotoEstado("error");alert("Este piloto no tiene DNI cargado; no se puede guardar la foto.");return;}
    if(file.size>8*1024*1024){setFotoEstado("error");alert("La foto es muy grande (máx 8 MB).");return;}
    setFotoEstado("subiendo");
    const rd=new FileReader();
    rd.onload=async()=>{
      try{
        const res=await fetch(FOTO_URL+"?id="+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({b64:String(rd.result)})});
        const j=await res.json().catch(()=>({}));
        if(res.ok&&j.ok){setFotoEstado("ok");setFotoVer(v=>v+1);}
        else{setFotoEstado("error");alert("No se pudo guardar la foto.");}
      }catch(e){setFotoEstado("error");alert("Error de red al subir la foto.");}
    };
    rd.readAsDataURL(file);
  };
  const borrarFoto=async(p)=>{
    const id=fotoIdDe(p);if(!id)return;
    if(!window.confirm("¿Borrar la foto de este piloto? Quedará sin foto hasta que cargues otra."))return;
    setFotoEstado("subiendo");
    try{
      const res=await fetch(FOTO_URL+"?id="+id,{method:"DELETE"});
      if(res.ok){setFotoEstado("vacia");setFotoVer(v=>v+1);}
      else{setFotoEstado("error");}
    }catch(e){setFotoEstado("error");}
  };
  /* ===== Acompañantes con pase QR (acreditaciones) — auditado ===== */
  const [acredList,setAcredList]=useState([]);
  const [acredMsg,setAcredMsg]=useState("");
  const [acredCargado,setAcredCargado]=useState(false);
  const acredRef=useRef({key:"",list:[],dirty:false,cargado:false,circ_id:"",circuito:"",conocidos:[]});
  // CAV 2027 en adelante (Antonio, 27-dic-2026): acompañantes POR FECHA, 2 mecánicos, 3 sponsors y 3 invitados,
  // cada uno con su propio correo; el piloto también los puede cargar desde la app (comparten la misma lista).
  const acred27=(c)=>{const m=String(c||"").match(/^(\d{2})f\d+$/i);return !!m&&parseInt(m[1],10)>=27;};
  const ACRED_CUPOS=acred27(pagar&&pagar.circ_id)?{mecanico:2,sponsor:3,invitado:3}:{mecanico:3,sponsor:5,invitado:5};
  const acredTxtCupo=()=>"Cupo máximo: "+ACRED_CUPOS.mecanico+" mecánicos, "+ACRED_CUPOS.sponsor+" sponsors, "+ACRED_CUPOS.invitado+" invitados"+(acred27(pagar&&pagar.circ_id)?" por fecha":"");
  // Clave de la lista: en 2027 la misma que el servidor y la app (documento con la K del RUT y sin ceros adelante).
  const acredKey=(p)=>{const c=((p&&p.circ_id)||"").toString();const raw=((p&&(p.dni||p.doc))||"").toString();
    const d=acred27(c)?raw.toUpperCase().replace(/[^0-9K]/g,"").replace(/^0+/,""):raw.replace(/\D/g,"");return (d&&c)?d+"_"+c:"";};
  const acredVivo=(a)=>(a&&a.estado)!=="anulado";
  // 2027: quien ya tiene pase o lo cargó el piloto desde la app conserva tipo y correo (el servidor tampoco los cambia)
  const acredFijo=(a)=>acred27(pagar&&pagar.circ_id)&&!!a&&(!!a.codigo||/^app_/.test(String(a.id||"")));
  const acredRepetido=(l,i)=>{if(!acredVivo(l[i]))return false;const e=((l[i]&&l[i].email)||"").trim().toLowerCase();const ep=((pagar&&pagar.email)||"").toString().trim().toLowerCase();return !!e&&((!!ep&&e===ep)||l.some((a,j)=>j!==i&&acredVivo(a)&&((a.email||"").trim().toLowerCase()===e)));};
  const acredHayRepetidos=()=>acred27(pagar&&pagar.circ_id)&&acredList.some((a,i)=>acredRepetido(acredList,i));
  const acredFilas=(l)=>l.filter(a=>(((a.nombre||"")+(a.apellido||"")+(a.email||"")).trim()));
  useEffect(()=>{
    let vivo=true;
    const k=pagar?acredKey(pagar):"";
    setAcredList([]);setAcredMsg("");setAcredCargado(false);
    acredRef.current={key:k,list:[],dirty:false,cargado:false,circ_id:((pagar&&pagar.circ_id)||"").toString(),circuito:((pagar&&pagar.circuito)||"").toString(),conocidos:[]};
    if(!k)return;
    fetch(withKey(SHEETS_URL+"?tipo=acreditaciones&insc_id="+encodeURIComponent(k)))
      .then(r=>r.json())
      .then(rows=>{
        if(!vivo||!Array.isArray(rows))return;
        const lista=rows.map(a=>({id:(a.id||("acr_"+Date.now()+"_"+Math.floor(Math.random()*100000))),tipo:a.tipo||"invitado",nombre:a.nombre||"",apellido:a.apellido||"",nacimiento:a.nacimiento||"",email:a.email||"",estado:(a.estado||"").toString(),codigo:(a.codigo||"").toString()}));
        setAcredList(lista);setAcredCargado(true);
        acredRef.current.list=lista;acredRef.current.cargado=true;acredRef.current.conocidos=lista.map(a=>a.id);
      })
      .catch(()=>{if(vivo)setAcredMsg("No se pudieron cargar los acompañantes. Reabre la ficha para reintentar.");});
    return ()=>{
      vivo=false;
      const s=acredRef.current;
      if(s.dirty&&s.cargado&&s.key){
        try{syncSheets("acreditacion_set",{insc_id:s.key,circ_id:s.circ_id,circuito:s.circuito,lista:acredFilas(s.list),conocidos:s.conocidos});}catch(e){}
      }
    };
  },[pagar?acredKey(pagar):""]);
  const acredMut=(nueva)=>{setAcredList(nueva);acredRef.current.list=nueva;acredRef.current.dirty=true;};
  const acredCount=(tipo)=>acredList.filter(a=>a.tipo===tipo&&acredVivo(a)).length;
  const acredAdd=()=>{
    if(!acredCargado)return;
    const tipo=acredCount("invitado")<ACRED_CUPOS.invitado?"invitado":(acredCount("mecanico")<ACRED_CUPOS.mecanico?"mecanico":(acredCount("sponsor")<ACRED_CUPOS.sponsor?"sponsor":null));
    if(!tipo){setAcredMsg(acredTxtCupo());return;}
    setAcredMsg("");
    acredMut([...acredList,{id:"acr_"+Date.now()+"_"+Math.floor(Math.random()*100000),tipo:tipo,nombre:"",apellido:"",nacimiento:"",email:""}]);
  };
  const acredSet=(i,k,v)=>{
    if(k==="tipo"){const cnt=acredList.filter((a,j)=>j!==i&&a.tipo===v&&acredVivo(a)).length;if(cnt>=ACRED_CUPOS[v]){setAcredMsg(v==="mecanico"?"Cupo máximo de mecánicos: "+ACRED_CUPOS.mecanico:"Cupo máximo de "+v+"s: "+ACRED_CUPOS[v]);return;}}
    setAcredMsg("");
    acredMut(acredList.map((a,j)=>j===i?{...a,[k]:v}:a));
  };
  const acredDel=(i)=>{const a=acredList[i];if(a&&a.codigo&&acredVivo(a)&&!window.confirm((((a.nombre||"")+" "+(a.apellido||"")).trim()||"Este acompañante")+" ya tiene su pase con QR. Si lo quitas, su QR deja de valer. ¿Quitarlo?"))return;acredMut(acredList.filter((_,j)=>j!==i));};
  const acredGuardar=()=>{
    const k=acredKey(pagar);
    if(!k||!acredCargado)return;
    if(acredHayRepetidos()){setAcredMsg("Hay correos repetidos o el del piloto: cada acompañante necesita su propio correo.");return false;}
    const _enviada=acredFilas(acredList);
    const _p=syncSheets("acreditacion_set",{insc_id:k,circ_id:((pagar&&pagar.circ_id)||"").toString(),circuito:((pagar&&pagar.circuito)||"").toString(),lista:_enviada,conocidos:acredRef.current.conocidos});
    acredRef.current.dirty=false;
    // lo recién guardado ya es "conocido": si después se quita, el servidor lo quita (o lo anula si tenía pase)
    {const _c=new Set(acredRef.current.conocidos||[]);_enviada.forEach(a=>{if(a&&a.id)_c.add(a.id);});acredRef.current.conocidos=[..._c];}
    setAcredMsg("✓ Acompañantes enviados");
    // 2027: se vuelve a leer la lista para mostrar lo que quedó (cupo compartido con la app, correos repetidos)
    if(acred27(pagar&&pagar.circ_id))Promise.resolve(_p).then(()=>new Promise(r=>setTimeout(r,2500))).then(()=>fetch(withKey(SHEETS_URL+"?tipo=acreditaciones&insc_id="+encodeURIComponent(k)))).then(r=>r.json()).then(rows=>{
      if(!Array.isArray(rows)||acredRef.current.key!==k||acredRef.current.dirty)return;   // otra ficha, o el cajero siguió editando
      const ids=new Set(rows.map(a=>String(a.id||"")));
      const fuera=_enviada.filter(a=>!ids.has(String(a.id||"")));
      const lista=rows.map(a=>({id:(a.id||("acr_"+Date.now()+"_"+Math.floor(Math.random()*100000))),tipo:a.tipo||"invitado",nombre:a.nombre||"",apellido:a.apellido||"",nacimiento:a.nacimiento||"",email:a.email||"",estado:(a.estado||"").toString(),codigo:(a.codigo||"").toString()}));
      setAcredList(lista);acredRef.current.list=lista;acredRef.current.conocidos=lista.map(a=>a.id);
      if(fuera.length)setAcredMsg("Quedaron "+lista.length+" acompañantes. No entraron "+fuera.length+" (cupo de la fecha lleno, correo repetido o el del piloto). Puede que el piloto haya cargado desde la app.");
    }).catch(()=>{});
  };
const [precioManualOn,setPrecioManualOn]=useState(false);
const [pFactura,setPFactura]=useState("CF");
const [pCuit,setPCuit]=useState("");
const [precioBase,setPrecioBase]=useState(0);
const [cat2On,setCat2On]=useState(false);
const [cat2Cat,setCat2Cat]=useState("");
const [cat2Val,setCat2Val]=useState(0);
const [comentario,setComentario]=useState("");
const [datosCompletos,setDatosCompletos]=useState(false);
const [pilFull,setPilFull]=useState({apellido:"",dni:"",nacimiento:"",provincia:"",localidad:"",domicilio:"",telefono:"",telefono_acomp:"",email:"",marca:"",modelo:"",equipo:"",sponsor:"",jefe_equipo:"",carpa:"",jueves:""});
const setPF=(k,v)=>setPilFull(p=>({...p,[k]:v}));
const PDB=pilotosDB||[];
const convM=(m,de,a)=>de===a?(Number(m)||0):(a==="ARS"?(Number(m)||0)*(tcApp||1400):(Number(m)||0)/(tcApp||1400));
const resetExtras=()=>{setManualMode(false);setManualPil({nombre:"",categoria:"",numero:""});setPilQ("");setShowPilSug(false);setPulseraPiloto("");setPulserasAcomp([]);setPrecioManualOn(false);setPFactura("CF");setPCuit("");setPrecioBase(0);setCat2On(false);setCat2Cat("");setCat2Val(0);setComentario("");setDatosCompletos(false);setPilFull({apellido:"",dni:"",nacimiento:"",provincia:"",localidad:"",domicilio:"",telefono:"",telefono_acomp:"",email:"",marca:"",modelo:"",equipo:"",sponsor:"",jefe_equipo:"",carpa:"",jueves:""});setFTrack("no");setFTrackMet("efectivo_ars");setFTrackMot("");setFSeg("no");setFSegMet("efectivo_ars");setSoloTrack(false);};
// aplicarArancel(cat, conservar): con conservar=true (elegir categoría, elegir piloto, apagar
// "precio manual") ya NO resetea la forma de pago a efectivo: conserva el método elegido y solo
// recalcula el monto (si eligió Efectivo USD, el monto va convertido a USD). Si ya hay varias
// líneas de pago, no las toca. Al abrir la ficha (conservar=false) arranca en efectivo como antes.
const aplicarArancel=(cat,conservar)=>{const a=ARA[cat]||{valor:0,moneda:"ARS"};const mon=a.moneda||"ARS";const val=a.valor||0;setPrecioBase(val);setPTarget(t=>({...t,moneda:mon}));setPagos(prev=>{const def={metodo:(mon==="USD")?"efectivo_usd":"efectivo_ars",moneda:mon,monto:val};if(!conservar||!Array.isArray(prev)||prev.length===0)return [def];if(prev.length>1)return prev;const met=prev[0].metodo||def.metodo;const nm=METODO_MONEDA[met]||mon;const m=convM(val+((cat2On&&mon===pTarget.moneda)?(Number(cat2Val)||0):0),mon,nm);return [{metodo:met,moneda:nm,monto:nm==="USD"?usd10(m):Math.round(m)}];});};
useEffect(()=>{setPTarget(t=>({...t,total:Math.round(((Number(precioBase)||0)+(cat2On?(Number(cat2Val)||0):0))*100)/100}));},[precioBase,cat2On,cat2Val]);
// Pedido de Antonio (23-oct-2026): si la categoría del piloto es "moto chica"/"moto grande" y hay
// un valor FIJO en USD cargado (>0) en ⚙️ Gestión, al pasar a USD se usa ese valor fijo (sin
// convertir por tipo de cambio). Al volver a ARS se usa el arancel ARS normal (ARA[cat].valor),
// sin tocarlo. Si no hay valor fijo cargado (0 o ausente), se comporta exactamente como antes.
// 13-nov: cobro en dólares = valor fijo de Gestión (sin tipo de cambio). 2ª categoría = mitad del valor fijo de su grupo.
const pasarCobroUSDFijo=(met)=>{const efC=manualMode?manualPil.categoria:(pagar&&pagar.categoria)||"";const g=grupoCat(efC);if(!g){setPagos(prev=>prev.map((q,j)=>j===0?lineaConMetodo(prev,0,met,pTarget.total,pTarget.moneda,convM,true):q));return;}const base=usdFijoDe(UF,g);const g2=(cat2On&&cat2Cat)?grupoCat(cat2Cat):null;const c2=g2?Math.round(usdFijoDe(UF,g2)/2):0;setPrecioBase(base);if(cat2On)setCat2Val(c2);setPTarget(t=>({...t,moneda:"USD"}));setPagos([{metodo:met,moneda:"USD",monto:base+c2}]);};
const volverCobroARS=(met)=>{const efC=manualMode?manualPil.categoria:(pagar&&pagar.categoria)||"";const aARS=x=>{const q=x||{valor:0,moneda:"ARS"};return q.moneda==="ARS"?(Number(q.valor)||0):Math.round(convM(Number(q.valor)||0,q.moneda,"ARS"));};const base=aARS(ARA[efC]);const c2=(cat2On&&cat2Cat)?Math.round(aARS(ARA[cat2Cat])/2):0;setPrecioBase(base);if(cat2On)setCat2Val(c2);setPTarget(t=>({...t,moneda:"ARS"}));setPagos([{metodo:met,moneda:"ARS",monto:base+c2}]);};
const togglePTargetMoneda=()=>{
  const nm=pTarget.moneda==="USD"?"ARS":"USD";
  const efCat=manualMode?manualPil.categoria:(pagar&&pagar.categoria)||"";
  const grp=grupoCat(efCat);
  const fijoUsd=grp?usdFijoDe(UF,grp):0;
  if(nm==="USD"&&fijoUsd>0){setPrecioBase(fijoUsd);if(cat2On){setCat2Val(c=>{const x=convM(c,pTarget.moneda,"USD");return usd10(x);});}setPTarget(t=>({...t,moneda:"USD"}));return;}
  if(nm==="ARS"&&fijoUsd>0){const a=ARA[efCat]||{valor:0,moneda:"ARS"};setPrecioBase(a.moneda==="ARS"?(a.valor||0):convM(a.valor||0,a.moneda,"ARS"));setCat2Val(c=>convM(c,pTarget.moneda,"ARS"));setPTarget(t=>({...t,moneda:"ARS"}));return;}
  if(nm==="ARS"&&!precioManualOn&&!manualMode){const aARS=x=>{const q=x||{valor:0,moneda:"ARS"};return q.moneda==="ARS"?(Number(q.valor)||0):Math.round(convM(Number(q.valor)||0,q.moneda,"ARS"));};setPrecioBase(aARS(ARA[efCat]));if(cat2On&&cat2Cat){setCat2Val(Math.round(aARS(ARA[cat2Cat])/2));}else{setCat2Val(c=>Math.round(convM(c,pTarget.moneda,"ARS")));}setPTarget(t=>({...t,moneda:"ARS"}));return;} // vuelve al arancel (auditoría 11-nov)
  const cv=v=>{const x=convM(v,pTarget.moneda,nm);return nm==="USD"?usd10(x):Math.round(x);};setPrecioBase(b=>cv(b));setCat2Val(c=>cv(c));setPTarget(t=>({...t,moneda:nm}));
};
// Regla pedida por Antonio (5-ago-2026): la 2ª categoría SIEMPRE vale el 50% del arancel de la
// categoría elegida como segunda (fijo, no editable). Al editar un pago viejo se respeta el valor
// histórico guardado; si se vuelve a elegir la categoría, se recalcula con la regla del 50%.
// Con UNA sola línea de pago, su monto sigue al total (fix 29-sep-2026): al cambiar el precio manual o
// la 2ª categoría se recalcula en la moneda de la línea (si es US$, convertido con el TC).
const recalcUnica=(nt)=>setPagos(prev=>{if(!Array.isArray(prev)||prev.length!==1)return prev;const q=prev[0];const m=convM(Number(nt)||0,pTarget.moneda,q.moneda||pTarget.moneda);return [{...q,monto:(q.moneda==="USD")?usd10(m):Math.round(m)}];});
const setCat2Categoria=(cat)=>{setCat2Cat(cat);const a=ARA[cat]||{valor:0,moneda:"ARS"};const v=convM((a.valor||0)/2,a.moneda||"ARS",pTarget.moneda);const v2=pTarget.moneda==="USD"?usd10(v):Math.round(v);setCat2Val(v2);recalcUnica((Number(precioBase)||0)+v2);};
const abrirPago=p=>{resetExtras();setPagar(p);setPagoEdit(null);aplicarArancel(p.categoria);const _tYa=ventaDeTrack(p);const _sYa=ventaDeSeg(p);const _t=(!_tYa&&p.jueves==="Sí")?"si":"no";setFTrack(_t);setFSeg("no");}; // el seguro lo agrega la cajera (12-nov)
const abrirPagoManual=()=>{resetExtras();setPagoEdit(null);setManualMode(true);setPagar({__manual:true,circ_id:fFecha!=="todas"?fFecha:eventoActivo});setPTarget({total:0,moneda:"ARS"});setPagos([{metodo:"efectivo_ars",moneda:"ARS",monto:0}]);};
const abrirPagoEdit=(p,v)=>{resetExtras();setPagar(p);setPagoEdit(v);const tot=Number(v.total_monto)||0;const mon=v.moneda||"ARS";const c2=v.insc_cat2||null;const c2v=c2?(Number(c2.v)||0):0;setPTarget({total:tot,moneda:mon});setPrecioManualOn(true);setPrecioBase(Math.round((tot-c2v)*100)/100);if(c2&&c2.c){setCat2On(true);setCat2Cat(c2.c);setCat2Val(c2v);}setComentario(v.comentario||"");setPFactura(v.tipo_factura==="FAC"?"FAC":"CF");setPCuit(v.cuit||"");setPulseraPiloto(v.pulsera_piloto||"");setPulserasAcomp(Array.isArray(v.pulseras_acomp)?v.pulseras_acomp:[]);const ps=(Array.isArray(v.pagos)&&v.pagos.length)?v.pagos.map(x=>({metodo:x.metodo||"efectivo_ars",moneda:x.moneda||"ARS",monto:Number(x.monto)||0})):[{metodo:v.metodo||"efectivo_ars",moneda:v.moneda||"ARS",monto:Number(v.total_monto)||0}];setPagos(ps);};
// ===== Track Day: pago independiente del pago de inscripción, igual para TODOS los pilotos =====
// preinscritos sin mirar p.jueves. ARS sale del arancel "Track Day" cargado en ⚙️ Gestión (mismo
// mecanismo que las categorías); USD usa el valor fijo (usdFijos.trackday) si está cargado (>0),
// sin convertir por tipo de cambio — igual que el fijo de inscripción.
const trackArancelARS=()=>{const a=ARA[TRACKDAY_CAT];const n=a?Number(a.valor)||0:0;if(!(n>0))return TRACK_DEF_ARS;return Math.round((a.moneda||"ARS")==="ARS"?n:convM(n,a.moneda,"ARS"));};
const abrirPagoTrack=(p)=>{setPagoTrackEdit(null);setPagarTrack(p);setTrackMoneda("ARS");setTrackMetodo("efectivo_ars");setTrackMonto(trackArancelARS());setTrackMotivo("");};
const abrirPagoTrackEdit=(p,v)=>{setPagarTrack(p);setPagoTrackEdit(v);const mon=v.moneda||"ARS";setTrackMoneda(mon);setTrackMetodo(v.metodo||(mon==="USD"?"efectivo_usd":"efectivo_ars"));setTrackMonto(Number(v.total_monto)||0);const emp=(""+(v.empresa||""));setTrackMotivo(emp.indexOf("Bonificado: ")===0?emp.slice(12):"");};
const cerrarPagoTrack=()=>{setPagarTrack(null);setPagoTrackEdit(null);setTrackMotivo("");};
// Dólares siempre en número entero (pedido de Antonio, 11-nov-2026): US$ 300.000 / 1.500 = 200; nunca 233,33.
const trackUsdDe=(montoARS)=>usdFijoDe(UF,"trackday"); // valor fijo en US$, sin tipo de cambio (13-nov)
const toggleTrackMoneda=()=>{
  if(trackMetodo==="bonificado")return;
  const nm=trackMoneda==="USD"?"ARS":"USD";
  const fijoUsd=usdFijoDe(UF,"trackday");
  if(nm==="USD"&&fijoUsd>0){setTrackMonto(Math.round(fijoUsd));setTrackMoneda("USD");setTrackMetodo("efectivo_usd");return;}
  if(nm==="ARS"&&fijoUsd>0){setTrackMonto(trackArancelARS());setTrackMoneda("ARS");setTrackMetodo("efectivo_ars");return;}
  if(nm==="ARS"){setTrackMonto(trackArancelARS());setTrackMoneda("ARS");setTrackMetodo("efectivo_ars");return;} // vuelve al arancel en pesos (auditoría 11-nov)
  setTrackMonto(trackUsdDe(trackMonto));setTrackMoneda("USD");setTrackMetodo("efectivo_usd");
};
// Elegir la forma de pago del Track: "Efectivo USD" pasa el monto a dólares (entero) y las demás a pesos.
// "Bonificado" deja el Track en $0 (pedido de Patricia, 11-nov-2026).
const elegirTrackMetodo=(m)=>{
  if(m==="bonificado"){setTrackMetodo("bonificado");setTrackMoneda("ARS");setTrackMonto(0);return;}
  const nm=METODO_MONEDA[m]||trackMoneda;
  const veniaBonif=trackMetodo==="bonificado"||!((Number(trackMonto)||0)>0);
  if(nm==="USD"){
    if(trackMoneda!=="USD"||veniaBonif){setTrackMonto(trackUsdDe(veniaBonif?trackArancelARS():trackMonto));setTrackMoneda("USD");}
  }else{
    if(trackMoneda!=="ARS"||veniaBonif){setTrackMonto(trackArancelARS());setTrackMoneda("ARS");}
  }
  setTrackMetodo(m);
};
const confirmarPagoTrack=()=>{
  if(!pagarTrack)return;
  const esBonif=trackMetodo==="bonificado";
  const mon=esBonif?"ARS":trackMoneda;
  const monto=esBonif?0:(mon==="USD"?Math.round(Number(trackMonto)||0):(Number(trackMonto)||0));
  if(!esBonif&&monto<=0){alert("Ingresa un monto para el Track Day");return;}
  if(!esBonif&&((mon==="ARS"&&monto<50000)||(mon==="USD"&&monto<30))&&!window.confirm("El Track Day quedó en "+fmtMon2(monto,mon)+". ¿Es correcto?"))return;
  const efPil={...pagarTrack,circ_id:pagarTrack.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)};
  const limpios=[{metodo:trackMetodo,moneda:mon,monto}];
  const extra=esBonif?{motivo:(trackMotivo||"").trim()}:{};
  if(pagoTrackEdit){onEditarPagoTrack&&onEditarPagoTrack(pagoTrackEdit,efPil,limpios,monto,mon,extra);}
  else{onPagarTrack&&onPagarTrack(efPil,limpios,monto,mon,extra);}
  cerrarPagoTrack();
};
// ===== Seguro (11-nov-2026, pedido de Patricia): pago aparte por piloto. 4 días (jue–dom) o 3 días (vie–dom).
// Precio según la forma de pago: efectivo $, transferencia $ (débito y MercadoPago usan este) o US$.
// Lo cobra GP3 por cuenta de CAMOD → NO es ingreso de GP3 (Administración lo muestra aparte).
const metIgualFicha=()=>{const p0=(pagos&&pagos[0])||{};return METODO_MONEDA[p0.metodo]?p0.metodo:"efectivo_ars";};
const resMetFicha=m=>(m==="igual"&&!soloTrack)?metIgualFicha():(m==="igual"?"efectivo_ars":m);
const fTrackCalc=()=>{if(fTrack==="bon")return {metodo:"bonificado",moneda:"ARS",monto:0};const m=resMetFicha(fTrackMet);if(m==="efectivo_usd")return {metodo:m,moneda:"USD",monto:trackUsdDe(trackArancelARS())};return {metodo:m,moneda:"ARS",monto:trackArancelARS()};};
const fSegCalc=()=>{const m=resMetFicha(fSegMet);const r=segPrecioDe(ARA,fSeg,m);return {metodo:m,moneda:r.moneda,monto:r.monto};};
const elegirFTrack=v=>{setFTrack(v);if(v!=="no"&&fSeg==="3d")setFSeg("4d");if(v==="no"&&fSeg==="4d")setFSeg("3d");};
// Cobra Track y Seguro de la ficha DESPUÉS de la inscripción (en orden, cada uno como venta aparte).
const cobrarExtrasFicha=(efPil,previo)=>{const efP={...efPil,circ_id:efPil.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)};const yaT=ventaDeTrack(efP);const yaS=ventaDeSeg(efP);const tr=(fTrack!=="no"&&!yaT)?fTrackCalc():null;const sg=(fSeg!=="no"&&!yaS)?fSegCalc():null;const plan=fSeg;const mot=(fTrackMot||"").trim();
 // Se registran ENSEGUIDA (auditoría 12-nov): la fila pasa a ✓ al instante y las 3 ventas quedan en pendientes por si se corta la conexión.
 try{if(tr&&onPagarTrack)onPagarTrack(efP,[{metodo:tr.metodo,moneda:tr.moneda,monto:tr.monto}],tr.monto,tr.moneda,tr.metodo==="bonificado"?{motivo:mot}:{});}catch(e){}
 try{if(sg&&onPagarSeguro)onPagarSeguro(efP,[{metodo:sg.metodo,moneda:sg.moneda,monto:sg.monto}],sg.monto,sg.moneda,{plan});}catch(e){}
 return previo;};
// Datos de la ficha para mostrar: lo que ya está pagado, lo que se cobra ahora y el total (también en modo manual, por el nombre escrito).
const fichaInfo=()=>{if(!pagar)return {tYa:null,sYa:null,tc:null,sc:null,txt:"$ 0",extras:false};const efP=(manualMode||pagar.__manual)?{nombre:(manualPil.nombre||"").trim(),apellido:"",circ_id:(pagar.circ_id||(fFecha!=="todas"?fFecha:eventoActivo))}:{...pagar,circ_id:pagar.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)};const tYa=efP.nombre?ventaDeTrack(efP):null;const sYa=efP.nombre?ventaDeSeg(efP):null;const tc=(fTrack!=="no"&&!tYa)?fTrackCalc():null;const sc=(fSeg!=="no"&&!sYa)?fSegCalc():null;const tot={ARS:0,USD:0};const add=(m,mon)=>{tot[mon==="USD"?"USD":"ARS"]+=Number(m)||0;};if(!soloTrack)(pagos||[]).forEach(p=>add(p.monto,p.moneda));if(tc)add(tc.monto,tc.moneda);if(sc)add(sc.monto,sc.moneda);const txt=[tot.ARS>0?fmtMon2(tot.ARS,"ARS"):null,tot.USD>0?fmtMon2(tot.USD,"USD"):null].filter(Boolean).join(" + ")||"$ 0";return {tYa,sYa,tc,sc,txt,extras:!!(tc||sc)};};
const ventaDeSeg=p=>{const nom=normNom((p.nombre||"")+" "+(p.apellido||""));return PAGS[nom+"|"+(p.circ_id||"")]||null;};
const ventaDeLic=p=>{const nom=normNom((p.nombre||"")+" "+(p.apellido||""));return PAGL[nom+"|"+tempDeId(p.circ_id)]||null;};
const [pagarSeg,setPagarSeg]=useState(null);
const [segEdit,setSegEdit]=useState(null);
const [segPlan,setSegPlan]=useState("3d");
const [segMetodo,setSegMetodo]=useState("efectivo_ars");
const [segMoneda,setSegMoneda]=useState("ARS");
const [segMonto,setSegMonto]=useState(0);
const aplicarSegPrecio=(plan,met)=>{const r=segPrecioDe(ARA,plan,met);setSegMonto(r.monto);setSegMoneda(r.moneda);};
const abrirPagoSeg=(p)=>{const plan=(ventaDeTrack(p)||p.jueves==="Sí")?"4d":"3d";setSegEdit(null);setPagarSeg(p);setSegPlan(plan);setSegMetodo("efectivo_ars");aplicarSegPrecio(plan,"efectivo_ars");};
const abrirPagoSegEdit=(p,v)=>{const pid=(""+(((v.items||[])[0]||{}).prod_id||""));const plan=pid==="seguro_4d"?"4d":"3d";const mon=v.moneda||"ARS";let met=v.metodo||"";if(!METODO_MONEDA[met])met=mon==="USD"?"efectivo_usd":"efectivo_ars";setSegEdit(v);setPagarSeg(p);setSegPlan(plan);setSegMetodo(met);setSegMoneda(mon);setSegMonto(Number(v.total_monto)||0);};
const cerrarPagoSeg=()=>{setPagarSeg(null);setSegEdit(null);};
const cambiarSegPlan=(pl)=>{setSegPlan(pl);aplicarSegPrecio(pl,segMetodo);};
const cambiarSegMetodo=(m)=>{setSegMetodo(m);aplicarSegPrecio(segPlan,m);};
const confirmarPagoSeg=()=>{
  if(!pagarSeg)return;
  const monto=Math.round(Number(segMonto)||0);
  if(monto<=0){alert("Ingresa el monto del seguro");return;}
  const efPil={...pagarSeg,circ_id:pagarSeg.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)};
  const limpios=[{metodo:segMetodo,moneda:segMoneda,monto}];
  if(segEdit){onEditarPagoSeguro&&onEditarPagoSeguro(segEdit,efPil,limpios,monto,segMoneda,{plan:segPlan});}
  else{onPagarSeguro&&onPagarSeguro(efPil,limpios,monto,segMoneda,{plan:segPlan});}
  cerrarPagoSeg();
};
const setManualCat=(cat)=>{setManualPil(m=>({...m,categoria:cat}));if(!precioManualOn)aplicarArancel(cat,true);};
const selSugPiloto=(s)=>{const cat=s.cat||s.categoria||"";const dispName=s.nombre||"";setManualPil({nombre:dispName,categoria:cat,numero:((s.num||s.numero||"")+"")});setPilQ(dispName);setShowPilSug(false);if(s._full){setDatosCompletos(true);setPilFull({apellido:"",dni:s.dni||"",nacimiento:s.nacimiento||"",provincia:s.provincia||"",localidad:s.localidad||"",domicilio:s.domicilio||"",telefono:s.telefono||"",telefono_acomp:s.telefono_acomp||"",email:s.email||"",marca:s.marca||"",modelo:s.modelo||"",equipo:s.equipo||"",sponsor:s.sponsor||"",jefe_equipo:s.jefe_equipo||"",carpa:s.carpa||"",jueves:s.jueves||""});}if(!precioManualOn)aplicarArancel(cat,true);};
const togglePrecioManual=()=>{const nv=!precioManualOn;setPrecioManualOn(nv);if(!nv)aplicarArancel(manualMode?manualPil.categoria:(pagar&&pagar.categoria),true);};
const addAcomp=()=>setPulserasAcomp(prev=>[...prev,""]);
const setAcomp=(i,val)=>setPulserasAcomp(prev=>prev.map((x,j)=>j===i?val:x));
const delAcomp=(i)=>setPulserasAcomp(prev=>prev.filter((_,j)=>j!==i));
const pCub=pagos.reduce((s,x)=>s+convM(x.monto,x.moneda,pTarget.moneda),0);
const pFalta=Math.round((pTarget.total-pCub)*100)/100;
const pMixto=pagos.some(x=>x.moneda!==pTarget.moneda);const pTol=pTarget.moneda==="USD"?0.5:(pMixto?Math.max(2,Math.ceil((tcApp||1400)*0.5)):1);/* medio dólar: los US$ van enteros (11-nov-2026) */const pUsdL=pTarget.moneda==="ARS"&&pagos.some(x=>x.moneda==="USD");const pTolU=Math.ceil((tcApp||1400)*5)+1;const pOk=pTarget.total>0?(pUsdL?(Math.abs(pFalta)<=pTolU):(Math.abs(pFalta)<=pTol)):(pCub>0);
const setPagoL=(idx,patch)=>setPagos(prev=>prev.map((p,i)=>i===idx?{...p,...patch}:p));
const addPagoL=()=>setPagos(prev=>[...prev,{metodo:pTarget.moneda==="USD"?"efectivo_usd":"efectivo_ars",moneda:pTarget.moneda,monto:Math.max(0,pFalta>0?pFalta:0)}]);
const delPagoL=idx=>setPagos(prev=>{const n=prev.filter((_,i)=>i!==idx);return n.length?n:[{metodo:pTarget.moneda==="USD"?"efectivo_usd":"efectivo_ars",moneda:pTarget.moneda,monto:pTarget.total}];});
const togglePagoL=(idx,p)=>{const nm=p.moneda==="USD"?"ARS":"USD";const otras=pagos.reduce((s,q,j)=>j===idx?s:s+convM(Number(q.monto)||0,q.moneda,pTarget.moneda),0);const faltaT=Math.max(0,Math.round((pTarget.total-otras)*100)/100);setPagoL(idx,{moneda:nm,monto:nm==="USD"?usd10(convM(faltaT,pTarget.moneda,nm)):Math.round(convM(faltaT,pTarget.moneda,nm))});};
const _fmtF=(ini,fin)=>{try{var mm=["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"];var a=(ini||"").split("-"),b=(fin||"").split("-");return (+a[2])+" – "+(+b[2])+" "+mm[(+b[1])-1]+" "+b[0];}catch(e){return "";}};
  const confirmarPago=()=>{if(!pagar)return;{const _fi=fichaInfo();if(_fi.tc&&_fi.tc.metodo!=="bonificado"&&!(_fi.tc.monto>0)){alert("El Track Day quedó en $0. Revisa el precio o márcalo como Bonificado.");return;}if(_fi.sc&&!(_fi.sc.monto>0)){alert("El seguro quedó en $0. Revisa el precio.");return;}}if(manualMode&&!soloTrack&&!pagoEdit){const _nmD=(manualPil.nombre||"").trim();const _yaI=_nmD?ventaDe({nombre:_nmD,apellido:"",circ_id:(pagar.circ_id||(fFecha!=="todas"?fFecha:eventoActivo))}):null;if(_yaI&&!window.confirm(_nmD+" ya tiene una inscripción pagada en esta fecha ("+fmtMon2(_yaI.total_monto,_yaI.moneda)+"). ¿Cobrar otra?"))return;}if(manualMode&&soloTrack){const _nm=(manualPil.nombre||"").trim();if(!_nm){alert("Pon el nombre del piloto");return;}if(fTrack==="no"){alert("Marca el Track Day");return;}const _ef={nombre:_nm,apellido:"",categoria:manualPil.categoria||"",numero:manualPil.numero,circ_id:(pagar.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)),email:""};if(onNuevoPiloto&&manualPil.categoria)onNuevoPiloto({nombre:_nm,numero:manualPil.numero,categoria:manualPil.categoria});cobrarExtrasFicha(_ef,null);setPagar(null);setPagoEdit(null);resetExtras();return;}if(acredCargado&&acredHayRepetidos()){setAcredMsg("Hay correos repetidos o el del piloto en los acompañantes: corrígelos antes de cobrar.");alert("Hay correos repetidos o el del piloto en los acompañantes. Corrígelos antes de cobrar.");return;}try{if(acredCargado&&acredRef.current.dirty)acredGuardar();}catch(e){} const efCat=manualMode?(manualPil.categoria||""):(pagar.categoria||"");if(manualMode&&!(manualPil.nombre||"").trim()){alert("Pon el nombre del piloto");return;}if(manualMode&&!efCat){alert("Elige la categoría");return;}const limpios=pagos.filter(x=>(Number(x.monto)||0)>0).map(x=>({metodo:x.metodo,moneda:x.moneda,monto:Number(x.monto)||0}));if(!limpios.length)return;const eff=pTarget.total>0?pTarget.total:pCub;const efPil=manualMode?{nombre:manualPil.nombre,apellido:"",categoria:efCat,numero:manualPil.numero,circ_id:(pagar.circ_id||(fFecha!=="todas"?fFecha:eventoActivo)),email:""}:pagar;const extra={tipo_factura:pFactura,cuit:pFactura==="FAC"?pCuit:"",pulsera_piloto:pulseraPiloto,pulseras_acomp:pulserasAcomp.filter(x=>(""+x).trim()),comentario:(comentario||"").trim(),cat2:(cat2On&&cat2Cat)?{categoria:cat2Cat,valor:Number(cat2Val)||0,moneda:pTarget.moneda}:null,base1:Number(precioBase)||0,manual:!!(manualMode||(pagoEdit&&pagoEdit.insc_manual))};if(manualMode&&datosCompletos&&onCrearPreinscripcion){const _nm=(manualPil.nombre||"").trim();let _no=_nm,_ap=(pilFull.apellido||"").trim();if(!_ap){const _sp=_nm.split(/\s+/);if(_sp.length>1){_no=_sp[0];_ap=_sp.slice(1).join(" ");}}onCrearPreinscripcion({nombre:_no,apellido:_ap,dni:pilFull.dni,nacimiento:pilFull.nacimiento,provincia:pilFull.provincia,localidad:pilFull.localidad,domicilio:pilFull.domicilio,telefono:pilFull.telefono,telefono_acomp:pilFull.telefono_acomp,email:pilFull.email,categoria:efCat,numero:manualPil.numero,marca:pilFull.marca,modelo:pilFull.modelo,equipo:pilFull.equipo,sponsor:pilFull.sponsor,jefe_equipo:pilFull.jefe_equipo,carpa:pilFull.carpa,jueves:((CIRCUITOS_BASE.find(c=>c.id===efPil.circ_id)||{}).sinJueves?"No":pilFull.jueves),circ_id:efPil.circ_id});}if(manualMode&&onNuevoPiloto)onNuevoPiloto({nombre:manualPil.nombre,numero:manualPil.numero,categoria:efCat});if(pagoEdit){const _pr=onEditarPago&&onEditarPago(pagoEdit,efPil,limpios,eff,pTarget.moneda,extra);cobrarExtrasFicha(efPil,_pr);}else{const _pr=onPagar&&onPagar(efPil,limpios,eff,pTarget.moneda,extra);cobrarExtrasFicha(efPil,_pr);}
  // Envío de pases QR (piloto + acompañantes pendientes). Corre para: (a) preinscritos con DNI y
  // email, (b) cobro MANUAL con "datos completos" (DNI + email cargados) — pedido de Antonio
  // 6-ago-2026 — y (c) también al EDITAR un pago, para que salgan los pases de acompañantes
  // agregados después de pagar. El servidor nunca duplica: solo manda los que siguen "pendiente".
  try{
    var _dniRaw=(!manualMode?((pagar&&(pagar.dni||pagar.doc))||""):(datosCompletos?(pilFull.dni||""):"")).toString();
    // 2027: la misma clave que la lista de acompañantes (con la K del RUT y sin ceros adelante)
    var _dniP=acred27(efPil&&efPil.circ_id)?_dniRaw.toUpperCase().replace(/[^0-9K]/g,"").replace(/^0+/,""):_dniRaw.replace(/\D/g,"");
    var _emailP=(!manualMode?((pagar&&pagar.email)||""):(datosCompletos?(pilFull.email||""):"")).toString().trim();
    if(_dniP&&_emailP){
      var _cid=(efPil.circ_id||"").toString();
      var _c=CIRCUITOS_BASE.filter(function(x){return x.id===_cid;})[0];
      var _nm2,_ap2;
      if(!manualMode){_nm2=pagar.nombre;_ap2=pagar.apellido;}
      else{var _nmm=(manualPil.nombre||"").trim();_nm2=_nmm;_ap2=(pilFull.apellido||"").trim();if(!_ap2){var _sp2=_nmm.split(/\s+/);if(_sp2.length>1){_nm2=_sp2[0];_ap2=_sp2.slice(1).join(" ");}}}
      var _moto=(!manualMode?((pagar.marca||"")+" "+(pagar.modelo||"")):((pilFull.marca||"")+" "+(pilFull.modelo||""))).trim();
      syncSheets("acreditacion_enviar",{insc_id:_dniP+"_"+_cid,circ_id:_cid,circuito:((!manualMode&&pagar&&pagar.circuito)||(_c?_c.nombre:"")),fecha_txt:(_c?_fmtF(_c.inicio,_c.fin):""),piloto:{nombre:_nm2,apellido:_ap2,numero:(!manualMode?(pagar&&pagar.numero):manualPil.numero),categoria:efCat,moto:_moto,email:_emailP}});
    }
  }catch(e){}
  setPagar(null);setPagoEdit(null);resetExtras();};
const fmtMon2=(n,m)=>(m==="USD"?"USD ":"$ ")+Math.round(n||0).toLocaleString("es-AR");
const cargar=async()=>{
 try{
   const res=await fetch(withKey(SHEETS_URL+"?tipo=inscripciones&t="+Date.now()));
   const json=await res.json();
   const arr=Array.isArray(json)?json:(json.inscripciones||json.data||[]);
   setData(arr);setTs(new Date());setEstado(arr.length?"ok":"vacio");
 }catch(e){setEstado(prev=>prev==="ok"?"ok":"error");}
};
useEffect(()=>{cargar();const id=setInterval(cargar,30000);return()=>clearInterval(id);},[]);
const norm=r=>({
 id:r.id||"",fecha_registro:r.fecha_registro||r["Fecha Registro"]||"",
 nombre:r.nombre||"",apellido:r.apellido||"",dni:r.dni||r.doc||r.documento||"",nacimiento:r.nacimiento||"",
 provincia:r.provincia||"",localidad:r.localidad||"",domicilio:r.domicilio||"",
 telefono:r.telefono||r.whatsapp||"",telefono_acomp:r.telefono_acomp||r.emergencia||"",email:r.email||"",
 categoria:r.categoria||"",numero:r.numero||"",marca:r.marca||"",modelo:r.modelo||"",
 equipo:r.equipo||"",sponsor:r.sponsor||"",
 jefe_equipo:r.jefe_equipo||"",pilotos_equipo:r.pilotos_equipo||"",carpa:r.carpa||"",
 circ_id:r.circ_id||"",circuito:r.circuito||"",jueves:r.jueves||"",
});
const filasTodas=data.map(norm);
const circSel=CIRCUITOS_BASE.find(c=>c.id===fFecha);
const filasSinOrden=fFecha==="todas"?(()=>{const out=[];const normales=filasTodas.filter(p=>tempDeId(p.circ_id)===tempI&&!_esTempId(p.circ_id));out.push(...normales);filasTodas.filter(p=>tempDeId(p.circ_id)===tempI&&_esTempId(p.circ_id)).forEach(p=>{const nom=normNom((p.nombre||"")+" "+(p.apellido||""));const fs=circsDeTemp(tempI).filter(c=>(PAG[nom+"|"+c.id]||PAGT[nom+"|"+c.id]||PAGS[nom+"|"+c.id])&&!_yaEsta(_setPil(normales.filter(q=>q.circ_id===c.id||q.circuito===c.nombre)),p));if(!fs.length){out.push({...p,_soloTemp:1});return;}fs.forEach(c=>out.push({...p,circ_id:c.id,circuito:c.nombre,_circOrig:p.circ_id,_circuitoOrig:p.circuito}));});return out;})():(()=>{const base=filasTodas.filter(p=>p.circ_id===fFecha||(circSel&&p.circuito===circSel.nombre));const pt=preTempDe(fFecha);if(!pt||!circSel)return base;const ya=_setPil(base);return base.concat(filasTodas.filter(p=>p.circ_id===pt&&!_yaEsta(ya,p)).map(p=>({...p,circ_id:fFecha,circuito:circSel.nombre,_circOrig:p.circ_id,_circuitoOrig:p.circuito})));})();
// Orden pedido por Antonio (5-ago-2026): agrupados por categoría (en el orden oficial de CATS)
// y, dentro de cada categoría, por número de piloto de menor a mayor — para encontrar al piloto
// al instante cuando llega a pagar. El buscador de arriba sigue funcionando igual.
const filas=[...filasSinOrden].sort((a,b)=>{
 const ia=CATS.indexOf(a.categoria),ib=CATS.indexOf(b.categoria);
 const ca=ia===-1?CATS.length:ia,cb=ib===-1?CATS.length:ib;
 if(ca!==cb)return ca-cb;
 if(ca===CATS.length&&(a.categoria||"")!==(b.categoria||""))return (a.categoria||"").localeCompare(b.categoria||"");
 const na=parseInt(a.numero,10)||9999,nb=parseInt(b.numero,10)||9999;
 return na-nb;
});
const fil=q.trim().length>1?filas.filter(p=>(p.nombre+" "+p.apellido+" "+p.categoria+" "+p.numero+" "+p.equipo+" "+p.circuito+" "+p.localidad+" "+p.marca).toLowerCase().includes(q.toLowerCase())):filas;
const _matchedV=new Set();fil.forEach(p=>{const vv=ventaDe(p);if(vv)_matchedV.add(vv.id);});
const manualesPil=(inscVentas||[]).filter(v=>v.insc_manual&&!_matchedV.has(v.id)&&((fFecha==="todas"&&tempDeId(v.circ_id)===tempI)||v.circ_id===fFecha)).map(v=>({id:"man_"+v.id,esManual:true,_venta:v,nombre:v.piloto||"",apellido:"",dni:"",nacimiento:"",provincia:"",localidad:"",domicilio:"",telefono:"",telefono_acomp:"",email:v.email_cliente||"",categoria:v.categoria||"",numero:v.num_piloto||"",marca:"",modelo:"",equipo:"",sponsor:"",jefe_equipo:"",pilotos_equipo:"",carpa:"",circ_id:v.circ_id||"",circuito:(CIRCUITOS_BASE.find(c=>c.id===v.circ_id)?.nombre)||"",jueves:""}));
const manualesPilF=q.trim().length>1?manualesPil.filter(p=>(p.nombre+" "+p.categoria+" "+p.numero+" "+p.circuito).toLowerCase().includes(q.toLowerCase())):manualesPil;
const _dbPre=(()=>{const m={};(filasTodas||[]).forEach(p=>{const full=((p.nombre||"")+" "+(p.apellido||"")).trim();if(!full)return;const k=full.toLowerCase().replace(/\s+/g," ").trim();const sc=[p.dni,p.nacimiento,p.provincia,p.localidad,p.domicilio,p.telefono,p.email,p.marca,p.modelo,p.equipo].filter(x=>(""+x).trim()).length;if(!m[k]||sc>m[k]._sc){m[k]={...p,_full:true,_sc:sc,nombre:full,num:p.numero,cat:p.categoria};}});return Object.values(m);})();
const sugPilotos=(()=>{const qq=pilQ.trim().toLowerCase();if(!qq)return [];const fromDb=_dbPre.filter(p=>(p.nombre||"").toLowerCase().includes(qq)||(""+(p.num||"")).includes(qq));const seen=new Set(fromDb.map(p=>(p.nombre||"").toLowerCase()));const fromBase=PDB.filter(p=>((p.nombre||"").toLowerCase().includes(qq)||(""+(p.num||"")).includes(qq))&&!seen.has((p.nombre||"").toLowerCase()));return [...fromDb,...fromBase].slice(0,8);})();
const porCat={};filas.forEach(p=>{if(p.categoria)porCat[p.categoria]=(porCat[p.categoria]||0)+1;});
const catOrden=Object.entries(porCat).sort((a,b)=>b[1]-a[1]);
const porFecha=circsDeTemp(tempI).map(c=>({c,n:filas.filter(p=>p.circ_id===c.id||p.circuito===c.nombre).length})).filter(x=>x.n>0);
const juevesSi=filas.filter(p=>p.jueves==="Sí").length;
const borrar=async(p)=>{
 if(!window.confirm("¿Borrar la preinscripción de "+(p.nombre+" "+p.apellido).trim()+"?"+((p._circOrig||_esTempId(p.circ_id))?" Es de temporada: se borrará de TODAS las fechas "+tempDeId(p._circOrig||p.circ_id)+".":"")))return;
 setData(prev=>prev.filter(x=>(x.id||"")!==p.id));
 if(editId===p.id)setEditId(null);
 await syncSheets("inscripcion_delete",{id:p.id});
 setTimeout(cargar,1500);
};
const abrirEdit=p=>{setEditId(p.id);const q={...p};if(q._circOrig){q.circ_id=q._circOrig;q.circuito=q._circuitoOrig||"";}delete q._circOrig;delete q._circuitoOrig;setEd(q);};
const guardarEdit=async()=>{
 const p=ed,id=editId;
 setData(prev=>prev.map(x=>(x.id||"")===id?{...x,...p}:x));
 setEditId(null);
 await syncSheets("inscripcion_update",{id,nombre:p.nombre,apellido:p.apellido,dni:p.dni,nacimiento:p.nacimiento,provincia:p.provincia,localidad:p.localidad,domicilio:p.domicilio,telefono:p.telefono,telefono_acomp:p.telefono_acomp,email:p.email,categoria:p.categoria,numero:p.numero,marca:p.marca,modelo:p.modelo,equipo:p.equipo,sponsor:p.sponsor,jefe_equipo:p.jefe_equipo,pilotos_equipo:p.pilotos_equipo,carpa:p.carpa,circ_id:p.circ_id,circuito:p.circuito,jueves:p.jueves});
 setTimeout(cargar,1500);
};
const setCircEd=cid=>{const c=CIRCUITOS_BASE.find(x=>x.id===cid);setEd({...ed,circ_id:cid,circuito:c?c.nombre:""});};
const exportar=()=>{
 const S=";",BOM="\uFEFF";
 const cols=["Fecha Registro","Nombre","Apellido","DNI","Nacimiento","Provincia","Localidad","Domicilio","Teléfono","Teléfono Acompañante","Email","Categoría","N°","Marca","Modelo","Equipo","Sponsor","Jefe de Equipo","Pilotos Equipo","Carpa","Fecha","Entrena Jueves"];
 const rows=filas.map(p=>[p.fecha_registro,p.nombre,p.apellido,p.dni,p.nacimiento,p.provincia,p.localidad,p.domicilio,p.telefono,p.telefono_acomp,p.email,p.categoria,p.numero,p.marca,p.modelo,p.equipo,p.sponsor,p.jefe_equipo,p.pilotos_equipo,p.carpa,p.circuito,p.jueves].map(x=>(""+x).replace(/;/g,",")).join(S));
 const csv=BOM+["PREINSCRIPCIONES — GP3 SPORTS LATAM — CAV "+tempI,cols.join(S),...rows].join("\n");
 try{const b=new Blob([csv],{type:"text/csv;charset=utf-8;"});const u=URL.createObjectURL(b);const a=document.createElement("a");a.href=u;a.download="GP3_Preinscripciones_"+HOY+".csv";document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(u),1000);}catch(e){alert("Error al exportar");}
};
const fichaPDF=(p)=>{
 const w=window.open("","_blank");
 if(!w){alert("Permite las ventanas emergentes para generar la ficha.");return;}
 const fila=(l,v)=>'<tr><td class="l">'+l+'</td><td class="v">'+((v===undefined||v===null||v==="")?"—":v)+'</td></tr>';
 const html='<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Ficha '+p.nombre+' '+p.apellido+'</title>'+
 '<style>*{margin:0;padding:0;box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;}'+
 'body{padding:34px 40px;color:#111;}'+
 '.top{height:6px;background:#6ACCE4;border-radius:3px;margin-bottom:18px;}'+
 '.hd{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:12px;margin-bottom:18px;}'+
 '.hd .b{font-size:13px;letter-spacing:3px;color:#2e8fb8;font-weight:bold;}'+
 '.hd h1{font-size:22px;margin-top:4px;}'+
 '.hd .num{font-size:40px;font-weight:900;color:#6ACCE4;line-height:1;}'+
 '.hd .numl{font-size:10px;letter-spacing:2px;color:#888;text-align:right;}'+
 'h2{font-size:11px;letter-spacing:2px;color:#2e8fb8;text-transform:uppercase;margin:18px 0 6px;border-bottom:1px solid #ddd;padding-bottom:4px;}'+
 'table{width:100%;border-collapse:collapse;}'+
 'td{padding:6px 4px;font-size:13px;vertical-align:top;border-bottom:1px solid #eee;}'+
 'td.l{color:#888;width:42%;text-transform:uppercase;font-size:10px;letter-spacing:1px;padding-top:8px;}'+
 'td.v{font-weight:bold;}'+
 '.ft{margin-top:26px;font-size:10px;color:#999;letter-spacing:1px;border-top:1px solid #ddd;padding-top:10px;}'+
 '@media print{body{padding:20px 28px;}}</style></head><body>'+
 '<div class="top"></div>'+
 '<div class="hd"><div><div class="b">GP3 SPORTS LATAM · CAV '+tempDeId(p._circOrig||p.circ_id)+'</div><h1>Ficha de Preinscripción</h1></div>'+
 '<div><div class="numl">N° MOTO</div><div class="num">'+(p.numero||"—")+'</div></div></div>'+
 '<h2>Piloto</h2><table>'+
 fila("Nombre",p.nombre)+fila("Apellido",p.apellido)+fila("DNI",p.dni)+fila("Fecha de nacimiento",p.nacimiento)+
 fila("Provincia",p.provincia)+fila("Localidad",p.localidad)+fila("Domicilio",p.domicilio)+
 fila("Teléfono",p.telefono)+fila("Teléfono acompañante",p.telefono_acomp)+fila("Email",p.email)+'</table>'+
 '<h2>Moto y competición</h2><table>'+
 fila("Categoría",p.categoria)+fila("N° de moto",p.numero)+fila("Marca",p.marca)+fila("Modelo",p.modelo)+
 fila("Equipo",p.equipo)+fila("Sponsor",p.sponsor)+'</table>'+
 '<h2>Equipo y logística</h2><table>'+
 fila("Jefe de equipo",p.jefe_equipo)+fila("Pilotos en el equipo",p.pilotos_equipo)+fila("Espacio de carpa",p.carpa)+'</table>'+
 '<h2>Fecha</h2><table>'+
 fila("Circuito",p.circuito)+fila("Entrena jueves",p.jueves)+fila("Registrado",p.fecha_registro)+'</table>'+
 '<div class="ft">GP3 SPORTS LATAM — Campeonato Argentino de Velocidad '+tempDeId(p._circOrig||p.circ_id)+' · Reserva de lugar sin costo</div>'+
 '<scr'+'ipt>window.onload=function(){window.print();};</scr'+'ipt></body></html>';
 w.document.write(html);w.document.close();
};
const lblColTd={padding:"9px 8px",fontSize:11,color:C.gray};
if(fFecha==="superbike")return(
<div style={{display:"flex",flexDirection:"column",gap:16}}>
 <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
   <span style={{fontSize:10,color:C.gray,letterSpacing:1,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,marginRight:2}}>Fecha:</span>
   {[["todas","Todas "+tempI],...circsDeTemp(tempI).map(c=>[c.id,c.num+" "+c.nombre]),["superbike","🏁 Superbike Latinoamericano"],...TEMPORADAS.filter(t=>t!==tempI).map(t=>["__t"+t,"📁 Ver "+t])].map(([id,lbl])=>(<button key={id} onClick={()=>{if(String(id).indexOf("__t")===0){setTempI(Number(String(id).slice(3)));setFFecha("todas");}else setFFecha(id);}} style={{padding:"6px 12px",borderRadius:20,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,letterSpacing:1,border:`1px solid ${fFecha===id?CAV:C.border2}`,background:fFecha===id?CAV+"22":"transparent",color:fFecha===id?C.text:C.gray,whiteSpace:"nowrap"}}>{lbl}{id===eventoActivo?" ●":""}</button>))}
 </div>
 <SuperbikeLista/>
</div>
);
return(
<div style={{display:"flex",flexDirection:"column",gap:16}}>
 <div style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap"}}>
   <CavLogo/>
   <div style={{lineHeight:1.1}}>
     <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20,letterSpacing:-0.5}}>Preinscripciones</div>
     <div style={{fontSize:10,color:CAV,letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>CAV {tempI} · En vivo</div>
   </div>
   <div style={{marginLeft:"auto",display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
     <Btn small color={C.green} onClick={abrirPagoManual}>💵 Cobro manual</Btn>
     <Btn small outline onClick={cargar}>↻ Actualizar</Btn>
     <Btn small color={C.green} onClick={exportar} disabled={filas.length===0}>⬇ Excel</Btn>
   </div>
 </div>
 {ts&&<div style={{fontSize:11,color:C.gray,marginTop:-8}}>Actualizado {ts.toLocaleTimeString("es-AR")}</div>}
 <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
   <span style={{fontSize:10,color:C.gray,letterSpacing:1,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,marginRight:2}}>Fecha:</span>
   {[["todas","Todas "+tempI],...circsDeTemp(tempI).map(c=>[c.id,c.num+" "+c.nombre]),["superbike","🏁 Superbike Latinoamericano"],...TEMPORADAS.filter(t=>t!==tempI).map(t=>["__t"+t,"📁 Ver "+t])].map(([id,lbl])=>(<button key={id} onClick={()=>{if(String(id).indexOf("__t")===0){setTempI(Number(String(id).slice(3)));setFFecha("todas");}else setFFecha(id);}} style={{padding:"6px 12px",borderRadius:20,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,letterSpacing:1,border:`1px solid ${fFecha===id?CAV:C.border2}`,background:fFecha===id?CAV+"22":"transparent",color:fFecha===id?C.text:C.gray,whiteSpace:"nowrap"}}>{lbl}{id===eventoActivo?" ●":""}</button>))}
 </div>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:12}}>
   <StatBox label={fFecha==="todas"?"Preinscritos (total)":"Preinscritos en esta fecha"} value={filas.length} color={CAV}/>
   <StatBox label="Categorías" value={catOrden.length} color={C.green}/>
   <StatBox label="Entrenan jueves" value={juevesSi} color={C.yellow}/>
   <StatBox label="Fechas con pilotos" value={porFecha.length} color={C.text}/>
 </div>
 {estado==="error"&&(<Card><div style={{padding:20,textAlign:"center",color:C.gray,fontSize:13}}>No se pudo leer las inscripciones todavía.<div style={{marginTop:10}}><Btn small outline onClick={cargar}>Reintentar</Btn></div></div></Card>)}
 {estado==="cargando"&&filas.length===0&&(<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando inscripciones...</div></Card>)}
 {estado==="vacio"&&(<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Todavía no hay preinscripciones.</div></Card>)}
 {(filas.length>0||(inscVentas||[]).some(v=>v.insc_manual&&((fFecha==="todas"&&tempDeId(v.circ_id)===tempI)||v.circ_id===fFecha)))&&(()=>{const tc=tcApp||1400;const arsOf=v=>(v.moneda==="USD"?(v.total_monto||0)*tc:(v.total_monto||0));const pag=[...new Map(fil.map(p=>ventaDe(p)).filter(Boolean).map(v=>[v.id,v])).values()];const _enF=(inscVentas||[]).filter(v=>(fFecha==="todas"&&tempDeId(v.circ_id)===tempI)||v.circ_id===fFecha);const _matched=new Set();fil.forEach(p=>{const vv=ventaDe(p);if(vv)_matched.add(vv.id);});const manuales=_enF.filter(v=>v.insc_manual&&!_matched.has(v.id));const totalARS=pag.reduce((s,v)=>s+arsOf(v),0)+manuales.reduce((s,v)=>s+arsOf(v),0);const pendientes=fil.length-pag.length;const porCatP={};const _vistos=new Set();fil.forEach(p=>{const v=ventaDe(p);if(v&&!_vistos.has(v.id)){_vistos.add(v.id);const c=p.categoria||"—";if(!porCatP[c])porCatP[c]={n:0,ars:0};porCatP[c].n++;porCatP[c].ars+=arsOf(v);}});manuales.forEach(v=>{const c=v.categoria||"—";if(!porCatP[c])porCatP[c]={n:0,ars:0};porCatP[c].n++;porCatP[c].ars+=arsOf(v);});const cats=Object.entries(porCatP).sort((a,b)=>b[1].ars-a[1].ars);const pagTot=pag.length+manuales.length;const totPil=fil.length+manuales.length;return(
  <Card style={{borderColor:C.green+"55"}}>
    <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:C.green,borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>💵 Inscripciones Pagadas {fFecha!=="todas"?"· "+(CIRCUITOS_BASE.find(c=>c.id===fFecha)?.nombre||""):"· Todas"}</span></div>
    <div style={{padding:14,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:10}}>
      <StatBox label="Pagados" value={pagTot} color={C.green}/>
      <StatBox label="Pendientes de pago" value={pendientes} color={pendientes>0?C.orange:C.gray}/>
      <StatBox label="Recaudado (ARS)" value={"$ "+Math.round(totalARS).toLocaleString("es-AR")} color={C.green}/>
      <StatBox label="Total pilotos" value={totPil} color={CAV}/>
    </div>
{(pag.length>0||manuales.length>0)&&(<div style={{padding:"0 14px 14px"}}><DesglosePagos ventas={[...pag,...manuales]} tc={tc} titulo="💰 Inscripciones — cómo ingresó la plata"/></div>)}
   {cats.length>0&&(<div style={{padding:"0 14px 14px",display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:8}}>
      {cats.map(([c,o])=>(<div key={c} style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"8px 11px"}}><div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:12}}>{c}</div><div style={{fontSize:10,color:C.gray}}>{o.n} pagado(s)</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:14}}>{"$ "+Math.round(o.ars).toLocaleString("es-AR")}</span></div>))}
    </div>)}
    {manuales.length>0&&(<div style={{padding:"0 14px 12px"}}><div style={{fontSize:11,color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>Incluye {manuales.length} cargado(s) manualmente — los ves en la <b style={{color:C.text}}>LISTA</b> (en naranja).</div></div>)}
  </Card>
 );})()}
 {/* 12-nov-2026 (pedido de Antonio): CAJA TOTAL de la fecha = inscripciones + Track + seguro, por forma de pago (lo que la cajera tiene que tener). */}
 {(()=>{const enF0=v=>(fFecha==="todas"&&tempDeId(v.circ_id)===tempI)||v.circ_id===fFecha;const _todas=[...(inscVentas||[]),...(trackVentas||[]),...(seguroVentas||[])].filter(enF0);const _hoyD=diaDe({fecha:HOY});const _dias=[...new Set(_todas.map(diaDe).filter(Boolean))].sort().reverse();if(_hoyD&&!_dias.includes(_hoyD))_dias.unshift(_hoyD);const _dSel=cajaDia||_hoyD;const enF=v=>enF0(v)&&(_dSel==="todo"||diaDe(v)===_dSel);const grupos=[["Inscripción",(inscVentas||[]).filter(enF)],["Track",(trackVentas||[]).filter(enF)],["Seguro",(seguroVentas||[]).filter(enF)]];if(_todas.length===0)return null;
   const _fmtD=d=>{if(d==="todo")return "Toda la fecha";const p=d.split("-");return (d===_hoyD?"Hoy ":"")+p[2]+"/"+p[1];};
   const filasM=[["efectivo_ars","💵 Efectivo $","ARS"],["transferencia","🏦 Transferencia","ARS"],["efectivo_usd","💵 Efectivo US$","USD"],["mercadopago","📱 MercadoPago","ARS"]];
   const sum={};const sumar=(g,met,mon,m)=>{const k=met+"|"+mon;sum[k]=sum[k]||{};sum[k][g]=(sum[k][g]||0)+m;};
   grupos.forEach(([g,arr])=>arr.forEach(v=>getPagos(v).forEach(p=>{const met=p.metodo||"otro";if(met==="pendiente"||met==="bonificado")return;const mon=p.moneda||"ARS";const conocido=filasM.some(f=>f[0]===met&&f[2]===mon);sumar(g,conocido?met:"otro",conocido?mon:mon,Number(p.monto)||0);})));
   const filas=[...filasM,["otro","💰 Otro","ARS"],["otro","💰 Otro","USD"]].filter(([met,lbl,mon],i,a)=>sum[met+"|"+mon]&&a.findIndex(x=>x[0]===met&&x[2]===mon)===i);
   const cel={padding:"7px 6px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:700,whiteSpace:"nowrap"};
   const f=(n,mon)=>n?fmtMon2(n,mon):"—";
   const tARS=filas.filter(x=>x[2]==="ARS").reduce((s,[met,,mon])=>s+["Inscripción","Track","Seguro"].reduce((a,g)=>a+((sum[met+"|"+mon]||{})[g]||0),0),0);
   const tUSD=filas.filter(x=>x[2]==="USD").reduce((s,[met,,mon])=>s+["Inscripción","Track","Seguro"].reduce((a,g)=>a+((sum[met+"|"+mon]||{})[g]||0),0),0);
   return(<Card style={{borderColor:C.green}}>
     <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:C.green,borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:800,letterSpacing:2,textTransform:"uppercase"}}>💰 Caja total de la fecha</span><span style={{fontSize:11,color:C.gray}}>inscripción + Track + seguro</span></div>
     <div style={{padding:"8px 12px 0",display:"flex",gap:6,flexWrap:"wrap"}}>{[..._dias,"todo"].map(d=>(<button key={d} onClick={()=>setCajaDia(d)} style={{padding:"6px 10px",borderRadius:7,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,border:`1px solid ${_dSel===d?C.green:C.border2}`,background:_dSel===d?C.green+"22":"transparent",color:_dSel===d?C.green:C.gray}}>{_fmtD(d)}</button>))}</div>
     <div style={{padding:"8px 10px",overflowX:"auto"}}>
       <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
         <thead><tr style={{color:C.gray,fontSize:10,textTransform:"uppercase",letterSpacing:1}}><th style={{textAlign:"left",padding:"6px"}}>Forma de pago</th>{grupos.map(([g,arr])=>(<th key={g} style={{textAlign:"right",padding:"6px"}}>{g} <span style={{color:C.gray2||C.gray}}>({arr.length})</span></th>))}<th style={{textAlign:"right",padding:"6px",color:C.green}}>Total</th></tr></thead>
         <tbody>{filas.map(([met,lbl,mon])=>{const r=sum[met+"|"+mon]||{};const t=(r["Inscripción"]||0)+(r["Track"]||0)+(r["Seguro"]||0);return(<tr key={met+mon} style={{borderTop:`1px solid ${C.border}`}}><td style={{padding:"7px 6px",fontWeight:700}}>{lbl}</td>{["Inscripción","Track","Seguro"].map(g=>(<td key={g} style={{...cel,color:mon==="USD"?C.green:C.text}}>{f(r[g],mon)}</td>))}<td style={{...cel,fontSize:16,fontWeight:900,color:C.green}}>{f(t,mon)}</td></tr>);})}</tbody>
       </table>
     </div>
     <div style={{padding:"10px 16px",borderTop:`2px solid ${C.green}`,display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8}}>
       <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,letterSpacing:1}}>TOTAL CAJA</span>
       <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20,color:C.green}}>{fmtMon2(tARS,"ARS")}{tUSD>0?" + "+fmtMon2(tUSD,"USD"):""}</span>
     </div>
     <div style={{padding:"0 16px 12px",fontSize:10,color:C.gray}}>Por día: cada día parte de cero (los cobros de días anteriores se ven tocando su fecha o «Toda la fecha»). Incluye el seguro (por cuenta de CAMOD, no es ingreso de GP3). No incluye pendientes ni Track bonificados. Neumáticos y merch van en su propia caja.</div>
   </Card>);
 })()}
 {/* 11-nov-2026 (pedido de Patricia): Track Day y Seguros de la fecha, cada uno aparte, para cuadrar la caja. */}
 {(()=>{const tc=tcApp||1400;const enF=v=>(fFecha==="todas"&&tempDeId(v.circ_id)===tempI)||v.circ_id===fFecha;const tr=Object.values(PAGT).filter(enF);const sg=Object.values(PAGS).filter(enF);if(tr.length===0&&sg.length===0)return null;
   const trBon=tr.filter(v=>v.metodo==="bonificado");const trPag=tr.filter(v=>v.metodo!=="bonificado");const sg4=sg.filter(v=>(""+(((v.items||[])[0]||{}).prod_id||""))==="seguro_4d");
   return(<Card style={{borderColor:"#2b8fd055"}}>
     <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:"#2b8fd0",borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:800,letterSpacing:2,textTransform:"uppercase"}}>🏁 Track Day y 🛡 Seguros</span></div>
     <div style={{padding:14,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:10}}>
       <StatBox label="Track pagados" value={trPag.length} color={C.orange}/>
       <StatBox label="Track bonificados" value={trBon.length} color={CAV}/>
       <StatBox label="Seguros 4 días" value={sg4.length} color="#2b8fd0"/>
       <StatBox label="Seguros 3 días" value={sg.length-sg4.length} color="#2b8fd0"/>
     </div>
     {trPag.length>0&&(<div style={{padding:"0 14px 14px"}}><DesglosePagos ventas={trPag} tc={tc} titulo="🏁 Track Day — cómo ingresó la plata"/></div>)}
     {sg.length>0&&(<div style={{padding:"0 14px 14px"}}><DesglosePagos ventas={sg} tc={tc} sinFactura titulo="🛡 Seguros — cómo ingresó (por cuenta de CAMOD, no es ingreso de GP3)"/></div>)}
     {(sg.length>0||trBon.length>0)&&(<div style={{padding:"0 14px 14px",display:"flex",flexDirection:"column",gap:6}}>
       {[...sg.map(v=>({v,t:"seg"})),...trBon.map(v=>({v,t:"bon"}))].map(({v,t})=>(<div key={v.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"7px 11px",fontSize:12}}>
         <span style={{minWidth:0}}><b>{v.piloto||"—"}</b> <span style={{color:C.gray}}>{t==="seg"?("· Seguro "+((""+(((v.items||[])[0]||{}).prod_id||""))==="seguro_4d"?"4 días":"3 días")+" "+metCorto(v)):("· Track bonificado"+(((""+(v.empresa||"")).indexOf("Bonificado: ")===0)?" — "+(""+v.empresa).slice(12):""))}</span></span>
         <b style={{fontFamily:"'Barlow Condensed',sans-serif",color:t==="seg"?"#2b8fd0":CAV,whiteSpace:"nowrap"}}>{t==="seg"?fmtMon2(v.total_monto,v.moneda):"$ 0"}</b>
       </div>))}
     </div>)}
   </Card>);
 })()}
 {(()=>{
   const insc=inscVentas||[];const tc=tcApp||1400;
   const enFecha=fFecha==="todas"?insc.filter(v=>tempDeId(v.circ_id)===tempI):insc.filter(v=>v.circ_id===fFecha);
   const matchedIds=new Set();filas.forEach(p=>{const vv=ventaDe(p);if(vv)matchedIds.add(vv.id);});
   const orfanos=enFecha.filter(v=>!matchedIds.has(v.id)&&!v.insc_manual);
   if(orfanos.length===0)return null;
   const totOrf=orfanos.reduce((s,v)=>s+(v.moneda==="USD"?(v.total_monto||0)*tc:(v.total_monto||0)),0);
   return(<Card style={{borderColor:C.orange}}>
     <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><div style={{width:3,height:16,background:C.orange,borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:2,textTransform:"uppercase",color:C.orange}}>⚠️ Cobros sin preinscripción ({orfanos.length})</span><span style={{marginLeft:"auto",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.orange,fontSize:16}}>{"$ "+Math.round(totOrf).toLocaleString("es-AR")}</span></div>
     <div style={{padding:"10px 16px",fontSize:12,color:C.gray,lineHeight:1.5}}>Estos cobros quedaron <b>sueltos</b> (de pruebas, o de un piloto que editaste o borraste). <b style={{color:C.text}}>Administración los suma pero aquí no aparecen</b> — por eso no cuadran los totales. Bórralos para reconciliar.</div>
     <div style={{padding:"0 16px 14px",display:"flex",flexDirection:"column",gap:8}}>
       {orfanos.map(v=>(<div key={v.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,background:C.dark4,border:`1px solid ${C.orange}44`,borderRadius:8,padding:"9px 12px"}}>
         <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13}}>{v.piloto||"—"}</div><div style={{fontSize:11,color:C.gray}}>{v.categoria||"—"} · {(CIRCUITOS_BASE.find(c=>c.id===v.circ_id)?.nombre)||v.circ_id||"—"}</div></div>
         <div style={{display:"flex",alignItems:"center",gap:8,whiteSpace:"nowrap"}}>
           <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:14}}>{fmtMon2(v.total_monto,v.moneda)}</span>
           <button onClick={()=>{const pin=prompt("PIN admin para borrar este cobro:");if(pin!==ADMIN_PIN){if(pin!=null)alert("PIN incorrecto");return;}if(!window.confirm("¿Borrar el cobro de "+(v.piloto||"—")+"?"))return;onBorrarVenta&&onBorrarVenta(v.id);}} style={{background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,padding:"4px 9px",cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>🗑 Borrar</button>
         </div>
       </div>))}
     </div>
   </Card>);
 })()}
 {filas.length>0&&(
  <Card style={{borderColor:CAV+"55"}}>
    <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:CAV,borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>Inscritos por Categoría</span></div>
    <div style={{padding:14,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:10}}>
      {catOrden.length===0?<div style={{color:C.gray,fontSize:13}}>—</div>:catOrden.map(([k,n])=>(
        <div key={k} style={{background:C.dark4,border:`1px solid ${CAV}33`,borderTop:`2px solid ${CAV}`,borderRadius:10,padding:"12px 14px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <span style={{fontWeight:700,fontSize:13}}>{k}</span>
          <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:CAV,fontSize:26,lineHeight:1}}>{n}</span>
        </div>
      ))}
    </div>
  </Card>
 )}
 {filas.length>0&&porFecha.length>0&&(
  <Card><CardHeader>Pilotos por Fecha</CardHeader><div style={{padding:12}}>
    {porFecha.map(({c,n})=>(<div key={c.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"9px 0",borderBottom:`1px solid ${C.border}`}}><span style={{fontWeight:700}}>{c.num} {c.nombre}</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,fontSize:18}}>{n}</span></div>))}
  </div></Card>
 )}
 {editId&&(
  <Card style={{borderColor:CAV}}>
    <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}><div style={{width:3,height:16,background:CAV,borderRadius:2}}/><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>Editar piloto</span></div>
    <div style={{padding:16,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}>
      <div><label style={lblIn}>Nombre</label><Input value={ed.nombre||""} onChange={e=>setEd({...ed,nombre:e.target.value})}/></div>
      <div><label style={lblIn}>Apellido</label><Input value={ed.apellido||""} onChange={e=>setEd({...ed,apellido:e.target.value})}/></div>
      <div><label style={lblIn}>DNI</label><Input value={ed.dni||""} onChange={e=>setEd({...ed,dni:e.target.value})}/></div>
      <div><label style={lblIn}>Nacimiento</label><Input value={ed.nacimiento||""} onChange={e=>setEd({...ed,nacimiento:e.target.value})}/></div>
      <div><label style={lblIn}>Provincia</label><Input value={ed.provincia||""} onChange={e=>setEd({...ed,provincia:e.target.value})}/></div>
      <div><label style={lblIn}>Localidad</label><Input value={ed.localidad||""} onChange={e=>setEd({...ed,localidad:e.target.value})}/></div>
      <div><label style={lblIn}>Domicilio</label><Input value={ed.domicilio||""} onChange={e=>setEd({...ed,domicilio:e.target.value})}/></div>
      <div><label style={lblIn}>Teléfono</label><Input value={ed.telefono||""} onChange={e=>setEd({...ed,telefono:e.target.value})}/></div>
      <div><label style={lblIn}>Tel. acompañante</label><Input value={ed.telefono_acomp||""} onChange={e=>setEd({...ed,telefono_acomp:e.target.value})}/></div>
      <div><label style={lblIn}>Email</label><Input value={ed.email||""} onChange={e=>setEd({...ed,email:e.target.value})}/></div>
      <div><label style={lblIn}>Categoría</label><select style={selSt} value={ed.categoria||""} onChange={e=>setEd({...ed,categoria:e.target.value})}><option value="">—</option>{CATS.map(c=>(<option key={c}>{c}</option>))}</select></div>
      <div><label style={lblIn}>N° moto</label><Input value={ed.numero||""} onChange={e=>setEd({...ed,numero:e.target.value})}/></div>
      <div><label style={lblIn}>Marca</label><Input value={ed.marca||""} onChange={e=>setEd({...ed,marca:e.target.value})}/></div>
      <div><label style={lblIn}>Modelo</label><Input value={ed.modelo||""} onChange={e=>setEd({...ed,modelo:e.target.value})}/></div>
      <div><label style={lblIn}>Equipo</label><Input value={ed.equipo||""} onChange={e=>setEd({...ed,equipo:e.target.value})}/></div>
      <div><label style={lblIn}>Jefe de equipo</label><Input value={ed.jefe_equipo||""} onChange={e=>setEd({...ed,jefe_equipo:e.target.value})}/></div>
      <div><label style={lblIn}>Pilotos del equipo</label><Input value={ed.pilotos_equipo||""} onChange={e=>setEd({...ed,pilotos_equipo:e.target.value})}/></div>
      <div><label style={lblIn}>Espacio de carpa</label><Input value={ed.carpa||""} onChange={e=>setEd({...ed,carpa:e.target.value})}/></div>
      <div><label style={lblIn}>Fecha</label><select style={selSt} value={ed.circ_id||""} onChange={e=>setCircEd(e.target.value)}><option value="">—</option>{String(ed.circ_id||"").indexOf("t20")===0&&<option value={ed.circ_id}>Temporada {tempDeId(ed.circ_id)} (preinscripción de temporada)</option>}{CIRCUITOS_BASE.map(c=>(<option key={c.id} value={c.id}>{c.num} {c.nombre}</option>))}</select></div>
      <div><label style={lblIn}>Entrena jueves</label>
        <div style={{display:"flex",gap:6}}>
          {["Sí","No"].map(v=>(<button key={v} onClick={()=>setEd({...ed,jueves:v})} style={{flex:1,padding:"9px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:13,border:`1px solid ${ed.jueves===v?CAV:C.border2}`,background:ed.jueves===v?CAV+"22":"transparent",color:ed.jueves===v?C.text:C.gray}}>{v}</button>))}
        </div>
      </div>
    </div>
    <div style={{padding:"0 16px 16px",display:"flex",gap:10}}>
      <Btn small color={C.green} onClick={guardarEdit}>✓ Guardar</Btn>
      <Btn small outline onClick={()=>setEditId(null)}>Cancelar</Btn>
    </div>
  </Card>
 )}
 {(filas.length>0||manualesPil.length>0)&&(
  <Card>
    <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <div style={{width:3,height:16,background:CAV,borderRadius:2}}/>
      <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>Lista — {fil.length+manualesPilF.length}</span>
      <Input placeholder="Buscar..." value={q} onChange={e=>setQ(e.target.value)} style={{maxWidth:240,marginLeft:"auto"}}/>
    </div>
    <div style={{padding:12,overflowX:"auto"}}>
      <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:900}}>
        <thead><tr>{["N°","Piloto","Categoría","Moto","Fecha","Jue","Tel","Pago","Acciones"].map(h=>(<th key={h} style={{padding:"8px",textAlign:"left",fontSize:9,color:C.gray,letterSpacing:1,textTransform:"uppercase",borderBottom:`2px solid ${CAV}`,whiteSpace:"nowrap"}}>{h}</th>))}</tr></thead>
        <tbody>{fil.map((p,i)=>(<tr key={(p.id||i)+"|"+(p.circ_id||"")} style={{borderBottom:`1px solid ${C.border}`,background:editId===p.id?CAV+"11":"transparent"}}>
          <td style={{padding:"9px 8px",fontFamily:"'Barlow Condensed',sans-serif",color:CAV,fontWeight:900}}>#{p.numero||"—"}</td>
          <td style={{padding:"9px 8px",fontWeight:700}}>{(p.nombre+" "+p.apellido).trim()||"—"}<div style={{fontSize:10,color:C.gray}}>{p.dni}{p.localidad?" · "+p.localidad:""}</div></td>
          <td style={{padding:"9px 8px"}}><Badge small color={CAV}>{p.categoria}</Badge></td>
          <td style={lblColTd}>{((p.marca||"")+" "+(p.modelo||"")).trim()||"—"}</td>
          <td style={lblColTd}>{p.circuito||"—"}</td>
          <td style={{padding:"9px 8px",fontSize:11,color:p.jueves==="Sí"?C.green:C.gray}}>{p.jueves||"—"}</td>
          <td style={{padding:"9px 8px"}}>{p.telefono?<a href={"https://wa.me/"+p.telefono.replace(/[^\d]/g,"")} target="_blank" rel="noreferrer" style={{color:C.green,textDecoration:"none",fontWeight:700}}>💬</a>:"—"}</td>
          <td style={{padding:"9px 8px",whiteSpace:"nowrap"}}><div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
            {p._soloTemp&&(<span style={{fontSize:11,color:C.orange,fontWeight:700}}>Elige la fecha arriba para cobrar</span>)}{!p._soloTemp&&(()=>{const v=ventaDe(p);if(v)return(<span style={{display:"inline-flex",alignItems:"center",gap:6}}><span style={{display:"inline-flex",alignItems:"center",gap:4,color:C.green,fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",fontSize:12}}>✓ Pagado<span style={{color:C.gray,fontWeight:600}}>{fmtMon2(v.total_monto,v.moneda)}</span><span style={{color:C.gray2||C.gray,fontWeight:600,fontSize:11}}>{metCorto(v)}</span></span><button onClick={()=>abrirPagoEdit(p,v)} title="Editar forma de pago" style={{padding:"3px 7px",background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>✎ pago</button></span>);return(<button onClick={()=>abrirPago(p)} style={{padding:"5px 11px",background:C.green,border:"none",color:"#fff",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,letterSpacing:1}}>💵 Pagar</button>);})()}
            {/* Pedido de Antonio (23-oct-2026): botón de pago Track Day, para TODOS los pilotos preinscritos sin mirar p.jueves, independiente del pago de inscripción de arriba */}
            {!p._soloTemp&&(()=>{const vt=ventaDeTrack(p);if(vt)return(<span style={{display:"inline-flex",alignItems:"center",gap:4,color:C.green,fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",fontSize:11}}>✓ Track<span style={{color:C.gray,fontWeight:600}}>{vt.metodo==="bonificado"?"🎁 Bonificado":fmtMon2(vt.total_monto,vt.moneda)}</span><button onClick={()=>abrirPagoTrackEdit(p,vt)} title="Editar pago de Track Day" style={{padding:"2px 6px",background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700}}>✎</button></span>);return(<button onClick={()=>abrirPagoTrack(p)} style={{padding:"5px 9px",background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:800,letterSpacing:.5}}>🏁 Track Day</button>);})()}
            {/* 11-nov-2026 (pedido de Patricia): pago del Seguro, aparte de inscripción y Track Day */}
            {!p._soloTemp&&(()=>{const vs=ventaDeSeg(p);if(vs){const pl=(""+(((vs.items||[])[0]||{}).prod_id||""))==="seguro_4d"?"4d":"3d";return(<span style={{display:"inline-flex",alignItems:"center",gap:4,color:"#2b8fd0",fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",fontSize:11}}>✓ Seguro {pl==="4d"?"4 días":"3 días"}<span style={{color:C.gray,fontWeight:600}}>{fmtMon2(vs.total_monto,vs.moneda)}</span><button onClick={()=>abrirPagoSegEdit(p,vs)} title="Editar pago del seguro" style={{padding:"2px 6px",background:"transparent",border:"1px solid #2b8fd0",color:"#2b8fd0",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700}}>✎</button></span>);}return(<button onClick={()=>abrirPagoSeg(p)} style={{padding:"5px 9px",background:"transparent",border:"1px solid #2b8fd0",color:"#2b8fd0",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:800,letterSpacing:.5}}>🛡 Seguro</button>);})()}
            {/* 25-dic-2026 (pedido de Antonio): licencia CAMOD, casilla sin monto que vale toda la temporada; la técnica la exige */}
            {!p._soloTemp&&(()=>{const vl=ventaDeLic(p);const nomL=((p.nombre||"")+" "+(p.apellido||"")).trim()||"—";const tL=tempDeId(p.circ_id);if(vl)return(<span style={{display:"inline-flex",alignItems:"center",gap:4,color:"#6a4fc9",fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",fontSize:11}}>✓ Licencia {tL}<button onClick={()=>{const pin=prompt("PIN admin para quitar esta licencia:");if(pin!==ADMIN_PIN){if(pin!=null)alert("PIN incorrecto");return;}if(!window.confirm("¿Quitar la licencia "+tL+" de "+nomL+"?"))return;onBorrarVenta&&onBorrarVenta(vl.id);}} title="Quitar licencia (PIN admin)" style={{padding:"2px 6px",background:"transparent",border:"1px solid #6a4fc9",color:"#6a4fc9",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700}}>✕</button></span>);return(<button onClick={()=>{if(!window.confirm("¿Registrar la licencia CAMOD "+tL+" de "+nomL+"?\n\nConfírmalo solo si viste su licencia vigente. Vale para toda la temporada y no suma a la caja (sin monto)."))return;onRegistrarLicencia&&onRegistrarLicencia(p);}} style={{padding:"5px 9px",background:"transparent",border:"1px solid #6a4fc9",color:"#6a4fc9",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:800,letterSpacing:.5}}>🪪 Licencia</button>);})()}
          </div></td>
          <td style={{padding:"9px 8px",whiteSpace:"nowrap"}}>
            <button onClick={()=>fichaPDF(p)} title="Ficha PDF" style={{padding:"5px 9px",marginRight:5,background:"transparent",border:`1px solid ${CAV}`,color:CAV,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>🖨 Ficha</button>
            <button onClick={()=>abrirEdit(p)} title="Editar" style={{padding:"5px 9px",marginRight:5,background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>✏️</button>
            <button onClick={()=>borrar(p)} title="Borrar" style={{padding:"5px 9px",background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>🗑</button>
          </td>
        </tr>))}{manualesPilF.map((p)=>{const v=p._venta;return(<tr key={p.id} style={{borderBottom:`1px solid ${C.border}`,background:"rgba(239,108,0,.08)"}}>
          <td style={{padding:"9px 8px",fontFamily:"'Barlow Condensed',sans-serif",color:C.orange,fontWeight:900}}>#{p.numero||"—"}</td>
          <td style={{padding:"9px 8px",fontWeight:700}}>{p.nombre||"—"} <Badge small color={C.orange}>Manual</Badge><div style={{fontSize:10,color:C.gray}}>sin preinscripción</div></td>
          <td style={{padding:"9px 8px"}}><Badge small color={C.orange}>{p.categoria||"—"}</Badge></td>
          <td style={lblColTd}>—</td>
          <td style={lblColTd}>{p.circuito||"—"}</td>
          <td style={{padding:"9px 8px",fontSize:11,color:C.gray}}>—</td>
          <td style={{padding:"9px 8px",color:C.gray}}>—</td>
          <td style={{padding:"9px 8px",whiteSpace:"nowrap"}}><span style={{display:"inline-flex",alignItems:"center",gap:6}}><span style={{display:"inline-flex",alignItems:"center",gap:4,color:C.green,fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",fontSize:12}}>✓ Pagado<span style={{color:C.gray,fontWeight:600}}>{fmtMon2(v.total_monto,v.moneda)}</span><span style={{color:C.gray2||C.gray,fontWeight:600,fontSize:11}}>{metCorto(v)}</span></span><button onClick={()=>abrirPagoEdit({nombre:p.nombre,apellido:"",categoria:p.categoria,numero:p.numero,circ_id:p.circ_id,__manual:true,email:p.email||""},v)} title="Editar forma de pago" style={{padding:"3px 7px",background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>✎ pago</button></span></td>
          <td style={{padding:"9px 8px",whiteSpace:"nowrap"}}>
            <button onClick={()=>fichaPDF(p)} title="Ficha PDF" style={{padding:"5px 9px",marginRight:5,background:"transparent",border:`1px solid ${CAV}`,color:CAV,borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>🖨 Ficha</button>
            <button onClick={()=>{const pin=prompt("PIN admin para borrar este cobro:");if(pin!==ADMIN_PIN){if(pin!=null)alert("PIN incorrecto");return;}if(!window.confirm("¿Borrar el cobro de "+(p.nombre||"—")+"?"))return;onBorrarVenta&&onBorrarVenta(v.id);}} title="Borrar" style={{padding:"5px 9px",background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700}}>🗑</button>
          </td>
        </tr>);})}</tbody>
      </table>
    </div>
  </Card>
 )}
 {pagar&&(()=>{const efCat=manualMode?(manualPil.categoria||""):(pagar.categoria||"");const a=ARA[efCat]||{valor:0,moneda:"ARS"};const nom=manualMode?((manualPil.nombre||"").trim()||"Piloto manual"):(((pagar.nombre||"")+" "+(pagar.apellido||"")).trim()||"—");const metodos=[["efectivo_ars","Efectivo $"],["efectivo_usd","Efectivo USD"],["transferencia","Transferencia"],["mercadopago","MercadoPago"]];return(
   <div onClick={()=>setPagar(null)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,.55)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
     <div onClick={e=>e.stopPropagation()} style={{background:C.dark2,border:`1px solid ${C.border}`,borderRadius:14,width:"100%",maxWidth:420,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,.4)"}}>
       <div style={{padding:"14px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}>
         <div style={{width:3,height:18,background:C.green,borderRadius:2}}/>
         <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:800,letterSpacing:2,textTransform:"uppercase"}}>{pagoEdit?"✏️ Editar Pago":"💵 Cobrar Inscripción"}</span>
         <button onClick={()=>setPagar(null)} style={{marginLeft:"auto",background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:22,lineHeight:1}}>×</button>
       </div>
       <div style={{padding:16,display:"flex",flexDirection:"column",gap:12}}>
         {!pagoEdit&&(<div style={{display:"flex",alignItems:"center",gap:8,background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"8px 12px"}}>
           <span style={{fontSize:12,color:C.gray,fontWeight:600}}>Piloto:</span>
           <div style={{marginLeft:"auto",display:"flex",gap:6}}>
             <button onClick={()=>!pagar.__manual&&setManualMode(false)} disabled={pagar.__manual} style={{padding:"5px 10px",borderRadius:7,cursor:pagar.__manual?"not-allowed":"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${!manualMode?C.green:C.border2}`,background:!manualMode?"rgba(0,168,132,.12)":"transparent",color:!manualMode?C.green:C.gray,opacity:pagar.__manual?.45:1}}>Preinscrito</button>
             <button onClick={()=>setManualMode(true)} style={{padding:"5px 10px",borderRadius:7,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${manualMode?C.orange:C.border2}`,background:manualMode?"rgba(239,108,0,.12)":"transparent",color:manualMode?C.orange:C.gray}}>Sin preinscripción</button>
           </div>
         </div>)}
         {manualMode?(
           <div style={{background:C.dark4,border:`1px solid ${C.orange}44`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
             <div style={{fontSize:11,color:C.orange,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>PILOTO MANUAL (sin preinscripción)</div>
              <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",background:soloTrack?"rgba(239,108,0,.12)":"transparent",border:`1px solid ${soloTrack?C.orange:C.border2}`,borderRadius:8,padding:"8px 10px"}}><input type="checkbox" checked={soloTrack} onChange={e=>{const on=e.target.checked;setSoloTrack(on);if(on){setFTrack(f=>f==="no"?"si":f);setFTrackMet(m=>m==="igual"?"efectivo_ars":m);setFSegMet(m=>m==="igual"?"efectivo_ars":m);}}}/><span style={{fontSize:13,fontWeight:800,color:soloTrack?C.orange:C.text}}>🏁 Solo Track Day</span><span style={{fontSize:11,color:C.gray}}>(no corre la carrera: no se cobra inscripción)</span></label>
             <div style={{position:"relative"}}>
               <label style={lblIn}>Nombre y apellido</label>
               <Input value={pilQ} placeholder="Busca o escribe un nombre nuevo" onChange={e=>{setPilQ(e.target.value);setManualPil(m=>({...m,nombre:e.target.value}));setShowPilSug(true);}} onFocus={()=>setShowPilSug(true)} onBlur={()=>setTimeout(()=>setShowPilSug(false),180)}/>
               {showPilSug&&pilQ.trim()&&(<div style={{position:"absolute",top:"100%",left:0,right:0,zIndex:30,background:C.dark2,border:`1px solid ${C.border2}`,borderRadius:8,marginTop:2,maxHeight:200,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,.4)"}}>
                 {sugPilotos.map((s,i)=>(<div key={i} onMouseDown={()=>selSugPiloto(s)} style={{padding:"8px 11px",cursor:"pointer",borderBottom:`1px solid ${C.border}`,fontSize:13}}><b>{s.nombre}</b> <span style={{color:C.gray,fontSize:11}}>· #{s.num||"—"} · {s.cat||"—"}</span>{s._full&&<span style={{color:C.green,fontSize:10,fontWeight:700,marginLeft:6,fontFamily:"'Barlow Condensed',sans-serif"}}>✓ FICHA COMPLETA</span>}</div>))}
                 {!sugPilotos.some(s=>(s.nombre||"").trim().toLowerCase()===pilQ.trim().toLowerCase())&&(<div onMouseDown={()=>{setManualPil(m=>({...m,nombre:pilQ.trim()}));setShowPilSug(false);}} style={{padding:"9px 11px",cursor:"pointer",fontSize:13,color:C.orange,fontWeight:700}}>➕ Agregar "{pilQ.trim()}" como piloto nuevo</div>)}
               </div>)}
             </div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 84px",gap:8}}>
               <div><label style={lblIn}>Categoría</label><Select value={manualPil.categoria} onChange={e=>setManualCat(e.target.value)} style={{padding:"9px 10px",fontSize:13}}><option value="">Elige...</option>{CATS.map(c=>(<option key={c} value={c}>{c}</option>))}</Select></div>
               <div><label style={lblIn}>N°</label><Input value={manualPil.numero} placeholder="#" onChange={e=>setManualPil(m=>({...m,numero:e.target.value}))}/></div>
             </div>
             <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",marginTop:2}}><input type="checkbox" checked={datosCompletos} onChange={e=>setDatosCompletos(e.target.checked)}/><span style={{fontSize:12,color:C.text,fontWeight:700}}>➕ Cargar datos completos (lo registra como preinscripción)</span></label>
             {datosCompletos&&(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
               <div><label style={lblIn}>Apellido</label><Input value={pilFull.apellido} onChange={e=>setPF("apellido",e.target.value)}/></div>
               <div><label style={lblIn}>DNI</label><Input value={pilFull.dni} onChange={e=>setPF("dni",e.target.value)}/></div>
               <div><label style={lblIn}>Nacimiento</label><Input value={pilFull.nacimiento} placeholder="DD/MM/AAAA" onChange={e=>setPF("nacimiento",e.target.value)}/></div>
               <div><label style={lblIn}>Provincia</label><Input value={pilFull.provincia} onChange={e=>setPF("provincia",e.target.value)}/></div>
               <div><label style={lblIn}>Localidad</label><Input value={pilFull.localidad} onChange={e=>setPF("localidad",e.target.value)}/></div>
               <div><label style={lblIn}>Domicilio</label><Input value={pilFull.domicilio} onChange={e=>setPF("domicilio",e.target.value)}/></div>
               <div><label style={lblIn}>Tel / WhatsApp</label><Input value={pilFull.telefono} onChange={e=>setPF("telefono",e.target.value)}/></div>
               <div><label style={lblIn}>Tel. emergencia</label><Input value={pilFull.telefono_acomp} onChange={e=>setPF("telefono_acomp",e.target.value)}/></div>
               <div style={{gridColumn:"1 / -1"}}><label style={lblIn}>Email (con DNI + email, al pagar le llega su pase QR)</label><Input value={pilFull.email} onChange={e=>setPF("email",e.target.value)}/></div>
               <div><label style={lblIn}>Marca moto</label><Input value={pilFull.marca} onChange={e=>setPF("marca",e.target.value)}/></div>
               <div><label style={lblIn}>Modelo moto</label><Input value={pilFull.modelo} onChange={e=>setPF("modelo",e.target.value)}/></div>
               <div><label style={lblIn}>Equipo</label><Input value={pilFull.equipo} onChange={e=>setPF("equipo",e.target.value)}/></div>
               <div><label style={lblIn}>Sponsor</label><Input value={pilFull.sponsor} onChange={e=>setPF("sponsor",e.target.value)}/></div>
               <div><label style={lblIn}>Jefe de equipo</label><Input value={pilFull.jefe_equipo} onChange={e=>setPF("jefe_equipo",e.target.value)}/></div>
               <div><label style={lblIn}>Carpa</label><Input value={pilFull.carpa} onChange={e=>setPF("carpa",e.target.value)}/></div>
               {(()=>{const _evt=(pagar&&pagar.circ_id)||eventoActivo;const _c=CIRCUITOS_BASE.find(c=>c.id===_evt)||{};return _c.sinJueves?(
                 <div style={{gridColumn:"1 / -1"}}><label style={lblIn}>¿Entrena jueves?</label><div style={{padding:"9px 11px",borderRadius:8,border:`1px solid ${C.border2}`,background:C.dark2,color:C.gray,fontSize:12,fontWeight:600}}>🚫 Sin entrenamiento de jueves en {_c.nombre||"este evento"}</div></div>
               ):(
                 <div style={{gridColumn:"1 / -1"}}><label style={lblIn}>¿Entrena jueves?</label><div style={{display:"flex",gap:6}}><button onClick={()=>setPF("jueves","Sí")} style={{flex:1,padding:"8px",borderRadius:7,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${pilFull.jueves==="Sí"?C.green:C.border2}`,background:pilFull.jueves==="Sí"?"rgba(0,168,132,.12)":"transparent",color:pilFull.jueves==="Sí"?C.green:C.gray}}>Sí</button><button onClick={()=>setPF("jueves","No")} style={{flex:1,padding:"8px",borderRadius:7,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${pilFull.jueves==="No"?C.red:C.border2}`,background:pilFull.jueves==="No"?"rgba(204,17,51,.12)":"transparent",color:pilFull.jueves==="No"?C.red:C.gray}}>No</button></div></div>
               );})()}
             </div>)}
           </div>
         ):(
         <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px"}}>
          <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
           {(()=>{const _id=fotoIdDe(pagar);const _src=fotoSrc(pagar);return(
             <div style={{flexShrink:0,textAlign:"center"}}>
               <div style={{width:92,height:92,borderRadius:10,overflow:"hidden",background:C.dark2,border:`1px solid ${C.border2}`,position:"relative",display:"flex",alignItems:"center",justifyContent:"center"}}>
                 {_src?(<img key={_src} src={_src} alt="Foto del piloto" style={{width:"100%",height:"100%",objectFit:"cover",objectPosition:"center 28%"}} onError={e=>{e.currentTarget.style.display="none";const ph=e.currentTarget.parentNode.querySelector("[data-ph]");if(ph)ph.style.display="flex";}}/>):null}
                 <div data-ph style={{display:_src?"none":"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",width:"100%",height:"100%",color:C.gray2,gap:2}}>
                   <span style={{fontSize:26}}>👤</span><span style={{fontSize:10,fontWeight:700}}>Sin foto</span>
                 </div>
               </div>
               <div style={{display:"flex",gap:4,marginTop:6,justifyContent:"center"}}>
                 <button onClick={cambiarFotoClick} disabled={!_id||fotoEstado==="subiendo"} style={{padding:"4px 8px",borderRadius:6,cursor:_id?"pointer":"not-allowed",fontSize:10,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:800,letterSpacing:.5,border:`1px solid ${C.green}`,background:"rgba(0,168,132,.10)",color:C.green,opacity:_id?1:.5}}>{fotoEstado==="subiendo"?"…":"📷 Cambiar"}</button>
                 <button onClick={()=>borrarFoto(pagar)} disabled={!_id||fotoEstado==="subiendo"} title="Borrar foto" style={{padding:"4px 8px",borderRadius:6,cursor:_id?"pointer":"not-allowed",fontSize:10,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:800,border:`1px solid ${C.border2}`,background:"transparent",color:C.gray,opacity:_id?1:.5}}>🗑</button>
               </div>
               <input ref={fotoInputRef} type="file" accept="image/*" style={{display:"none"}} onChange={e=>subirFoto(e,pagar)}/>
               {!_id&&<div style={{fontSize:9,color:C.orange,marginTop:3,maxWidth:92,lineHeight:1.2}}>Falta DNI para la foto</div>}
             </div>
           );})()}
           <div style={{flex:1,minWidth:0}}>
           <div style={{fontSize:17,fontWeight:800}}>{nom}</div>
           <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6,alignItems:"center"}}>
             <Badge small color={CAV}>{pagar.categoria||"—"}</Badge>
             <span style={{fontSize:12,color:C.gray}}>#{pagar.numero||"—"}</span>
             <span style={{fontSize:12,color:C.gray}}>· {pagar.circuito||(CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre)||"—"}</span>
           </div>
           <div style={{fontSize:11,color:C.gray,marginTop:6}}>Verifica que la foto sea de este piloto. Puedes cambiarla o borrarla.</div>
           </div>
          </div>
           {(()=>{const campos=[["DNI",pagar.dni],["Nacimiento",pagar.nacimiento],["Provincia",pagar.provincia],["Localidad",pagar.localidad],["Domicilio",pagar.domicilio],["Tel / WhatsApp",pagar.telefono],["Tel. emergencia",pagar.telefono_acomp],["Email",pagar.email],["Moto",((pagar.marca||"")+" "+(pagar.modelo||"")).trim()],["Equipo",pagar.equipo],["Sponsor",pagar.sponsor],["Jefe de equipo",pagar.jefe_equipo],["Carpa",pagar.carpa],["Entrena jueves",pagar.jueves]].filter(c=>c[1]&&(""+c[1]).trim());return campos.length?(
             <div style={{marginTop:10,paddingTop:10,borderTop:`1px dashed ${C.border2}`,display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px 12px"}}>
               {campos.map(([k,v],i)=>(<div key={i} style={{minWidth:0}}><div style={{fontSize:9,color:C.gray2,textTransform:"uppercase",letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>{k}</div><div style={{fontSize:12,fontWeight:600,color:C.text,wordBreak:"break-word"}}>{v}</div></div>))}
             </div>):null;})()}
         </div>
         )}
         {!soloTrack&&(<>
         <div style={{background:"rgba(0,168,132,.06)",border:`1px solid ${C.green}44`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
             <span style={{fontSize:12,color:C.gray,fontWeight:700}}>{precioManualOn?"Precio manual":("Arancel "+(efCat||"la categoría"))}{cat2On?" · 1ª cat.":""}</span>
             {!precioManualOn&&<span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:20}}>{fmtMon2(precioBase||0,pTarget.moneda)}</span>}
           </div>
           {precioManualOn&&(<div style={{display:"grid",gridTemplateColumns:"1fr 86px",gap:8,alignItems:"center"}}>
             <NumInput value={precioBase} color={pTarget.moneda==="USD"?C.green:C.yellow} onChange={v=>{setPrecioBase(v);recalcUnica((Number(v)||0)+(cat2On?(Number(cat2Val)||0):0));}}/>
             <button onClick={togglePTargetMoneda} style={{padding:"10px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,border:`1px solid ${pTarget.moneda==="USD"?C.green:C.yellow}`,background:(pTarget.moneda==="USD"?C.green:C.yellow)+"22",color:pTarget.moneda==="USD"?C.green:C.yellow}}>{pTarget.moneda==="USD"?"USD":"$ ARS"}</button>
           </div>)}
           <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer"}}><input type="checkbox" checked={precioManualOn} onChange={togglePrecioManual}/><span style={{fontSize:12,color:C.text,fontWeight:600}}>Precio manual (ej. 2ª categoría más barata)</span></label>
         </div>
         {!precioManualOn&&(!a||!a.valor)&&<div style={{fontSize:11,color:C.orange,fontWeight:600}}>⚠️ Esta categoría no tiene arancel cargado. Defínelo en ⚙️ Gestión → Aranceles, o usa "Precio manual".</div>}
         <div style={{background:C.dark4,border:`1px solid ${cat2On?CAV:C.border}`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
           <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer"}}><input type="checkbox" checked={cat2On} onChange={e=>{setCat2On(e.target.checked);if(!e.target.checked){setCat2Cat("");setCat2Val(0);recalcUnica(Number(precioBase)||0);}}}/><span style={{fontSize:12,color:C.text,fontWeight:700}}>➕ Corre también en 2ª categoría</span></label>
           {cat2On&&<div><label style={lblIn}>Categoría adicional</label><Select value={cat2Cat} onChange={e=>setCat2Categoria(e.target.value)} style={{padding:"9px 10px",fontSize:13}}><option value="">Elige...</option>{CATS.map(c=>(<option key={c} value={c}>{c}</option>))}</Select></div>}
           {cat2On&&<div><label style={lblIn}>Valor 2ª categoría ({pTarget.moneda}) — fijo: 50% del arancel</label><div style={{background:C.dark4,border:`1px solid ${C.border2}`,borderRadius:8,padding:"9px 12px",fontSize:14,textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:pTarget.moneda==="USD"?C.green:C.yellow}}>{(cat2Val||0).toLocaleString("es-AR")}</div></div>}
         </div>
         {cat2On&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:"rgba(0,168,132,.08)",border:`1px solid ${C.green}55`,borderRadius:10,padding:"10px 14px"}}>
           <span style={{fontSize:12,color:C.gray,fontWeight:700}}>Total a cobrar (1ª + 2ª)</span>
           <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:20}}>{fmtMon2(pTarget.total||0,pTarget.moneda)}</span>
         </div>)}
         </>)}
         <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
           <div style={{fontSize:11,color:C.gray,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>🎟 PULSERAS</div>
           <div><label style={lblIn}>N° pulsera del piloto</label><Input value={pulseraPiloto} placeholder="Ej. 123" onChange={e=>setPulseraPiloto(e.target.value)}/></div>
           <div>
             <label style={lblIn}>Pulseras de acompañantes</label>
             <div style={{display:"flex",flexDirection:"column",gap:6}}>
               {pulserasAcomp.map((x,i)=>(<div key={i} style={{display:"grid",gridTemplateColumns:"1fr 26px",gap:6,alignItems:"center"}}><Input value={x} placeholder={"N° acompañante "+(i+1)} onChange={e=>setAcomp(i,e.target.value)}/><button onClick={()=>delAcomp(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button></div>))}
             </div>
             <button onClick={addAcomp} style={{marginTop:6,width:"100%",padding:"7px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px dashed ${C.border2}`,background:"transparent",color:C.gray}}>+ Agregar acompañante</button>
           </div>
         </div>
      {/* ===== Acompañantes con pase QR (acreditaciones) ===== */}
      <div style={{background:C.dark4,border:"1px solid "+C.border,borderRadius:10,padding:"12px 14px",marginTop:10}}>
        <div style={{fontSize:11,color:C.gray,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif",textTransform:"uppercase",marginBottom:4}}>Acompañantes — pase QR por email al pagar</div>
        {!acredKey(pagar) ? (
          <div style={{fontSize:11,color:C.gray}}>Disponible para pilotos preinscritos (con DNI y fecha).</div>
        ) : !acredCargado ? (
          <div style={{fontSize:11,color:acredMsg?"#cc1133":C.gray}}>{acredMsg||"Cargando acompañantes…"}</div>
        ) : (
          <div>
            <div style={{fontSize:10,color:C.gray,marginBottom:8}}>{acred27(pagar&&pagar.circ_id)?"Por piloto en esta fecha: hasta 2 mecánicos, 3 sponsors y 3 invitados, cada uno con su propio correo. Incluye los que el piloto cargó desde la app. El pase vale solo para esta fecha.":"Hasta 3 mecánicos, 5 sponsors y 5 invitados. Se cargan aquí o en la preinscripción del piloto."}</div>
            {acredList.map((a,i)=>(
              <div key={a.id} style={{border:"1px solid "+C.border2,borderRadius:8,padding:8,paddingRight:26,marginBottom:6,display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,position:"relative"}}>
                <select value={a.tipo||"invitado"} disabled={acredFijo(a)} title={acredFijo(a)?"Ya tiene pase o lo cargó el piloto desde la app: el tipo no se cambia":""} onChange={e=>acredSet(i,"tipo",e.target.value)} style={{padding:"6px",borderRadius:6,border:"1px solid "+C.border2}}>
                  <option value="invitado">Invitado</option>
                  <option value="mecanico">Mecánico</option>
                  <option value="sponsor">Sponsor propio</option>
                </select>
                <input type="date" value={a.nacimiento||""} onChange={e=>acredSet(i,"nacimiento",e.target.value)} style={{padding:"6px",borderRadius:6,border:"1px solid "+C.border2}}/>
                <input value={a.nombre||""} placeholder="Nombre" onChange={e=>acredSet(i,"nombre",e.target.value)} style={{padding:"6px",borderRadius:6,border:"1px solid "+C.border2}}/>
                <input value={a.apellido||""} placeholder="Apellido" onChange={e=>acredSet(i,"apellido",e.target.value)} style={{padding:"6px",borderRadius:6,border:"1px solid "+C.border2}}/>
                <input type="email" value={a.email||""} readOnly={acredFijo(a)} title={acredFijo(a)?"Ya tiene pase o lo cargó el piloto desde la app: el correo no se cambia":""} placeholder="Email (ahí llega su pase QR)" onChange={e=>acredSet(i,"email",e.target.value)} style={{gridColumn:"1 / span 2",padding:"6px",borderRadius:6,border:"1px solid "+(acred27(pagar&&pagar.circ_id)&&acredRepetido(acredList,i)?"#cc1133":C.border2)}}/>
                {acred27(pagar&&pagar.circ_id)&&acredRepetido(acredList,i)?<div style={{gridColumn:"1 / span 2",fontSize:10,color:"#cc1133"}}>Correo repetido o del piloto: cada acompañante necesita el suyo.</div>:null}
                {acred27(pagar&&pagar.circ_id)&&a.estado?<div style={{gridColumn:"1 / span 2",fontSize:10,fontWeight:700,color:a.estado==="anulado"?"#cc1133":a.estado==="enviado"?C.green:C.gray}}>{a.estado==="anulado"?"ANULADO (no cuenta en el cupo)":a.estado==="enviado"?"PASE ENVIADO":"PENDIENTE"}</div>:null}
                <button onClick={()=>acredDel(i)} style={{position:"absolute",top:0,right:0,background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:16,padding:"6px 8px"}}>×</button>
              </div>
            ))}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6}}>
              <button onClick={acredAdd} style={{padding:"7px",borderRadius:8,cursor:"pointer",fontSize:12,fontWeight:700,border:"1px dashed "+C.border2,background:"transparent",color:C.gray}}>+ Agregar</button>
              <button onClick={acredGuardar} style={{padding:"7px",borderRadius:8,cursor:"pointer",fontSize:12,fontWeight:700,border:"none",background:C.green,color:"#fff"}}>Guardar acompañantes</button>
            </div>
            {acredMsg ? <div style={{fontSize:11,color:acredMsg.indexOf("✓")===0?C.green:"#cc1133",marginTop:6}}>{acredMsg}</div> : null}
          </div>
        )}
      </div>
         <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
           <div style={{display:"flex",alignItems:"center",gap:8}}>
             <span style={{fontSize:11,color:C.gray,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>COMPROBANTE</span>
             <div style={{marginLeft:"auto",display:"flex",gap:6}}>
               <button onClick={()=>setPFactura("CF")} style={{padding:"5px 11px",borderRadius:7,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${pFactura==="CF"?C.green:C.border2}`,background:pFactura==="CF"?"rgba(0,168,132,.12)":"transparent",color:pFactura==="CF"?C.green:C.gray}}>Consumidor final</button>
               <button onClick={()=>setPFactura("FAC")} style={{padding:"5px 11px",borderRadius:7,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${pFactura==="FAC"?CAV:C.border2}`,background:pFactura==="FAC"?CAV+"22":"transparent",color:pFactura==="FAC"?C.text:C.gray}}>Factura</button>
             </div>
           </div>
           {pFactura==="FAC"&&(<div><label style={lblIn}>CUIT</label><Input value={pCuit} placeholder="30-XXXXXXXX-X" onChange={e=>setPCuit(e.target.value)}/></div>)}
         </div>
         <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
           <div style={{fontSize:11,color:C.gray,fontWeight:700,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>📝 COMENTARIO</div>
           <textarea value={comentario} onChange={e=>setComentario(e.target.value)} placeholder="Cualquier detalle de esta inscripción (opcional)…" rows={2} style={{background:C.dark2,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 11px",fontSize:13,fontFamily:"'Barlow',sans-serif",outline:"none",resize:"vertical",width:"100%",boxSizing:"border-box"}}/>
         </div>
         {!soloTrack&&(<>
         <div>
           <label style={lblIn}>Forma{pagos.length>1?"s":""} de pago de la inscripción {pagos.length>1?"— dividido":""}</label>
           <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:8}}>Si paga de varias formas (efectivo + transferencia, o USD + ARS), agrega más líneas. El botón de moneda convierte solo con tu dólar (TC {Math.round(tcApp||1400).toLocaleString("es-AR")}).</div>
           <div style={{display:"flex",flexDirection:"column",gap:6}}>
             {pagos.map((p,i)=>(<div key={i} style={{display:"grid",gridTemplateColumns:"1fr 58px 1fr 24px",gap:6,alignItems:"center"}}>
               <Select value={p.metodo} onChange={e=>{const m=e.target.value;if(pagos.length===1&&!precioManualOn){const nm=METODO_MONEDA[m];if(nm==="USD"&&pTarget.moneda!=="USD"){pasarCobroUSDFijo(m);return;}if(nm==="ARS"&&pTarget.moneda==="USD"){volverCobroARS(m);return;}}setPagos(prev=>prev.map((q,j)=>j===i?lineaConMetodo(prev,i,m,pTarget.total,pTarget.moneda,convM,true):q));}} style={{padding:"9px 8px",fontSize:12}}>
                 {metodos.map(([id,lbl])=>(<option key={id} value={id}>{lbl}</option>))}
               </Select>
               <button onClick={()=>togglePagoL(i,p)} style={{padding:"9px 2px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,border:`1px solid ${p.moneda==="USD"?C.green:C.yellow}`,background:(p.moneda==="USD"?C.green:C.yellow)+"22",color:p.moneda==="USD"?C.green:C.yellow}}>{p.moneda==="USD"?"USD":"ARS"}</button>
               <NumInput value={p.monto} color={p.moneda==="USD"?C.green:C.yellow} onChange={v=>setPagoL(i,{monto:v})}/>
               {pagos.length>1?<button onClick={()=>delPagoL(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button>:<span/>}
             </div>))}
           </div>
           <button onClick={addPagoL} style={{marginTop:8,width:"100%",padding:"8px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px dashed ${C.border2}`,background:"transparent",color:C.gray}}>+ Agregar forma de pago</button>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"9px 11px",marginTop:8,borderRadius:8,background:pOk?"rgba(0,168,132,.1)":pFalta>0?C.dark4:"rgba(239,108,0,.1)",border:`1px solid ${pOk?C.green:pFalta>0?C.border:C.orange}`}}>
             <span style={{fontSize:12,color:C.gray}}>Total: <b style={{color:C.text,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmtMon2(pTarget.total,pTarget.moneda)}</b></span>
             <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:14,color:pOk?C.green:pFalta>0?C.orange:C.red}}>{pTarget.total<=0?(pCub>0?"✓ Listo":"Ingresa monto"):pOk?"✓ Cubierto":pFalta>0?("Falta "+fmtMon2(Math.abs(pFalta),pTarget.moneda)):("Sobra "+fmtMon2(Math.abs(pFalta),pTarget.moneda))}</span>
           </div>
           {pagos.some(p=>p.moneda!==pTarget.moneda)&&<div style={{fontSize:10,color:C.gray,marginTop:5}}>Convertido a {pTarget.moneda} con TC {Math.round(tcApp||1400).toLocaleString("es-AR")} (configurable en Administración).</div>}
         </div>
         </>)}
          {/* ===== 12-nov-2026 (pedido de Antonio): Track Day y Seguro DENTRO de la ficha de pago ===== */}
          {(()=>{const _fi=fichaInfo();const tYa=_fi.tYa,sYa=_fi.sYa,tc=_fi.tc,sc=_fi.sc;
            const metOpts=[["efectivo_ars","Efectivo $"],["transferencia","Transferencia"],["efectivo_usd","Dólares"],["mercadopago","MercadoPago"]];
            const mb=(cur,set,col,tit)=>(<div><div style={{fontSize:10,color:C.gray,fontWeight:700,marginBottom:4}}>{tit}</div><div style={{display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:4}}>{metOpts.map(([id,lbl])=>(<button key={id} onClick={()=>set(id)} style={{padding:"8px 2px",borderRadius:7,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:800,border:`1px solid ${cur===id?col:C.border2}`,background:cur===id?col+"22":"transparent",color:cur===id?col:C.gray}}>{lbl}</button>))}</div></div>);
            const SEGC="#2b8fd0";
            const bt=(on,txt,fn,col)=>(<button onClick={fn} style={{flex:1,padding:"9px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,border:`1px solid ${on?col:C.border2}`,background:on?col+"22":"transparent",color:on?col:C.gray}}>{txt}</button>);
            const totTxt=_fi.txt;
            return(<>
            <div style={{background:"rgba(239,108,0,.06)",border:`1px solid ${C.orange}55`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
              <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                <span style={{fontSize:11,color:C.orange,fontWeight:800,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>🏁 TRACK DAY (JUEVES)</span>
                {!manualMode&&!pagar.__manual&&pagar.jueves==="Sí"&&<span style={{fontSize:10,color:C.green,fontWeight:700}}>· dijo en la preinscripción que lo hace</span>}
              </div>
              {tYa?(<div style={{fontSize:13,fontWeight:800,color:C.green}}>✓ Ya pagado — {tYa.metodo==="bonificado"?"🎁 Bonificado":fmtMon2(tYa.total_monto,tYa.moneda)}</div>):(<>
                <div style={{display:"flex",gap:6}}>
                  {!soloTrack&&bt(fTrack==="no","No hace Track",()=>elegirFTrack("no"),C.gray)}
                  {bt(fTrack==="si","Sí, paga",()=>elegirFTrack("si"),C.orange)}
                  {bt(fTrack==="bon","🎁 Bonificado",()=>elegirFTrack("bon"),CAV)}
                </div>
                {fTrack==="si"&&tc&&mb(fTrackMet,setFTrackMet,C.orange,"Forma de pago del Track")}
                {fTrack==="si"&&tc&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontSize:12,color:C.gray,fontWeight:700}}>Track Day</span>
                  <b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,color:tc.moneda==="USD"?C.green:C.yellow}}>{fmtMon2(tc.monto,tc.moneda)}</b>
                </div>)}
                {fTrack==="bon"&&(<input value={fTrackMot} onChange={e=>setFTrackMot(e.target.value)} placeholder="Motivo del bonificado (opcional)" style={selSt}/>)}
              </>)}
            </div>
            <div style={{background:"rgba(43,143,208,.07)",border:`1px solid ${SEGC}55`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
              <span style={{fontSize:11,color:SEGC,fontWeight:800,letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif"}}>🛡 SEGURO <span style={{color:C.gray,fontWeight:600}}>· por cuenta de CAMOD, no es ingreso de GP3</span></span>
              {sYa?(<div style={{fontSize:13,fontWeight:800,color:SEGC}}>✓ Ya pagado — {(""+(((sYa.items||[])[0]||{}).prod_id||""))==="seguro_4d"?"4 días":"3 días"} · {fmtMon2(sYa.total_monto,sYa.moneda)}</div>):(<>
                <div style={{display:"flex",gap:6}}>
                  {bt(fSeg==="no","Sin seguro",()=>setFSeg("no"),C.gray)}
                  {bt(fSeg==="4d","4 días (jue–dom)",()=>setFSeg("4d"),SEGC)}
                  {bt(fSeg==="3d","3 días (vie–dom)",()=>setFSeg("3d"),SEGC)}
                </div>
                {sc&&mb(fSegMet,setFSegMet,SEGC,"Forma de pago del seguro")}
                {sc&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontSize:12,color:C.gray,fontWeight:700}}>Seguro {fSeg==="4d"?"4 días":"3 días"}</span>
                  <b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,color:sc.moneda==="USD"?C.green:C.yellow}}>{fmtMon2(sc.monto,sc.moneda)}</b>
                </div>)}
                {sc&&<div style={{fontSize:10,color:C.gray}}>Efectivo, transferencia o dólares, con el precio que corresponde. MercadoPago usa el de transferencia.</div>}
              </>)}
            </div>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark3,border:`2px solid ${C.green}`,borderRadius:10,padding:"10px 14px"}}>
              <span style={{fontSize:12,color:C.gray,fontWeight:800}}>{pagoEdit?"TOTAL DEL PAGO":"TOTAL A COBRAR AL PILOTO"}{(tc||sc)&&!soloTrack?" (inscripción"+(tc?" + Track":"")+(sc?" + seguro":"")+")":soloTrack?" (Track"+(sc?" + seguro":"")+")":""}</span>
              <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:20}}>{totTxt}</span>
            </div>
            </>);})()}
         <Btn full color={C.green} onClick={confirmarPago} disabled={soloTrack?(fTrack==="no"):!pOk}>{soloTrack?("✓ Confirmar Solo Track Day — "+fichaInfo().txt):pagoEdit?(fichaInfo().extras?"✓ Guardar pago + cobrar Track/seguro":"✓ Guardar cambios del pago"):(fichaInfo().extras?"✓ Confirmar Pago — "+fichaInfo().txt:"✓ Confirmar Pago — "+fmtMon2(pTarget.total>0?pTarget.total:pCub,pTarget.moneda))}</Btn>
         <div style={{fontSize:10,color:C.gray,textAlign:"center"}}>Queda registrado y entra solo al consolidado de la fecha y al live.</div>
       </div>
     </div>
   </div>
 );})()}
{/* ===== Modal de pago de Track Day — independiente del modal de inscripción de arriba ===== */}
{/* 11-nov-2026 (pedido de Patricia): opción "Bonificado (sin costo)" para el piloto que no paga el Track. Queda con $0. */}
{pagarTrack&&(()=>{const nom=((pagarTrack.nombre||"")+" "+(pagarTrack.apellido||"")).trim()||"—";const metodos=[["efectivo_ars","Efectivo $"],["efectivo_usd","Efectivo USD"],["transferencia","Transferencia"],["mercadopago","MercadoPago"],["bonificado","🎁 Bonificado (sin costo)"]];const esBonif=trackMetodo==="bonificado";return(
  <div onClick={cerrarPagoTrack} style={{position:"fixed",inset:0,background:"rgba(0,0,0,.55)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
    <div onClick={e=>e.stopPropagation()} style={{background:C.dark2,border:`1px solid ${C.border}`,borderRadius:14,width:"100%",maxWidth:380,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,.4)"}}>
      <div style={{padding:"14px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}>
        <div style={{width:3,height:18,background:C.orange,borderRadius:2}}/>
        <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:800,letterSpacing:2,textTransform:"uppercase"}}>{pagoTrackEdit?"✏️ Editar Pago Track Day":"🏁 Cobrar Track Day"}</span>
        <button onClick={cerrarPagoTrack} style={{marginLeft:"auto",background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:22,lineHeight:1}}>×</button>
      </div>
      <div style={{padding:16,display:"flex",flexDirection:"column",gap:12}}>
        <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px"}}>
          <div style={{fontSize:17,fontWeight:800}}>{nom}</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6,alignItems:"center"}}>
            <Badge small color={CAV}>{pagarTrack.categoria||"—"}</Badge>
            <span style={{fontSize:12,color:C.gray}}>#{pagarTrack.numero||"—"}</span>
            <span style={{fontSize:12,color:C.gray}}>· {pagarTrack.circuito||(CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre)||"—"}</span>
          </div>
        </div>
        <div>
          <label style={lblIn}>Forma de pago</label>
          <Select value={trackMetodo} onChange={e=>elegirTrackMetodo(e.target.value)} style={{padding:"9px 10px",fontSize:13}}>
            {metodos.map(([id,lbl])=>(<option key={id} value={id}>{lbl}</option>))}
          </Select>
        </div>
        {!esBonif&&(<div style={{background:"rgba(239,108,0,.06)",border:`1px solid ${C.orange}44`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <span style={{fontSize:12,color:C.gray,fontWeight:700}}>Monto Track Day</span>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 86px",gap:8,alignItems:"center"}}>
            <NumInput value={trackMonto} color={trackMoneda==="USD"?C.green:C.yellow} onChange={v=>setTrackMonto(trackMoneda==="USD"?Math.round(Number(v)||0):v)}/>
            <button onClick={toggleTrackMoneda} style={{padding:"10px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:800,border:`1px solid ${trackMoneda==="USD"?C.green:C.yellow}`,background:(trackMoneda==="USD"?C.green:C.yellow)+"22",color:trackMoneda==="USD"?C.green:C.yellow}}>{trackMoneda==="USD"?"USD":"$ ARS"}</button>
          </div>
        </div>)}
        {esBonif&&(<div style={{background:"rgba(31,147,191,.07)",border:`1px solid ${CAV}55`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
          <div style={{fontSize:13,fontWeight:800,color:CAV}}>🎁 Track Day bonificado — $0</div>
          <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>El piloto hace el Track sin pagar. Queda anotado como piloto del Track Day, pero no suma plata a la caja.</div>
          <label style={lblIn}>Motivo (opcional)</label>
          <input value={trackMotivo} onChange={e=>setTrackMotivo(e.target.value)} placeholder="Ej: equipo GP3, invitado, sponsor" style={selSt}/>
        </div>)}
        <Btn full color={C.orange} onClick={confirmarPagoTrack}>{pagoTrackEdit?"✓ Guardar cambios del pago":esBonif?"✓ Confirmar Track Bonificado (sin costo)":"✓ Confirmar Pago Track Day — "+fmtMon2(trackMonto,trackMoneda)}</Btn>
        {pagoTrackEdit&&(<button onClick={()=>{const pin=prompt("PIN admin para borrar este Track Day:");if(pin!==ADMIN_PIN){if(pin!=null)alert("PIN incorrecto");return;}if(!window.confirm("¿Borrar el Track Day de "+nom+"?"))return;onBorrarVenta&&onBorrarVenta(pagoTrackEdit.id);cerrarPagoTrack();}} style={{padding:"8px",background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700}}>🗑 Borrar este Track Day</button>)}
        <div style={{fontSize:10,color:C.gray,textAlign:"center"}}>Queda registrado aparte, independiente del pago de inscripción.</div>
      </div>
    </div>
  </div>
);})()}
{/* ===== Modal de pago del Seguro (11-nov-2026, pedido de Patricia) — aparte de inscripción y Track Day.
     Lo cobra GP3 por cuenta de CAMOD: NO es ingreso de GP3 (regla de Antonio, 5-sep-2026). ===== */}
{pagarSeg&&(()=>{const nom=((pagarSeg.nombre||"")+" "+(pagarSeg.apellido||"")).trim()||"—";const metodos=[["efectivo_ars","Efectivo $"],["transferencia","Transferencia"],["efectivo_usd","Efectivo USD"],["mercadopago","MercadoPago"]];const SEGC="#2b8fd0";return(
  <div onClick={cerrarPagoSeg} style={{position:"fixed",inset:0,background:"rgba(0,0,0,.55)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
    <div onClick={e=>e.stopPropagation()} style={{background:C.dark2,border:`1px solid ${C.border}`,borderRadius:14,width:"100%",maxWidth:380,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,.4)"}}>
      <div style={{padding:"14px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8}}>
        <div style={{width:3,height:18,background:SEGC,borderRadius:2}}/>
        <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:800,letterSpacing:2,textTransform:"uppercase"}}>{segEdit?"✏️ Editar Pago Seguro":"🛡 Cobrar Seguro"}</span>
        <button onClick={cerrarPagoSeg} style={{marginLeft:"auto",background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:22,lineHeight:1}}>×</button>
      </div>
      <div style={{padding:16,display:"flex",flexDirection:"column",gap:12}}>
        <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px 14px"}}>
          <div style={{fontSize:17,fontWeight:800}}>{nom}</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6,alignItems:"center"}}>
            <Badge small color={CAV}>{pagarSeg.categoria||"—"}</Badge>
            <span style={{fontSize:12,color:C.gray}}>#{pagarSeg.numero||"—"}</span>
            <span style={{fontSize:12,color:C.gray}}>· {pagarSeg.circuito||(CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre)||"—"}</span>
          </div>
        </div>
        <div>
          <label style={lblIn}>Días del seguro</label>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
            {["4d","3d"].map(pl=>(<button key={pl} onClick={()=>cambiarSegPlan(pl)} style={{padding:"10px 6px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:800,border:`1px solid ${segPlan===pl?SEGC:C.border2}`,background:segPlan===pl?SEGC+"22":"transparent",color:segPlan===pl?SEGC:C.gray}}>{SEG_LBL[pl]}</button>))}
          </div>
        </div>
        <div>
          <label style={lblIn}>Forma de pago</label>
          <Select value={segMetodo} onChange={e=>cambiarSegMetodo(e.target.value)} style={{padding:"9px 10px",fontSize:13}}>
            {metodos.map(([id,lbl])=>(<option key={id} value={id}>{lbl}</option>))}
          </Select>
        </div>
        <div style={{background:"rgba(43,143,208,.07)",border:`1px solid ${SEGC}55`,borderRadius:10,padding:"12px 14px",display:"flex",flexDirection:"column",gap:8}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <span style={{fontSize:12,color:C.gray,fontWeight:700}}>Monto del seguro</span>
            <span style={{fontSize:12,fontWeight:800,color:segMoneda==="USD"?C.green:C.yellow}}>{segMoneda==="USD"?"USD":"$ ARS"}</span>
          </div>
          <NumInput value={segMonto} color={segMoneda==="USD"?C.green:C.yellow} onChange={v=>setSegMonto(Math.round(Number(v)||0))}/>
          <div style={{fontSize:10,color:C.gray,lineHeight:1.4}}>El precio cambia solo según los días y la forma de pago (efectivo, transferencia o dólares). MercadoPago usa el precio de transferencia.</div>
        </div>
        <Btn full color={SEGC} onClick={confirmarPagoSeg}>{segEdit?"✓ Guardar cambios del seguro":"✓ Confirmar Seguro "+(segPlan==="4d"?"4 días":"3 días")+" — "+fmtMon2(segMonto,segMoneda)}</Btn>
        {segEdit&&(<button onClick={()=>{const pin=prompt("PIN admin para borrar este seguro:");if(pin!==ADMIN_PIN){if(pin!=null)alert("PIN incorrecto");return;}if(!window.confirm("¿Borrar el seguro de "+nom+"?"))return;onBorrarVenta&&onBorrarVenta(segEdit.id);cerrarPagoSeg();}} style={{padding:"8px",background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700}}>🗑 Borrar este seguro</button>)}
        <div style={{fontSize:10,color:C.gray,textAlign:"center"}}>Se cobra por cuenta de CAMOD: queda aparte y no suma a los ingresos de GP3.</div>
      </div>
    </div>
  </div>
);})()}
</div>
);
}

function AdminPanel({ventas,cierres,costosNeu,eventoActivo,merchItems,inicio}){
const [adm,setAdmRaw]=useState(()=>{
 const s=lsGet("gp3_admin",null);
 if(!s)return ADMIN_DEFAULT;
 return {...ADMIN_DEFAULT,...s,estructura:s.estructura||ADMIN_DEFAULT.estructura,fechas:{...ADMIN_DEFAULT.fechas,...(s.fechas||{})}};
});
const [admEstado,setAdmEstado]=useState("idle");
const [admSavedAt,setAdmSavedAt]=useState(null);
// v2026.12.21-T: pestañas por temporada. La temporada en curso es la del evento activo. Una temporada anterior queda
// cerrada (solo consulta): se ve y se descarga, pero no se guarda ningún cambio hasta tocar «Reabrir».
const tempActiva=tempDeId(eventoActivo);
const [temp,setTemp]=useState(tempActiva);
const [abiertaAnt,setAbiertaAnt]=useState(false);
const [avisoLock,setAvisoLock]=useState(0);
useEffect(()=>{setTemp(tempActiva);setAbiertaAnt(false);setAvisoLock(0);},[tempActiva]);
const bloqueado=temp<tempActiva&&!abiertaAnt;
const setAdm=v=>{if(bloqueado){setAvisoLock(Date.now());return;}const withTs={...v,_ts:Date.now()};lsSet("gp3_admin",withTs);setAdmRaw(withTs);setAdmEstado("idle");};
// Sin candado: solo para terminar procesos que ya estaban en marcha (subida de comprobantes).
const setAdmLibre=v=>{const withTs={...v,_ts:Date.now()};lsSet("gp3_admin",withTs);setAdmRaw(withTs);setAdmEstado("idle");};
const guardarAhora=async()=>{
  setAdmEstado("guardando");
  const withTs={...adm,_ts:Date.now()};
  lsSet("gp3_admin",withTs);setAdmRaw(withTs);
  const r=await guardarConfigVerificado("admin_json",withTs);
  if(r.ok){setAdmEstado("ok");setAdmSavedAt(new Date());}else{setAdmEstado("error");}
};
const adjuntarComprobante=(s,i,it,ev)=>{if(bloqueado){setAvisoLock(Date.now());ev.target.value="";return;}const file=ev.target.files&&ev.target.files[0];if(!file)return;if(file.size>6*1024*1024){alert("El archivo es muy grande (máx 6 MB).");ev.target.value="";return;}const id="cmp_"+Date.now()+"_"+Math.floor(Math.random()*1000);const reader=new FileReader();reader.onload=()=>{const dataB64=String(reader.result).split(",")[1]||"";setCosto(s,i,{comprobante:{id,name:file.name,estado:"subiendo"}});syncSheets("upload_comprobante",{id,fecha:s,item_id:it.id||"",nombre:file.name,mime:file.type||"application/octet-stream",dataB64});};reader.readAsDataURL(file);ev.target.value="";};
useEffect(()=>{let pend=false;Object.values(adm.fechas||{}).forEach(r=>{(r.costos||[]).forEach(c=>{if(c&&c.comprobante&&c.comprobante.estado==="subiendo")pend=true;});});if(!pend)return;const t=setInterval(async()=>{try{const res=await fetch(withKey(SHEETS_URL+"?tipo=comprobantes&t="+Date.now()));const json=await res.json();if(!json||!json.comprobantes)return;const byId={};json.comprobantes.forEach(c=>{byId[c.id]=c.link;});let changed=false;const nf=JSON.parse(JSON.stringify(adm.fechas||{}));Object.keys(nf).forEach(k=>{(nf[k].costos||[]).forEach(c=>{if(c&&c.comprobante&&c.comprobante.estado==="subiendo"&&byId[c.comprobante.id]){c.comprobante={id:c.comprobante.id,name:c.comprobante.name,url:byId[c.comprobante.id],estado:"listo"};changed=true;}});});if(changed)setAdmLibre({...adm,fechas:nf});}catch(e){}},5000);return ()=>clearInterval(t);},[adm]);
useEffect(()=>{(async()=>{try{
 const res=await fetch(withKey(SHEETS_URL+"?t="+Date.now()));
 const json=await res.json();
 if(!json||!json.ok)return;
 let remote=null;
 if(json.config&&json.config.admin_json){try{remote=JSON.parse(json.config.admin_json);}catch(e){}}
 const localRaw=lsGet("gp3_admin",null);
 if(remote&&(!localRaw||((remote._ts||0)>(localRaw._ts||0)))){
   const merged={...ADMIN_DEFAULT,...remote,estructura:remote.estructura||ADMIN_DEFAULT.estructura,fechas:{...ADMIN_DEFAULT.fechas,...(remote.fechas||{})}};
   lsSet("gp3_admin",merged);setAdmRaw(merged);setAdmEstado("ok");setAdmSavedAt(new Date());
 }else if(localRaw){
   // Había una edición local más nueva que la del servidor (por ejemplo, quedó pendiente de una sesión
   // anterior): la reintenta y recién marca "guardado" si el servidor la confirma de verdad.
   const withTs={...localRaw,_ts:localRaw._ts||Date.now()};
   const r=await guardarConfigVerificado("admin_json",withTs);
   if(r.ok){setAdmEstado("ok");setAdmSavedAt(new Date());}else{setAdmEstado("error");}
 }
}catch(e){}})();},[]);
const [sub,setSub]=useState(inicio==="rapido"?"rapido":(eventoActivo||"f1"));
const elegirTemp=t=>{setTemp(t);setAbiertaAnt(false);setAvisoLock(0);if(t===tempActiva){setSub(eventoActivo||"consolidado");}else{const cs=circsDeTemp(t);setSub(cs.length?cs[cs.length-1].id:"consolidado");}};
useEffect(()=>{if(eventoActivo)setSub(s=>s==="rapido"?s:eventoActivo);},[eventoActivo]);
// Ronda 17: pilotos inscritos (preinscritos) para «⚡ Rápido», leídos igual que en el cierre del día; se refresca cada minuto mientras está abierta.
const [rapInsc,setRapInsc]=useState(null);
const [rapHora,setRapHora]=useState("");
useEffect(()=>{if(sub!=="rapido")return;let vivo=true;const cargar=async()=>{try{const r=await fetch(withKey(SHEETS_URL+"?tipo=inscripciones&t="+Date.now()));const j=await r.json();const arr=Array.isArray(j)?j:(j.inscripciones||j.data||[]);if(vivo){setRapInsc(Array.isArray(arr)?arr:[]);setRapHora(new Date().toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"}));}}catch(e){if(vivo)setRapInsc(x=>x||[]);}};cargar();const id=setInterval(()=>{if(!document.hidden)cargar();},60000);return()=>{vivo=false;clearInterval(id);};},[sub]);
const [cartolaPaste,setCartolaPaste]=useState("");
const tc=adm.tc||1400;
// TC POR FECHA: cada fecha puede tener su propio dólar (f.tc). Si no lo tiene, usa el general.
// Cambiar el dólar de San Juan NO toca los números de Concordia (pedido de Antonio, 8-ago-2026).
const tcDe=fId=>{const f=adm.fechas&&adm.fechas[fId];const t=f&&Number(f.tc);return(t&&t>0)?t:tc;};
const ivaPct=adm.iva||21;
const fmtA=n=>"$ "+Math.round(n||0).toLocaleString("es-AR");

const costoUnit=(pid,tcX)=>{const c=costosNeu&&costosNeu[pid];if(!c)return 0;const tcV=(tcX&&tcX>0)?tcX:tc;return c.moneda==="USD"?(c.valor||0)*tcV:(c.valor||0);};
const esFacturado=m=>{m=(""+(m||"")).toLowerCase();if(m.includes("transfer"))return true;if(m.includes("efectivo")||m.includes("dolar")||m==="usd"||m.includes("vip"))return false;if(m.includes("debito")||m.includes("credito")||m.includes("mercado")||m.includes("post")||m.includes("tarjeta"))return true;return false;};
const facturaSplit=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta!=="seguro"&&v.tipo_venta!=="licencia")]; // licencia: sin monto (25-dic-2026); seguro: por cuenta de CAMOD, no se factura (11-nov-2026)
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta!=="seguro"&&v.tipo_venta!=="licencia"));});
 const tcF=tcDe(circId);
 let fact=0,nofact=0;const detFact={},detNoFact={};
 arr.forEach(v=>{const pidioFactura=v.tipo_factura==="FAC";getPagos(v).forEach(p=>{if((p.metodo||"")==="pendiente")return;const ars=p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0);if(ars<=0)return;const tv=v.tipo_venta||"neumatico";if(pidioFactura||esFacturado(p.metodo)){fact+=ars;detFact[tv]=(detFact[tv]||0)+ars;}else{nofact+=ars;detNoFact[tv]=(detNoFact[tv]||0)+ars;}});});
 return{fact,nofact,detFact,detNoFact};
};
// Regla de IVA (pedido de Antonio, 8-ago-2026): el IVA se descuenta SOLO de lo cobrado por
// métodos facturables (transferencia, y débito/tarjeta cuando existan). Lo cobrado en efectivo
// ARS o USD no se factura → va completo, margen mayor. "pendiente" cuenta como no facturado
// hasta que se cobre de verdad (al cobrarse toma el método real y se reclasifica solo).
// OJO: si la venta pidió FACTURA (tipo_factura FAC), se factura COMPLETA aunque haya pagado
// en efectivo — también paga IVA (pedido de Antonio, 8-ago-2026, segunda vuelta).
const splitFact=(v,tcX)=>{const tcV=(tcX&&tcX>0)?tcX:tc;let fact=0,nofact=0;const pidioFactura=v.tipo_factura==="FAC";getPagos(v).forEach(p=>{const ars=p.moneda==="USD"?(p.monto||0)*tcV:(p.monto||0);if(ars<=0)return;if((p.metodo||"")==="pendiente")return;if(pidioFactura||esFacturado(p.metodo))fact+=ars;else nofact+=ars;});return{fact,nofact};};
const tireAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&(!v.tipo_venta||v.tipo_venta==="neumatico"))];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>!v.tipo_venta||v.tipo_venta==="neumatico"));});
 const tcF=tcDe(circId);
 let ventaBruta=0,costo=0,unidades=0,fact=0,nofact=0;
 // Pagos "pendiente": la goma ya salió del stock, pero la plata NO entró — no suma venta,
 // costo ni unidades aquí hasta que se cobre (al cobrar, la venta se reescribe con el método real).
 arr.forEach(v=>{const fx=v.moneda==="USD"?tcF:1;const _tot=Number(v.total_monto)||0;const _pend=getPagos(v).reduce((s,p)=>s+((p.metodo==="pendiente")?(Number(p.monto)||0):0),0);const _fac=_tot>0?Math.max(0,1-_pend/_tot):1;(v.items||[]).forEach(it=>{ventaBruta+=(it.total||0)*fx*_fac;costo+=(it.cantidad||0)*costoUnit(it.prod_id,tcF)*_fac;unidades+=(it.cantidad||0)*_fac;});const s=splitFact(v,tcF);fact+=s.fact;nofact+=s.nofact;});
 const div=1+ivaPct/100;
 const venta=Math.round(nofact+fact/div);
 const ivaFact=Math.round(fact-fact/div);
 return{venta,ventaBruta:Math.round(ventaBruta),costo:Math.round(costo),unidades:Math.round(unidades),fact,nofact,ivaFact};
};
const entradasAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta==="entrada")];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta==="entrada"));});
 const tcF=tcDe(circId);
 let bruto=0,unidades=0,fact=0,nofact=0;const porMetodo={};
 arr.forEach(v=>{const fx=v.moneda==="USD"?tcF:1;bruto+=(v.total_monto||0)*fx;unidades+=(v.total_unidades||0);const s=splitFact(v,tcF);fact+=s.fact;nofact+=s.nofact;getPagos(v).forEach(p=>{const m=p.metodo||"otro";porMetodo[m]=(porMetodo[m]||0)+(p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0));});});
 const div=1+ivaPct/100;
 return{bruto,neto:Math.round(nofact+fact/div),ivaFact:Math.round(fact-fact/div),fact,nofact,unidades,porMetodo,cantVentas:arr.length};
};
const inscripcionAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta==="inscripcion")];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta==="inscripcion"));});
 const tcF=tcDe(circId);
 let bruto=0,fact=0,nofact=0;const porMetodo={};
 arr.forEach(v=>{const fx=v.moneda==="USD"?tcF:1;bruto+=(v.total_monto||0)*fx;const s=splitFact(v,tcF);fact+=s.fact;nofact+=s.nofact;getPagos(v).forEach(p=>{const m=p.metodo||"otro";porMetodo[m]=(porMetodo[m]||0)+(p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0));});});
 const div=1+ivaPct/100;
 return{bruto,neto:Math.round(nofact+fact/div),ivaFact:Math.round(fact-fact/div),fact,nofact,cantVentas:arr.length,porMetodo};
};
// Track Day vendido en la app (por piloto, tipo_venta:"trackday"): ingreso automático de la
// fecha, mismo patrón que inscripcionAuto. NO reemplaza el campo manual "Track Day (neto, entra
// tal cual)" (f.track) — se suma aparte (pedido de Antonio).
const trackdayAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta==="trackday")];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta==="trackday"));});
 const tcF=tcDe(circId);
 let bruto=0,fact=0,nofact=0;const porMetodo={};
 arr.forEach(v=>{const fx=v.moneda==="USD"?tcF:1;bruto+=(v.total_monto||0)*fx;const s=splitFact(v,tcF);fact+=s.fact;nofact+=s.nofact;getPagos(v).forEach(p=>{const m=p.metodo||"otro";porMetodo[m]=(porMetodo[m]||0)+(p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0));});});
 const div=1+ivaPct/100;
 return{bruto,neto:Math.round(nofact+fact/div),ivaFact:Math.round(fact-fact/div),fact,nofact,cantVentas:arr.length,porMetodo};
};
// Merch vendido en la app: ingreso automático de la fecha. El costo sale de los artículos
// cargados en Gestión (costo unitario × unidades vendidas, al costo ACTUAL — igual criterio
// que "la última factura manda" de las gomas).
// Seguros cobrados por cuenta de CAMOD (11-nov-2026): se muestran aparte y NO suman a ingresos.
const seguroAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta==="seguro")];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta==="seguro"));});
 const tcF=tcDe(circId);let bruto=0;arr.forEach(v=>{getPagos(v).forEach(p=>{if((p.metodo||"")==="pendiente")return;bruto+=p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0);});});
 return{bruto:Math.round(bruto),cantVentas:arr.length,ventas:arr};
};
const merchAuto=circId=>{
 const arr=[...ventas.filter(v=>v.circ_id===circId&&v.tipo_venta==="merch")];
 cierres.forEach(c=>{if(c.circ_id===circId&&Array.isArray(c.ventas))arr.push(...c.ventas.filter(v=>v.tipo_venta==="merch"));});
 const tcF=tcDe(circId);
 let bruto=0,unidades=0,costoTot=0,fact=0,nofact=0;const porMetodo={};
 arr.forEach(v=>{const fx=v.moneda==="USD"?tcF:1;bruto+=(v.total_monto||0)*fx;unidades+=(v.total_unidades||0);const s=splitFact(v,tcF);fact+=s.fact;nofact+=s.nofact;(v.items||[]).forEach(it=>{const mid=(""+(it.prod_id||"")).replace("merch_","");const mi=(merchItems||[]).find(x=>x.id===mid);if(mi){const cfx=(mi.moneda==="USD")?tcF:1;costoTot+=(mi.costo||0)*cfx*(it.cantidad||0);}});getPagos(v).forEach(p=>{const m=p.metodo||"otro";porMetodo[m]=(porMetodo[m]||0)+(p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0));});});
 const div=1+ivaPct/100;
 return{bruto,neto:Math.round(nofact+fact/div),ivaFact:Math.round(fact-fact/div),fact,nofact,unidades,costoTotal:Math.round(costoTot),porMetodo,cantVentas:arr.length};
};

const calc=fId=>{
 const f=adm.fechas[fId];
 if(!f)return null;
 // 2027 en adelante: inscripciones, Track Day y neumáticos entran SOLO desde la caja (antes lo manual se sumaba
 // a lo automático y se duplicaba). A mano quedan solo «Entradas online (Tickit)» y «Sponsor».
 const simpleF=tempDeId(fId)>=2027;
 const div=1+ivaPct/100;
 const netVal=it=>(f.ivaMode==="con_iva"&&it.factura)?Math.round(it.valor/div):(it.valor||0);
 const costos=f.costos||[];
 const costoCarrera=costos.reduce((s,it)=>s+netVal(it),0);
 const docu=costos.filter(it=>it.factura).reduce((s,it)=>s+netVal(it),0);
 const docuBruto=costos.filter(it=>it.factura).reduce((s,it)=>s+(it.valor||0),0);
 const negro=costos.filter(it=>!it.factura).reduce((s,it)=>s+(it.valor||0),0);
 const pagoEfec=costos.filter(it=>(it.pago||"efectivo")!=="transferencia").reduce((s,it)=>s+(it.valor||0),0);
 const pagoTransf=costos.filter(it=>it.pago==="transferencia").reduce((s,it)=>s+(it.valor||0),0);
 const totalAnticipo=costos.reduce((s,it)=>s+(it.pagado?(it.valor||0):Math.min(it.valor||0,Math.max(0,it.anticipo||0))),0);
 const saldoPendiente=costos.reduce((s,it)=>s+(it.pagado?0:Math.max(0,(it.valor||0)-(it.anticipo||0))),0);
 const esManual=!simpleF&&!!(f.neuManual&&f.neuManual.on);
 const auto=tireAuto(fId);
 const ventaBrutaNeu=esManual?(f.neuManual.venta||0):auto.ventaBruta;
 const ventaNeu=esManual?(f.neuManual.venta||0):auto.venta;
 const costoNeu=esManual?(f.neuManual.costo||0):auto.costo;
 const utilidadNeu=ventaNeu-costoNeu;
 const inscManualN=simpleF?0:(f.insc||0);
 const ia=inscripcionAuto(fId);
 const inscAutoNeto=ia.neto;
 const inscAutoBruto=ia.bruto;
 const inscN=inscManualN+inscAutoNeto;
 const trackManualN=simpleF?0:(f.track||0);
 const ta=trackdayAuto(fId);
 const sa=seguroAuto(fId); // solo para mostrar: NO entra en ingresos
 const trackAutoNeto=ta.neto;
 const trackAutoBruto=ta.bruto;
 const trackN=trackManualN+trackAutoNeto;
 const entrManualN=(f.entr||0);
 const sponsorN=(f.sponsor||0);
 const ea=entradasAuto(fId);
 const fs=facturaSplit(fId);
 const entrAutoNeto=ea.neto;
 const entrAutoBruto=ea.bruto;
 const entrN=entrManualN+entrAutoNeto;
 // Merch: MISMO tratamiento que las gomas — venta propia + costo propio → utilidad que suma
 // al resultado. NO va dentro del subtotal "sin goma" (pedido de Antonio, 8-ago-2026).
 const ma=merchAuto(fId);
 const merchN=ma.neto;
 const ingNoGoma=inscN+trackN+entrN+sponsorN;
 const ingNoGomaBruto=inscManualN+trackManualN+trackAutoBruto+(f.entr||0)+(f.sponsor||0)+entrAutoBruto+inscAutoBruto;
 const ingresos=ingNoGoma+ventaNeu+merchN;
 const costoTotal=costoNeu+costoCarrera+ma.costoTotal;
 const resultado=ingresos-costoTotal;
 const ivaDebito=(esManual?(ventaBrutaNeu-ventaNeu):auto.ivaFact)+(ea.ivaFact||0)+(ia.ivaFact||0)+(ma.ivaFact||0)+(ta.ivaFact||0)+((f.entr||0)-entrManualN)+((f.sponsor||0)-sponsorN);
 const ivaCredito=docuBruto-docu;
 const ivaSaldo=ivaDebito-ivaCredito;
 const estTotalGP3=(adm.estructura||[]).reduce((s,e)=>s+(e.valor||0)*((e.pctGP3||0)/100),0);
 const estFecha=Math.round((ingresos||0)*((f.estPct||0)/100));
 const contribucion=resultado-estFecha;
 const margenPct=ingresos>0?resultado/ingresos*100:0;
 const coberturaPct=costoCarrera>0?ingNoGoma/costoCarrera*100:0;
 const dependPct=costoTotal>0?utilidadNeu/costoTotal*100:0;
 return{simpleF,f,costos,costoCarrera,docu,docuBruto,negro,pagoEfec,pagoTransf,totalAnticipo,saldoPendiente,ventaNeu,ventaBrutaNeu,costoNeu,utilidadNeu,unidadesNeu:auto.unidades,ingNoGoma,ingNoGomaBruto,ingresos,costoTotal,resultado,ivaDebito,ivaCredito,ivaSaldo,estTotalGP3,estFecha,contribucion,margenPct,coberturaPct,dependPct,esManual,entrAutoNeto,entrAutoBruto,entrManualN,entrUnidades:ea.unidades,entrCantVentas:ea.cantVentas,entrPorMetodo:ea.porMetodo,inscAutoNeto,inscAutoBruto,inscManualN,inscCantVentas:ia.cantVentas,inscPorMetodo:ia.porMetodo,merchAutoBruto:ma.bruto,merchAutoNeto:ma.neto,merchUnidades:ma.unidades,merchCantVentas:ma.cantVentas,costoMerch:ma.costoTotal,utilidadMerch:ma.neto-ma.costoTotal,ivaFactNeu:(esManual?(ventaBrutaNeu-ventaNeu):auto.ivaFact),ivaFactMerch:ma.ivaFact||0,factTransf:fs.fact,noFactEfec:fs.nofact,factDet:fs.detFact,noFactDet:fs.detNoFact,trackAutoNeto,trackAutoBruto,trackManualN,trackCantVentas:ta.cantVentas,trackPorMetodo:ta.porMetodo,segBruto:sa.bruto,segCantVentas:sa.cantVentas,segVentas:sa.ventas};
};

const setFecha=(fId,patch)=>{setAdm({...adm,fechas:{...adm.fechas,[fId]:{...adm.fechas[fId],...patch}}});};
const setCosto=(fId,idx,patch)=>{const f=adm.fechas[fId];setFecha(fId,{costos:(f.costos||[]).map((c,i)=>i===idx?{...c,...patch}:c)});};
const addCosto=fId=>{const f=adm.fechas[fId];setFecha(fId,{costos:[...(f.costos||[]),{id:"c"+Date.now(),nombre:"Nuevo ítem",valor:0,factura:false,pago:"efectivo"}]});};
const delCosto=(fId,idx)=>{const f=adm.fechas[fId];setFecha(fId,{costos:(f.costos||[]).filter((_,i)=>i!==idx)});};
const setEst=(idx,patch)=>{setAdm({...adm,estructura:adm.estructura.map((e,i)=>i===idx?{...e,...patch}:e)});};
const addEst=()=>{setAdm({...adm,estructura:[...adm.estructura,{id:"e"+Date.now(),nombre:"Nuevo gasto",valor:0,pctGP3:100}]});};
const delEst=idx=>{setAdm({...adm,estructura:adm.estructura.filter((_,i)=>i!==idx)});};

const sub_label=fId=>{const c=CIRCUITOS_BASE.find(x=>x.id===fId);return c?c.num+" "+c.nombre:fId;};
const CT=circsDeTemp(temp);
const SUBS=[...(temp===tempActiva?[["rapido","⚡ Rápido"]]:[]),...CT.map(c=>[c.id,c.num]),["consolidado","📊 Consolidado"],["banco","🏦 Banco"]];
const datos=CT.map(c=>({c,r:calc(c.id)}));
const totResultado=datos.reduce((s,d)=>s+(d.r?d.r.resultado:0),0);
const totContribucion=datos.reduce((s,d)=>s+(d.r?d.r.contribucion:0),0);
const totEstructura=datos.reduce((s,d)=>s+(d.r?d.r.estFecha:0),0);
const totIngresos=datos.reduce((s,d)=>s+(d.r?d.r.ingresos:0),0);
const totUtilNeu=datos.reduce((s,d)=>s+(d.r?d.r.utilidadNeu:0),0);
const totEntradasBruto=datos.reduce((s,d)=>s+(d.r?d.r.entrAutoBruto:0),0);
const totEntradasUnid=datos.reduce((s,d)=>s+(d.r?d.r.entrUnidades:0),0);
const totMerchBruto=datos.reduce((s,d)=>s+(d.r?d.r.merchAutoBruto:0),0);
const totMerchUnid=datos.reduce((s,d)=>s+(d.r?d.r.merchUnidades:0),0);
const totMerchUtil=datos.reduce((s,d)=>s+(d.r?d.r.utilidadMerch:0),0);
const totInscBruto=datos.reduce((s,d)=>s+(d.r?d.r.inscAutoBruto:0),0);
const totInscCant=datos.reduce((s,d)=>s+(d.r?d.r.inscCantVentas:0),0);
const totFact=datos.reduce((s,d)=>s+(d.r?d.r.factTransf:0),0);
const totNoFact=datos.reduce((s,d)=>s+(d.r?d.r.noFactEfec:0),0);
const estTotalGP3=(adm.estructura||[]).reduce((s,e)=>s+(e.valor||0)*((e.pctGP3||0)/100),0);

// Cartola propia por temporada: 2026 sigue en "cartola" (igual que hoy); 2027 en "cartola2027".
const cartKey=temp===2026?"cartola":("cartola"+temp);
const cartola=adm[cartKey]||[];
const ventasT=ventas.filter(v=>tempDeId(v.circ_id)===temp);
const addCartolaRow=()=>setAdm({...adm,[cartKey]:[...cartola,{id:"k"+Date.now(),fecha:"",concepto:"",tipo:"in",monto:0}]});
const setCartolaRow=(idx,patch)=>setAdm({...adm,[cartKey]:cartola.map((r,i)=>i===idx?{...r,...patch}:r)});
const delCartolaRow=idx=>setAdm({...adm,[cartKey]:cartola.filter((_,i)=>i!==idx)});
const neuTransfARS=ventasT.reduce((s,v)=>s+getPagos(v).filter(p=>p.metodo==="transferencia"&&p.moneda==="ARS").reduce((a,p)=>a+(p.monto||0),0),0);
const ingTransfManual=CT.reduce((s,c)=>s+((adm.fechas[c.id]&&adm.fechas[c.id].ingTransf)||0),0);
const gastosTransfARS=CT.reduce((s,c)=>{const rr=calc(c.id);return s+(rr?rr.pagoTransf:0);},0);
const entradasEsp=neuTransfARS+ingTransfManual;
const netoEsperado=entradasEsp-gastosTransfARS;
const netoReal=cartola.reduce((s,r)=>s+((r.tipo==="out"?-1:1)*(r.monto||0)),0);
const difBanco=netoReal-netoEsperado;
const adjuntarCartola=(ev)=>{const file=ev.target.files&&ev.target.files[0];if(!file){return;}const reader=new FileReader();reader.onload=()=>{let text="";try{const buf=new Uint8Array(reader.result);const u=new TextDecoder("utf-8",{fatal:false}).decode(buf);text=u.indexOf("\uFFFD")>=0?new TextDecoder("iso-8859-1").decode(buf):u;}catch(e){try{text=new TextDecoder("iso-8859-1").decode(new Uint8Array(reader.result));}catch(e2){text="";}}const filas=parseCartolaText(text);if(filas.length===0){alert("No pude leer movimientos de ese archivo.");return;}setAdm({...adm,[cartKey]:filas,[cartKey+"Archivo"]:file.name,[cartKey+"Fecha"]:new Date().toLocaleString("es-AR")});};reader.readAsArrayBuffer(file);ev.target.value="";};
const _ventasARS=[];ventasT.forEach(v=>{getPagos(v).filter(p=>p.metodo==="transferencia"&&p.moneda==="ARS").forEach(p=>{_ventasARS.push({id:v.id,piloto:v.piloto,monto:p.monto||0,fecha:v.fecha,used:false});});});
const _gastosARS=[];CT.forEach(c=>{const f=adm.fechas[c.id];((f&&f.costos)||[]).forEach(it=>{if(it.pago==="transferencia"){const m=it.pagado?(it.valor||0):(it.anticipo||0);if(m>0)_gastosARS.push({nombre:it.nombre,monto:m,fecha:c.nombre,used:false});}});});
const _otro=txt=>{const n=normTxt(txt);return["desanda","hauswagen","aperseg","turbodisel","deposito efvo","deposito efectivo"].some(k=>n.includes(k));};
const _fnum=s=>{if(!s)return null;s=(""+s).trim();let m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);if(m){let y=+m[3];if(y<100)y+=2000;return y*10000+(+m[2])*100+(+m[1]);}m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);if(m)return (+m[1])*10000+(+m[2])*100+(+m[3]);return null;};
const _match=(arr,r)=>{const rf=_fnum(r.fecha);const cands=[];arr.forEach((o,idx)=>{if(!o.used&&Math.abs(o.monto-r.monto)<1)cands.push({o,idx});});if(cands.length===0)return null;cands.sort((a,b)=>{const ad=(rf!=null&&_fnum(a.o.fecha)!=null)?Math.abs(rf-_fnum(a.o.fecha)):9e15;const bd=(rf!=null&&_fnum(b.o.fecha)!=null)?Math.abs(rf-_fnum(b.o.fecha)):9e15;return ad-bd;});const best=cands[0];arr[best.idx].used=true;return best.o;};
const cruceIn=cartola.filter(r=>r.tipo!=="out").map(r=>{const mt=_match(_ventasARS,r);if(mt)return{...r,estado:"ok",det:"Venta de "+mt.piloto};return{...r,estado:"bad",det:_otro(r.concepto)?"Ingreso que NO es venta de goma":"Depósito sin venta cargada en la app"};});
const ventasSinBanco=_ventasARS.filter(v=>!v.used);
const cruceOut=cartola.filter(r=>r.tipo==="out").map(r=>{const mt=_match(_gastosARS,r);if(mt)return{...r,estado:"ok",det:"Gasto: "+mt.nombre};const n=normTxt(r.concepto);const esImp=["comision transf","iva 21% reg","sircreb","impuesto ley 25.413"].some(k=>n.includes(k));return{...r,estado:esImp?"imp":"bad",det:esImp?"Impuesto / comisión bancaria":"Pago del banco sin gasto cargado como transferencia"};});
const gastosSinBanco=_gastosARS.filter(g=>!g.used);
const cruceOkN=cruceIn.filter(x=>x.estado==="ok").length+cruceOut.filter(x=>x.estado==="ok").length;
const cruceRevN=cruceIn.filter(x=>x.estado!=="ok").length+cruceOut.filter(x=>x.estado!=="ok"&&x.estado!=="imp").length+ventasSinBanco.length+gastosSinBanco.length;
const impTotal=cruceOut.filter(x=>x.estado==="imp").reduce((s,x)=>s+x.monto,0);

return(
<div style={{display:"flex",flexDirection:"column",gap:16}}>
 <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
   <span style={{fontSize:10,color:C.gray,letterSpacing:2,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>Temporada</span>
   {TEMPORADAS.map(t=>(<button key={t} onClick={()=>elegirTemp(t)} style={{minHeight:40,padding:"6px 16px",borderRadius:10,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,letterSpacing:1,border:`2px solid ${temp===t?(t===tempActiva?C.red:C.text):C.border2}`,background:temp===t?(t===tempActiva?C.red:C.text):"transparent",color:temp===t?"#fff":C.gray}}>{t}</button>))}
   <span style={{fontSize:12,color:C.gray}}>{temp===tempActiva?"En curso":(temp<tempActiva?"Cerrada · solo consulta":"Próxima")} · {temp>=2027?"Solo CAV":"CAV y CCV"} · {CT.length} fechas</span>
 </div>
 {temp<tempActiva&&(<div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#3a3d48",color:"#fff",borderRadius:10,padding:"10px 14px",fontSize:13}}>
   <span style={{flex:"1 1 260px"}}>🔒 <b>Temporada {temp} {bloqueado?"cerrada · solo consulta.":"reabierta para corregir."}</b> {bloqueado?"Puedes ver y descargar todo; los cambios no se guardan.":"Los cambios se guardan como siempre. Ciérrala al terminar."}</span>
   {bloqueado?(<Btn small color={C.orange} style={{minHeight:40}} onClick={()=>{if(window.confirm("¿Reabrir la temporada "+temp+" para corregir? Los cambios se guardarán en Google como siempre."))setAbiertaAnt(true);}}>Reabrir {temp} para corregir</Btn>):(<Btn small outline style={{minHeight:40}} onClick={()=>setAbiertaAnt(false)}>Volver a cerrar</Btn>)}
 </div>)}
 {bloqueado&&avisoLock>0&&(<div style={{background:C.orange+"18",border:`1px solid ${C.orange}`,color:C.text,borderRadius:8,padding:"8px 12px",fontSize:12}}>Ese cambio no se guardó: la temporada {temp} está cerrada. Toca «Reabrir {temp} para corregir» si de verdad hay que corregir algo.</div>)}
 <GuardarBar estado={admEstado} onGuardar={guardarAhora} label="administración" hora={admSavedAt}/>
 <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
   {SUBS.map(([id,lbl])=>(<button key={id} onClick={()=>setSub(id)} style={{padding:"7px 14px",borderRadius:20,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:1,border:`1px solid ${sub===id?C.red:C.border2}`,background:sub===id?C.red+"22":"transparent",color:sub===id?C.text:C.gray,whiteSpace:"nowrap"}}>{lbl}</button>))}
   {temp===2026&&(<div style={{marginLeft:"auto",display:"flex",gap:8,alignItems:"center"}}>
     <Label>TC USD</Label>
     <input value={tc.toLocaleString("es-AR")} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");setAdm({...adm,tc:x===""?0:parseInt(x,10)});}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.green,borderRadius:8,padding:"7px 10px",fontSize:13,width:90,textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,outline:"none"}}/>
     <Label>IVA %</Label>
     <input value={ivaPct} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");setAdm({...adm,iva:x===""?0:parseInt(x,10)});}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"7px 10px",fontSize:13,width:54,textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,outline:"none"}}/>
   </div>)}
 </div>

 {sub!=="consolidado"&&sub!=="banco"&&(()=>{const r=calc(sub);if(!r)return null;const f=r.f;return(
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,340px),1fr))",gap:16}}>
     <div style={{display:"flex",flexDirection:"column",gap:16}}>
       <Card><CardHeader>{sub_label(sub)} — Configuración</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
           <Label>Valores cargados</Label>
           <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
             <button onClick={()=>setFecha(sub,{ivaMode:"neto"})} style={{padding:"10px",borderRadius:8,cursor:"pointer",fontWeight:700,fontSize:13,border:`2px solid ${f.ivaMode==="neto"?C.green:C.border}`,background:f.ivaMode==="neto"?"rgba(0,212,170,.1)":C.dark4,color:f.ivaMode==="neto"?C.text:C.gray,fontFamily:"'Barlow Condensed',sans-serif"}}>NETO (sin IVA)</button>
             <button onClick={()=>setFecha(sub,{ivaMode:"con_iva"})} style={{padding:"10px",borderRadius:8,cursor:"pointer",fontWeight:700,fontSize:13,border:`2px solid ${f.ivaMode==="con_iva"?C.red:C.border}`,background:f.ivaMode==="con_iva"?"rgba(232,0,29,.1)":C.dark4,color:f.ivaMode==="con_iva"?C.text:C.gray,fontFamily:"'Barlow Condensed',sans-serif"}}>CON IVA</button>
           </div>
           <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>{f.ivaMode==="con_iva"?`A los ítems CON factura se les descuenta el ${ivaPct}% de IVA (recuperas ese crédito). Los sin factura van completos.`:"Los valores se toman tal cual. Pasa a CON IVA si cargaste el total de la factura (con IVA adentro)."}</div>
           <div style={{borderTop:`1px solid ${C.border}`,paddingTop:10}}>
             <Label>💵 Dólar de ESTA fecha (TC)</Label>
             <NumInput value={f.tc||0} color={C.green} onChange={v=>setFecha(sub,{tc:v})}/>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginTop:6}}>{(f.tc&&Number(f.tc)>0)?("Esta fecha convierte los dólares a $"+Number(f.tc).toLocaleString("es-AR")+". Cambiar el dólar de otra fecha NO toca esta."):(temp>=2027?("Carga aquí el dólar de esta fecha. Si lo dejas en 0 usa el general ($"+tc.toLocaleString("es-AR")+"), que solo se cambia en 2026."):("En 0 usa el TC general ($"+tc.toLocaleString("es-AR")+"). Carga uno propio para fijar el dólar de esta fecha y que no cambie cuando muevas el general."))}</div>
           </div>
         </div>
       </Card>
       <Card><CardHeader>Neumáticos Pirelli (enlazado a Ventas)</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
           <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
             {!r.simpleF&&<button onClick={()=>setFecha(sub,{neuManual:{...f.neuManual,on:!(f.neuManual&&f.neuManual.on)}})} style={{padding:"6px 12px",borderRadius:20,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px solid ${r.esManual?C.orange:C.green}`,background:r.esManual?C.orange+"22":C.green+"22",color:r.esManual?C.orange:C.green}}>{r.esManual?"✍ MANUAL":"🔗 AUTO (desde Ventas)"}</button>}
             <span style={{fontSize:11,color:C.gray}}>{r.esManual?"Cifras a mano":`${r.unidadesNeu} u. registradas`}</span>
           </div>
           {r.esManual?(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}><div><Label>Venta (neto, entra tal cual)</Label><NumInput value={f.neuManual.venta} color={C.green} onChange={v=>setFecha(sub,{neuManual:{...f.neuManual,venta:v}})}/></div><div><Label>Costo neto (sin IVA)</Label><NumInput value={f.neuManual.costo} color={C.red} onChange={v=>setFecha(sub,{neuManual:{...f.neuManual,costo:v}})}/></div></div>):(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}><StatBox label="Venta (auto)" value={fmtA(r.ventaBrutaNeu)} color={C.green}/><StatBox label="Costo (auto)" value={fmtA(r.costoNeu)} color={C.red}/></div>)}
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 12px",background:C.dark4,borderRadius:8,borderLeft:`3px solid ${r.utilidadNeu>=0?C.green:C.red}`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,letterSpacing:1,color:C.text}}>UTILIDAD NEUMÁTICOS</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:22,color:r.utilidadNeu>=0?C.green:C.red}}>{fmtA(r.utilidadNeu)}</span></div>
           {r.ivaFactNeu>0&&<div style={{fontSize:10,color:C.gray,lineHeight:1.4}}>Lo transferido se factura: ya se le descontó {fmtA(r.ivaFactNeu)} de IVA. Lo cobrado en efectivo/USD va completo (margen mayor).</div>}
         </div>
       </Card>
       {r.merchCantVentas>0&&(<Card><CardHeader>🛍 Merch (enlazado a Ventas)</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
           <div style={{fontSize:11,color:C.gray}}>{r.merchCantVentas} venta(s) · {r.merchUnidades} unidad(es) — automático desde la pestaña Merch. El costo sale de los artículos cargados en Gestión.</div>
           <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}><StatBox label="Venta (auto)" value={fmtA(r.merchAutoBruto)} color={C.green}/><StatBox label="Costo (auto)" value={fmtA(r.costoMerch)} color={C.red}/></div>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 12px",background:C.dark4,borderRadius:8,borderLeft:`3px solid ${r.utilidadMerch>=0?C.green:C.red}`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,letterSpacing:1,color:C.text}}>UTILIDAD MERCH</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:22,color:r.utilidadMerch>=0?C.green:C.red}}>{fmtA(r.utilidadMerch)}</span></div>
           {r.ivaFactMerch>0&&<div style={{fontSize:10,color:C.gray,lineHeight:1.4}}>Lo transferido se factura: ya se le descontó {fmtA(r.ivaFactMerch)} de IVA. Lo cobrado en efectivo va completo.</div>}
         </div>
       </Card>)}
       <Card><CardHeader>Ingresos de la Fecha</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
           <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:2}}>{r.simpleF?"Todo lo que se cobra en la caja (inscripciones, Track Day, entradas, neumáticos y merch) entra solo. Aquí se escribe solo lo que NO pasa por la caja: entradas online y sponsors.":"La plata cargada a mano entra tal cual (ya neta, sin descuento). Lo de la app se calcula solo."}</div>
           {!r.simpleF&&<div><Label>Inscripciones — carga manual (neto, entra tal cual)</Label><NumInput value={f.insc} color={C.green} onChange={v=>setFecha(sub,{insc:v})}/></div>}
           {r.inscCantVentas>0&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.yellow}55`,borderRadius:8,padding:"9px 12px"}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700,color:C.text}}>📋 Inscripciones pagadas en la app</div><div style={{fontSize:10,color:C.gray}}>{r.inscCantVentas} piloto(s) · automático</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.yellow,fontSize:16}}>{fmtA(r.inscAutoBruto)}</span></div>)}
           {!r.simpleF&&<div><Label>Track Day (neto, manual)</Label><NumInput value={f.track} color={C.green} onChange={v=>setFecha(sub,{track:v})}/></div>}
           {r.trackCantVentas>0&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.orange}55`,borderRadius:8,padding:"9px 12px"}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700,color:C.text}}>🏁 Track Day (piloto, automático)</div><div style={{fontSize:10,color:C.gray}}>{r.trackCantVentas} piloto(s) · automático desde Inscripciones</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.orange,fontSize:16}}>{fmtA(r.trackAutoBruto)}</span></div>)}
           {r.segCantVentas>0&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:"1px dashed #2b8fd0",borderRadius:8,padding:"9px 12px"}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700,color:C.text}}>🛡 Seguros cobrados (por cuenta de CAMOD)</div><div style={{fontSize:10,color:C.gray}}>{r.segCantVentas} piloto(s) · NO suma a los ingresos de GP3</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:"#2b8fd0",fontSize:16}}>{fmtA(r.segBruto)}</span></div>)}
           <div><Label>{r.simpleF?"Entradas online (Tickit) — solo lo que NO se cobra en la caja (neto)":"Entradas / Público — carga manual (neto, entra tal cual)"}</Label><NumInput value={f.entr} color={C.green} onChange={v=>setFecha(sub,{entr:v})}/></div>
           {r.entrCantVentas>0&&(<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.green}55`,borderRadius:8,padding:"9px 12px"}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700,color:C.text}}>🎫 Entradas vendidas en la app</div><div style={{fontSize:10,color:C.gray}}>{r.entrCantVentas} venta(s) · {r.entrUnidades} entrada(s) · automático</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:16}}>{fmtA(r.entrAutoBruto)}</span></div>)}
           <div><Label>Sponsor (neto, entra tal cual)</Label><NumInput value={f.sponsor} color={C.green} onChange={v=>setFecha(sub,{sponsor:v})}/></div>
           <div style={{display:"flex",justifyContent:"space-between",paddingTop:8,borderTop:`1px solid ${C.border}`}}><span style={{color:C.gray,fontSize:13}}>Subtotal (sin goma ni merch)</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:16}}>{fmtA(r.ingNoGoma)}</span></div>
         </div>
       </Card>
       {!r.simpleF&&(<Card><CardHeader>💳 Facturación automática (por método de pago)</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
           <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Regla: lo cobrado por <b>transferencia</b> se factura siempre, y también lo cobrado en <b>efectivo cuando el cliente pidió factura</b>. El resto (efectivo y dólar sin factura) no se factura. Se calcula solo con todos los cobros de la fecha.</div>
           <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
             <div style={{background:"rgba(43,143,208,.08)",border:`1px solid #2b8fd055`,borderRadius:10,padding:"11px 13px"}}>
               <div style={{fontSize:10,color:C.gray,textTransform:"uppercase",letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>🧾 A facturar (transf. + efvo con factura)</div>
               <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:"#2b8fd0",fontSize:22}}>{fmtA(r.factTransf)}</div>
               {Object.entries(r.factDet||{}).map(([k,v])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",fontSize:11,color:C.gray}}><span>{k==="neumatico"?"🛞 Neumáticos":k==="entrada"?"🎫 Entradas":k==="inscripcion"?"📋 Inscripción":k==="merch"?"🛍 Merch":k==="trackday"?"🏁 Track Day":k}</span><span>{fmtA(v)}</span></div>))}
             </div>
             <div style={{background:"rgba(200,146,10,.08)",border:`1px solid ${C.yellow}55`,borderRadius:10,padding:"11px 13px"}}>
               <div style={{fontSize:10,color:C.gray,textTransform:"uppercase",letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>💵 Sin factura (efectivo + dólar)</div>
               <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.yellow,fontSize:22}}>{fmtA(r.noFactEfec)}</div>
               {Object.entries(r.noFactDet||{}).map(([k,v])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",fontSize:11,color:C.gray}}><span>{k==="neumatico"?"🛞 Neumáticos":k==="entrada"?"🎫 Entradas":k==="inscripcion"?"📋 Inscripción":k==="merch"?"🛍 Merch":k==="trackday"?"🏁 Track Day":k}</span><span>{fmtA(v)}</span></div>))}
             </div>
           </div>
           <div style={{display:"flex",justifyContent:"space-between",paddingTop:8,borderTop:`1px solid ${C.border}`}}><span style={{color:C.gray,fontSize:13}}>Total cobrado en la fecha</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,fontSize:16}}>{fmtA(r.factTransf+r.noFactEfec)}</span></div>
         </div>
       </Card>)}
       {(()=>{
         // 📋 PARA FACTURAR de ESTA fecha — transferencias + efectivo con factura pedida.
         // Con los datos de cada uno (CUIT, razón social) y descarga en Excel para el contador.
         const cxF=CIRCUITOS_BASE.find(x=>x.id===sub);
         const nomF=cxF?cxF.nombre:sub;
         const tcF=tcDe(sub);
         const filas=[];
         const juntar=(v)=>{
           if(v.circ_id!==sub)return;
           if(v.tipo_venta==="seguro"||v.tipo_venta==="licencia")return; // seguro: por cuenta de CAMOD, no lo factura GP3; licencia: sin monto
           let fact=0;const mets=new Set();
           const pidioFactura=v.tipo_factura==="FAC";
           getPagos(v).forEach(p=>{if((p.metodo||"")==="pendiente")return;const okF=pidioFactura||esFacturado(p.metodo);if(!okF)return;const ars=p.moneda==="USD"?(p.monto||0)*tcF:(p.monto||0);if(ars<=0)return;fact+=ars;mets.add((""+(p.metodo||"")).includes("transfer")?"Transferencia":esFacturado(p.metodo)?"Débito/Tarjeta":"Efectivo (con factura)");});
           if(fact<=0)return;
           const tv=v.tipo_venta||"neumatico";
           const emp=(v.empresa&&!(""+v.empresa).startsWith("{"))?(""+v.empresa).trim():"";
           const cuit=(pidioFactura&&v.cuit)?(""+v.cuit).trim():"";
           const det=tv==="trackday"?"Track Day":tv==="inscripcion"?("Inscripción "+(v.categoria||"")):tv==="entrada"?("Entrada "+(v.categoria||"")+((v.total_unidades||1)>1?" ×"+v.total_unidades:"")):tv==="merch"?((v.categoria||"Merch")+((v.total_unidades||1)>1?" ×"+v.total_unidades:"")):((v.items||[]).map(it=>(it.prod_id||"")+"×"+it.cantidad).join(" + ")||"Neumáticos");
           filas.push({fecha:v.fecha||"",cliente:(v.piloto&&v.piloto!=="—")?v.piloto:"Consumidor final",tipo:tv==="neumatico"?"🛞":tv==="entrada"?"🎫":tv==="inscripcion"?"📋":tv==="trackday"?"🏁":"🛍",det,cuit,emp,met:[...mets].join(" + "),monto:Math.round(fact)});
         };
         ventas.forEach(juntar);
         cierres.forEach(c=>{if(Array.isArray(c.ventas))c.ventas.forEach(juntar);});
         filas.sort((a,b)=>(a.fecha<b.fecha?-1:a.fecha>b.fecha?1:0));
         const totalFact=filas.reduce((s,x)=>s+x.monto,0);
         const descargar=()=>{
           const S=";",BOM="﻿";
           const esc=x=>('"'+String(x==null?"":x).replace(/"/g,'""')+'"');
           const head=["Fecha","Evento","Cliente","Tipo","Detalle","CUIT","Razón social","Método","Monto ARS (con IVA)"];
           const lines=[head.join(S),...filas.map(x=>[x.fecha,nomF,x.cliente,x.tipo==="🛞"?"Neumáticos":x.tipo==="🎫"?"Entradas":x.tipo==="📋"?"Inscripción":x.tipo==="🏁"?"Track Day":"Merch",x.det,x.cuit||"CF",x.emp,x.met,x.monto].map(esc).join(S)),["","","","","","","","TOTAL",totalFact].map(esc).join(S)];
           const blob=new Blob([BOM+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
           const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="Para_Facturar_"+nomF.replace(/[^A-Za-z0-9]+/g,"_")+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),4000);
         };
         return(<Card style={{border:`1px solid #2b8fd077`}}>
           <CardHeader>📋 Para Facturar — {nomF} ({filas.length})</CardHeader>
           <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
             <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
               <div style={{fontSize:12,color:C.gray,lineHeight:1.4,flex:1,minWidth:220}}>Todo lo que hay que facturar de esta fecha: transferencias, y también efectivo cuando el cliente pidió factura. Con los datos de cada uno para el contador.</div>
               <Btn small color="#2b8fd0" onClick={descargar} disabled={filas.length===0}>⬇ Descargar Excel de {nomF}</Btn>
             </div>
             {filas.length===0?(<div style={{textAlign:"center",color:C.gray,padding:"14px 0",fontSize:13}}>No hay nada para facturar en esta fecha todavía.</div>):(
             <div style={{overflowX:"auto"}}>
               <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:640}}>
                 <thead><tr>{["Fecha","Cliente","Detalle","CUIT","Razón social","Método","Monto"].map(h=>(<th key={h} style={{padding:"7px 8px",textAlign:h==="Monto"?"right":"left",fontSize:9,color:C.gray,letterSpacing:1,textTransform:"uppercase",borderBottom:`2px solid #2b8fd0`,whiteSpace:"nowrap"}}>{h}</th>))}</tr></thead>
                 <tbody>{filas.map((x,i)=>(<tr key={i} style={{borderBottom:`1px solid ${C.border}`}}><td style={{padding:"7px 8px",whiteSpace:"nowrap",color:C.gray}}>{x.fecha}</td><td style={{padding:"7px 8px",fontWeight:700}}>{x.tipo} {x.cliente}</td><td style={{padding:"7px 8px",color:C.gray}}>{x.det}</td><td style={{padding:"7px 8px",fontFamily:"'Barlow Condensed',sans-serif",color:x.cuit?C.text:C.gray2}}>{x.cuit||"CF"}</td><td style={{padding:"7px 8px",color:C.gray}}>{x.emp||"—"}</td><td style={{padding:"7px 8px",fontSize:11,color:C.gray}}>{x.met}</td><td style={{padding:"7px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:"#2b8fd0"}}>{fmtA(x.monto)}</td></tr>))}</tbody>
                 <tfoot><tr style={{borderTop:`2px solid #2b8fd0`}}><td colSpan={6} style={{padding:"9px 8px",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,letterSpacing:1}}>TOTAL A FACTURAR (con IVA)</td><td style={{padding:"9px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:15,color:"#2b8fd0"}}>{fmtA(totalFact)}</td></tr></tfoot>
               </table>
             </div>)}
           </div>
         </Card>);
       })()}
     </div>
     <div style={{display:"flex",flexDirection:"column",gap:16}}>
       <Card><CardHeader>Costos de la Carrera</CardHeader>
         <div style={{padding:12}}>
           <div style={{display:"grid",gridTemplateColumns:"1fr 100px 42px 48px 20px",gap:5,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Ítem</span><span style={{textAlign:"right"}}>Valor ARS</span><span style={{textAlign:"center"}}>Fact.</span><span style={{textAlign:"center"}}>Pago</span><span/></div>
           {r.costos.map((it,i)=>{const _ant=Math.max(0,it.anticipo||0);const _pagado=!!it.pagado;const _saldo=_pagado?0:Math.max(0,(it.valor||0)-_ant);const _trf=(it.pago||"efectivo")==="transferencia";return(<div key={it.id||i} style={{marginBottom:10,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}><div style={{display:"grid",gridTemplateColumns:"1fr 100px 42px 48px 20px",gap:5,alignItems:"center"}}><input value={it.nombre} onChange={e=>setCosto(sub,i,{nombre:e.target.value})} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 10px",fontSize:13,outline:"none",width:"100%",fontFamily:"'Barlow',sans-serif"}}/><NumInput value={it.valor} color={C.red} onChange={v=>setCosto(sub,i,{valor:v})}/><button onClick={()=>setCosto(sub,i,{factura:!it.factura})} style={{padding:"7px 2px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700,border:`1px solid ${it.factura?C.green:C.gray2}`,background:it.factura?C.green+"22":"transparent",color:it.factura?C.green:C.gray}}>{it.factura?"FAC":"S/F"}</button><button onClick={()=>setCosto(sub,i,{pago:_trf?"efectivo":"transferencia"})} title="Forma de pago" style={{padding:"7px 2px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700,border:`1px solid ${_trf?"#2b8fd0":C.green}`,background:(_trf?"#2b8fd0":C.green)+"22",color:_trf?"#2b8fd0":C.green}}>{_trf?"TRF":"EFE"}</button><button onClick={()=>delCosto(sub,i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:16}}>×</button></div><div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center",marginTop:6}}>{!_pagado&&(<div style={{display:"flex",alignItems:"center",gap:5}}><span style={{fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:600}}>Anticipo</span><div style={{width:96}}><NumInput value={_ant} color={C.green} onChange={v=>setCosto(sub,i,{anticipo:v})}/></div></div>)}<button onClick={()=>setCosto(sub,i,{pagado:!_pagado})} style={{padding:"6px 10px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700,letterSpacing:1,border:`1px solid ${_pagado?C.green:C.border2}`,background:_pagado?C.green+"22":"transparent",color:_pagado?C.green:C.gray}}>{_pagado?"✓ PAGADO":"MARCAR PAGADO"}</button>{_pagado?(<span style={{fontSize:11,color:C.green,fontWeight:700}}>Pagado completo</span>):(_ant>0&&(<span style={{fontSize:11,color:C.gray}}>Falta: <b style={{color:_saldo>0?C.orange:C.green,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmtA(_saldo)}</b></span>))}{it.comprobante&&it.comprobante.estado==="subiendo"?(<span style={{fontSize:11,color:C.gray}}>⏳ Subiendo…</span>):it.comprobante&&it.comprobante.estado==="listo"?(<span style={{display:"inline-flex",alignItems:"center",gap:6,fontSize:11}}><a href={it.comprobante.url} target="_blank" rel="noreferrer" style={{color:C.green,fontWeight:700,textDecoration:"none"}}>📎 Ver comprobante</a><button onClick={()=>setCosto(sub,i,{comprobante:null})} style={{background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:13}}>✕</button></span>):(<label style={{display:"inline-flex",alignItems:"center",gap:5,cursor:"pointer",fontSize:10,fontWeight:700,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1,textTransform:"uppercase",color:C.gray,border:`1px solid ${C.border2}`,borderRadius:6,padding:"6px 10px"}}>📎 Adjuntar<input type="file" accept="image/*,application/pdf" style={{display:"none"}} onChange={e=>adjuntarComprobante(sub,i,it,e)}/></label>)}</div></div>);})}
           <Btn small outline onClick={()=>addCosto(sub)} style={{marginTop:6}}>+ Agregar ítem</Btn>
           <div style={{marginTop:12,paddingTop:10,borderTop:`2px solid ${C.red}`,display:"flex",flexDirection:"column",gap:4}}>
             <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:C.gray,fontSize:12}}>Con factura (deducible)</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.green}}>{fmtA(r.docu)}</span></div>
             <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:C.gray,fontSize:12}}>Sin factura</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.orange}}>{fmtA(r.negro)}</span></div>
             <div style={{display:"flex",justifyContent:"space-between",marginTop:6,paddingTop:6,borderTop:`1px dashed ${C.border}`}}><span style={{color:C.gray,fontSize:12}}>💵 Efectivo</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.green}}>{fmtA(r.pagoEfec)}</span></div>
             <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:C.gray,fontSize:12}}>🏦 Transferencia</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:"#2b8fd0"}}>{fmtA(r.pagoTransf)}</span></div>
             <div style={{display:"flex",justifyContent:"space-between",marginTop:4}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>TOTAL CARRERA</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.red,fontSize:18}}>{fmtA(r.costoCarrera)}</span></div>
           </div>
         </div>
       </Card>
      <DesglosePagos tc={tc} titulo="💰 Toda la fecha — cómo ingresó (🧾 marca lo facturable)" ventas={(()=>{const a=[...ventas.filter(v=>v.circ_id===sub&&v.tipo_venta!=="seguro"&&v.tipo_venta!=="licencia")];cierres.forEach(c=>{if(c.circ_id===sub&&Array.isArray(c.ventas))a.push(...c.ventas.filter(v=>v.tipo_venta!=="seguro"&&v.tipo_venta!=="licencia"));});return a;})()}/>
      {r.segCantVentas>0&&(<DesglosePagos tc={tc} sinFactura titulo="🛡 Seguros — cobrados por cuenta de CAMOD (aparte: no es ingreso de GP3)" ventas={r.segVentas}/>)}
      {r.segCantVentas>0&&(<DesglosePagos tc={tc} sinFactura titulo="💰 TODO LO QUE ENTRÓ EN LA FECHA (incluye seguros) — para cuadrar caja y banco" ventas={(()=>{const a=[...ventas.filter(v=>v.circ_id===sub&&v.tipo_venta!=="licencia")];cierres.forEach(c=>{if(c.circ_id===sub&&Array.isArray(c.ventas))a.push(...c.ventas.filter(v=>v.tipo_venta!=="licencia"));});return a;})()}/>)}
      <Card style={{border:`1px solid ${r.resultado>=0?C.green:C.red}`}}><CardHeader>Resultado de la Fecha</CardHeader>
         <div style={{padding:12,display:"flex",flexDirection:"column",gap:6}}>
           {[["Ingresos totales (neto)",r.ingresos,C.green],["(−) Costo neumáticos",-r.costoNeu,C.gray],["(−) Costo carrera",-r.costoCarrera,C.gray]].map(([l,v,col],i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between"}}><span style={{color:C.gray,fontSize:13}}>{l}</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:col}}>{fmtA(v)}</span></div>))}
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderTop:`1px solid ${C.border}`,borderBottom:`1px solid ${C.border}`,margin:"4px 0"}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>MARGEN DE LA FECHA</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:24,color:r.resultado>=0?C.green:C.red}}>{fmtA(r.resultado)}</span></div>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><span style={{color:C.gray,fontSize:13}}>(−) Estructura asignada <span style={{color:C.gray2,fontSize:11}}>(% de ingresos)</span></span><div style={{display:"flex",alignItems:"center",gap:8}}><input value={f.estPct} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");setFecha(sub,{estPct:x===""?0:Math.min(100,parseInt(x,10))});}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:6,padding:"5px 8px",fontSize:13,width:48,textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,outline:"none"}}/><span style={{color:C.gray,fontSize:12}}>%</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.orange,minWidth:90,textAlign:"right"}}>{fmtA(r.estFecha)}</span></div></div>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 12px",background:r.contribucion>=0?"rgba(0,212,170,.08)":"rgba(232,0,29,.08)",borderRadius:8,marginTop:4}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>CONTRIBUCIÓN NETA</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:26,color:r.contribucion>=0?C.green:C.red}}>{fmtA(r.contribucion)}</span></div>
           <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8,marginTop:8}}><StatBox label="Margen %" value={r.margenPct.toFixed(0)+"%"} color={r.margenPct>=0?C.green:C.red}/><StatBox label="Cobertura" value={r.coberturaPct.toFixed(0)+"%"} color={r.coberturaPct>=100?C.green:C.orange}/><StatBox label="Aporte goma" value={r.dependPct.toFixed(0)+"%"} color={C.yellow}/></div>
         </div>
       </Card>
     </div>
   </div>
 );})()}

 {sub==="rapido"&&(()=>{
   // Solo muestra: todo sale de calc() (lo mismo que cada fecha y el Consolidado) y de la lista de preinscritos.
   const act=eventoActivo||"f1";const c=CIRCUITOS_BASE.find(x=>x.id===act);const r=calc(act);
   const ins=inscDeFecha(rapInsc||[],act);
   const porCat={};ins.forEach(p=>{const k=String(p.categoria||p.cat||"").trim();if(k)porCat[k]=(porCat[k]||0)+1;});
   const cats=Object.entries(porCat).sort((a,b)=>b[1]-a[1]);
   const fr=(a,b)=>{try{const M=["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];const da=new Date(a+"T12:00:00"),db=new Date(b+"T12:00:00");return da.getDate()+" al "+db.getDate()+" "+M[db.getMonth()];}catch(e){return "";}};
   return(
   <div style={{display:"flex",flexDirection:"column",gap:12,maxWidth:620}}>
     <Card><div style={{padding:"12px 16px",display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
       <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:2,color:C.green,fontWeight:700}}>● FECHA ACTIVA</div>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:20,fontWeight:900,color:C.text}}>{c?c.num+" "+c.nombre:act}</div>
         {c&&<div style={{fontSize:12,color:C.gray}}>{fr(c.inicio,c.fin)}</div>}</div>
       <div style={{fontSize:11,color:C.gray,textAlign:"right"}}>Se actualiza solo{rapHora?" · "+rapHora:""}</div>
     </div></Card>
     {/* Ronda 17b: «En vivo», como el antiguo GP3 Live: lo vendido en la fecha activa, en grande. Unidades y facturado (bruto, con IVA) de lo registrado en la app. */}
     {(()=>{const vivo=(ico,tit,n,uni,plata,col,nota)=>(<div style={{background:C.dark3,border:`1px solid ${C.border}`,borderTop:`3px solid ${col}`,borderRadius:12,padding:"12px 14px"}}>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,letterSpacing:1,color:C.gray,fontWeight:700,textTransform:"uppercase",overflowWrap:"anywhere"}}>{ico} {tit}</div>
       <div style={{display:"flex",alignItems:"baseline",flexWrap:"wrap",columnGap:6,rowGap:0,marginTop:2}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:40,fontWeight:900,lineHeight:1,color:col}}>{n}</span><span style={{fontSize:13,color:C.gray,fontWeight:700}}>{uni}</span></div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:17,fontWeight:700,color:C.text,marginTop:4}}>{plata}</div>
       {nota&&<div style={{fontSize:11,color:C.gray,marginTop:2}}>{nota}</div>}</div>);
      return(<Card><div style={{padding:"10px 12px 12px"}}>
       <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,letterSpacing:2,fontWeight:900,color:C.red}}>● EN VIVO</span><span style={{fontSize:11,color:C.gray}}>vendido en la fecha · bruto</span></div>
       <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:10}}>
        {vivo("🛞","Neumáticos",r?(r.esManual?"a mano":String(r.unidadesNeu)):"–",r&&r.esManual?"":"u.",r?fmtA(r.ventaBrutaNeu):"–",C.green,r&&r.esManual?"venta NETA (sin IVA) cargada a mano en Administración":null)}
        {vivo("🎫","Entradas",r?String(r.entrUnidades):"–","u.",r?fmtA(r.entrAutoBruto):"–","#2b8fd0",null)}
        {vivo("🛍","Merch",r?String(r.merchUnidades):"–","u.",r?fmtA(r.merchAutoBruto):"–","#8e44ad",null)}
        {vivo("📋","Inscripciones",r?String(r.inscCantVentas):"–",r&&r.inscCantVentas===1?"pagó":"pagaron",r?fmtA(r.inscAutoBruto):"–",C.yellow,(rapInsc===null||ins.length===0)?null:("de "+ins.length+" inscritos"))}
       </div></div></Card>);})()}
     {cats.length>0&&(<Card><CardHeader>Inscritos por categoría</CardHeader><div style={{padding:12,display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:8}}>
       {cats.map(([k,v])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"8px 10px"}}><span style={{fontWeight:700,fontSize:13}}>{k}</span><b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:20,color:C.red}}>{v}</b></div>))}
     </div></Card>)}
     {r&&(<Card style={{border:`2px solid ${r.resultado>=0?C.green:C.red}`}}><div style={{padding:16,textAlign:"center"}}>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:2,color:C.gray,textTransform:"uppercase"}}>Margen de la fecha (como en Administración)</div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:38,fontWeight:900,color:r.resultado>=0?C.green:C.red,lineHeight:1.1,margin:"4px 0"}}>{fmtA(r.resultado)}</div>
       <div style={{fontSize:12,color:C.gray}}>Ingresos {fmtA(r.ingresos)} · Costos {fmtA(r.costoTotal)}</div>
     </div></Card>)}
     <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:10}}>
       <StatBox label="Σ Márgenes de fechas" value={fmtA(totResultado)} color={totResultado>=0?C.green:C.red}/>
       <StatBox label="Contribución final" value={fmtA(totContribucion)} sub="después de la estructura" color={totContribucion>=0?C.green:C.red}/>
     </div>
     <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
       <Btn color={C.red} onClick={()=>setSub(act)}>Ver la fecha completa</Btn>
       <Btn color={C.gray} onClick={()=>setSub("consolidado")}>Ver consolidado</Btn>
     </div>
     <div style={{fontSize:11,color:C.gray}}>Ventas: se actualizan cada pocos segundos. Inscritos: cada minuto. Costos: los de Administración.</div>
   </div>);})()}
 {sub==="consolidado"&&(
   <div style={{display:"flex",flexDirection:"column",gap:16}}>
     <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}>
       <StatBox label="Ingresos totales" value={fmtA(totIngresos)} color={C.green}/>
       <StatBox label="🎫 Entradas vendidas" value={fmtA(totEntradasBruto)} sub={totEntradasUnid+" entradas"} color="#2b8fd0"/>
       {totMerchBruto>0&&<StatBox label="🛍 Venta merch" value={fmtA(totMerchBruto)} sub={totMerchUnid+" unidades"} color="#8e44ad"/>}
       <StatBox label="📋 Inscripciones pagadas" value={fmtA(totInscBruto)} sub={totInscCant+" pilotos"} color={C.yellow}/>
       <StatBox label="🧾 A facturar" value={fmtA(totFact)} color="#2b8fd0"/>
       <StatBox label="💵 No facturado (efvo+USD)" value={fmtA(totNoFact)} color={C.yellow}/>
       <StatBox label="Σ Márgenes de fechas" value={fmtA(totResultado)} color={totResultado>=0?C.green:C.red}/>
       <StatBox label="Estructura período" value={fmtA(totEstructura)} color={C.orange}/>
       <StatBox label="Utilidad neumáticos" value={fmtA(totUtilNeu)} color={C.yellow}/>
       {totMerchBruto>0&&<StatBox label="🛍 Utilidad merch" value={fmtA(totMerchUtil)} color={totMerchUtil>=0?"#8e44ad":C.red}/>}
     </div>
     <Card style={{border:`2px solid ${totContribucion>=0?C.green:C.red}`}}>
       <div style={{padding:20,textAlign:"center"}}>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,letterSpacing:3,color:C.gray,textTransform:"uppercase"}}>Contribución final del campeonato {temp} ({CT.length} fechas)</div>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:48,fontWeight:900,color:totContribucion>=0?C.green:C.red,letterSpacing:-2,lineHeight:1.1,margin:"6px 0"}}>{fmtA(totContribucion)}</div>
         <div style={{fontSize:13,color:C.gray,maxWidth:560,margin:"0 auto",lineHeight:1.5}}>{totContribucion>=0?"La operación deja excedente después de cubrir la estructura.":"Tras la estructura el resultado es negativo: hay que mejorar márgenes o ingresos por fecha."}</div>
       </div>
     </Card>
     <Card><CardHeader>Detalle por Fecha</CardHeader>
       <div style={{padding:12,overflowX:"auto"}}>
         <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:680}}>
           <thead><tr>{["Fecha","Ingresos","Util. goma","Costo carrera","Margen","Estructura","Contribución","Cob.%"].map(h=>(<th key={h} style={{padding:"8px",textAlign:h==="Fecha"?"left":"right",fontSize:9,color:C.gray,letterSpacing:1,textTransform:"uppercase",borderBottom:`2px solid ${C.red}`,whiteSpace:"nowrap"}}>{h}</th>))}</tr></thead>
           <tbody>{datos.map(d=>{const r=d.r;if(!r)return null;return(<tr key={d.c.id} style={{borderBottom:`1px solid ${C.border}`,cursor:"pointer"}} onClick={()=>setSub(d.c.id)}><td style={{padding:"9px 8px",fontWeight:700}}>{d.c.num} {d.c.nombre}</td><td style={{padding:"9px 8px",textAlign:"right",color:C.green,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>{fmtA(r.ingresos)}</td><td style={{padding:"9px 8px",textAlign:"right",color:C.yellow,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmtA(r.utilidadNeu)}</td><td style={{padding:"9px 8px",textAlign:"right",color:C.gray,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmtA(r.costoCarrera)}</td><td style={{padding:"9px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:r.resultado>=0?C.green:C.red}}>{fmtA(r.resultado)}</td><td style={{padding:"9px 8px",textAlign:"right",color:C.orange,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmtA(r.estFecha)}</td><td style={{padding:"9px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:r.contribucion>=0?C.green:C.red}}>{fmtA(r.contribucion)}</td><td style={{padding:"9px 8px",textAlign:"right",color:r.coberturaPct>=100?C.green:C.orange,fontFamily:"'Barlow Condensed',sans-serif"}}>{r.coberturaPct.toFixed(0)}%</td></tr>);})}</tbody>
           <tfoot><tr style={{borderTop:`2px solid ${C.red}`}}><td style={{padding:"10px 8px",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,letterSpacing:1}}>TOTAL</td><td style={{padding:"10px 8px",textAlign:"right",color:C.green,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900}}>{fmtA(totIngresos)}</td><td style={{padding:"10px 8px",textAlign:"right",color:C.yellow,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900}}>{fmtA(totUtilNeu)}</td><td/><td style={{padding:"10px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:totResultado>=0?C.green:C.red}}>{fmtA(totResultado)}</td><td style={{padding:"10px 8px",textAlign:"right",color:C.orange,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900}}>{fmtA(totEstructura)}</td><td style={{padding:"10px 8px",textAlign:"right",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:totContribucion>=0?C.green:C.red}}>{fmtA(totContribucion)}</td><td/></tr></tfoot>
         </table>
         <div style={{fontSize:11,color:C.gray,marginTop:8}}>Toca una fila para editar esa fecha.</div>
       </div>
     </Card>
     <Card><CardHeader>Estructura de la Empresa (gastos transversales)</CardHeader>
       <div style={{padding:12}}>
         <div style={{fontSize:11,color:C.gray,marginBottom:10,lineHeight:1.4}}>Gastos de todo el negocio. El % GP3 es cuánto de ese gasto es de esta operación; se reparte entre fechas según el % de cada una.</div>
         <div style={{display:"grid",gridTemplateColumns:"1fr 116px 58px 26px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Gasto</span><span style={{textAlign:"right"}}>Valor ARS</span><span style={{textAlign:"center"}}>% GP3</span><span/></div>
         {adm.estructura.map((e,i)=>(<div key={e.id||i} style={{display:"grid",gridTemplateColumns:"1fr 116px 58px 26px",gap:6,alignItems:"center",marginBottom:6}}><input value={e.nombre} onChange={ev=>setEst(i,{nombre:ev.target.value})} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 10px",fontSize:13,outline:"none",width:"100%",fontFamily:"'Barlow',sans-serif"}}/><NumInput value={e.valor} color={C.orange} onChange={v=>setEst(i,{valor:v})}/><input value={e.pctGP3} onChange={ev=>{const x=ev.target.value.replace(/[^\d]/g,"");setEst(i,{pctGP3:x===""?0:Math.min(100,parseInt(x,10))});}} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 6px",fontSize:13,textAlign:"center",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,outline:"none",width:"100%"}}/><button onClick={()=>delEst(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:16}}>×</button></div>))}
         <Btn small outline onClick={addEst} style={{marginTop:6}}>+ Agregar gasto</Btn>
         <div style={{marginTop:12,paddingTop:10,borderTop:`2px solid ${C.red}`,display:"flex",justifyContent:"space-between"}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>ESTRUCTURA GP3 (ponderada)</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.orange,fontSize:18}}>{fmtA(estTotalGP3)}</span></div>
       </div>
     </Card>
   </div>
 )}

 {sub==="banco"&&(
   <div style={{display:"flex",flexDirection:"column",gap:16}}>
     <div style={{fontSize:12,color:C.gray,lineHeight:1.5}}>Conciliación del Banco (Argentina), todo en pesos. Solo <b>transferencias</b>. Las ventas USD se convierten al TC ({tc.toLocaleString("es-AR")}).</div>
     <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}>
       <StatBox label="Esperado: entró" value={fmtA(entradasEsp)} color={C.green}/>
       <StatBox label="Esperado: salió" value={fmtA(gastosTransfARS)} color={C.red}/>
       <StatBox label="Neto esperado" value={fmtA(netoEsperado)} color={netoEsperado>=0?C.green:C.red}/>
       <StatBox label="Neto real (cartola)" value={fmtA(netoReal)} color={netoReal>=0?C.green:C.red}/>
     </div>
     <Card style={{border:`2px solid ${Math.abs(difBanco)<1?C.green:C.orange}`}}>
       <div style={{padding:18,textAlign:"center"}}>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,letterSpacing:3,color:C.gray,textTransform:"uppercase"}}>Diferencia (cartola − app)</div>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:40,fontWeight:900,color:Math.abs(difBanco)<1?C.green:C.orange,letterSpacing:-1,margin:"4px 0"}}>{fmtA(difBanco)}</div>
         <div style={{fontSize:13,color:C.gray}}>{Math.abs(difBanco)<1?"✅ Cuadra.":"Hay diferencia: revisa movimientos o ingresos/gastos por transferencia."}</div>
       </div>
     </Card>
     <Card style={{border:`1px solid ${C.green}55`}}><CardHeader>Adjuntar cartola del banco</CardHeader>
       <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
         <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Baja la cartola de movimientos (Excel/CSV) y adjúntala. La app la cruza con tus ventas y gastos.</div>
         <label style={{display:"inline-flex",alignItems:"center",justifyContent:"center",gap:8,cursor:"pointer",padding:"14px 20px",borderRadius:10,border:`2px dashed ${C.green}`,background:C.green+"11",color:C.green,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:15,letterSpacing:1,textTransform:"uppercase"}}>📎 Adjuntar cartola<input type="file" accept=".xls,.xlsx,.csv,.txt,text/csv,application/vnd.ms-excel" style={{display:"none"}} onChange={adjuntarCartola}/></label>
         {adm[cartKey+"Archivo"]&&(<div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"8px 12px"}}><span style={{fontSize:18}}>📄</span><div style={{flex:1,minWidth:0}}><div style={{fontSize:13,fontWeight:700}}>{adm[cartKey+"Archivo"]}</div><div style={{fontSize:11,color:C.gray}}>{cartola.length} movimientos · {adm[cartKey+"Fecha"]||""}</div></div><button onClick={()=>setAdm({...adm,[cartKey]:[],[cartKey+"Archivo"]:"",[cartKey+"Fecha"]:""})} style={{background:"transparent",border:`1px solid ${C.border2}`,color:C.gray,borderRadius:6,padding:"5px 10px",cursor:"pointer",fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>Quitar</button></div>)}
       </div>
     </Card>
     <Card><CardHeader>Cartola del Banco</CardHeader>
       <div style={{padding:12}}>
         <div style={{display:"grid",gridTemplateColumns:"96px 1fr 92px 120px 22px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Fecha</span><span>Concepto</span><span style={{textAlign:"center"}}>Tipo</span><span style={{textAlign:"right"}}>Monto ARS</span><span/></div>
         {cartola.map((r,i)=>(<div key={r.id||i} style={{display:"grid",gridTemplateColumns:"96px 1fr 92px 120px 22px",gap:6,alignItems:"center",marginBottom:6}}>
           <input value={r.fecha||""} placeholder="01/06" onChange={e=>setCartolaRow(i,{fecha:e.target.value})} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 8px",fontSize:12,outline:"none",width:"100%",fontFamily:"'Barlow',sans-serif"}}/>
           <input value={r.concepto||""} placeholder="Concepto" onChange={e=>setCartolaRow(i,{concepto:e.target.value})} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"9px 10px",fontSize:13,outline:"none",width:"100%",fontFamily:"'Barlow',sans-serif"}}/>
           <button onClick={()=>setCartolaRow(i,{tipo:r.tipo==="out"?"in":"out"})} style={{padding:"8px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${r.tipo==="out"?C.red:C.green}`,background:(r.tipo==="out"?C.red:C.green)+"22",color:r.tipo==="out"?C.red:C.green}}>{r.tipo==="out"?"− Salida":"+ Entrada"}</button>
           <NumInput value={r.monto||0} color={r.tipo==="out"?C.red:C.green} onChange={v=>setCartolaRow(i,{monto:v})}/>
           <button onClick={()=>delCartolaRow(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:16}}>×</button>
         </div>))}
         <Btn small outline onClick={addCartolaRow} style={{marginTop:6}}>+ Agregar movimiento</Btn>
         <div style={{display:"flex",justifyContent:"space-between",marginTop:12,paddingTop:8,borderTop:`2px solid ${C.text}`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1}}>NETO REAL</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:netoReal>=0?C.green:C.red,fontSize:18}}>{fmtA(netoReal)}</span></div>
       </div>
     </Card>
     {cartola.length>0&&(
     <Card style={{border:`2px solid ${cruceRevN===0?C.green:C.orange}`}}><CardHeader>Cruce automático — banco vs app</CardHeader>
       <div style={{padding:12,display:"flex",flexDirection:"column",gap:12}}>
         <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:10}}>
           <StatBox label="Coinciden" value={cruceOkN} color={C.green}/>
           <StatBox label="Por revisar" value={cruceRevN} color={cruceRevN===0?C.green:C.orange}/>
           <StatBox label="Impuestos" value={fmtA(impTotal)} color={C.gray}/>
         </div>
         <div style={{padding:"10px 12px",borderRadius:8,background:cruceRevN===0?"rgba(0,168,132,.1)":"rgba(239,108,0,.1)",border:`1px solid ${cruceRevN===0?C.green:C.orange}`,fontSize:13,color:C.text,fontWeight:700}}>{cruceRevN===0?"✅ Todo cuadra.":"⚠️ Hay "+cruceRevN+" movimiento(s) por revisar."}</div>
         {cruceIn.filter(x=>x.estado!=="ok").map((x,i)=>(<div key={"i"+i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"8px 10px",background:C.dark4,borderRadius:8,borderLeft:`3px solid ${C.red}`}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700}}>{x.fecha} · {x.concepto}</div><div style={{fontSize:11,color:C.red}}>{x.det}</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:15}}>{fmtA(x.monto)}</span></div>))}
         {cruceOut.filter(x=>x.estado==="bad").map((x,i)=>(<div key={"o"+i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"8px 10px",background:C.dark4,borderRadius:8,borderLeft:`3px solid ${C.red}`}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700}}>{x.fecha} · {x.concepto}</div><div style={{fontSize:11,color:C.red}}>{x.det}</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.red,fontSize:15}}>{fmtA(x.monto)}</span></div>))}
       </div>
     </Card>
     )}
   </div>
 )}
</div>
);
}

function CierreDiaPanel({ventas,closedIds,eventoActivo,cierresDia,vendedor,onCerrar}){
const fmtA=(n,m)=>fmt(n||0,m);
const hoy=new Date();const Y=hoy.getFullYear(),Mo=hoy.getMonth(),D=hoy.getDate();
const esHoy=id=>{const f=new Date(id);return f.getFullYear()===Y&&f.getMonth()===Mo&&f.getDate()===D;};
const ev=CIRCUITOS_BASE.find(c=>c.id===eventoActivo);
const abiertasHoy=ventas.filter(v=>!closedIds.has(v.id)&&esHoy(v.id)&&v.circ_id===eventoActivo&&(!v.tipo_venta||v.tipo_venta==="neumatico"));
// Días anteriores de esta fecha que quedaron sin cerrar (13-nov): se pueden cerrar aquí mismo.
const _diaId=id=>diaDe({id});const _hoyCD=_diaId(Date.now());const abiertasAntes={};ventas.forEach(v=>{if(closedIds.has(v.id)||esHoy(v.id)||v.circ_id!==eventoActivo||(v.tipo_venta&&v.tipo_venta!=="neumatico"))return;const d=_diaId(v.id);if(!d||d===_hoyCD)return;(abiertasAntes[d]=abiertasAntes[d]||[]).push(v);});
const tot={};let units=0;const metodos={};
abiertasHoy.forEach(v=>{units+=v.total_unidades||0;getPagos(v).forEach(p=>{const k=p.metodo||"otro";if(k!=="pendiente")tot[p.moneda]=(tot[p.moneda]||0)+p.monto;if(!metodos[k])metodos[k]={usd:0,ars:0,cnt:0};if(p.moneda==="USD")metodos[k].usd+=p.monto;else metodos[k].ars+=p.monto;metodos[k].cnt++;});});
const metLabels={efectivo_usd:"💵 Efectivo USD",transferencia:"🏦 Transferencia",efectivo_ars:"🇦🇷 Efectivo ARS",debito:"💳 Débito/Crédito",otro:"Otro",pendiente:"⏳ Pendiente de cobro"};
const cierresEvento=cierresDia.filter(c=>c.circ_id===eventoActivo).sort((a,b)=>b.id-a.id);
return(
<Card style={{border:`1px solid ${C.green}55`}}>
 <div style={{padding:"12px 16px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
   <div style={{width:3,height:16,background:C.green,borderRadius:2}}/>
   <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:3,textTransform:"uppercase",color:C.text}}>Cierre del Día</span>
   <span style={{marginLeft:"auto",fontSize:11,color:C.gray}}>{ev?ev.nombre:"—"} · {HOY}</span>
 </div>
 <div style={{padding:14,display:"flex",flexDirection:"column",gap:12}}>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:10}}>
     <StatBox label="Total USD hoy" value={fmtA(tot["USD"]||0,"USD")} color={C.green}/>
     <StatBox label="Total ARS hoy" value={fmtA(tot["ARS"]||0,"ARS")} color={C.yellow}/>
     <StatBox label="Neumáticos" value={units} color={C.red}/>
     <StatBox label="Ventas del día" value={abiertasHoy.length} color={C.text}/>
   </div>
   {Object.keys(metodos).length>0&&(
     <div>
       <Label>Medios de pago (hoy)</Label>
       <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:4}}>
         {Object.entries(metodos).map(([k,d])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",alignItems:"center",fontSize:13,padding:"5px 0",borderBottom:`1px solid ${C.border}`}}><span>{metLabels[k]||k} <span style={{color:C.gray,fontSize:11}}>· {d.cnt}</span></span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>{d.usd>0?fmtA(d.usd,"USD"):""}{d.usd>0&&d.ars>0?" · ":""}{d.ars>0?fmtA(d.ars,"ARS"):""}</span></div>))}
       </div>
     </div>
   )}
   <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Al cerrar, estas ventas se archivan y la lista del día queda limpia. <b>No se borran</b>: siguen en el total del evento.</div>
   <Btn full color={C.green} disabled={abiertasHoy.length===0} onClick={()=>onCerrar(abiertasHoy,vendedor)}>{abiertasHoy.length>0?("🏁 Cerrar el día — "+abiertasHoy.length+" venta"+(abiertasHoy.length!==1?"s":"")):"No hay ventas abiertas hoy"}</Btn>
   {Object.keys(abiertasAntes).sort().map(d=>(<Btn key={d} full color={C.orange} onClick={()=>onCerrar(abiertasAntes[d],vendedor,d)}>{"🗂 Cerrar día anterior "+d.split("-").reverse().slice(0,2).join("/")+" — "+abiertasAntes[d].length+" venta"+(abiertasAntes[d].length!==1?"s":"")}</Btn>))}
   {cierresEvento.length>0&&(
     <div style={{marginTop:6}}>
       <Label>Cierres de {ev?ev.nombre:"este evento"}</Label>
       <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:6}}>
         {cierresEvento.map((c,i)=>(<div key={c.id||i} style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"10px 12px",borderLeft:`3px solid ${C.green}`}}>
           <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:6}}>
             <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14}}>{c.fecha}{c.hora?" · "+c.hora:""}</div><div style={{fontSize:11,color:C.gray}}>{c.vendedor||"—"} · {c.numVentas||0} ventas · {c.unidades||0} u. · {c.inscritos||0} inscritos</div></div>
             <div style={{textAlign:"right"}}>{c.totales&&c.totales["USD"]?<div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:15}}>{fmtA(c.totales["USD"],"USD")}</div>:null}{c.totales&&c.totales["ARS"]?<div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.yellow,fontSize:15}}>{fmtA(c.totales["ARS"],"ARS")}</div>:null}</div>
           </div>
         </div>))}
       </div>
     </div>
   )}
 </div>
</Card>
);
}

function QRScanner({onScan,color}){
 const videoRef=useRef(null);
 const canvasRef=useRef(null);
 const [estado,setEstado]=useState("init");
 const [manual,setManual]=useState("");
 const [ultimo,setUltimo]=useState("");
 const lastRef=useRef(0);
 const ctrlRef=useRef({stop:false,stream:null,raf:null});
 const loadJsQR=()=>new Promise((res,rej)=>{if(window.jsQR)return res(window.jsQR);const s=document.createElement("script");s.src="https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";s.onload=()=>res(window.jsQR);s.onerror=()=>rej(new Error("nojsqr"));document.head.appendChild(s);});
 const hit=(val)=>{val=(""+(val||"")).trim();const now=Date.now();if(val&&now-lastRef.current>2500){lastRef.current=now;setUltimo(val);onScan(val);}};
 const start=async()=>{
   const ctrl=ctrlRef.current;ctrl.stop=false;
   if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){setEstado("nocam");return;}
   try{
     const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}}});
     ctrl.stream=stream;
     const v=videoRef.current;if(!v){stream.getTracks().forEach(t=>t.stop());return;}
     v.srcObject=stream;v.setAttribute("playsinline","true");v.setAttribute("muted","true");v.muted=true;
     await v.play().catch(()=>{});
     setEstado("scanning");
     let detector=null;
     if("BarcodeDetector" in window){try{detector=new window.BarcodeDetector({formats:["qr_code"]});}catch(e){detector=null;}}
     let jsq=null;
     if(!detector){try{jsq=await loadJsQR();}catch(e){jsq=null;}}
     const tick=async()=>{
       if(ctrl.stop)return;
       try{
         if(detector){const codes=await detector.detect(v);if(codes&&codes.length)hit(codes[0].rawValue);}
         else if(jsq&&v.videoWidth){const w=v.videoWidth,h=v.videoHeight;const cv=canvasRef.current;cv.width=w;cv.height=h;const cx=cv.getContext("2d",{willReadFrequently:true});cx.drawImage(v,0,0,w,h);const img=cx.getImageData(0,0,w,h);const code=jsq(img.data,w,h);if(code&&code.data)hit(code.data);}
       }catch(e){}
       ctrl.raf=requestAnimationFrame(tick);
     };
     ctrl.raf=requestAnimationFrame(tick);
   }catch(e){setEstado("nocam");}
 };
 const stopCam=()=>{const c=ctrlRef.current;c.stop=true;if(c.raf)cancelAnimationFrame(c.raf);if(c.stream){c.stream.getTracks().forEach(t=>t.stop());c.stream=null;}};
 useEffect(()=>{start();return stopCam;},[]);
 const col=color||C.green;
 const activa=estado==="init"||estado==="scanning";
 return(
   <Card><CardHeader>📷 Escanear QR del invitado VIP</CardHeader>
     <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
       {activa&&(
         <div style={{position:"relative",borderRadius:12,overflow:"hidden",background:"#000",aspectRatio:"1/1",maxWidth:340,margin:"0 auto",width:"100%"}}>
           <video ref={videoRef} style={{width:"100%",height:"100%",objectFit:"cover"}} muted playsInline/>
           <div style={{position:"absolute",inset:"18%",border:`3px solid ${col}`,borderRadius:14,boxShadow:"0 0 0 9999px rgba(0,0,0,.25)"}}/>
         </div>
       )}
       <canvas ref={canvasRef} style={{display:"none"}}/>
       {estado==="scanning"&&<div style={{textAlign:"center",fontSize:12,color:C.gray}}>Apunta al QR que le llegó por mail. Detecta solo.</div>}
       {ultimo&&<div style={{textAlign:"center",fontSize:12,color:col,fontWeight:700}}>✓ Último leído: {ultimo}</div>}
       {estado==="nocam"&&(
         <div style={{background:C.dark4,border:`1px solid ${C.orange}55`,borderRadius:10,padding:"12px 14px",fontSize:12,color:C.gray,lineHeight:1.4}}>📵 No se pudo abrir la cámara. Toca <b style={{color:col}}>"Activar cámara"</b> y permite el acceso, o ingresa el código del QR a mano:</div>
       )}
       {(estado==="nocam"||estado==="init")&&(
         <Btn full color={col} onClick={()=>{stopCam();setEstado("init");setTimeout(start,80);}}>📷 Activar cámara</Btn>
       )}
       <div style={{display:"grid",gridTemplateColumns:"1fr auto",gap:8}}>
         <Input placeholder="Código del QR (manual)" value={manual} onChange={e=>setManual(e.target.value)} onKeyDown={e=>e.key==="Enter"&&manual.trim()&&(onScan(manual.trim()),setUltimo(manual.trim()),setManual(""))}/>
         <Btn color={col} onClick={()=>{if(manual.trim()){onScan(manual.trim());setUltimo(manual.trim());setManual("");}}} disabled={!manual.trim()}>Validar</Btn>
       </div>
     </div>
   </Card>
 );
}

function VipPanel(){
const [sponsors,setSponsors]=useState([]);
const [counts,setCounts]=useState({});
const [estado,setEstado]=useState("cargando");
const [edit,setEdit]=useState(null);
const [monId,setMonId]=useState(null);
const [regs,setRegs]=useState(null);
const [q,setQ]=useState("");
const [tv,setTv]=useState("");
const linkPub=(id)=>location.origin+"/vip.html?id="+encodeURIComponent(id);
const resumen=(rs)=>{let d1=0,d2=0,d3=0;(rs||[]).forEach(r=>{if(r.d1)d1++;if(r.d2)d2++;if(r.d3)d3++;});return{total:(rs||[]).length,d1,d2,d3};};
const toastV=(m)=>{setTv(m);setTimeout(()=>setTv(""),1800);};
const copiar=(t)=>{try{navigator.clipboard.writeText(t);toastV("Link copiado ✓");}catch(e){toastV("Copia: "+t);}};
const cargar=async()=>{
 try{
  const r=await fetch(withKey(SHEETS_URL+"?tipo=vip_sponsors&t="+Date.now()));
  const j=await r.json();const sp=j.sponsors||[];
  setSponsors(sp);setEstado(sp.length?"ok":"vacio");
  const cs={};
  await Promise.all(sp.map(async s=>{try{const rr=await fetch(withKey(SHEETS_URL+"?tipo=vip_reg&id="+encodeURIComponent(s.id)+"&t="+Date.now()));const jj=await rr.json();cs[s.id]=resumen(jj.registros);}catch(e){cs[s.id]={total:0,d1:0,d2:0,d3:0};}}));
  setCounts(cs);
 }catch(e){setEstado("error");}
};
useEffect(()=>{cargar();},[]);
const abrirNuevo=()=>setEdit({_isEdit:false,id:"",nombre:"",color:"#E3B84B",evento:"",lugar:"",cupo_dia:0,dias:["","",""],activo:true});
const abrirEdit=(s)=>setEdit({_isEdit:true,id:s.id,nombre:s.nombre,color:s.color||"#E3B84B",evento:s.evento||"",lugar:s.lugar||"",cupo_dia:s.cupo_dia||0,dias:(s.dias||[]).concat(["","",""]).slice(0,3),activo:s.activo!==false});
const guardarSp=async()=>{
 const e=edit;
 const id=(e.id||"").trim().toLowerCase().replace(/[^a-z0-9]/g,"");
 if(!id){toastV("Pon un ID");return;}
 if(!(e.nombre||"").trim()){toastV("Pon el nombre");return;}
 if(!e._isEdit&&sponsors.some(s=>s.id===id)){toastV("Ya existe ese ID");return;}
 const sponsor={id,nombre:e.nombre.trim(),color:e.color||"#888888",evento:(e.evento||"").trim(),lugar:(e.lugar||"").trim(),cupo_dia:parseInt(e.cupo_dia||0,10)||0,dias:(e.dias||[]).map(x=>(x||"").trim()).filter(x=>x),activo:!!e.activo};
 await syncSheets("vip_sponsor_save",{sponsor});
 setEdit(null);toastV(e._isEdit?"Sponsor actualizado ✓":"Sponsor creado ✓");
 setTimeout(cargar,1400);
};
const borrarSp=async(s)=>{
 if(!window.confirm('¿Borrar "'+s.nombre+'"? Los invitados ya cargados quedan a salvo.'))return;
 await syncSheets("vip_sponsor_delete",{id:s.id});
 toastV("Sponsor borrado ✓");setTimeout(cargar,1400);
};
const abrirMon=async(id)=>{setMonId(id);setRegs(null);setQ("");try{const r=await fetch(withKey(SHEETS_URL+"?tipo=vip_reg&id="+encodeURIComponent(id)+"&t="+Date.now()));const j=await r.json();setRegs(j.registros||[]);}catch(e){setRegs([]);}};
const recargarMon=async()=>{if(!monId)return;try{const r=await fetch(withKey(SHEETS_URL+"?tipo=vip_reg&id="+encodeURIComponent(monId)+"&t="+Date.now()));const j=await r.json();setRegs(j.registros||[]);setCounts(c=>({...c,[monId]:resumen(j.registros)}));}catch(e){}};
const borrarReg=async(rid)=>{if(!window.confirm("¿Borrar este invitado? Su QR dejará de ser válido."))return;setRegs(prev=>(prev||[]).filter(x=>x.id!==rid));await syncSheets("vip_reg_delete",{sponsor_id:monId,id:rid});toastV("Invitado borrado ✓");};
const Tt=()=>tv?(<div style={{position:"fixed",top:16,left:"50%",transform:"translateX(-50%)",zIndex:9999,padding:"10px 18px",borderRadius:9,background:C.green,color:"#fff",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,letterSpacing:1,boxShadow:"0 8px 28px rgba(0,0,0,.25)"}}>{tv}</div>):null;

if(edit){
 const e=edit;const setF=(k,v)=>setEdit({...e,[k]:v});const setD=(i,v)=>{const d=[...e.dias];d[i]=v;setEdit({...e,dias:d});};
 return(<div style={{maxWidth:560}}>
  <Tt/>
  <button onClick={()=>setEdit(null)} style={{background:"none",border:0,color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer",marginBottom:8}}>‹ Volver</button>
  <Card>
   <CardHeader>{e._isEdit?"Editar sponsor":"Nuevo sponsor"}</CardHeader>
   <div style={{padding:16}}>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
     <Field label="ID (sin espacios)"><Input value={e.id} disabled={e._isEdit} placeholder="ej. mobil" onChange={ev=>setF("id",ev.target.value)} style={e._isEdit?{opacity:.6}:{}}/></Field>
     <Field label="Color"><div style={{display:"flex",gap:8,alignItems:"center"}}><input type="color" value={e.color} onChange={ev=>setF("color",ev.target.value)} style={{width:46,height:42,padding:2,borderRadius:8,border:`1px solid ${C.border2}`,cursor:"pointer",flexShrink:0}}/><Input value={e.color} onChange={ev=>setF("color",ev.target.value)}/></div></Field>
    </div>
    <Field label="Nombre del sponsor"><Input value={e.nombre} placeholder="Ej. Mobil" onChange={ev=>setF("nombre",ev.target.value)}/></Field>
    <Field label="Evento"><Input value={e.evento} placeholder="Ej. Mobil — Concordia 2026" onChange={ev=>setF("evento",ev.target.value)}/></Field>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
     <Field label="Lugar"><Input value={e.lugar} placeholder="Autódromo de..." onChange={ev=>setF("lugar",ev.target.value)}/></Field>
     <Field label="Cupo por día (0 = sin tope)"><Input type="number" value={e.cupo_dia} onChange={ev=>setF("cupo_dia",ev.target.value)}/></Field>
    </div>
    <Label>Días de la fecha</Label>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:14}}>
     <Input value={e.dias[0]} placeholder="Día 1" onChange={ev=>setD(0,ev.target.value)}/>
     <Input value={e.dias[1]} placeholder="Día 2" onChange={ev=>setD(1,ev.target.value)}/>
     <Input value={e.dias[2]} placeholder="Día 3" onChange={ev=>setD(2,ev.target.value)}/>
    </div>
    <label style={{display:"flex",alignItems:"center",gap:9,cursor:"pointer",marginBottom:14}}><input type="checkbox" checked={e.activo} onChange={ev=>setF("activo",ev.target.checked)}/><span style={{fontSize:14,color:C.text,fontWeight:600}}>Registro abierto (activo)</span></label>
    <Btn full onClick={guardarSp}>{e._isEdit?"Guardar cambios":"Crear sponsor"}</Btn>
   </div>
  </Card>
 </div>);
}

if(monId){
 const sp=sponsors.find(s=>s.id===monId)||{};
 const d=(sp.dias||[]).concat(["Día 1","Día 2","Día 3"]).slice(0,3);
 const r=resumen(regs||[]);
 const qq=q.trim().toLowerCase();
 const filt=regs===null?null:(qq?regs.filter(x=>((x.nombre||"")+" "+(x.email||"")+" "+(x.vip_code||"")).toLowerCase().includes(qq)):regs);
 return(<div>
  <Tt/>
  <button onClick={()=>setMonId(null)} style={{background:"none",border:0,color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer",marginBottom:8}}>‹ Volver a sponsors</button>
  <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,flexWrap:"wrap"}}>
   <span style={{width:18,height:18,borderRadius:5,background:sp.color,border:"1px solid rgba(0,0,0,.15)"}}/>
   <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20}}>{sp.nombre}</div><div style={{fontSize:10,color:C.red,letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>Invitados VIP · en vivo</div></div>
   <div style={{marginLeft:"auto",display:"flex",gap:8}}>
    <Btn small outline onClick={()=>copiar(linkPub(sp.id))}>⧉ Link</Btn>
    <Btn small outline onClick={recargarMon}>↻</Btn>
   </div>
  </div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(86px,1fr))",gap:10,marginBottom:14}}>
   <StatBox label="Invitados" value={r.total} color={sp.color||C.red}/>
   <StatBox label={d[0]} value={r.d1} color={C.text}/>
   <StatBox label={d[1]} value={r.d2} color={C.text}/>
   <StatBox label={d[2]} value={r.d3} color={C.text}/>
  </div>
  <Input placeholder="🔎 Buscar por nombre, email o código..." value={q} onChange={ev=>setQ(ev.target.value)} style={{marginBottom:12}}/>
  <Card>
   {filt===null?(<div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando invitados...</div>):
    filt.length===0?(<div style={{padding:24,textAlign:"center",color:C.gray2}}>{qq?"Sin resultados.":"Todavía no hay invitados cargados."}</div>):
    (<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
     <thead><tr>{["Invitado","Email","Días","Código QR",""].map((h,i)=>(<th key={i} style={{textAlign:"left",fontSize:9,letterSpacing:1,textTransform:"uppercase",color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",padding:"8px 10px",borderBottom:`1px solid ${C.border}`}}>{h}</th>))}</tr></thead>
     <tbody>{filt.map(x=>{const dd=[x.d1?d[0]:"",x.d2?d[1]:"",x.d3?d[2]:""].filter(Boolean).join(", ");return(<tr key={x.id}>
      <td style={{padding:"9px 10px",fontSize:13,borderBottom:`1px solid ${C.border}`,fontWeight:700}}>{x.nombre}</td>
      <td style={{padding:"9px 10px",fontSize:12,borderBottom:`1px solid ${C.border}`,color:C.gray}}>{x.email||"—"}</td>
      <td style={{padding:"9px 10px",fontSize:12,borderBottom:`1px solid ${C.border}`}}>{dd||"—"}</td>
      <td style={{padding:"9px 10px",borderBottom:`1px solid ${C.border}`}}><span style={{fontFamily:"monospace",fontSize:11,color:C.gray,background:C.dark4,padding:"2px 6px",borderRadius:5}}>{x.vip_code||"—"}</span></td>
      <td style={{padding:"9px 10px",borderBottom:`1px solid ${C.border}`,textAlign:"right"}}><span onClick={()=>borrarReg(x.id)} style={{cursor:"pointer",color:C.gray2,fontWeight:900,padding:"2px 7px"}}>✕</span></td>
     </tr>);})}</tbody>
    </table></div>)}
  </Card>
 </div>);
}

return(<div>
 <Tt/>
 <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,flexWrap:"wrap"}}>
  <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20}}>⭐ Sponsors VIP</div><div style={{fontSize:10,color:C.red,letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>Autoadministrable</div></div>
  <div style={{marginLeft:"auto",display:"flex",gap:8}}>
   <Btn small outline onClick={cargar}>↻ Actualizar</Btn>
   <Btn small onClick={abrirNuevo}>+ Nuevo sponsor</Btn>
  </div>
 </div>
 {estado==="cargando"&&<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando sponsors...</div></Card>}
 {estado==="error"&&<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>No se pudo conectar.<div style={{marginTop:10}}><Btn small outline onClick={cargar}>Reintentar</Btn></div></div></Card>}
 {estado==="vacio"&&<Card><div style={{padding:24,textAlign:"center",color:C.gray2}}>Todavía no hay sponsors. Crea el primero. 👇</div></Card>}
 {sponsors.map(s=>{const c=counts[s.id]||{total:0};const cupo=(s.cupo_dia&&s.cupo_dia>0)?(s.cupo_dia+" por día"):"Sin tope";return(
  <Card key={s.id} style={{marginBottom:12}}>
   <div style={{padding:"12px 15px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:9,flexWrap:"wrap"}}>
    <span style={{width:14,height:14,borderRadius:4,background:s.color,border:"1px solid rgba(0,0,0,.15)"}}/>
    <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:17,fontWeight:800}}>{s.nombre}</span>
    <Badge color={s.activo?C.green:C.gray2} small>{s.activo?"Activo":"Inactivo"}</Badge>
    <span style={{marginLeft:"auto",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20,color:s.color}}>{c.total}</span>
    <span style={{fontSize:10,color:C.gray,textTransform:"uppercase",letterSpacing:1}}>invit.</span>
   </div>
   <div style={{padding:"13px 15px",fontSize:13,color:C.gray,lineHeight:1.7}}>
    <b style={{color:C.text}}>Evento:</b> {s.evento||"—"} · <b style={{color:C.text}}>Lugar:</b> {s.lugar||"—"}<br/>
    <b style={{color:C.text}}>Cupo:</b> {cupo} · <b style={{color:C.text}}>Días:</b> {s.dias&&s.dias.length?s.dias.join(" · "):"—"} · <b style={{color:C.text}}>ID:</b> <span style={{fontFamily:"monospace",fontSize:11,background:C.dark4,padding:"2px 6px",borderRadius:5}}>{s.id}</span>
   </div>
   <div style={{padding:"11px 15px",borderTop:`1px solid ${C.border}`,display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
    <div style={{flex:1,minWidth:180,background:C.dark4,border:`1px dashed ${C.border2}`,borderRadius:8,padding:"8px 11px",fontSize:12,color:C.gray,wordBreak:"break-all"}}>{linkPub(s.id)}</div>
    <Btn small outline onClick={()=>copiar(linkPub(s.id))}>⧉ Copiar link</Btn>
   </div>
   <div style={{padding:"0 15px 13px",display:"flex",gap:8,flexWrap:"wrap"}}>
    <Btn small onClick={()=>abrirMon(s.id)}>👥 Ver invitados</Btn>
    <Btn small outline onClick={()=>abrirEdit(s)}>✎ Editar</Btn>
    <Btn small outline color={C.red} style={{marginLeft:"auto"}} onClick={()=>borrarSp(s)}>🗑 Borrar</Btn>
   </div>
  </Card>
 );})}
</div>);
}

/* ===== STAFF GP3 — pases anuales de staff con foto (tarjeta plateada) ===== */
function StaffPanel(){
const [lista,setLista]=useState(null);
const [edit,setEdit]=useState(null);
const [tv,setTv]=useState("");
const [fotoVer,setFotoVer]=useState(0);
const [fotoEstado,setFotoEstado]=useState("");
const fotoRef=useRef(null);
const toastV=(m)=>{setTv(m);setTimeout(()=>setTv(""),2400);};
const cargar=async()=>{
 try{
  const r=await fetch(withKey(SHEETS_URL+"?tipo=staff_list&t="+Date.now()));
  const j=await r.json();
  setLista(j.staff||[]);
 }catch(e){setLista([]);}
};
useEffect(()=>{cargar();},[]);
const dniLimpio=(x)=>((x||"").toString().replace(/\D/g,""));
const fotoSrc=(dni)=>dni?(FOTO_URL+"?id="+dni+"&v="+fotoVer):"";
const elegirFoto=()=>{if(fotoRef.current)fotoRef.current.click();};
const subirFotoStaff=async(ev)=>{
 const file=ev.target.files&&ev.target.files[0];ev.target.value="";
 if(!file||!edit)return;
 const id=dniLimpio(edit.dni);
 if(!id){setFotoEstado("error");alert("Carga primero el DNI: la foto se guarda con ese número.");return;}
 if(file.size>8*1024*1024){setFotoEstado("error");alert("La foto es muy grande (máx 8 MB).");return;}
 setFotoEstado("subiendo");
 const rd=new FileReader();
 rd.onload=async()=>{
  try{
   const res=await fetch(FOTO_URL+"?id="+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({b64:String(rd.result)})});
   const j=await res.json().catch(()=>({}));
   if(res.ok&&j.ok){setFotoEstado("ok");setFotoVer(v=>v+1);toastV("Foto guardada ✓");}
   else{setFotoEstado("error");alert("No se pudo guardar la foto.");}
  }catch(e){setFotoEstado("error");alert("Error de red al subir la foto.");}
 };
 rd.readAsDataURL(file);
};
const borrarFotoStaff=async()=>{
 if(!edit)return;const id=dniLimpio(edit.dni);if(!id)return;
 if(!window.confirm("¿Borrar la foto? El pase saldrá sin foto hasta que cargues otra."))return;
 setFotoEstado("subiendo");
 try{
  const res=await fetch(FOTO_URL+"?id="+id,{method:"DELETE"});
  if(res.ok){setFotoEstado("vacia");setFotoVer(v=>v+1);}else{setFotoEstado("error");}
 }catch(e){setFotoEstado("error");}
};
const abrirNuevo=()=>{setFotoEstado("");setEdit({id:"",nombre:"",apellido:"",cargo:"",dni:"",email:""});};
const abrirEdit=(x)=>{setFotoEstado("");setEdit({id:x.id,nombre:x.nombre||"",apellido:x.apellido||"",cargo:x.cargo||"",dni:x.dni||"",email:x.email||""});};
const guardar=async()=>{
 const e=edit;
 if(!(e.nombre||"").trim()){toastV("Falta el nombre");return;}
 if(!(e.cargo||"").trim()){toastV("Falta el cargo");return;}
 if(!dniLimpio(e.dni)){toastV("Falta el DNI (con él se guarda la foto)");return;}
 if(!(e.email||"").trim()||e.email.indexOf("@")<0){toastV("Falta un email válido");return;}
 await syncSheets("staff_save",{staff:{id:e.id||"",nombre:e.nombre.trim(),apellido:(e.apellido||"").trim(),cargo:e.cargo.trim(),dni:dniLimpio(e.dni),email:e.email.trim()}});
 setEdit(null);
 toastV(e.id?"Staff actualizado ✓ · el pase sale por correo":"Staff creado ✓ · el pase sale por correo");
 setTimeout(cargar,2500);
};
const reenviar=async(x)=>{
 await syncSheets("staff_enviar",{id:x.id});
 toastV("Pase reenviado a "+(x.email||"su correo"));
 setTimeout(cargar,2500);
};
const borrar=async(x)=>{
 if(!window.confirm('¿Borrar a "'+((x.nombre||"")+" "+(x.apellido||"")).trim()+'"? Su QR dejará de ser válido.'))return;
 setLista(prev=>(prev||[]).filter(y=>y.id!==x.id));
 await syncSheets("staff_delete",{id:x.id});
 toastV("Staff borrado ✓");
 setTimeout(cargar,2000);
};
const Tt=()=>tv?(<div style={{position:"fixed",top:16,left:"50%",transform:"translateX(-50%)",zIndex:9999,padding:"10px 18px",borderRadius:9,background:C.green,color:"#fff",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,letterSpacing:1,boxShadow:"0 8px 28px rgba(0,0,0,.25)"}}>{tv}</div>):null;
const estBadge=(x)=>{
 const s=(x.estado||"").toLowerCase();
 if(s==="enviado")return <Badge color={C.green} small>Enviado</Badge>;
 if(s==="error")return <Badge color={C.red} small>Error de envío</Badge>;
 if(s==="sin_email")return <Badge color={C.orange} small>Sin email</Badge>;
 return <Badge color={C.gray2} small>Pendiente</Badge>;
};

if(edit){
 const e=edit;const setF=(k,v)=>setEdit({...e,[k]:v});
 const dni=dniLimpio(e.dni);
 return(<div style={{maxWidth:560}}>
  <Tt/>
  <button onClick={()=>setEdit(null)} style={{background:"none",border:0,color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer",marginBottom:8}}>‹ Volver</button>
  <Card>
   <CardHeader>{e.id?"Editar staff":"Nuevo staff GP3"}</CardHeader>
   <div style={{padding:16}}>
    <div style={{display:"flex",gap:14,alignItems:"flex-start",marginBottom:4}}>
     <div style={{flexShrink:0,textAlign:"center"}}>
      <div style={{width:92,height:92,borderRadius:12,background:C.dark4,border:`1px solid ${C.border2}`,overflow:"hidden",display:"flex",alignItems:"center",justifyContent:"center"}}>
       {dni?(<img key={fotoVer} src={fotoSrc(dni)} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}} onError={ev=>{ev.target.style.display="none";}}/>):(<span style={{fontSize:28}}>🪪</span>)}
      </div>
      <input ref={fotoRef} type="file" accept="image/*" style={{display:"none"}} onChange={subirFotoStaff}/>
      <div style={{display:"flex",flexDirection:"column",gap:5,marginTop:7}}>
       <Btn small outline onClick={elegirFoto} disabled={!dni}>📷 {fotoEstado==="subiendo"?"Subiendo...":"Foto"}</Btn>
       <Btn small outline color={C.gray} onClick={borrarFotoStaff} disabled={!dni}>🗑 Borrar</Btn>
      </div>
      {!dni&&<div style={{fontSize:9,color:C.gray2,marginTop:5,maxWidth:92}}>Carga el DNI para poder subir la foto</div>}
     </div>
     <div style={{flex:1}}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
       <Field label="Nombre"><Input value={e.nombre} placeholder="Ej. Ivonne" onChange={ev=>setF("nombre",ev.target.value)}/></Field>
       <Field label="Apellido"><Input value={e.apellido} placeholder="Apellido" onChange={ev=>setF("apellido",ev.target.value)}/></Field>
      </div>
      <Field label="Cargo"><Input value={e.cargo} placeholder="Ej. Coordinación · Prensa · Seguridad" onChange={ev=>setF("cargo",ev.target.value)}/></Field>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
       <Field label="DNI (clave de la foto)"><Input value={e.dni} inputMode="numeric" placeholder="Solo números" onChange={ev=>setF("dni",ev.target.value)}/></Field>
       <Field label="Email (recibe el pase)"><Input value={e.email} type="email" placeholder="correo@..." onChange={ev=>setF("email",ev.target.value)}/></Field>
      </div>
     </div>
    </div>
    <div style={{fontSize:11,color:C.gray,background:C.dark4,border:`1px dashed ${C.border2}`,borderRadius:8,padding:"9px 12px",marginBottom:14,lineHeight:1.5}}>
     Al guardar, el sistema genera el QR y le envía el <b>pase plateado de STAFF</b> por correo (con botón para Apple/Google Wallet). Es <b>anual</b>: vale toda la temporada. Sube la foto antes de guardar para que salga en el pase.
    </div>
    <Btn full onClick={guardar}>{e.id?"Guardar y reenviar pase":"Crear staff y enviar pase"}</Btn>
   </div>
  </Card>
 </div>);
}

return(<div>
 <Tt/>
 <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,flexWrap:"wrap"}}>
  <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20}}>🪪 Staff GP3</div><div style={{fontSize:10,color:C.red,letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>Pases anuales · con foto · tarjeta plateada</div></div>
  <div style={{marginLeft:"auto",display:"flex",gap:8}}>
   <Btn small outline onClick={cargar}>↻ Actualizar</Btn>
   <Btn small onClick={abrirNuevo}>+ Nuevo staff</Btn>
  </div>
 </div>
 {lista===null&&<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando staff...</div></Card>}
 {lista!==null&&lista.length===0&&<Card><div style={{padding:24,textAlign:"center",color:C.gray2}}>Todavía no hay staff cargado. Crea el primero. 👇</div></Card>}
 {lista!==null&&lista.length>0&&(
  <Card>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:640}}>
    <thead><tr>{["","Nombre","Cargo","DNI","Código QR","Estado",""].map((h,i)=>(<th key={i} style={{textAlign:"left",fontSize:9,letterSpacing:1,textTransform:"uppercase",color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",padding:"8px 10px",borderBottom:`1px solid ${C.border}`}}>{h}</th>))}</tr></thead>
    <tbody>{lista.map(x=>{const d=dniLimpio(x.dni);return(<tr key={x.id}>
     <td style={{padding:"7px 10px",borderBottom:`1px solid ${C.border}`,width:44}}>
      <div style={{width:38,height:38,borderRadius:8,background:C.dark4,overflow:"hidden",display:"flex",alignItems:"center",justifyContent:"center"}}>
       {d?(<img src={fotoSrc(d)} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}} onError={ev=>{ev.target.style.display="none";}}/>):(<span style={{fontSize:15}}>🪪</span>)}
      </div>
     </td>
     <td style={{padding:"9px 10px",fontSize:13,borderBottom:`1px solid ${C.border}`,fontWeight:700}}>{((x.nombre||"")+" "+(x.apellido||"")).trim()}<div style={{fontSize:11,color:C.gray,fontWeight:400}}>{x.email||"—"}</div></td>
     <td style={{padding:"9px 10px",fontSize:12,borderBottom:`1px solid ${C.border}`}}>{x.cargo||"—"}</td>
     <td style={{padding:"9px 10px",fontSize:12,borderBottom:`1px solid ${C.border}`,color:C.gray}}>{x.dni||"—"}</td>
     <td style={{padding:"9px 10px",borderBottom:`1px solid ${C.border}`}}><span style={{fontFamily:"monospace",fontSize:11,color:C.gray,background:C.dark4,padding:"2px 6px",borderRadius:5}}>{x.codigo||"—"}</span></td>
     <td style={{padding:"9px 10px",borderBottom:`1px solid ${C.border}`}}>{estBadge(x)}{x.ingreso?(<div style={{fontSize:9,color:C.gray2,marginTop:3}}>Último ingreso: {x.ingreso.split(" | ").slice(-1)[0]}</div>):null}</td>
     <td style={{padding:"9px 10px",borderBottom:`1px solid ${C.border}`,textAlign:"right",whiteSpace:"nowrap"}}>
      <Btn small outline onClick={()=>reenviar(x)} style={{display:"inline-flex",marginRight:6}}>✉ Reenviar</Btn>
      <Btn small outline onClick={()=>abrirEdit(x)} style={{display:"inline-flex",marginRight:6}}>✎</Btn>
      <span onClick={()=>borrar(x)} style={{cursor:"pointer",color:C.gray2,fontWeight:900,padding:"2px 7px"}}>✕</span>
     </td>
    </tr>);})}</tbody>
   </table></div>
  </Card>
 )}
 <div style={{fontSize:11,color:C.gray2,marginTop:12,lineHeight:1.6}}>
  El pase de staff es <b>anual con foto</b> (tarjeta plateada). En la puerta se escanea el QR con el escáner de siempre: un ingreso por día, válido toda la temporada.
 </div>
</div>);
}

/* Acreditación de PRENSA por carrera (pestaña VIP → 📰 Prensa).
   Los medios piden la acreditación con el link público (acreditacion-prensa.html?f=<carrera>);
   GP3 aprueba aquí y el sistema envía el pase PRENSA con QR. También se puede cargar a mano. */
const PRENSA_CARGOS=["Periodista","Fotógrafo","Camarógrafo","Streaming / transmisión","Conductor / relator","Productor","Creador de contenido","Otro"];
const PRENSA_MEDIOS=["TV","Radio","Diario / revista","Sitio web","Redes sociales","Streaming","Agencia / fotografía","Otro"];
const prensaPin=()=>{try{return sessionStorage.getItem("gp3_prensa_pin")||"";}catch(e){return "";}};
async function prensaPost(type,data){
 try{
  const r=await fetch(withKey(SHEETS_URL),{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({type,key:PANEL_KEY,pin:prensaPin(),...data})});
  const j=await r.json();
  return j&&typeof j==="object"?j:{ok:false,error:"Respuesta inválida"};
 }catch(e){return {ok:false,error:"red",red:true};}
}
function PrensaPanel(){
const [carreras,setCarreras]=useState(null);
const [fid,setFid]=useState("");
const [lista,setLista]=useState(null);
const [filtro,setFiltro]=useState("todos");
const [q,setQ]=useState("");
const [edit,setEdit]=useState(null);
const [busy,setBusy]=useState("");
const [tv,setTv]=useState(null);
const [pideP,setPideP]=useState(false);
const [pinTxt,setPinTxt]=useState("");
const [reloj,setReloj]=useState(true);
const [ancho,setAncho]=useState(typeof window!=="undefined"?window.innerWidth:1200);
const fidRef=useRef("");
const toastV=(m,tipo)=>{const t=tipo===true?"mal":(tipo||"ok");setTv({m,t});setTimeout(()=>setTv(null),t==="ok"?2600:4600);};
useEffect(()=>{const f=()=>setAncho(window.innerWidth);window.addEventListener("resize",f);return()=>window.removeEventListener("resize",f);},[]);
const cargarCarreras=async()=>{
 try{
  const r=await fetch(withKey(SHEETS_URL+"?tipo=prensa_carreras&todas=1&t="+Date.now()));
  const j=await r.json();const cs=(j&&j.carreras)||[];
  setCarreras(cs);
  setFid(prev=>prev&&cs.some(c=>c.id===prev)?prev:((cs.find(c=>c.abierta)||cs[cs.length-1]||{}).id||""));
 }catch(e){setCarreras([]);}
};
const cargar=async(f)=>{
 const id=f===undefined?fidRef.current:f;if(!id){setLista([]);return;}
 try{
  const r=await fetch(withKey(SHEETS_URL+"?tipo=prensa_list&f="+encodeURIComponent(id)+"&pin="+encodeURIComponent(prensaPin())+"&t="+Date.now()));
  const j=await r.json();
  if(id!==fidRef.current)return; // llegó tarde: ya se eligió otra carrera
  if(j&&j.ok){setLista(j.prensa||[]);setReloj(j.reloj!==false);setPideP(false);}
  else if(j&&j.error==="pin"){setPideP(true);setLista([]);}
  else{setLista([]);toastV("No se pudo leer la lista",true);}
 }catch(e){if(id===fidRef.current){setLista(l=>l||[]);toastV("Sin conexión con el servidor",true);}}
};
useEffect(()=>{cargarCarreras();},[]);
useEffect(()=>{fidRef.current=fid;if(fid){setLista(null);cargar(fid);}},[fid]);
const entrarPin=()=>{try{sessionStorage.setItem("gp3_prensa_pin",pinTxt.trim());}catch(e){}setPinTxt("");setLista(null);cargar();};
const carrera=(carreras||[]).find(c=>c.id===fid)||null;
const link=fid?(window.location.origin+"/acreditacion-prensa.html?f="+encodeURIComponent(fid)):"";
const copiar=async()=>{try{await navigator.clipboard.writeText(link);toastV("Link copiado ✓");}catch(e){window.prompt("Copia el link:",link);}};
const textoWA=carrera?("Acreditación de prensa · "+carrera.nombre+(carrera.lugar?" · "+carrera.lugar:"")+" ("+(carrera.fecha_txt||"")+"). Solicítala aquí: "+link):"";
const accion=async(x,type,okMsg,extra)=>{
 setBusy(x.id+type);
 const r=await prensaPost(type,{id:x.id,...(extra||{})});
 setBusy("");
 if(r.ok)toastV(okMsg);
 else if(r.red)toastV("No pude confirmar la respuesta; revisa la lista","warn");
 else if(r.error==="pin"){setPideP(true);toastV("Falta el PIN de prensa",true);}
 else toastV("⚠️ "+(r.error||"No se pudo"),true);
 setTimeout(()=>cargar(),r.red?2500:300);
};
const aprobar=(x)=>accion(x,"prensa_aprobar","Aprobado ✓ · pase enviado a "+(x.email||"su correo"));
const rechazar=(x)=>{if(!window.confirm("¿Rechazar a "+(x.nombre+" "+x.apellido).trim()+"? Si tenía pase, su QR deja de valer."))return;accion(x,"prensa_rechazar","Rechazado");};
const pendiente=(x)=>{if(x.codigo&&!window.confirm("Volver a pendiente anula su QR actual. ¿Seguir?"))return;accion(x,"prensa_pendiente","Vuelve a pendiente");};
const reenviar=(x)=>accion(x,"prensa_enviar","Pase reenviado a "+(x.email||"su correo"));
const borrar=(x)=>{if(!window.confirm("¿Borrar a "+(x.nombre+" "+x.apellido).trim()+"? Su QR dejará de ser válido."))return;setLista(p=>(p||[]).filter(y=>y.id!==x.id));accion(x,"prensa_delete","Borrado ✓");};
const vacio=()=>({id:"",fecha_id:fid,nombre:"",apellido:"",documento:"",cargo:"",email:"",medio:"",telefono:"",medios:[],medios_detalle:"",redes:"",dias:[],nota:"",aprobar:true});
const abrirEdit=(x)=>{
 const ms=String(x.medios||"");const [lst,...det]=ms.split(" — ");const arr=lst.split(",").map(s=>s.trim()).filter(s=>PRENSA_MEDIOS.includes(s));
 const detalle=arr.length?det.join(" — "):ms;
 setEdit({id:x.id,fecha_id:x.fecha_id,nombre:x.nombre,apellido:x.apellido,documento:x.documento,cargo:x.cargo,email:x.email,medio:x.medio,telefono:x.telefono,medios:arr,medios_detalle:detalle,redes:x.redes,dias:String(x.dias||"").split(",").map(s=>s.trim()).filter(Boolean),nota:x.nota,aprobar:false,estado:x.estado,fecha0:x.fecha_id});
};
const guardar=async()=>{
 const e=edit;
 if(!e.nombre.trim()||!e.apellido.trim()){toastV("Falta nombre y apellido",true);return;}
 if(String(e.documento).replace(/[^0-9Kk]/g,"").length<6){toastV("Falta el DNI o RUT",true);return;}
 if(!e.cargo){toastV("Elige el cargo",true);return;}
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.email.trim())){toastV("Falta un correo válido",true);return;}
 if(!e.medio.trim()){toastV("Falta el medio o empresa",true);return;}
 if(String(e.telefono).replace(/\D/g,"").length<6){toastV("Falta el teléfono de la empresa",true);return;}
 if(!e.medios.length&&!e.medios_detalle.trim()){toastV("Marca en qué medios transmiten",true);return;}
 setBusy("guardar");
 const {aprobar:ap,estado,fecha0,...p}=e;
 const r=await prensaPost("prensa_save",{prensa:p,aprobar:!!ap});
 setBusy("");
 if(r.ok){toastV(r.aviso?r.aviso:(ap?"Guardado y pase enviado ✓":"Guardado ✓"),r.aviso?"warn":"ok");setEdit(null);if(p.fecha_id!==fid)setFid(p.fecha_id);else cargar();}
 else if(r.red){toastV("No pude confirmar si se guardó. Revisa la lista antes de volver a intentar.","warn");setTimeout(()=>cargar(),2500);}
 else if(r.error==="pin"){setPideP(true);toastV("Falta el PIN de prensa",true);}
 else toastV("⚠️ "+(r.error||"No se pudo guardar"),true);
};
const csv=()=>{
 const cols=[["Carrera","carrera"],["Nombre","nombre"],["Apellido","apellido"],["Documento","documento"],["Cargo","cargo"],["Medio","medio"],["Email","email"],["Teléfono empresa","telefono"],["Medios donde transmite","medios"],["Redes y sitio","redes"],["Días","dias"],["Estado","estado"],["Código","codigo"],["Origen","origen"],["Ingreso","ingreso"],["Fecha registro","fecha_registro"]];
 const cel=v=>{let s=String(v==null?"":v);if(/^[=@]/.test(s)||/^[+\-](?![\d\s()\-]*$)/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
 const txt="﻿"+cols.map(c=>cel(c[0])).join(";")+"\n"+(lista||[]).map(x=>cols.map(c=>cel(x[c[1]])).join(";")).join("\n");
 try{const b=new Blob([txt],{type:"text/csv;charset=utf-8;"});const u=URL.createObjectURL(b);const a=document.createElement("a");a.href=u;a.download="GP3_Prensa_"+(fid||"carrera")+"_"+HOY+".csv";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1500);}catch(e){toastV("No se pudo descargar",true);}
};
const est=(x)=>String(x.estado||"").toLowerCase();
const grupo=(x)=>{const s=est(x);return s==="enviado"||s==="aprobado"||s==="error"?"aprobado":s==="rechazado"?"rechazado":s==="vencido"?"vencido":"pendiente";};
const cnt=(g)=>(lista||[]).filter(x=>grupo(x)===g).length;
const estBadge=(x)=>{const s=est(x);
 if(s==="enviado")return <Badge color={C.green} small>Aprobado · pase enviado</Badge>;
 if(s==="aprobado")return <Badge color={C.green} small>Aprobado</Badge>;
 if(s==="error")return <Badge color={C.red} small>Aprobado · error de envío</Badge>;
 if(s==="rechazado")return <Badge color={C.gray} small>Rechazado</Badge>;
 if(s==="vencido")return <Badge color={C.gray2} small>Vencido</Badge>;
 return <Badge color={C.orange} small>Pendiente</Badge>;};
const Tt=()=>tv?(<div role="status" aria-live="polite" style={{position:"fixed",top:16,left:"50%",transform:"translateX(-50%)",zIndex:9999,padding:"10px 18px",borderRadius:9,background:tv.t==="mal"?C.red:tv.t==="warn"?C.orange:C.green,color:"#fff",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,letterSpacing:1,boxShadow:"0 8px 28px rgba(0,0,0,.25)",maxWidth:"92vw",textAlign:"center"}}>{tv.m}</div>):null;
const chip=(on)=>({display:"inline-flex",alignItems:"center",gap:6,padding:"7px 11px",borderRadius:999,border:`1px solid ${on?C.red:C.border2}`,background:on?C.red+"14":"transparent",fontSize:13,fontWeight:700,cursor:"pointer",userSelect:"none"});

if(edit){
 const e=edit;const setF=(k,v)=>setEdit({...e,[k]:v});
 const tog=(k,v)=>setF(k,e[k].includes(v)?e[k].filter(z=>z!==v):[...e[k],v]);
 const cE=(carreras||[]).find(c=>c.id===e.fecha_id);
 return(<div style={{maxWidth:640}}>
  <Tt/>
  <button onClick={()=>setEdit(null)} style={{background:"none",border:0,color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer",marginBottom:8}}>‹ Volver</button>
  <Card>
   <CardHeader>{e.id?"Editar acreditación de prensa":"Nueva acreditación de prensa"}</CardHeader>
   <div style={{padding:16}}>
    <Field label="Carrera"><Select style={{fontSize:16}} value={e.fecha_id} onChange={ev=>setEdit({...e,fecha_id:ev.target.value,dias:[]})}>{(carreras||[]).map(c=>(<option key={c.id} value={c.id}>{c.nombre}{c.lugar?" · "+c.lugar:""} · {c.fecha_txt}{c.abierta?"":" (terminada)"}</option>))}</Select></Field>
    {e.id&&grupo(e)==="aprobado"&&e.fecha_id!==e.fecha0&&<div style={{fontSize:11,color:C.orange,marginTop:-8,marginBottom:12}}>Al cambiar de carrera, el pase actual deja de valer y hay que aprobarlo de nuevo.</div>}
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:"0 10px"}}>
     <Field label="Nombre"><Input style={{fontSize:16}} value={e.nombre} onChange={ev=>setF("nombre",ev.target.value)}/></Field>
     <Field label="Apellido"><Input style={{fontSize:16}} value={e.apellido} onChange={ev=>setF("apellido",ev.target.value)}/></Field>
     <Field label="DNI o RUT"><Input style={{fontSize:16}} value={e.documento} placeholder="Solo números (RUT con K)" onChange={ev=>setF("documento",ev.target.value)}/></Field>
     <Field label="Cargo / función"><Select style={{fontSize:16}} value={e.cargo} onChange={ev=>setF("cargo",ev.target.value)}><option value="">Elige…</option>{PRENSA_CARGOS.map(c=>(<option key={c}>{c}</option>))}</Select></Field>
     <Field label="Correo (recibe el pase)"><Input style={{fontSize:16}} type="email" value={e.email} onChange={ev=>setF("email",ev.target.value)}/></Field>
     <Field label="Medio o empresa"><Input style={{fontSize:16}} value={e.medio} onChange={ev=>setF("medio",ev.target.value)}/></Field>
     <Field label="Teléfono de la empresa"><Input style={{fontSize:16}} type="tel" value={e.telefono} onChange={ev=>setF("telefono",ev.target.value)}/></Field>
    </div>
    <Field label="Medios donde transmite / publica"><div style={{display:"flex",flexWrap:"wrap",gap:6}}>{PRENSA_MEDIOS.map(m=>(<span key={m} role="checkbox" aria-checked={e.medios.includes(m)} tabIndex={0} onKeyDown={ev=>{if(ev.key===" "||ev.key==="Enter"){ev.preventDefault();tog("medios",m);}}} onClick={()=>tog("medios",m)} style={chip(e.medios.includes(m))}>{e.medios.includes(m)?"✓ ":""}{m}</span>))}</div></Field>
    <Field label="Detalle (canal, radio, programa)"><Input style={{fontSize:16}} value={e.medios_detalle} onChange={ev=>setF("medios_detalle",ev.target.value)}/></Field>
    <Field label="Redes y sitio del medio"><Input style={{fontSize:16}} value={e.redes} placeholder="@medio · alcance · www…" onChange={ev=>setF("redes",ev.target.value)}/></Field>
    <Field label="Días que asiste"><div style={{display:"flex",flexWrap:"wrap",gap:6}}>{((cE&&cE.dias)||[]).map(d=>(<span key={d} role="checkbox" aria-checked={e.dias.includes(d)} tabIndex={0} onKeyDown={ev=>{if(ev.key===" "||ev.key==="Enter"){ev.preventDefault();tog("dias",d);}}} onClick={()=>tog("dias",d)} style={chip(e.dias.includes(d))}>{e.dias.includes(d)?"✓ ":""}{d}</span>))}</div></Field>
    <Field label="Nota interna (no la ve el periodista)"><Input style={{fontSize:16}} value={e.nota} onChange={ev=>setF("nota",ev.target.value)}/></Field>
    {(!e.id||grupo(e)!=="aprobado")&&(<label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,fontWeight:700,margin:"0 0 14px",cursor:"pointer"}}><input type="checkbox" checked={!!e.aprobar} onChange={ev=>setF("aprobar",ev.target.checked)} style={{width:18,height:18,accentColor:C.red}}/>Aprobar y enviar el pase con QR al guardar</label>)}
    <Btn full onClick={guardar} disabled={busy==="guardar"}>{busy==="guardar"?"Guardando…":(e.aprobar&&(!e.id||grupo(e)!=="aprobado")?"Guardar y enviar pase":"Guardar")}</Btn>
   </div>
  </Card>
 </div>);
}

const celPer=(x)=>(<><b>{(x.nombre+" "+x.apellido).trim()}</b><div style={{color:C.gray}}>{x.cargo||"—"}</div><div style={{color:C.gray2,fontSize:11}}>Doc. {x.documento||"—"}{x.origen==="panel"?" · cargado a mano":""}</div>{x.nota?<div style={{color:C.orange,fontSize:11,marginTop:2}}>📝 {x.nota}</div>:null}</>);
const celMedio=(x)=>(<><b>{x.medio||"—"}</b><div style={{color:C.gray}}>{x.medios||"—"}</div>{x.redes?<div style={{color:C.gray2,fontSize:11,wordBreak:"break-word"}}>{x.redes}</div>:null}</>);
const celEst=(x)=>(<>{estBadge(x)}{x.codigo?<div style={{fontFamily:"monospace",fontSize:10,color:C.gray,marginTop:4}}>{x.codigo}</div>:null}{grupo(x)==="aprobado"?<div style={{fontSize:10,marginTop:3,color:x.activo_hoy?C.green:C.gray2,fontWeight:700}}>{x.activo_hoy?"✓ Entra hoy":"Hoy no entra (otro día)"}</div>:null}{x.ingreso?<div style={{fontSize:9,color:C.gray2,marginTop:3}}>Ingresó: {x.ingreso.split(" | ").slice(-1)[0]}</div>:null}</>);
const acciones=(x)=>{const g=grupo(x);const ab=carrera&&carrera.abierta;return(
 <div style={{display:"inline-flex",gap:6,flexWrap:"wrap",justifyContent:"flex-end"}}>
  {ab&&g!=="aprobado"&&g!=="vencido"&&<Btn small color={C.green} onClick={()=>aprobar(x)} disabled={!!busy}>{busy===x.id+"prensa_aprobar"?"Enviando…":"✓ Aprobar"}</Btn>}
  {ab&&g==="aprobado"&&<Btn small outline onClick={()=>reenviar(x)} disabled={!!busy}>{busy===x.id+"prensa_enviar"?"Enviando…":"✉ Reenviar"}</Btn>}
  {g!=="rechazado"&&g!=="vencido"&&<Btn small outline color={C.gray} onClick={()=>rechazar(x)} disabled={!!busy}>Rechazar</Btn>}
  {(g==="rechazado"||g==="aprobado")&&ab&&<Btn small outline color={C.gray} onClick={()=>pendiente(x)} disabled={!!busy}>↺ Pendiente</Btn>}
  <button aria-label={"Editar "+(x.nombre||"")} onClick={()=>abrirEdit(x)} disabled={!!busy} style={{padding:"8px 12px",borderRadius:8,border:`1px solid ${C.red}`,background:"transparent",color:C.red,cursor:"pointer",fontWeight:800}}>✎</button>
  <button aria-label={"Borrar "+(x.nombre||"")} onClick={()=>borrar(x)} disabled={!!busy} style={{padding:"8px 10px",borderRadius:8,border:0,background:"transparent",color:C.gray2,cursor:"pointer",fontWeight:900}}>✕</button>
 </div>);};
const qq=q.trim().toLowerCase();
const vis=(lista||[]).filter(x=>(filtro==="todos"||grupo(x)===filtro)&&(!qq||[x.nombre,x.apellido,x.medio,x.documento,x.email,x.cargo].join(" ").toLowerCase().includes(qq)));
const td={padding:"9px 10px",borderBottom:`1px solid ${C.border}`,fontSize:12,verticalAlign:"top"};
return(<div>
 <Tt/>
 <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,flexWrap:"wrap"}}>
  <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20}}>📰 Acreditación de prensa</div><div style={{fontSize:10,color:C.red,letterSpacing:2,textTransform:"uppercase",fontWeight:700}}>Por carrera · GP3 aprueba · pase con QR</div></div>
  <div style={{marginLeft:"auto",display:"flex",gap:8,flexWrap:"wrap"}}>
   <Btn small outline onClick={()=>{cargarCarreras();cargar();}}>↻ Actualizar</Btn>
   <Btn small outline onClick={csv} disabled={!lista||!lista.length}>⬇ CSV</Btn>
   <Btn small onClick={()=>setEdit(vacio())} disabled={!fid}>+ Agregar a mano</Btn>
  </div>
 </div>
 {carreras===null&&<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando carreras…</div></Card>}
 {carreras!==null&&carreras.length===0&&<Card><div style={{padding:24,textAlign:"center",color:C.gray2}}>No hay carreras en el calendario.</div></Card>}
 {carreras!==null&&carreras.length>0&&(<>
  <Card style={{marginBottom:12}}>
   <div style={{padding:14,display:"grid",gap:10}}>
    <Field label="Carrera"><Select value={fid} onChange={ev=>setFid(ev.target.value)}>{carreras.map(c=>(<option key={c.id} value={c.id}>{c.nombre}{c.lugar?" · "+c.lugar:""} · {c.fecha_txt}{c.abierta?"":" (terminada)"}</option>))}</Select></Field>
    {carrera&&carrera.abierta&&(<div style={{marginTop:-6}}>
     <div style={{fontSize:11,color:C.gray,marginBottom:6}}>Link para mandar a los medios (solo esta carrera):</div>
     <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      <span style={{fontFamily:"monospace",fontSize:11,background:C.dark4,padding:"7px 9px",borderRadius:7,wordBreak:"break-all",flex:"1 1 240px"}}>{link}</span>
      <Btn small outline onClick={copiar}>⧉ Copiar</Btn>
      <Btn small outline color={C.green} onClick={()=>window.open("https://wa.me/?text="+encodeURIComponent(textoWA),"_blank","noopener")}>WhatsApp</Btn>
     </div>
    </div>)}
    {carrera&&!carrera.abierta&&<div style={{fontSize:11,color:C.gray2}}>Esta carrera ya terminó: el formulario no acepta solicitudes y los pases quedaron vencidos.</div>}
   </div>
  </Card>
  {pideP&&(<Card style={{marginBottom:12}}><div style={{padding:14}}>
   <div style={{fontWeight:800,marginBottom:6}}>🔒 PIN de prensa</div>
   <div style={{fontSize:12,color:C.gray,marginBottom:10}}>Para ver y gestionar la prensa hace falta el PIN de prensa (lo configura Antonio).</div>
   <div style={{display:"flex",gap:8}}><Input type="password" value={pinTxt} aria-label="PIN de prensa" onChange={ev=>setPinTxt(ev.target.value)} onKeyDown={ev=>{if(ev.key==="Enter")entrarPin();}} style={{fontSize:16}}/><Btn onClick={entrarPin}>Entrar</Btn></div>
  </div></Card>)}
  {!reloj&&!pideP&&(<div style={{fontSize:11,color:C.orange,background:C.orange+"14",border:`1px solid ${C.orange}44`,borderRadius:8,padding:"8px 12px",marginBottom:10,lineHeight:1.5}}>Falta instalar el reloj de prensa (se hace una sola vez en Apps Script). Sin él, los pases se activan al abrir esta lista; con él, se activan y vencen solos cada hora.</div>)}
  <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10,alignItems:"center"}}>
   {[["todos","Todos",(lista||[]).length],["pendiente","Pendientes",cnt("pendiente")],["aprobado","Aprobados",cnt("aprobado")],["rechazado","Rechazados",cnt("rechazado")],["vencido","Vencidos",cnt("vencido")]].filter(([id,,n])=>id!=="vencido"||n>0).map(([id,l,n])=>(
    <span key={id} role="button" aria-pressed={filtro===id} tabIndex={0} onKeyDown={ev=>{if(ev.key==="Enter"||ev.key===" "){ev.preventDefault();setFiltro(id);}}} onClick={()=>setFiltro(id)} style={chip(filtro===id)}>{l} · {n}</span>
   ))}
   <div style={{flex:"1 1 180px",minWidth:160}}><Input value={q} aria-label="Buscar" placeholder="Buscar nombre, medio, DNI…" onChange={ev=>setQ(ev.target.value)} style={{padding:"8px 12px",fontSize:16}}/></div>
  </div>
  {lista===null&&<Card><div style={{padding:24,textAlign:"center",color:C.gray}}>Cargando solicitudes…</div></Card>}
  {lista!==null&&vis.length===0&&<Card><div style={{padding:24,textAlign:"center",color:C.gray2}}>{(lista||[]).length?"No hay solicitudes con ese filtro.":"Todavía no hay solicitudes para esta carrera. Manda el link a los medios o agrega a alguien a mano."}</div></Card>}
  {lista!==null&&vis.length>0&&ancho>=700&&(
   <Card>
    <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:720}}>
     <thead><tr>{["Periodista","Medio","Contacto","Días","Estado",""].map((h,i)=>(<th key={i} style={{textAlign:"left",fontSize:9,letterSpacing:1,textTransform:"uppercase",color:C.gray,fontFamily:"'Barlow Condensed',sans-serif",padding:"8px 10px",borderBottom:`1px solid ${C.border}`}}>{h}</th>))}</tr></thead>
     <tbody>{vis.map(x=>(<tr key={x.id}>
      <td style={{...td,fontSize:13}}>{celPer(x)}</td>
      <td style={td}>{celMedio(x)}</td>
      <td style={td}><div style={{wordBreak:"break-all"}}>{x.email||"—"}</div><div style={{color:C.gray}}>{x.telefono||"—"}</div></td>
      <td style={td}>{x.dias||"Todos"}</td>
      <td style={td}>{celEst(x)}</td>
      <td style={{...td,textAlign:"right",whiteSpace:"nowrap"}}>{acciones(x)}</td>
     </tr>))}</tbody>
    </table></div>
   </Card>
  )}
  {lista!==null&&vis.length>0&&ancho<700&&(
   <div style={{display:"grid",gap:10}}>{vis.map(x=>(
    <Card key={x.id}><div style={{padding:12,fontSize:12}}>
     <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"flex-start"}}><div style={{fontSize:13}}>{celPer(x)}</div><div style={{textAlign:"right"}}>{celEst(x)}</div></div>
     <div style={{marginTop:8}}>{celMedio(x)}</div>
     <div style={{marginTop:6,color:C.gray,wordBreak:"break-all"}}>{x.email||"—"} · {x.telefono||"—"}</div>
     <div style={{marginTop:4,color:C.gray}}>Días: {x.dias||"Todos"}</div>
     <div style={{marginTop:10}}>{acciones(x)}</div>
    </div></Card>
   ))}</div>
  )}
 </>)}
 <div style={{fontSize:11,color:C.gray2,marginTop:12,lineHeight:1.6}}>
  Los medios llenan el formulario con el link de la carrera y quedan <b>pendientes</b>. Al <b>aprobar</b>, el sistema genera el QR y les envía el <b>pase de PRENSA</b> por correo. En la puerta se escanea con el escáner de siempre: solo entra los días de esa carrera que marcó (o todos, si no marcó), un ingreso por día. Al terminar la carrera el pase vence solo.
 </div>
</div>);
}

/* Envoltorio: la pestaña VIP ahora tiene tres cuadros — Sponsors VIP, Staff GP3 y Prensa */
function VipStaffPanel(){
const [sec,setSec]=useState("vip");
return(<div>
 <div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>
  {[["vip","⭐ Sponsors VIP"],["staff","🪪 Staff GP3"],["prensa","📰 Prensa"]].map(([id,lbl])=>(
   <button key={id} onClick={()=>setSec(id)} style={{padding:"10px 18px",cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:800,letterSpacing:1,border:`1px solid ${sec===id?C.red:C.border2}`,borderRadius:9,background:sec===id?C.red:"transparent",color:sec===id?"#fff":C.gray,textTransform:"uppercase",transition:"all .2s"}}>{lbl}</button>
  ))}
 </div>
 {sec==="vip"?<VipPanel/>:sec==="staff"?<StaffPanel/>:<PrensaPanel/>}
</div>);
}

export default function App(){
const [modo,setModo]=useState(null);
const [mostrarAccesos,setMostrarAccesos]=useState(!!APP_ENTRADA);
const [verTodos,setVerTodos]=useState(false);
const [admInicio,setAdmInicio]=useState(null);
useEffect(()=>{try{document.title=APP_ENTRADA==="moto4"?"Moto4 Caja":APP_ENTRADA==="admin"?"GP3 Admin":("GP3 Sports LATAM — CAV "+tempDeId(getCircuitoActivo().id));}catch(e){}},[]);
const [pinVendedor,setPinVendedor]=useState("");
const [pinErrorVendedor,setPinErrorVendedor]=useState(false);
const [pinAdmin,setPinAdmin]=useState("");
const [pinErrorAdmin,setPinErrorAdmin]=useState(false);
const [pinEntradas,setPinEntradas]=useState("");
const [pinErrorEntradas,setPinErrorEntradas]=useState(false);
const [pinMerch,setPinMerch]=useState("");
const [pinErrorMerch,setPinErrorMerch]=useState(false);
const [pinInscripcion,setPinInscripcion]=useState("");
const [pinErrorInscripcion,setPinErrorInscripcion]=useState(false);
const [pinPresentacion,setPinPresentacion]=useState("");
const [pinErrorPresentacion,setPinErrorPresentacion]=useState(false);
// ---- MODO MOTO4 (backend con PIN server-side) ----
// Ronda 13: `rol` ("admin" | "cobranza") es lo que devuelve el servidor en el login (clave principal = admin; clave de Patricia = cobranza); `finDolar` es el dólar que manda el módulo para la cabecera ({valor, modo, dia}) y es null hasta que llega.
const [m4,setM4]=useState({on:false,pin:"",err:"",cargando:false,data:null,tab:"finanzas",evSel:"",temporada:"",gEv:"",gItem:"",gMonto:"",gMon:"CLP",pilSel:0,rol:"admin",finDolar:null});
const m4Set=(o)=>setM4(prev=>({...prev,...o}));
const m4Cache=useRef({}).current;
// Ronda 13: el rol lo decide el servidor; el panel solo lo guarda. Si el servidor no manda rol (Código.gs anterior) se asume admin, como hasta hoy.
const m4Rol=(d)=>(d&&(d.rol==="cobranza"||d.rol==="admin"))?d.rol:"admin";
// Módulo "Finanzas 2027" (iframe). Desde la ronda 12 su estado vive en el servidor (acciones fin27_estado_*), reenviadas por este panel con el PIN; el panel ya no le manda sponsors, pilotos, cuotas ni gastos de la planilla antigua.
// Ronda 13: m4data lleva además `rol` (informativo: el módulo manda por el rol que trae cada respuesta del servidor). El módulo avisa su dólar con {type:"finDolar", valor, modo, dia} y el lápiz de la cabecera le pide editarlo con {type:"finDolarEditar"}.
const finRef=useRef(null);
// Ronda 17: alto exacto del recuadro de Finanzas en pantallas angostas (teléfono). null = como siempre (computador).
const [m4Alto,setM4Alto]=useState(null);
const [m4Angosto,setM4Angosto]=useState(()=>{try{return window.innerWidth<=640;}catch(e){return false;}});
useEffect(()=>{if(!(m4.on&&m4.data&&m4.tab==="finanzas"))return;const fit=()=>{try{const ang=window.innerWidth<=640;setM4Angosto(ang);const el=finRef.current;if(!ang||!el){setM4Alto(null);return;}const top=el.getBoundingClientRect().top+window.scrollY;setM4Alto(Math.max(380,Math.round(window.innerHeight-top-8)));}catch(e){}};fit();const t=setTimeout(fit,300);const hd=document.querySelector("header");const ro=(window.ResizeObserver&&hd)?new ResizeObserver(()=>fit()):null;if(ro)ro.observe(hd,{box:"border-box"});window.addEventListener("resize",fit);window.addEventListener("orientationchange",fit);return()=>{clearTimeout(t);if(ro)ro.disconnect();window.removeEventListener("resize",fit);window.removeEventListener("orientationchange",fit);};},[m4.on,!!m4.data,m4.tab,m4Angosto]);
const finTO=(window.location.origin&&window.location.origin!=="null")?window.location.origin:"*";
const finEnviar=()=>{try{const w=finRef.current&&finRef.current.contentWindow;if(w&&m4.data){const tc=((m4.data.temporadas||[]).find(x=>String(x.anio)===String(m4.temporada))||{}).tc||920;w.postMessage({type:"m4data",D:{},tc,temporada:m4.temporada,rol:m4.rol||"admin"},finTO);}}catch(e){}};
// Ronda 13: dólar que manda el módulo. Solo se acepta desde el iframe (lo comprueba el relay con e.source) y solo si viene bien formado: número finito entre 300 y 3000, modo "observado" o "manual", día como texto corto. Si algo no cuadra, se ignora y la cabecera sigue mostrando lo de antes.
const finDolarRecibir=(m)=>{const v=Number(m&&m.valor);if(!Number.isFinite(v)||v<300||v>3000)return;const modo=m.modo==="manual"?"manual":m.modo==="observado"?"observado":"";if(!modo)return;const dia=(typeof m.dia==="string"?m.dia:"").replace(/[^0-9A-Za-z\-\/ :.]/g,"").slice(0,20);m4Set({finDolar:{valor:v,modo,dia}});};
// "2026-10-21" → "21-oct" (si el día viene en otro formato corto, se muestra tal cual).
const finDiaCorto=(s)=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(s||"");if(!m)return String(s||"");const mes=["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"][parseInt(m[2],10)-1]||m[2];return m[3]+"-"+mes;};
const finDolarTxt=(v)=>Number(v).toLocaleString("es-CL",{maximumFractionDigits:2});
// Lápiz del dólar en la cabecera (modo Moto4): ya no abre un prompt; le pide al módulo que enfoque su editor de dólar.
const finDolarEditar=()=>{try{const w=finRef.current&&finRef.current.contentWindow;if(w)w.postMessage({type:"finDolarEditar"},finTO);}catch(e){}};
useEffect(()=>{finEnviar();},[m4.data,m4.tab]);
useEffect(()=>{const h=e=>{if(e.data&&e.data.type==="finReady")finEnviar();};window.addEventListener("message",h);return()=>window.removeEventListener("message",h);});
const finPost=async(accion,body)=>{const ac=new AbortController();const t=setTimeout(()=>ac.abort(),40000);try{const r=await fetch(MOTO4_URL,{method:"POST",signal:ac.signal,headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({...(body&&typeof body==="object"?body:{}),pin:m4.pin,accion,usuario:"panel"})});return await r.json();}finally{clearTimeout(t);}};
const finResp=(op,j,rid)=>{try{const w=finRef.current&&finRef.current.contentWindow;if(w)w.postMessage({type:"finResp",op,rid,ok:!!(j&&j.ok),data:j&&j.data,error:j&&j.error,revServidor:j&&j.revServidor},finTO);}catch(e){}};
useEffect(()=>{const h=async e=>{const w=finRef.current&&finRef.current.contentWindow;if(!w||e.source!==w)return;const m=e.data;if(!m)return;if(m.type==="finDolar"){finDolarRecibir(m);return;}const op=m.type==="finSave"?"save":m.type==="finGet"?"get":m.type==="finTest"?"test":m.type==="finEstado"?"estado":"";if(!op)return;
  try{
    if(op==="save")finResp(op,await finPost("fin27_guardar",{payload:m.payload,baseRev:m.baseRev,forzar:!!m.forzar}),m.rid);
    else if(op==="get")finResp(op,await finPost("fin27_get",{detalle:!!m.detalle}),m.rid);
    // Ronda 13: lista blanca ampliada con fin27_clave_set / fin27_clave_quitar / fin27_dolar_fecha y claves `clave` y `nombre` del cuerpo. El orden se mantiene: primero se expande el cuerpo filtrado y recién después finPost fija pin, accion y usuario:"panel" (defensa H1 de la ronda 12). La clave de cobranza solo pasa por aquí en memoria, camino al servidor: no se guarda ni se registra.
    else if(op==="estado"){const ac=String(m.accion||"");if(!/^fin27_(estado_get|estado_guardar|estado_volver|config_set|clave_set|clave_quitar|dolar_fecha)$/.test(ac)){finResp(op,{ok:false,error:"Acción no permitida"},m.rid);return;}const bi=(m.body&&typeof m.body==="object")?m.body:{};const bo={};["estado","baseRev","quien","resumen","reemplazar","soloVersion","historial","fecha","rev","cambios","clave","nombre"].forEach(k=>{if(Object.prototype.hasOwnProperty.call(bi,k))bo[k]=bi[k];});const j=await finPost(ac,bo);finResp(op,{ok:!!(j&&j.ok),data:j,error:j&&j.error},m.rid);}
    else finResp(op,await finPost("fin27_prueba",{piloto_id:m.piloto_id,cuota_id:m.cuota_id,tipo:m.tipo}),m.rid);
  }catch(err){finResp(op,{ok:false,error:"Sin conexión con el servidor"},m.rid);}
};window.addEventListener("message",h);return()=>window.removeEventListener("message",h);});
const m4Get=async(tipo,extra)=>{
  const r=await fetch(MOTO4_URL+"?pin="+encodeURIComponent(m4.pin)+"&tipo="+tipo+(extra||""));
  return await r.json();
};
const m4Reload=async(temp)=>{
  const t=temp||m4.temporada;
  if(t&&m4Cache[t])m4Set({data:m4Cache[t],temporada:t,on:true,cargando:false,err:""});
  try{
    const j=await m4Get("todo",t?"&temporada="+t:"");
    if(j.ok){m4Cache[j.data.temporada]=j.data;m4Set({data:j.data,temporada:j.data.temporada,on:true,cargando:false,err:"",rol:m4Rol(j.data)});}
    else if(!(t&&m4Cache[t]))m4Set({err:j.error||"error",cargando:false});
  }catch(e){if(!(t&&m4Cache[t]))m4Set({err:"Sin conexión con el backend",cargando:false});}
};
const m4Post=async(accion,body,optimista)=>{
  if(optimista&&m4.data){try{const d=JSON.parse(JSON.stringify(m4.data));optimista(d);m4Cache[m4.temporada]=d;m4Set({data:d});}catch(e){}}
  try{
    await fetch(MOTO4_URL,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
      body:JSON.stringify({pin:m4.pin,accion,temporada:m4.temporada,usuario:"panel",...body})});
  }catch(e){}
  m4Reload();
};
const m4Entrar=async()=>{
  if(!MOTO4_URL){m4Set({err:"El backend Moto4 aún no está conectado. Ejecuta moto4Setup() y pásale la URL a Claude."});return;}
  m4Set({cargando:true,err:""});
  try{
    const j=await m4Get("login");
    // Ronda 13: se guarda el rol que devuelve el servidor (data.rol || "admin"). Con rol "cobranza" el servidor manda bloques/eventos/items/gastos/sponsors/pilotos/cuotas vacíos y aquí no se usa nada de eso (solo se muestra Finanzas 2027).
    if(j.ok&&j.data){m4Cache[j.data.temporada]=j.data;m4Set({data:j.data,temporada:j.data.temporada,on:true,cargando:false,err:"",rol:m4Rol(j.data),finDolar:null,tab:"finanzas"});}
    else if(j.ok){await m4Reload();}
    else m4Set({err:"PIN incorrecto",cargando:false});
  }catch(e){m4Set({err:"Sin conexión con el backend",cargando:false});}
};
const m4F=n=>"$"+Math.round(n||0).toLocaleString("es-CL");
const m4FM=n=>"$"+((n||0)/1000000).toFixed(1).replace(".",",")+"M";
const m4RealEvento=(ev)=>((m4.data&&m4.data.gastos)||[]).filter(g=>g.evento===ev&&String(g.anulado)!=="SI").reduce((s,g)=>s+(parseFloat(g.monto_clp)||0),0);
const m4TieneAjuste=(ev)=>((m4.data&&m4.data.gastos)||[]).some(g=>g.evento===ev&&g.item==="AJUSTE AL REAL"&&String(g.anulado)!=="SI");
const m4PonerReal=(ev,realActual)=>{
  const n=prompt("¿Cuánto pagaste EN TOTAL por "+ev+"? Escribe el monto final en CLP y el sistema cuadra la diferencia solo:",realActual||"");
  if(n===null||n==="")return;
  const tot=parseFloat(String(n).replace(/\./g,""))||0;
  m4Post("real_fijar",{evento:ev,total:tot},d=>{
    d.gastos.forEach(g=>{if(g.evento===ev&&g.item==="AJUSTE AL REAL")g.anulado="SI";});
    const base=d.gastos.filter(g=>g.evento===ev&&String(g.anulado)!=="SI").reduce((s,g)=>s+(parseFloat(g.monto_clp)||0),0);
    const dif=Math.round(tot-base);
    if(dif!==0)d.gastos.push({temporada:m4.temporada,evento:ev,item:"AJUSTE AL REAL",monto_clp:dif,moneda:"CLP",monto_original:dif,fecha:"",usuario:"panel",nota:"Real fijado en "+tot,_fila:"nuevo"});
  });
};
const m4Estado=(pres,real)=>{
  if(!real)return["#c9c9d4","Programado","#eceef3","#5c5c70"];
  const d=(real-pres)/(pres||1);
  if(d>0.10||real-pres>3000000)return["#E8001D","Desvío "+(d*100).toFixed(1)+"%","rgba(232,0,29,.1)","#E8001D"];
  if(d>0.05)return["#c8920a","Atención +"+(d*100).toFixed(1)+"%","rgba(200,146,10,.15)","#c8920a"];
  return["#00a884",(d>=0?"+":"")+(d*100).toFixed(1)+"% OK","rgba(0,168,132,.13)","#00a884"];
};
const [tab,setTab]=useState("venta");
const [toast,setToast]=useState(null);
const [filtro,setFiltro]=useState("todos");
const [busqStats,setBusqStats]=useState("");
const [editVenta,setEditVenta]=useState(null);
const [busqPiloto,setBusqPiloto]=useState("");

const [ventas,setVentasRaw]=useState(()=>lsGet("gp3_ventas",[]));
const [pending,setPendingRaw]=useState(()=>lsGet("gp3_ventas_pending",[]));
const [eventoForzado,setEventoForzado]=useState(()=>lsGet("gp3_evento_forzado",""));
const [cierresDia,setCierresDiaRaw]=useState(()=>lsGet("gp3_cierres_dia",[]));
const [stock,setStockRaw]=useState(()=>{const saved=lsGet("gp3_stock",null);if(!saved)return STOCK0;return{...STOCK0,...saved};});
const [pilotos,setPilotosRaw]=useState(()=>lsGet("gp3_pilotos",[]));
const [cats,setCatsRaw]=useState(()=>lsGet("gp3_cats",[]));
const [precios,setPreciosRaw]=useState(()=>lsGet("gp3_precios",Object.fromEntries(PRODUCTOS.map(p=>[p.id,{...p.precios}]))));
const [costosNeu,setCostosNeuRaw]=useState(()=>{const saved=lsGet("gp3_costos",null);return saved?{...COSTOS_DEFAULT,...saved}:COSTOS_DEFAULT;});
const [cierres,setCierresRaw]=useState(()=>lsGet("gp3_cierres",[]));
const [productosExtra,setProductosExtraRaw]=useState(()=>{const extras=lsGet("gp3_productos_extra",[]);const fixedIds=new Set(PRODUCTOS.map(p=>p.id));const clean=extras.filter(e=>!fixedIds.has(e.id)&&e.label&&!e.id.match(/extra_\d{13}/));if(clean.length!==extras.length){lsSet("gp3_productos_extra",clean);}return clean;});
const [nombresEdit,setNombresEditRaw]=useState(()=>lsGet("gp3_nombres",{}));
const [stockDraft,setStockDraft]=useState(null);
const stockDraftBaseRef=useRef(null); // stock que veía el admin al empezar a editar (base para aplicar el borrador como delta)
const stockDraftBaseTsRef=useRef(0); // v2026.11.13-D: cuándo se leyó del servidor esa base (el conteo vale desde ese momento)
const [guardandoStock,setGuardandoStock]=useState(false);
const ajusteSinConfirmarRef=useRef(null); // aud2: {ref,firma} del último guardado de Stock que no se pudo confirmar (se reutiliza la misma ref) // bloquea la pestaña Stock mientras se guarda
const [movsStock,setMovsStock]=useState(null); // v2026.11.13-D: últimas filas de Stock_Log (servidor)
const cargarMovs=async()=>{try{const r=await fetch(withKey(SHEETS_URL+"?tipo=stock_log&n=200&t="+Date.now()));const j=await r.json();if(j&&j.ok&&Array.isArray(j.filas))setMovsStock(j.filas);}catch(e){boom("No se pudieron leer los movimientos",true);}};
const [eventoACerrar,setEventoACerrar]=useState("");
const [preciosCostosEstado,setPreciosCostosEstado]=useState("idle");

const ventasRef=useRef(ventas);ventasRef.current=ventas;const pendingRef=useRef(pending);pendingRef.current=pending;
const setVentas=v=>{const nv=typeof v==="function"?v(ventasRef.current):v;ventasRef.current=nv;lsSet("gp3_ventas",nv);setVentasRaw(nv);};
const setPending=v=>{const nv=typeof v==="function"?v(pendingRef.current):v;pendingRef.current=nv;lsSet("gp3_ventas_pending",nv);setPendingRaw(nv);};
const marcarBorradoLocal=id=>{const lb=lsGet("gp3_borrados_local",[]).filter(x=>x!==id);lsSet("gp3_borrados_local",[id,...lb]);};
const setCierresDia=v=>{lsSet("gp3_cierres_dia",v);setCierresDiaRaw(v);};
const closedIds=useMemo(()=>{const s=new Set();(cierresDia||[]).forEach(c=>(c.ids||[]).forEach(id=>s.add(Number(id))));return s;},[cierresDia]);
const ventasAbiertas=useMemo(()=>ventas.filter(v=>!closedIds.has(v.id)),[ventas,closedIds]);
const stockDirtyRef=useRef(0);
// Última copia de stock LEÍDA del servidor. Al vender solo cambia el flotante: bodega y
// tránsito se mandan tal como están en el servidor, así una venta hecha desde un dispositivo
// desactualizado no puede pisar (dejar en 0) la bodega/tránsito reales de la planilla.
// Solo "💾 Guardar stock" del admin cambia bodega/tránsito a propósito. (Bug del 8-ago-2026.)
const serverStockRef=useRef(null);
const setStock=v=>{lsSet("gp3_stock",v);setStockRaw(v);stockDirtyRef.current=Date.now();};

// ── Escritura de stock ANCLADA AL SERVIDOR (fix 4-sep-2026, San Juan; auditado por 2 revisores) ──
// El backend guarda el objeto de stock COMPLETO y la última escritura gana. Hasta hoy, la venta
// partía de la copia LOCAL del teléfono: si esa copia estaba vieja (otro teléfono vendió, el admin
// ajustó flotante, el teléfono estuvo en segundo plano, el servidor tardó en responder), la venta
// re-escribía TODO el stock con datos viejos y pisaba lo de los demás. Así se perdieron o duplicaron
// descuentos en Concordia (8/9-ago) y en San Juan (4-sep: Finco y Dalbon descontados dos veces;
// bodega en 0 por un teléfono que no pudo leer el servidor y vendió desde su copia local).
// Regla nueva para TODA escritura de stock (venta, borrado de pendiente, Guardar stock):
//  1. Antes de escribir se LEE EL SERVIDOR (lectura fresca). Se parte de esa lectura (nunca de la copia
//     local) y se aplica solo el cambio propio: el flotante del producto vendido, en delta. El resto
//     viaja como está en el servidor. Si la lectura fresca falla y la última lectura buena tiene más de
//     15 s, el cambio queda DIFERIDO (no se empuja nada) hasta la próxima lectura real.
//  2. El cambio queda "pendiente de conciliar" (y persiste en localStorage: sobrevive a una recarga).
//     En cada lectura del servidor se comprueba que quedó: si el servidor muestra el valor PREVIO al
//     cambio (el push no llegó, o una copia vieja lo pisó), se re-aplica sobre la lectura nueva y se
//     reintenta (con freno: no antes de 6 s del último push, y a partir del 2º reintento hace falta
//     verlo dos lecturas seguidas, para no entrar en ping-pong con otro dispositivo). Si muestra otro
//     valor, escribió otro dispositivo: se acepta el servidor y NO se vuelve a descontar.
//     Los cambios diferidos (nunca empujados) no vencen; los demás se abandonan tras 6 reintentos.
//  3. Varias ventas seguidas del mismo producto se ACUMULAN en un solo pendiente (delta sumado, se
//     recuerdan los valores intermedios): así se reintenta exactamente lo que falte.
//  4. Las lecturas del servidor llevan número de secuencia: una respuesta vieja que llega tarde no pisa
//     una más nueva.
// Límites que quedan (solo los cierra un backend con delta atómico; documentados para el equipo):
//  • Dos teléfonos escribiendo dentro de la misma ventana lectura-fresca→push (la latencia del servidor; si
//    el servidor tarda >4 s, el otro teléfono ya confirmó y olvidó su cambio) pueden perder un cambio.
//  • Un ajuste ajeno de flotante igual y opuesto al propio (ej. devolver 2 justo tras vender 2) dentro de la
//    ventana de confirmación puede leerse como "mi push se perdió". Se mitiga con la firma bodega/tránsito
//    (los movimientos T→F/B→F del admin se reconocen) y exigiendo ver el valor en dos lecturas seguidas.
// Cola de cambios pendientes. Al restaurar desde localStorage: los ya empujados con más de 1 h se descartan (ya no
// son verificables); los diferidos con más de 6 h (p. ej. de ayer) van a cuarentena (gp3_stock_pend_viejos) y NO se
// aplican solos — el admin decide en la pestaña Stock (pudo haber recontado a mano entre medio).
// v2026.11.13-D: el stock lo cambia SOLO el servidor (venta, borrado, ajuste). Las colas locales de la versión anterior se vacían
// al abrir: ya no se empuja el stock completo desde el teléfono (el servidor lo ignoraría igual).
const [stockPendInicial]=useState(()=>{try{lsSet("gp3_stock_pend",[]);lsSet("gp3_stock_pend_viejos",[]);}catch(e){}return [];});
const stockPendRef=useRef(stockPendInicial); // [{pid,campo,delta|abs,pre,esperado,pasos,preB,preT,ts,intentos,vistoPre}]
const setStockPend=v=>{stockPendRef.current=v;lsSet("gp3_stock_pend",v);};
const serverStockEsRealRef=useRef(false); // true si serverStockRef viene de una LECTURA del servidor; false si es el valor optimista de un push propio
const [pendViejos,setPendViejosRaw]=useState([]); // v2026.11.13-D: sin colas locales de stock
const setPendViejos=v=>{lsSet("gp3_stock_pend_viejos",v);setPendViejosRaw(v);};
const serverStockTsRef=useRef(0);   // cuándo se leyó por última vez el servidor con éxito
const ultimoPushStockTsRef=useRef(0); // cuándo se empujó stock por última vez desde este dispositivo
const lecturaSeqRef=useRef(0);const lecturaAplicadaRef=useRef(0); // secuencia de lecturas (ignora respuestas viejas)
const normalizarStock=(src)=>{const out={};Object.keys({...STOCK0,...(src||{})}).forEach(k=>{const r=(src&&src[k])||{};out[k]={bodega:Number(r.bodega)||0,transito:Number(r.transito)||0,flotante:Number(r.flotante)||0};});return out;};
// Aplica una lista de cambios sobre una base normalizada. Cambio de flotante = delta; de bodega/tránsito = valor absoluto.
const aplicarCambiosStock=(base,cambios)=>{const out=normalizarStock(base);cambios.forEach(c=>{const p=out[c.pid]||{bodega:0,transito:0,flotante:0};if(c.campo==="flotante")out[c.pid]={...p,flotante:Math.max(0,(p.flotante||0)+(c.delta||0))};else out[c.pid]={...p,[c.campo]:Math.max(0,Number(c.abs)||0)};});return out;};
// Registra la lectura fresca del servidor como referencia (con secuencia) y devuelve la base normalizada.
const tomarLecturaServidor=(srvRaw)=>{const n=normalizarStock(srvRaw);serverStockRef.current=n;serverStockTsRef.current=Date.now();serverStockEsRealRef.current=true;return n;};
// Lectura fresca con número de secuencia: si mientras esperábamos ya se aplicó un sondeo MÁS NUEVO, se usa esa
// referencia (más reciente) en vez de la respuesta vieja. Si la lectura tardó >3 s, se relee una vez (el servidor
// lento es justo cuando otro teléfono pudo haber escrito entre medio). Devuelve base normalizada o null.
const leerBaseFresca=async()=>{
 for(let intento=0;intento<2;intento++){
  const seq=++lecturaSeqRef.current;const t0=Date.now();
  const fresco=await leerStockServidor();
  if(!fresco)return null;
  if(seq<lecturaAplicadaRef.current){ // llegó un sondeo más nuevo mientras tanto: usar esa referencia SOLO si es una lectura real (nunca juzgar pendientes contra un valor optimista propio)
   if(serverStockRef.current&&serverStockEsRealRef.current)return normalizarStock(serverStockRef.current);
   return normalizarStock(fresco); // lectura real aunque algo vieja (sin tocar la referencia): los pasos/pre la interpretan bien
  }
  lecturaAplicadaRef.current=seq;
  if(Date.now()-t0>3000&&intento===0)continue; // tardó mucho: releer una vez
  return tomarLecturaServidor(fresco);
 }
 return null;
};
// Empuja `base`+`cambios` y deja los cambios pendientes de conciliar. `base` DEBE ser una lectura del servidor.
// Si `esLecturaReal` (lectura fresca, no la referencia optimista), primero se concilian contra ella los
// pendientes ya empujados (confirmados se descartan; los que el servidor aún no refleja se incorporan a
// este mismo push, para no perder una venta anterior cuyo push todavía no llegó o se perdió). Los
// cambios DIFERIDOS (hechos sin servidor) también se incorporan a este push.
const empujarStock=(base,cambios,esLecturaReal=true)=>{
 const b=normalizarStock(base);const ahora=Date.now();
 const key=c=>c.pid+"|"+c.campo;const tot=new Map();const heredado=new Map(); // heredado: pendiente previo que se funde en este push
 const sumar=c=>{const k=key(c);const e=tot.get(k);if(!e){tot.set(k,{pid:c.pid,campo:c.campo,delta:c.delta||0,abs:c.abs});return;}if(c.campo==="flotante")e.delta=(e.delta||0)+(c.delta||0);else e.abs=c.abs;};
 // Al heredar, si ya hay uno de la misma clave se prefiere el EMPUJADO (tiene historial); se unen pasos y se conserva el ts más viejo.
 const heredar=p=>{const k=key(p);const prev=heredado.get(k);if(!prev){heredado.set(k,p);return;}const gana=(prev.pre!==null||p.pre===null)?prev:p;const otro=gana===prev?p:prev;heredado.set(k,{...gana,pasos:[...new Set([...(gana.pasos||[]),...(otro.pasos||[]),...(otro.pre!=null?[otro.pre,otro.esperado]:[])])].filter(x=>x!=null),ts:Math.min(gana.ts||Date.now(),otro.ts||Date.now()),intentos:Math.max(gana.intentos||0,otro.intentos||0)});};
 const enCambios=k=>cambios.some(c=>key(c)===k);
 const quedan=[];
 stockPendRef.current.forEach(p=>{
  if(p.pre===null){sumar({pid:p.pid,campo:p.campo,delta:p.delta,abs:p.abs});heredar(p);return;} // diferido: entra en este push
  if(!esLecturaReal){if(enCambios(key(p)))heredar(p);else quedan.push(p);return;} // base optimista (ya incluye su delta): no se juzga, pero el nuevo pendiente hereda su cadena
  const v=(b[p.pid]||{})[p.campo]||0;
  if(v===p.esperado)return; // confirmado por la lectura fresca
  const sb=(b[p.pid]||{});const movioAdmin=p.campo==="flotante"&&p.preB!=null&&p.preT!=null&&v>(p.esperado||0)&&((p.preB+p.preT)-((sb.bodega||0)+(sb.transito||0)))===(v-(p.esperado||0)); // salieron de bodega+tránsito exactamente los que reaparecieron en flotante → T→F/B→F legítimo del admin, no una copia vieja
  if(!movioAdmin&&(v===p.pre||(p.pasos||[]).includes(v))){ // nuestro push anterior aún no está (o lo pisó una copia vieja): se re-aplica dentro de este push
   sumar(p.campo==="flotante"?{pid:p.pid,campo:"flotante",delta:(p.esperado||0)-v}:{pid:p.pid,campo:p.campo,abs:p.abs});heredar(p);return;}
  // otro valor (o movimiento del admin): escribió otro dispositivo → se acepta el servidor, se descarta el pendiente
 });
 cambios.forEach(sumar);
 const cambiosTot=[...tot.values()];
 const nuevo=aplicarCambiosStock(b,cambiosTot);
 const pend=quedan.filter(p=>!tot.has(key(p)));let hayCambio=false;
 cambiosTot.forEach(c=>{
  const pre=(b[c.pid]||{})[c.campo]||0;const esp=(nuevo[c.pid]||{})[c.campo]||0;const h=heredado.get(key(c));
  if(pre===esp&&!h)return; // sin cambio real (ej. el servidor ya tenía flotante 0): nada que conciliar
  hayCambio=true;
  const sb=(b[c.pid]||{});
  if(h&&h.pre!==null){ // hereda el pendiente previo: pre original, historial de valores propios, delta total
   pend.push({pid:c.pid,campo:c.campo,delta:(h.delta||0)+(cambios.filter(x=>key(x)===key(c)).reduce((s2,x)=>s2+(x.delta||0),0)),abs:c.abs,pre:h.pre,esperado:esp,pasos:[...new Set([...(h.pasos||[]),h.pre,h.esperado,pre].filter(x=>x!=null&&x!==esp))],preB:c.campo==="flotante"?(sb.bodega||0):null,preT:c.campo==="flotante"?(sb.transito||0):null,ts:h.ts,intentos:h.intentos||0,vistoPre:0}); // la firma bodega/tránsito se refresca con la base de ESTE push
  }else{pend.push({pid:c.pid,campo:c.campo,delta:c.delta,abs:c.abs,pre,esperado:esp,pasos:[],preB:c.campo==="flotante"?(sb.bodega||0):null,preT:c.campo==="flotante"?(sb.transito||0):null,ts:h?h.ts:ahora,intentos:0,vistoPre:0});}
 });
 if(!hayCambio){setStockPend(pend);if(cambios.length){setStock(b);boom("El servidor ya tenía ese stock — no se descontó nada",true);}return b;}
 setStockPend(pend);
 serverStockRef.current=nuevo;serverStockEsRealRef.current=false;ultimoPushStockTsRef.current=ahora; // optimista: la próxima venta de ESTE teléfono parte de aquí hasta que el servidor confirme
 setStock(nuevo);
 // v2026.11.13-D: ya no se manda el stock completo (syncSheets("stock",…)); el servidor descuenta solo.
 setTimeout(cargarDesdeSheet,4000);
 return nuevo;
};
// Registra cambios hechos SIN lectura del servidor: se aplican en la primera lectura real (conciliarStock). No vencen.
const diferirStock=(cambios)=>{const ahora=Date.now();const pend=[...stockPendRef.current];cambios.forEach(c=>{const i=pend.findIndex(p=>p.pid===c.pid&&p.campo===c.campo&&p.pre===null);if(i>=0){pend[i]=c.campo==="flotante"?{...pend[i],delta:(pend[i].delta||0)+(c.delta||0)}:{...pend[i],abs:c.abs};}else{pend.push({pid:c.pid,campo:c.campo,delta:c.delta,abs:c.abs,pre:null,esperado:null,pasos:[],ts:ahora,intentos:0,vistoPre:0});}});setStockPend(pend);}; // (convive con un pendiente ya empujado del mismo producto; se agrupan al conciliar)
// Camino único de escritura: lee el servidor fresco, y con esa base empuja. Si no se puede leer y la última
// lectura buena es reciente (<15 s), usa esa; si no, difiere. La UI se actualiza optimista de inmediato.
const escribirStock=async(cambios)=>{
 // v2026.11.13-D: el SERVIDOR descuenta (venta) y devuelve (borrado) el stock, con candado y registro en Stock_Log.
 // Aquí solo se muestra el cambio en este teléfono y se vuelve a leer el servidor, que manda.
 if(!cambios.length)return;
 setStock(aplicarCambiosStock(stock,cambios));
 setTimeout(cargarDesdeSheet,9000);
};
// Con una lectura fresca del servidor decide, por cada cambio pendiente: confirmado (se descarta),
// perdido (se re-aplica y re-empuja, con freno) o pisado por otro dispositivo (se acepta el servidor y se descarta).
const conciliarStock=(srvRaw)=>{
 const pend=stockPendRef.current;if(!pend.length)return;
 const srv=normalizarStock(srvRaw);const ahora=Date.now();const aAplicar=[];const quedan=[];const perdidos=[];
 const pushReciente=ahora-ultimoPushStockTsRef.current<6000;
 pend.forEach(p=>{
  if(p.pre===null){aAplicar.push(p);return;} // diferido: nunca se empujó → aplicar ahora (no vence)
  if(p.intentos>=6){perdidos.push(p);return;} // agotado: se deja lo que diga el servidor
  const v=(srv[p.pid]||{})[p.campo]||0;
  if(v===p.esperado)return; // confirmado
  const ss=(srv[p.pid]||{});const movioAdmin=p.campo==="flotante"&&p.preB!=null&&p.preT!=null&&v>(p.esperado||0)&&((p.preB+p.preT)-((ss.bodega||0)+(ss.transito||0)))===(v-(p.esperado||0)); // salieron de bodega+tránsito exactamente los que reaparecieron en flotante → T→F/B→F legítimo del admin, no una copia vieja
  const enCadena=!movioAdmin&&(v===p.pre||(p.pasos||[]).includes(v));
  if(!enCadena)return; // otro valor (o movimiento del admin): otro dispositivo escribió entre medio → se acepta el servidor, no se descuenta de nuevo
  if(pushReciente){quedan.push(p);return;} // el servidor puede no haber procesado aún el último push: esperar
  const visto=(p.vistoPre||0)+1;
  if(visto<2){quedan.push({...p,vistoPre:visto});return;} // hay que ver el valor "en cadena" en dos lecturas seguidas antes de re-aplicar (evita pisar un ajuste ajeno igual y opuesto)
  aAplicar.push({...p,vistoPre:0});
 });
 if(perdidos.length)boom("⚠ No se pudo confirmar el stock de "+perdidos.map(p=>p.pid).join(", ")+" — revisar pestaña Stock",true);
 if(!aAplicar.length){setStockPend(quedan);return;}
 // Si igual vamos a empujar, los frenados de la MISMA clave viajan también (si no, el push saldría sin su delta y los "confirmaría" mal).
 const clavesAplicar=new Set(aAplicar.map(p=>p.pid+"|"+p.campo));
 for(let i=quedan.length-1;i>=0;i--){const q=quedan[i];if(clavesAplicar.has(q.pid+"|"+q.campo)){aAplicar.push({...q,vistoPre:0});quedan.splice(i,1);}}
 // Agrupar por producto+campo (puede coincidir un diferido con uno empujado): un solo cambio por clave.
 const grupos=new Map();
 aAplicar.forEach(p=>{const k=p.pid+"|"+p.campo;const v=(srv[p.pid]||{})[p.campo]||0;const g=grupos.get(k)||{pid:p.pid,campo:p.campo,delta:0,abs:p.abs,pasos:[],ts:p.ts,intentos:0};
  if(p.campo==="flotante")g.delta+=p.pre===null?(p.delta||0):((p.esperado||0)-v);else g.abs=p.abs;
  g.pasos=[...new Set([...g.pasos,...(p.pasos||[]),...(p.pre===null?[]:[p.pre,p.esperado])])];g.ts=Math.min(g.ts,p.ts);g.intentos=Math.max(g.intentos,p.intentos||0);grupos.set(k,g);});
 const cambios=[...grupos.values()].map(g=>g.campo==="flotante"?{pid:g.pid,campo:"flotante",delta:g.delta}:{pid:g.pid,campo:g.campo,abs:g.abs});
 const nuevo=aplicarCambiosStock(srv,cambios);
 const reaplicados=[...grupos.values()].map(g=>{const v=(srv[g.pid]||{})[g.campo]||0;const esp=(nuevo[g.pid]||{})[g.campo]||0;const ss=(srv[g.pid]||{});return {pid:g.pid,campo:g.campo,delta:g.delta,abs:g.abs,pre:v,esperado:esp,pasos:[...new Set([...g.pasos,v].filter(x=>x!=null&&x!==esp))],preB:g.campo==="flotante"?(ss.bodega||0):null,preT:g.campo==="flotante"?(ss.transito||0):null,ts:g.ts,intentos:g.intentos+1,vistoPre:0};}).filter(r=>r.pre!==r.esperado);
 setStockPend([...quedan,...reaplicados]);
 if(!reaplicados.length)return; // nada cambia de verdad en el servidor (ej. delta que cae en 0): no empujar
 serverStockRef.current=nuevo;serverStockEsRealRef.current=false;ultimoPushStockTsRef.current=ahora;setStock(nuevo);
 // v2026.11.13-D: ya no se manda el stock completo (syncSheets("stock",…)).
 setTimeout(cargarDesdeSheet,4000);
};
const setPilotos=v=>{lsSet("gp3_pilotos",v);setPilotosRaw(v);};
const setCats=v=>{lsSet("gp3_cats",v);setCatsRaw(v);};
const setPrecios=v=>{lsSet("gp3_precios",v);setPreciosRaw(v);setPreciosCostosEstado("idle");};
const setCostosNeu=v=>{lsSet("gp3_costos",v);setCostosNeuRaw(v);setPreciosCostosEstado("idle");};
// Guarda precios_json y costos_json juntos (comparten una sola tarjeta/botón en Gestión) y verifica que hayan quedado.
const guardarPreciosCostosAhora=async()=>{
  setPreciosCostosEstado("guardando");
  const tsP=Date.now();lsSet("gp3_precios_ts",tsP);
  const tsC=Date.now();lsSet("gp3_costos_ts",tsC);
  const [r1,r2]=await Promise.all([
    guardarConfigVerificado("precios_json",{precios,_ts:tsP}),
    guardarConfigVerificado("costos_json",{costos:costosNeu,_ts:tsC}),
  ]);
  setPreciosCostosEstado((r1.ok&&r2.ok)?"ok":"error");
};
const setCierres=v=>{lsSet("gp3_cierres",v);setCierresRaw(v);};
const setProductosExtra=v=>{lsSet("gp3_productos_extra",v);setProductosExtraRaw(v);};
const setNombresEdit=v=>{lsSet("gp3_nombres",v);setNombresEditRaw(v);};

const todosLosProductos=useMemo(()=>[...PRODUCTOS.map(p=>({...p,label:nombresEdit[p.id]||p.label})),...productosExtra],[productosExtra,nombresEdit]);

const boom=(msg,err=false)=>{setToast({msg,err});setTimeout(()=>setToast(null),3000);};
const isAdmin=modo==="admin";
const todosLosPilotos=useMemo(()=>[...PILOTOS_BASE,...pilotos],[pilotos]);
// Incluye SIEMPRE la lista oficial CATS (las 10 categorías, con "600 SSP") además de las que
// surgen de los pilotos. Antes esto se armaba solo desde los pilotos (9 categorías) y "600 SSP"
// no aparecía como fila en la tabla de Aranceles, así que no se le podía cargar el valor y quedaba
// en $0 al cobrar. Fix 6-ago-2026. No borra ni cambia ningún arancel ya cargado.
const todasLasCats=useMemo(()=>[...new Set([...CATS_OFICIAL,...CATS_BASE,...cats])],[cats]);
const circActivo=getCircuitoActivo();
// La temporada en curso manda en todo el panel: una fecha forzada de una temporada anterior (p. ej. f7 de 2026) se ignora.
const tempEnCurso=tempDeId(circActivo.id);
const eventoActivo=(eventoForzado&&CIRCUITOS_BASE.some(c=>c.id===eventoForzado&&TEMP_DE(c)===tempEnCurso))?eventoForzado:circActivo.id;
const forzadoVale=!!eventoForzado&&eventoActivo===eventoForzado;
useEffect(()=>{setFiltro(eventoActivo);},[eventoActivo]);
const circuitos=isAdmin?CIRCUITOS_BASE:[...new Set([eventoActivo,...getCircuitosVendedor().map(c=>c.id)])].map(id=>CIRCUITOS_BASE.find(c=>c.id===id)).filter(Boolean);

const FORM0={circ_id:eventoActivo,fecha:HOY,piloto:"",num_piloto:"",categoria:todasLasCats[0]||"",moneda:"USD",metodo:"efectivo_usd",email_cliente:"",tipo_factura:"CF",cuit:"",empresa:""};
const [form,setForm]=useState(FORM0);
const [pilotoQ,setPilotoQ]=useState("");
const [showSug,setShowSug]=useState(false);
const [carrito,setCarrito]=useState([]);
const [cantSel,setCantSel]=useState(Object.fromEntries(todosLosProductos.map(p=>[p.id,0])));
const [pagos,setPagos]=useState([]);
const [pagoSplit,setPagoSplit]=useState(false);
// Artículos de merch: se cargan/editan en Gestión, se venden en la pestaña 🛍 Merch (PIN propio).
// Cada ítem: {id, nombre, precio (lo que paga el cliente), costo (lo que costó, para la ganancia
// en Administración), moneda, activo}. Sin control de stock por ahora (decisión 8-ago-2026).
const [merchItems,setMerchItemsRaw]=useState(()=>{const s=lsGet("gp3_merch_items",[]);return Array.isArray(s)?s:[];});
const [merchEstado,setMerchEstado]=useState("idle");
const setMerchItems=v=>{lsSet("gp3_merch_items",v);setMerchItemsRaw(v);setMerchEstado("idle");};
const guardarMerchAhora=async()=>{
  setMerchEstado("guardando");
  const ts=Date.now();lsSet("gp3_merch_items_ts",ts);
  const r=await guardarConfigVerificado("merch_json",{items:merchItems,_ts:ts});
  setMerchEstado(r.ok?"ok":"error");
};
const subVenta=tab==="entradas"?"entradas":tab==="merch"?"merch":"neumaticos";
// ---- Venta de merch (formato entradas, sin stock) ----
const [merchCarrito,setMerchCarrito]=useState([]);
const [merchCliente,setMerchCliente]=useState("");
const merchCartDet=(merchCarrito||[]).map(ci=>{const m=(merchItems||[]).find(x=>x.id===ci.id);return m?{id:ci.id,cantidad:ci.cantidad,item:m,subtotal:Math.round((m.precio||0)*(ci.cantidad||0)*100)/100}:null;}).filter(Boolean);
const merchSelObj=merchCartDet.length?merchCartDet[0].item:null;
const merchMoneda=(merchSelObj&&merchSelObj.moneda)||"ARS";
const merchTotal=Math.round(merchCartDet.reduce((s,d)=>s+d.subtotal,0)*100)/100;
const merchCantTotal=merchCartDet.reduce((s,d)=>s+(d.cantidad||0),0);
const merchAgregar=m=>{const mon=m.moneda||"ARS";if(merchCartDet.length&&mon!==merchMoneda){boom("Este artículo es en "+mon+" y el carrito está en "+merchMoneda+" — cóbralo en una venta aparte.",true);return;}setMerchCarrito(c=>{const ex=c.find(x=>x.id===m.id);return ex?c.map(x=>x.id===m.id?{...x,cantidad:Math.min(99,(x.cantidad||0)+1)}:x):[...c,{id:m.id,cantidad:1}];});setPagoSplit(false);};
const merchSetCant=(id,v)=>setMerchCarrito(c=>c.map(x=>x.id===id?{...x,cantidad:v}:x));
const merchQuitar=id=>{setMerchCarrito(c=>c.filter(x=>x.id!==id));setPagoSplit(false);};
const ENTRADAS_DEFAULT=[
 {id:"gen",  nombre:"General",        precio:0, cat:"general"},
 {id:"pc",   nombre:"Parque Cerrado", precio:0, cat:"parque_cerrado"},
 {id:"viph", nombre:"VIP Honda",      precio:0, cat:"general", vip:true, free:true},
 {id:"vipm", nombre:"VIP Mobil",      precio:0, cat:"general", vip:true, free:true},
 {id:"vipg", nombre:"VIP GP3 Sports", precio:0, cat:"general", vip:true, free:true},
];
const mergeEntradas=saved=>{if(!Array.isArray(saved))return ENTRADAS_DEFAULT;const byId={};saved.forEach(t=>{if(t&&t.id)byId[t.id]=t;});return ENTRADAS_DEFAULT.map(def=>{const s=byId[def.id];return s?{...def,precio:(s.precio!=null?s.precio:def.precio),free:(s.free!=null?s.free:def.free),moneda:s.moneda||def.moneda}:def;});};
const [tiposEntrada,setTiposEntradaRaw]=useState(()=>mergeEntradas(lsGet("gp3_tipos_entrada",null)));
const [tiposEntradaEstado,setTiposEntradaEstado]=useState("idle");
const setTiposEntrada=v=>{lsSet("gp3_tipos_entrada",v);setTiposEntradaRaw(v);setTiposEntradaEstado("idle");};
const guardarTiposEntradaAhora=async()=>{
  setTiposEntradaEstado("guardando");
  const ts=Date.now();lsSet("gp3_tipos_entrada_ts",ts);
  const r=await guardarConfigVerificado("tipos_entrada_json",{tipos:tiposEntrada,_ts:ts});
  setTiposEntradaEstado(r.ok?"ok":"error");
};
const [aranceles,setArancelesRaw]=useState(()=>lsGet("gp3_aranceles",{}));
const [arancelesEstado,setArancelesEstado]=useState("idle");
const setAranceles=v=>{lsSet("gp3_aranceles",v);setArancelesRaw(v);setArancelesEstado("idle");};
const guardarArancelesAhora=async()=>{
  setArancelesEstado("guardando");
  const ts=Date.now();lsSet("gp3_aranceles_ts",ts);
  const r=await guardarConfigVerificado("aranceles_json",{aranceles,_ts:ts});
  setArancelesEstado(r.ok?"ok":"error");
};
// Valores FIJOS en dólares (pedido de Antonio, 23-oct-2026): moto chica, moto grande y Track Day.
// Solo se usan cuando el pago es en USD y el valor es > 0 — si está en 0, ese cobro en USD sigue
// convirtiéndose por tipo de cambio como siempre. El cobro en ARS nunca usa estos valores.
const [usdFijos,setUsdFijosRaw]=useState(()=>lsGet("gp3_usd_fijos",{chica:0,grande:0,trackday:0}));
const [usdFijosEstado,setUsdFijosEstado]=useState("idle");
const setUsdFijos=v=>{lsSet("gp3_usd_fijos",v);setUsdFijosRaw(v);setUsdFijosEstado("idle");};
const guardarUsdFijosAhora=async()=>{
  setUsdFijosEstado("guardando");
  const ts=Date.now();lsSet("gp3_usd_fijos_ts",ts);
  const r=await guardarConfigVerificado("usd_fijos_json",{usdFijos,_ts:ts});
  setUsdFijosEstado(r.ok?"ok":"error");
};
const [entrTipo,setEntrTipo]=useState(null);
const [entrCant,setEntrCant]=useState(1);
const [entrCatPulsera,setEntrCatPulsera]=useState("");
const [entrFoto,setEntrFoto]=useState(null);
const [entrCliente,setEntrCliente]=useState({nombre:"",email:""});
const [editEntradaId,setEditEntradaId]=useState(null);
const [entrEstadoEd,setEntrEstadoEd]=useState(null);
const [tcSrv,setTcSrv]=useState(()=>lsGet("gp3_tc_srv",{}));
// TC por fecha (pedido de Antonio 8-ago): si la fecha ACTIVA tiene su propio dólar cargado en
// Administración, la app convierte con ESE; si no, con el TC general.
// TC (fix 29-sep-2026): los teléfonos que nunca abrieron Administración no tienen "gp3_admin"
// y quedaban con el TC 1.400 escrito en el código. Ahora usan el TC de Administración que viene del
// servidor (admin_json, se guarda aparte en "gp3_tc_srv" solo para leer; no se vuelve a subir).
// Si el teléfono tiene Administración guardada, gana la versión más nueva (_ts) entre local y servidor.
const _admLocal=(lsGet("gp3_admin",{})||{});
const _tcS=tcSrv||{};
const _admTC=(Number(_admLocal.tc)>0&&(Number(_admLocal._ts)||0)>=(Number(_tcS._ts)||0))?_admLocal:((Number(_tcS.tc)>0)?_tcS:_admLocal);
const _tcFechaActiva=_admTC.fechas&&_admTC.fechas[eventoActivo]&&Number(_admTC.fechas[eventoActivo].tc);
const tcApp=(_tcFechaActiva&&_tcFechaActiva>0)?_tcFechaActiva:(_admTC.tc||1400);
const convAmoneda=(monto,moneda,destino)=>{if(moneda===destino)return monto||0;return destino==="ARS"?(monto||0)*tcApp:(monto||0)/tcApp;};
const toggleMoneda=(valor,moneda)=>{const nm=moneda==="USD"?"ARS":"USD";const v=convAmoneda(Number(valor)||0,moneda,nm);return {moneda:nm,valor:nm==="USD"?Math.round(v*100)/100:Math.round(v)};};
useEffect(()=>{if(carrito.length===0&&!editVenta){setForm(f=>f.circ_id===eventoActivo?f:{...f,circ_id:eventoActivo});}},[eventoActivo]);
const forzarEvento=(id)=>{setEventoForzado(id);lsSet("gp3_evento_forzado",id);syncSheets("set_config",{key:"evento_forzado",value:id});setForm(f=>({...f,circ_id:id||circActivo.id}));setTimeout(cargarDesdeSheet,2000);boom(id?("📍 Evento forzado: "+(CIRCUITOS_BASE.find(c=>c.id===id)?.nombre||id)):"🔄 Evento automático por fecha");};
const cerrarDia=async(abiertasHoy,vendedorLabel,fechaDia)=>{
 if(!abiertasHoy||abiertasHoy.length===0){boom("No hay ventas abiertas hoy",true);return;}
 if(!window.confirm("¿Cerrar el día"+(fechaDia?" "+fechaDia:"")+"?\n\nSe archivan "+abiertasHoy.length+" venta(s). No se borran: siguen en el total del evento."))return;
 const tot={};let units=0;const metodos={};
 abiertasHoy.forEach(v=>{units+=v.total_unidades||0;getPagos(v).forEach(p=>{const k=p.metodo||"otro";if(k!=="pendiente")tot[p.moneda]=(tot[p.moneda]||0)+p.monto;if(!metodos[k])metodos[k]={usd:0,ars:0,cnt:0};if(p.moneda==="USD")metodos[k].usd+=p.monto;else metodos[k].ars+=p.monto;metodos[k].cnt++;});});
 let inscritos=0;
 try{const r=await fetch(withKey(SHEETS_URL+"?tipo=inscripciones&t="+Date.now()));const j=await r.json();const arr=Array.isArray(j)?j:(j.inscripciones||j.data||[]);inscritos=inscDeFecha(arr,eventoActivo).length;}catch(e){}
 const evx=CIRCUITOS_BASE.find(c=>c.id===eventoActivo);
 const cierre={id:Date.now(),fecha:fechaDia||HOY,hora:new Date().toLocaleTimeString("es-AR"),evento:evx?evx.nombre:eventoActivo,circ_id:eventoActivo,vendedor:vendedorLabel||(isAdmin?"Administración":"Francisca"),totales:tot,unidades:units,numVentas:abiertasHoy.length,metodos,inscritos,ids:abiertasHoy.map(v=>v.id)};
 setCierresDia([cierre,...cierresDia]);
 syncSheets("cierre_dia",{cierre});
 setTimeout(cargarDesdeSheet,2500);
 boom("✅ Día cerrado — "+abiertasHoy.length+" venta(s) · "+inscritos+" inscritos");
};
const cerrarEvento=async(targetId)=>{
 const tid=targetId||eventoActivo;
 const abiertas=ventas.filter(v=>!closedIds.has(v.id)&&v.circ_id===tid);
 const evx=CIRCUITOS_BASE.find(c=>c.id===tid);
 const nombre=evx?evx.nombre:tid;
 if(abiertas.length===0){boom("No hay ventas abiertas en "+nombre,true);return;}
 if(!window.confirm("¿Cerrar el evento "+nombre+"?\n\nSe archivan "+abiertas.length+" venta(s). NO se borran: siguen sumando en el consolidado (utilidad y ventas)."))return;
 const tot={};let units=0;const metodos={};
 abiertas.forEach(v=>{if(v.tipo_venta==="licencia")return;units+=v.total_unidades||0;getPagos(v).forEach(p=>{const k=p.metodo||"otro";if(k!=="pendiente")tot[p.moneda]=(tot[p.moneda]||0)+p.monto;if(!metodos[k])metodos[k]={usd:0,ars:0,cnt:0};if(p.moneda==="USD")metodos[k].usd+=p.monto;else metodos[k].ars+=p.monto;metodos[k].cnt++;});});
 let inscritos=0;
 try{const r=await fetch(withKey(SHEETS_URL+"?tipo=inscripciones&t="+Date.now()));const j=await r.json();const arr=Array.isArray(j)?j:(j.inscripciones||j.data||[]);inscritos=(tempDeId(tid)>=2027?inscDeFecha(arr,tid):arr.filter(p=>(p.circ_id===tid)||(evx&&p.circuito===nombre))).length;}catch(e){}
 const cierre={id:Date.now(),fecha:HOY,hora:new Date().toLocaleTimeString("es-AR"),evento:nombre,circ_id:tid,vendedor:isAdmin?"Administración":"Francisca",tipo:"evento",totales:tot,unidades:units,numVentas:abiertas.length,metodos,inscritos,ids:abiertas.map(v=>v.id)};
 setCierresDia([cierre,...cierresDia]);
 syncSheets("cierre_dia",{cierre});
 if(eventoForzado===tid)forzarEvento("");
 setTimeout(cargarDesdeSheet,2500);
 boom("🏁 Evento "+nombre+" archivado — "+abiertas.length+" venta(s). Sigue en el consolidado.");
};

const sugerencias=useMemo(()=>{
 if(!showSug)return[];
 if(pilotoQ.length===0)return todosLosPilotos.slice(0,12);
 const q=pilotoQ.toLowerCase();
 return todosLosPilotos.filter(p=>p.nombre.toLowerCase().includes(q)||p.num.includes(q)).slice(0,12);
},[pilotoQ,todosLosPilotos,showSug]);

const selPiloto=p=>{setForm(f=>({...f,piloto:p.nombre,num_piloto:p.num,categoria:p.cat}));setPilotoQ(p.nombre);setShowSug(false);};

const carritoConPrecios=carrito.map(item=>{const p=todosLosProductos.find(x=>x.id===item.prod_id);const pu=getPrecio(p,form.moneda,precios);return{...item,prod:p,precio_unit:pu,total:pu*item.cantidad};});
const carritoTotal=carritoConPrecios.reduce((s,i)=>s+i.total,0);
const carritoUnits=carrito.reduce((s,i)=>s+i.cantidad,0);
const entrTipoObj=tiposEntrada.find(t=>t.id===entrTipo)||null;
const entrMoneda=entrTipoObj?(entrTipoObj.moneda||"ARS"):"ARS";
const entrPrecioU=entrTipoObj?(entrTipoObj.free?0:(entrTipoObj.precio||0)):0;
const entrTotal=entrPrecioU*(entrCant||0);
const entrEsGratis=!!(entrTipoObj&&(entrTipoObj.free||entrPrecioU===0));
const ventaTotal=subVenta==="entradas"?entrTotal:subVenta==="merch"?merchTotal:carritoTotal;
const ventaMoneda=subVenta==="entradas"?entrMoneda:subVenta==="merch"?merchMoneda:form.moneda;
const metodoDefault=ventaMoneda==="USD"?"efectivo_usd":"efectivo_ars";
useEffect(()=>{if(!pagoSplit){setPagos(prev=>{const base=ventaMoneda==="USD"?"efectivo_usd":"efectivo_ars";const pm=(Array.isArray(prev)&&prev[0]&&prev[0].metodo)||"";const met=(pm&&pm!=="efectivo_ars"&&pm!=="efectivo_usd")?pm:base;return [{metodo:met,moneda:ventaMoneda,monto:ventaTotal}];});}},[ventaTotal,ventaMoneda,pagoSplit]);
const pagosCubierto=pagos.reduce((s,p)=>s+convAmoneda(p.monto||0,p.moneda,ventaMoneda),0);
const pagosFalta=Math.round((ventaTotal-pagosCubierto)*100)/100;
const pagosMixto=pagos.some(p=>p.moneda!==ventaMoneda);const pagosTol=ventaMoneda==="USD"?0.5:(pagosMixto?Math.max(2,Math.ceil((tcApp||1400)*0.01)):1);const pagosOk=ventaTotal>0&&Math.abs(pagosFalta)<=pagosTol;
const setPago=(idx,patch)=>setPagos(prev=>prev.map((p,i)=>i===idx?{...p,...patch}:p));
// Neumáticos (fix 29-sep-2026): con UNA sola línea, elegir un método de otra moneda (ej. Transferencia
// o Efectivo ARS en una venta en dólares) cambia la moneda de la venta, igual que tocar "Pesos ARS":
// el total sale de la lista de precios en esa moneda. Con varias líneas, convierte esa línea con el TC.
const elegirMetodoNeu=(i,m)=>{const nm=METODO_MONEDA[m];if(pagos.length===1&&nm&&nm!==form.moneda){setPagoSplit(false);setPagos(prev=>prev.map((q,j)=>j===i?{...q,metodo:m}:q));setForm(f=>({...f,moneda:nm,metodo:nm==="USD"?"efectivo_usd":"efectivo_ars"}));return;}setPagos(prev=>prev.map((q,j)=>j===i?lineaConMetodo(prev,i,m,ventaTotal,ventaMoneda,convAmoneda):q));};
const addPago=()=>{setPagoSplit(true);setPagos(prev=>[...prev,{metodo:ventaMoneda==="USD"?"efectivo_usd":"efectivo_ars",moneda:ventaMoneda,monto:Math.max(0,pagosFalta>0?pagosFalta:0)}]);};
const delPago=idx=>setPagos(prev=>{const n=prev.filter((_,i)=>i!==idx);if(n.length<=1)setPagoSplit(false);return n.length?n:[{metodo:metodoDefault,moneda:ventaMoneda,monto:ventaTotal}];});

const agregarProducto=prodId=>{
 const cant=cantSel[prodId]??0;
 if(cant<=0){boom("Ingresa una cantidad mayor a 0",true);return;}
 const flotDisp=stock[prodId]?.flotante??0;
 const enCar=carrito.find(i=>i.prod_id===prodId)?.cantidad??0;
 if(cant+enCar>flotDisp){boom("Stock flotante insuficiente — solo hay "+flotDisp,true);return;}
 setCarrito(prev=>{const idx=prev.findIndex(i=>i.prod_id===prodId);if(idx>=0){const u=[...prev];u[idx]={...u[idx],cantidad:u[idx].cantidad+cant};return u;}return[...prev,{prod_id:prodId,cantidad:cant}];});
 boom(todosLosProductos.find(x=>x.id===prodId)?.label+" ×"+cant+" → carrito");
 setCantSel(c=>({...c,[prodId]:0}));
};

const registrar=()=>{
 if(!form.piloto.trim()){boom("Ingresa el nombre del piloto",true);return;}
 if(!form.email_cliente.trim()){boom("Ingresa el email del cliente",true);return;}
 if(form.tipo_factura==="FAC"&&!form.cuit.trim()){boom("Ingresa el CUIT",true);return;}
 if(carrito.length===0){boom("Agrega al menos un neumático",true);return;}
 if(!pagosOk){boom(pagosFalta>0?("Falta cubrir "+fmt(Math.abs(pagosFalta),form.moneda)):("Sobra "+fmt(Math.abs(pagosFalta),form.moneda)+" en los pagos"),true);return;}
 const pagosClean=pagos.filter(p=>(p.monto||0)>0).map(p=>({metodo:p.metodo,moneda:p.moneda,monto:Math.round((p.monto||0)*100)/100}));
 const metodosDistintos=[...new Set(pagosClean.map(p=>p.metodo))];
 const metodoField=encodeMetodo(pagosClean,form.moneda);
 const nuevaVenta={id:Date.now(),tipo_venta:"neumatico",circ_id:form.circ_id,fecha:form.fecha,piloto:form.piloto,num_piloto:form.num_piloto,categoria:form.categoria,email_cliente:form.email_cliente,tipo_factura:form.tipo_factura,cuit:form.cuit,empresa:form.empresa,metodo:metodoField,moneda:form.moneda,pagos:pagosClean,items:carritoConPrecios.map(i=>({prod_id:i.prod_id,cantidad:i.cantidad,precio_unit:i.precio_unit,total:i.total})),total_monto:carritoTotal,total_unidades:carritoUnits};
 setVentas(prev=>[nuevaVenta,...prev]);
 setPending(prev=>[nuevaVenta,...prev]);
 syncSheets("venta",{venta:nuevaVenta});
 // Descuento de stock ANCLADO AL SERVIDOR (ver bloque "Escritura de stock anclada al servidor"):
 // se parte de la última lectura del servidor y solo baja el flotante de lo vendido, en delta.
 // Bodega/tránsito y los demás productos viajan tal como están en el servidor. Si este teléfono
 // nunca leyó el servidor, el descuento queda diferido hasta la primera lectura real (no se empuja
 // una copia local que puede estar vieja).
 const cambiosVenta=carrito.map(item=>({pid:item.prod_id,campo:"flotante",delta:-item.cantidad}));
 escribirStock(cambiosVenta);
 const esPendienteVenta=pagosClean.some(p=>p.metodo==="pendiente");
 boom((esPendienteVenta?"⏳ Venta registrada — PENDIENTE DE PAGO — ":"✓ Venta registrada — ")+carritoUnits+" neumático"+(carritoUnits!==1?"s":"")+(pagosClean.length>1?" · "+pagosClean.length+" pagos":""));
 setCarrito([]);setForm({...FORM0});setPilotoQ("");setShowSug(false);setEditVenta(null);setPagoSplit(false);setPagos([]);
 setCantSel(Object.fromEntries(todosLosProductos.map(p=>[p.id,0])));
};

// Resuelve una venta de neumáticos que había quedado con pago "pendiente": reemplaza esa línea
// pendiente por un pago real (método + monto que eligió el vendedor al cobrar), sin tocar el stock
// (los neumáticos ya se entregaron cuando se registró la venta, eso no cambia aquí). Sigue el mismo
// patrón que editarPagoInscripcion: borra el id viejo, crea uno nuevo, y verifica de verdad contra
// el servidor antes de avisar éxito.
const marcarPagada=async(venta,nuevoPago)=>{
 const restantes=getPagos(venta).filter(p=>p.metodo!=="pendiente");
 const pagosFinal=[...restantes,{metodo:nuevoPago.metodo,moneda:nuevoPago.moneda,monto:Math.round((Number(nuevoPago.monto)||0)*100)/100}];
 // Reasignar a otra fecha/evento: el piloto puede haberse llevado el neumático en una fecha
 // (stock ya descontado ahí, eso no se toca) y pagar en otra — el margen/utilidad de ESE cobro
 // tiene que quedar en la fecha que elija el admin al cobrar, no forzado a la fecha original.
 // Si no se cambió el selector, circId llega igual a venta.circ_id y no pasa nada distinto.
 const circIdFinal=nuevoPago.circId||venta.circ_id;
 const reasignado=circIdFinal!==venta.circ_id;
 const evtNuevo=reasignado?CIRCUITOS_BASE.find(c=>c.id===circIdFinal):null;
 const nv={...venta,id:Date.now(),pagos:pagosFinal,metodo:encodeMetodo(pagosFinal,venta.moneda),circ_id:circIdFinal,fecha:(reasignado&&evtNuevo)?evtNuevo.inicio:venta.fecha,conservar_stock_de:venta.id}; // v2026.11.13-D: hereda el descuento de la venta pendiente (el servidor no descuenta de nuevo)
 marcarBorradoLocal(venta.id);
 setVentas([nv,...ventas.filter(x=>x.id!==venta.id)]);
 setPending([nv,...pending.filter(x=>x.id!==venta.id)]);
 boom("Guardando cobro de "+(venta.piloto||"—")+(reasignado?(" — pasa a "+evtNuevo.num+" "+evtNuevo.nombre):"")+"…");
 await syncSheets("venta_delete",{id:venta.id,conservar_stock:true});
 await syncSheets("venta",{venta:nv});
 // (Hasta el 4-sep-2026 aquí se re-empujaba la copia LOCAL completa del stock "para resincronizar".
 // Con última-escritura-gana eso pisaba las ventas de los otros teléfonos. Cobrar no toca el stock.)
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nv.id);
 let borrOk=await verificarVentaBorrada(venta.id);
 if(!borrOk){await syncSheets("venta_delete",{id:venta.id,conservar_stock:true});await new Promise(r=>setTimeout(r,900));borrOk=await verificarVentaBorrada(venta.id);}
 cargarDesdeSheet();
 const dondeQuedo=reasignado?(" — quedó en "+evtNuevo.num+" "+evtNuevo.nombre):"";
 if(ok&&borrOk){boom("✓ Cobro registrado — "+(venta.piloto||"—")+" ya no está pendiente"+dondeQuedo);}
 else if(ok&&!borrOk){boom("✓ Cobro guardado"+dondeQuedo+" — "+(venta.piloto||"—")+" · limpiando el pendiente viejo, se completa solo en segundos");}
 else{boom("✗ No se pudo confirmar el guardado — revisa conexión / PANEL_KEY y vuelve a intentar",true);}
};
// Borra una venta pendiente sin cobrarla (PIN admin). Los neumáticos vuelven al stock flotante.
const borrarVentaPendiente=(venta)=>{
 const pin=prompt("PIN admin para borrar esta venta pendiente:");
 if(pin!==ADMIN_PIN){if(pin!=null)boom("PIN incorrecto",true);return;}
 if(!window.confirm("¿Borrar la venta pendiente de "+(venta.piloto||"—")+"?\n\nLos neumáticos vuelven al stock flotante."))return;
 setVentas(ventas.filter(x=>x.id!==venta.id));
 marcarBorradoLocal(venta.id);
 syncSheets("venta_delete",{id:venta.id});
 // v2026.11.13-D: la devolución la hace el servidor al borrar (una sola vez, según Stock_Log).
 setTimeout(cargarDesdeSheet,2500);setTimeout(cargarDesdeSheet,9000);
 boom("Venta borrada — el servidor devuelve las gomas si corresponde (ver Movimientos en Stock)");
};

// Borra una venta de neumáticos desde Stats (PIN ya pedido). Antes las gomas NO volvían al stock: si se borraba
// y se volvía a cargar, el stock bajaba dos veces sin venta real. Ahora pregunta si las gomas vuelven al flotante
// (Aceptar = vuelven, que es lo normal al corregir una venta mal cargada; Cancelar = no tocar el stock, p. ej. al
// limpiar una venta vieja ya contada en el conteo físico). Usa el mismo camino anclado al servidor que la venta.
const borrarVentaNeu=(v,cerrada=false)=>{
 const items=(v.items||[]).filter(it=>it&&it.prod_id&&Number(it.cantidad)>0);
 const unid=items.reduce((s2,it)=>s2+Number(it.cantidad),0);
 const detalle=items.map(it=>{const pr=todosLosProductos.find(x=>x.id===it.prod_id);return (pr?.label||it.prod_id)+" ×"+it.cantidad;}).join(", ");
 const diaV=diaDe(v)||v.fecha||"";const vieja=cerrada||(diaV&&diaV!==HOY);
 // v2026.11.13-D: sin pregunta. El servidor devuelve lo que esa venta descontó, una sola vez, salvo que después
 // se haya cargado un conteo físico de esa medida (entonces el conteo ya la incluye). Todo queda en Stock_Log.
 setVentas(prev=>prev.filter(x=>x.id!==v.id));setPending(prev=>prev.filter(x=>x.id!==v.id));
 marcarBorradoLocal(v.id);
 syncSheets("venta_delete",{id:v.id});
 setTimeout(cargarDesdeSheet,2500);setTimeout(cargarDesdeSheet,9000);
 boom("Venta borrada"+(unid>0?" — el servidor devuelve las "+unid+" goma"+(unid!==1?"s":"")+" si corresponde (ver Movimientos en Stock)":""));
};

// La foto se comprime en el dispositivo (máx ~1100px, JPEG) antes de guardarla: una foto de
// cámara pesa varios MB en base64 y eso rompía el guardado de las ventas por transferencia
// (el pedido al servidor fallaba y la venta desaparecía a los segundos). Comprimida pesa ~100 KB.
const cargarFotoEntrada=ev=>{const file=ev.target.files&&ev.target.files[0];if(!file)return;if(file.size>15*1024*1024){boom("La foto es muy grande (máx 15 MB)",true);ev.target.value="";return;}
 const r=new FileReader();
 r.onload=()=>{const orig=String(r.result);const img=new Image();
   img.onload=()=>{try{
     const MAX=1100;let w=img.width,h=img.height;
     if(w>MAX||h>MAX){const esc=MAX/Math.max(w,h);w=Math.round(w*esc);h=Math.round(h*esc);}
     const cv=document.createElement("canvas");cv.width=w;cv.height=h;
     cv.getContext("2d").drawImage(img,0,0,w,h);
     const comp=cv.toDataURL("image/jpeg",0.72);
     setEntrFoto({name:file.name,dataUrl:(comp&&comp.length>50?comp:orig)});
   }catch(e){if(orig.length<300000)setEntrFoto({name:file.name,dataUrl:orig});else boom("No se pudo procesar la foto — prueba con otra imagen",true);}};
   img.onerror=()=>{if(orig.length<300000)setEntrFoto({name:file.name,dataUrl:orig});else boom("No se pudo leer la foto — prueba con otra imagen",true);};
   img.src=orig;};
 r.readAsDataURL(file);ev.target.value="";};
const registrarEntrada=()=>{
 if(!entrTipoObj){boom("Elige el tipo de entrada",true);return;}
 if((entrCant||0)<=0){boom("Ingresa la cantidad",true);return;}
 const nom=entrTipoObj.nombre.toLowerCase();
 const esTercOMenor=nom.includes("tercera")||nom.includes("menor");
 const esInvitado=nom.includes("invitado");
 const esDiaAnterior=nom.includes("anterior");
 const esTicketera=nom.includes("ticketera");
 const necesitaCat=esTercOMenor||esInvitado||esDiaAnterior;
 if(necesitaCat&&!entrCatPulsera){boom("Elige la categoría de pulsera (General o Parque Cerrado)",true);return;}
 let catPulsera=entrCatPulsera;
 if(!catPulsera){if(nom.includes("general"))catPulsera="general";else if(nom.includes("parque"))catPulsera="parque_cerrado";else catPulsera=entrTipoObj.cat||"";}
 let medioFinal,estadoFinal,pagosClean,metodoField;
 if(entrEsGratis){
   medioFinal=esTicketera?"ticketera":esInvitado?"invitado":(esTercOMenor||esDiaAnterior)?"gratuito":"gratuito";
   estadoFinal="confirmada";
   pagosClean=[{metodo:medioFinal,moneda:entrMoneda,monto:0}];
   metodoField=medioFinal;
 }else{
   if(!pagosOk){boom(pagosFalta>0?("Falta cubrir "+fmt(Math.abs(pagosFalta),entrMoneda)):("Sobra "+fmt(Math.abs(pagosFalta),entrMoneda)),true);return;}
   const transf=pagos.some(p=>p.metodo==="transferencia"&&(p.monto||0)>0);
   if(transf&&!entrFoto){boom("La foto del comprobante es obligatoria para transferencias",true);return;}
   pagosClean=pagos.filter(p=>(p.monto||0)>0).map(p=>({metodo:p.metodo,moneda:p.moneda,monto:Math.round((p.monto||0)*100)/100}));
   medioFinal=pagosClean.length>1?"mixto":(pagosClean[0]?.metodo||"otro");
   estadoFinal=(editEntradaId&&entrEstadoEd)?entrEstadoEd:(transf?"pendiente":"confirmada");
   metodoField=encodeMetodo(pagosClean,entrMoneda);
 }
 const nuevaVenta={id:Date.now(),tipo_venta:"entrada",circ_id:eventoActivo,fecha:HOY,piloto:entrCliente.nombre||"—",num_piloto:"",categoria:entrTipoObj.nombre,email_cliente:entrCliente.email||"",tipo_factura:"CF",cuit:"",empresa:"",metodo:metodoField,moneda:entrMoneda,pagos:pagosClean,estado_entrada:estadoFinal,categoria_pulsera:catPulsera||"",foto_comprobante:entrFoto?entrFoto.dataUrl:"",items:[{prod_id:"entrada_"+entrTipoObj.id,cantidad:entrCant,precio_unit:entrPrecioU,total:entrTotal}],total_monto:entrTotal,total_unidades:entrCant};
 // La foto NO viaja al servidor (la planilla no tiene columna de foto y un base64 grande hacía
 // fallar el guardado: por eso solo se grababan las ventas en efectivo). La foto queda en este
 // dispositivo; al servidor va la venta sin foto. OJO: setVentas/setPending reciben el valor
 // directo (no una función) — pasarles una función corrompía el respaldo local de pendientes.
 const ventaSrv={...nuevaVenta,foto_comprobante:""};
 if(editEntradaId){const old=editEntradaId;marcarBorradoLocal(old);setVentas([nuevaVenta,...ventas.filter(x=>x.id!==old)]);setPending([ventaSrv,...pending.filter(x=>x.id!==old)]);syncSheets("venta_delete",{id:old});setTimeout(()=>syncSheets("venta",{venta:ventaSrv}),600);}
 else{setVentas(prev=>[nuevaVenta,...prev]);setPending([ventaSrv,...pending]);syncSheets("venta",{venta:ventaSrv});}
 setTimeout(cargarDesdeSheet,editEntradaId?3200:2500);
 const txtEstado=entrEsGratis?(esTicketera?"Ticketera (sin cobro)":"Sin cobro"):estadoFinal==="pendiente"?"Pendiente (transferencia)":"Confirmada";
 boom((editEntradaId?"✏️ Entrada actualizada — ":"🎫 "+entrCant+" entrada(s) — ")+txtEstado+(pagosClean.length>1?" · "+pagosClean.length+" pagos":""));
 setEntrTipo(null);setEntrCant(1);setEntrCatPulsera("");setEntrFoto(null);setEntrCliente({nombre:"",email:""});setPagoSplit(false);setPagos([]);setEditEntradaId(null);setEntrEstadoEd(null);
};

const abrirEditarEntrada=(v)=>{
 const pid=(v.items&&v.items[0]&&v.items[0].prod_id)||"";
 const tid=pid.replace("entrada_","");
 setEditEntradaId(v.id);
 setEntrEstadoEd(v.estado_entrada||"confirmada");
 setEntrTipo(tid);
 setEntrCant(v.total_unidades||1);
 setEntrCatPulsera(v.categoria_pulsera||"");
 setEntrCliente({nombre:(v.piloto&&v.piloto!=="—")?v.piloto:"",email:v.email_cliente||""});
 setEntrFoto(v.foto_comprobante?{name:"comprobante.jpg",dataUrl:v.foto_comprobante}:null);
 const ps=(Array.isArray(v.pagos)&&v.pagos.length)?v.pagos.map(p=>({metodo:p.metodo,moneda:p.moneda||v.moneda||"ARS",monto:Number(p.monto)||0})):[{metodo:v.metodo||"efectivo_ars",moneda:v.moneda||"ARS",monto:Number(v.total_monto)||0}];
 setPagos(ps);setPagoSplit(true);
 try{window.scrollTo({top:0,behavior:"smooth"});}catch(e){}
};
const cancelarEditEntrada=()=>{setEditEntradaId(null);setEntrEstadoEd(null);setEntrTipo(null);setEntrCant(1);setEntrCatPulsera("");setEntrFoto(null);setEntrCliente({nombre:"",email:""});setPagoSplit(false);setPagos([]);};
const _normNom=s=>(""+(s||"")).normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
const registrarVIPEntrada=async(tipo,code)=>{
 const cod=(""+(code||"")).trim();if(!cod)return;
 if(ventas.some(v=>v.vip_code&&v.vip_code===cod)){boom("⚠️ Ese QR ya ingresó",true);return;}
 const vc=await fetchVipCodes();
 if(vc.set&&vc.set.size>0&&!vc.set.has(cod)){boom("❌ QR no reconocido — no fue emitido",true);return;}
 const meta=(vc.info&&vc.info[cod])||{};
 const sponsor=meta.sponsor||tipo.nombre;
 const nuevaVenta={id:Date.now(),tipo_venta:"entrada",circ_id:eventoActivo,fecha:HOY,piloto:meta.nombre||"",num_piloto:"",categoria:"vip",email_cliente:meta.email||"",empresa:"VIP "+sponsor,tipo_factura:"CF",cuit:cod,metodo:"vip_qr",moneda:"ARS",pagos:[{metodo:"vip_qr",monto:0,moneda:"ARS"}],items:[{prod_id:"entrada_"+tipo.id,cantidad:1,precio_unit:0,total:0}],total_monto:0,total_unidades:1,vip_code:cod};
 setVentas(prev=>[nuevaVenta,...prev]);setPending(prev=>[nuevaVenta,...prev]);
 syncSheets("venta",{venta:nuevaVenta});
 boom("✓ "+sponsor+" ingresado · QR "+cod.slice(0,14));
};
// Registra una venta de merch. Mismas convenciones que entradas: pagos múltiples, foto de
// comprobante obligatoria (y comprimida) para transferencias, la foto NO viaja al servidor,
// y setVentas/setPending reciben el valor directo. Sin descuento de stock (no hay stock de merch).
const registrarMerch=()=>{
 if(!merchCartDet.length){boom("Agrega al menos un artículo al carrito",true);return;}
 if(merchCartDet.some(d=>(d.cantidad||0)<=0)){boom("Hay artículos con cantidad 0 — corrige la cantidad o quítalos",true);return;}
 if(!pagosOk){boom(pagosFalta>0?("Falta cubrir "+fmt(Math.abs(pagosFalta),merchMoneda)):("Sobra "+fmt(Math.abs(pagosFalta),merchMoneda)),true);return;}
 const transf=pagos.some(p=>p.metodo==="transferencia"&&(p.monto||0)>0);
 if(transf&&!entrFoto){boom("La foto del comprobante es obligatoria para transferencias",true);return;}
 const pagosClean=pagos.filter(p=>(p.monto||0)>0).map(p=>({metodo:p.metodo,moneda:p.moneda,monto:Math.round((p.monto||0)*100)/100}));
 const nuevaVenta={id:Date.now(),tipo_venta:"merch",circ_id:eventoActivo,fecha:HOY,piloto:(merchCliente||"").trim()||"—",num_piloto:"",categoria:(merchCartDet.length===1?merchSelObj.nombre:merchCartDet.length+" artículos"),email_cliente:"",tipo_factura:"CF",cuit:"",empresa:"",metodo:encodeMetodo(pagosClean,merchMoneda),moneda:merchMoneda,pagos:pagosClean,foto_comprobante:entrFoto?entrFoto.dataUrl:"",items:merchCartDet.map(d=>({prod_id:"merch_"+d.id,cantidad:d.cantidad,precio_unit:(d.item.precio||0),total:d.subtotal})),total_monto:merchTotal,total_unidades:merchCantTotal};
 const ventaSrv={...nuevaVenta,foto_comprobante:""};
 setVentas(prev=>[nuevaVenta,...prev]);
 setPending([ventaSrv,...pending]);
 syncSheets("venta",{venta:ventaSrv});
 setTimeout(cargarDesdeSheet,2500);
 boom("🛍 "+merchCantTotal+" unidad(es) · "+merchCartDet.length+" artículo(s) — registrado"+(pagosClean.length>1?" · "+pagosClean.length+" pagos":""));
 setMerchCarrito([]);setMerchCliente("");setEntrFoto(null);setPagoSplit(false);setPagos([]);
};
// Seguro por piloto (11-nov-2026, pedido de Patricia): mismo patrón que el Track Day, con tipo_venta:"seguro"
// y prod_id "seguro_4d" / "seguro_3d". Lo cobra GP3 por cuenta de CAMOD: no suma a ingresos ni se factura.
const seguroPagadas=useMemo(()=>{const m={};ventas.filter(v=>v.tipo_venta==="seguro").forEach(v=>{const k=_normNom(v.piloto)+"|"+(v.circ_id||"");m[k]=v;});return m;},[ventas]);
const ventaSeguro=(pilot,pagosClean,total,moneda,extra,fechaDia)=>{
 const cat=pilot.categoria||"";
 const circId=pilot.circ_id||(CIRCUITOS_BASE.find(c=>c.nombre===pilot.circuito)?.id)||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const pid=(extra&&extra.plan==="4d")?"seguro_4d":"seguro_3d";
 return {id:nuevoIdVenta(),tipo_venta:"seguro",circ_id:circId,fecha:fechaDia||HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:cat,email_cliente:pilot.email||"",tipo_factura:"CF",cuit:"",empresa:"",metodo:encodeMetodo(pagosClean,moneda),moneda,pagos:pagosClean,items:[{prod_id:pid,cantidad:1,precio_unit:total,total}],total_monto:total,total_unidades:1};
};
const registrarSeguro=async(pilot,pagosClean,total,moneda,extra={})=>{
 if(_esTempId(pilot&&pilot.circ_id)){alert("Elige la fecha (1ª, 2ª…) antes de cobrar.");return;}
 const nuevaVenta=ventaSeguro(pilot,pagosClean,total,moneda,extra);const nombre=nuevaVenta.piloto;
 setVentas(prev=>[nuevaVenta,...prev]);
 setPending(prev=>[nuevaVenta,...prev]);
 boom("Guardando seguro de "+nombre+"…");
 await syncSheets("venta",{venta:nuevaVenta});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nuevaVenta.id);
 cargarDesdeSheet();
 if(ok){boom("✓ Seguro pagado — "+nombre);}
 else{boom("✗ No se pudo confirmar el guardado del seguro de "+nombre+" — revisa conexión y vuelve a intentar",true);}
};
const editarPagoSeguro=async(ventaVieja,pilot,pagosClean,total,moneda,extra={})=>{
 const nv=ventaSeguro(pilot,pagosClean,total,moneda,extra,diaDe(ventaVieja));const nombre=nv.piloto;
 marcarBorradoLocal(ventaVieja.id);
 setVentas(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 setPending(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 boom("Guardando cambios del seguro de "+nombre+"…");
 await syncSheets("venta_delete",{id:ventaVieja.id});
 await syncSheets("venta",{venta:nv});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nv.id);
 let borrOk=await verificarVentaBorrada(ventaVieja.id);
 if(!borrOk){await syncSheets("venta_delete",{id:ventaVieja.id});await new Promise(r=>setTimeout(r,900));borrOk=await verificarVentaBorrada(ventaVieja.id);}
 cargarDesdeSheet();
 if(ok&&borrOk){boom("✓ Seguro actualizado — "+nombre);}
 else{boom("✗ No se pudo confirmar el cambio del seguro de "+nombre+" — revisa y vuelve a intentar",true);}
};
// Licencia CAMOD (25-dic-2026, pedido de Antonio): casilla en la caja, sin monto. Se guarda como
// venta tipo_venta:"licencia", prod_id "licencia_camod", total 0, método "registrada". Vale para toda
// la temporada (se registra una vez). No suma a ingresos, no se factura y no entra en la caja total.
// La leen la Técnica CAV (para habilitar la revisión) y SyncPista (app GP3 Pista).
const licenciaPagadas=useMemo(()=>{const m={};ventas.filter(v=>v.tipo_venta==="licencia").forEach(v=>{const k=_normNom(v.piloto)+"|"+tempDeId(v.circ_id);if(!m[k])m[k]=v;});return m;},[ventas]);
const _licEnCurso=useRef(new Set());
const registrarLicencia=async(pilot)=>{
 if(_esTempId(pilot&&pilot.circ_id)){alert("Elige la fecha (1ª, 2ª…) antes de registrar la licencia.");return;}
 const circId=pilot.circ_id||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const _kL=_normNom(nombre)+"|"+tempDeId(circId);
 if(licenciaPagadas[_kL]||_licEnCurso.current.has(_kL))return; // doble clic o ya registrada
 _licEnCurso.current.add(_kL);setTimeout(()=>_licEnCurso.current.delete(_kL),8000);
 const nv={id:nuevoIdVenta(),tipo_venta:"licencia",circ_id:circId,fecha:HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:pilot.categoria||"",email_cliente:pilot.email||"",tipo_factura:"CF",cuit:"",empresa:"",metodo:"registrada",moneda:"ARS",pagos:[{metodo:"registrada",moneda:"ARS",monto:0}],items:[{prod_id:"licencia_camod",cantidad:1,precio_unit:0,total:0}],total_monto:0,total_unidades:1};
 setVentas(prev=>[nv,...prev]);
 setPending(prev=>[nv,...prev]);
 boom("Guardando licencia de "+nombre+"…");
 await syncSheets("venta",{venta:nv});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nv.id);
 cargarDesdeSheet();
 if(ok){boom("✓ Licencia registrada — "+nombre);}
 else{boom("✗ No se pudo confirmar la licencia de "+nombre+" — revisa conexión y vuelve a intentar",true);}
};
const inscPagadas=useMemo(()=>{const m={};ventas.filter(v=>v.tipo_venta==="inscripcion").forEach(v=>{const k=_normNom(v.piloto)+"|"+(v.circ_id||"");m[k]=v;});return m;},[ventas]);
// Pago de Track Day por piloto (pedido de Antonio, 23-oct-2026) — independiente del pago de
// inscripción: mismo patrón que inscPagadas/registrarInscripcion/editarPagoInscripcion de arriba,
// pero con tipo_venta:"trackday" para que un piloto pueda tener uno pagado, el otro, ambos o ninguno.
const trackPagadas=useMemo(()=>{const m={};ventas.filter(v=>v.tipo_venta==="trackday").forEach(v=>{const k=_normNom(v.piloto)+"|"+(v.circ_id||"");m[k]=v;});return m;},[ventas]);
// Track bonificado (11-nov-2026): el motivo viaja en la columna Empresa ("Bonificado: <motivo>").
const empresaTrack=(pagosClean,extra)=>{const bon=Array.isArray(pagosClean)&&pagosClean[0]&&pagosClean[0].metodo==="bonificado";if(!bon)return "";const mo=((extra&&extra.motivo)||"").trim();return mo?("Bonificado: "+mo):"Bonificado";};
const registrarTrackDay=async(pilot,pagosClean,total,moneda,extra={})=>{
 if(_esTempId(pilot&&pilot.circ_id)){alert("Elige la fecha (1ª, 2ª…) antes de cobrar.");return;}
 const cat=pilot.categoria||"";
 const circId=pilot.circ_id||(CIRCUITOS_BASE.find(c=>c.nombre===pilot.circuito)?.id)||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const metodoField=encodeMetodo(pagosClean,moneda);
 const nuevaVenta={id:nuevoIdVenta(),tipo_venta:"trackday",circ_id:circId,fecha:HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:cat,email_cliente:pilot.email||"",tipo_factura:"CF",cuit:"",empresa:empresaTrack(pagosClean,extra),metodo:metodoField,moneda,pagos:pagosClean,items:[{prod_id:"trackday",cantidad:1,precio_unit:total,total}],total_monto:total,total_unidades:1};
 setVentas(prev=>[nuevaVenta,...prev]);
 setPending(prev=>[nuevaVenta,...prev]);
 boom("Guardando Track Day de "+nombre+"…");
 await syncSheets("venta",{venta:nuevaVenta});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nuevaVenta.id);
 cargarDesdeSheet();
 if(ok){boom(((pagosClean[0]&&pagosClean[0].metodo==="bonificado")?"✓ Track Day bonificado — ":"✓ Track Day pagado — ")+nombre);}
 else{boom("✗ No se pudo confirmar el guardado del Track Day de "+nombre+" — revisa conexión / PANEL_KEY y vuelve a intentar",true);}
};
const editarPagoTrackDay=async(ventaVieja,pilot,pagosClean,total,moneda,extra={})=>{
 const cat=pilot.categoria||"";
 const circId=pilot.circ_id||(CIRCUITOS_BASE.find(c=>c.nombre===pilot.circuito)?.id)||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const nv={id:nuevoIdVenta(),tipo_venta:"trackday",circ_id:circId,fecha:diaDe(ventaVieja)||HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:cat,email_cliente:pilot.email||"",tipo_factura:"CF",cuit:"",empresa:empresaTrack(pagosClean,extra),metodo:encodeMetodo(pagosClean,moneda),moneda,pagos:pagosClean,items:[{prod_id:"trackday",cantidad:1,precio_unit:total,total}],total_monto:total,total_unidades:1};
 marcarBorradoLocal(ventaVieja.id);
 setVentas(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 setPending(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 boom("Guardando cambios del Track Day de "+nombre+"…");
 await syncSheets("venta_delete",{id:ventaVieja.id});
 await syncSheets("venta",{venta:nv});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nv.id);
 let borrOk=await verificarVentaBorrada(ventaVieja.id);
 if(!borrOk){await syncSheets("venta_delete",{id:ventaVieja.id});await new Promise(r=>setTimeout(r,900));borrOk=await verificarVentaBorrada(ventaVieja.id);}
 cargarDesdeSheet();
 if(ok&&borrOk){boom("✓ Track Day actualizado — "+nombre);}
 else if(ok&&!borrOk){boom("✓ Track Day guardado — "+nombre+" · limpiando el registro viejo, se completa solo en segundos");}
 else{boom("✗ No se pudo confirmar el guardado del Track Day de "+nombre+" — revisa conexión / PANEL_KEY y vuelve a intentar",true);}
};
const registrarPilotoNuevo=(pil)=>{
 const nom=(pil.nombre||"").trim();if(!nom)return;
 const existe=todosLosPilotos.some(p=>(p.nombre||"").trim().toLowerCase()===nom.toLowerCase());
 if(existe)return;
 setPilotos([...pilotos,{num:((pil.numero||pil.num||"")+"").trim(),nombre:nom,cat:pil.categoria||pil.cat||""}]);
};
const registrarPreinscripcion=(d)=>{
 const c=CIRCUITOS_BASE.find(x=>x.id===d.circ_id);
 syncSheets("inscripcion",{nombre:d.nombre||"",apellido:d.apellido||"",dni:d.dni||"",nacimiento:d.nacimiento||"",provincia:d.provincia||"",localidad:d.localidad||"",domicilio:d.domicilio||"",telefono:d.telefono||"",telefono_acomp:d.telefono_acomp||"",email:d.email||"",categoria:d.categoria||"",numero:d.numero||"",marca:d.marca||"",modelo:d.modelo||"",equipo:d.equipo||"",sponsor:d.sponsor||"",jefe_equipo:d.jefe_equipo||"",carpa:d.carpa||"",jueves:d.jueves||"",circ_id:d.circ_id||"",circuito:c?c.nombre:"",fecha_registro:new Date().toLocaleString("es-AR")});
 boom("✓ Piloto cargado como preinscripción — "+((d.nombre||"")+" "+(d.apellido||"")).trim());
};
const registrarInscripcion=async(pilot,pagosClean,total,moneda,extra={})=>{
 if(_esTempId(pilot&&pilot.circ_id)){alert("Elige la fecha (1ª, 2ª…) antes de cobrar.");return;}
 const cat=pilot.categoria||"";
 const circId=pilot.circ_id||(CIRCUITOS_BASE.find(c=>c.nombre===pilot.circuito)?.id)||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const metodoField=encodeMetodo(pagosClean,moneda);
 const _pp=extra.pulsera_piloto||"";const _pa=Array.isArray(extra.pulseras_acomp)?extra.pulseras_acomp:[];const _com=(extra.comentario||"").trim();const _c2=(extra.cat2&&extra.cat2.categoria)?{c:extra.cat2.categoria,v:Number(extra.cat2.valor)||0,m:extra.cat2.moneda||moneda}:null;
 const _man=!!extra.manual;const _eo={};if(_pp)_eo.pp=_pp;if(_pa.length)_eo.pa=_pa;if(_com)_eo.com=_com;if(_c2)_eo.c2=_c2;if(_man)_eo.man=1;const empresaData=Object.keys(_eo).length?JSON.stringify(_eo):"";
 const nuevaVenta={id:nuevoIdVenta(),tipo_venta:"inscripcion",circ_id:circId,fecha:HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:cat,email_cliente:pilot.email||"",tipo_factura:extra.tipo_factura==="FAC"?"FAC":"CF",cuit:extra.cuit||"",empresa:empresaData,metodo:metodoField,moneda,pagos:pagosClean,pulsera_piloto:_pp,pulseras_acomp:_pa,comentario:_com,insc_cat2:_c2,insc_manual:_man,items:[{prod_id:"inscripcion_"+cat.replace(/\s+/g,"-"),cantidad:1,precio_unit:total,total}],total_monto:total,total_unidades:1};
 setVentas(prev=>[nuevaVenta,...prev]);
 setPending(prev=>[nuevaVenta,...prev]);
 boom("Guardando cobro de "+nombre+"…");
 await syncSheets("venta",{venta:nuevaVenta});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nuevaVenta.id);
 cargarDesdeSheet();
 if(ok){boom("✓ Inscripción pagada — "+nombre+(pagosClean.length>1?" · "+pagosClean.length+" pagos":""));}
 else{boom("✗ No se pudo confirmar el guardado de "+nombre+" — revisa conexión / PANEL_KEY y vuelve a intentar",true);}
};
const editarPagoInscripcion=async(ventaVieja,pilot,pagosClean,total,moneda,extra={})=>{
 const cat=pilot.categoria||"";
 const circId=pilot.circ_id||(CIRCUITOS_BASE.find(c=>c.nombre===pilot.circuito)?.id)||eventoActivo;
 const nombre=((pilot.nombre||"")+" "+(pilot.apellido||"")).trim()||"—";
 const _pp=extra.pulsera_piloto||"";const _pa=Array.isArray(extra.pulseras_acomp)?extra.pulseras_acomp:[];const _com=(extra.comentario||"").trim();const _c2=(extra.cat2&&extra.cat2.categoria)?{c:extra.cat2.categoria,v:Number(extra.cat2.valor)||0,m:extra.cat2.moneda||moneda}:null;
 const _man=!!extra.manual;const _eo={};if(_pp)_eo.pp=_pp;if(_pa.length)_eo.pa=_pa;if(_com)_eo.com=_com;if(_c2)_eo.c2=_c2;if(_man)_eo.man=1;const empresaData=Object.keys(_eo).length?JSON.stringify(_eo):"";
 const nv={id:nuevoIdVenta(),tipo_venta:"inscripcion",circ_id:circId,fecha:diaDe(ventaVieja)||HOY,piloto:nombre,num_piloto:pilot.numero||"",categoria:cat,email_cliente:pilot.email||"",tipo_factura:extra.tipo_factura==="FAC"?"FAC":"CF",cuit:extra.cuit||"",empresa:empresaData,metodo:encodeMetodo(pagosClean,moneda),moneda,pagos:pagosClean,pulsera_piloto:_pp,pulseras_acomp:_pa,comentario:_com,insc_cat2:_c2,insc_manual:_man,items:[{prod_id:"inscripcion_"+cat.replace(/\s+/g,"-"),cantidad:1,precio_unit:total,total}],total_monto:total,total_unidades:1};
 marcarBorradoLocal(ventaVieja.id);
 setVentas(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 setPending(prev=>[nv,...prev.filter(x=>x.id!==ventaVieja.id)]);
 boom("Guardando cambios del pago de "+nombre+"…");
 await syncSheets("venta_delete",{id:ventaVieja.id});
 await syncSheets("venta",{venta:nv});
 await new Promise(r=>setTimeout(r,900));
 const ok=await verificarVentaGuardada(nv.id);
 let borrOk=await verificarVentaBorrada(ventaVieja.id);
 if(!borrOk){await syncSheets("venta_delete",{id:ventaVieja.id});await new Promise(r=>setTimeout(r,900));borrOk=await verificarVentaBorrada(ventaVieja.id);}
 cargarDesdeSheet();
 if(ok&&borrOk){boom("✓ Pago actualizado — "+nombre+(pagosClean.length>1?" · "+pagosClean.length+" pagos":""));}
 else if(ok&&!borrOk){boom("✓ Pago guardado — "+nombre+" · limpiando el registro viejo, se completa solo en segundos");}
 else{boom("✗ No se pudo confirmar el guardado del pago de "+nombre+" — revisa conexión / PANEL_KEY y vuelve a intentar",true);}
};
const borrarVentaInsc=(id)=>{setVentas(ventas.filter(x=>x.id!==id));setPending(pending.filter(x=>x.id!==id));marcarBorradoLocal(id);syncSheets("venta_delete",{id});setTimeout(cargarDesdeSheet,1500);boom("✓ Cobro borrado");};

const esNeu=v=>!v.tipo_venta||v.tipo_venta==="neumatico";
const totales=useMemo(()=>{const t={};ventas.filter(esNeu).forEach(v=>{t[v.moneda]=(t[v.moneda]||0)+v.total_monto;});return t;},[ventas]);
const headerVentas=useMemo(()=>{
 const evt=eventoActivo;
 if(modo==="entradas")return ventasAbiertas.filter(v=>v.tipo_venta==="entrada"&&v.circ_id===evt);
 if(modo==="merch")return ventasAbiertas.filter(v=>v.tipo_venta==="merch"&&v.circ_id===evt);
 if(modo==="inscripcion")return ventas.filter(v=>v.tipo_venta==="inscripcion"&&v.circ_id===evt);
 return ventasAbiertas.filter(v=>esNeu(v)&&v.circ_id===evt);
},[ventas,ventasAbiertas,modo,eventoActivo]);
const totalesAbiertas=useMemo(()=>{const t={};headerVentas.forEach(v=>{t[v.moneda]=(t[v.moneda]||0)+v.total_monto;});return t;},[headerVentas]);
const vF=useMemo(()=>{let r=(filtro==="todos"?ventas:ventas.filter(v=>v.circ_id===filtro)).filter(esNeu);if(busqStats.trim().length>1){const q=busqStats.toLowerCase();r=r.filter(v=>v.piloto.toLowerCase().includes(q)||v.num_piloto.includes(q)||v.categoria.toLowerCase().includes(q));}return r;},[ventas,filtro,busqStats]);

const cargarDesdeSheet=async()=>{try{
 const seq=++lecturaSeqRef.current; // número de esta lectura: si llega después de una más nueva, se ignora (no pisa serverStockRef con datos viejos)
 const res=await fetch(withKey(SHEETS_URL+"?t="+Date.now()));
 const json=await res.json();
 if(!json||!json.ok)return;
 if(seq<lecturaAplicadaRef.current)return;lecturaAplicadaRef.current=seq;
 const ef=(json.config&&json.config.evento_forzado)?json.config.evento_forzado.toString():"";
 setEventoForzado(ef);lsSet("gp3_evento_forzado",ef);
 if(json.config&&json.config.precios_json){try{const rp=JSON.parse(json.config.precios_json);const rts=rp._ts||0;const lts=Number(lsGet("gp3_precios_ts",0))||0;if(rp.precios&&rts>lts){lsSet("gp3_precios",rp.precios);lsSet("gp3_precios_ts",rts);setPreciosRaw(rp.precios);}}catch(e){}}
 if(json.config&&json.config.costos_json){try{const rc=JSON.parse(json.config.costos_json);const rts=rc._ts||0;const lts=Number(lsGet("gp3_costos_ts",0))||0;if(rc.costos&&rts>lts){const merged={...COSTOS_DEFAULT,...rc.costos};lsSet("gp3_costos",merged);lsSet("gp3_costos_ts",rts);setCostosNeuRaw(merged);}}catch(e){}}
 if(json.config&&json.config.tipos_entrada_json){try{const re=JSON.parse(json.config.tipos_entrada_json);const rts=re._ts||0;const lts=Number(lsGet("gp3_tipos_entrada_ts",0))||0;if(Array.isArray(re.tipos)&&re.tipos.length&&rts>lts){const mer=mergeEntradas(re.tipos);lsSet("gp3_tipos_entrada",mer);lsSet("gp3_tipos_entrada_ts",rts);setTiposEntradaRaw(mer);}}catch(e){}}
 if(json.config&&json.config.merch_json){try{const rm=JSON.parse(json.config.merch_json);const rts=rm._ts||0;const lts=Number(lsGet("gp3_merch_items_ts",0))||0;if(Array.isArray(rm.items)&&rts>lts){lsSet("gp3_merch_items",rm.items);lsSet("gp3_merch_items_ts",rts);setMerchItemsRaw(rm.items);}}catch(e){}}
 if(json.config&&json.config.admin_json){try{const aj=JSON.parse(json.config.admin_json);const t=Number(aj&&aj.tc)||0;if(t>0){const f={};Object.keys((aj&&aj.fechas)||{}).forEach(k=>{const x=Number(aj.fechas[k]&&aj.fechas[k].tc)||0;if(x>0)f[k]={tc:x};});const nv={tc:t,fechas:f,_ts:Number(aj&&aj._ts)||0};lsSet("gp3_tc_srv",nv);setTcSrv(pv=>JSON.stringify(pv)===JSON.stringify(nv)?pv:nv);}}catch(e){}}
 if(json.config&&json.config.aranceles_json){try{const ra=JSON.parse(json.config.aranceles_json);const rts=ra._ts||0;const lts=Number(lsGet("gp3_aranceles_ts",0))||0;if(ra.aranceles&&rts>lts){lsSet("gp3_aranceles",ra.aranceles);lsSet("gp3_aranceles_ts",rts);setArancelesRaw(ra.aranceles);}}catch(e){}}
 if(json.config&&json.config.usd_fijos_json){try{const ru=JSON.parse(json.config.usd_fijos_json);const rts=ru._ts||0;const lts=Number(lsGet("gp3_usd_fijos_ts",0))||0;if(ru.usdFijos&&rts>lts){lsSet("gp3_usd_fijos",ru.usdFijos);lsSet("gp3_usd_fijos_ts",rts);setUsdFijosRaw(ru.usdFijos);}}catch(e){}}
 if(Array.isArray(json.cierresDia)){const cds=[];for(let i=1;i<json.cierresDia.length;i++){const row=json.cierresDia[i];if(!row||!row[4])continue;try{cds.push(JSON.parse(row[4]));}catch(e){}}setCierresDiaRaw(cds);lsSet("gp3_cierres_dia",cds);}
 if(Array.isArray(json.stock)){const fromSheet={};for(let i=1;i<json.stock.length;i++){const row=json.stock[i];const id=(row&&row[0]!=null)?row[0].toString().trim():"";if(!id)continue;fromSheet[id]={bodega:Number(row[3])||0,transito:Number(row[4])||0,flotante:Number(row[5])||0};}if(Object.keys(fromSheet).length>0){serverStockRef.current=normalizarStock(fromSheet);serverStockTsRef.current=Date.now();serverStockEsRealRef.current=true;
   const idsSrv=new Set((Array.isArray(json.ventas)?json.ventas:[]).slice(1).map(r=>Number(r&&r[0])).filter(Boolean));const borrL=new Set(lsGet("gp3_borrados_local",[]).map(Number));
   const ventaPropiaSinLlegar=(pendingRef.current||[]).some(p=>p&&!idsSrv.has(p.id)&&!borrL.has(p.id)&&Date.now()-Number(p.id)<120000&&(p.items||[]).some(it=>it&&STOCK0[it.prod_id]!==undefined)); // aud2: el servidor aún no procesó una venta de este teléfono → su stock todavía no la descuenta
   if(!ventaPropiaSinLlegar&&Date.now()-stockDirtyRef.current>8000){const ns={...STOCK0,...fromSheet};lsSet("gp3_stock",ns);setStockRaw(ns);}
   // v2026.11.13-D: sin conciliación local (el servidor es la única fuente del stock).
   }}
 if(Array.isArray(json.ventas)){
   const remoto=[];
   for(let i=1;i<json.ventas.length;i++){
     const row=json.ventas[i];if(!row||row[0]==null||row[0]==="")continue;
     const id=Number(row[0]);if(!id)continue;
     const moneda=(row[11]||"USD").toString();
     const items=(row[12]||"").toString().split("|").map(s=>s.trim()).filter(Boolean).map(tok=>{const m=tok.match(/^(.+)x(\d+)$/);return m?{prod_id:m[1],cantidad:parseInt(m[2],10)}:null;}).filter(Boolean);
     const totalMonto=Number(row[13])||0;
     const unidades=items.reduce((s,it)=>s+it.cantidad,0);
     const brutos=items.map(it=>{const p=todosLosProductos.find(x=>x.id===it.prod_id);return (p?getPrecio(p,moneda,precios):0)*it.cantidad;});
     const sumaBrutos=brutos.reduce((a,b)=>a+b,0);
     const factor=sumaBrutos>0?totalMonto/sumaBrutos:0;
     const itemsFull=items.map((it,k)=>({prod_id:it.prod_id,cantidad:it.cantidad,precio_unit:it.cantidad>0?Math.round(brutos[k]*factor/it.cantidad):0,total:Math.round(brutos[k]*factor)}));
     const _dec=decodeMetodo((row[10]||"").toString(),moneda,totalMonto);
     const _pid0=(items[0]&&items[0].prod_id)||"";
     const _tv=(""+_pid0).indexOf("entrada_")===0?"entrada":(""+_pid0).indexOf("inscripcion_")===0?"inscripcion":(""+_pid0).indexOf("merch_")===0?"merch":(""+_pid0)==="trackday"?"trackday":(""+_pid0).indexOf("seguro_")===0?"seguro":(""+_pid0).indexOf("licencia_")===0?"licencia":"neumatico";
     let _pp="",_pa=[],_com="",_c2=null,_man=false;if(_tv==="inscripcion"){const _emp=(row[9]||"").toString();if(_emp.indexOf("{")===0){try{const _o=JSON.parse(_emp);_pp=_o.pp||"";_pa=Array.isArray(_o.pa)?_o.pa:[];_com=_o.com||"";_c2=_o.c2||null;_man=!!_o.man;}catch(e){}}}
     remoto.push({id,tipo_venta:_tv,fecha:(row[1]||"").toString(),circ_id:(row[2]||"").toString(),num_piloto:(row[3]||"").toString(),piloto:(row[4]||"").toString(),categoria:(row[5]||"").toString(),email_cliente:(row[6]||"").toString(),tipo_factura:row[7]==="Factura"?"FAC":"CF",cuit:(row[8]||"").toString(),empresa:(row[9]||"").toString(),metodo:_dec.metodo,vip_code:(_dec.metodo==="vip_qr"?(row[8]||"").toString():undefined),pulsera_piloto:_pp,pulseras_acomp:_pa,comentario:_com,insc_cat2:_c2,insc_manual:_man,pagos:_dec.pagos,moneda,items:itemsFull,total_monto:totalMonto,total_unidades:unidades});
   }
   const serverBorr=new Set((json.borrados||[]).map(x=>Number(x)).filter(Boolean));
   const localBorr=lsGet("gp3_borrados_local",[]).map(Number).filter(Boolean);
   const localBorrClean=localBorr.filter(id=>!serverBorr.has(id));
   if(localBorrClean.length!==localBorr.length)lsSet("gp3_borrados_local",localBorrClean);
   // Reintento activo de borrados no confirmados: venta_delete viaja no-cors (el cliente nunca ve
   // si el POST llegó), así que cualquier borrado que el servidor todavía no reconoce en
   // json.borrados se reenvía en cada sondeo de 12s hasta que quede confirmado. Sin esto, un
   // borrado que falló en silencio dejaba la fila vieja viva para siempre en la planilla y
   // reaparecía como pendiente en cualquier otro dispositivo/sesión (reporte de Antonio, 12-ago-2026).
   if(localBorrClean.length>0&&Array.isArray(json.ventas)&&json.ventas.some(row=>row&&localBorrClean.includes(Number(row[0])))){
     localBorrClean.forEach(id=>{syncSheets("venta_delete",{id});});
   }
   const borradosSet=new Set([...serverBorr,...localBorrClean]);
   const remotoOk=remoto.filter(v=>!borradosSet.has(v.id));
   const pend=lsGet("gp3_ventas_pending",[]);
   const remotoIds=new Set(remotoOk.map(v=>v.id));
   const stillPending=pend.filter(p=>!remotoIds.has(p.id)&&!borradosSet.has(p.id));
   if(stillPending.length!==pend.length){setPending(stillPending);}
   // Reenvío de ventas que el servidor todavía no muestra. (Hasta el 4-sep-2026 aquí también se
   // re-empujaba la copia LOCAL completa del stock: con última-escritura-gana eso pisaba las ventas
   // de otros teléfonos cuando el servidor estaba lento. El stock ahora se concilia en conciliarStock.)
   stillPending.forEach(p=>{syncSheets("venta",{venta:p});});
   // La planilla no guarda estado_entrada / categoría de pulsera / foto del comprobante (son
   // datos de este dispositivo). Al refrescar desde el servidor, se conservan desde la copia
   // local para que la marca "pendiente" de una transferencia y su comprobante no se pierdan.
   const localPrev=lsGet("gp3_ventas",[]);
   const extraById=new Map();(Array.isArray(localPrev)?localPrev:[]).forEach(v=>{if(v&&v.id&&(v.estado_entrada||v.categoria_pulsera||v.foto_comprobante))extraById.set(v.id,v);});
   const byId=new Map();remotoOk.forEach(v=>{const ex=extraById.get(v.id);byId.set(v.id,ex?{...v,estado_entrada:v.estado_entrada||ex.estado_entrada,categoria_pulsera:v.categoria_pulsera||ex.categoria_pulsera,foto_comprobante:v.foto_comprobante||ex.foto_comprobante}:v);});stillPending.forEach(v=>byId.set(v.id,v));
   const merged=[...byId.values()].sort((a,b)=>b.id-a.id);
   setVentas(merged);
 }
}catch(e){}};
useEffect(()=>{cargarDesdeSheet();const id=setInterval(cargarDesdeSheet,12000);const onVis=()=>{if(document.visibilityState==="visible")cargarDesdeSheet();};document.addEventListener("visibilitychange",onVis);return()=>{clearInterval(id);document.removeEventListener("visibilitychange",onVis);};},[]); // al volver del segundo plano se relee el servidor enseguida
// (Antes había aquí un efecto que, al iniciar sesión como admin, empujaba precios_json al
// servidor sin verificar ni comparar versiones — podía pisar datos reales del servidor con
// una copia local vieja solo por abrir el panel. Se quitó: ahora precios/costos solo se
// guardan con el botón "Guardar precios y costos", que sí verifica el guardado.)

const tabs=modo==="admin"?[["venta","🛒 Neumáticos"],["entradas","🎫 Entradas"],["merch","🛍 Merch"],["stock","📦 Stock"],["estadisticas","📊 Stats"],["cierre","🗂 Cierre"],["gestion","⚙️ Gestión"],["admin","📈 Administración"],["vip","⭐ VIP"],["inscripciones","📋 Inscripciones"],["calendario","📅 Calendario"]]
 :modo==="entradas"?[["entradas","🎫 Entradas"]]
 :modo==="merch"?[["merch","🛍 Merch"]]
 :modo==="inscripcion"?[["inscripciones","📋 Inscripciones"]]
 :[["venta","🛒 Neumáticos"],["mis_stats","📊 Mi Resumen"]];

// ==================== VISTA MODO MOTO4 ====================
if(m4.on&&m4.data){
 // Ronda 13: copia de los datos con las listas garantizadas como arreglos. Con rol "cobranza" el servidor las manda vacías (y una versión anterior podría omitirlas): así los cálculos de abajo no se caen aunque no se muestren.
 const D={...m4.data};["temporadas","bloques","eventos","items","gastos","sponsors","pilotos","cuotas"].forEach(k=>{if(!Array.isArray(D[k]))D[k]=[];});
 const tcTemp=(D.temporadas.find(x=>String(x.anio)===String(m4.temporada))||{}).tc||920;
 const presTotal=D.bloques.reduce((s,b)=>s+(parseFloat(b.presupuesto)||0),0);
 const realTot=D.gastos.filter(g=>String(g.anulado)!=="SI").reduce((s,g)=>s+(parseFloat(g.monto_clp)||0),0);
 const ingTotal=D.sponsors.reduce((s,x)=>s+(parseFloat(x.comprometido)||0),0);
 const cobrado=D.sponsors.reduce((s,x)=>s+(parseFloat(x.cobrado)||0),0);
 const cuotasDe=(pid)=>D.cuotas.filter(c=>c.piloto_id===pid).sort((a,b)=>a.numero-b.numero);
 const hoyM4=new Date();hoyM4.setHours(0,0,0,0);
 const diasM4=(v)=>Math.round((new Date(v)-hoyM4)/86400000);
 const fFechaM4=(v)=>{const d=new Date(v);return isNaN(d)?"—":d.toLocaleDateString("es-CL",{day:"2-digit",month:"short",year:"numeric"});};
 // Ronda 12: en el modo Moto4 queda solo Finanzas 2027 (pedido de Antonio, 20-oct-2026). Las vistas antiguas (Resumen, Eventos, Sponsors, Cargar gasto, Pilotos) siguen en el código pero no se muestran; la temporada 2026 está en la planilla de respaldo.
 // Ronda 13 (21-oct-2026): claves por rol (admin = clave principal de Antonio y Alexis; cobranza = clave de Patricia, que solo ve Pilotos / Plan de pagos / Cobranza dentro del módulo). El dólar de la cabecera es el del módulo (observado del Banco Central vía mindicador.cl, o manual): el módulo lo manda con finDolar y el lápiz le pide editarlo con finDolarEditar; mientras no llegue se muestra el dólar de la temporada como antes. Con rol cobranza no se muestran el lápiz ni «+ Nueva temporada» (el servidor igual los rechazaría con SIN_PERMISO).
 const m4Cobranza=m4.rol==="cobranza";
 // 21-nov-2026: pestaña «Moto4 Técnica» (fichas de motos, mantención, tandas, bodega y caídas). Es una app aparte en /tecnica con su propia clave de encargado; aquí solo se abre. No se muestra con la clave de cobranza (Patricia).
 const tabsM4=m4Cobranza?[["finanzas","💹 Finanzas 2027"]]:[["finanzas","💹 Finanzas 2027"],["tecnica","🔧 Moto4 Técnica"]];
 const th={background:"#16161d",color:"#fff",textAlign:"left",padding:"8px 10px",fontSize:11,letterSpacing:1,textTransform:"uppercase"};
 const td={padding:"8px 10px",borderBottom:`1px solid ${C.border}`,fontSize:13.5};
 const tdn={...td,textAlign:"right",fontVariantNumeric:"tabular-nums",fontWeight:600};
 const kpi=(n,l,extra)=>(<div style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:12,padding:"14px 16px",flex:1,minWidth:170}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:26,lineHeight:1}}>{n}</div><div style={{fontSize:10.5,color:C.gray,letterSpacing:1,textTransform:"uppercase",marginTop:5}}>{l}</div>{extra}</div>);
 const pill=(bg,col,txt)=>(<span style={{background:bg,color:col,borderRadius:12,padding:"1px 10px",fontSize:11,fontWeight:700}}>{txt}</span>);
 const mini={fontSize:12,fontWeight:700,background:"#fff",border:`1px dashed ${C.gray2}`,color:C.gray,borderRadius:8,padding:"5px 11px",cursor:"pointer"};
 const evActivos=D.eventos;
 const evSel=m4.evSel||((evActivos[0]||{}).evento||"");
 const itemsDe=(ev)=>D.items.filter(i=>i.evento===ev);
 const realItem=(ev,it)=>D.gastos.filter(g=>g.evento===ev&&g.item===it&&String(g.anulado)!=="SI").reduce((s,g)=>s+(parseFloat(g.monto_clp)||0),0);
 const pilotoPag=(pid)=>cuotasDe(pid).filter(c=>String(c.pagada)==="SI").reduce((s,c)=>s+(parseFloat(c.monto)||0),0);
 const pilSel=D.pilotos[Math.min(m4.pilSel,Math.max(0,D.pilotos.length-1))];
 return(
 <><style>{GS}</style>
 <div style={{minHeight:"100vh",background:C.dark}}>
  <div style={{height:3,background:`linear-gradient(90deg,${C.red},#ff6b6b,${C.red})`}}/>
  <header style={{background:C.dark2,borderBottom:`1px solid ${C.border}`,padding:"10px 16px"}}>
   <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,maxWidth:1200,margin:"0 auto",flexWrap:"wrap"}}>
    <div style={{display:"flex",alignItems:"center",gap:10}}><Logo size="sm"/><Badge color="#3E86C6">MOTO4</Badge></div>
    <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
     <select value={m4.temporada} onChange={e=>{m4Set({temporada:e.target.value,cargando:true});m4Reload(e.target.value);}} style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:15,padding:"6px 10px",border:`2px solid ${C.red}`,borderRadius:8,color:C.red,background:"#fff"}}>
      {D.temporadas.map(x=>(<option key={x.anio} value={x.anio}>TEMPORADA {x.anio}</option>))}
     </select>
     {!m4Cobranza&&!m4Angosto&&<button style={mini} onClick={()=>{const y=prompt("¿Qué año? (ej: 2027)");if(!y)return;m4Post("temporada_nueva",{anio:y,desde:m4.temporada}).then(()=>m4Reload(y));}}>+ Nueva temporada</button>}
     {m4.finDolar
      ? <span style={{fontSize:12,color:C.gray}} title={m4.finDolar.modo==="manual"?"Dólar escrito a mano en Finanzas 2027":"Dólar observado · Banco Central de Chile (vía mindicador.cl)"}>Dólar: <b>${finDolarTxt(m4.finDolar.valor)}</b> · {m4.finDolar.modo==="manual"?"manual":"observado"+(m4.finDolar.dia?" "+finDiaCorto(m4.finDolar.dia):"")}{!m4Cobranza&&<> <span style={{cursor:"pointer"}} title="Editar el dólar en Finanzas 2027" onClick={finDolarEditar}>✏️</span></>}</span>
      : <span style={{fontSize:12,color:C.gray}}>Dólar: <b>${tcTemp}</b>{!m4Cobranza&&<> <span style={{cursor:"pointer"}} onClick={()=>{const v=prompt("Tipo de cambio USD→CLP:",tcTemp);if(v)m4Post("tc",{tc:v});}}>✏️</span></>}</span>}
     <button onClick={()=>m4Set({on:false,pin:"",data:null,rol:"admin",finDolar:null,tab:"finanzas"})} style={{background:"transparent",border:`1px solid ${C.border2}`,color:C.gray,padding:"8px 14px",borderRadius:8,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>SALIR</button>
    </div>
   </div>
  </header>
  <div style={{maxWidth:m4.tab==="finanzas"?"none":1200,margin:"0 auto",padding:m4Angosto&&m4.tab==="finanzas"?"8px 6px 0":"12px 16px 40px"}}>
   <div style={{display:(m4Angosto&&tabsM4.length<2)?"none":"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>
    {tabsM4.map(([k,l])=>(<button key={k} onClick={()=>m4Set({tab:k})} style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,letterSpacing:1,padding:"8px 16px",border:`1px solid ${m4.tab===k?C.red:C.border}`,background:m4.tab===k?C.red:C.dark3,color:m4.tab===k?"#fff":C.gray,borderRadius:9,cursor:"pointer",textTransform:k==="tecnica"?"none":"uppercase"}}>{l}</button>))}
   </div>
   {m4.tab==="tecnica"&&!m4Cobranza&&(<div style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:12,padding:"22px 20px",maxWidth:640}}>
    <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:26,letterSpacing:1}}>🔧 Moto4 Técnica</div>
    <p style={{fontSize:14,color:C.gray,lineHeight:1.5,margin:"8px 0 16px"}}>Fichas de las motos, mantención según el manual Honda NSF250R, tandas de cada piloto, bodega de repuestos con costo puesto en Chile y cargos por caídas. Se abre como una app aparte, con la clave del encargado.</p>
    <a href="/tecnica" target="_blank" rel="noopener noreferrer" style={{display:"inline-block",background:C.red,color:"#fff",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:16,letterSpacing:1,padding:"10px 22px",borderRadius:9,textDecoration:"none"}}>Abrir Moto4 Técnica</a>
    <p style={{fontSize:12.5,color:C.gray,lineHeight:1.5,margin:"14px 0 0"}}>En el teléfono abre <b>panel.gp3sports.lat/tecnica</b>. En Android: menú ⋮ de Chrome › «Instalar aplicación». En iPhone: Safari › Compartir › «Agregar a inicio».</p>
   </div>)}
   {m4.tab==="finanzas"&&(<iframe ref={finRef} title="Finanzas 2027" srcDoc={FIN2027_HTML} onLoad={finEnviar} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads" style={{width:"100%",height:m4Alto?m4Alto+"px":"calc(100vh - 150px)",minHeight:m4Alto?380:620,border:`1px solid ${C.border}`,borderRadius:12,background:"#fff",display:"block"}}/>)}


   {m4.tab==="resumen"&&(<>
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
     {kpi(m4FM(presTotal),"Presupuesto temporada")}
     {kpi(m4FM(realTot),"Gasto real acumulado",<div style={{fontSize:11.5,fontWeight:700,marginTop:3}}>{presTotal?(realTot/presTotal*100).toFixed(0):0}% del presupuesto</div>)}
     {kpi(m4FM(ingTotal-presTotal),"Margen si se cumple presupuesto",<div style={{fontSize:11.5,fontWeight:700,marginTop:3,color:cobrado-realTot>=0?C.green:C.red}}>Real a la fecha: {m4FM(cobrado-realTot)}</div>)}
     {kpi(m4FM(cobrado),"Cobrado (sponsors + pilotos)",<div style={{fontSize:11.5,fontWeight:700,marginTop:3}}>{ingTotal?(cobrado/ingTotal*100).toFixed(0):0}% de lo comprometido · Por cobrar: {m4FM(ingTotal-cobrado)}</div>)}
    </div>
    <div style={{display:"flex",alignItems:"center",gap:10,margin:"14px 0 8px"}}><b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,letterSpacing:1}}>SEMÁFORO POR EVENTO</b><button style={mini} onClick={()=>{const n=prompt("Nombre del evento nuevo:");if(!n)return;const p=prompt("Presupuesto CLP:","9000000");m4Post("evento_nuevo",{nombre:n,presupuesto:p});}}>+ Agregar evento</button></div>
    <table style={{width:"100%",borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`}}>
     <thead><tr><th style={th}>Evento</th><th style={th}>Estado</th><th style={{...th,textAlign:"right"}}>Presupuesto</th><th style={{...th,textAlign:"right"}}>Real</th><th style={{...th,textAlign:"right"}}>Desvío</th></tr></thead>
     <tbody>{evActivos.map((e,i)=>{const real=m4RealEvento(e.evento);const pres=parseFloat(e.presupuesto)||0;const[col,txt,bg,fg]=m4Estado(pres,real);
      return(<tr key={i}><td style={td}><b>{e.evento}</b> <span style={{cursor:"pointer",opacity:.5}} onClick={()=>{const n=prompt("Nuevo nombre / locación:",e.evento);if(n&&n!==e.evento)m4Post("evento_ren",{viejo:e.evento,nuevo:n},d=>{d.eventos.forEach(v=>{if(v.evento===e.evento)v.evento=n;});d.items.forEach(v=>{if(v.evento===e.evento)v.evento=n;});d.gastos.forEach(v=>{if(v.evento===e.evento)v.evento=n;});});}}>✏️</span></td>
      <td style={td}><span style={{display:"inline-block",width:10,height:10,borderRadius:"50%",background:col,marginRight:6}}/>{pill(bg,fg,txt)}</td>
      <td style={tdn}>{m4F(pres)} <span style={{cursor:"pointer",opacity:.5}} onClick={()=>{const n=prompt("Nuevo presupuesto CLP de "+e.evento+":",pres);if(n===null||n==="")return;m4Post("evento_edit",{evento:e.evento,presupuesto:n},d=>{const x=d.eventos.find(v=>v.evento===e.evento);if(x)x.presupuesto=parseFloat(n)||0;});}}>✏️</span></td><td style={tdn}>{real?m4F(real):"—"}{m4TieneAjuste(e.evento)&&<span title="Incluye valor puesto a mano" style={{fontSize:10,opacity:.55}}> ✍️</span>} <span style={{cursor:"pointer",opacity:.5}} title="Poner gasto real" onClick={()=>m4PonerReal(e.evento,real)}>✏️</span></td><td style={{...tdn,color:real>pres?C.red:C.green}}>{real?m4F(real-pres):"—"}</td></tr>);})}
     </tbody></table>
    <div style={{display:"flex",alignItems:"center",gap:10,margin:"18px 0 8px"}}><b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,letterSpacing:1}}>BLOQUES DE TEMPORADA</b><button style={mini} onClick={()=>{const n=prompt("Nombre del bloque nuevo:");if(!n)return;const p=prompt("Presupuesto CLP:","0");m4Post("bloque_nuevo",{nombre:n,presupuesto:p});}}>+ Agregar bloque</button></div>
    <table style={{width:"100%",borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`}}>
     <thead><tr><th style={th}>Bloque</th><th style={{...th,textAlign:"right"}}>Presupuesto</th><th style={th}>Nota</th></tr></thead>
     <tbody>{D.bloques.map((b,i)=>(<tr key={i}><td style={td}>{b.bloque} <span style={{cursor:"pointer",opacity:.5}} onClick={()=>{const n=prompt("Nombre:",b.bloque);if(!n)return;const p=prompt("Presupuesto CLP:",b.presupuesto);m4Post("bloque_edit",{viejo:b.bloque,nuevo:n,presupuesto:p});}}>✏️</span></td><td style={tdn}>{m4F(b.presupuesto)}</td><td style={{...td,color:C.gray,fontSize:12}}>{b.nota}</td></tr>))}
      <tr><td style={{...td,fontWeight:800}}>Total temporada {m4.temporada}</td><td style={{...tdn,fontWeight:800}}>{m4F(presTotal)}</td><td style={td}></td></tr>
     </tbody></table>
   </>)}

   {m4.tab==="eventos"&&(<>
    <select value={evSel} onChange={e=>m4Set({evSel:e.target.value})} style={{fontSize:15,padding:"9px 12px",border:`1px solid ${C.border2}`,borderRadius:9,marginBottom:12,width:"100%",maxWidth:420}}>
     {evActivos.map(e=>(<option key={e.evento} value={e.evento}>{e.evento}</option>))}
    </select>
    <table style={{width:"100%",borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`}}>
     <thead><tr><th style={th}>Ítem</th><th style={{...th,textAlign:"right"}}>Presupuesto</th><th style={{...th,textAlign:"right"}}>Real</th><th style={{...th,textAlign:"right"}}>Desvío</th><th style={th}>Estado</th></tr></thead>
     <tbody>{itemsDe(evSel).map((it,i)=>{const r=realItem(evSel,it.item);const p=parseFloat(it.presupuesto)||0;const[col,txt,bg,fg]=m4Estado(p,r);
      return(<tr key={i}><td style={td}>{it.item}</td><td style={tdn}>{m4F(p)}</td><td style={tdn}>{r?m4F(r):"—"}</td><td style={{...tdn,color:r>p?C.red:C.green}}>{r?m4F(r-p):"—"}</td><td style={td}>{pill(bg,fg,txt)}</td></tr>);})}
     </tbody></table>
    <button style={{...mini,marginTop:10}} onClick={()=>{const n=prompt("Ítem nuevo para "+evSel+":");if(!n)return;const p=prompt("Presupuesto CLP:","0");m4Post("item_nuevo",{evento:evSel,item:n,presupuesto:p});}}>+ Agregar ítem a este evento</button>
   </>)}

   {m4.tab==="sponsors"&&(
    <table style={{width:"100%",borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`}}>
     <thead><tr><th style={th}>Sponsor</th><th style={{...th,textAlign:"right"}}>Comprometido</th><th style={{...th,textAlign:"right"}}>Facturado</th><th style={{...th,textAlign:"right"}}>Cobrado</th><th style={th}>% cobrado</th><th style={th}></th></tr></thead>
     <tbody>{D.sponsors.map((x,i)=>{const c=parseFloat(x.comprometido)||0,fa=parseFloat(x.facturado)||0,co=parseFloat(x.cobrado)||0;const pct=c?co/c*100:0;
      return(<tr key={i}><td style={td}><b>{x.sponsor}</b></td><td style={tdn}>{m4F(c)}</td><td style={tdn}>{m4F(fa)}</td><td style={{...tdn,color:C.green}}>{m4F(co)}</td>
      <td style={td}><div style={{height:8,background:"#eceef3",borderRadius:5,overflow:"hidden",minWidth:90}}><div style={{width:Math.min(100,pct)+"%",height:"100%",background:pct>=100?C.green:"#3E86C6"}}/></div><span style={{fontSize:11,color:C.gray}}>{pct.toFixed(0)}%</span></td>
      <td style={td}><button style={mini} onClick={()=>{const fN=prompt("Facturado CLP de "+x.sponsor+":",fa);const cN=prompt("Cobrado CLP:",co);m4Post("sponsor_edit",{sponsor:x.sponsor,facturado:fN===null?undefined:fN,cobrado:cN===null?undefined:cN},d=>{const s=d.sponsors.find(v=>v.sponsor===x.sponsor);if(s){if(fN!==null&&fN!=="")s.facturado=parseFloat(fN)||0;if(cN!==null&&cN!=="")s.cobrado=parseFloat(cN)||0;}});}}>✏️ Actualizar</button></td></tr>);})}
     </tbody></table>
   )}

   {m4.tab==="gasto"&&(<>
    <div style={{maxWidth:460,background:C.dark3,border:`1px solid ${C.border}`,borderRadius:12,padding:20}}>
     <b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,letterSpacing:1}}>CARGAR GASTO REAL</b>
     {[["Evento",<select key="e" value={m4.gEv||evSel} onChange={e=>m4Set({gEv:e.target.value})} style={{width:"100%",fontSize:15,padding:"9px 12px",border:`1px solid ${C.border2}`,borderRadius:9}}>{evActivos.map(e=>(<option key={e.evento} value={e.evento}>{e.evento}</option>))}</select>],
       ["Ítem",<select key="i" value={m4.gItem} onChange={e=>m4Set({gItem:e.target.value})} style={{width:"100%",fontSize:15,padding:"9px 12px",border:`1px solid ${C.border2}`,borderRadius:9}}><option value="">— elegir —</option>{itemsDe(m4.gEv||evSel).map(it=>(<option key={it.item} value={it.item}>{it.item}</option>))}<option value="OTRO">OTRO</option></select>],
       ["Monto",<input key="m" type="number" value={m4.gMonto} onChange={e=>m4Set({gMonto:e.target.value})} placeholder="0" style={{width:"100%",fontSize:15,padding:"9px 12px",border:`1px solid ${C.border2}`,borderRadius:9}}/>],
       ["Moneda",<select key="mo" value={m4.gMon} onChange={e=>m4Set({gMon:e.target.value})} style={{width:"100%",fontSize:15,padding:"9px 12px",border:`1px solid ${C.border2}`,borderRadius:9}}><option>CLP</option><option>USD</option><option>BRL</option><option>ARS</option></select>]
     ].map(([l,inp],i)=>(<div key={i}><div style={{fontSize:11,letterSpacing:1,textTransform:"uppercase",color:C.gray,fontWeight:700,margin:"12px 0 4px"}}>{l}</div>{inp}</div>))}
     <button onClick={()=>{if(!m4.gMonto||!(m4.gItem)){alert("Elige ítem y monto");return;}{const evG=m4.gEv||evSel;if(m4TieneAjuste(evG)&&!confirm("Ojo: el real de "+evG+" lo pusiste a mano. Este gasto se sumará encima; si quieres dejarlo cuadrado, vuelve a usar Poner gasto real después. ¿Cargar igual?"))return;const mo=m4.gMon,or=parseFloat(m4.gMonto)||0,clp=mo==="USD"?or*tcTemp:mo==="BRL"?or*170:mo==="ARS"?or*0.75:or;m4Post("gasto",{evento:m4.gEv||evSel,item:m4.gItem,monto:m4.gMonto,moneda:m4.gMon},d=>{d.gastos.push({temporada:m4.temporada,evento:m4.gEv||evSel,item:m4.gItem,monto_clp:Math.round(clp),moneda:mo,monto_original:or,fecha:"",usuario:"panel",_fila:"nuevo"});});m4Set({gMonto:""});}}} style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:16,letterSpacing:2,background:C.red,color:"#fff",border:0,borderRadius:9,padding:"12px 24px",cursor:"pointer",textTransform:"uppercase",marginTop:16,width:"100%"}}>GUARDAR GASTO</button>
     <div style={{fontSize:12,color:C.gray,marginTop:10}}>Queda en la planilla con fecha, moneda, dólar del día (${tcTemp}) y usuario. USD se convierte automático.</div>
    </div>
    {(D.gastos||[]).filter(g=>String(g.anulado)!=="SI").length>0&&(<div style={{marginTop:16}}>
     <b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:16,letterSpacing:1}}>ÚLTIMOS GASTOS CARGADOS</b>
     <table style={{width:"100%",maxWidth:760,borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`,marginTop:8}}>
      <thead><tr><th style={th}>Evento</th><th style={th}>Ítem</th><th style={{...th,textAlign:"right"}}>Monto CLP</th><th style={th}>Fecha</th><th style={th}></th></tr></thead>
      <tbody>{(D.gastos||[]).filter(g=>String(g.anulado)!=="SI").slice(-10).reverse().map((g,i)=>(<tr key={i}>
       <td style={td}>{g.evento}</td><td style={td}>{g.item==="AJUSTE AL REAL"?<span style={{color:C.gray}}>✍️ Ajuste al real</span>:g.item}</td><td style={tdn}>{m4F(g.monto_clp)}{g.moneda&&g.moneda!=="CLP"?<span style={{fontSize:11,color:C.gray}}> ({g.moneda} {g.monto_original})</span>:null}</td>
       <td style={{...td,fontSize:12,color:C.gray}}>{g.fecha?String(g.fecha).slice(0,10):"recién"}</td>
       <td style={td}>{typeof g._fila==="number"?<button style={{...mini,color:C.red,borderColor:C.red}} onClick={()=>{if(!confirm("¿Anular este gasto de "+m4F(g.monto_clp)+" en "+g.evento+"? Se descuenta del Real (queda registrado como anulado en la planilla)."))return;m4Post("gasto_anular",{fila:g._fila},d=>{const x=d.gastos.find(v=>v._fila===g._fila);if(x)x.anulado="SI";});}}>✖ Anular</button>:<span style={{fontSize:11,color:C.gray}}>guardando…</span>}</td></tr>))}
      </tbody></table>
     <div style={{fontSize:12,color:C.gray,marginTop:6}}>Anular no borra: el gasto queda marcado en la planilla y deja de sumar al Real.</div>
    </div>)}
   </>)}

   {m4.tab==="pilotos"&&(<>
    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}><b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,letterSpacing:1}}>COBRO PILOTOS</b><button style={mini} onClick={()=>{const n=prompt("Nombre del piloto:");if(!n)return;const em=prompt("Correo:","");const to=prompt("Total a pagar CLP:","10000000");const nc=prompt("¿En cuántas cuotas?","4");m4Post("piloto_nuevo",{nombre:n,email:em,total:to,cuotas:nc});}}>+ Agregar piloto</button></div>
    <table style={{width:"100%",borderCollapse:"collapse",background:C.dark3,borderRadius:12,overflow:"hidden",border:`1px solid ${C.border}`}}>
     <thead><tr><th style={th}>Piloto</th><th style={{...th,textAlign:"right"}}>Total</th><th style={{...th,textAlign:"right"}}>Pagado</th><th style={{...th,textAlign:"right"}}>Pendiente</th><th style={th}>Estado</th></tr></thead>
     <tbody>{D.pilotos.map((p,i)=>{const pag=pilotoPag(p.id);const tot=parseFloat(p.total)||0;const pend=cuotasDe(p.id).filter(c=>String(c.pagada)!=="SI");
      const prox=pend[0];const dv=prox?diasM4(prox.vence):null;
      const est=!pend.length?pill("rgba(0,168,132,.13)",C.green,"✔ Pagado completo"):dv<0?pill("rgba(232,0,29,.1)",C.red,"⚠ Vencida hace "+(-dv)+" días"):dv<=5?pill("rgba(200,146,10,.15)","#c8920a","Vence en "+dv+" días · 📧"):pill("#eceef3",C.gray,"Próxima: "+fFechaM4(prox.vence));
      return(<tr key={p.id} style={{cursor:"pointer",background:i===m4.pilSel?"#eef4fb":"transparent"}} onClick={()=>m4Set({pilSel:i})}>
       <td style={td}><b>{p.nombre}</b> {p.pais} <span style={{cursor:"pointer",opacity:.5}} onClick={ev=>{ev.stopPropagation();const n=prompt("Nombre:",p.nombre);const em=prompt("Correo:",p.email);m4Post("piloto_edit",{id:p.id,nombre:n||undefined,email:em===null?undefined:em});}}>✏️</span></td>
       <td style={tdn}>{m4F(tot)}</td><td style={{...tdn,color:C.green}}>{m4F(pag)}</td><td style={{...tdn,color:tot-pag>0?C.red:C.green}}>{m4F(tot-pag)}</td><td style={td}>{est}</td></tr>);})}
     </tbody></table>
    {pilSel&&(<div style={{marginTop:14,background:C.dark3,border:`1px solid ${C.border}`,borderRadius:12,padding:18}}>
     <b style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:16,letterSpacing:1}}>CUOTAS DE {String(pilSel.nombre).toUpperCase()}</b> <span style={{fontSize:12,color:C.gray}}>· {pilSel.email||"sin correo"} · recordatorio automático 5 días antes {String((D.config.find(c=>c.clave==="ENVIO_REAL")||{}).valor).toUpperCase()==="SI"?"(envío real ✅)":"(modo prueba → antonio@)"}</span>
     <table style={{width:"100%",borderCollapse:"collapse",marginTop:10}}>
      <thead><tr><th style={th}>Cuota</th><th style={{...th,textAlign:"right"}}>Monto</th><th style={th}>Vence</th><th style={th}>Estado</th><th style={th}></th></tr></thead>
      <tbody>{cuotasDe(pilSel.id).map((c,j)=>(<tr key={j}><td style={td}>{c.numero} de {cuotasDe(pilSel.id).length}</td><td style={tdn}>{m4F(c.monto)}</td>
       <td style={td}>{fFechaM4(c.vence)} <span style={{cursor:"pointer",opacity:.5}} onClick={()=>{const m=prompt("Monto CLP:",c.monto);const v=prompt("Vence (AAAA-MM-DD):",String(c.vence).slice(0,10));m4Post("cuota_edit",{piloto_id:pilSel.id,numero:c.numero,monto:m||undefined,vence:v||undefined});}}>✏️</span></td>
       <td style={td}>{String(c.pagada)==="SI"?pill("rgba(0,168,132,.13)",C.green,"Pagada"):diasM4(c.vence)<0?pill("rgba(232,0,29,.1)",C.red,"Vencida"):pill("#eceef3",C.gray,"Pendiente")}</td>
       <td style={td}>{String(c.pagada)!=="SI"&&(<button style={mini} onClick={()=>m4Post("cuota_pagar",{piloto_id:pilSel.id,numero:c.numero},d=>{const q=d.cuotas.find(v=>String(v.piloto_id)===String(pilSel.id)&&String(v.numero)===String(c.numero));if(q)q.pagada="SI";})}>✔ Marcar pagada</button>)}</td></tr>))}
      </tbody></table>
    </div>)}
   </>)}
  </div>
 </div></>
 );
}

if(!modo)return(
 <><style>{GS}</style>
 <div style={{minHeight:"100vh",background:C.dark,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:24,gap:28}}>
   <div style={{position:"fixed",top:0,left:0,right:0,height:3,background:`linear-gradient(90deg,${C.red},#ff6b6b,${C.red})`}}/>
   <div className="slide-up" style={{textAlign:"center",display:"flex",flexDirection:"column",alignItems:"center",gap:12}}>
     <Logo size="lg"/>
     <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:4,color:C.red,textTransform:"uppercase",fontWeight:700}}>{APP_ENTRADA==="moto4"&&!verTodos?"Mobil Moto4 Latin Cup · Finanzas":("CAV — Campeonato Argentino de Velocidad "+tempDeId(eventoActivo))}</span>
   </div>
   {!mostrarAccesos?(<div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:12}}><Btn color={C.red} onClick={()=>setMostrarAccesos(true)} style={{padding:"15px 60px",fontSize:19,letterSpacing:4}}>ENTRAR</Btn><span style={{fontSize:11,color:C.gray2,letterSpacing:2,textTransform:"uppercase"}}>Elige tu modo de acceso</span></div>):(
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:14,width:"100%",maxWidth:760}}>
     {(()=>{const accesos=[
       {key:"vendedor",ico:"🛞",titulo:"MODO NEUMÁTICOS",desc:"Vender neumáticos en pista",col:C.green,pin:pinVendedor,setPin:setPinVendedor,err:pinErrorVendedor,setErr:setPinErrorVendedor,ok:VENDEDOR_PIN,tab:"venta",ph:"PIN vendedor"},
       {key:"entradas",ico:"🎫",titulo:"MODO ENTRADAS",desc:"Vender entradas al público",col:"#2b8fd0",pin:pinEntradas,setPin:setPinEntradas,err:pinErrorEntradas,setErr:setPinErrorEntradas,ok:ENTRADAS_PIN,tab:"entradas",ph:"PIN entradas"},
       {key:"merch",ico:"🛍",titulo:"MODO MERCH",desc:"Vender merchandising",col:"#8e44ad",pin:pinMerch,setPin:setPinMerch,err:pinErrorMerch,setErr:setPinErrorMerch,ok:MERCH_PIN,tab:"merch",ph:"PIN merch"},
       {key:"inscripcion",ico:"📋",titulo:"MODO INSCRIPCIÓN",desc:"Gestionar pilotos inscritos",col:C.yellow,pin:pinInscripcion,setPin:setPinInscripcion,err:pinErrorInscripcion,setErr:setPinErrorInscripcion,ok:INSCRIPCION_PIN,tab:"inscripciones",ph:"PIN inscripción"},
       {key:"admin",ico:"📈",titulo:"MODO ADMIN",desc:"Maneja y ve todo",col:C.red,pin:pinAdmin,setPin:setPinAdmin,err:pinErrorAdmin,setErr:setPinErrorAdmin,ok:ADMIN_PIN,tab:"venta",ph:"PIN de acceso"},
     ];const entrar=a=>{if(String(a.pin||"").trim().toUpperCase()===a.ok){const rap=a.key==="admin"&&APP_ENTRADA==="admin"&&!verTodos;setAdmInicio(rap?"rapido":null);setModo(a.key);setTab(rap?"admin":a.tab);a.setPin("");a.setErr(false);}else{a.setErr(true);}};
     return accesos.filter(a=>!APP_ENTRADA||verTodos||a.key===APP_ENTRADA).map(a=>(
       <div key={a.key} className="anim-in" style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:14,padding:22,textAlign:"center",borderTop:`3px solid ${a.col}`,display:"flex",flexDirection:"column"}}>
         <div style={{fontSize:30,marginBottom:8}}>{a.ico}</div>
         <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,color:C.text,letterSpacing:1,marginBottom:3}}>{a.titulo}</div>
         <div style={{fontSize:11,color:C.gray,marginBottom:12,minHeight:30}}>{a.desc}</div>
         <Input type="password" autoCapitalize="characters" placeholder={a.ph} value={a.pin} onChange={e=>{a.setPin(e.target.value);a.setErr(false);}} onKeyDown={e=>e.key==="Enter"&&entrar(a)} style={{marginBottom:8,textAlign:"center"}}/>
         {a.err&&<div style={{fontSize:11,color:C.red,marginBottom:8,fontWeight:600}}>PIN incorrecto</div>}
         <Btn full color={a.col} onClick={()=>entrar(a)} style={{marginTop:"auto"}}>INGRESAR</Btn>
       </div>
     ));})()}
     {(!APP_ENTRADA||verTodos)&&(<div className="anim-in" style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:14,padding:22,textAlign:"center",borderTop:`3px solid #E67E22`,display:"flex",flexDirection:"column"}}>
       <div style={{fontSize:30,marginBottom:8}}>🔧</div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,color:C.text,letterSpacing:1,marginBottom:3}}>MODO TÉCNICA</div>
       <div style={{fontSize:11,color:C.gray,marginBottom:12,minHeight:30}}>Revisión técnica del comisario: fichas, fotos y resultado</div>
       <Btn full color={"#E67E22"} onClick={()=>{window.location.href="/tecnica-cav.html";}} style={{marginTop:"auto"}}>INGRESAR</Btn>
       <div style={{fontSize:9.5,color:C.gray2,marginTop:8,letterSpacing:.5}}>El PIN se pide en la página y se verifica en el servidor 🔒</div>
     </div>)}
     {(!APP_ENTRADA||verTodos)&&(()=>{const entrarPres=()=>{if(String(pinPresentacion||"").trim().toUpperCase()===PRESENTACION_PIN){setPinPresentacion("");setPinErrorPresentacion(false);window.open("https://gp3sports.lat/presentaciones.html?k=PRESENTA2026","_blank");}else{setPinErrorPresentacion(true);}};
     return(
     <div className="anim-in" style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:14,padding:22,textAlign:"center",borderTop:`3px solid #6CACE4`,display:"flex",flexDirection:"column"}}>
       <div style={{fontSize:30,marginBottom:8}}>📊</div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,color:C.text,letterSpacing:1,marginBottom:3}}>MODO PRESENTACIÓN</div>
       <div style={{fontSize:11,color:C.gray,marginBottom:12,minHeight:30}}>Dossiers y material comercial para el equipo de ventas</div>
       <Input type="password" autoCapitalize="characters" placeholder="PIN presentación" value={pinPresentacion} onChange={e=>{setPinPresentacion(e.target.value);setPinErrorPresentacion(false);}} onKeyDown={e=>e.key==="Enter"&&entrarPres()} style={{marginBottom:8,textAlign:"center"}}/>
       {pinErrorPresentacion&&<div style={{fontSize:11,color:C.red,marginBottom:8,fontWeight:600}}>PIN incorrecto</div>}
       <Btn full color={"#6CACE4"} onClick={entrarPres} style={{marginTop:"auto"}}>INGRESAR</Btn>
     </div>);})()}
     {(!APP_ENTRADA||verTodos||APP_ENTRADA==="moto4")&&(<div className="anim-in" style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:14,padding:22,textAlign:"center",borderTop:`3px solid #3E86C6`,display:"flex",flexDirection:"column"}}>
       <div style={{fontSize:30,marginBottom:8}}>🏍️</div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,color:C.text,letterSpacing:1,marginBottom:3}}>MODO MOTO4</div>
       <div style={{fontSize:11,color:C.gray,marginBottom:12,minHeight:30}}>Presupuesto, costos, sponsors y cobro de pilotos</div>
       <Input type="password" inputMode="numeric" placeholder="PIN Moto4" value={m4.pin} onChange={e=>m4Set({pin:e.target.value,err:""})} onKeyDown={e=>e.key==="Enter"&&m4Entrar()} style={{marginBottom:8,textAlign:"center"}}/>
       {m4.err&&<div style={{fontSize:11,color:C.red,marginBottom:8,fontWeight:600}}>{m4.err}</div>}
       <Btn full color={"#3E86C6"} onClick={m4Entrar} style={{marginTop:"auto"}}>{m4.cargando?"VERIFICANDO…":"INGRESAR"}</Btn>
       <div style={{fontSize:9.5,color:C.gray2,marginTop:8,letterSpacing:.5}}>PIN verificado en el servidor 🔒</div>
     </div>)}
     {(!APP_ENTRADA||verTodos)&&(<div className="anim-in" style={{background:C.dark3,border:`1px solid ${C.border}`,borderRadius:14,padding:22,textAlign:"center",borderTop:`3px solid #8A1FE0`,display:"flex",flexDirection:"column"}}>
       <div style={{fontSize:30,marginBottom:8}}>🛠️</div>
       <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,color:C.text,letterSpacing:1,marginBottom:3}}>MODO MOTO4 TÉCNICA</div>
       <div style={{fontSize:11,color:C.gray,marginBottom:12,minHeight:30}}>Motos Honda NSF250R: mantención, tandas, bodega y caídas</div>
       <Btn full color={"#8A1FE0"} onClick={()=>{window.location.href="/tecnica";}} style={{marginTop:"auto"}}>INGRESAR</Btn>
       <div style={{fontSize:9.5,color:C.gray2,marginTop:8,letterSpacing:.5}}>La clave se pide en la página y se verifica en el servidor 🔒</div>
     </div>)}
   </div>)}
   {APP_ENTRADA&&!verTodos&&mostrarAccesos&&(<button onClick={()=>setVerTodos(true)} style={{background:"transparent",border:"none",color:C.gray,fontSize:12,textDecoration:"underline",cursor:"pointer",padding:4}}>Ver todos los accesos</button>)}
   <div style={{fontSize:10,color:C.gray2,letterSpacing:2,textTransform:"uppercase"}}>GP3 Sports LATAM · Pirelli Official Partner</div>
   <div style={{fontSize:10,color:C.gray2,letterSpacing:1,opacity:.7}}>{VERSION}</div>
 </div></>
);

return(
 <><style>{GS}</style>
 <div style={{minHeight:"100vh",background:C.dark,display:"flex",flexDirection:"column"}}>
   <div style={{height:3,background:`linear-gradient(90deg,${C.red} 0%,#ff4444 50%,${C.red} 100%)`,flexShrink:0}}/>
   <header style={{background:C.dark2,borderBottom:`1px solid ${C.border}`,padding:"10px 16px",flexShrink:0}}>
     <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,maxWidth:1200,margin:"0 auto"}}>
       <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
         <Logo size="sm"/>
         <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}><Badge color={modo==="admin"?C.red:modo==="entradas"?"#2b8fd0":modo==="merch"?"#8e44ad":modo==="inscripcion"?C.yellow:C.green}>{modo==="admin"?"ADMIN":modo==="entradas"?"ENTRADAS":modo==="merch"?"MERCH":modo==="inscripcion"?"INSCRIPCIÓN":"VENDEDOR"}</Badge><span style={{fontSize:11,color:C.gray2,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>{HOY}</span></div>
       </div>
       <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
         {["USD","ARS"].map(m=>totalesAbiertas[m]?(<div key={m} style={{textAlign:"right"}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:16,fontWeight:900,color:m==="USD"?C.green:C.yellow,letterSpacing:-0.5}}>{fmt(totalesAbiertas[m],m)}</div><div style={{fontSize:9,color:C.gray,letterSpacing:1}}>{m}</div></div>):null)}
         <div style={{textAlign:"center",background:C.dark3,border:`1px solid ${C.border}`,borderRadius:8,padding:"6px 12px"}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:20,fontWeight:900,color:C.text}}>{headerVentas.length}</div><div style={{fontSize:9,color:C.gray,letterSpacing:1,textTransform:"uppercase"}}>{modo==="entradas"?"Entradas":modo==="merch"?"Merch":modo==="inscripcion"?"Inscrip.":"Ventas"}</div></div>
         <button onClick={()=>{setModo(null);setMostrarAccesos(!!APP_ENTRADA);setAdmInicio(null);setVerTodos(false);setPinVendedor("");setPinAdmin("");setPinEntradas("");setPinMerch("");setPinInscripcion("");setPinErrorVendedor(false);setPinErrorAdmin(false);setPinErrorEntradas(false);setPinErrorMerch(false);setPinErrorInscripcion(false);}} style={{background:"transparent",border:`1px solid ${C.border2}`,color:C.gray,padding:"8px 14px",borderRadius:8,cursor:"pointer",fontSize:12,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>SALIR</button>
       </div>
     </div>
   </header>
   <nav style={{background:C.dark2,borderBottom:`1px solid ${C.border}`,padding:"0 16px",flexShrink:0,overflowX:"auto"}}>
     <div style={{display:"flex",gap:2,maxWidth:1200,margin:"0 auto",minWidth:"max-content"}}>
       {tabs.map(([id,lbl])=>(<button key={id} onClick={()=>setTab(id)} style={{padding:"12px 16px",cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:1,border:"none",borderBottom:`3px solid ${tab===id?C.red:"transparent"}`,background:"transparent",color:tab===id?C.text:C.gray,transition:"all .2s",whiteSpace:"nowrap"}}>{lbl}</button>))}
       {isAdmin&&(<button onClick={()=>exportCSV(ventas,stock,[...todosLosProductos,...(merchItems||[]).map(m=>({id:"merch_"+m.id,label:"🛍 "+(m.nombre||"Merch"),tipo:"Merch"}))])} style={{marginLeft:"auto",padding:"12px 16px",cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,letterSpacing:1,border:"none",borderBottom:"3px solid transparent",background:"transparent",color:C.red,whiteSpace:"nowrap"}}>⬇ EXCEL</button>)}
     </div>
   </nav>
   {toast&&<Toast msg={toast.msg} err={toast.err}/>}
   <main style={{flex:1,overflowY:"auto",padding:"16px",maxWidth:1200,margin:"0 auto",width:"100%"}}>

     {tab==="venta"&&(
       <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,360px),1fr))",gap:16}}>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           <Card><CardHeader>Fecha del Campeonato</CardHeader>
             <div style={{padding:"10px 12px 0"}}>
               <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:C.dark4,border:`1px solid ${C.green}55`,borderRadius:8,padding:"8px 12px"}}>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:2,color:C.green,fontWeight:700}}>● EVENTO ACTIVO</span>
                 <span style={{fontWeight:700,fontSize:14}}>{CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—"}</span>
                 <span style={{fontSize:10,color:C.gray,letterSpacing:1}}>{forzadoVale?"(forzado)":"(automático)"}</span>
               </div>
               {isAdmin&&(<div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap",marginTop:8}}><Label>Forzar evento:</Label><select value={forzadoVale?eventoForzado:""} onChange={e=>forzarEvento(e.target.value)} style={{background:C.dark4,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"7px 10px",fontSize:13,outline:"none",fontFamily:"'Barlow',sans-serif"}}><option value="">Automático</option>{circsDeTemp(tempEnCurso).map(c=>(<option key={c.id} value={c.id}>{c.num} {c.nombre}</option>))}</select>{eventoForzado&&<Btn small outline onClick={()=>forzarEvento("")}>🔄 Auto</Btn>}</div>)}
             </div>
             <div style={{padding:12,display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(160px,1fr))",gap:8}}>
               {circuitos.filter(c=>TEMP_DE(c)===tempDeId(eventoActivo)||c.id===form.circ_id).map(c=>(<button key={c.id} onClick={()=>setForm(f=>({...f,circ_id:c.id,fecha:c.inicio}))} style={{padding:"10px 12px",borderRadius:8,cursor:"pointer",textAlign:"left",border:`1px solid ${form.circ_id===c.id?C.red:(c.id===eventoActivo?C.green:C.border)}`,background:form.circ_id===c.id?"rgba(232,0,29,.1)":C.dark4,transition:"all .2s"}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,color:form.circ_id===c.id?C.red:C.gray,fontWeight:700,letterSpacing:1}}>{c.num}</div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:14,fontWeight:700,color:C.text,marginTop:2,lineHeight:1.2}}>{c.nombre}</div><div style={{fontSize:10,color:C.gray,marginTop:4}}>{c.inicio}</div>{c.id===eventoActivo&&<div style={{fontSize:9,color:C.green,fontWeight:700,marginTop:2,letterSpacing:1}}>● ACTIVO</div>}</button>))}
             </div>
           </Card>
           <Card><CardHeader>Piloto</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <div style={{position:"relative"}}>
                 <Input type="text" placeholder="Buscar por nombre o número..." value={pilotoQ} onChange={e=>{setPilotoQ(e.target.value);setShowSug(true);setForm(f=>({...f,piloto:e.target.value,num_piloto:""}));}} onFocus={()=>setShowSug(true)}/>
                 {showSug&&sugerencias.length>0&&(<div style={{position:"absolute",top:"100%",left:0,right:0,background:C.dark3,border:`1px solid ${C.red}`,borderRadius:"0 0 8px 8px",zIndex:100,maxHeight:220,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,.6)"}}>{sugerencias.map((p,i)=>(<div key={i} onMouseDown={()=>selPiloto(p)} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",cursor:"pointer",borderBottom:`1px solid ${C.border}`,fontSize:14}}><span style={{color:C.red,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,minWidth:40}}>#{p.num}</span><span style={{fontWeight:600,flex:1}}>{p.nombre}</span><Badge small>{p.cat}</Badge></div>))}</div>)}
               </div>
               {form.piloto&&(<div style={{display:"flex",alignItems:"center",gap:10,background:C.dark4,border:`1px solid ${C.red}`,borderRadius:8,padding:"10px 14px",flexWrap:"wrap"}}><span style={{color:C.red,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:18}}>#{form.num_piloto||"—"}</span><span style={{fontWeight:700,fontSize:15}}>{form.piloto}</span><Badge>{form.categoria}</Badge><button onClick={()=>{setForm(f=>({...f,piloto:"",num_piloto:""}));setPilotoQ("");}} style={{marginLeft:"auto",background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:20,lineHeight:1}}>×</button></div>)}
               <Field label="Categoría"><Select value={form.categoria} onChange={e=>setForm(f=>({...f,categoria:e.target.value}))}>{todasLasCats.map(c=><option key={c}>{c}</option>)}</Select></Field>
             </div>
           </Card>
           <Card><CardHeader>Moneda</CardHeader>
             <div style={{padding:12,display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
               {[["USD","💵","Dólares",C.green],["ARS","🇦🇷","Pesos ARS",C.yellow]].map(([m,ico,lbl,col])=>(<button key={m} onClick={()=>setForm(f=>({...f,moneda:m,metodo:m==="USD"?"efectivo_usd":"efectivo_ars"}))} style={{padding:"14px 10px",borderRadius:10,cursor:"pointer",textAlign:"center",border:`2px solid ${form.moneda===m?col:C.border}`,background:form.moneda===m?col+"22":C.dark4,transition:"all .2s"}}><div style={{fontSize:24,marginBottom:4}}>{ico}</div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:16,fontWeight:900,color:form.moneda===m?C.text:C.gray}}>{m}</div><div style={{fontSize:10,color:form.moneda===m?col:C.gray2,letterSpacing:1}}>{lbl}</div></button>))}
             </div>
           </Card>
           <Card><CardHeader>Neumáticos — Stock Flotante</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
               {todosLosProductos.map(p=>{const precio=getPrecio(p,form.moneda,precios);const enCarrito=carrito.find(i=>i.prod_id===p.id)?.cantidad??0;const flotante=stock[p.id]?.flotante??0;const sinStock=flotante<=0;return(<div key={p.id} style={{background:C.dark4,border:`1px solid ${enCarrito>0?C.green:sinStock?"rgba(200,0,0,.3)":C.border}`,borderRadius:10,padding:"12px 14px",opacity:sinStock?.55:1}}>
                 <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8,flexWrap:"wrap",gap:8}}><div style={{display:"flex",alignItems:"center",gap:8}}><Badge color={p.tipo==="Trasero"?C.red:C.gray}>{p.tipo}</Badge><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.text,fontSize:15}}>{p.label}</span>{enCarrito>0&&<span style={{fontSize:11,color:C.green,fontWeight:700}}>✓{enCarrito}</span>}</div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:precio>0?C.green:C.gray2,fontSize:16}}>{precio>0?fmt(precio,form.moneda):"—"}</span></div>
                 <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
                   <span style={{fontSize:11,color:sinStock?C.red:C.gray}}>Flotante: <b style={{color:sinStock?C.red:C.green,fontFamily:"'Barlow Condensed',sans-serif"}}>{flotante}</b></span>
                   <div style={{display:"flex",alignItems:"center",gap:6}}>
                     <button onClick={()=>setCantSel(c=>({...c,[p.id]:Math.max(0,(c[p.id]??0)-1)}))} disabled={sinStock} style={{width:34,height:34,borderRadius:8,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:sinStock?"not-allowed":"pointer",fontSize:18,fontWeight:700}}>−</button>
                     <input value={cantSel[p.id]??0} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");setCantSel(c=>({...c,[p.id]:x===""?0:Math.min(flotante,parseInt(x,10))}));}} style={{width:48,textAlign:"center",background:C.dark3,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"7px 4px",fontSize:15,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,outline:"none"}}/>
                     <button onClick={()=>setCantSel(c=>({...c,[p.id]:Math.min(flotante,(c[p.id]??0)+1)}))} disabled={sinStock} style={{width:34,height:34,borderRadius:8,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:sinStock?"not-allowed":"pointer",fontSize:18,fontWeight:700}}>+</button>
                     <Btn small color={C.green} disabled={sinStock||(cantSel[p.id]??0)<=0} onClick={()=>agregarProducto(p.id)}>Agregar</Btn>
                   </div>
                 </div>
               </div>);})}
             </div>
           </Card>
         </div>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           <Card style={{border:`1px solid ${pagos.some(p=>p.metodo==="pendiente")?C.orange:pagosOk?C.green:C.border}`}}><CardHeader>Pago{pagos.length>1?"s":""} {pagos.length>1?"— dividido":""}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Un pago cubre el total. Si el cliente paga de varias formas (efectivo + transferencia, o USD + ARS), agrega más líneas: cada una con su método, moneda y monto. Deben cubrir el total. Si todavía no te paga, elige "⏳ Pendiente de pago": la venta se entrega igual y el cobro queda para después.</div>
               {pagos.map((p,i)=>(<div key={i} style={{display:"grid",gridTemplateColumns:"1fr 64px 100px 26px",gap:6,alignItems:"center"}}>
                 <Select value={p.metodo} onChange={e=>elegirMetodoNeu(i,e.target.value)} style={{padding:"9px 10px",fontSize:13}}>
                   <option value="efectivo_usd">💵 Efectivo USD</option>
                   <option value="efectivo_ars">🇦🇷 Efectivo ARS</option>
                   <option value="transferencia">🏦 Transferencia</option>
                   <option value="debito">💳 Débito/Crédito</option>
                   <option value="post">🧾 Post de pago</option>
                   <option value="otro">💰 Otro</option>
                   <option value="pendiente">⏳ Pendiente de pago</option>
                 </Select>
                 <button onClick={()=>(()=>{const nm=p.moneda==="USD"?"ARS":"USD";const otras=pagos.reduce((s,q,j)=>j===i?s:s+convAmoneda(Number(q.monto)||0,q.moneda,ventaMoneda),0);const faltaT=Math.max(0,Math.round((ventaTotal-otras)*100)/100);setPago(i,{moneda:nm,monto:Math.round(convAmoneda(faltaT,ventaMoneda,nm)*100)/100});})()} style={{padding:"9px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px solid ${p.moneda==="USD"?C.green:C.yellow}`,background:(p.moneda==="USD"?C.green:C.yellow)+"22",color:p.moneda==="USD"?C.green:C.yellow}}>{p.moneda==="USD"?"USD":"ARS"}</button>
                 <NumInput value={p.monto} color={p.moneda==="USD"?C.green:C.yellow} onChange={v=>{setPagoSplit(true);setPago(i,{monto:v});}}/>
                 {pagos.length>1?<button onClick={()=>delPago(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button>:<span/>}
               </div>))}
               <Btn small outline onClick={addPago}>+ Agregar forma de pago</Btn>
               <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 10px",borderRadius:8,background:pagosOk?"rgba(0,168,132,.1)":pagosFalta>0?C.dark4:"rgba(239,108,0,.1)",border:`1px solid ${pagosOk?C.green:pagosFalta>0?C.border:C.orange}`}}>
                 <span style={{fontSize:12,color:C.gray}}>Total venta: <b style={{color:C.text,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmt(carritoTotal,form.moneda)}</b></span>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:14,color:pagosOk?C.green:pagosFalta>0?C.orange:C.red}}>{pagosOk?"✓ Cubierto":pagosFalta>0?("Falta "+fmt(Math.abs(pagosFalta),form.moneda)):("Sobra "+fmt(Math.abs(pagosFalta),form.moneda))}</span>
               </div>
               {pagos.some(p=>p.metodo==="pendiente")&&<div style={{fontSize:11,color:C.orange,background:"rgba(239,108,0,.1)",border:`1px solid ${C.orange}55`,borderRadius:8,padding:"8px 10px",lineHeight:1.4}}>⏳ Esta venta va a quedar como <b>pendiente de pago</b>: se entrega igual (el stock baja), pero el cobro queda anotado hasta que la marques como pagada en "Pagos Pendientes".</div>}
               {pagos.some(p=>p.moneda!==form.moneda)&&<div style={{fontSize:10,color:C.gray}}>Conversión a {form.moneda} con TC {tcApp.toLocaleString("es-AR")} (configurable en Administración).</div>}
             </div>
           </Card>
           <Card><CardHeader>Datos del Cliente</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <Field label="Email (obligatorio)"><Input type="email" placeholder="cliente@email.com" value={form.email_cliente} onChange={e=>setForm(f=>({...f,email_cliente:e.target.value}))}/></Field>
               <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                 {[["CF","Consumidor Final"],["FAC","Factura A/Empresa"]].map(([t,lbl])=>(<button key={t} onClick={()=>setForm(f=>({...f,tipo_factura:t}))} style={{padding:"11px 8px",borderRadius:8,cursor:"pointer",border:`2px solid ${form.tipo_factura===t?C.red:C.border}`,background:form.tipo_factura===t?"rgba(232,0,29,.1)":C.dark4,color:form.tipo_factura===t?C.text:C.gray,fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,letterSpacing:1}}>{lbl}</button>))}
               </div>
               {form.tipo_factura==="FAC"&&(<><Field label="CUIT"><Input placeholder="30-12345678-9" value={form.cuit} onChange={e=>setForm(f=>({...f,cuit:e.target.value}))}/></Field><Field label="Razón Social / Empresa"><Input placeholder="Nombre de la empresa" value={form.empresa} onChange={e=>setForm(f=>({...f,empresa:e.target.value}))}/></Field></>)}
             </div>
           </Card>
           <Card style={{border:`1px solid ${carrito.length>0?C.green:C.border}`}}><CardHeader>Carrito</CardHeader>
             <div style={{padding:12}}>
               {carrito.length===0?(<div style={{textAlign:"center",color:C.gray,padding:"20px 0",fontSize:13}}>Sin neumáticos. Agrega arriba.</div>):(<div style={{display:"flex",flexDirection:"column",gap:8}}>
                 {carritoConPrecios.map((item,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"8px 10px",background:C.dark4,borderRadius:8}}>
                   <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13}}>{item.prod?.label}</div><div style={{fontSize:11,color:C.gray}}>{fmt(item.precio_unit,form.moneda)} × {item.cantidad}</div></div>
                   <div style={{display:"flex",alignItems:"center",gap:8}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green}}>{fmt(item.total,form.moneda)}</span><button onClick={()=>setCarrito(prev=>prev.filter((_,x)=>x!==i))} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button></div>
                 </div>))}
                 <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:10,marginTop:4,borderTop:`2px solid ${C.green}`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1,fontSize:15}}>TOTAL ({carritoUnits} u.)</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:24}}>{fmt(carritoTotal,form.moneda)}</span></div>
               </div>)}
               <Btn full color={pagos.some(p=>p.metodo==="pendiente")?C.orange:C.green} onClick={registrar} disabled={carrito.length===0} style={{marginTop:12}}>{pagos.some(p=>p.metodo==="pendiente")?"⏳ Confirmar Venta (queda pendiente)":"✓ Confirmar Venta"}</Btn>
             </div>
           </Card>
         </div>
       </div>
     )}

     {tab==="entradas"&&(
       <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,360px),1fr))",gap:16}}>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           <Card>
             <div style={{padding:"10px 12px 0"}}>
               <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:C.dark4,border:`1px solid ${C.green}55`,borderRadius:8,padding:"8px 12px"}}>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:2,color:C.green,fontWeight:700}}>● EVENTO ACTIVO</span>
                 <span style={{fontWeight:700,fontSize:14}}>{CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—"}</span>
               </div>
             </div>
             <CardHeader>Tipo de Entrada</CardHeader>
             <div style={{padding:12,display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(150px,1fr))",gap:8}}>
               {tiposEntrada.map(t=>{const free=t.free||(t.precio||0)===0;const sel=entrTipo===t.id;return(<button key={t.id} onClick={()=>{setEntrTipo(t.id);setEntrCatPulsera("");setPagoSplit(false);}} style={{padding:"10px 12px",borderRadius:8,cursor:"pointer",textAlign:"left",border:`2px solid ${sel?C.red:C.border}`,background:sel?"rgba(232,0,29,.1)":C.dark4,transition:"all .2s"}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,color:C.text,lineHeight:1.2}}>{t.nombre}</div><div style={{fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:free?C.gray2:C.green,marginTop:3}}>{free?"Sin cobro":fmt(t.precio||0,t.moneda||"ARS")}</div></button>);})}
             </div>
           </Card>
           {entrTipoObj&&(()=>{const nom=entrTipoObj.nombre.toLowerCase();const necesitaCat=nom.includes("tercera")||nom.includes("menor")||nom.includes("invitado")||nom.includes("anterior");if(!necesitaCat)return null;return(
           <Card><CardHeader>Categoría de Pulsera</CardHeader>
             <div style={{padding:12,display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
               {[["general","🟢 General",C.green],["parque_cerrado","🔵 Parque Cerrado","#4a90d9"]].map(([v,lbl,col])=>(<button key={v} onClick={()=>setEntrCatPulsera(v)} style={{padding:"12px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:14,border:`2px solid ${entrCatPulsera===v?col:C.border}`,background:entrCatPulsera===v?col+"22":C.dark4,color:entrCatPulsera===v?C.text:C.gray}}>{lbl}</button>))}
             </div>
           </Card>);})()}
           {!(entrTipoObj&&entrTipoObj.vip)&&(<Card><CardHeader>Cantidad</CardHeader>
             <div style={{padding:12,display:"flex",alignItems:"center",justifyContent:"center",gap:12}}>
               <button onClick={()=>setEntrCant(c=>Math.max(1,(c||1)-1))} style={{width:44,height:44,borderRadius:10,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:"pointer",fontSize:22,fontWeight:700}}>−</button>
               <input value={entrCant} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");setEntrCant(x===""?0:Math.min(50,parseInt(x,10)));}} style={{width:80,textAlign:"center",background:C.dark3,border:`1px solid ${C.border2}`,color:C.text,borderRadius:10,padding:"10px",fontSize:22,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,outline:"none"}}/>
               <button onClick={()=>setEntrCant(c=>Math.min(50,(c||0)+1))} style={{width:44,height:44,borderRadius:10,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:"pointer",fontSize:22,fontWeight:700}}>+</button>
             </div>
           </Card>)}
           {entrTipoObj&&!entrEsGratis&&(
           <div style={{fontSize:12,color:C.gray,background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"10px 12px"}}>Moneda de cobro: <b style={{color:entrMoneda==="USD"?C.green:C.yellow,fontFamily:"'Barlow Condensed',sans-serif"}}>{entrMoneda==="USD"?"USD (dólares)":"ARS (pesos)"}</b> — definida en el precio de este tipo. Puedes cobrar en otra moneda dividiendo el pago (convierte al TC).</div>)}
         </div>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           {entrTipoObj&&entrTipoObj.vip?(
             <><div style={{background:C.dark4,border:`1px solid ${C.yellow}55`,borderRadius:8,padding:"10px 12px",fontSize:12,color:C.gray,lineHeight:1.4}}>⭐ <b style={{color:C.yellow}}>{entrTipoObj.nombre}</b> — ingreso solo por QR. El invitado recibe su QR por mail; escanéalo aquí y queda registrado el ingreso. Cada QR entra una sola vez.</div>
             <QRScanner color={C.yellow} onScan={code=>registrarVIPEntrada(entrTipoObj,code)}/></>
           ):(<>
           {!entrEsGratis&&(
           <Card style={{border:`1px solid ${pagosOk?C.green:C.border}`}}><CardHeader>Pago{pagos.length>1?"s — dividido":""}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Un pago cubre el total. Si pagan de varias formas, agrega líneas: cada una con método, moneda y monto.</div>
               {pagos.map((p,i)=>(<div key={i} style={{display:"grid",gridTemplateColumns:"1fr 64px 100px 26px",gap:6,alignItems:"center"}}>
                 <Select value={p.metodo} onChange={e=>{const m=e.target.value;setPagos(prev=>prev.map((q,j)=>j===i?lineaConMetodo(prev,i,m,ventaTotal,ventaMoneda,convAmoneda):q));}} style={{padding:"9px 10px",fontSize:13}}>
                   <option value="efectivo_ars">🇦🇷 Efectivo ARS</option>
                   <option value="efectivo_usd">💵 Efectivo USD</option>
                   <option value="transferencia">🏦 Transferencia</option>
                   <option value="debito">💳 Débito/Crédito</option>
                   <option value="post">🧾 Post de pago</option>
                   <option value="otro">💰 Otro</option>
                 </Select>
                 <button onClick={()=>(()=>{const nm=p.moneda==="USD"?"ARS":"USD";const otras=pagos.reduce((s,q,j)=>j===i?s:s+convAmoneda(Number(q.monto)||0,q.moneda,ventaMoneda),0);const faltaT=Math.max(0,Math.round((ventaTotal-otras)*100)/100);setPago(i,{moneda:nm,monto:Math.round(convAmoneda(faltaT,ventaMoneda,nm)*100)/100});})()} style={{padding:"9px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px solid ${p.moneda==="USD"?C.green:C.yellow}`,background:(p.moneda==="USD"?C.green:C.yellow)+"22",color:p.moneda==="USD"?C.green:C.yellow}}>{p.moneda==="USD"?"USD":"ARS"}</button>
                 <NumInput value={p.monto} color={p.moneda==="USD"?C.green:C.yellow} onChange={v=>{setPagoSplit(true);setPago(i,{monto:v});}}/>
                 {pagos.length>1?<button onClick={()=>delPago(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button>:<span/>}
               </div>))}
               <Btn small outline onClick={addPago}>+ Agregar forma de pago</Btn>
               <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 10px",borderRadius:8,background:pagosOk?"rgba(0,168,132,.1)":pagosFalta>0?C.dark4:"rgba(239,108,0,.1)",border:`1px solid ${pagosOk?C.green:pagosFalta>0?C.border:C.orange}`}}>
                 <span style={{fontSize:12,color:C.gray}}>Total: <b style={{color:C.text,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmt(entrTotal,entrMoneda)}</b></span>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:14,color:pagosOk?C.green:pagosFalta>0?C.orange:C.red}}>{pagosOk?"✓ Cubierto":pagosFalta>0?("Falta "+fmt(Math.abs(pagosFalta),entrMoneda)):("Sobra "+fmt(Math.abs(pagosFalta),entrMoneda))}</span>
               </div>
               {pagos.some(p=>p.moneda!==entrMoneda)&&<div style={{fontSize:10,color:C.gray}}>Conversión a {entrMoneda} con TC {tcApp.toLocaleString("es-AR")}.</div>}
               {pagos.some(p=>p.metodo==="transferencia"&&(p.monto||0)>0)&&(
                 <div style={{borderTop:`1px solid ${C.border}`,paddingTop:10}}>
                   <Label>Foto del comprobante (obligatoria para transferencia)</Label>
                   {entrFoto?(<div style={{display:"flex",alignItems:"center",gap:8,background:C.dark4,border:`1px solid ${C.green}`,borderRadius:8,padding:"8px 12px"}}><span style={{fontSize:18}}>📎</span><span style={{flex:1,fontSize:12,fontWeight:700,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{entrFoto.name}</span><button onClick={()=>setEntrFoto(null)} style={{background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:16}}>✕</button></div>):(<label style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,cursor:"pointer",padding:"12px",borderRadius:8,border:`2px dashed ${C.orange}`,background:C.orange+"11",color:C.orange,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:13,letterSpacing:1}}>📎 Adjuntar comprobante<input type="file" accept="image/*" style={{display:"none"}} onChange={cargarFotoEntrada}/></label>)}
                 </div>
               )}
             </div>
           </Card>)}
           <Card><CardHeader>Datos del Cliente (opcional)</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <Field label="Nombre"><Input placeholder="Nombre del cliente" value={entrCliente.nombre} onChange={e=>setEntrCliente(c=>({...c,nombre:e.target.value}))}/></Field>
               <Field label="Email"><Input type="email" placeholder="cliente@email.com" value={entrCliente.email} onChange={e=>setEntrCliente(c=>({...c,email:e.target.value}))}/></Field>
             </div>
           </Card>
           <Card style={{border:`1px solid ${entrTipoObj?C.green:C.border}`}}><CardHeader>Resumen</CardHeader>
             <div style={{padding:12}}>
               {!entrTipoObj?(<div style={{textAlign:"center",color:C.gray,padding:"20px 0",fontSize:13}}>Elige un tipo de entrada arriba.</div>):(
                 <div style={{display:"flex",flexDirection:"column",gap:6}}>
                   <div style={{display:"flex",justifyContent:"space-between",fontSize:13}}><span style={{color:C.gray}}>{entrTipoObj.nombre} × {entrCant}</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.text}}>{entrEsGratis?"Sin cobro":fmt(entrPrecioU,entrMoneda)}</span></div>
                   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:10,marginTop:4,borderTop:`2px solid ${C.green}`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1,fontSize:15}}>TOTAL</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:entrEsGratis?C.gray2:C.green,fontSize:24}}>{entrEsGratis?"Gratis":fmt(entrTotal,entrMoneda)}</span></div>
                 </div>
               )}
               {editEntradaId&&<div style={{display:"flex",alignItems:"center",gap:8,background:C.orange+"15",border:`1px solid ${C.orange}`,borderRadius:8,padding:"8px 11px",marginTop:12,flexWrap:"wrap"}}><span style={{fontSize:12,color:C.orange,fontWeight:700,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>✏️ EDITANDO</span><div style={{marginLeft:"auto",display:"flex",gap:6}}><button onClick={()=>setEntrEstadoEd("confirmada")} style={{padding:"5px 9px",borderRadius:6,cursor:"pointer",fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${entrEstadoEd==="confirmada"?C.green:C.border2}`,background:entrEstadoEd==="confirmada"?"rgba(0,168,132,.15)":"transparent",color:entrEstadoEd==="confirmada"?C.green:C.gray}}>Confirmada</button><button onClick={()=>setEntrEstadoEd("pendiente")} style={{padding:"5px 9px",borderRadius:6,cursor:"pointer",fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,border:`1px solid ${entrEstadoEd==="pendiente"?C.orange:C.border2}`,background:entrEstadoEd==="pendiente"?"rgba(239,108,0,.15)":"transparent",color:entrEstadoEd==="pendiente"?C.orange:C.gray}}>Pendiente</button></div></div>}
               <Btn full color={C.green} onClick={registrarEntrada} disabled={!entrTipoObj} style={{marginTop:12}}>{editEntradaId?"💾 Guardar cambios":"🎫 Registrar Entrada"}</Btn>
               {editEntradaId&&<Btn full outline onClick={cancelarEditEntrada} style={{marginTop:8}}>Cancelar edición</Btn>}
             </div>
           </Card>
           </>)}
         </div>
         {(()=>{
           const evN=CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—";
           const arr=ventas.filter(v=>v.circ_id===eventoActivo&&v.tipo_venta==="entrada");
           const toA=(m,mon)=>mon==="USD"?(m||0)*tcApp:(m||0);
           const totUni=arr.reduce((s,v)=>s+(v.total_unidades||0),0);
           const totARS=arr.reduce((s,v)=>s+toA(v.total_monto,v.moneda),0);
           const porTipo={};
           arr.forEach(v=>{(v.items||[]).forEach(it=>{const pid=it.prod_id||"";const t=tiposEntrada.find(x=>("entrada_"+x.id)===pid);const nom=t?t.nombre:pid.replace("entrada_","");porTipo[nom]=(porTipo[nom]||0)+(it.cantidad||0);});});
           const tipos=Object.entries(porTipo).sort((a,b)=>b[1]-a[1]);
           // Zona de cada venta: la pulsera elegida si existe; si no, la zona del tipo de
           // entrada (General / Parque Cerrado); último recurso, el nombre de la categoría.
           const zonaDe=v=>{if(v.categoria_pulsera)return v.categoria_pulsera;const pid=(v.items&&v.items[0]&&v.items[0].prod_id)||"";const t=tiposEntrada.find(x=>("entrada_"+x.id)===pid);if(t&&t.cat)return t.cat;return ((v.categoria||"").toLowerCase().includes("parque"))?"parque_cerrado":"general";};
           const zPC=arr.filter(v=>zonaDe(v)==="parque_cerrado"),zGral=arr.filter(v=>zonaDe(v)!=="parque_cerrado");
           const uniGral=zGral.reduce((s,v)=>s+(v.total_unidades||0),0),uniPC=zPC.reduce((s,v)=>s+(v.total_unidades||0),0);
           const arsGral=zGral.reduce((s,v)=>s+toA(v.total_monto,v.moneda),0),arsPC=zPC.reduce((s,v)=>s+toA(v.total_monto,v.moneda),0);
           const ult=[...arr].sort((a,b)=>b.id-a.id).slice(0,15);
           const FF="'Barlow Condensed',sans-serif";
           return(<Card style={{gridColumn:"1 / -1",border:`1px solid ${C.green}55`}}>
             <CardHeader>🎫 Entradas vendidas — {evN}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:12}}>
               <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                 <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px",textAlign:"center"}}><div style={{fontFamily:FF,fontWeight:900,fontSize:30,color:C.text,lineHeight:1}}>{totUni}</div><div style={{fontSize:11,color:C.gray,letterSpacing:1,marginTop:4}}>ENTRADAS</div></div>
                 <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px",textAlign:"center"}}><div style={{fontFamily:FF,fontWeight:900,fontSize:26,color:C.green,lineHeight:1}}>{fmt(totARS,"ARS")}</div><div style={{fontSize:11,color:C.gray,letterSpacing:1,marginTop:4}}>RECAUDADO (ARS)</div></div>
               </div>
               <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                 <div style={{background:C.dark4,border:`1px solid ${C.green}66`,borderRadius:10,padding:"10px 12px",textAlign:"center"}}><div style={{fontSize:11,color:C.green,letterSpacing:1,fontWeight:700}}>🟢 GENERAL</div><div style={{fontFamily:FF,fontWeight:900,fontSize:22,color:C.text,lineHeight:1.1,marginTop:3}}>{uniGral}</div><div style={{fontSize:11,color:C.gray,marginTop:2}}>entradas · <b style={{color:C.green,fontFamily:FF}}>{fmt(arsGral,"ARS")}</b></div></div>
                 <div style={{background:C.dark4,border:`1px solid #4a90d966`,borderRadius:10,padding:"10px 12px",textAlign:"center"}}><div style={{fontSize:11,color:"#4a90d9",letterSpacing:1,fontWeight:700}}>🔵 PARQUE CERRADO</div><div style={{fontFamily:FF,fontWeight:900,fontSize:22,color:C.text,lineHeight:1.1,marginTop:3}}>{uniPC}</div><div style={{fontSize:11,color:C.gray,marginTop:2}}>entradas · <b style={{color:"#4a90d9",fontFamily:FF}}>{fmt(arsPC,"ARS")}</b></div></div>
               </div>
              {arr.length>0&&<DesglosePagos ventas={arr} tc={tcApp} titulo="💰 Entradas — cómo ingresó la plata"/>}
              {tipos.length>0&&(<div style={{display:"flex",flexWrap:"wrap",gap:6}}>{tipos.map(([n,c])=>(<span key={n} style={{fontFamily:FF,fontSize:12,fontWeight:700,background:C.dark4,border:`1px solid ${C.border}`,borderRadius:999,padding:"5px 11px",color:C.text}}>{n}: <b style={{color:C.green}}>{c}</b></span>))}</div>)}
               <div>
                 <div style={{fontSize:11,color:C.gray,letterSpacing:1,marginBottom:4,fontWeight:700}}>ÚLTIMAS VENTAS</div>
                 {ult.length===0?(<div style={{textAlign:"center",color:C.gray,padding:"16px 0",fontSize:13}}>Todavía no se vendió ninguna entrada en este evento. Cuando cobres una, aparece aquí al instante.</div>):ult.map(v=>{
                   const pid=(v.items&&v.items[0]&&v.items[0].prod_id)||"";const t=tiposEntrada.find(x=>("entrada_"+x.id)===pid);const nom=t?t.nombre:(v.categoria||"Entrada");
                   const hora=new Date(v.id).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"});
                   const met=v.metodo==="vip_qr"?"VIP · QR":(getPagos(v).map(p=>metLabel(p.metodo)).join(" + ")||metLabel(v.metodo));
                   const gratis=(v.total_monto||0)===0;
                   return(<div key={v.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,padding:"8px 0",borderBottom:`1px solid ${C.border}`}}>
                     <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13,color:C.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>🎫 {nom}{(v.total_unidades||1)>1?" ×"+v.total_unidades:""}{v.estado_entrada==="pendiente"?<span style={{marginLeft:6,fontSize:10,color:C.orange,fontWeight:700}}>● pend.</span>:null}</div><div style={{fontSize:11,color:C.gray}}>{met} · {hora}</div></div>
                     <div style={{display:"flex",alignItems:"center",gap:6,whiteSpace:"nowrap"}}>
                       <span style={{fontFamily:FF,fontWeight:900,fontSize:14,color:gratis?C.gray2:C.green}}>{gratis?"Sin cobro":fmt(v.total_monto,v.moneda)}</span>
                       <button onClick={()=>abrirEditarEntrada(v)} title="Editar" style={{background:"transparent",border:`1px solid ${C.orange}`,color:C.orange,borderRadius:6,padding:"3px 7px",cursor:"pointer",fontSize:11,fontFamily:FF,fontWeight:700}}>✏️</button>
                       <button onClick={()=>{const pin=prompt("PIN admin para borrar:");if(pin!==ADMIN_PIN){if(pin!=null)boom("PIN incorrecto",true);return;}if(!window.confirm("¿Borrar esta entrada?"))return;setVentas(ventas.filter(x=>x.id!==v.id));marcarBorradoLocal(v.id);syncSheets("venta_delete",{id:v.id});setTimeout(cargarDesdeSheet,1500);boom("Entrada borrada");}} title="Borrar" style={{background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,padding:"3px 7px",cursor:"pointer",fontSize:11,fontFamily:FF,fontWeight:700}}>🗑</button>
                     </div>
                   </div>);
                 })}
               </div>
               <div style={{fontSize:10,color:C.gray,textAlign:"center",lineHeight:1.4}}>Se sincroniza solo con la planilla cada pocos segundos. Lo mismo se ve en 📈 Administración y en la pantalla en vivo.</div>
             </div>
           </Card>);
         })()}
       </div>
     )}

     {tab==="merch"&&(
       <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,360px),1fr))",gap:16}}>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           <Card>
             <div style={{padding:"10px 12px 0"}}>
               <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:C.dark4,border:`1px solid #8e44ad55`,borderRadius:8,padding:"8px 12px"}}>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,letterSpacing:2,color:"#8e44ad",fontWeight:700}}>● EVENTO ACTIVO</span>
                 <span style={{fontWeight:700,fontSize:14}}>{CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—"}</span>
               </div>
             </div>
             <CardHeader>Artículo</CardHeader>
             <div style={{padding:12,display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(150px,1fr))",gap:8}}>
               {(merchItems||[]).filter(m=>m.activo!==false).length===0?(<div style={{gridColumn:"1 / -1",textAlign:"center",color:C.gray,padding:"14px 0",fontSize:13}}>No hay artículos cargados. El admin los agrega en ⚙️ Gestión → 🛍 Artículos de Merch.</div>):(merchItems||[]).filter(m=>m.activo!==false).map(m=>{const enCarr=(merchCarrito||[]).find(x=>x.id===m.id);const sel=!!enCarr;return(<button key={m.id} onClick={()=>merchAgregar(m)} style={{padding:"10px 12px",borderRadius:8,cursor:"pointer",textAlign:"left",border:`2px solid ${sel?"#8e44ad":C.border}`,background:sel?"rgba(142,68,173,.1)":C.dark4,transition:"all .2s",position:"relative"}}>{sel&&<span style={{position:"absolute",top:6,right:8,background:"#8e44ad",color:"#fff",borderRadius:10,fontSize:11,fontWeight:900,fontFamily:"'Barlow Condensed',sans-serif",padding:"1px 7px"}}>×{enCarr.cantidad}</span>}<div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,color:C.text,lineHeight:1.2}}>{m.nombre}</div><div style={{fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.green,marginTop:3}}>{fmt(m.precio||0,m.moneda||"ARS")}</div></button>);})}
             </div>
           </Card>
           <Card><CardHeader>🛒 Carrito{merchCantTotal>0?(" — "+merchCantTotal+" unidad(es)"):""}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
               {!merchCartDet.length?(<div style={{textAlign:"center",color:C.gray,padding:"10px 0",fontSize:13}}>Toca un artículo arriba para agregarlo al carrito. Tócalo de nuevo para sumar otra unidad.</div>):merchCartDet.map(d=>(
                 <div key={d.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"8px 10px"}}>
                   <div style={{flex:1,minWidth:110}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:13,fontWeight:700,color:C.text,lineHeight:1.2}}>{d.item.nombre}</div><div style={{fontSize:11,color:C.gray}}>{fmt(d.item.precio||0,d.item.moneda||"ARS")} c/u</div></div>
                   <button onClick={()=>merchSetCant(d.id,Math.max(1,(d.cantidad||1)-1))} style={{width:34,height:34,borderRadius:8,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:"pointer",fontSize:18,fontWeight:700}}>−</button>
                   <input value={d.cantidad} onChange={e=>{const x=e.target.value.replace(/[^\d]/g,"");merchSetCant(d.id,x===""?0:Math.min(99,parseInt(x,10)));}} style={{width:50,textAlign:"center",background:C.dark3,border:`1px solid ${C.border2}`,color:C.text,borderRadius:8,padding:"7px",fontSize:16,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,outline:"none"}}/>
                   <button onClick={()=>merchSetCant(d.id,Math.min(99,(d.cantidad||0)+1))} style={{width:34,height:34,borderRadius:8,border:`1px solid ${C.border2}`,background:C.dark3,color:C.text,cursor:"pointer",fontSize:18,fontWeight:700}}>+</button>
                   <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:15,minWidth:78,textAlign:"right"}}>{fmt(d.subtotal,d.item.moneda||"ARS")}</span>
                   <button onClick={()=>merchQuitar(d.id)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button>
                 </div>
               ))}
             </div>
           </Card>
         </div>
         <div style={{display:"flex",flexDirection:"column",gap:12}}>
           {merchSelObj&&(
           <Card style={{border:`1px solid ${pagosOk?C.green:C.border}`}}><CardHeader>Pago{pagos.length>1?"s — dividido":""}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:10}}>
               <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Un pago cubre el total. Si pagan de varias formas, agrega líneas: cada una con método, moneda y monto.</div>
               {pagos.map((p,i)=>(<div key={i} style={{display:"grid",gridTemplateColumns:"1fr 64px 100px 26px",gap:6,alignItems:"center"}}>
                 <Select value={p.metodo} onChange={e=>{const m=e.target.value;setPagos(prev=>prev.map((q,j)=>j===i?lineaConMetodo(prev,i,m,ventaTotal,ventaMoneda,convAmoneda):q));}} style={{padding:"9px 10px",fontSize:13}}>
                   <option value="efectivo_ars">🇦🇷 Efectivo ARS</option>
                   <option value="efectivo_usd">💵 Efectivo USD</option>
                   <option value="transferencia">🏦 Transferencia</option>
                   <option value="debito">💳 Débito/Crédito</option>
                   <option value="post">🧾 Post de pago</option>
                   <option value="otro">💰 Otro</option>
                 </Select>
                 <button onClick={()=>(()=>{const nm=p.moneda==="USD"?"ARS":"USD";const otras=pagos.reduce((s,q,j)=>j===i?s:s+convAmoneda(Number(q.monto)||0,q.moneda,ventaMoneda),0);const faltaT=Math.max(0,Math.round((ventaTotal-otras)*100)/100);setPago(i,{moneda:nm,monto:Math.round(convAmoneda(faltaT,ventaMoneda,nm)*100)/100});})()} style={{padding:"9px 4px",borderRadius:8,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:12,fontWeight:700,border:`1px solid ${p.moneda==="USD"?C.green:C.yellow}`,background:(p.moneda==="USD"?C.green:C.yellow)+"22",color:p.moneda==="USD"?C.green:C.yellow}}>{p.moneda==="USD"?"USD":"ARS"}</button>
                 <NumInput value={p.monto} color={p.moneda==="USD"?C.green:C.yellow} onChange={v=>{setPagoSplit(true);setPago(i,{monto:v});}}/>
                 {pagos.length>1?<button onClick={()=>delPago(i)} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:18}}>×</button>:<span/>}
               </div>))}
               <Btn small outline onClick={addPago}>+ Agregar forma de pago</Btn>
               <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 10px",borderRadius:8,background:pagosOk?"rgba(0,168,132,.1)":pagosFalta>0?C.dark4:"rgba(239,108,0,.1)",border:`1px solid ${pagosOk?C.green:pagosFalta>0?C.border:C.orange}`}}>
                 <span style={{fontSize:12,color:C.gray}}>Total: <b style={{color:C.text,fontFamily:"'Barlow Condensed',sans-serif"}}>{fmt(merchTotal,merchMoneda)}</b></span>
                 <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:14,color:pagosOk?C.green:pagosFalta>0?C.orange:C.red}}>{pagosOk?"✓ Cubierto":pagosFalta>0?("Falta "+fmt(Math.abs(pagosFalta),merchMoneda)):("Sobra "+fmt(Math.abs(pagosFalta),merchMoneda))}</span>
               </div>
               {pagos.some(p=>p.moneda!==merchMoneda)&&<div style={{fontSize:10,color:C.gray}}>Conversión a {merchMoneda} con TC {tcApp.toLocaleString("es-AR")}.</div>}
               {pagos.some(p=>p.metodo==="transferencia"&&(p.monto||0)>0)&&(
                 <div style={{borderTop:`1px solid ${C.border}`,paddingTop:10}}>
                   <Label>Foto del comprobante (obligatoria para transferencia)</Label>
                   {entrFoto?(<div style={{display:"flex",alignItems:"center",gap:8,background:C.dark4,border:`1px solid ${C.green}`,borderRadius:8,padding:"8px 12px"}}><span style={{fontSize:18}}>📎</span><span style={{flex:1,fontSize:12,fontWeight:700,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{entrFoto.name}</span><button onClick={()=>setEntrFoto(null)} style={{background:"transparent",border:"none",color:C.gray,cursor:"pointer",fontSize:16}}>✕</button></div>):(<label style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,cursor:"pointer",padding:"12px",borderRadius:8,border:`2px dashed ${C.orange}`,background:C.orange+"11",color:C.orange,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:13,letterSpacing:1}}>📎 Adjuntar comprobante<input type="file" accept="image/*" style={{display:"none"}} onChange={cargarFotoEntrada}/></label>)}
                 </div>
               )}
             </div>
           </Card>)}
           <Card><CardHeader>Cliente (opcional)</CardHeader>
             <div style={{padding:12}}>
               <Field label="Nombre"><Input placeholder="Nombre del cliente" value={merchCliente} onChange={e=>setMerchCliente(e.target.value)}/></Field>
             </div>
           </Card>
           <Card style={{border:`1px solid ${merchSelObj?"#8e44ad":C.border}`}}><CardHeader>Resumen</CardHeader>
             <div style={{padding:12}}>
               {!merchCartDet.length?(<div style={{textAlign:"center",color:C.gray,padding:"20px 0",fontSize:13}}>Agrega artículos al carrito.</div>):(
                 <div style={{display:"flex",flexDirection:"column",gap:6}}>
                   {merchCartDet.map(d=>(<div key={d.id} style={{display:"flex",justifyContent:"space-between",fontSize:13}}><span style={{color:C.gray}}>{d.item.nombre} × {d.cantidad}</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,color:C.text}}>{fmt(d.subtotal,merchMoneda)}</span></div>))}
                   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:10,marginTop:4,borderTop:`2px solid #8e44ad`}}><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.text,letterSpacing:1,fontSize:15}}>TOTAL</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:24}}>{fmt(merchTotal,merchMoneda)}</span></div>
                 </div>
               )}
               <Btn full color={"#8e44ad"} onClick={registrarMerch} disabled={!merchSelObj} style={{marginTop:12}}>🛍 Registrar Venta</Btn>
             </div>
           </Card>
         </div>
         {(()=>{
           const evN=CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—";
           const arr=ventas.filter(v=>v.circ_id===eventoActivo&&v.tipo_venta==="merch");
           const toA=(m,mon)=>mon==="USD"?(m||0)*tcApp:(m||0);
           const totUni=arr.reduce((s,v)=>s+(v.total_unidades||0),0);
           const totARS=arr.reduce((s,v)=>s+toA(v.total_monto,v.moneda),0);
           const porArt={};
           arr.forEach(v=>{(v.items||[]).forEach(it=>{const mid=(""+(it.prod_id||"")).replace("merch_","");const mi=(merchItems||[]).find(x=>x.id===mid);const nom=mi?mi.nombre:(v.categoria||"Artículo");porArt[nom]=(porArt[nom]||0)+(it.cantidad||0);});});
           const arts=Object.entries(porArt).sort((a,b)=>b[1]-a[1]);
           const ult=[...arr].sort((a,b)=>b.id-a.id).slice(0,15);
           const FF="'Barlow Condensed',sans-serif";
           return(<Card style={{gridColumn:"1 / -1",border:`1px solid #8e44ad55`}}>
             <CardHeader>🛍 Merch vendido — {evN}</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:12}}>
               <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                 <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px",textAlign:"center"}}><div style={{fontFamily:FF,fontWeight:900,fontSize:30,color:C.text,lineHeight:1}}>{totUni}</div><div style={{fontSize:11,color:C.gray,letterSpacing:1,marginTop:4}}>UNIDADES</div></div>
                 <div style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:10,padding:"12px",textAlign:"center"}}><div style={{fontFamily:FF,fontWeight:900,fontSize:26,color:C.green,lineHeight:1}}>{fmt(totARS,"ARS")}</div><div style={{fontSize:11,color:C.gray,letterSpacing:1,marginTop:4}}>RECAUDADO (ARS)</div></div>
               </div>
              {arr.length>0&&<DesglosePagos ventas={arr} tc={tcApp} titulo="💰 Merch — cómo ingresó la plata"/>}
              {arts.length>0&&(<div style={{display:"flex",flexWrap:"wrap",gap:6}}>{arts.map(([n,c])=>(<span key={n} style={{fontFamily:FF,fontSize:12,fontWeight:700,background:C.dark4,border:`1px solid ${C.border}`,borderRadius:999,padding:"5px 11px",color:C.text}}>{n}: <b style={{color:"#b06fd8"}}>{c}</b></span>))}</div>)}
               <div>
                 <div style={{fontSize:11,color:C.gray,letterSpacing:1,marginBottom:4,fontWeight:700}}>ÚLTIMAS VENTAS</div>
                 {ult.length===0?(<div style={{textAlign:"center",color:C.gray,padding:"16px 0",fontSize:13}}>Todavía no se vendió merch en este evento. Cuando cobres una venta, aparece aquí al instante.</div>):ult.map(v=>{
                   const mid=(""+((v.items&&v.items[0]&&v.items[0].prod_id)||"")).replace("merch_","");
                   const mi=(merchItems||[]).find(x=>x.id===mid);const nom=mi?mi.nombre:(v.categoria||"Artículo");
                   const hora=new Date(v.id).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"});
                   const met=getPagos(v).map(p=>metLabel(p.metodo)).join(" + ")||metLabel(v.metodo);
                   return(<div key={v.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,padding:"8px 0",borderBottom:`1px solid ${C.border}`}}>
                     <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13,color:C.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>🛍 {nom}{(v.total_unidades||1)>1?" ×"+v.total_unidades:""}{v.piloto&&v.piloto!=="—"?" · "+v.piloto:""}</div><div style={{fontSize:11,color:C.gray}}>{met} · {hora}</div></div>
                     <div style={{display:"flex",alignItems:"center",gap:6,whiteSpace:"nowrap"}}>
                       <span style={{fontFamily:FF,fontWeight:900,fontSize:14,color:C.green}}>{fmt(v.total_monto,v.moneda)}</span>
                       <button onClick={()=>{const pin=prompt("PIN admin para borrar:");if(pin!==ADMIN_PIN){if(pin!=null)boom("PIN incorrecto",true);return;}if(!window.confirm("¿Borrar esta venta de merch?"))return;setVentas(ventas.filter(x=>x.id!==v.id));marcarBorradoLocal(v.id);syncSheets("venta_delete",{id:v.id});setTimeout(cargarDesdeSheet,1500);boom("Venta de merch borrada");}} title="Borrar" style={{background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,padding:"3px 7px",cursor:"pointer",fontSize:11,fontFamily:FF,fontWeight:700}}>🗑</button>
                     </div>
                   </div>);
                 })}
               </div>
               <div style={{fontSize:10,color:C.gray,textAlign:"center",lineHeight:1.4}}>Se sincroniza solo con la planilla cada pocos segundos. Suma como ingreso de la fecha en 📈 Administración.</div>
             </div>
           </Card>);
         })()}
       </div>
     )}

     {tab==="mis_stats"&&(()=>{
       const hoy=new Date();const Y=hoy.getFullYear(),Mo=hoy.getMonth(),D=hoy.getDate();
       const esHoy=id=>{const f=new Date(id);return f.getFullYear()===Y&&f.getMonth()===Mo&&f.getDate()===D;};
       const misHoy=ventasAbiertas.filter(v=>esHoy(v.id)&&esNeu(v)&&v.circ_id===eventoActivo);
       const evNom=CIRCUITOS_BASE.find(c=>c.id===eventoActivo)?.nombre||"—";
       const t={};let u=0;misHoy.forEach(v=>{t[v.moneda]=(t[v.moneda]||0)+v.total_monto;u+=v.total_unidades||0;});
       return(<div style={{display:"flex",flexDirection:"column",gap:16}}>
         <Card><CardHeader>Mi Resumen de Hoy · {evNom}</CardHeader>
           <div style={{padding:14,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:10}}>
             <StatBox label="Total USD" value={fmt(t["USD"]||0,"USD")} color={C.green}/>
             <StatBox label="Total ARS" value={fmt(t["ARS"]||0,"ARS")} color={C.yellow}/>
             <StatBox label="Neumáticos" value={u} color={C.red}/>
             <StatBox label="Ventas" value={misHoy.length} color={C.text}/>
           </div>
         </Card>
         {misHoy.length>0&&<DesglosePagos ventas={misHoy} tc={tcApp} titulo="💰 Cómo ingresó la plata — hoy"/>}
         <Card><CardHeader>Mis Ventas de Hoy</CardHeader>
           <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
             {misHoy.length===0?<div style={{textAlign:"center",color:C.gray,padding:"20px 0"}}>Sin ventas hoy.</div>:misHoy.map((v,i)=>{const c=CIRCUITOS_BASE.find(x=>x.id===v.circ_id);const esPend=getPagos(v).some(p=>p.metodo==="pendiente");return(<div key={v.id||i} style={{background:C.dark4,border:`1px solid ${esPend?C.orange:C.border}`,borderRadius:8,padding:"10px 12px"}}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}><div><span style={{color:C.red,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,marginRight:6}}>#{v.num_piloto||"—"}</span><span style={{fontWeight:700}}>{v.piloto}</span>{esPend&&<Badge small color={C.orange}>⏳ pendiente</Badge>}<div style={{fontSize:11,color:C.gray}}>{c?.nombre} · {v.total_unidades} u.</div><div style={{fontSize:10,color:C.gray2,marginTop:2}}>💰 {getPagos(v).map(pg=>metLabel(pg.metodo)+" "+fmt(pg.monto,pg.moneda)).join("  +  ")}</div></div><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:16}}>{fmt(v.total_monto,v.moneda)}</span></div></div>);})}
           </div>
         </Card>
         <PendientesPago ventas={ventas.filter(v=>esNeu(v)&&CIRCUITOS_BASE.some(c=>c.id===v.circ_id))} onCobrar={marcarPagada} onBorrar={borrarVentaPendiente}/>
       </div>);
     })()}

     {tab==="stock"&&isAdmin&&(()=>{
       const sd=stockDraft||stock;
       // Al primer cambio se congela la BASE del borrador (lo que el admin estaba viendo). Al guardar,
       // el flotante se aplica como DELTA (borrador − base) sobre una lectura fresca del servidor, así
       // las ventas que entraron mientras se editaba no se pisan. Bodega/tránsito van absolutos (solo el admin los toca).
       const abrirBorrador=()=>{if(!stockDraft){stockDraftBaseRef.current=normalizarStock(sd);stockDraftBaseTsRef.current=serverStockTsRef.current||Date.now();}};
       const setSD=(pid,campo,val)=>{if(guardandoStock)return;if(ajusteSinConfirmarRef.current&&stockDraft){boom("Primero vuelve a tocar Guardar (el guardado anterior no se confirmó) o Descartar",true);return;}abrirBorrador();setStockDraft({...sd,[pid]:{...sd[pid],[campo]:Math.max(0,val)}});};
       const mover=(pid,desde,hacia,cant)=>{if(guardandoStock)return;if(ajusteSinConfirmarRef.current&&stockDraft){boom("Primero vuelve a tocar Guardar (el guardado anterior no se confirmó) o Descartar",true);return;}const s=sd[pid]||{bodega:0,transito:0,flotante:0};const disp=s[desde]||0;const real=Math.min(disp,cant);if(real<=0)return;abrirBorrador();setStockDraft({...sd,[pid]:{...s,[desde]:disp-real,[hacia]:(s[hacia]||0)+real}});};
       // v2026.11.13-D: el guardado manda al SERVIDOR solo las diferencias (borrador − lo que veías al empezar), con una
       // referencia única: el servidor las aplica con candado (no pisa ventas que entren mientras editas), una sola vez
       // aunque se reintente, y las anota en Stock_Log. «Conteo físico» además marca cada medida como contada: si después
       // se borra una venta anterior al conteo, sus gomas no vuelven (el conteo ya las incluye).
       const guardar=async(conteo=false)=>{
         if(guardandoStock)return;
         if(conteo&&!window.confirm("¿Guardar como CONTEO FÍSICO?\n\nLo que ves en pantalla queda como contado para todas las medidas. Si después se borra una venta anterior a este conteo, sus gomas no vuelven al stock."))return;
         const base=normalizarStock(stockDraft&&stockDraftBaseRef.current?stockDraftBaseRef.current:sd);const draft=normalizarStock(sd); // sin borrador abierto la base es lo que se ve (nunca una base de una edición anterior)
         const movs=[];
         Object.keys(draft).forEach(pid=>{["bodega","transito","flotante"].forEach(campo=>{const d=(draft[pid][campo]||0)-((base[pid]||{})[campo]||0);if(d!==0||(conteo&&campo==="flotante"))movs.push({pid,campo,delta:d});});});
         if(!movs.some(m=>m.delta!==0)&&!conteo){setStockDraft(null);stockDraftBaseRef.current=null;boom("Sin cambios");return;}
         const firma=JSON.stringify({conteo,movs});const prev=ajusteSinConfirmarRef.current;
         if(prev&&prev.firma!==firma&&stockDraft){boom("El guardado anterior no se confirmó: toca el MISMO botón otra vez o Descartar",true);return;}
         const ref=(prev&&prev.firma===firma)?prev.ref:((conteo?"conteo_":"ajuste_")+Date.now()+"_"+Math.random().toString(36).slice(2,6));
         ajusteSinConfirmarRef.current={ref,firma};
         setGuardandoStock(true);boom(conteo?"Guardando conteo físico…":"Guardando stock…");
         try{
           let confirmado=false;
           for(let intento=0;intento<3&&!confirmado;intento++){
             await syncSheets("stock_ajuste",{ref,conteo,movs,base_ts:(stockDraft&&stockDraftBaseTsRef.current)?stockDraftBaseTsRef.current:(serverStockTsRef.current||Date.now())});
             await new Promise(r=>setTimeout(r,2500+intento*1500));
             try{const r=await fetch(withKey(SHEETS_URL+"?tipo=stock_log&n=400&t="+Date.now()));const j=await r.json();confirmado=!!(j&&j.ok&&Array.isArray(j.filas)&&j.filas.some(f=>String(f[2])===ref));}catch(e){}
           }
           await cargarDesdeSheet();
           if(confirmado){stockDirtyRef.current=0;boom(conteo?"✓ Conteo físico guardado en el servidor":"✓ Stock guardado en el servidor");cargarMovs();}
           else boom("✗ No se pudo confirmar el guardado — revisa la conexión y vuelve a guardar (no se duplica)",true);
           if(confirmado){ajusteSinConfirmarRef.current=null;stockDraftBaseRef.current=null;setStockDraft(null);}
         }finally{setGuardandoStock(false);}
       };
       return(<div style={{display:"flex",flexDirection:"column",gap:16}}>
         <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
           <span style={{fontFamily:"'Barlow Condensed',sans-serif",fontSize:18,fontWeight:900,letterSpacing:1}}>Gestión de Stock</span>
           {stockDraft&&<Badge color={C.orange}>cambios sin guardar</Badge>}
           <div style={{marginLeft:"auto",display:"flex",gap:8,flexWrap:"wrap"}}>{stockDraft&&<Btn small outline onClick={()=>{setStockDraft(null);stockDraftBaseRef.current=null;ajusteSinConfirmarRef.current=null;}} disabled={guardandoStock}>Descartar</Btn>}<Btn small color={C.green} onClick={()=>guardar(false)} disabled={!stockDraft||guardandoStock}>{guardandoStock?"Guardando…":"💾 Guardar movimientos"}</Btn><Btn small color={C.orange} onClick={()=>guardar(true)} disabled={guardandoStock}>{guardandoStock?"Guardando…":"📋 Guardar como conteo físico"}</Btn></div>
         </div>
         <div style={{fontSize:11,color:C.gray,lineHeight:1.4}}>Flujo: <b>Bodega</b> → <b>Tránsito</b> → <b>Flotante</b> (lo único vendible en pista). El stock lo descuenta y lo devuelve <b>el servidor</b> con cada venta y cada borrado. <b>Guardar movimientos</b>: pasar gomas entre bodega, tránsito y flotante. <b>Guardar como conteo físico</b>: después de contar las gomas, escribe lo contado y guarda (si después se borra una venta anterior al conteo, sus gomas no vuelven, porque el conteo ya las incluye). Las ventas que entren mientras editas no se pierden.</div>
         {pendViejos.length>0&&(<Card style={{border:`1px solid ${C.orange}`}}><CardHeader>⚠ Descuentos de stock antiguos sin aplicar</CardHeader>
           <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
             <div style={{fontSize:12,color:C.gray,lineHeight:1.4}}>Este dispositivo registró ventas sin conexión hace más de 6 horas y el descuento nunca llegó al servidor. Si desde entonces se recontó el stock a mano, descártalos; si no, aplícalos.</div>
             {pendViejos.map((p,i)=>(<div key={i} style={{fontSize:12}}>• <b>{p.pid}</b> {p.campo}: {p.campo==="flotante"?((p.delta>0?"+":"")+p.delta):("= "+p.abs)} <span style={{color:C.gray}}>({new Date(Number(p.ts)||0).toLocaleString("es-AR")})</span></div>))}
             <div style={{display:"flex",gap:8}}><Btn small color={C.green} onClick={()=>{const c=pendViejos.map(p=>({pid:p.pid,campo:p.campo,delta:p.delta,abs:p.abs}));setPendViejos([]);escribirStock(c);boom("Aplicando descuentos antiguos…");}}>Aplicar ahora</Btn><Btn small outline onClick={()=>{setPendViejos([]);boom("Descuentos antiguos descartados");}}>Descartar</Btn></div>
           </div></Card>)}
         <Card><CardHeader>🧾 Movimientos de stock (servidor)</CardHeader>
           <div style={{padding:12,display:"flex",flexDirection:"column",gap:6}}>
             <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}><Btn small outline onClick={cargarMovs}>↻ Actualizar</Btn><span style={{fontSize:11,color:C.gray}}>Cada venta, borrado, movimiento y conteo queda anotado en la hoja «Stock_Log» de la planilla, con hora y teléfono.</span></div>
             {movsStock===null?<div style={{fontSize:12,color:C.gray}}>Toca «Actualizar» para ver los últimos movimientos.</div>:movsStock.length===0?<div style={{fontSize:12,color:C.gray}}>Sin movimientos todavía.</div>:(
               <div style={{maxHeight:320,overflowY:"auto"}}><table style={{width:"100%",fontSize:11,borderCollapse:"collapse"}}><thead><tr style={{textAlign:"left",color:C.gray}}><th>Hora</th><th>Tipo</th><th>Medida</th><th>Cambio</th><th>Queda</th><th>Ref.</th><th>Teléfono</th></tr></thead><tbody>
                 {movsStock.slice().reverse().slice(0,80).map((f,i)=>{const d=new Date(f[0]);const cam=Number(f[5])||0;const etq={venta:"Venta",devolucion:"Devolución (venta borrada)",ajuste:"Movimiento",conteo:"Conteo físico",venta_traspaso:"Cobro de pendiente",devolucion_omitida:"No devuelve (ya contada)",borrado_sin_registro:"Borrado (venta anterior al registro)",borrado_sin_devolucion:"Borrado sin devolver",ignorado_version_vieja:"⚠ Teléfono con versión vieja (ignorado)"}[f[1]]||f[1];const pr=todosLosProductos.find(x=>x.id===f[3]);return(<tr key={i} style={{borderTop:"1px solid #eee"}}><td>{isNaN(d)?"":d.toLocaleString("es-AR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})}</td><td>{etq}</td><td>{f[3]?((pr?.label||f[3])+(f[4]&&f[4]!=="flotante"?" ("+f[4]+")":"")):"—"}</td><td style={{color:cam<0?C.red:cam>0?C.green:C.gray,fontWeight:700}}>{f[3]?(cam>0?"+":"")+cam:""}</td><td>{f[7]!==""?f[7]:""}</td><td>{String(f[2]||"").slice(-8)}</td><td>{String(f[9]||"").split(" ")[0]}</td></tr>);})}
               </tbody></table></div>)}
           </div></Card>
         {todosLosProductos.map(p=>{const s=sd[p.id]||{bodega:0,transito:0,flotante:0};const tot=(s.bodega||0)+(s.transito||0)+(s.flotante||0);return(<Card key={p.id}>
           <div style={{padding:"10px 14px",borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><Badge color={p.tipo==="Trasero"?C.red:C.gray}>{p.tipo}</Badge><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:15}}>{p.label}</span><span style={{marginLeft:"auto",fontSize:11,color:C.gray}}>Total: <b style={{color:C.text,fontFamily:"'Barlow Condensed',sans-serif"}}>{tot}</b></span></div>
           <div style={{padding:12,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(96px,1fr))",gap:10}}>
             {[["bodega","Bodega",C.gray],["transito","Tránsito",C.yellow],["flotante","Flotante",C.green]].map(([k,lbl,col])=>(<div key={k}><Label>{lbl}</Label><NumInput value={s[k]||0} color={col} align="center" onChange={v=>{if(!guardandoStock)setSD(p.id,k,v);}}/></div>))}
           </div>
           <div style={{padding:"0 12px 12px",display:"flex",gap:6,flexWrap:"wrap"}}>
             <Btn small outline color={C.yellow} onClick={()=>mover(p.id,"bodega","transito",1)}>B→T 1</Btn>
             <Btn small outline color={C.green} onClick={()=>mover(p.id,"transito","flotante",1)}>T→F 1</Btn>
             <Btn small outline color={C.green} onClick={()=>mover(p.id,"bodega","flotante",1)}>B→F 1</Btn>
             <Btn small outline color={C.gray} onClick={()=>mover(p.id,"flotante","transito",1)}>F→T 1</Btn>
             <Btn small outline color={C.green} onClick={()=>mover(p.id,"transito","flotante",(s.transito||0))}>Todo T→F</Btn>
             <Btn small outline color={C.green} onClick={()=>mover(p.id,"bodega","flotante",(s.bodega||0))}>Todo B→F</Btn>
           </div>
         </Card>);})}
       </div>);
     })()}

     {tab==="estadisticas"&&isAdmin&&(
       <div style={{display:"flex",flexDirection:"column",gap:16}}>
         <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
           <Pill active={filtro==="todos"} onClick={()=>setFiltro("todos")}>Todos</Pill>
           {CIRCUITOS_BASE.map(c=>(<Pill key={c.id} active={filtro===c.id} onClick={()=>setFiltro(c.id)}>{c.num}</Pill>))}
           <Input placeholder="Buscar piloto..." value={busqStats} onChange={e=>setBusqStats(e.target.value)} style={{maxWidth:200,marginLeft:"auto"}}/>
         </div>
         <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:12}}>
           <StatBox label="Total USD" value={fmt(totales["USD"]||0,"USD")} color={C.green}/>
           <StatBox label="Total ARS" value={fmt(totales["ARS"]||0,"ARS")} color={C.yellow}/>
           <StatBox label="Ventas" value={ventas.filter(v=>v.tipo_venta!=="licencia").length} color={C.text}/>
           <StatBox label="Neumáticos" value={ventas.reduce((s,v)=>s+(v.tipo_venta==="licencia"?0:(v.total_unidades||0)),0)} color={C.red}/>
         </div>
{vF.length>0&&<DesglosePagos ventas={vF} tc={tcApp} titulo="💰 Neumáticos — cómo ingresó la plata"/>}
        <Card><CardHeader>Ventas — {vF.length}</CardHeader>
           <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
             {vF.length===0?<div style={{textAlign:"center",color:C.gray,padding:"20px 0"}}>Sin ventas.</div>:vF.map((v,i)=>{const c=CIRCUITOS_BASE.find(x=>x.id===v.circ_id);const cerrada=closedIds.has(v.id);const esPend=getPagos(v).some(p=>p.metodo==="pendiente");return(<div key={v.id||i} style={{background:C.dark4,border:`1px solid ${esPend?C.orange:C.border}`,borderRadius:8,padding:"10px 12px",opacity:cerrada?.7:1}}>
               <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap"}}>
                 <div style={{minWidth:0}}><span style={{color:C.red,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,marginRight:6}}>#{v.num_piloto||"—"}</span><span style={{fontWeight:700}}>{v.piloto}</span>{cerrada&&<Badge small color={C.gray}>cerrada</Badge>}{getPagos(v).length>1&&<Badge small color={C.orange}>{getPagos(v).length} pagos</Badge>}{esPend&&<Badge small color={C.orange}>⏳ pendiente</Badge>}<div style={{fontSize:11,color:C.gray,marginTop:2}}>{c?.nombre} · {v.fecha} · {v.tipo_factura==="FAC"?"Factura":"CF"} · {(v.items||[]).map(it=>{const p=todosLosProductos.find(x=>x.id===it.prod_id);return (p?.label||it.prod_id)+"×"+it.cantidad;}).join(", ")}</div><div style={{fontSize:10,color:C.gray2,marginTop:2}}>💰 {getPagos(v).map(pg=>metLabel(pg.metodo)+" "+fmt(pg.monto,pg.moneda)).join("  +  ")}</div></div>
                 <div style={{textAlign:"right"}}><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:16}}>{fmt(v.total_monto,v.moneda)}</div><div style={{fontSize:10,color:C.gray}}>{v.total_unidades} u.</div>
                   <div style={{display:"flex",gap:4,marginTop:4,justifyContent:"flex-end"}}>
                     <button onClick={()=>{const pin=prompt("PIN admin para borrar:");if(pin!==ADMIN_PIN){if(pin!=null)boom("PIN incorrecto",true);return;}if(!window.confirm("¿Borrar la venta de "+v.piloto+"?"))return;borrarVentaNeu(v,cerrada);}} style={{background:"transparent",border:"1px solid #cc1133",color:"#cc1133",borderRadius:6,padding:"4px 8px",cursor:"pointer",fontSize:11,fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700}}>🗑</button>
                   </div>
                 </div>
               </div>
             </div>);})}
           </div>
         </Card>
         <PendientesPago ventas={vF} onCobrar={marcarPagada} onBorrar={borrarVentaPendiente}/>
       </div>
     )}

     {tab==="cierre"&&isAdmin&&(
       <div style={{display:"flex",flexDirection:"column",gap:16}}>
         <CierreDiaPanel ventas={ventas} closedIds={closedIds} eventoActivo={eventoActivo} cierresDia={cierresDia} vendedor={"Administración"} onCerrar={cerrarDia}/>
         <Card style={{border:`1px solid ${C.red}44`}}><CardHeader>Archivar Evento Completo</CardHeader>
           <div style={{padding:14,display:"flex",flexDirection:"column",gap:12}}>
             <div style={{fontSize:12,color:C.gray,lineHeight:1.5}}>Archiva las ventas abiertas de un evento (lo saca de la vista del día). <b style={{color:C.green}}>NO se borran</b>: siguen sumando en el consolidado de utilidad y ventas. Cada evento es completo y aparte; el activo avanza solo.</div>
             {(()=>{const ec=eventoACerrar||eventoActivo;const ab=ventas.filter(v=>!closedIds.has(v.id)&&v.circ_id===ec);const nom=CIRCUITOS_BASE.find(c=>c.id===ec)?.nombre||"—";return(<>
               <div><Label>Evento a archivar</Label>
                 <Select value={ec} onChange={e=>setEventoACerrar(e.target.value)}>
                   {CIRCUITOS_BASE.map(c=>{const n=ventas.filter(v=>!closedIds.has(v.id)&&v.circ_id===c.id).length;return(<option key={c.id} value={c.id}>{c.num} {c.nombre} — {n} venta(s) abierta(s){c.id===eventoActivo?" · ACTIVO":""}</option>);})}
                 </Select>
               </div>
               <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"10px 12px"}}><span style={{fontSize:13,color:C.gray}}>Ventas abiertas en {nom}</span><span style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:20,color:ab.length>0?C.text:C.gray2}}>{ab.length}</span></div>
               <Btn color={C.red} disabled={ab.length===0} onClick={()=>cerrarEvento(ec)}>{ab.length>0?("🏁 Archivar "+nom+" — "+ab.length+" venta(s)"):("Sin ventas abiertas en "+nom)}</Btn>
             </>);})()}
           </div>
         </Card>
         {cierresDia.filter(c=>c.tipo==="evento").length>0&&(
           <Card><CardHeader>Eventos Archivados</CardHeader>
             <div style={{padding:12,display:"flex",flexDirection:"column",gap:8}}>
               {cierresDia.filter(c=>c.tipo==="evento").sort((a,b)=>b.id-a.id).map((c,i)=>(<div key={c.id||i} style={{background:C.dark4,border:`1px solid ${C.border}`,borderRadius:8,padding:"10px 12px",borderLeft:`3px solid ${C.red}`}}>
                 <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap"}}>
                   <div><div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:700,fontSize:15}}>{c.evento}</div><div style={{fontSize:11,color:C.gray}}>{c.fecha}{c.hora?" · "+c.hora:""} · {c.numVentas||0} ventas · {c.unidades||0} u. · {c.inscritos||0} inscritos</div></div>
                   <div style={{textAlign:"right"}}>{c.totales&&c.totales["USD"]?<div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.green,fontSize:15}}>{fmt(c.totales["USD"],"USD")}</div>:null}{c.totales&&c.totales["ARS"]?<div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,color:C.yellow,fontSize:15}}>{fmt(c.totales["ARS"],"ARS")}</div>:null}</div>
                 </div>
                 <div style={{fontSize:10,color:C.green,marginTop:4,letterSpacing:1}}>● Sigue sumando en el consolidado</div>
               </div>))}
             </div>
           </Card>
         )}
       </div>
     )}

     {tab==="gestion"&&isAdmin&&(
       <div style={{display:"flex",flexDirection:"column",gap:16}}>
         <Card><CardHeader>Agregar Piloto</CardHeader>
           <GestionPiloto pilotos={pilotos} setPilotos={setPilotos} cats={todasLasCats} boom={boom}/>
         </Card>
         <Card><CardHeader>Editar Precios y Costos</CardHeader>
           <div style={{padding:12}}>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:10}}>El <b>precio</b> es lo que paga el piloto (IVA incluido). El <b>costo neto</b> es lo de la factura Pirelli (sin IVA). Elige $ (pesos clavados) o USD (se multiplica por el TC).</div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 92px 92px 130px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Modelo</span><span style={{textAlign:"right"}}>Precio USD</span><span style={{textAlign:"right"}}>Precio ARS</span><span style={{textAlign:"right"}}>Costo neto</span></div>
             {todosLosProductos.map(p=>{const pr=precios[p.id]||{USD:0,ARS:0};const co=costosNeu[p.id]||{valor:0,moneda:"ARS"};return(<div key={p.id} style={{display:"grid",gridTemplateColumns:"1fr 92px 92px 130px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13}}>{p.label}</div><div style={{fontSize:10,color:C.gray}}>{p.tipo}</div></div>
               <NumInput value={pr.USD} color={C.green} onChange={v=>setPrecios({...precios,[p.id]:{...pr,USD:v}})}/>
               <NumInput value={pr.ARS} color={C.yellow} onChange={v=>setPrecios({...precios,[p.id]:{...pr,ARS:v}})}/>
               <div style={{display:"flex",gap:4,alignItems:"center"}}>
                 <NumInput value={co.valor} color={C.red} onChange={v=>setCostosNeu({...costosNeu,[p.id]:{...co,valor:v}})}/>
                 <button onClick={()=>{const c=toggleMoneda(co.valor,co.moneda);setCostosNeu({...costosNeu,[p.id]:{...co,...c}});}} title="Moneda del costo" style={{padding:"8px 6px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${co.moneda==="USD"?C.green:C.yellow}`,background:(co.moneda==="USD"?C.green:C.yellow)+"22",color:co.moneda==="USD"?C.green:C.yellow,whiteSpace:"nowrap"}}>{co.moneda==="USD"?"USD":"$"}</button>
               </div>
             </div>);})}
             <div style={{fontSize:11,color:C.gray,marginTop:4}}>La última factura cargada manda — edita el costo cuando llegue una nueva.</div>
             <GuardarBar estado={preciosCostosEstado} onGuardar={guardarPreciosCostosAhora} label="precios y costos"/>
           </div>
         </Card>
         <Card><CardHeader>🛍 Artículos de Merch</CardHeader>
           <div style={{padding:12}}>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:10}}>Estos artículos aparecen como botones en la pestaña <b>🛍 Merch</b> (PIN propio). El <b>precio</b> es lo que paga el cliente; el <b>costo</b> es lo que te salió a ti (con eso Administración calcula la ganancia del merch). Desactiva un artículo para sacarlo de la venta sin borrarlo.</div>
             {(merchItems||[]).length>0&&<div style={{display:"grid",gridTemplateColumns:"1fr 92px 118px 64px 26px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Artículo</span><span style={{textAlign:"right"}}>Precio</span><span style={{textAlign:"right"}}>Costo</span><span style={{textAlign:"center"}}>Activo</span><span/></div>}
             {(merchItems||[]).map((m,i)=>(<div key={m.id} style={{display:"grid",gridTemplateColumns:"1fr 92px 118px 64px 26px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <Input value={m.nombre} placeholder="Nombre del artículo" onChange={e=>setMerchItems(merchItems.map((x,j)=>j===i?{...x,nombre:e.target.value}:x))}/>
               <NumInput value={m.precio} color={C.green} onChange={v=>setMerchItems(merchItems.map((x,j)=>j===i?{...x,precio:v}:x))}/>
               <div style={{display:"flex",gap:4,alignItems:"center"}}>
                 <NumInput value={m.costo} color={C.red} onChange={v=>setMerchItems(merchItems.map((x,j)=>j===i?{...x,costo:v}:x))}/>
                 <button onClick={()=>setMerchItems(merchItems.map((x,j)=>j===i?{...x,moneda:(m.moneda==="USD"?"ARS":"USD")}:x))} title="Moneda del artículo" style={{padding:"8px 6px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${m.moneda==="USD"?C.green:C.yellow}`,background:(m.moneda==="USD"?C.green:C.yellow)+"22",color:m.moneda==="USD"?C.green:C.yellow,whiteSpace:"nowrap"}}>{m.moneda==="USD"?"USD":"$"}</button>
               </div>
               <button onClick={()=>setMerchItems(merchItems.map((x,j)=>j===i?{...x,activo:!(m.activo!==false)}:x))} style={{padding:"7px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${m.activo!==false?C.green:C.border2}`,background:m.activo!==false?"rgba(0,168,132,.15)":"transparent",color:m.activo!==false?C.green:C.gray}}>{m.activo!==false?"SÍ":"NO"}</button>
               <button onClick={()=>{if(!window.confirm("¿Borrar \""+(m.nombre||"artículo")+"\" de la lista? Las ventas ya hechas no se tocan."))return;setMerchItems(merchItems.filter((_,j)=>j!==i));}} style={{background:"transparent",border:"none",color:"#cc1133",cursor:"pointer",fontSize:16}}>×</button>
             </div>))}
             <Btn small outline onClick={()=>setMerchItems([...(merchItems||[]),{id:"mi"+Date.now(),nombre:"",precio:0,costo:0,moneda:"ARS",activo:true}])}>+ Agregar artículo</Btn>
             <GuardarBar estado={merchEstado} onGuardar={guardarMerchAhora} label="artículos de merch"/>
           </div>
         </Card>
         <Card><CardHeader>🎫 Precios de Entradas</CardHeader>
           <div style={{padding:12}}>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:10}}>Define el <b>precio</b> de cada tipo de entrada (lo que paga el público). Los tipos marcados <b>Sin cobro</b> (ticketera, invitado, tercera edad/menor, día anterior) van siempre en cero. Cambia la moneda con el botón $/USD. Toca <b>💾 Guardar</b> abajo para sincronizarlo a todos los dispositivos.</div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 64px 110px 70px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Tipo de entrada</span><span style={{textAlign:"center"}}>Cobra</span><span style={{textAlign:"right"}}>Precio</span><span style={{textAlign:"center"}}>Moneda</span></div>
             {tiposEntrada.map((t,i)=>{const cobra=!t.free;return(<div key={t.id} style={{display:"grid",gridTemplateColumns:"1fr 64px 110px 70px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13}}>{t.nombre}</div><div style={{fontSize:10,color:C.gray}}>{t.cat==="parque_cerrado"?"🔵 Parque Cerrado":"🟢 General"}</div></div>
               <button onClick={()=>{const u=tiposEntrada.map((x,j)=>j===i?{...x,free:!cobra?x.free:true,...(cobra?{free:true,precio:0}:{free:false})}:x);setTiposEntrada(u);}} title="Cobra o sin cobro" style={{padding:"8px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:10,fontWeight:700,border:`1px solid ${cobra?C.green:C.gray2}`,background:(cobra?C.green:C.gray2)+"22",color:cobra?C.green:C.gray}}>{cobra?"COBRA":"GRATIS"}</button>
               {cobra?<NumInput value={t.precio||0} color={t.moneda==="USD"?C.green:C.yellow} onChange={v=>{const u=tiposEntrada.map((x,j)=>j===i?{...x,precio:v}:x);setTiposEntrada(u);}}/>:<div style={{textAlign:"right",fontSize:12,color:C.gray2,fontFamily:"'Barlow Condensed',sans-serif"}}>Sin cobro</div>}
               {cobra?<button onClick={()=>{const c=toggleMoneda(t.precio,t.moneda);const u=tiposEntrada.map((x,j)=>j===i?{...x,moneda:c.moneda,precio:c.valor}:x);setTiposEntrada(u);}} style={{padding:"8px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${t.moneda==="USD"?C.green:C.yellow}`,background:(t.moneda==="USD"?C.green:C.yellow)+"22",color:t.moneda==="USD"?C.green:C.yellow}}>{t.moneda==="USD"?"USD":"$ ARS"}</button>:<span/>}
             </div>);})}
             <div style={{fontSize:11,color:C.gray,marginTop:4}}>El vendedor ve estos precios al instante en el modo 🎫 Entradas, después de guardar.</div>
             <GuardarBar estado={tiposEntradaEstado} onGuardar={guardarTiposEntradaAhora} label="tipos de entrada"/>
           </div>
         </Card>
         <Card><CardHeader>📋 Aranceles de Inscripción por Categoría</CardHeader>
           <div style={{padding:12}}>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:10}}>Define cuánto paga cada categoría para inscribirse. El módulo 📋 Inscripción cobra este valor al piloto preinscrito (sus datos ya están cargados, solo paga). Toca <b>💾 Guardar</b> abajo para sincronizarlo a todos los dispositivos.</div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 110px 70px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Categoría</span><span style={{textAlign:"right"}}>Arancel</span><span style={{textAlign:"center"}}>Moneda</span></div>
             {todasLasCats.map(cat=>{const a=aranceles[cat]||{valor:0,moneda:"ARS"};return(<div key={cat} style={{display:"grid",gridTemplateColumns:"1fr 110px 70px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <div style={{fontWeight:700,fontSize:13}}>{cat}</div>
               <NumInput value={a.valor} color={a.moneda==="USD"?C.green:C.yellow} onChange={v=>setAranceles({...aranceles,[cat]:{...a,valor:v}})}/>
               <button onClick={()=>{const c=toggleMoneda(a.valor,a.moneda);setAranceles({...aranceles,[cat]:{...a,...c}});}} style={{padding:"8px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${a.moneda==="USD"?C.green:C.yellow}`,background:(a.moneda==="USD"?C.green:C.yellow)+"22",color:a.moneda==="USD"?C.green:C.yellow}}>{a.moneda==="USD"?"USD":"$ ARS"}</button>
             </div>);})}
             {/* Arancel de Track Day (ARS) — pedido de Antonio 23-oct-2026. Usa la misma tabla "aranceles" */}
             {(()=>{const cat="Track Day";const a=aranceles[cat]||{valor:0,moneda:"ARS"};return(<div key={cat} style={{display:"grid",gridTemplateColumns:"1fr 110px 70px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <div style={{fontWeight:700,fontSize:13}}>🏁 Track Day</div>
               <NumInput value={Number(a.valor)>0?a.valor:TRACK_DEF_ARS} color={a.moneda==="USD"?C.green:C.yellow} onChange={v=>setAranceles({...aranceles,[cat]:{...a,valor:v}})}/>
               <button onClick={()=>{const c=toggleMoneda(a.valor,a.moneda);setAranceles({...aranceles,[cat]:{...a,...c}});}} style={{padding:"8px 4px",borderRadius:6,cursor:"pointer",fontFamily:"'Barlow Condensed',sans-serif",fontSize:11,fontWeight:700,border:`1px solid ${a.moneda==="USD"?C.green:C.yellow}`,background:(a.moneda==="USD"?C.green:C.yellow)+"22",color:a.moneda==="USD"?C.green:C.yellow}}>{a.moneda==="USD"?"USD":"$ ARS"}</button>
             </div>);})()}
             {/* Seguro (11-nov-2026): 2 planes × 3 precios. Se guardan con el botón de aranceles de abajo. */}
             <div style={{marginTop:6,marginBottom:6,fontSize:11,color:"#2b8fd0",fontWeight:800,fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1,textTransform:"uppercase"}}>🛡 Seguro (lo cobra GP3 por cuenta de CAMOD)</div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 88px 88px 64px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Plan</span><span style={{textAlign:"right"}}>Efectivo $</span><span style={{textAlign:"right"}}>Transf. $</span><span style={{textAlign:"right"}}>US$</span></div>
             {["4d","3d"].map(pl=>(<div key={pl} style={{display:"grid",gridTemplateColumns:"1fr 88px 88px 64px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
               <div style={{fontWeight:700,fontSize:13}}>{SEG_LBL[pl]}</div>
               {["efectivo","transferencia","USD"].map(k=>(<NumInput key={k} value={segValor(aranceles,pl,k)} color={k==="USD"?C.green:C.yellow} onChange={v=>setAranceles({...aranceles,[segClave(pl,k)]:{valor:k==="USD"?Math.round(Number(v)||0):(Number(v)||0),moneda:k==="USD"?"USD":"ARS"}})}/>))}
             </div>))}
             <div style={{fontSize:10,color:C.gray,marginBottom:8}}>MercadoPago cobra el precio de transferencia. El seguro no suma a los ingresos de GP3.</div>
             <GuardarBar estado={arancelesEstado} onGuardar={guardarArancelesAhora} label="aranceles"/>
           </div>
         </Card>
         <Card><CardHeader>💵 Valores Fijos en Dólares (Track Day e Inscripción)</CardHeader>
           <div style={{padding:12}}>
             <div style={{fontSize:11,color:C.gray,lineHeight:1.4,marginBottom:10}}>Si el piloto paga la inscripción o el Track Day en dólares, el panel cobra estos valores fijos (sin tipo de cambio). La 2ª categoría en dólares es la mitad. Si no guardas otros, usa 220 / 350 / 190. El tipo de cambio solo lo usa Administración para el consolidado. El cobro en pesos (ARS) nunca usa estos valores, en ningún caso. Toca <b>💾 Guardar</b> para sincronizarlo a todos los dispositivos.</div>
             <div style={{display:"grid",gridTemplateColumns:"1fr 110px",gap:6,fontSize:9,color:C.gray,textTransform:"uppercase",letterSpacing:1,marginBottom:6}}><span>Concepto</span><span style={{textAlign:"right"}}>US$ fijo</span></div>
             {[["chica","Moto chica (GP3 Amateur / Experto / Promocional)"],["grande","Moto grande (SBK / Sportbike / 600 SSP)"],["trackday","Track Day"]].map(([k,lbl])=>(
               <div key={k} style={{display:"grid",gridTemplateColumns:"1fr 110px",gap:6,alignItems:"center",marginBottom:8,paddingBottom:8,borderBottom:`1px solid ${C.border}`}}>
                 <div style={{fontWeight:700,fontSize:13}}>{lbl}</div>
                 <NumInput value={Number(usdFijos[k])>0?usdFijos[k]:USD_DEF[k]} color={C.green} onChange={v=>setUsdFijos({...usdFijos,[k]:Math.round(Number(v)||0)})}/>
               </div>
             ))}
             <GuardarBar estado={usdFijosEstado} onGuardar={guardarUsdFijosAhora} label="valores fijos USD"/>
           </div>
         </Card>
       </div>
     )}

     {tab==="admin"&&isAdmin&&(<AdminPanel ventas={ventas} cierres={cierres} costosNeu={costosNeu} eventoActivo={eventoActivo} merchItems={merchItems} inicio={admInicio}/>)}
     {tab==="vip"&&isAdmin&&(<VipStaffPanel/>)}
    {tab==="calendario"&&(<Card style={{padding:0,overflow:"hidden"}}><iframe src="/calendario.html" title="Calendario" style={{width:"100%",height:"calc(100vh - 200px)",minHeight:600,border:"none",display:"block"}}/></Card>)}
     {tab==="inscripciones"&&(isAdmin||modo==="inscripcion")&&(<InscripcionesPanel eventoActivo={eventoActivo} aranceles={aranceles} tcApp={tcApp} onPagar={registrarInscripcion} onEditarPago={editarPagoInscripcion} inscPagadas={inscPagadas} inscVentas={ventas.filter(v=>v.tipo_venta==="inscripcion")} onBorrarVenta={borrarVentaInsc} pilotosDB={todosLosPilotos} onNuevoPiloto={registrarPilotoNuevo} onCrearPreinscripcion={registrarPreinscripcion} usdFijos={usdFijos} onPagarTrack={registrarTrackDay} onEditarPagoTrack={editarPagoTrackDay} trackPagadas={trackPagadas} onPagarSeguro={registrarSeguro} onEditarPagoSeguro={editarPagoSeguro} seguroPagadas={seguroPagadas} trackVentas={ventas.filter(v=>v.tipo_venta==="trackday")} seguroVentas={ventas.filter(v=>v.tipo_venta==="seguro")} licenciaPagadas={licenciaPagadas} onRegistrarLicencia={registrarLicencia}/>)}

   </main>
   <footer style={{background:C.dark2,borderTop:`1px solid ${C.border}`,padding:"10px 16px",textAlign:"center",flexShrink:0}}>
     <span style={{fontSize:10,color:C.gray2,letterSpacing:2,textTransform:"uppercase",fontFamily:"'Barlow Condensed',sans-serif"}}>GP3 Sports LATAM · CAV {tempDeId(eventoActivo)} · Pirelli</span>
   </footer>
 </div></>
);
}

function GestionPiloto({pilotos,setPilotos,cats,boom}){
const [n,setN]=useState({num:"",nombre:"",cat:cats[0]||""});
const add=()=>{if(!n.nombre.trim()||!n.num.trim()){boom("Completa número y nombre",true);return;}setPilotos([...pilotos,{num:n.num.trim(),nombre:n.nombre.trim(),cat:n.cat}]);boom("✓ Piloto agregado");setN({num:"",nombre:"",cat:cats[0]||""});};
return(<div style={{padding:12,display:"grid",gridTemplateColumns:"80px 1fr 1fr auto",gap:8,alignItems:"end"}}>
 <div><Label>N°</Label><Input value={n.num} onChange={e=>setN({...n,num:e.target.value})}/></div>
 <div><Label>Nombre</Label><Input value={n.nombre} onChange={e=>setN({...n,nombre:e.target.value})}/></div>
 <div><Label>Categoría</Label><Select value={n.cat} onChange={e=>setN({...n,cat:e.target.value})}>{cats.map(c=><option key={c}>{c}</option>)}</Select></div>
 <Btn small color={C.green} onClick={add}>+ Agregar</Btn>
</div>);
}
